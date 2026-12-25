/**
 * Serve build/ com os cabeçalhos COOP/COEP exigidos pelo WASM multi-thread.
 * Uso: PORT=4395 bun scripts/serve.ts
 * Atrás do dev-proxy (que remove o prefixo), gere o build com BASE_PATH=/p/3d-studio.
 */
import { join, normalize } from 'node:path';

const root = join(import.meta.dirname, '../build');
const headers = {
	'Cross-Origin-Opener-Policy': 'same-origin',
	'Cross-Origin-Embedder-Policy': 'credentialless'
};

const server = Bun.serve({
	hostname: '127.0.0.1',
	port: Number(process.env['PORT'] ?? 4395),
	async fetch(req) {
		const path = normalize(decodeURIComponent(new URL(req.url).pathname));
		const file = Bun.file(join(root, path === '/' ? 'index.html' : path));
		const immutable = path.includes('/_app/immutable/');
		if (await file.exists()) {
			return new Response(file, {
				headers: { ...headers, 'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' }
			});
		}
		if (req.headers.get('accept')?.includes('text/html')) {
			return new Response(Bun.file(join(root, 'index.html')), { headers: { ...headers, 'Cache-Control': 'no-cache' } });
		}
		return new Response('Não encontrado', { status: 404, headers });
	}
});
console.log(`3D Studio em ${server.url}`);
