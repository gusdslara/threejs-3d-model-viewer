/**
 * Guarda a imagem já pronta e a etapa em andamento. Se o sistema fechar a aba no meio da geração
 * (comum em celulares com pouca memória), a próxima abertura continua da imagem em vez do zero.
 */
const CACHE = 'studio3d-checkpoint';
const IMAGE_KEY = '/studio3d-checkpoint/image';
/** sessionStorage sobrevive à recarga desta aba e não confunde outra aba que esteja gerando. */
const RUNNING_KEY = 'studio3d-running';

export interface InterruptedJob {
	step: string;
	image: Blob | null;
	name: string;
}

export async function saveCheckpointImage(image: Blob, name: string): Promise<void> {
	try {
		const cache = await caches.open(CACHE);
		await cache.put(
			IMAGE_KEY,
			new Response(image, { headers: { 'content-type': image.type, 'x-name': encodeURIComponent(name) } })
		);
	} catch {
		// Sem Cache Storage (HTTP) a geração segue, só não dá para recuperar
	}
}

export function markRunning(step: string): void {
	try {
		sessionStorage.setItem(RUNNING_KEY, step);
	} catch {
		// armazenamento bloqueado
	}
}

export async function clearCheckpoint(): Promise<void> {
	try {
		sessionStorage.removeItem(RUNNING_KEY);
		await caches.delete(CACHE);
	} catch {
		// nada guardado
	}
}

/** Devolve (e apaga) o que sobrou de uma geração que não terminou. */
export async function takeInterruptedJob(): Promise<InterruptedJob | null> {
	try {
		const step = sessionStorage.getItem(RUNNING_KEY);
		if (!step) return null;
		const saved = await (await caches.open(CACHE)).match(IMAGE_KEY);
		const job: InterruptedJob = {
			step,
			image: saved ? await saved.blob() : null,
			name: decodeURIComponent(saved?.headers.get('x-name') ?? '')
		};
		await clearCheckpoint();
		return job;
	} catch {
		return null;
	}
}
