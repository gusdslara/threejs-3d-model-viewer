/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/webgpu';
import type { AiProgressEvent } from '$lib/core/domain/generation';
import { toSentence } from '$lib/core/domain/generation';
import { SIGMA_MAX, gaussianNoise, padClipTokens, planarToRgba } from '$lib/core/domain/diffusion';
import type { NeuralDevice, NeuralMessage, NeuralRequest, NeuralStages, StageRequest } from '$lib/core/domain/neural-jobs';
import { sliceAttention, splitOnnxWeights } from '$lib/core/domain/onnx-graph';
import { keepMainRegions } from '$lib/core/geometry/matte';
import { dropSmallComponents, sealGridBorder, surfaceNets } from '$lib/core/geometry/surface-nets';
import {
	TRIPOSR_RADIUS,
	TRIPOSR_THRESHOLD,
	createGridSampler,
	samplePointFeatures,
	tripoToYUp,
	type Triplane
} from '$lib/core/geometry/triplane';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const HF = 'https://huggingface.co';
const CACHE_NAME = 'studio3d-ai-models-v1';
const MB = 1024 * 1024;

const SDXS = `${HF}/FraserB-dev/sdxs-512-dreamshaper-onnx/resolve/3499c53119eb820acad96c0ff7fd4d6e924acade`;
const SD_TURBO = `${HF}/gizza-ai/sd-turbo-web/resolve/d2df2e40f2251622ec60053b0e9bfa8c64b7f14d/nof16q8`;
const TRIPOSR = `${HF}/cgb/triposr-onnx-webgpu/resolve/6f63d20348a169e9a2f04bdd8c520816dd3200e0`;
const RMBG = `${HF}/briaai/RMBG-1.4/resolve/da1d078376e6691105a5530a374a010627fc60b5/onnx/model_quantized.onnx`;

interface ModelFile {
	url: string;
	bytes: number;
	/** Pesos externos (.onnx.data) */
	data?: { url: string; path: string; bytes: number };
	/** Ajuste no grafo depois do download */
	patch?: (graph: Uint8Array) => Uint8Array;
	/** Pesos em fp16: na CPU eles são convertidos só na hora do uso, sem dobrar de tamanho na memória */
	f16?: boolean;
}

interface DiffusionSpec {
	textEncoder: ModelFile;
	unet: ModelFile;
	vae: ModelFile;
	padToken: number;
	vaeScale: number;
	needsF16: boolean;
}

const external = (dir: string, bytes: number, dataBytes: number): ModelFile => ({
	url: `${SD_TURBO}/${dir}/model.onnx`,
	bytes,
	data: { url: `${SD_TURBO}/${dir}/model.onnx.data`, path: 'model.onnx.data', bytes: dataBytes }
});

const DIFFUSION: Record<string, DiffusionSpec> = {
	'sdxs-512': {
		textEncoder: { url: `${SDXS}/text_encoder/model.onnx`, bytes: 246_300_000, f16: true },
		unet: { url: `${SDXS}/unet/model.onnx`, bytes: 631_766_742, f16: true },
		vae: { url: `${SDXS}/vae_decoder/model.onnx`, bytes: 2_500_000 },
		padToken: 49407,
		vaeScale: 1,
		needsF16: true
	},
	'sd-turbo': {
		textEncoder: external('text_encoder', 314_756, 538_550_272),
		unet: external('unet', 831_774, 993_792_000),
		vae: external('vae_decoder', 120_149, 197_950_976),
		padToken: 0,
		vaeScale: 0.18215,
		needsF16: false
	}
};

const TRIPOSR_ENCODER: ModelFile = {
	url: `${TRIPOSR}/triplane_q8.onnx`,
	bytes: 900_000,
	data: { url: `${TRIPOSR}/triplane_q8.onnx.data`, path: 'triplane_q8.onnx.data', bytes: 483_785_728 },
	// Autoatenção de 3072×3072×16: inteira são 604 MB, acima do que celulares e muitas GPUs aceitam em um buffer
	patch: (graph) => sliceAttention(graph, 8, (name) => name.includes('/attn1/')).graph
};
const TRIPOSR_DECODER: ModelFile = { url: `${TRIPOSR}/decoder.onnx`, bytes: 200_000 };
const RMBG_FILE: ModelFile = { url: RMBG, bytes: 44_403_226 };

const fileBytes = (f: ModelFile): number => f.bytes + (f.data?.bytes ?? 0);

function report(event: AiProgressEvent): void {
	scope.postMessage({ type: 'progress', event } satisfies NeuralMessage);
}

/** Progresso do job inteiro: 70% pelos bytes dos modelos, 30% pelas etapas de cálculo. */
class JobProgress {
	private loaded = 0;
	private step = 0;
	private lastSent = 0;
	constructor(
		private readonly totalBytes: number,
		private readonly totalSteps: number
	) {}

	private get percent(): number {
		const bytes = Math.min(1, this.loaded / Math.max(this.totalBytes, 1));
		return Math.min(99, Math.round(bytes * 70 + (this.step / this.totalSteps) * 30));
	}

	addBytes(delta: number, file: string, fromCache: boolean, fileLoaded: number, fileTotal: number): void {
		this.loaded += delta;
		const now = performance.now();
		if (now - this.lastSent < 120 && fileLoaded < fileTotal) return;
		this.lastSent = now;
		report({
			phase: 'download',
			percent: this.percent,
			file,
			detail: `${fromCache ? 'Lendo do cache' : 'Baixando'} ${file} (${Math.round(fileLoaded / MB)} / ${Math.round(fileTotal / MB)} MB)`
		});
	}

	say(phase: AiProgressEvent['phase'], detail: string): void {
		report({ phase, percent: this.percent, detail });
	}

	/** Avança uma etapa de cálculo (ou uma fração dela). */
	advance(amount: number, phase: AiProgressEvent['phase'], detail: string): void {
		this.step += amount;
		this.say(phase, detail);
	}
}

function shortName(url: string): string {
	return url.replace(/^.*\/resolve\/[^/]+\//, '');
}

async function openModelCache(): Promise<Cache | null> {
	// Cache Storage não existe em páginas HTTP comuns: sem ele, só não guardamos o download.
	try {
		return typeof caches === 'undefined' ? null : await caches.open(CACHE_NAME);
	} catch {
		return null;
	}
}

/** Devolve a memória na hora, sem esperar o coletor de lixo, que não roda durante o cálculo. */
function freeBuffer(bytes: Uint8Array): void {
	const buffer = bytes.buffer as ArrayBuffer & { transfer?(length: number): ArrayBuffer };
	buffer.transfer?.(0);
}

const PART_BYTES = 16 * MB;
const partKey = (url: string, index: number): string => `${url}?studio-part=${index}`;

/**
 * Baixa (ou lê do cache) um arquivo grande. O cache é gravado em partes de 16 MB durante o download:
 * gravar tudo no fim dobraria a memória, e assim um download cortado continua de onde parou.
 */
async function fetchFile(url: string, expected: number, progress: JobProgress): Promise<Uint8Array<ArrayBuffer>> {
	const name = shortName(url);
	const cache = await openModelCache();

	// Formato antigo: o arquivo inteiro em uma entrada só
	const whole = await cache?.match(url);
	const wholeSize = Number(whole?.headers.get('content-length'));
	if (whole?.body && wholeSize) {
		const buffer = new Uint8Array(wholeSize);
		try {
			if ((await readInto(whole.body, buffer, 0, (d, at) => progress.addBytes((d / wholeSize) * expected, name, true, at, wholeSize))) === wholeSize) {
				return buffer;
			}
		} catch (err) {
			console.warn('[neural] cópia local ilegível, baixando de novo:', err);
		}
		await cache?.delete(url);
	}

	let buffer: Uint8Array<ArrayBuffer> | null = null;
	let total = 0;
	let offset = 0;
	for (let i = 0; cache; i++) {
		const part = await cache.match(partKey(url, i));
		if (!part) break;
		const bytes = new Uint8Array(await part.arrayBuffer());
		if (!buffer) {
			total = Number(part.headers.get('x-total'));
			buffer = new Uint8Array(total);
		}
		const size = bytes.length;
		if (size !== Math.min(PART_BYTES, total - offset)) break;
		buffer.set(bytes, offset);
		freeBuffer(bytes);
		offset += size;
		progress.addBytes((size / total) * expected, name, true, offset, total);
		if (offset === total) return buffer;
	}

	let stored = offset;
	let canStore = cache !== null;
	const store = async (data: Uint8Array<ArrayBuffer>, available: number): Promise<void> => {
		while (cache && canStore && stored < available && (available - stored >= PART_BYTES || available === total)) {
			const end = Math.min(stored + PART_BYTES, available);
			try {
				const part = data.slice(stored, end);
				await cache.put(partKey(url, stored / PART_BYTES), new Response(part, { headers: { 'x-total': String(total) } }));
				freeBuffer(part);
				stored = end;
			} catch {
				// Sem espaço no navegador: o modelo funciona, mas será baixado de novo na próxima vez.
				canStore = false;
				progress.say('download', 'Sem espaço para guardar o modelo; ele será baixado de novo na próxima vez.');
			}
		}
	};

	let lastError: unknown = null;
	for (let failures = 0; failures < 5; ) {
		const startedAt = offset;
		try {
			const response = await fetch(url, offset > 0 ? { headers: { Range: `bytes=${offset}-` } } : {});
			if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
			if (offset > 0 && response.status !== 206) offset = 0;
			if (!buffer) {
				total = Number(response.headers.get('content-length')) || 0;
				if (!total) {
					const body = new Uint8Array(await response.arrayBuffer());
					total = body.length;
					await store(body, total);
					return body;
				}
				buffer = new Uint8Array(total);
			}
			const target = buffer;
			offset = await readInto(response.body, target, offset, async (delta, at) => {
				offset = at;
				progress.addBytes((delta / total) * expected, name, false, at, total);
				await store(target, at);
			});
			if (offset === total) return target;
			throw new Error('conexão interrompida');
		} catch (err) {
			lastError = err;
			progress.say('download', `Falha de rede em ${name}, tentando de novo...`);
			// Só desiste após 5 falhas seguidas sem baixar nada
			failures = offset > startedAt ? 0 : failures + 1;
			await new Promise((r) => setTimeout(r, 800 * (failures + 1)));
		}
	}
	throw new Error(`Não foi possível baixar ${name}: ${lastError instanceof Error ? lastError.message : 'erro de rede'}`);
}

/** Copia o fluxo para o buffer a partir de `at` e devolve até onde chegou. */
async function readInto(
	body: ReadableStream<Uint8Array>,
	buffer: Uint8Array,
	at: number,
	onChunk: (delta: number, at: number) => void | Promise<void>
): Promise<number> {
	const reader = body.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return at;
		const size = value.length;
		buffer.set(value, at);
		freeBuffer(value);
		at += size;
		await onChunk(size, at);
	}
}

const SPLIT_ABOVE = 32 * MB;

async function loadSession(
	file: ModelFile,
	device: NeuralDevice,
	progress: JobProgress,
	label: string
): Promise<ort.InferenceSession> {
	let model: Uint8Array = await fetchFile(file.url, file.bytes, progress);
	let external: { path: string; data: Uint8Array } | null = null;
	if (file.data) {
		external = { path: file.data.path, data: await fetchFile(file.data.url, file.data.bytes, progress) };
	} else if (model.length > SPLIT_ABOVE) {
		external = { path: 'weights', data: model };
		model = splitOnnxWeights(model, 'weights').graph;
	}
	const graph = file.patch?.(model) ?? model;
	progress.say('compile', `Preparando ${label} (${device === 'webgpu' ? 'GPU' : 'CPU'})...`);
	const session = await ort.InferenceSession.create(graph, {
		executionProviders: [device],
		// Mais lento em troca de memória: cada bloco volta para o sistema assim que deixa de ser usado
		enableCpuMemArena: false,
		enableMemPattern: false,
		...(external ? { externalData: [external] } : {}),
		...(file.f16 && device === 'wasm'
			? { graphOptimizationLevel: 'disabled' as const, extra: { session: { disable_prepacking: '1' } } }
			: {})
	});
	// O runtime já copiou os pesos para a memória dele
	freeBuffer(model);
	if (external) freeBuffer(external.data);
	return session;
}

/** Se a GPU cair no meio do cálculo o ONNX nunca responde; aqui a queda vira erro e aciona a CPU. */
async function guardGpu<T>(device: NeuralDevice, work: Promise<T>): Promise<T> {
	if (device === 'wasm') return work;
	const gpuDevice = (await ort.env.webgpu.device) as unknown as { lost: Promise<{ message: string }> } | undefined;
	if (!gpuDevice) return work;
	return Promise.race([
		work,
		gpuDevice.lost.then((info): never => {
			throw new Error(`A GPU parou de responder. ${info.message}`);
		})
	]);
}

/** Carrega, executa uma vez e libera, para nunca manter dois modelos grandes na memória. */
async function runOnce(
	file: ModelFile,
	feeds: Record<string, ort.Tensor>,
	device: NeuralDevice,
	progress: JobProgress,
	label: string
): Promise<Float32Array> {
	const session = await loadSession(file, device, progress, label);
	try {
		progress.say('infer', `${label}: calculando na ${device === 'webgpu' ? 'GPU' : 'CPU'}...`);
		const outputs = await guardGpu(device, session.run(feeds));
		const name = session.outputNames[0] ?? '';
		const tensor = outputs[name];
		if (!tensor) throw new Error(`${label} não devolveu resultado.`);
		const result = Float32Array.from((await tensor.getData()) as Float32Array);
		progress.advance(1, 'infer', `${label}: pronto`);
		return result;
	} finally {
		// Com a GPU perdida, liberar também falha; o erro que importa é o original
		await session.release().catch(() => undefined);
	}
}

async function detectGpu(): Promise<{ webgpu: boolean; f16: boolean }> {
	try {
		const gpu = (navigator as Navigator & {
			gpu?: { requestAdapter(o?: object): Promise<{ features: Set<string> } | null> };
		}).gpu;
		const adapter = await gpu?.requestAdapter({ powerPreference: 'high-performance' });
		return { webgpu: Boolean(adapter), f16: Boolean(adapter?.features.has('shader-f16')) };
	} catch {
		return { webgpu: false, f16: false };
	}
}

/** O Transformers.js não refaz downloads interrompidos; os arquivos já completos ficam no cache. */
async function retryNetwork<T>(load: () => Promise<T>): Promise<T> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await load();
		} catch (err) {
			const isNetwork = err instanceof TypeError && /network|fetch|load failed/i.test(err.message);
			if (!isNetwork) throw err;
			if (attempt === 5) throw new Error('A conexão caiu durante o download do modelo. Tente de novo.');
			await new Promise((r) => setTimeout(r, 800 * attempt));
		}
	}
}

async function loadTransformers(): Promise<typeof import('@huggingface/transformers')> {
	const transformers = await import('@huggingface/transformers');
	transformers.env.allowLocalModels = false;
	transformers.env.useBrowserCache = (await openModelCache()) !== null;
	const wasm = transformers.env.backends?.onnx?.wasm;
	if (wasm) {
		wasm.wasmPaths = ort.env.wasm.wasmPaths;
		wasm.numThreads = ort.env.wasm.numThreads;
	}
	return transformers;
}

async function translateToEnglish(text: string): Promise<string> {
	report({ phase: 'init', percent: 1, detail: 'Traduzindo a descrição para inglês...' });
	const { pipeline } = await loadTransformers();
	const translator = await retryNetwork(() => pipeline('translation', 'Xenova/opus-mt-ROMANCE-en', {
		dtype: 'q8',
		device: 'wasm',
		progress_callback: (p: { status?: string; progress?: number }) => {
			if (p.status === 'progress') {
				report({
					phase: 'download',
					percent: 1,
					detail: `Baixando tradutor português → inglês (${Math.round(p.progress ?? 0)}%)`
				});
			}
		}
	}));
	try {
		const output = (await translator(toSentence(text), { max_new_tokens: 80 })) as unknown as Array<{
			translation_text?: string;
		}>;
		return output[0]?.translation_text?.trim().replace(/\.$/, '') || text;
	} finally {
		await translator.dispose();
	}
}

type Stage<K extends keyof NeuralStages> = (
	input: NeuralStages[K]['input'],
	device: NeuralDevice
) => Promise<NeuralStages[K]['result']>;

function diffusionSpec(modelId: string): DiffusionSpec {
	const spec = DIFFUSION[modelId];
	if (!spec) throw new Error(`Modelo de imagem desconhecido: ${modelId}`);
	return spec;
}

const encodeText: Stage<'encode-text'> = async ({ modelId, prompt }, device) => {
	const spec = diffusionSpec(modelId);
	const { AutoTokenizer } = await loadTransformers();
	const tokenizer = await retryNetwork(() => AutoTokenizer.from_pretrained('Xenova/clip-vit-large-patch14'));
	const inputIds = padClipTokens(tokenizer.encode(prompt), spec.padToken);
	const hidden = await runOnce(
		spec.textEncoder,
		{ input_ids: new ort.Tensor('int32', inputIds, [1, 77]) },
		device,
		new JobProgress(fileBytes(spec.textEncoder), 1),
		'Leitura do texto'
	);
	return { hidden, device };
};

const denoise: Stage<'denoise'> = async ({ modelId, hidden, seed }, device) => {
	const spec = diffusionSpec(modelId);
	const noise = gaussianNoise(4 * 64 * 64, seed).map((v) => v * SIGMA_MAX);
	const scale = 1 / Math.sqrt(SIGMA_MAX * SIGMA_MAX + 1);
	const eps = await runOnce(
		spec.unet,
		{
			sample: new ort.Tensor('float32', noise.map((v) => v * scale), [1, 4, 64, 64]),
			timestep: new ort.Tensor('int64', BigInt64Array.from([999n]), [1]),
			encoder_hidden_states: new ort.Tensor('float32', hidden, [1, 77, hidden.length / 77])
		},
		device,
		new JobProgress(fileBytes(spec.unet), 1),
		'Criação da imagem'
	);
	return { latents: noise.map((v, i) => (v - SIGMA_MAX * (eps[i] ?? 0)) / spec.vaeScale), device };
};

const decodeImage: Stage<'decode-image'> = async ({ modelId, latents }, device) => {
	const spec = diffusionSpec(modelId);
	const pixels = await runOnce(
		spec.vae,
		{ latent_sample: new ort.Tensor('float32', latents, [1, 4, 64, 64]) },
		device,
		new JobProgress(fileBytes(spec.vae), 1),
		'Acabamento da imagem'
	);
	const canvas = new OffscreenCanvas(512, 512);
	context2d(canvas).putImageData(new ImageData(planarToRgba(pixels, 512, 512), 512, 512), 0, 0);
	return { image: await canvas.convertToBlob({ type: 'image/png' }), device };
};

function context2d(canvas: OffscreenCanvas): OffscreenCanvasRenderingContext2D {
	const ctx = canvas.getContext('2d', { willReadFrequently: true });
	if (!ctx) throw new Error('Canvas 2D indisponível neste navegador.');
	ctx.imageSmoothingQuality = 'high';
	return ctx;
}

/** Recorta o assunto no canal alfa da imagem, usando o RMBG quando ela não tem transparência. */
async function cutSubject(image: ImageBitmap, remove: boolean, progress: JobProgress): Promise<OffscreenCanvas> {
	const ratio = Math.min(1, 1024 / Math.max(image.width, image.height));
	const w = Math.max(1, Math.round(image.width * ratio));
	const h = Math.max(1, Math.round(image.height * ratio));
	const canvas = new OffscreenCanvas(w, h);
	const ctx = context2d(canvas);
	ctx.drawImage(image, 0, 0, w, h);
	const pixels = ctx.getImageData(0, 0, w, h);

	let transparent = 0;
	for (let i = 3; i < pixels.data.length; i += 4) if ((pixels.data[i] ?? 255) < 128) transparent++;
	if (!remove || transparent > w * h * 0.01) {
		progress.advance(1, 'infer', 'Imagem já recortada');
		return canvas;
	}

	const side = 1024;
	const square = new OffscreenCanvas(side, side);
	const sctx = context2d(square);
	sctx.drawImage(image, 0, 0, side, side);
	const rgba = sctx.getImageData(0, 0, side, side).data;
	const input = new Float32Array(3 * side * side);
	for (let i = 0; i < side * side; i++) {
		for (let c = 0; c < 3; c++) input[c * side * side + i] = (rgba[i * 4 + c] ?? 0) / 255 - 0.5;
	}

	const session = await loadSession(RMBG_FILE, 'wasm', progress, 'Recorte do fundo');
	let matte: Float32Array;
	try {
		progress.say('infer', 'Separando o objeto do fundo...');
		const outputs = await session.run({
			[session.inputNames[0] ?? 'input']: new ort.Tensor('float32', input, [1, 3, side, side])
		});
		const tensor = outputs[session.outputNames[0] ?? 'output'];
		if (!tensor) throw new Error('O recorte de fundo não devolveu resultado.');
		matte = Float32Array.from((await tensor.getData()) as Float32Array);
	} finally {
		await session.release();
	}

	let lo = Infinity;
	let hi = -Infinity;
	for (const v of matte) {
		if (v < lo) lo = v;
		if (v > hi) hi = v;
	}
	const alpha = keepMainRegions(
		Uint8Array.from(matte, (v) => ((v - lo) / (hi - lo || 1)) * 255),
		side,
		side
	);
	const mask = new ImageData(side, side);
	for (let i = 0; i < side * side; i++) mask.data[i * 4 + 3] = alpha[i] ?? 0;
	sctx.putImageData(mask, 0, 0);
	ctx.globalCompositeOperation = 'destination-in';
	ctx.drawImage(square, 0, 0, w, h);
	progress.advance(1, 'infer', 'Objeto separado do fundo');
	return canvas;
}

/** Enquadramento que o TripoSR exige: assunto em 85% do quadro, sobre cinza médio. */
function frameSubject(cut: OffscreenCanvas): OffscreenCanvas {
	const { width: w, height: h } = cut;
	const { data } = context2d(cut).getImageData(0, 0, w, h);
	let x0 = w;
	let y0 = h;
	let x1 = -1;
	let y1 = -1;
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			if ((data[(y * w + x) * 4 + 3] ?? 0) < 64) continue;
			if (x < x0) x0 = x;
			if (x > x1) x1 = x;
			if (y < y0) y0 = y;
			if (y > y1) y1 = y;
		}
	}
	if (x1 - x0 < 8 || y1 - y0 < 8) {
		throw new Error('Não encontrei um objeto nesta imagem. Use uma foto com um objeto bem visível ou escolha um modelo de relevo.');
	}
	const bw = x1 - x0 + 1;
	const bh = y1 - y0 + 1;
	const scale = (512 * 0.85) / Math.max(bw, bh);
	const framed = new OffscreenCanvas(512, 512);
	const ctx = context2d(framed);
	ctx.fillStyle = 'rgb(128, 128, 128)';
	ctx.fillRect(0, 0, 512, 512);
	ctx.drawImage(cut, x0, y0, bw, bh, (512 - bw * scale) / 2, (512 - bh * scale) / 2, bw * scale, bh * scale);
	return framed;
}

const cutout: Stage<'cutout'> = async ({ image, removeBackground }) => {
	const bitmap = await createImageBitmap(image);
	const cut = await cutSubject(bitmap, removeBackground, new JobProgress(fileBytes(RMBG_FILE), 1));
	bitmap.close();
	const framed = frameSubject(cut);
	const rgba = context2d(framed).getImageData(0, 0, 512, 512).data;
	const pixels = new Float32Array(3 * 512 * 512);
	for (let i = 0; i < 512 * 512; i++) {
		for (let c = 0; c < 3; c++) pixels[c * 512 * 512 + i] = (rgba[i * 4 + c] ?? 0) / 255;
	}
	return { cutout: await framed.convertToBlob({ type: 'image/png' }), pixels };
};

const triplane: Stage<'triplane'> = async ({ pixels }, device) => {
	const codes = await runOnce(
		TRIPOSR_ENCODER,
		{ image: new ort.Tensor('float32', pixels, [1, 3, 512, 512]) },
		device,
		new JobProgress(fileBytes(TRIPOSR_ENCODER), 1),
		'Reconstrução 3D'
	);
	return { codes, device };
};

const buildMesh: Stage<'mesh'> = async ({ codes, resolution: n }, device) => {
	const progress = new JobProgress(fileBytes(TRIPOSR_DECODER), 2);
	const plane: Triplane = { data: codes, channels: 40, size: 64 };
	const decoder = await loadSession(TRIPOSR_DECODER, device, progress, 'leitura do volume');
	try {
		const decode = async (features: Float32Array, count: number) => {
			const out = await guardGpu(
				device,
				decoder.run({ features: new ort.Tensor('float32', features, [count, 120]) })
			);
			const density = out['density'];
			const color = out['color'];
			if (!density || !color) throw new Error('O TripoSR não devolveu densidade e cor.');
			return {
				density: (await density.getData()) as Float32Array,
				color: (await color.getData()) as Float32Array
			};
		};

		const total = n ** 3;
		const chunk = 65536;
		const field = new Float32Array(total);
		const sampleGrid = createGridSampler(plane, n);
		const logThreshold = Math.log(TRIPOSR_THRESHOLD);
		for (let start = 0; start < total; start += chunk) {
			const count = Math.min(chunk, total - start);
			const features = new Float32Array(count * 120);
			sampleGrid(start, count, features);
			const { density } = await decode(features, count);
			for (let i = 0; i < count; i++) {
				const d = density[i] ?? 0;
				if (Number.isNaN(d)) throw new Error('O modelo devolveu valores inválidos.');
				// Em log a densidade varia de forma quase linear, e a superfície sai lisa
				field[start + i] = Math.log(Math.max(d, 1e-9)) - logThreshold;
			}
			progress.advance(count / total, 'mesh', `Lendo o volume 3D (${Math.round(((start + count) / total) * 100)}%)`);
		}

		sealGridBorder(field, n);
		const surface = dropSmallComponents(surfaceNets(field, n));
		const vertexCount = surface.positions.length / 3;
		if (vertexCount < 50) {
			throw new Error('O modelo não encontrou volume nesta imagem. Tente outra imagem, com o objeto inteiro e bem iluminado.');
		}

		const unit = surface.positions.map((v) => (v / (n - 1)) * 2 - 1);
		const colors = new Float32Array(vertexCount * 3);
		for (let start = 0; start < vertexCount; start += chunk) {
			const count = Math.min(chunk, vertexCount - start);
			const features = samplePointFeatures(plane, unit.subarray(start * 3, (start + count) * 3));
			colors.set((await decode(features, count)).color, start * 3);
		}
		progress.advance(1, 'mesh', 'Montando a malha colorida...');

		const positions = unit.map((v) => v * TRIPOSR_RADIUS);
		tripoToYUp(positions);
		return {
			mesh: { positions, colors, indices: surface.indices, cellSize: (2 * TRIPOSR_RADIUS) / (n - 1) },
			device
		};
	} finally {
		await decoder.release().catch(() => undefined);
	}
};

async function runDepth(job: NeuralStages['depth']['input'], device: NeuralDevice, f16: boolean): Promise<NeuralStages['depth']['result']> {
	const { pipeline, RawImage } = await loadTransformers();
	const image = await RawImage.fromBlob(job.image);
	const files = new Map<string, { loaded: number; total: number }>();
	const estimator = await retryNetwork(() => pipeline('depth-estimation', job.hfRepoId, {
		device,
		dtype: device === 'wasm' ? 'q8' : f16 ? 'fp16' : 'fp32',
		progress_callback: (p: { status?: string; file?: string; loaded?: number; total?: number }) => {
			if (p.status !== 'progress' || !p.file || !p.total) return;
			files.set(p.file, { loaded: p.loaded ?? 0, total: p.total });
			let loaded = 0;
			let total = 0;
			for (const f of files.values()) {
				loaded += f.loaded;
				total += f.total;
			}
			report({
				phase: 'download',
				percent: Math.round((loaded / total) * 70),
				file: p.file,
				detail: `Baixando ${p.file} (${Math.round(loaded / MB)} / ${Math.round(total / MB)} MB)`
			});
		}
	}));
	try {
		report({ phase: 'infer', percent: 75, detail: `Calculando a profundidade na ${device === 'webgpu' ? 'GPU' : 'CPU'}...` });
		const output = (await guardGpu(device, estimator(image))) as unknown as {
			predicted_depth: { data: Float32Array; dims: number[] };
		};
		const { data, dims } = output.predicted_depth;
		const height = dims[dims.length - 2] ?? 0;
		const width = dims[dims.length - 1] ?? 0;
		const depth = Float32Array.from(data);
		if (depth.length === 0 || depth.some(Number.isNaN)) throw new Error('Profundidade inválida.');
		return { depth, width, height, device };
	} finally {
		await estimator.dispose().catch(() => undefined);
	}
}

function runStage(request: StageRequest, device: NeuralDevice, f16: boolean): Promise<NeuralStages[StageRequest['stage']]['result']> {
	switch (request.stage) {
		case 'translate':
			return translateToEnglish(request.input.text);
		case 'encode-text':
			return encodeText(request.input, device);
		case 'denoise':
			return denoise(request.input, device);
		case 'decode-image':
			return decodeImage(request.input, device);
		case 'cutout':
			return cutout(request.input, device);
		case 'triplane':
			return triplane(request.input, device);
		case 'mesh':
			return buildMesh(request.input, device);
		case 'depth':
			return runDepth(request.input, device, f16);
	}
}

/** Tradução e recorte rodam sempre na CPU; os modelos fp16 só rodam em GPU com suporte a f16. */
function pickDevice(request: StageRequest, gpu: { webgpu: boolean; f16: boolean }): NeuralDevice {
	if (!gpu.webgpu || request.stage === 'translate' || request.stage === 'cutout') return 'wasm';
	const needsF16 = 'modelId' in request.input && diffusionSpec(request.input.modelId).needsF16;
	return needsF16 && !gpu.f16 ? 'wasm' : 'webgpu';
}

function describeError(err: unknown): string {
	const message = err instanceof Error ? err.message : `Erro interno do ONNX Runtime (${String(err)})`;
	return /allocat|out of memory|bad_alloc|memory access/i.test(message) || err instanceof RangeError
		? 'Faltou memória para este modelo. Feche outras abas e aplicativos e tente de novo, ou use um modelo menor.'
		: message;
}

scope.onmessage = async (event: MessageEvent<NeuralRequest>) => {
	const { request, ortBaseUrl, preferWebGpu } = event.data;
	let device: NeuralDevice = 'wasm';
	try {
		ort.env.logLevel = 'error';
		ort.env.wasm.wasmPaths = {
			mjs: `${ortBaseUrl}ort-wasm-simd-threaded.asyncify.mjs`,
			wasm: `${ortBaseUrl}ort-wasm-simd-threaded.asyncify.wasm`
		};
		ort.env.wasm.numThreads = scope.crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 4) : 1;
		const gpu = preferWebGpu ? await detectGpu() : { webgpu: false, f16: false };
		device = pickDevice(request, gpu);
		const result = await runStage(request, device, gpu.f16);
		scope.postMessage({ type: 'result', result } satisfies NeuralMessage);
	} catch (err) {
		console.error('[neural]', err);
		scope.postMessage({ type: 'error', message: describeError(err), onGpu: device === 'webgpu' } satisfies NeuralMessage);
	}
};
