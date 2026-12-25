/** Caches onde os modelos baixados ficam: o do worker neural e o do Transformers.js. */
const AI_CACHES = ['studio3d-ai-models-v1', 'transformers-cache'];

export async function getStorageUsage(): Promise<number> {
	try {
		return (await navigator.storage.estimate()).usage ?? 0;
	} catch {
		return 0;
	}
}

export async function clearAiModelCache(): Promise<void> {
	if (typeof caches === 'undefined') return;
	await Promise.all(AI_CACHES.map((name) => caches.delete(name)));
}
