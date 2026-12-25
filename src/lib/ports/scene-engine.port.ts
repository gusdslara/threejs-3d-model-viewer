import type { AssetKind, ExportFormat, SceneStats } from '$lib/core/domain/mode';

export interface LoadAssetInput {
	name: string;
	kind: AssetKind;
	url?: string;
	buffer?: ArrayBuffer;
	fileName: string;
}

export interface SceneEnginePort {
	mount(container: HTMLElement): Promise<'webgpu' | 'webgl2'>;
	dispose(): void;
	loadAsset(input: LoadAssetInput): Promise<{ vertices: number; triangles: number; splats: number }>;
	setWireframe(enabled: boolean): void;
	setAutoRotate(enabled: boolean): void;
	setExposure(value: number): void;
	setShowGrid(enabled: boolean): void;
	resetCamera(): void;
	exportCurrent(format: ExportFormat): Promise<Blob>;
	onStats(cb: (stats: SceneStats) => void): () => void;
}
