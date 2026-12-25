/** Contratos da geração por IA local (sem dependência de framework). */

export type AiTask = 'text-to-image' | 'image-to-3d' | 'image-to-depth';
export type GenerateOutput = 'mesh' | 'scene' | 'splat';

export interface AiModelManifestEntry {
	id: string;
	name: string;
	task: AiTask;
	estimatedMb: number;
	license: string;
	nonCommercial: boolean;
	description: string;
	bestFor: string;
	inputOutput: string;
	hfRepoId: string;
}

export interface AiProgressEvent {
	phase: 'init' | 'download' | 'compile' | 'infer' | 'mesh' | 'done';
	percent: number;
	file?: string;
	detail: string;
}

/** Só entram aqui modelos que o app realmente executa. */
export const AI_MODEL_CATALOG: readonly AiModelManifestEntry[] = [
	{
		id: 'sdxs-512',
		name: 'SDXS DreamShaper',
		task: 'text-to-image',
		estimatedMb: 881,
		license: 'OpenRAIL++-M',
		nonCommercial: false,
		description: 'Gera uma imagem 512×512 em um único passo. É o mais leve e rápido.',
		bestFor: 'Objetos, personagens e arte estilizada; funciona também sem GPU.',
		inputOutput: 'Texto → Imagem',
		hfRepoId: 'FraserB-dev/sdxs-512-dreamshaper-onnx'
	},
	{
		id: 'sd-turbo',
		name: 'SD-Turbo',
		task: 'text-to-image',
		estimatedMb: 1735,
		license: 'Stability Community',
		nonCommercial: false,
		description: 'Modelo maior, com imagem mais fotográfica. Download e memória bem maiores.',
		bestFor: 'Fotos realistas em computador com GPU dedicada.',
		inputOutput: 'Texto → Imagem',
		hfRepoId: 'gizza-ai/sd-turbo-web'
	},
	{
		id: 'triposr',
		name: 'TripoSR',
		task: 'image-to-3d',
		estimatedMb: 485,
		license: 'MIT',
		nonCommercial: false,
		description: 'Reconstrói o objeto inteiro, 360°, incluindo a parte de trás que a foto não mostra.',
		bestFor: 'Um único objeto: personagem, móvel, produto, brinquedo, veículo.',
		inputOutput: 'Imagem → Modelo 3D completo',
		hfRepoId: 'cgb/triposr-onnx-webgpu'
	},
	{
		id: 'depth-anything-v2-small',
		name: 'Depth Anything V2 Small',
		task: 'image-to-depth',
		estimatedMb: 27,
		license: 'Apache-2.0',
		nonCommercial: false,
		description: 'Calcula a profundidade da foto e cria um relevo 2.5D (só a frente).',
		bestFor: 'Paisagens, ambientes e retratos; rápido até no celular.',
		inputOutput: 'Imagem → Relevo / Cena',
		hfRepoId: 'onnx-community/depth-anything-v2-small'
	},
	{
		id: 'depth-anything-v2-base',
		name: 'Depth Anything V2 Base',
		task: 'image-to-depth',
		estimatedMb: 195,
		license: 'CC-BY-NC-4.0',
		nonCommercial: true,
		description: 'Mesmo relevo 2.5D, com contornos mais precisos em cenas complexas.',
		bestFor: 'Arquitetura, interiores e retratos detalhados.',
		inputOutput: 'Imagem → Relevo / Cena',
		hfRepoId: 'onnx-community/depth-anything-v2-base'
	}
];

export function findModel(id: string): AiModelManifestEntry {
	const model = AI_MODEL_CATALOG.find((m) => m.id === id);
	if (!model) throw new Error(`Modelo desconhecido: ${id}`);
	return model;
}

/** Cena só faz sentido com profundidade; objeto e splats aceitam os dois tipos. */
export function modelsForOutput(output: GenerateOutput): AiModelManifestEntry[] {
	return AI_MODEL_CATALOG.filter(
		(m) => m.task === 'image-to-depth' || (m.task === 'image-to-3d' && output !== 'scene')
	);
}

/** Enquadra o assunto como o TripoSR espera: um objeto inteiro, centralizado, fundo liso. */
export function buildObjectPrompt(prompt: string): string {
	return `${prompt.trim()}, single object, centered, full view, 3d render, plain white background`;
}

/** O tradutor foi treinado com frases: sem maiúscula e ponto final ele erra palavras simples. */
export function toSentence(text: string): string {
	const clean = text.trim();
	return clean.charAt(0).toUpperCase() + clean.slice(1) + (/[.!?]$/.test(clean) ? '' : '.');
}
