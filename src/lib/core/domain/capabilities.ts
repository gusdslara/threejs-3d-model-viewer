export type RuntimeTier = 'tier-a' | 'tier-b' | 'tier-c' | 'tier-d';

export interface RuntimeCapabilities {
	webgpu: boolean;
	shaderF16: boolean;
	webgl2: boolean;
	crossOriginIsolated: boolean;
	opfs: boolean;
	indexedDb: boolean;
	maxBufferSizeMb: number;
	deviceMemoryGb: number | null;
	/** Celular ou tablet: o sistema fecha a aba bem antes de um computador ficar sem memória */
	mobile: boolean;
	tier: RuntimeTier;
}

export function classifyTier(input: {
	webgpu: boolean;
	crossOriginIsolated: boolean;
}): RuntimeTier {
	if (input.webgpu && input.crossOriginIsolated) return 'tier-a';
	if (input.webgpu) return 'tier-b';
	if (input.crossOriginIsolated) return 'tier-c';
	return 'tier-d';
}

export function tierLabel(tier: RuntimeTier): string {
	switch (tier) {
		case 'tier-a':
			return 'WebGPU + SAB (Completo)';
		case 'tier-b':
			return 'WebGPU (Single-thread WASM)';
		case 'tier-c':
			return 'WebGL2 + SAB (Fallback)';
		case 'tier-d':
			return 'WebGL2 Básico (Fallback)';
	}
}
