import type { OptimiseOptions } from './index';

export const presets: Record<string, OptimiseOptions> = {
	thumbnail: {
		targets: [{ width: 256, label: 'thumb' }],
		formats: ['image/webp', 'image/jpeg'],
		quality: 0.7,
		pipeline: [
			{ type: 'resize', width: 256, height: 256, fit: 'cover' },
			{ type: 'filter', brightness: 1.05, contrast: 1.05 }
		]
	},
	hero: {
		targets: [
			{ width: 1920, label: 'hero-desktop' },
			{ width: 1024, label: 'hero-tablet' },
			{ width: 480, label: 'hero-mobile' }
		],
		formats: ['image/webp', 'image/jpeg', 'image/avif'],
		quality: 0.9,
		pipeline: [{ type: 'filter', contrast: 1.1 }]
	},
	avatar: {
		targets: [{ width: 128, label: 'avatar' }],
		formats: ['image/webp', 'image/png'],
		quality: 0.8,
		pipeline: [
			{ type: 'resize', width: 128, height: 128, fit: 'cover' },
			{ type: 'crop', x: 0, y: 0, width: 128, height: 128 },
			{ type: 'filter', brightness: 1.1 }
		]
	},
	print: {
		targets: [
			{ width: 3840, label: '4k' },
			{ width: 2560, label: '2k' }
		],
		formats: ['image/jpeg'],
		quality: 0.95,
		pipeline: [{ type: 'filter', contrast: 1.15, brightness: 1.05 }]
	},
	webfast: {
		targets: [
			{ width: 800, label: 'medium' },
			{ width: 400, label: 'small' }
		],
		formats: ['image/webp'],
		quality: 0.75,
		pipeline: [{ type: 'filter', contrast: 1.05 }]
	}
};

export function getPreset(name: string): OptimiseOptions {
	return presets[name] || presets.webfast;
}

export default presets;
