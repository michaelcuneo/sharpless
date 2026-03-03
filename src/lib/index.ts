/**
 * @module @michaelcuneo/sharpless
 * @description Sharpless — a zero-dependency, Web-native image optimisation engine with full transform pipeline.
 */

export type SharplessTransform =
	| { type: 'resize'; width?: number; height?: number; fit?: 'cover' | 'contain' | 'fill' }
	| { type: 'crop'; x: number; y: number; width: number; height: number }
	| { type: 'rotate'; angle: number }
	| { type: 'flip'; axis: 'horizontal' | 'vertical' }
	| { type: 'filter'; brightness?: number; contrast?: number; blur?: number; grayscale?: boolean };

export type Format = 'image/webp' | 'image/jpeg' | 'image/avif' | 'image/png';

export interface Target {
	width: number;
	label: string;
}

export type FormatOption = Format | { type: Format; quality: number };

export interface OptimiseOptions {
	targets?: Target[];
	formats?: FormatOption[];
	quality?: number;
	pipeline?: SharplessTransform[];
	store?: (result: OptimisedImage) => Promise<string>;
}

export interface OptimisedImage {
	label: string;
	format: Format;
	saving?: number;
	width: number;
	height: number;
	size: number;
	blob: Blob;
	url?: string;
}

/** Small helpers */
const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

function get2d(canvas: OffscreenCanvas) {
	const ctx = canvas.getContext('2d');
	if (!ctx) throw new Error('Sharpless: failed to get 2D context');
	return ctx;
}

function makeCanvas(w: number, h: number) {
	const cw = Math.max(1, Math.round(w));
	const ch = Math.max(1, Math.round(h));
	return new OffscreenCanvas(cw, ch);
}

/**
 * Compute source rect for "cover"/"contain"/"fill".
 * Destination is always (0,0,dw,dh).
 */
function computeFitRect(
	srcW: number,
	srcH: number,
	dstW: number,
	dstH: number,
	fit: 'cover' | 'contain' | 'fill'
) {
	// fill: stretch whole source into dest
	if (fit === 'fill') {
		return { sx: 0, sy: 0, sw: srcW, sh: srcH };
	}

	const srcAR = srcW / srcH;
	const dstAR = dstW / dstH;

	// contain: letterbox (use full source)
	// cover: crop source to fill dest
	const isCover = fit === 'cover';

	let sw = srcW;
	let sh = srcH;

	if (isCover) {
		// crop source so that scaled result fully covers destination
		if (srcAR > dstAR) {
			// source too wide -> crop width
			sw = srcH * dstAR;
			sh = srcH;
		} else {
			// source too tall -> crop height
			sw = srcW;
			sh = srcW / dstAR;
		}
	} else {
		// contain: keep full source, but we’ll just draw it into dest with letterboxing
		// For contain we DO NOT crop source; instead we compute scale & draw with offsets.
		// We handle that separately in resize.
		return { sx: 0, sy: 0, sw: srcW, sh: srcH };
	}

	const sx = (srcW - sw) / 2;
	const sy = (srcH - sh) / 2;

	return { sx, sy, sw, sh };
}

/**
 * Sequentially apply transform operations using OffscreenCanvas.
 * IMPORTANT: this version does NOT re-encode after each step.
 * It keeps pixels in canvases and only encodes when producing outputs.
 */
export async function applyTransforms(
	image: ImageBitmap,
	transforms: SharplessTransform[]
): Promise<ImageBitmap> {
	// Start: draw input bitmap to a working canvas
	let canvas = makeCanvas(image.width, image.height);
	{
		const ctx = get2d(canvas);
		ctx.drawImage(image, 0, 0);
	}

	for (const t of transforms) {
		switch (t.type) {
			case 'resize': {
				const srcW = canvas.width;
				const srcH = canvas.height;

				const dstW = Math.max(1, Math.round(t.width ?? srcW));
				const dstH = Math.max(1, Math.round(t.height ?? Math.round((srcH * dstW) / srcW)));

				const fit = t.fit ?? 'fill';

				const out = makeCanvas(dstW, dstH);
				const ctx = get2d(out);

				// contain = letterbox: draw scaled image centered with empty space
				if (fit === 'contain') {
					const scale = Math.min(dstW / srcW, dstH / srcH);
					const drawW = Math.round(srcW * scale);
					const drawH = Math.round(srcH * scale);
					const dx = Math.round((dstW - drawW) / 2);
					const dy = Math.round((dstH - drawH) / 2);
					ctx.drawImage(canvas, 0, 0, srcW, srcH, dx, dy, drawW, drawH);
				} else {
					// cover/fill: draw into full dest
					const { sx, sy, sw, sh } = computeFitRect(
						srcW,
						srcH,
						dstW,
						dstH,
						fit === 'cover' ? 'cover' : 'fill'
					);
					ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, dstW, dstH);
				}

				canvas = out;
				break;
			}

			case 'crop': {
				const srcW = canvas.width;
				const srcH = canvas.height;

				const x = clamp(Math.round(t.x), 0, srcW);
				const y = clamp(Math.round(t.y), 0, srcH);
				const w = clamp(Math.round(t.width), 1, srcW - x);
				const h = clamp(Math.round(t.height), 1, srcH - y);

				const out = makeCanvas(w, h);
				const ctx = get2d(out);
				ctx.drawImage(canvas, x, y, w, h, 0, 0, w, h);

				canvas = out;
				break;
			}

			case 'rotate': {
				// ✅ ROTATE IN PLACE: output canvas is same size as input.
				const w = canvas.width;
				const h = canvas.height;

				const out = makeCanvas(w, h);
				const ctx = get2d(out);

				ctx.translate(w / 2, h / 2);
				ctx.rotate((t.angle * Math.PI) / 180);
				ctx.drawImage(canvas, -w / 2, -h / 2);

				canvas = out;
				break;
			}

			case 'flip': {
				const w = canvas.width;
				const h = canvas.height;

				const out = makeCanvas(w, h);
				const ctx = get2d(out);

				ctx.save();
				if (t.axis === 'horizontal') {
					ctx.scale(-1, 1);
					ctx.drawImage(canvas, -w, 0);
				} else {
					ctx.scale(1, -1);
					ctx.drawImage(canvas, 0, -h);
				}
				ctx.restore();

				canvas = out;
				break;
			}

			case 'filter': {
				const w = canvas.width;
				const h = canvas.height;

				const out = makeCanvas(w, h);
				const ctx = get2d(out);

				const filters: string[] = [];
				if (t.brightness !== undefined) filters.push(`brightness(${t.brightness})`);
				if (t.contrast !== undefined) filters.push(`contrast(${t.contrast})`);
				if (t.blur !== undefined) filters.push(`blur(${t.blur}px)`);
				if (t.grayscale) filters.push(`grayscale(100%)`);

				ctx.filter = filters.join(' ');
				ctx.drawImage(canvas, 0, 0);

				canvas = out;
				break;
			}
		}
	}

	// Convert final canvas to ImageBitmap ONCE.
	// NOTE: We deliberately convert to PNG here to avoid extra loss between stages.
	// The final output encoding happens in sharpless() per requested format/quality.
	const finalBlob = await canvas.convertToBlob({ type: 'image/png' });
	return await createImageBitmap(finalBlob);
}

/**
 * Main Sharpless optimiser entrypoint.
 * Applies a transform pipeline, scales to multiple targets, and exports in multiple formats.
 */
export async function sharpless(
	input: File | Blob | ArrayBuffer | Uint8Array,
	options: OptimiseOptions = {}
): Promise<OptimisedImage[]> {
	const {
		targets = [
			{ width: 480, label: 'mobile' },
			{ width: 1024, label: 'tablet' },
			{ width: 3840, label: '4k' }
		],
		formats = ['image/webp', 'image/jpeg'],
		quality = 0.82,
		pipeline = [],
		store
	} = options;

	const blob = input instanceof Blob ? input : new Blob([input]);
	let image = await createImageBitmap(blob);

	// Apply pipeline (now rotate is in-place, resize.fit works, no per-step loss)
	if (pipeline.length > 0) image = await applyTransforms(image, pipeline);

	const outputs: OptimisedImage[] = [];

	for (const target of targets) {
		const scale = target.width / image.width;
		const height = Math.max(1, Math.round(image.height * scale));

		const canvas = makeCanvas(target.width, height);
		const ctx = get2d(canvas);
		ctx.drawImage(image, 0, 0, target.width, height);

		for (const fmt of formats) {
			// Support both "string" and "{ type, quality }" formats
			const format = typeof fmt === 'string' ? fmt : fmt.type;
			const fmtQuality = typeof fmt === 'string' ? quality : (fmt.quality ?? quality);

			const outBlob = await canvas.convertToBlob({ type: format, quality: fmtQuality });

			const result: OptimisedImage = {
				label: target.label,
				format: format as Format,
				width: target.width,
				height,
				size: outBlob.size,
				blob: outBlob
			};

			if (store) {
				try {
					result.url = await store(result);
				} catch (err) {
					console.warn('Sharpless: store callback failed for', format, target.label, err);
				}
			}

			outputs.push(result);
		}
	}

	return outputs;
}

export default { sharpless, applyTransforms };
