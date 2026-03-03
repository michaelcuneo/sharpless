import type { OptimisedImage } from './index';

export interface SrcSetOptions {
	sizes?: string;
	format?: string;
	sort?: boolean;
}

export function generateSrcSet(
	images: OptimisedImage[],
	opts: SrcSetOptions = {}
): { srcset: string; sizes: string } {
	if (!images.length) return { srcset: '', sizes: '' };

	const { format, sizes = '(max-width: 800px) 100vw, 800px', sort = true } = opts;
	let filtered = format ? images.filter((i) => i.format === format) : images;
	if (sort) filtered = filtered.sort((a, b) => a.width - b.width);

	const srcset = filtered.map((v) => `${v.url ?? ''} ${v.width}w`).join(', ');
	return { srcset, sizes };
}

export function generateAllSrcSets(
	images: OptimisedImage[],
	sizes = '(max-width: 800px) 100vw, 800px'
) {
	const groups: Record<string, OptimisedImage[]> = {};
	for (const img of images) {
		if (!groups[img.format]) groups[img.format] = [];
		groups[img.format].push(img);
	}

	const all: Record<string, { srcset: string; sizes: string }> = {};
	for (const [format, imgs] of Object.entries(groups)) {
		all[format] = generateSrcSet(imgs, { format, sizes });
	}
	return all;
}

export default generateSrcSet;
