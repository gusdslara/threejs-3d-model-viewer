/// <reference types="@sveltejs/kit" />
/// <reference lib="webworker" />

import { base, build, files, version } from '$service-worker';

const sw = self as unknown as ServiceWorkerGlobalScope;
const CACHE_NAME = `studio3d-cache-${version}`;
/** Arquivos grandes: só entram no cache depois do primeiro uso. */
const LAZY_PREFIXES = [`${base}/demos/`, `${base}/ort/`];
// O runtime ONNX é servido de /ort; a cópia que o bundler emite nunca é usada
const PRECACHE_ASSETS = [`${base}/`, ...build.filter((file) => !file.endsWith('.wasm')), ...files.filter((file) => !LAZY_PREFIXES.some((p) => file.startsWith(p)))];

function withIsolationHeaders(response: Response): Response {
	if (response.status === 0 || response.type === 'opaque' || response.type === 'opaqueredirect') {
		return response;
	}
	const headers = new Headers(response.headers);
	if (!headers.has('Cross-Origin-Opener-Policy')) {
		headers.set('Cross-Origin-Opener-Policy', 'same-origin');
	}
	if (!headers.has('Cross-Origin-Embedder-Policy')) {
		headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
	}
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers
	});
}

sw.addEventListener('install', (event) => {
	event.waitUntil(
		caches
			.open(CACHE_NAME)
			.then((cache) => cache.addAll(PRECACHE_ASSETS))
			.then(() => sw.skipWaiting())
	);
});

sw.addEventListener('activate', (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) => Promise.all(keys.filter((k) => k.startsWith('studio3d-cache-') && k !== CACHE_NAME).map((k) => caches.delete(k))))
			.then(() => sw.clients.claim())
	);
});

sw.addEventListener('fetch', (event) => {
	const { request } = event;
	if (request.method !== 'GET') return;

	const url = new URL(request.url);
	if (url.origin !== sw.location.origin) return;

	const isNavigation = request.mode === 'navigate';
	// Página: rede primeiro, senão uma versão nova só apareceria na segunda visita
	const isAsset = !isNavigation && (PRECACHE_ASSETS.includes(url.pathname) || files.includes(url.pathname));

	event.respondWith(
		(async () => {
			if (isAsset) {
				const cached = await caches.match(request);
				if (cached) return withIsolationHeaders(cached);
			}

			try {
				const networkResponse = await fetch(request);
				if (networkResponse.ok && (isAsset || isNavigation)) {
					const cache = await caches.open(CACHE_NAME);
					cache.put(request, networkResponse.clone());
				}
				return isNavigation || isAsset ? withIsolationHeaders(networkResponse) : networkResponse;
			} catch {
				const fallback = (await caches.match(request)) ?? (isNavigation ? await caches.match(`${base}/`) : undefined);
				if (fallback) return withIsolationHeaders(fallback);
				return new Response('Offline — recurso não encontrado no cache local.', { status: 503 });
			}
		})()
	);
});
