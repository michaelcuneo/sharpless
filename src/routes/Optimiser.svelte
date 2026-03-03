<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { sharpless } from '$lib/index';
  import type { OptimisedImage, SharplessTransform } from '$lib/index';
  import { createZipFile } from './createZipFile';

  // ─────────────────────────────────────────────────────────────
  // CONFIG
  // ─────────────────────────────────────────────────────────────
  const HANDLE_SIZE = 12;
  const MIN_CROP_SIZE = 20;

  let cropInitialised = false;
  let MAX_CANVAS_WIDTH = 480;
  let MAX_CANVAS_HEIGHT = 320;

  // ─────────────────────────────────────────────────────────────
  // STATE
  // ─────────────────────────────────────────────────────────────
  let isMounted = false;

  let file: File | null = $state(null);
  let fileInput: HTMLInputElement | null = $state(null);
  let imageBitmap: ImageBitmap | null = $state(null);

  let previewCanvas: HTMLCanvasElement | null = $state(null);
  let overlayCanvas: HTMLCanvasElement | null = $state(null);
  // let histCanvas: HTMLCanvasElement | null = null;

  let originalFileSize = $state(0);
  let results: OptimisedImage[] = $state([]);
  let loading = $state(false);
  let error: string | null = $state(null);

  // UI controls
  let quality = $state(0.82);
  let webpQuality = $state(0.82);
  let jpegQuality = $state(0.82);

  let brightness = $state(1);
  let contrast = $state(1);
  let blur = $state(0);
  let grayscale = $state(false);

  // Rotation is supported in preview + pipeline mapping
  let rotation = $state(0); // degrees
  let zoom = $state(1);

  let aspect = $state<'free' | '1:1' | '4:3' | '16:9' | '3:2'>('free');

  // Crop rectangle is in CANVAS CSS PIXELS
  let crop = $state({ x: 60, y: 60, width: 200, height: 150 });

  // Canvas sizing model (CSS pixels as source of truth)
  let dpr = $state(1);
  let canvasCSS = { w: 0, h: 0 };

  // Fit transform state
  let baseScale = 1; // canvasCSS -> image pixels (fit)
  let drawOffset = { x: 0, y: 0 }; // in CSS pixels, for centered image

  // Interaction
  let activeHandle: string | null = null;
  let dragStart = { x: 0, y: 0 };
  let initialCrop = { x: 0, y: 0, width: 0, height: 0 };

  // Debounce + async race guard
  let debounceTimer: ReturnType<typeof setTimeout>;
  let previewJob = 0;

  // ─────────────────────────────────────────────────────────────
  // PREVIEW PIPELINE (debounced + stale guarded)
  // ─────────────────────────────────────────────────────────────
  let previewURL: string | null = $state(null);

  onDestroy(() => {
    clearTimeout(debounceTimer);

    // avoid leaks
    if (previewURL) URL.revokeObjectURL(previewURL);
    for (const r of results) {
      if ((r as any).url) URL.revokeObjectURL((r as any).url);
    }
  });

  // ─────────────────────────────────────────────────────────────
  // HELPERS
  // ─────────────────────────────────────────────────────────────
  const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

  const accentColor = () =>
    getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim() || '#3b82f6';

  function getAspectRatio() {
    if (aspect !== 'free') {
      const [w, h] = aspect.split(':').map(Number);
      return w / h;
    }
    // “free” = match the image, if loaded
    if (imageBitmap) return imageBitmap.width / imageBitmap.height;
    return MAX_CANVAS_WIDTH / MAX_CANVAS_HEIGHT;
  }

  // ✅ snap crop box to selected aspect (ONLY for non-free)
  function snapCropToAspect() {
    if (aspect === 'free') return;
    const r = getAspectRatio();
    if (!r) return;

    const CW = canvasCSS.w;
    const CH = canvasCSS.h;
    if (CW <= 0 || CH <= 0) return;

    // keep current center
    const cx = crop.x + crop.width / 2;
    const cy = crop.y + crop.height / 2;

    let w = crop.width;
    let h = crop.height;

    // adjust minimally to match ratio
    if (w / h > r) w = h * r;
    else h = w / r;

    w = Math.max(w, MIN_CROP_SIZE);
    h = Math.max(h, MIN_CROP_SIZE);

    // fit inside canvas
    const fitScale = Math.min(CW / w, CH / h, 1);
    w *= fitScale;
    h *= fitScale;

    let x = cx - w / 2;
    let y = cy - h / 2;

    x = clamp(x, 0, CW - w);
    y = clamp(y, 0, CH - h);

    crop = { x, y, width: w, height: h };
  }

  function setupHiDPICanvas(canvas: HTMLCanvasElement, cssW: number, cssH: number) {
    dpr = window.devicePixelRatio || 1;

    canvasCSS.w = cssW;
    canvasCSS.h = cssH;

    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Always render in CSS coordinates
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
  }

  function getPointerCSS(e: PointerEvent, canvas: HTMLCanvasElement) {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function reset2D(ctx: CanvasRenderingContext2D) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvasCSS.w, canvasCSS.h);
  }

  // ─────────────────────────────────────────────────────────────
  // CANVAS SIZING + FIT
  // ─────────────────────────────────────────────────────────────
  async function resizeCanvasToAspect() {
    if (!isMounted || !previewCanvas || !overlayCanvas) return;
    await tick();

    const ratio = getAspectRatio();

    let newW = MAX_CANVAS_WIDTH;
    let newH = newW / ratio;
    if (newH > MAX_CANVAS_HEIGHT) {
      newH = MAX_CANVAS_HEIGHT;
      newW = newH * ratio;
    }

    setupHiDPICanvas(previewCanvas, newW, newH);
    setupHiDPICanvas(overlayCanvas, newW, newH);

    if (!imageBitmap) return;

    // Fit image to canvas in CSS pixels (no zoom)
    const iw = imageBitmap.width;
    const ih = imageBitmap.height;

    baseScale = Math.min(newW / iw, newH / ih);
    const drawW = iw * baseScale;
    const drawH = ih * baseScale;

    drawOffset.x = (newW - drawW) / 2;
    drawOffset.y = (newH - drawH) / 2;

    // ✅ IMPORTANT CHANGE:
    // Only create an initial crop once per image.
    // After that, keep crop and just clamp it into bounds when canvas changes.
    if (!cropInitialised) {
      const size = Math.min(drawW, drawH) * 0.6;
      crop = {
        x: Math.round((newW - size) / 2),
        y: Math.round((newH - size) / 2),
        width: Math.round(size),
        height: Math.round(size)
      };
      cropInitialised = true;
    } else {
      const w = clamp(crop.width, MIN_CROP_SIZE, newW);
      const h = clamp(crop.height, MIN_CROP_SIZE, newH);
      const x = clamp(crop.x, 0, newW - w);
      const y = clamp(crop.y, 0, newH - h);
      crop = { x, y, width: w, height: h };
    }

    draw();
  }

  // ─────────────────────────────────────────────────────────────
  // DRAW (PREVIEW + OVERLAY)
  // ─────────────────────────────────────────────────────────────
  function draw() {
    drawPreview();
    drawOverlay();
  }

  function drawPreview() {
    if (!previewCanvas || !imageBitmap) return;
    const ctx = previewCanvas.getContext('2d');
    if (!ctx) return;

    reset2D(ctx);

    const iw = imageBitmap.width;
    const ih = imageBitmap.height;

    const scale = baseScale * zoom;
    const cw = canvasCSS.w;
    const ch = canvasCSS.h;

    ctx.save();
    ctx.translate(cw / 2, ch / 2);
    ctx.rotate((rotation * Math.PI) / 180);

    const filters: string[] = [];
    if (brightness !== 1) filters.push(`brightness(${brightness})`);
    if (contrast !== 1) filters.push(`contrast(${contrast})`);
    if (blur > 0) filters.push(`blur(${blur}px)`);
    if (grayscale) filters.push(`grayscale(100%)`);
    ctx.filter = filters.join(' ');

    const drawW = iw * scale;
    const drawH = ih * scale;
    ctx.drawImage(imageBitmap, -drawW / 2, -drawH / 2, drawW, drawH);

    ctx.restore();
  }

  function drawOverlay() {
    if (!overlayCanvas) return;
    const ctx = overlayCanvas.getContext('2d');
    if (!ctx) return;

    reset2D(ctx);

    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(0, 0, canvasCSS.w, canvasCSS.h);
    ctx.clearRect(crop.x, crop.y, crop.width, crop.height);

    ctx.strokeStyle = accentColor();
    ctx.lineWidth = 2;
    ctx.strokeRect(crop.x, crop.y, crop.width, crop.height);

    const handles = [
      [crop.x, crop.y],
      [crop.x + crop.width / 2, crop.y],
      [crop.x + crop.width, crop.y],
      [crop.x, crop.y + crop.height / 2],
      [crop.x + crop.width, crop.y + crop.height / 2],
      [crop.x, crop.y + crop.height],
      [crop.x + crop.width / 2, crop.y + crop.height],
      [crop.x + crop.width, crop.y + crop.height]
    ];

    ctx.fillStyle = accentColor();
    for (const [hx, hy] of handles) {
      ctx.fillRect(hx - HANDLE_SIZE / 2, hy - HANDLE_SIZE / 2, HANDLE_SIZE, HANDLE_SIZE);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // CROP INTERACTION (CSS COORDS ONLY)
  // ─────────────────────────────────────────────────────────────
  function hitHandle(x: number, y: number) {
    const corners: Record<string, [number, number]> = {
      nw: [crop.x, crop.y],
      n: [crop.x + crop.width / 2, crop.y],
      ne: [crop.x + crop.width, crop.y],
      w: [crop.x, crop.y + crop.height / 2],
      e: [crop.x + crop.width, crop.y + crop.height / 2],
      sw: [crop.x, crop.y + crop.height],
      s: [crop.x + crop.width / 2, crop.y + crop.height],
      se: [crop.x + crop.width, crop.y + crop.height]
    };

    for (const [key, [hx, hy]] of Object.entries(corners)) {
      if (Math.abs(x - hx) <= HANDLE_SIZE && Math.abs(y - hy) <= HANDLE_SIZE) return key;
    }

    return x > crop.x && x < crop.x + crop.width && y > crop.y && y < crop.y + crop.height ? 'move' : null;
  }

  function startCropInteraction(e: PointerEvent) {
    if (!overlayCanvas) return;
    const p = getPointerCSS(e, overlayCanvas);
    activeHandle = hitHandle(p.x, p.y);
    dragStart = p;
    initialCrop = { ...crop };
    overlayCanvas.setPointerCapture(e.pointerId);
  }

  function moveCropInteraction(e: PointerEvent) {
    if (!activeHandle || !overlayCanvas) return;

    const p = getPointerCSS(e, overlayCanvas);
    const dx = p.x - dragStart.x;
    const dy = p.y - dragStart.y;

    const CW = canvasCSS.w;
    const CH = canvasCSS.h;

    const start = initialCrop;

    const r = aspect === 'free' ? null : getAspectRatio();

    // MOVE
    if (activeHandle === 'move') {
      crop = {
        x: clamp(start.x + dx, 0, CW - start.width),
        y: clamp(start.y + dy, 0, CH - start.height),
        width: start.width,
        height: start.height
      };
      draw();
      return;
    }

    let left = start.x;
    let top = start.y;
    let right = start.x + start.width;
    let bottom = start.y + start.height;

    const isN = activeHandle.includes('n');
    const isS = activeHandle.includes('s');
    const isW = activeHandle.includes('w');
    const isE = activeHandle.includes('e');

    if (!r) {
      // FREE aspect (your original behavior)
      if (isN) top += dy;
      if (isS) bottom += dy;
      if (isW) left += dx;
      if (isE) right += dx;

      left = clamp(left, 0, CW);
      top = clamp(top, 0, CH);
      right = clamp(right, left + MIN_CROP_SIZE, CW);
      bottom = clamp(bottom, top + MIN_CROP_SIZE, CH);

      crop = { x: left, y: top, width: right - left, height: bottom - top };
      draw();
      return;
    }

    // ───────────────────────────────
    // LOCKED ASPECT (clean version)
    // ───────────────────────────────

    // Determine dominant drag axis
    const useWidth = Math.abs(dx) > Math.abs(dy);

    // Opposite corner anchor
    const anchorX = isW ? right : left;
    const anchorY = isN ? bottom : top;

    let newW = start.width;
    let newH = start.height;

    if (useWidth) {
      // width driven
      const delta = isW ? -dx : dx;
      newW = clamp(start.width + delta, MIN_CROP_SIZE, CW);
      newH = newW / r;
    } else {
      // height driven
      const delta = isN ? -dy : dy;
      newH = clamp(start.height + delta, MIN_CROP_SIZE, CH);
      newW = newH * r;
    }

    // Fit inside canvas while preserving ratio
    const fit = Math.min(
      CW / newW,
      CH / newH,
      1
    );
    newW *= fit;
    newH *= fit;

    // Rebuild rect from anchor
    const x = isW ? anchorX - newW : anchorX;
    const y = isN ? anchorY - newH : anchorY;

    crop = {
      x: clamp(x, 0, CW - newW),
      y: clamp(y, 0, CH - newH),
      width: newW,
      height: newH
    };

    draw();
  }

  function endCropInteraction(e?: PointerEvent) {
    if (!overlayCanvas) return;
    if (e) {
      try {
        overlayCanvas.releasePointerCapture(e.pointerId);
      } catch {}
    }
    activeHandle = null;
  }

  // ─────────────────────────────────────────────────────────────
  // COORD MAPPING: CANVAS CROP (CSS) -> ROTATED-IN-PLACE IMAGE CROP (PIXELS)
  // ─────────────────────────────────────────────────────────────

  function canvasPointToImage(px: number, py: number) {
    if (!imageBitmap) return { x: 0, y: 0 };

    const iw = imageBitmap.width;
    const ih = imageBitmap.height;

    const cx = canvasCSS.w / 2;
    const cy = canvasCSS.h / 2;

    const x = px - cx;
    const y = py - cy;

    const a = (-rotation * Math.PI) / 180;
    const cos = Math.cos(a);
    const sin = Math.sin(a);

    const rx = x * cos - y * sin;
    const ry = x * sin + y * cos;

    const scale = baseScale * zoom;
    return { x: rx / scale + iw / 2, y: ry / scale + ih / 2 };
  }

  function imagePointToRotatedInPlace(ix: number, iy: number, iw: number, ih: number, rotationDeg: number) {
    const rad = (rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    const cx = iw / 2;
    const cy = ih / 2;

    const x = ix - cx;
    const y = iy - cy;

    const rx = x * cos - y * sin;
    const ry = x * sin + y * cos;

    return { x: rx + cx, y: ry + cy };
  }

  function cropToRotatedInPlaceImageRect(c: { x: number; y: number; width: number; height: number }) {
    if (!imageBitmap) return null;

    const iw = imageBitmap.width;
    const ih = imageBitmap.height;

    const p1 = canvasPointToImage(c.x, c.y);
    const p2 = canvasPointToImage(c.x + c.width, c.y);
    const p3 = canvasPointToImage(c.x + c.width, c.y + c.height);
    const p4 = canvasPointToImage(c.x, c.y + c.height);

    const r1 = imagePointToRotatedInPlace(p1.x, p1.y, iw, ih, rotation);
    const r2 = imagePointToRotatedInPlace(p2.x, p2.y, iw, ih, rotation);
    const r3 = imagePointToRotatedInPlace(p3.x, p3.y, iw, ih, rotation);
    const r4 = imagePointToRotatedInPlace(p4.x, p4.y, iw, ih, rotation);

    let minX = Math.min(r1.x, r2.x, r3.x, r4.x);
    let maxX = Math.max(r1.x, r2.x, r3.x, r4.x);
    let minY = Math.min(r1.y, r2.y, r3.y, r4.y);
    let maxY = Math.max(r1.y, r2.y, r3.y, r4.y);

    minX = clamp(minX, 0, iw);
    maxX = clamp(maxX, 0, iw);
    minY = clamp(minY, 0, ih);
    maxY = clamp(maxY, 0, ih);

    return {
      x: minX,
      y: minY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY)
    };
  }

  // ─────────────────────────────────────────────────────────────
  // FILE HANDLERS
  // ─────────────────────────────────────────────────────────────
  async function handleFileChange(e: Event) {
    const input = e.target as HTMLInputElement;
    const selected = input.files?.[0];
    if (selected) await loadFile(selected);
  }

  async function loadFile(f: File) {
    file = f;
    originalFileSize = f.size;

    for (const r of results) {
      if ((r as any).url) URL.revokeObjectURL((r as any).url);
    }
    results = [];
    error = null;

    cropInitialised = false;

    imageBitmap = await createImageBitmap(f);
    await resizeCanvasToAspect();

    // if a fixed aspect is selected, snap crop immediately after load
    snapCropToAspect();

    updatePreview();
  }

  async function handleDrop(e: DragEvent) {
    e.preventDefault();
    const files = e.dataTransfer?.files;
    if (!files?.length) return;

    const f = files[0];
    if (!f.type.startsWith('image/')) {
      error = 'Please drop an image file.';
      return;
    }

    await loadFile(f);
  }

  function handleDragOver(e: DragEvent) {
    e.preventDefault();
    const dz = e.currentTarget as HTMLElement;
    dz.classList.add('dragover');
    clearTimeout((dz as any)._leaveTimer);
    (dz as any)._leaveTimer = setTimeout(() => dz.classList.remove('dragover'), 200);
  }

  // ─────────────────────────────────────────────────────────────
  // PREVIEW PIPELINE (debounced + stale guarded)
  // ─────────────────────────────────────────────────────────────
  async function updatePreview() {
    if (!file || !imageBitmap) return;

    const job = ++previewJob;

    try {
      const pipeline: SharplessTransform[] = [];

      if (rotation) pipeline.push({ type: 'rotate', angle: rotation } as const);

      const imgCrop = cropToRotatedInPlaceImageRect(crop);
      if (imgCrop && imgCrop.width > 1 && imgCrop.height > 1) {
        pipeline.push({ type: 'crop', ...imgCrop } as const);
      }

      pipeline.push({ type: 'filter', brightness, contrast, blur, grayscale } as const);

      const [preview] = await sharpless(file, {
        quality,
        formats: ['image/webp'],
        targets: [{ width: 480, label: 'preview' }],
        pipeline
      });

      if (job !== previewJob) return;

      if (previewURL) URL.revokeObjectURL(previewURL);
      previewURL = URL.createObjectURL(preview.blob);
    } catch (err) {
      console.error(err);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // FINAL OPTIMISE
  // ─────────────────────────────────────────────────────────────
  async function optimise() {
    if (!file || !imageBitmap) {
      error = 'Please select an image first.';
      return;
    }

    loading = true;

    for (const r of results) {
      if ((r as any).url) URL.revokeObjectURL((r as any).url);
    }
    results = [];
    error = null;

    try {
      const pipeline: SharplessTransform[] = [];

      if (rotation) pipeline.push({ type: 'rotate', angle: rotation } as const);

      const imgCrop = cropToRotatedInPlaceImageRect(crop);
      if (imgCrop && imgCrop.width > 1 && imgCrop.height > 1) {
        pipeline.push({ type: 'crop', ...imgCrop } as const);
      }

      pipeline.push({ type: 'filter', brightness, contrast, blur, grayscale } as const);

      const raw = await sharpless(file, {
        quality: 1,
        formats: [
          { type: 'image/webp', quality: webpQuality },
          { type: 'image/jpeg', quality: jpegQuality }
        ],
        targets: [
          { width: 480, label: 'mobile' },
          { width: 1024, label: 'tablet' },
          { width: 1920, label: 'desktop' }
        ],
        pipeline
      });

      results = raw.map((r) => ({
        ...r,
        url: URL.createObjectURL(r.blob),
        saving: Math.round((1 - r.size / originalFileSize) * 100)
      }));
    } catch (err) {
      error = (err as Error).message;
    } finally {
      loading = false;
    }
  }

  // ─────────────────────────────────────────────────────────────
  // EXPORTS
  // ─────────────────────────────────────────────────────────────
  function downloadImage(result: OptimisedImage) {
    const ext = result.format === 'image/webp' ? 'webp' : 'jpg';
    const fileName = `${result.label}.${ext}`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(result.blob);
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  async function downloadAll() {
    if (!results.length) return;

    const files = results.map((r) => {
      const ext = r.format === 'image/webp' ? 'webp' : 'jpg';
      const name = `${r.label}.${ext}`;
      return { name, blob: r.blob };
    });

    const zipBlob = await createZipFile(files);
    const zipURL = URL.createObjectURL(zipBlob);
    const a = document.createElement('a');
    a.href = zipURL;
    a.download = `${file?.name?.split('.')[0] || 'images'}-sharpless.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();

    setTimeout(() => URL.revokeObjectURL(zipURL), 5000);
  }

  async function copySrcset() {
    if (!results.length) return;

    const srcset = results
      .map((r) => `${r.label}.${r.format === 'image/webp' ? 'webp' : 'jpg'} ${r.width}w`)
      .join(', ');

    const markup = `<img src="${results[0].label}.jpg" srcset="${srcset}" alt="">`;

    try {
      await navigator.clipboard.writeText(markup);
      alert('✅ Copied <img srcset> markup to clipboard!');
    } catch (err) {
      console.warn('Clipboard not available, fallback:', err);
      prompt('Copy markup manually:', markup);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // REACTIVITY
  // ─────────────────────────────────────────────────────────────
  onMount(() => {
    isMounted = true;

    const update = () => {
      MAX_CANVAS_WIDTH = Math.min(window.innerWidth * 0.9, 640);
      MAX_CANVAS_HEIGHT = Math.min(window.innerHeight * 0.5, 480);
      if (file && imageBitmap) resizeCanvasToAspect();
    };

    update();
    window.addEventListener('resize', update);

    onDestroy(() => window.removeEventListener('resize', update));
  });

  // regular controls effect: draw + preview only
  $effect(() => {
    brightness;
    contrast;
    blur;
    grayscale;
    rotation;
    zoom;
    crop.x;
    crop.y;
    crop.width;
    crop.height;

    if (!file || !imageBitmap || !isMounted) return;

    draw();

    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(updatePreview, 250);
  });

  // ✅ aspect effect: resize, then snap crop, then redraw + preview
  $effect(() => {
    (async () => {
      if (!isMounted || !imageBitmap) return;
      aspect;

      await tick();
      await resizeCanvasToAspect();

      snapCropToAspect();
      draw();

      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(updatePreview, 250);
    })();
  });
</script>

<div class="container">
  <button
    class="dropzone"
    tabindex="0"
    ondragover={handleDragOver}
    ondrop={handleDrop}
    onclick={() => fileInput?.click()}
  >
    <p class="drop-text">� Drop an image here or click to upload</p>
    <input
      type="file"
      accept="image/*"
      bind:this={fileInput}
      onchange={handleFileChange}
      style="display:none;"
    />
  </button>

  <div class="editor">
    <div class="preview">
      <div class="canvas-stack-wrapper">
        <div class="canvas-stack">
          <canvas bind:this={previewCanvas}></canvas>
          <canvas
            bind:this={overlayCanvas}
            class="crop-overlay"
            onpointerdown={startCropInteraction}
            onpointermove={moveCropInteraction}
            onpointerup={endCropInteraction}
            onpointerleave={endCropInteraction}
          ></canvas>
        </div>
      </div>
    </div>

    <!--
    <div class="histogram-container">
      <canvas bind:this={histCanvas} width="256" height="100"></canvas>
    </div>
    -->

    <div class="canvas-info">
      {#if imageBitmap}
        <p class="text-muted" style="text-align:center; margin-top:0.5rem;">
          Canvas: {Math.round(canvasCSS.w)}x{Math.round(canvasCSS.h)} (CSS px) | DPR: {dpr.toFixed(2)} |
          Image: {imageBitmap.width}x{imageBitmap.height}
        </p>
      {/if}
    </div>

    <div class="controls">
      <label>Quality <input type="range" min="0.3" max="1" step="0.01" bind:value={quality} /></label>
      <label>Brightness <input type="range" min="0.5" max="1.5" step="0.01" bind:value={brightness} /></label>
      <label>Contrast <input type="range" min="0.5" max="1.5" step="0.01" bind:value={contrast} /></label>
      <label>Blur <input type="range" min="0" max="5" step="0.1" bind:value={blur} /></label>
      <label>Grayscale <input type="checkbox" bind:checked={grayscale} /></label>

      <label>Rotation <input type="range" min="-180" max="180" step="1" bind:value={rotation} /></label>
      <label>Zoom <input type="range" min="1" max="3" step="0.01" bind:value={zoom} /></label>

      <label>
        Aspect ratio
        <select bind:value={aspect}>
          <option value="free">Free</option>
          <option value="1:1">1:1</option>
          <option value="4:3">4:3</option>
          <option value="16:9">16:9</option>
          <option value="3:2">3:2</option>
        </select>
      </label>
    </div>

    <div class="quality-controls">
      <h3>Output Quality</h3>
      <div class="format-quality">
        <label for="webp-quality">WebP: {Math.round(webpQuality * 100)}%</label>
        <input id="webp-quality" type="range" min="0.3" max="1" step="0.01" bind:value={webpQuality} />
      </div>
      <div class="format-quality">
        <label for="jpeg-quality">JPEG: {Math.round(jpegQuality * 100)}%</label>
        <input type="range" min="0.3" max="1" step="0.01" bind:value={jpegQuality} />
      </div>
    </div>

    <div class="actions">
      <button onclick={optimise} disabled={loading}>{loading ? 'Processing…' : 'Optimise Image'}</button>
    </div>

    {#if error}<p class="error">{error}</p>{/if}
  </div>

  {#if results.length}
    <h2>Optimised Variants</h2>
    <div class="export-grid">
      {#each results as img}
        <div class="export-card">
          <img src={img.url} alt={img.label} />
          <div class="export-info">
            <h3>{img.label.toUpperCase()}</h3>
            <p>{img.format.replace('image/', '').toUpperCase()}</p>
            <p>{img.width}×{img.height}</p>
            <p>{(img.size / (1024 * 1024)).toFixed(2)} MB</p>
            <p class="saving">-{img.saving}% smaller</p>
          </div>
          <button class="export-btn" onclick={() => downloadImage(img)}>⬇ Download</button>
        </div>
      {/each}
    </div>

    <div class="export-actions">
      <button class="export-all" onclick={downloadAll}>� Download All as ZIP</button>
      <button class="export-copy" onclick={copySrcset}>� Copy &lt;img srcset&gt;</button>
    </div>
  {/if}
</div>

<style>
  .container {
    width: 100%;
    max-width: 1200px; /* or remove entirely */
    margin: 0 auto;
  }

   /* ─────────────── Dropzone ─────────────── */
  .dropzone {
    width: 100%;
    border: 2px dashed var(--color-border);
    border-radius: var(--radius);
    padding: 2rem;
    text-align: center;
    cursor: pointer;
    background: var(--color-surface);
    color: var(--color-text-muted);
    transition: all 0.25s ease;
  }

  .dropzone:hover {
    background: var(--color-focus);
    color: var(--color-text);
  }

  :global(.dropzone.dragover) {
    border-color: var(--color-accent);
    background: rgba(59, 130, 246, 0.1);
  }

  .drop-text {
    font-size: 1rem;
    user-select: none;
  }

  /* ─────────────── Editor Wrapper ─────────────── */
  .editor {
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius);
    padding: 1.5rem;
    margin-top: 1rem;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.05);
  }

  /* ─────────────── Canvas Stack ─────────────── */
  .canvas-stack-wrapper {
    display: flex;
    justify-content: center;
    align-items: center;
    width: 100%;
  }

  .canvas-stack {
    position: relative;
    background: var(--color-bg);
    border-radius: var(--radius);
    overflow: hidden;
    line-height: 0;
    text-align: center;
  }

  .canvas-stack canvas {
    display: block;
    height: auto;
    border-radius: var(--radius);
  }

  .canvas-stack .crop-overlay {
    position: absolute;
    inset: 0;
    background: transparent !important;
    cursor: crosshair;
    touch-action: none;
    z-index: 2;
  }

  .canvas-stack .crop-overlay:active {
    cursor: grabbing;
  }

  .canvas-info {
    text-align: center;
    font-size: 0.85rem;
    color: var(--color-text-muted);
    margin-top: 0.5rem;
  }

  /* ─────────────── Controls ─────────────── */
  .controls {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 1rem;
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius);
    padding: 1.25rem;
    margin-top: 1.25rem;
  }

  .controls label {
    display: flex;
    flex-direction: column;
    font-weight: 600;
    color: var(--color-text);
    gap: 0.3rem;
    user-select: none;
  }

  .controls input[type='range'],
  .controls select,
  .controls input[type='checkbox'] {
    accent-color: var(--color-accent);
    cursor: pointer;
  }

  /* ─────────────── Buttons ─────────────── */
  .actions {
    display: flex;
    justify-content: center;
    gap: 1rem;
    margin-top: 1.5rem;
  }

  button {
    background: var(--color-accent);
    color: white;
    border: none;
    border-radius: var(--radius);
    padding: 0.75rem 1.25rem;
    cursor: pointer;
    font-weight: 500;
    transition: background var(--transition);
  }

  button:hover {
    background: var(--color-accent-hover);
  }

  button:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .error {
    color: var(--color-danger);
    text-align: center;
    margin-top: 1rem;
  }

  /* ─────────────── Output Quality ─────────────── */
  .quality-controls {
    margin-top: 1.25rem;
    border: 1px solid var(--color-border);
    border-radius: var(--radius);
    padding: 1rem;
  }

  .quality-controls h3 {
    margin: 0 0 0.75rem 0;
  }

  .format-quality {
    display: grid;
    gap: 0.5rem;
    margin-bottom: 0.75rem;
  }

  /* ─────────────── Optimised Grid ─────────────── */
  .export-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
    gap: 1.5rem;
    margin-top: 1.5rem;
  }

  .export-card {
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius);
    padding: 1rem;
    text-align: center;
    transition: transform 0.15s ease;
  }

  .export-card:hover {
    transform: translateY(-2px);
    border-color: var(--color-accent);
  }

  .export-card img {
    max-width: 100%;
    border-radius: var(--radius);
    margin-bottom: 0.75rem;
  }

  .export-info h3 {
    margin: 0.25rem 0;
    font-size: 1rem;
    color: var(--color-text);
  }

  .export-info p {
    margin: 0;
    color: var(--color-text-muted);
    font-size: 0.9rem;
  }

  .export-btn {
    background: var(--color-accent);
    color: white;
    border: none;
    border-radius: var(--radius);
    padding: 0.4rem 0.8rem;
    cursor: pointer;
    margin-top: 0.6rem;
    font-size: 0.9rem;
  }

  .export-btn:hover {
    background: var(--color-accent-hover);
  }

  .export-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 1rem;
    justify-content: center;
    margin-top: 2rem;
  }

  .export-all,
  .export-copy {
    background: var(--color-accent);
    color: white;
    border: none;
    border-radius: var(--radius);
    padding: 0.6rem 1rem;
    cursor: pointer;
    font-weight: 500;
  }

  .export-copy {
    background: var(--color-focus);
    color: var(--color-text);
  }

  .export-all:hover {
    background: var(--color-accent-hover);
  }

  /*
  .histogram-container {
    margin-top: 1rem;
    width: 100%;
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: var(--radius);
    padding: 0.25rem;
  }

  .histogram-container canvas {
    width: 100%;
    height: auto;
    display: block;
  }
  */

  @media (max-width: 700px) {
    .controls {
      grid-template-columns: 1fr;
    }

    button {
      width: 100%;
    }

    .dropzone {
      padding: 1.5rem;
    }
  }
</style>