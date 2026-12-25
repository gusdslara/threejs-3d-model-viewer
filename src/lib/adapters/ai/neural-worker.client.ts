import { buildObjectPrompt, type AiProgressEvent } from '$lib/core/domain/generation';
import type {
	ImageTo3dJob,
	ImageTo3dResult,
	NeuralJob,
	NeuralJobResults,
	NeuralMessage,
	NeuralRequest,
	NeuralStages,
	StageName,
	StageRequest,
	TextToImageJob,
	TextToImageResult
} from '$lib/core/domain/neural-jobs';

export interface RunJobOptions {
	/** URL absoluta da pasta com os binários do ONNX Runtime */
	ortBaseUrl: string;
	preferWebGpu: boolean;
	signal: AbortSignal;
	onProgress: (event: AiProgressEvent) => void;
}

/**
 * Depois de encerrar um worker, o navegador leva até ~2 s para devolver a memória dele.
 * Sem esta espera, dois modelos ficam na memória ao mesmo tempo.
 */
const RELEASE_MS = 2_000;

class StageError extends Error {
	constructor(
		message: string,
		readonly onGpu: boolean
	) {
		super(message);
	}
}

function runInWorker(
	request: StageRequest,
	{ ortBaseUrl, preferWebGpu, signal, onProgress }: RunJobOptions
): Promise<unknown> {
	return new Promise((resolve, reject) => {
		signal.throwIfAborted();
		const worker = new Worker(new URL('../../../workers/neural.worker.ts', import.meta.url), { type: 'module' });
		const finish = (settle: () => void): void => {
			signal.removeEventListener('abort', onAbort);
			worker.terminate();
			settle();
		};
		const onAbort = (): void => finish(() => reject(signal.reason));
		signal.addEventListener('abort', onAbort);

		worker.onmessage = (event: MessageEvent<NeuralMessage>) => {
			const message = event.data;
			if (message.type === 'progress') onProgress(message.event);
			else if (message.type === 'error') finish(() => reject(new StageError(message.message, message.onGpu)));
			else finish(() => resolve(message.result));
		};
		worker.onerror = (event) => {
			finish(() => reject(new Error(event.message || 'Não foi possível iniciar a IA local neste navegador.')));
		};
		worker.postMessage({ request, ortBaseUrl, preferWebGpu } satisfies NeuralRequest);
	});
}

/** Encadeia as etapas de um job, uma por worker, e soma o progresso delas em um só percentual. */
class StageRunner {
	private done = 0;
	constructor(private readonly options: RunJobOptions) {}

	/** `share`: quanto a etapa vale do job inteiro, em pontos percentuais. */
	async run<K extends StageName>(
		stage: K,
		share: number,
		input: NeuralStages[K]['input']
	): Promise<NeuralStages[K]['result']> {
		const base = this.done;
		const options: RunJobOptions = {
			...this.options,
			onProgress: (e) => this.options.onProgress({ ...e, percent: Math.round(base + (e.percent * share) / 100) })
		};
		const request = { stage, input } as StageRequest;
		let result: unknown;
		try {
			result = await runInWorker(request, options);
		} catch (err) {
			if (!(err instanceof StageError) || !err.onGpu) throw err;
			console.warn('[neural] GPU falhou, usando CPU:', err);
			options.onProgress({
				phase: 'init',
				percent: 0,
				detail: 'A GPU não conseguiu rodar o modelo; continuando na CPU (mais lento)...'
			});
			await this.release();
			result = await runInWorker(request, { ...options, preferWebGpu: false });
		}
		this.done += share;
		await this.release();
		return result as NeuralStages[K]['result'];
	}

	private release(): Promise<void> {
		return new Promise((r) => setTimeout(r, RELEASE_MS));
	}
}

async function textToImage(job: TextToImageJob, stages: StageRunner, signal: AbortSignal): Promise<TextToImageResult> {
	let subject = job.prompt;
	if (job.translate) {
		try {
			subject = await stages.run('translate', 5, { text: job.prompt });
		} catch (err) {
			if (signal.aborted) throw err;
			console.warn('[neural] tradução falhou, usando o texto original:', err);
		}
	}
	const promptUsed = job.asObject ? buildObjectPrompt(subject) : subject;
	const { modelId, seed } = job;
	const { hidden } = await stages.run('encode-text', 25, { modelId, prompt: promptUsed });
	const { latents, device } = await stages.run('denoise', 60, { modelId, hidden, seed });
	const { image } = await stages.run('decode-image', 10, { modelId, latents });
	return { image, promptUsed, device };
}

async function imageTo3d(job: ImageTo3dJob, stages: StageRunner): Promise<ImageTo3dResult> {
	const { cutout, pixels } = await stages.run('cutout', 15, { image: job.image, removeBackground: job.removeBackground });
	const { codes, device } = await stages.run('triplane', 70, { pixels });
	const { mesh } = await stages.run('mesh', 15, { codes, resolution: job.resolution });
	return { mesh, cutout, device };
}

export async function runNeuralJob<J extends NeuralJob>(
	job: J,
	options: RunJobOptions
): Promise<NeuralJobResults[J['op']]> {
	const stages = new StageRunner(options);
	const result: NeuralJobResults[NeuralJob['op']] =
		job.op === 'text-to-image'
			? await textToImage(job, stages, options.signal)
			: job.op === 'image-to-3d'
				? await imageTo3d(job, stages)
				: await stages.run('depth', 100, { image: job.image, hfRepoId: job.hfRepoId });
	return result as NeuralJobResults[J['op']];
}
