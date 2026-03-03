import type { OptimisedImage } from './index';

export interface PictureOptions {
	alt?: string;
	sizes?: string;
	className?: string;
	includeDimensions?: boolean;
	fallbackFormat?: 'image/jpeg' | 'image/webp' | 'image/avif' | 'image/png';
}

function groupByFormat(images: OptimisedImage[]): Record<string, OptimisedImage[]> {
	const groups: Record<string, OptimisedImage[]> = {};
	for (const img of images) {
		if (!groups[img.format]) groups[img.format] = [];
		groups[img.format].push(img);
	}
	return groups;
}

export function generatePictureTag(images: OptimisedImage[], opts: PictureOptions = {}): string {
	if (!images.length) return '';

	const {
		alt = '',
		sizes = '(max-width: 800px) 100vw, 800px',
		className = '',
		includeDimensions = true,
		fallbackFormat = 'image/jpeg'
	} = opts;

	const grouped = groupByFormat(images);
	const picture: string[] = ['<picture>'];

	for (const [format, variants] of Object.entries(grouped)) {
		const srcset = variants.map((v) => `${v.url ?? ''} ${v.width}w`).join(', ');
		picture.push(`  <source type="${format}" srcset="${srcset}" sizes="${sizes}">`);
	}

	const fallbackGroup = grouped[fallbackFormat] || Object.values(grouped)[0];
	const fallback = fallbackGroup?.[0];
	if (!fallback) return '';

	const dimAttrs = includeDimensions
		? ` width="${fallback.width}" height="${fallback.height}"`
		: '';
	picture.push(
		`  <img src="${fallback.url ?? ''}" alt="${alt}" class="${className}"${dimAttrs} loading="lazy">`
	);
	picture.push('</picture>');
	return picture.join('\n');
}

export default generatePictureTag;
