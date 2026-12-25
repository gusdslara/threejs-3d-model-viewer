import type { AiProgressEvent } from './generation';

export type NeuralDevice = 'webgpu' | 'wasm';

export interface TextToImageJob {
	op: 'text-to-image';
	modelId: string;
	prompt: string;
	translate: boolean;
	asObject: boolean;
	seed: number;
}

export interface ImageTo3dJob {
	op: 'image-to-3d';
	image: Blob;
	resolution: number;
	removeBackground: boolean;
}

export interface DepthJob {
	op: 'depth';
	image: Blob;
	hfRepoId: string;
}

export type NeuralJob = TextToImageJob | ImageTo3dJob | DepthJob;

export interface TextToImageResult {
	image: Blob;
	promptUsed: string;
	device: NeuralDevice;
}

export interface GeneratedMesh {
	positions: Float32Array;
	/** RGB sRGB [0..1] por vértice */
	colors: Float32Array;
	indices: Uint32Array;
	/** Tamanho de uma célula da grade, em unidades do modelo */
	cellSize: number;
}

export interface ImageTo3dResult {
	mesh: GeneratedMesh;
	/** Imagem que o modelo realmente recebeu (recortada, 512×512) */
	cutout: Blob;
	device: NeuralDevice;
}

export interface DepthResult {
	depth: Float32Array;
	width: number;
	height: number;
	device: NeuralDevice;
}

export interface NeuralJobResults {
	'text-to-image': TextToImageResult;
	'image-to-3d': ImageTo3dResult;
	depth: DepthResult;
}

/**
 * Etapas de um job. Cada uma roda em um worker próprio e carrega um único modelo: a memória do
 * WASM só volta para o sistema quando o worker termina, e celulares fecham a aba se ela acumular.
 */
export interface NeuralStages {
	translate: { input: { text: string }; result: string };
	'encode-text': { input: { modelId: string; prompt: string }; result: { hidden: Float32Array; device: NeuralDevice } };
	denoise: {
		input: { modelId: string; hidden: Float32Array; seed: number };
		result: { latents: Float32Array; device: NeuralDevice };
	};
	'decode-image': { input: { modelId: string; latents: Float32Array }; result: { image: Blob; device: NeuralDevice } };
	cutout: { input: { image: Blob; removeBackground: boolean }; result: { cutout: Blob; pixels: Float32Array } };
	triplane: { input: { pixels: Float32Array }; result: { codes: Float32Array; device: NeuralDevice } };
	mesh: { input: { codes: Float32Array; resolution: number }; result: { mesh: GeneratedMesh; device: NeuralDevice } };
	depth: { input: { image: Blob; hfRepoId: string }; result: DepthResult };
}

export type StageName = keyof NeuralStages;
export type StageRequest = { [K in StageName]: { stage: K; input: NeuralStages[K]['input'] } }[StageName];

export interface NeuralRequest {
	request: StageRequest;
	ortBaseUrl: string;
	preferWebGpu: boolean;
}

export type NeuralMessage =
	| { type: 'progress'; event: AiProgressEvent }
	| { type: 'result'; result: NeuralStages[StageName]['result'] }
	/** `onGpu`: a etapa estava na GPU e vale repetir na CPU */
	| { type: 'error'; message: string; onGpu: boolean };
