import { base } from '$app/paths';
import { BrowserCapabilitiesAdapter } from '$lib/adapters/capabilities/browser-capabilities.adapter';
import { ThreeWebGPUEngineAdapter, type PrimitiveKind } from '$lib/adapters/engine-three/three-webgpu-engine.adapter';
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
import type { ExportFormat, SceneStats, WorkspaceMode } from '$lib/core/domain/mode';
import type { SavedProjectMeta } from '$lib/core/domain/project';
import { EditorState, type StartKind } from './editor.svelte';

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
		name: 'Esfera',
		kind: 'primitive',
		primitive: 'sphere',
		description: 'Subdividida, pronta para esculpir'
	},
	{
		id: 'studio-torus',
		name: 'Torus',
		kind: 'primitive',
		primitive: 'torus',
		description: 'Anel 3D para testar luz e pintura'
	},
	{
		id: 'studio-cube',
		name: 'Cubo Subdividido',
		kind: 'primitive',
		primitive: 'cube',
		description: 'Base geométrica para modelagem'
	}
];

/** Registro do salvamento automático; não aparece na lista da Biblioteca. */
const AUTOSAVE = 'autosave';
// randomUUID não existe em páginas HTTP comuns
const newProjectId = (): string => crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

const isProject = (fileName: string): boolean => /\.studio3d$/i.test(fileName);

export class StudioState {
	mode = $state<WorkspaceMode>('view');
	activeAssetName = $state<string>('Cena vazia');
	activeFileName = $state<string>('');
	activeBuffer = $state<ArrayBuffer | null>(null);
	/** Há algo aberto fora do editor (arquivo, demo ou geração). */
	private loaded = $state(false);
	/** A cena pertence ao editor: ele desenha, salva e exporta. */
	editorOwns = $state(false);
	/** Modelos gerados entram na cena do editor em vez de substituí-la. */
	addToScene = $state(true);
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

	splatPointSize = $state(0.04);
	splatOpacity = $state(0.95);
	readonly engine = new ThreeWebGPUEngineAdapter();
	readonly editor = new EditorState();
	private readonly capsAdapter = new BrowserCapabilitiesAdapter();
	private readonly storage = new LocalProjectStorageAdapter();
	/** Projeto da Biblioteca que está aberto: Salvar atualiza ele. */
	private projectId: string | null = null;
	private savedDoc = $state.raw<unknown>(null);
	/** Conteúdo que veio pronto e nunca foi salvo (gerado por IA ou recuperado). */
	private fresh = $state(false);
	private jobAbort: AbortController | null = null;
	private unsubStats: (() => void) | null = null;

	get hasModel(): boolean {
		return this.editorOwns ? this.editor.hasContent : this.loaded;
	}

	get canAddToScene(): boolean {
		return this.editorOwns && this.editor.hasContent && this.output !== 'splat';
	}

	async initViewport(container: HTMLElement): Promise<void> {
		this.errorMessage = null;
		this.statusMessage = 'Inicializando engine WebGPU...';
		try {
			this.capabilities = await this.capsAdapter.detect();
			this.unsubStats = this.engine.onStats((s) => {
				this.stats = s;
			});
			const backend = await this.engine.mount(container);
			this.editor.attach(this.engine.editorHost());
			this.statusMessage = `Engine pronta (${backend.toUpperCase()}) — cena vazia`;
			await Promise.all([this.refreshLibrary(true), this.refreshStorageUsage(), this.recoverInterruptedJob()]);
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

	setMode(next: WorkspaceMode): void {
		if (next === 'edit' && !this.enterEditor()) return;
		if (next !== 'edit') this.editor.close();
		this.mode = next;
	}

	/** Passa para o editor o que estiver aberto; sem nada, começa com um cubo, como no Blender. */
	private enterEditor(): boolean {
		if (!this.editorOwns) {
			if (this.loaded && this.stats.triangles === 0 && this.stats.splats > 0) {
				this.errorMessage = 'Splats são uma nuvem de pontos, sem malha para editar. Gere ou abra um modelo do tipo Objeto 3D.';
				return false;
			}
			if (this.loaded) {
				this.editor.adopt(this.engine.restRoot(), this.activeAssetName, this.engine.animations);
			} else {
				this.editor.startWithCube();
				this.activeAssetName = this.freeName();
				this.forget();
			}
			this.engine.handOver();
			this.editorOwns = true;
			this.loaded = false;
			this.activeBuffer = null;
		}
		this.engine.setAutoRotate(false);
		this.autoRotate = false;
		if (this.wireframe) this.toggleWireframe();
		this.editor.open();
		return true;
	}

	/** Um modelo novo tomou a cena; se estava editando, ele já entra no editor. */
	private took(name: string, fileName: string, buffer: ArrayBuffer | null): void {
		this.editorOwns = false;
		this.editor.reset();
		this.forget();
		this.loaded = true;
		this.activeAssetName = name;
		this.activeFileName = fileName;
		this.activeBuffer = buffer;
		if (this.mode === 'edit' && !this.enterEditor()) this.setMode('view');
	}

	resetCamera(): void {
		if (this.editorOwns) this.editor.home();
		else this.engine.resetCamera();
	}

	/** Há trabalho que ainda não está na Biblioteca. */
	get unsaved(): boolean {
		return this.hasModel && (this.fresh || (this.editorOwns && this.editor.canUndo && this.editor.doc !== this.savedDoc));
	}

	/** Antes de trocar a cena, guarda na Biblioteca o que não foi salvo. Devolve false se a pessoa desistir. */
	private async keepCurrent(): Promise<boolean> {
		if (!this.unsaved) return true;
		const name = this.activeAssetName;
		if (await this.saveCurrentToLibrary()) {
			this.editor.message = `"${name}" foi guardado na Biblioteca.`;
			return true;
		}
		return confirm(`Não foi possível guardar "${name}" na Biblioteca. Continuar e perder a cena atual?`);
	}

	/** Começa um modelo do zero, já no editor. */
	async newModel(kind: StartKind): Promise<boolean> {
		if (!(await this.keepCurrent())) return false;
		this.engine.clearScene();
		this.editor.startWith(kind);
		this.engine.handOver();
		this.editorOwns = true;
		this.loaded = false;
		this.activeAssetName = this.freeName();
		this.activeFileName = '';
		this.activeBuffer = null;
		this.forget();
		this.errorMessage = null;
		this.mode = 'edit';
		this.autoRotate = false;
		this.engine.setAutoRotate(false);
		if (this.wireframe) this.toggleWireframe();
		this.editor.open();
		if (kind === 'draw') this.editor.drawFrom('front');
		this.statusMessage = 'Novo modelo';
		return true;
	}

	/** Novo modelo, Novo modelo 2… para não se confundirem na Biblioteca. */
	private freeName(): string {
		const used = new Set(this.savedProjects.map((p) => p.name));
		let name = 'Novo modelo';
		for (let i = 2; used.has(name); i++) name = 'Novo modelo ' + i;
		return name;
	}

	private forget(): void {
		this.projectId = null;
		this.savedDoc = null;
		this.fresh = false;
	}

	// ---------------------------------------------------------------- Salvamento automático

	/** Trabalho de uma sessão anterior que fechou sem salvar. */
	recovery = $state<SavedProjectMeta | null>(null);
	private autosaveTimer: ReturnType<typeof setTimeout> | undefined;
	private autosaving = false;
	private autosavedDoc: unknown = null;

	scheduleAutosave(): void {
		clearTimeout(this.autosaveTimer);
		if (this.unsaved && this.editorOwns) this.autosaveTimer = setTimeout(() => void this.autosave(), this.stats.triangles > 300_000 ? 30_000 : 4000);
	}

	async autosave(): Promise<void> {
		clearTimeout(this.autosaveTimer);
		const doc = this.editor.doc;
		if (this.autosaving || this.aiBusy || !this.editorOwns || !this.unsaved || doc === this.autosavedDoc) return;
		this.autosaving = true;
		try {
			await this.keepRecovery();
			const data = await this.editor.save();
			const now = Date.now();
			await this.storage.saveProject(
				{ id: AUTOSAVE, name: this.activeAssetName, kind: 'mesh', origin: 'generated', fileName: 'autosave.studio3d', byteSize: data.byteLength, createdAt: now, updatedAt: now, opfsPath: 'projects/autosave/autosave.studio3d' },
				data.buffer
			);
			this.autosavedDoc = doc;
		} catch (err) {
			console.warn('[studio] salvamento automático falhou:', err);
		} finally {
			this.autosaving = false;
		}
	}

	/** O que sobrou da sessão anterior vai para a Biblioteca antes de ser sobrescrito. */
	private async keepRecovery(): Promise<void> {
		const old = this.recovery;
		if (!old) return;
		const id = newProjectId();
		await this.storage.saveProject({ ...old, id, name: old.name + ' (recuperado)', opfsPath: `projects/${id}/${old.fileName}` }, await this.storage.readProjectData(old));
		this.recovery = null;
		await this.refreshLibrary();
	}

	async resumeRecovery(): Promise<void> {
		const meta = this.recovery;
		if (!meta) return;
		this.isLoading = true;
		try {
			await this.openProject(meta.name, await this.storage.readProjectData(meta), 'edit');
			this.recovery = null;
			this.fresh = true;
			this.autosavedDoc = this.editor.doc;
		} catch (err) {
			this.errorMessage = err instanceof Error ? err.message : String(err);
		} finally {
			this.isLoading = false;
		}
	}

	async openDemo(demoId: string): Promise<void> {
		const demo = DEMO_MODELS.find((d) => d.id === demoId);
		if (!demo || !(await this.keepCurrent())) return;
		if (demo.kind === 'gltf' && demo.url && demo.fileName) {
			await this.loadFromUrl(demo.name, `${base}${demo.url}`, demo.fileName);
		} else if (demo.primitive) {
			this.spawnPrimitive(demo.primitive, demo.name);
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
		const merge = this.canAddToScene && this.addToScene;
		if (!merge && !(await this.keepCurrent())) return;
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

		const name = this.sourceName || 'modelo-ia';
		if (merge) this.mergeRoot(name);
		else {
			this.took(name, `${name}.${output === 'splat' ? 'splat' : 'glb'}`, null);
			this.fresh = true;
		}
		this.lastAiSummary = this.summary(model.id, device, started);
		this.statusMessage =
			output === 'splat'
				? `Gerados ${counts.splats.toLocaleString('pt-BR')} splats`
				: `Modelo gerado: ${counts.triangles.toLocaleString('pt-BR')} triângulos`;
	}

	/** Move o que a engine acabou de carregar para dentro da cena do editor. */
	private mergeRoot(name: string): void {
		const editing = this.mode === 'edit';
		this.editor.open();
		this.editor.merge(this.engine.root, name);
		this.engine.handOver();
		this.editor.sync();
		if (!editing) this.editor.close();
	}

	/** Importar do editor: soma o arquivo à cena. */
	async importIntoScene(file: File): Promise<void> {
		this.isLoading = true;
		try {
			const name = file.name.replace(/\.[^.]+$/, '');
			const { object, clips } = await this.engine.parseAsset({ name, kind: 'mesh', buffer: await file.arrayBuffer(), fileName: file.name });
			this.editor.merge(object, name, clips);
		} catch (err) {
			console.warn('[studio] importação falhou:', err);
			this.errorMessage = `Não foi possível importar "${file.name}".`;
		} finally {
			this.isLoading = false;
		}
	}

	private spawnPrimitive(kind: PrimitiveKind, name: string): void {
		this.engine.spawnPrimitive(kind);
		this.took(name, `${kind}.glb`, null);
		this.statusMessage = `${name} criado`;
	}

	setSplatPointSize(size: number): void {
		this.splatPointSize = size;
		this.engine.setSplatPointSize(size);
	}

	setSplatOpacity(opacity: number): void {
		this.splatOpacity = opacity;
		this.engine.setSplatOpacity(opacity);
	}

	async loadFromUrl(name: string, url: string, fileName: string): Promise<void> {
		this.isLoading = true;
		this.errorMessage = null;
		this.statusMessage = `Carregando ${name}...`;
		try {
			await this.engine.loadAsset({ name, kind: 'mesh', url, fileName });
			this.took(name, fileName, null);
			this.statusMessage = `${name} carregado`;
		} catch (err) {
			this.errorMessage = err instanceof Error ? err.message : String(err);
			this.statusMessage = 'Erro ao carregar modelo';
		} finally {
			this.isLoading = false;
		}
	}

	async loadLocalFile(file: File): Promise<void> {
		if (!(await this.keepCurrent())) return;
		this.isLoading = true;
		this.errorMessage = null;
		this.statusMessage = `Abrindo ${file.name}...`;
		try {
			const buffer = await file.arrayBuffer();
			const name = file.name.replace(/\.[^.]+$/, '');
			if (isProject(file.name)) await this.openProject(name, buffer, 'edit');
			else {
			await this.engine.loadAsset({
				name,
				kind: file.name.match(/\.(splat|spz|ksplat)$/i) ? 'splat' : 'mesh',
				buffer,
				fileName: file.name
			});
				this.took(name, file.name, buffer);
			}
			this.statusMessage = `${file.name} aberto`;
		} catch (err) {
			console.warn('[studio] arquivo não abriu:', err);
			this.errorMessage = `Não foi possível abrir "${file.name}". O arquivo pode estar corrompido, incompleto ou em um formato não suportado.`;
			this.statusMessage = 'Erro ao abrir arquivo';
		} finally {
			this.isLoading = false;
		}
	}

	private async openProject(name: string, buffer: ArrayBuffer, mode: WorkspaceMode): Promise<void> {
		await this.editor.load(buffer);
		this.forget();
		this.engine.handOver();
		this.editorOwns = true;
		this.loaded = false;
		this.activeAssetName = name;
		this.activeBuffer = null;
		this.editor.open();
		this.editor.home();
		this.mode = mode;
		if (mode !== 'edit') this.editor.close();
	}

	/** Baixa o projeto completo do editor: objetos, nós, texturas, ossos e animação. */
	async downloadProject(): Promise<void> {
		try {
			this.download(new Blob([await this.editor.save()]), 'studio3d');
		} catch (err) {
			this.errorMessage = err instanceof Error ? err.message : String(err);
		}
	}

	async renderImage(width: number, height: number): Promise<void> {
		try {
			this.download(await this.editor.render(width, height), 'png');
			this.statusMessage = 'Imagem renderizada';
		} catch (err) {
			this.errorMessage = err instanceof Error ? err.message : String(err);
		}
	}

	private download(blob: Blob, extension: string): void {
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = `${this.activeAssetName || 'modelo'}.${extension}`;
		a.click();
		// O download começa depois do clique; revogar na hora cancela em alguns navegadores
		setTimeout(() => URL.revokeObjectURL(url), 30_000);
	}

	/** Guarda na Biblioteca; se o projeto já está lá, atualiza. */
	async saveCurrentToLibrary(): Promise<boolean> {
		try {
			const isSplat = !this.editorOwns && this.stats.splats > 0 && this.stats.triangles === 0;
			const blob = this.editorOwns
				? new Blob([await this.editor.save()])
				: this.activeBuffer
					? new Blob([this.activeBuffer])
					: await this.engine.exportCurrent(isSplat ? 'splat' : 'glb');
			const doc = this.editor.doc;
			const buffer = await blob.arrayBuffer();
			const fileName = this.activeBuffer
				? this.activeFileName
				: `${(this.activeAssetName || 'modelo').replace(/[\\/:*?"<>|]/g, ' ')}.${this.editorOwns ? 'studio3d' : isSplat ? 'splat' : 'glb'}`;
			const now = Date.now();
			const old = this.savedProjects.find((p) => p.id === this.projectId);
			// Mudou de nome ou formato: grava ao lado e só depois apaga o antigo
			const id = old?.fileName === fileName ? old.id : newProjectId();
			const meta: SavedProjectMeta = {
				id,
				name: this.activeAssetName || 'Projeto sem nome',
				kind: isSplat ? 'splat' : 'mesh',
				origin: this.activeBuffer ? 'imported' : 'generated',
				fileName,
				byteSize: buffer.byteLength,
				createdAt: old?.createdAt ?? now,
				updatedAt: now,
				opfsPath: `projects/${id}/${fileName}`
			};
			await this.storage.saveProject(meta, buffer);
			if (old && old.id !== id) await this.storage.deleteProject(old.id);
			this.projectId = id;
			this.savedDoc = doc;
			this.fresh = false;
			clearTimeout(this.autosaveTimer);
			if (!this.recovery) await this.storage.deleteProject(AUTOSAVE);
			await this.refreshLibrary();
			this.statusMessage = `Salvo na Biblioteca Local (${(buffer.byteLength / 1024 / 1024).toFixed(2)} MB)`;
			return true;
		} catch (err) {
			this.errorMessage = err instanceof Error ? err.message : String(err);
			return false;
		}
	}

	async openSavedProject(meta: SavedProjectMeta, targetMode: WorkspaceMode): Promise<void> {
		if (!(await this.keepCurrent())) return;
		this.isLoading = true;
		this.errorMessage = null;
		this.statusMessage = `Abrindo ${meta.name} da Biblioteca Local...`;
		try {
			const buffer = await this.storage.readProjectData(meta);
			if (isProject(meta.fileName)) await this.openProject(meta.name, buffer, targetMode);
			else {
				await this.engine.loadAsset({ name: meta.name, kind: meta.kind, buffer, fileName: meta.fileName });
				this.took(meta.name, meta.fileName, buffer);
				this.setMode(targetMode);
			}
			this.projectId = meta.id;
			this.savedDoc = this.editor.doc;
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

	async refreshLibrary(starting = false): Promise<void> {
		try {
			const all = await this.storage.listProjects();
			this.savedProjects = all.filter((p) => p.id !== AUTOSAVE);
			if (starting) this.recovery = all.find((p) => p.id === AUTOSAVE) ?? null;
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
			if (this.editorOwns) {
				const { scene, clips } = await this.editor.export();
				this.download(await this.engine.exportCurrent(format, scene, clips), format);
			} else this.download(await this.engine.exportCurrent(format), format);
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
		clearTimeout(this.autosaveTimer);
		this.cancelGeneration();
		this.unsubStats?.();
		this.unsubStats = null;
		this.editor.dispose();
		this.engine.dispose();
	}
}
