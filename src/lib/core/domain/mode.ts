export type WorkspaceMode = 'view' | 'edit' | 'generate';

export type EditTool = 'transform' | 'sculpt' | 'boolean' | 'paint' | 'rig';

export type AssetKind = 'mesh' | 'splat' | 'scene';

export type ExportFormat = 'glb' | 'gltf' | 'obj' | 'stl' | 'ply' | 'spz' | 'splat';

export interface SceneStats {
	triangles: number;
	vertices: number;
	splats: number;
	drawCalls: number;
	backend: 'webgpu' | 'webgl2' | 'initializing';
	fps: number;
}
