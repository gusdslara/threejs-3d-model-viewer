import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';

const coopCoepHeaders = {
	'Cross-Origin-Opener-Policy': 'same-origin',
	'Cross-Origin-Embedder-Policy': 'credentialless'
};

function coopCoepPlugin() {
	const applyHeaders = (
		_req: unknown,
		res: { setHeader(name: string, value: string): void },
		next: () => void
	) => {
		res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
		res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
		next();
	};
	return {
		name: 'coop-coep-headers',
		configureServer(server: { middlewares: { use(fn: typeof applyHeaders): void } }) {
			server.middlewares.use(applyHeaders);
		},
		configurePreviewServer(server: { middlewares: { use(fn: typeof applyHeaders): void } }) {
			server.middlewares.use(applyHeaders);
		}
	};
}

export default defineConfig({
	plugins: [coopCoepPlugin(), tailwindcss(), sveltekit()],
	server: {
		headers: coopCoepHeaders
	},
	preview: {
		headers: coopCoepHeaders
	},
	worker: {
		format: 'es'
	},
	optimizeDeps: {
		exclude: ['onnxruntime-web', '@huggingface/transformers']
	},
	test: {
		include: ['tests/unit/**/*.{test,spec}.{js,ts}'],
		environment: 'node'
	}
});
