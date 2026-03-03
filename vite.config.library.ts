import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
	build: {
		lib: {
			entry: resolve(__dirname, 'src/lib/index.ts'),
			name: 'sharpless',
			fileName: (format) => `sharpless.${format}.js`,
			formats: ['es']
		},
		outDir: 'dist',
		emptyOutDir: true,
		sourcemap: true,
		rollupOptions: {
			// ✅ this lib is plain TS/ESM — no need to externalise random UI deps
			external: [],
			output: {
				preserveModules: true,
				preserveModulesRoot: 'src/lib',
				exports: 'named'
			}
		}
	},

	resolve: {
		alias: {
			$lib: resolve('./src/lib')
		}
	},

	publicDir: false
});
