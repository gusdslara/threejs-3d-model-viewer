import { base } from '$app/paths';
import { BrowserCapabilitiesAdapter } from '$lib/adapters/capabilities/browser-capabilities.adapter';
import {
	ThreeWebGPUEngineAdapter,
	type BoneInfo,
	type PrimitiveKind,
	type TransformMode
} from '$lib/adapters/engine-three/three-webgpu-engine.adapter';
import { LocalProjectStorageAdapter } from '$lib/adapters/storage/local-project-storage.adapter';
import { clearAiModelCache, getStorageUsage } from '$lib/adapters/storage/ai-model-cache.adapter';
import {
	clearCheckpoint,
	markRunning,
	saveCheckpointImage,
	takeInterruptedJob
} from '$lib/adapters/storage/generation-checkpoint.adapter';
import { runNeuralJob } from '$lib/adapters/ai/neural-worker.client';
import { toDepthMap } from '$lib/adapters/ai/depth-map';
import { findModel, modelsForOutput, type AiProgressEvent, type GenerateOutput } from '$lib/core/domain/generation';
import type { NeuralDevice, NeuralJob, NeuralJobResults } from '$lib/core/domain/neural-jobs';
import type { RuntimeCapabilities } from '$lib/core/domain/capabilities';
import type { EditTool, ExportFormat, SceneStats, WorkspaceMode } from '$lib/core/domain/mode';
import { HistoryStack, type SavedProjectMeta } from '$lib/core/domain/project';
import type { SculptBrushKind } from '$lib/core/geometry/mesh-ops';
import type { RigPresetKind } from '$lib/core/geometry/rigging';

export interface DemoModelOption {
	id: string;
	name: string;
	kind: 'gltf' | 'primitive';
	url?: string;
	fileName?: string;
	primitive?: PrimitiveKind;
	description: string;
}

export const DEMO_MODELS: readonly DemoModelOption[] = [
	{
		id: 'millennium-falcon',
		name: 'Millennium Falcon',
		kind: 'gltf',
		url: '/demos/millennium_falcon/scene.gltf',
		fileName: 'scene.gltf',
		description: 'Modelo clássico GLTF com texturas'
	},
	{
		id: 'studio-sphere',
		name: 'Esfera (Sculpt/Rig)',
		kind: 'primitive',
		primitive: 'sphere',
		description: 'Subdividida, pronta para esculpir e riggar'
	},
	{
		id: 'studio-torus',
		name: 'Torus (Pintura)',
		kind: 'primitive',
		primitive: 'torus',
		description: 'Anel 3D para testar luz, decimate e pintura'
	},
	{
		id: 'studio-cube',
		name: 'Cubo Subdividido',
		kind: 'primitive',
		primitive: 'cube',
		description: 'Base geométrica para modelagem'
	}
];

export class StudioState {
	mode = $state<WorkspaceMode>('view');
	editTool = $state<EditTool>('transform');
	activeAssetName = $state<string>('Cena vazia');
	activeFileName = $state<string>('');
	activeBuffer = $state<ArrayBuffer | null>(null);
	hasModel = $state(false);
	isLoading = $state(false);
	errorMessage = $state<string | null>(null);
	statusMessage = $state<string>('Pronto — abra um arquivo, escolha um demo ou gere com IA');
	wireframe = $state(false);
	autoRotate = $state(false);
	showGrid = $state(true);
	exposure = $state(1.1);
	libraryOpen = $state(false);
	savedProjects = $state<SavedProjectMeta[]>([]);
	storageUsageBytes = $state(0);
	capabilities = $state<RuntimeCapabilities | null>(null);
	stats = $state<SceneStats>({
		triangles: 0,
		vertices: 0,
		splats: 0,
		drawCalls: 0,
		backend: 'initializing',
		fps: 0
	});

	// Estado de edição (Fase 2)
	transformActive = $state(false);
	transformMode = $state<TransformMode>('translate');
	sculptBrush = $state<SculptBrushKind>('inflate');
	sculptRadius = $state(0.45);
	sculptStrength = $state(0.6);
	paintColor = $state('#4f8cff');
	paintRadius = $state(0.4);
	paintOpacity = $state(0.8);
	decimateRatio = $state(0.3);
	canUndo = $state(false);
	canRedo = $state(false);

	// Estado de geração (Fase 3)
	depthScale = $state(0.85);
	edgeThreshold = $state(0.18);
	depthGridSize = $state(128);
	depthMode = $state<'heightfield' | 'perspective'>('heightfield');
	depthInvert = $state(false);
	preferWebGpuAi = $state(true);
	output = $state<GenerateOutput>('mesh');
	textModelId = $state('sdxs-512');
	imageModelId = $state('triposr');
	meshResolution = $state(128);
	removeBackground = $state(true);
	translatePrompt = $state(true);
	sourceImage = $state.raw<Blob | null>(null);
	sourceImageUrl = $state<string | null>(null);
	sourceName = $state('');
	cutoutUrl = $state<string | null>(null);
	lastPromptUsed = $state<string | null>(null);
	jobSeconds = $state(0);
	aiBusy = $state(false);
	aiProgress = $state<AiProgressEvent | null>(null);
	lastDepthPreviewUrl = $state<string | null>(null);
	lastAiSummary = $state<string | null>(null);

	// Estado de Splatting & Rigging (Fase 4)
	splatPointSize = $state(0.04);
	splatOpacity = $state(0.95);
	rigPreset = $state<RigPresetKind>('humanoid');
	bones = $state<BoneInfo[]>([]);
	selectedBoneIndex = $state<number>(0);
	showWeightHeatmap = $state(false);
	demoWave = $state(false);

	readonly engine = new ThreeWebGPUEngineAdapter();
	readonly history = new HistoryStack();
	private readonly capsAdapter = new BrowserCapabilitiesAdapter();
	private readonly storage = new LocalProjectStorageAdapter();
	private jobAbort: AbortController | null = null;
	private unsubStats: (() => void) | null = null;
	private preStrokeSnapshot: { positions: Float32Array; normals: Float32Array } | null = null;

	async initViewport(container: HTMLElement): Promise<void> {
		this.errorMessage = null;
		this.statusMessage = 'Inicializando engine WebGPU...';
		try {
			this.capabilities = await this.capsAdapter.detect();
			this.unsubStats = this.engine.onStats((s) => {
				this.stats = s;
			});
			const backend = await this.engine.mount(container);
			this.statusMessage = `Engine pronta (${backend.toUpperCase()}) — cena vazia`;
			await Promise.all([this.refreshLibrary(), this.refreshStorageUsage(), this.recoverInterruptedJob()]);
		} catch (err) {
			this.errorMessage = err instanceof Error ? err.message : String(err);
			this.statusMessage = 'Falha ao inicializar viewport';
		}
	}

	/** Se a aba caiu no meio de uma geração, avisa e devolve a imagem que já estava pronta. */
	private async recoverInterruptedJob(): Promise<void> {
		const job = await takeInterruptedJob();
		if (!job) return;
		this.setMode('generate');
		if (job.image) this.setSourceImage(job.image, job.name);
		this.errorMessage =
			`A geração anterior parou em "${job.step}", provavelmente por falta de memória no aparelho. ` +
			(job.image
				? 'A imagem foi recuperada: feche outros aplicativos e toque em "Gerar 3D desta imagem", ou use o Depth Anything V2 Small, que é bem mais leve.'
				: 'Os modelos já baixados foram mantidos: feche outros aplicativos e tente de novo.');
	}

	private syncHistoryFlags(): void {
		this.canUndo = this.history.canUndo;
		this.canRedo = this.history.canRedo;
	}

	setMode(next: WorkspaceMode): void {
		this.mode = next;
		const showGizmo = next === 'edit' && this.editTool === 'transform' && this.transformActive;
		this.engine.setTransformMode(showGizmo, this.transformMode);
	}

	setEditTool(tool: EditTool): void {
		this.editTool = tool;
		const showGizmo = this.mode === 'edit' && tool === 'transform' && this.transformActive;
		this.engine.setTransformMode(showGizmo, this.transformMode);
		if (tool !== 'rig' && this.showWeightHeatmap) {
			this.showWeightHeatmap = false;
			this.engine.showBoneWeightHeatmap(null);
		}
	}

	toggleTransformGizmo(active?: boolean): void {
		this.transformActive = active ?? !this.transformActive;
		this.engine.setTransformMode(
			this.mode === 'edit' && this.editTool === 'transform' && this.transformActive,
			this.transformMode
		);
	}

	setTransformMode(mode: TransformMode): void {
		this.transformMode = mode;
		this.transformActive = true;
		this.engine.setTransformMode(this.mode === 'edit' && this.editTool === 'transform', mode);
	}

	newScene(): void {
		this.engine.clearScene();
		this.activeAssetName = 'Cena vazia';
		this.activeFileName = '';
		this.activeBuffer = null;
		this.hasModel = false;
		this.bones = [];
		this.showWeightHeatmap = false;
		this.demoWave = false;
		this.errorMessage = null;
		this.history.clear();
		this.syncHistoryFlags();
		this.statusMessage = 'Nova cena vazia';
	}

	async openDemo(demoId: string): Promise<void> {
		const demo = DEMO_MODELS.find((d) => d.id === demoId);
		if (!demo) return;
		if (demo.kind === 'gltf' && demo.url && demo.fileName) {
			await this.loadFromUrl(demo.name, `${base}${demo.url}`, demo.fileName);
		} else if (demo.primitive) {
			this.spawnPrimitive(demo.primitive);
			this.activeAssetName = demo.name;
		}
	}

	setOutput(output: GenerateOutput): void {
		this.output = output;
		const allowed = modelsForOutput(output);
		if (!allowed.some((m) => m.id === this.imageModelId)) {
			this.imageModelId = allowed[0]?.id ?? this.imageModelId;
		}
	}

	setSourceImage(image: Blob, name: string): void {
		if (this.sourceImageUrl) URL.revokeObjectURL(this.sourceImageUrl);
		this.setCutout(null);
		this.lastDepthPreviewUrl = null;
		this.lastAiSummary = null;
		this.lastPromptUsed = null;
		this.sourceImage = image;
		this.sourceName = name;
		this.sourceImageUrl = URL.createObjectURL(image);
	}

	private setCutout(blob: Blob | null): void {
		if (this.cutoutUrl) URL.revokeObjectURL(this.cutoutUrl);
		this.cutoutUrl = blob ? URL.createObjectURL(blob) : null;
	}

	cancelGeneration(): void {
		this.jobAbort?.abort(new DOMException('Geração cancelada', 'AbortError'));
	}

	private runJob<J extends NeuralJob>(job: J, signal: AbortSignal): Promise<NeuralJobResults[J['op']]> {
		return runNeuralJob(job, {
			ortBaseUrl: new URL(`${base}/ort/`, location.origin).href,
			preferWebGpu: this.preferWebGpuAi,
			signal,
			onProgress: (event) => {
				this.aiProgress = event;
				this.statusMessage = event.detail;
				markRunning(event.detail);
			}
		});
	}

	/** Envolve um fluxo de IA com estado de carregamento, cronômetro, cancelamento e erro. */
	private async withAiJob(run: (signal: AbortSignal) => Promise<void>): Promise<void> {
		if (this.aiBusy) return;
		const abort = new AbortController();
		this.jobAbort = abort;
		this.aiBusy = true;
		this.isLoading = true;
		this.errorMessage = null;
		this.jobSeconds = 0;
		const started = performance.now();
		// Visualizador parado: a GPU e a memória ficam para a IA
		this.engine.setPaused(true);
		markRunning('Início');
		// Com a tela apagada o celular congela ou fecha a aba
		let wakeLock: WakeLockSentinel | undefined;
		const keepAwake = async (): Promise<void> => {
			if (document.hidden) return;
			wakeLock = await navigator.wakeLock?.request('screen').catch(() => undefined);
			if (abort.signal.aborted || !this.aiBusy) void wakeLock?.release();
		};
		void keepAwake();
		document.addEventListener('visibilitychange', keepAwake);
		const timer = setInterval(() => (this.jobSeconds = Math.round((performance.now() - started) / 1000)), 500);
		try {
			await run(abort.signal);
		} catch (err) {
			if (abort.signal.aborted) {
				this.statusMessage = 'Geração cancelada';
			} else {
				this.errorMessage = err instanceof Error ? err.message : String(err);
				this.statusMessage = 'Falha na geração';
			}
		} finally {
			clearInterval(timer);
			document.removeEventListener('visibilitychange', keepAwake);
			void wakeLock?.release().catch(() => undefined);
			this.engine.setPaused(false);
			void clearCheckpoint();
			this.jobAbort = null;
			this.aiBusy = false;
			this.isLoading = false;
			this.aiProgress = null;
			void this.refreshStorageUsage();
		}
	}

	/** Texto → imagem; com `then3d`, segue direto para o modelo 3D. */
	async generateImageFromPrompt(prompt: string, then3d: boolean): Promise<void> {
		const text = prompt.trim();
		if (!text) {
			this.errorMessage = 'Descreva o que você quer gerar.';
			return;
		}
		await this.withAiJob(async (signal) => {
			const started = performance.now();
			const result = await this.runJob(
				{
					op: 'text-to-image',
					modelId: this.textModelId,
					prompt: text,
					translate: this.translatePrompt,
					asObject: this.output !== 'scene',
					seed: Math.floor(Math.random() * 2 ** 31)
				},
				signal
			);
			this.setSourceImage(result.image, text.slice(0, 40));
			this.lastPromptUsed = result.promptUsed;
			this.lastAiSummary = this.summary(this.textModelId, result.device, started);
			this.statusMessage = 'Imagem gerada';
			if (then3d) {
				await saveCheckpointImage(result.image, this.sourceName);
				await this.build3d(signal);
			}
		});
	}

	/** Imagem atual → modelo 3D, relevo ou splats. */
	async generate3dFromSource(): Promise<void> {
		if (!this.sourceImage) {
			this.errorMessage = 'Escolha ou gere uma imagem primeiro.';
			return;
		}
		const image = this.sourceImage;
		await this.withAiJob(async (signal) => {
			await saveCheckpointImage(image, this.sourceName);
			await this.build3d(signal);
		});
	}

	private summary(modelId: string, device: NeuralDevice, started: number): string {
		const seconds = ((performance.now() - started) / 1000).toFixed(1);
		return `${findModel(modelId).name} · ${device === 'webgpu' ? 'GPU' : 'CPU'} · ${seconds}s`;
	}

	private async build3d(signal: AbortSignal): Promise<void> {
		const image = this.sourceImage;
		if (!image) return;
		const started = performance.now();
		const model = findModel(this.imageModelId);
		const output = this.output === 'splat' ? 'splat' : 'mesh';
		let counts: { triangles: number; splats: number };
		let device: NeuralDevice;

		if (model.task === 'image-to-3d') {
			const result = await this.runJob(
				{
					op: 'image-to-3d',
					image,
					resolution: this.meshResolution,
					removeBackground: this.removeBackground
				},
				signal
			);
			this.setCutout(result.cutout);
			this.lastDepthPreviewUrl = null;
			counts = this.engine.showGeneratedMesh(result.mesh, output);
			device = result.device;
		} else {
			const raw = await this.runJob({ op: 'depth', image, hfRepoId: model.hfRepoId }, signal);
			const map = toDepthMap(raw, this.depthGridSize);
			this.setCutout(null);
			this.lastDepthPreviewUrl = map.previewDataUrl;
			counts = await this.engine.generateFromImage(
				image,
				output,
				{
					depthScale: this.depthScale,
					edgeThreshold: this.edgeThreshold,
					gridSize: this.depthGridSize,
					mode: this.output === 'scene' ? 'perspective' : 'heightfield',
					invert: this.depthInvert
				},
				map
			);
			device = raw.device;
		}

		this.activeAssetName = this.sourceName || 'modelo-ia';
		this.activeFileName = `${this.activeAssetName}.${output === 'splat' ? 'splat' : 'glb'}`;
		this.activeBuffer = null;
		this.hasModel = true;
		this.bones = [];
		this.history.clear();
		this.syncHistoryFlags();
		this.lastAiSummary = this.summary(model.id, device, started);
		this.statusMessage =
			output === 'splat'
				? `Gerados ${counts.splats.toLocaleString('pt-BR')} splats`
				: `Modelo gerado: ${counts.triangles.toLocaleString('pt-BR')} triângulos`;
	}

	spawnPrimitive(kind: PrimitiveKind): void {
		this.engine.spawnPrimitive(kind);
		this.activeAssetName = `Primitiva ${kind}`;
		this.activeFileName = `${kind}.glb`;
		this.activeBuffer = null;
		this.hasModel = true;
		this.bones = [];
		this.history.clear();
		this.syncHistoryFlags();
		this.statusMessage = `Criado ${kind}`;
	}

	beginInteractiveStroke(): void {
		if (this.mode === 'edit' && this.editTool === 'sculpt') {
			this.preStrokeSnapshot = this.engine.getModelPositionsSnapshot();
		}
	}

	applyPointerEdit(clientX: number, clientY: number): boolean {
		if (this.mode !== 'edit') return false;
		if (this.editTool === 'sculpt') {
			return this.engine.applyInteractiveSculpt(
				clientX,
				clientY,
				this.sculptBrush,
				this.sculptRadius,
				this.sculptStrength
			);
		}
		if (this.editTool === 'paint') {
			return this.engine.applyInteractivePaint(
				clientX,
				clientY,
				this.paintColor,
				this.paintRadius,
				this.paintOpacity
			);
		}
		return false;
	}

	commitInteractiveStroke(): void {
		if (!this.preStrokeSnapshot) return;
		const before = this.preStrokeSnapshot;
		const after = this.engine.getModelPositionsSnapshot();
		this.preStrokeSnapshot = null;
		if (!after) return;

		this.history.push({
			label: `Sculpt (${this.sculptBrush})`,
			byteSize: before.positions.byteLength + after.positions.byteLength,
			execute: () => this.engine.restoreModelPositions(after.positions, after.normals),
			undo: () => this.engine.restoreModelPositions(before.positions, before.normals)
		});
		this.syncHistoryFlags();
	}

	async undo(): Promise<void> {
		const cmd = await this.history.undo();
		this.syncHistoryFlags();
		if (cmd) this.statusMessage = `Desfeito: ${cmd.label}`;
	}

	async redo(): Promise<void> {
		const cmd = await this.history.redo();
		this.syncHistoryFlags();
		if (cmd) this.statusMessage = `Refeito: ${cmd.label}`;
	}

	async decimate(): Promise<void> {
		try {
			const counts = await this.engine.decimateCurrent(this.decimateRatio);
			this.activeBuffer = null;
			this.statusMessage = `Malha simplificada: ${counts.triangles.toLocaleString('pt-BR')} tris`;
		} catch (err) {
			this.errorMessage = err instanceof Error ? err.message : String(err);
		}
	}

	recalculateNormals(): void {
		this.engine.recalculateNormals();
		this.statusMessage = 'Normais recalculadas';
	}

	async applyRig(): Promise<void> {
		this.isLoading = true;
		this.errorMessage = null;
		this.statusMessage = `Aplicando auto-rig (${this.rigPreset})...`;
		try {
			this.bones = await this.engine.applyAutoRig(this.rigPreset);
			this.selectedBoneIndex = 0;
			this.activeBuffer = null;
			this.statusMessage = `Esqueleto criado (${this.bones.length} ossos)`;
		} catch (err) {
			this.errorMessage = err instanceof Error ? err.message : String(err);
		} finally {
			this.isLoading = false;
		}
	}

	setBoneRotationAxis(axis: 0 | 1 | 2, value: number): void {
		const b = this.bones[this.selectedBoneIndex];
		if (!b) return;
		const rot: [number, number, number] = [...b.rotation];
		rot[axis] = value;
		b.rotation = rot;
		this.engine.setBoneRotation(b.index, rot[0], rot[1], rot[2]);
	}

	toggleHeatmap(): void {
		this.showWeightHeatmap = !this.showWeightHeatmap;
		this.engine.showBoneWeightHeatmap(this.showWeightHeatmap ? this.selectedBoneIndex : null);
	}

	selectBone(index: number): void {
		this.selectedBoneIndex = index;
		if (this.showWeightHeatmap) {
			this.engine.showBoneWeightHeatmap(index);
		}
	}

	toggleDemoWave(): void {
		this.demoWave = !this.demoWave;
		this.engine.setDemoWaveActive(this.demoWave);
	}

	setSplatPointSize(size: number): void {
		this.splatPointSize = size;
		this.engine.setSplatPointSize(size);
	}

	setSplatOpacity(opacity: number): void {
		this.splatOpacity = opacity;
		this.engine.setSplatOpacity(opacity);
	}

	async openDemoFalcon(): Promise<void> {
		await this.loadFromUrl(
			'Millennium Falcon',
			`${base}/demos/millennium_falcon/scene.gltf`,
			'scene.gltf'
		);
	}

	async loadFromUrl(name: string, url: string, fileName: string, targetMode?: WorkspaceMode): Promise<void> {
		this.isLoading = true;
		this.errorMessage = null;
		this.statusMessage = `Carregando ${name}...`;
		try {
			await this.engine.loadAsset({ name, kind: 'mesh', url, fileName });
			this.activeAssetName = name;
			this.activeFileName = fileName;
			this.activeBuffer = null;
			this.hasModel = true;
			this.bones = [];
			this.history.clear();
			this.syncHistoryFlags();
			if (targetMode) this.setMode(targetMode);
			this.statusMessage = `${name} carregado`;
		} catch (err) {
			this.errorMessage = err instanceof Error ? err.message : String(err);
			this.statusMessage = 'Erro ao carregar modelo';
		} finally {
			this.isLoading = false;
		}
	}

	async loadLocalFile(file: File, targetMode?: WorkspaceMode): Promise<void> {
		this.isLoading = true;
		this.errorMessage = null;
		this.statusMessage = `Abrindo ${file.name}...`;
		try {
			const buffer = await file.arrayBuffer();
			await this.engine.loadAsset({
				name: file.name.replace(/\.[^.]+$/, ''),
				kind: file.name.match(/\.(splat|spz|ksplat)$/i) ? 'splat' : 'mesh',
				buffer,
				fileName: file.name
			});
			this.activeAssetName = file.name.replace(/\.[^.]+$/, '');
			this.activeFileName = file.name;
			this.activeBuffer = buffer;
			this.hasModel = true;
			this.bones = [];
			this.history.clear();
			this.syncHistoryFlags();
			if (targetMode) this.setMode(targetMode);
			this.statusMessage = `${file.name} aberto`;
		} catch (err) {
			console.warn('[studio] arquivo não abriu:', err);
			this.errorMessage = `Não foi possível abrir "${file.name}". O arquivo pode estar corrompido, incompleto ou em um formato não suportado.`;
			this.statusMessage = 'Erro ao abrir arquivo';
		} finally {
			this.isLoading = false;
		}
	}

	async saveCurrentToLibrary(): Promise<void> {
		try {
			const blob = this.activeBuffer
				? new Blob([this.activeBuffer])
				: await this.engine.exportCurrent(this.stats.splats > 0 && this.stats.triangles === 0 ? 'splat' : 'glb');
			const buffer = await blob.arrayBuffer();
			// randomUUID não existe em páginas HTTP comuns
			const id = crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
			const isSplat = this.stats.splats > 0 && this.stats.triangles === 0;
			const fileName = this.activeBuffer
				? this.activeFileName
				: `${(this.activeAssetName || 'modelo').replace(/[\\/:*?"<>|]/g, ' ')}.${isSplat ? 'splat' : 'glb'}`;
			const now = Date.now();
			const meta: SavedProjectMeta = {
				id,
				name: this.activeAssetName || 'Projeto sem nome',
				kind: this.stats.splats > 0 && this.stats.triangles === 0 ? 'splat' : 'mesh',
				origin: this.activeBuffer ? 'imported' : 'generated',
				fileName,
				byteSize: buffer.byteLength,
				createdAt: now,
				updatedAt: now,
				opfsPath: `projects/${id}/${fileName}`
			};
			await this.storage.saveProject(meta, buffer);
			await this.refreshLibrary();
			this.statusMessage = `Salvo na Biblioteca Local (${(buffer.byteLength / 1024 / 1024).toFixed(2)} MB)`;
		} catch (err) {
			this.errorMessage = err instanceof Error ? err.message : String(err);
		}
	}

	async openSavedProject(meta: SavedProjectMeta, targetMode: WorkspaceMode): Promise<void> {
		this.isLoading = true;
		this.errorMessage = null;
		this.statusMessage = `Abrindo ${meta.name} da Biblioteca Local...`;
		try {
			const buffer = await this.storage.readProjectData(meta);
			await this.engine.loadAsset({
				name: meta.name,
				kind: meta.kind,
				buffer,
				fileName: meta.fileName
			});
			this.activeAssetName = meta.name;
			this.activeFileName = meta.fileName;
			this.activeBuffer = buffer;
			this.hasModel = true;
			this.setMode(targetMode);
			this.libraryOpen = false;
			this.statusMessage = `${meta.name} aberto em modo ${targetMode === 'edit' ? 'Editar' : 'Visualizar'}`;
		} catch (err) {
			this.errorMessage = err instanceof Error ? err.message : String(err);
		} finally {
			this.isLoading = false;
		}
	}

	async deleteSavedProject(id: string): Promise<void> {
		await this.storage.deleteProject(id);
		await this.refreshLibrary();
		this.statusMessage = 'Projeto removido da biblioteca local';
	}

	async clearDownloadedModels(): Promise<void> {
		await clearAiModelCache();
		await this.refreshStorageUsage();
		this.statusMessage = 'Modelos de IA removidos deste navegador';
	}

	async refreshLibrary(): Promise<void> {
		try {
			this.savedProjects = await this.storage.listProjects();
		} catch {
			this.savedProjects = [];
		}
	}

	async refreshStorageUsage(): Promise<void> {
		this.storageUsageBytes = await getStorageUsage();
	}

	async exportModel(format: ExportFormat): Promise<void> {
		try {
			this.statusMessage = `Exportando .${format}...`;
			const blob = await this.engine.exportCurrent(format);
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = `${this.activeAssetName || 'modelo'}.${format}`;
			a.click();
			URL.revokeObjectURL(url);
			this.statusMessage = `Exportado .${format} com sucesso`;
		} catch (err) {
			this.errorMessage = err instanceof Error ? err.message : String(err);
		}
	}

	toggleWireframe(): void {
		this.wireframe = !this.wireframe;
		this.engine.setWireframe(this.wireframe);
	}

	toggleAutoRotate(): void {
		this.autoRotate = !this.autoRotate;
		this.engine.setAutoRotate(this.autoRotate);
	}

	toggleGrid(): void {
		this.showGrid = !this.showGrid;
		this.engine.setShowGrid(this.showGrid);
	}

	setExposure(value: number): void {
		this.exposure = value;
		this.engine.setExposure(value);
	}

	destroy(): void {
		this.cancelGeneration();
		this.unsubStats?.();
		this.unsubStats = null;
		this.engine.dispose();
	}
}
