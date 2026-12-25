<script lang="ts">
	import { onMount } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import {
		Cpu,
		Download,
		Eye,
		FilePlus2,
		FolderOpen,
		Grid3x3,
		Hammer,
		Layers,
		PanelRight,
		Redo2,
		RefreshCw,
		Rotate3d,
		RotateCcw,
		Save,
		Sparkles,
		Undo2,
		Upload,
		X
	} from '@lucide/svelte';
	import { base } from '$app/paths';
	import ActionMenu, { type StudioAction } from '$lib/components/ActionMenu.svelte';
	import EditPanel from '$lib/components/EditPanel.svelte';
	import EmptyState from '$lib/components/EmptyState.svelte';
	import GeneratePanel from '$lib/components/GeneratePanel.svelte';
	import LibraryDrawer from '$lib/components/LibraryDrawer.svelte';
	import ViewPanel from '$lib/components/ViewPanel.svelte';
	import WorkspacePanel, { type PanelSnap } from '$lib/components/WorkspacePanel.svelte';
	import { tierLabel } from '$lib/core/domain/capabilities';
	import type { ExportFormat, WorkspaceMode } from '$lib/core/domain/mode';
	import type { SavedProjectMeta } from '$lib/core/domain/project';
	import { StudioState } from '$lib/state/studio.svelte';

	const studio = new StudioState();
	// Mesma condição da variante `wide` em app.css
	const wide = new MediaQuery('(min-width: 1024px) and (min-height: 500.02px)');

	let viewportEl: HTMLDivElement | undefined = $state();
	let fileInputEl: HTMLInputElement | undefined = $state();
	let isDragging = $state(false);
	let isPointerPainting = $state(false);
	/** Toque não tem Shift: este modo faz o arrasto pintar/esculpir em vez de girar. */
	let brushMode = $state(false);
	let generateInputType = $state<'image' | 'text'>('text');
	let httpsUrl = $state<string | null>(null);
	let panelSnap = $state<PanelSnap>(wide.current ? 'half' : 'collapsed');
	let toast = $state<string | null>(null);
	let toastTimer: ReturnType<typeof setTimeout> | undefined;
	let jobCancelled = false;
	/** Área visível acima do teclado virtual; null com o teclado fechado. */
	let keyboardArea = $state<{ top: number; height: number } | null>(null);

	const modeItems: { id: WorkspaceMode; label: string; panel: string; icon: typeof Eye }[] = [
		{ id: 'view', label: 'Visualizar', panel: 'Cena e exportação', icon: Eye },
		{ id: 'edit', label: 'Editar', panel: 'Ferramentas de edição', icon: Hammer },
		{ id: 'generate', label: 'Gerar IA', panel: 'Gerar com IA local', icon: Sparkles }
	];
	const panelTitle = $derived(modeItems.find((m) => m.id === studio.mode)?.panel ?? '');
	const brushTool = $derived(studio.mode === 'edit' && (studio.editTool === 'sculpt' || studio.editTool === 'paint'));

	const actions = $derived<StudioAction[]>([
		{ id: 'new', label: 'Novo', title: 'Nova cena vazia', icon: FilePlus2, run: () => studio.newScene() },
		{ id: 'open', label: 'Abrir', title: 'Abrir arquivo local', icon: Upload, run: () => fileInputEl?.click() },
		{
			id: 'save',
			label: 'Salvar',
			title: 'Salvar na Biblioteca Local (OPFS/IndexedDB)',
			icon: Save,
			disabled: !studio.hasModel,
			run: () => void withToast(studio.saveCurrentToLibrary())
		},
		{ id: 'library', label: 'Biblioteca', title: 'Biblioteca Local', icon: FolderOpen, run: () => (studio.libraryOpen = true) },
		{
			id: 'export',
			label: 'Exportar GLB',
			title: 'Exportar GLB',
			icon: Download,
			primary: true,
			disabled: !studio.hasModel,
			run: () => exportModel('glb')
		}
	]);

	onMount(() => {
		if (!window.isSecureContext) httpsUrl = location.href.replace(/^http:/, 'https:');
		if (viewportEl) {
			void studio.initViewport(viewportEl);
		}
		const onKeyDown = (e: KeyboardEvent) => {
			// Dentro de um campo de texto, Ctrl+Z pertence ao campo
			if (e.target instanceof HTMLElement && e.target.matches('textarea, input[type="text"]')) return;
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
				e.preventDefault();
				if (e.shiftKey) void studio.redo();
				else void studio.undo();
			}
		};
		// O teclado virtual só encolhe o visualViewport (iOS e Android): seguimos ele para nada ficar coberto.
		const vv = window.visualViewport;
		const onVisualViewport = () => {
			if (!vv) return;
			const typing = document.activeElement?.matches('textarea, input[type="text"]') ?? false;
			const wasOpen = keyboardArea !== null;
			keyboardArea =
				typing && vv.scale < 1.05 && window.innerHeight - vv.height > 120 ? { top: vv.offsetTop, height: vv.height } : null;
			if (keyboardArea && !wasOpen) {
				requestAnimationFrame(() => document.activeElement?.scrollIntoView({ block: 'center' }));
			}
		};
		window.addEventListener('keydown', onKeyDown);
		vv?.addEventListener('resize', onVisualViewport);
		vv?.addEventListener('scroll', onVisualViewport);
		return () => {
			window.removeEventListener('keydown', onKeyDown);
			vv?.removeEventListener('resize', onVisualViewport);
			vv?.removeEventListener('scroll', onVisualViewport);
			clearTimeout(toastTimer);
			studio.destroy();
		};
	});

	/** Mostra por alguns segundos o resultado de uma ação que não muda a cena. */
	async function withToast(task: Promise<void>) {
		await task;
		if (studio.errorMessage) return;
		toast = studio.statusMessage;
		clearTimeout(toastTimer);
		toastTimer = setTimeout(() => (toast = null), 3000);
	}

	function exportModel(format: ExportFormat) {
		void withToast(studio.exportModel(format));
	}

	function selectMode(mode: WorkspaceMode) {
		const same = studio.mode === mode;
		studio.setMode(mode);
		if (wide.current) {
			if (panelSnap === 'collapsed') panelSnap = 'half';
		} else if (same) {
			panelSnap = panelSnap === 'collapsed' ? 'half' : 'collapsed';
		} else if (mode === 'view') {
			panelSnap = 'collapsed';
		} else {
			// Sem modelo não há o que ver atrás do formulário de geração
			panelSnap = mode === 'generate' && !studio.hasModel ? 'full' : 'half';
		}
	}

	/** Fora do desktop, recolhe o painel para mostrar o que acabou de ser carregado. */
	function revealScene() {
		if (!wide.current) panelSnap = 'collapsed';
	}

	function openDemo(id: string) {
		revealScene();
		void studio.openDemo(id);
	}

	function openProject(project: SavedProjectMeta, mode: WorkspaceMode) {
		void studio.openSavedProject(project, mode).then(() => {
			if (!wide.current) panelSnap = mode === 'edit' ? 'half' : 'collapsed';
		});
	}

	async function runJob(run: () => Promise<void>, showsModel: boolean) {
		jobCancelled = false;
		revealScene();
		await run();
		if (!wide.current && (!showsModel || jobCancelled || studio.errorMessage)) panelSnap = 'half';
	}

	function cancelJob() {
		jobCancelled = true;
		studio.cancelGeneration();
	}

	function handleFilePick(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (file) {
			revealScene();
			void studio.loadLocalFile(file);
		}
		input.value = '';
	}

	function handleDrop(event: DragEvent) {
		event.preventDefault();
		isDragging = false;
		const file = event.dataTransfer?.files?.[0];
		if (!file) return;
		if (file.type.startsWith('image/')) {
			studio.setMode('generate');
			panelSnap = 'half';
			generateInputType = 'image';
			studio.setSourceImage(file, file.name.replace(/\.[^.]+$/, ''));
		} else {
			void studio.loadLocalFile(file);
		}
	}

	// Fase de captura: o traço não chega ao canvas, então a câmera não gira junto.
	function onViewportPointerDown(e: PointerEvent) {
		if (!brushTool || e.button !== 0 || !(brushMode || e.shiftKey)) return;
		e.stopPropagation();
		if (!e.isPrimary) return;
		viewportEl?.setPointerCapture(e.pointerId);
		isPointerPainting = true;
		studio.beginInteractiveStroke();
		studio.applyPointerEdit(e.clientX, e.clientY);
	}

	function onViewportPointerMove(e: PointerEvent) {
		if (!isPointerPainting || !e.isPrimary) return;
		studio.applyPointerEdit(e.clientX, e.clientY);
	}

	function onViewportPointerUp(e: PointerEvent) {
		if (!isPointerPainting || !e.isPrimary) return;
		isPointerPainting = false;
		studio.commitInteractiveStroke();
	}
</script>

{#snippet statusBar()}
	<footer
		class="flex items-center font-mono text-[11px] text-ink-muted
			{wide.current
			? 'h-7 justify-between gap-3 border-t border-border bg-surface px-3 [grid-area:footer]'
			: 'pointer-events-none absolute right-2 bottom-2 flex-col items-end gap-0.5 rounded-md bg-canvas/70 px-1.5 py-1 leading-none'}"
	>
		<div class="flex items-center gap-3 overflow-hidden">
			<span class="flex shrink-0 items-center gap-1 {studio.stats.backend === 'webgpu' ? 'text-ok' : 'text-warn'}">
				<Cpu class="h-3 w-3" />
				{studio.stats.backend.toUpperCase()}
			</span>
			{#if wide.current && studio.capabilities}
				<span class="truncate">{tierLabel(studio.capabilities.tier)}</span>
				<span>COOP/COEP: {studio.capabilities.crossOriginIsolated ? 'ON' : 'OFF'}</span>
			{/if}
		</div>
		<div class="flex shrink-0 {wide.current ? 'items-center gap-3' : 'flex-col items-end gap-0.5'}">
			{#if studio.stats.splats > 0}
				<span>{studio.stats.splats.toLocaleString('pt-BR')} splats</span>
			{/if}
			<span>{studio.stats.triangles.toLocaleString('pt-BR')} tris</span>
			{#if wide.current}
				<span>{studio.stats.vertices.toLocaleString('pt-BR')} verts</span>
			{/if}
			<span>{studio.stats.fps} fps</span>
		</div>
	</footer>
{/snippet}

<div
	style:top={keyboardArea ? `${keyboardArea.top}px` : null}
	style:height={keyboardArea ? `${keyboardArea.height}px` : null}
	class="fixed inset-x-0 top-0 grid h-dvh overflow-hidden bg-canvas pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] text-ink
		sheet:grid-cols-[minmax(0,1fr)] sheet:grid-rows-[auto_minmax(0,1fr)_auto] sheet:[grid-template-areas:'header'_'main'_'nav']
		rail:grid-cols-[auto_minmax(0,1fr)_auto] rail:grid-rows-[auto_minmax(0,1fr)] rail:[grid-template-areas:'nav_header_header'_'nav_main_panel']
		wide:grid-cols-[minmax(0,1fr)_auto] wide:grid-rows-[auto_minmax(0,1fr)_auto] wide:[grid-template-areas:'header_header'_'main_panel'_'footer_footer']"
>
	<header
		class="z-30 items-center gap-1 border-b border-border bg-surface pt-[env(safe-area-inset-top)] pr-1 pl-3 [grid-area:header] wide:pr-3 wide:py-2
			{keyboardArea ? 'hidden wide:flex' : 'flex'}"
	>
		<img src="{base}/logo.png" alt="" class="h-7 w-7 shrink-0 rounded-md border border-border-subtle object-cover wide:h-8 wide:w-8" />
		<div class="ml-1.5 min-w-0 flex-1">
			<h1 class="sr-only text-sm leading-tight font-semibold tracking-tight wide:not-sr-only">3D Studio WebGPU</h1>
			<p class="truncate text-sm font-medium wide:max-w-40 wide:text-[11px] wide:font-normal wide:text-ink-muted">{studio.activeAssetName}</p>
		</div>

		{#if studio.mode === 'edit'}
			<button type="button" onclick={() => void studio.undo()} disabled={!studio.canUndo} class="icon-btn" title="Desfazer (Ctrl+Z)" aria-label="Desfazer">
				<Undo2 class="h-4 w-4" />
			</button>
			<button type="button" onclick={() => void studio.redo()} disabled={!studio.canRedo} class="icon-btn" title="Refazer (Ctrl+Shift+Z)" aria-label="Refazer">
				<Redo2 class="h-4 w-4" />
			</button>
		{/if}
		{#if wide.current}
			{#each actions as action (action.id)}
				<button
					type="button"
					onclick={action.run}
					disabled={action.disabled}
					title={action.title}
					aria-label={action.label}
					class="btn {action.primary ? 'btn-primary' : ''}"
				>
					<action.icon class="h-3.5 w-3.5" />
					<span class="hidden xl:inline">{action.primary ? 'GLB' : action.label}</span>
				</button>
			{/each}
		{/if}
		<button
			type="button"
			aria-label="Painel lateral"
			title={panelSnap === 'collapsed' ? 'Mostrar painel' : 'Ocultar painel'}
			aria-pressed={panelSnap !== 'collapsed'}
			onclick={() => (panelSnap = panelSnap === 'collapsed' ? 'half' : 'collapsed')}
			class="icon-btn sheet:hidden {panelSnap === 'collapsed' ? '' : 'text-accent'}"
		>
			<PanelRight class="h-4 w-4" />
		</button>
		{#if !wide.current}
			<ActionMenu {actions} />
		{/if}
		<input
			bind:this={fileInputEl}
			type="file"
			accept=".glb,.gltf,.obj,.stl,.ply,.splat,.spz,.ksplat"
			class="hidden"
			onchange={handleFilePick}
		/>
	</header>

	<!-- Modos: barra inferior no retrato, coluna na paisagem, dentro do cabeçalho no desktop -->
	<nav
		aria-label="Modos do estúdio"
		class="z-30 bg-surface
			sheet:grid-cols-3 sheet:border-t sheet:border-border sheet:pb-[env(safe-area-inset-bottom)] sheet:[grid-area:nav]
			rail:w-17 rail:flex-col rail:border-r rail:border-border rail:pt-1 rail:[grid-area:nav]
			wide:ml-56 wide:flex wide:gap-1 wide:self-center wide:justify-self-start wide:rounded-lg wide:border wide:border-border-subtle wide:bg-canvas wide:p-1 wide:[grid-area:header]
			{keyboardArea ? 'hidden' : 'sheet:grid rail:flex'}"
	>
		{#each modeItems as item (item.id)}
			<button
				type="button"
				aria-label={item.label}
				aria-current={studio.mode === item.id ? 'page' : undefined}
				onclick={() => selectMode(item.id)}
				class="flex items-center justify-center font-medium select-none
					sheet:h-13 sheet:flex-col sheet:gap-1 sheet:text-[11px] sheet:leading-none
					rail:h-15 rail:flex-col rail:gap-1 rail:text-[11px] rail:leading-none
					wide:min-h-7 wide:gap-1.5 wide:rounded-md wide:px-2.5 wide:text-xs coarse:wide:min-h-11
					{studio.mode === item.id ? 'text-accent wide:bg-accent wide:text-canvas' : 'text-ink-muted hover:text-ink wide:hover:bg-surface-raised'}"
			>
				<item.icon class="h-5 w-5 wide:h-3.5 wide:w-3.5" />
				{item.label}
			</button>
		{/each}
	</nav>

	<!-- Viewport 3D: no retrato ocupa o espaço acima do painel, para o modelo ficar centralizado no que se vê -->
	<main
		class="relative min-h-0 min-w-0 overflow-hidden bg-canvas [grid-area:main]
			{panelSnap === 'collapsed' ? 'sheet:h-[calc(100%-2.75rem)]' : 'sheet:h-[52%] sheet:md:h-[62%]'}"
		ondragover={(e) => {
			e.preventDefault();
			isDragging = true;
		}}
		ondragleave={() => (isDragging = false)}
		ondrop={handleDrop}
	>
		<div
			bind:this={viewportEl}
			role="application"
			aria-label="Cena 3D"
			class="h-full w-full touch-none select-none"
			onpointerdowncapture={onViewportPointerDown}
			onpointermove={onViewportPointerMove}
			onpointerup={onViewportPointerUp}
			onpointercancel={onViewportPointerUp}
		></div>

		{#if studio.hasModel || wide.current}
			<div class="absolute bottom-2 left-2 flex items-center rounded-lg border border-border bg-surface/90 wide:bottom-3 wide:left-3 wide:gap-1 wide:p-1">
				<button type="button" onclick={() => studio.engine.resetCamera()} class="icon-btn" title="Resetar câmera" aria-label="Resetar câmera">
					<RotateCcw class="h-4 w-4" />
				</button>
				<button
					type="button"
					onclick={() => studio.toggleWireframe()}
					aria-pressed={studio.wireframe}
					class="icon-btn {studio.wireframe ? 'text-accent' : ''}"
					title="Wireframe"
					aria-label="Wireframe"
				>
					<Layers class="h-4 w-4" />
				</button>
				<button
					type="button"
					onclick={() => studio.toggleGrid()}
					aria-pressed={studio.showGrid}
					class="icon-btn {studio.showGrid ? 'text-accent' : ''}"
					title="Mostrar/ocultar grade"
					aria-label="Grade"
				>
					<Grid3x3 class="h-4 w-4" />
				</button>
				<button
					type="button"
					onclick={() => studio.toggleAutoRotate()}
					aria-pressed={studio.autoRotate}
					class="icon-btn {studio.autoRotate ? 'text-accent' : ''}"
					title="Auto-rotação"
					aria-label="Auto-rotação"
				>
					<RefreshCw class="h-4 w-4" />
				</button>
			</div>
		{/if}

		{#if !wide.current}
			{@render statusBar()}
		{/if}

		{#if studio.isLoading}
			<div class="absolute inset-0 bg-canvas/65"></div>
		{/if}

		<!-- Avisos e cartões dividem a mesma coluna: um empurra o outro em vez de cobrir -->
		<div class="pointer-events-none absolute inset-0 flex flex-col gap-2 p-2 wide:p-3">
			{#if httpsUrl}
				<div class="pointer-events-auto mx-auto w-full max-w-lg shrink-0 rounded-lg border border-warn/60 bg-surface px-3 text-xs text-ink">
					<p class="pt-2">Você abriu por HTTP, e nesse modo o navegador bloqueia a GPU e deixa a IA muito lenta.</p>
					<a href={httpsUrl} class="flex min-h-8 items-center font-semibold text-accent underline coarse:min-h-11">Abrir em HTTPS</a>
				</div>
			{/if}
			{#if studio.errorMessage}
				<div role="alert" class="pointer-events-auto mx-auto flex w-full max-w-lg shrink-0 items-start rounded-lg border border-danger/60 bg-surface pl-3 text-xs text-ink">
					<span class="max-h-28 min-w-0 flex-1 overflow-y-auto py-2 break-words">{studio.errorMessage}</span>
					<button type="button" aria-label="Fechar aviso" onclick={() => (studio.errorMessage = null)} class="icon-btn">
						<X class="h-4 w-4" />
					</button>
				</div>
			{/if}
			{#if toast}
				<p aria-live="polite" class="mx-auto shrink-0 rounded-lg border border-border bg-surface px-3 py-2 text-xs text-ink">{toast}</p>
			{/if}
			{#if brushTool && studio.hasModel && !studio.isLoading}
				<div class="pointer-events-auto mx-auto flex shrink-0 rounded-lg border border-border bg-surface/95" role="group" aria-label="Ação do arrasto na cena">
					<button type="button" aria-pressed={!brushMode} onclick={() => (brushMode = false)} class="btn {brushMode ? 'border-transparent bg-transparent' : 'btn-on'}">
						<Rotate3d class="h-4 w-4" />
						Girar câmera
					</button>
					<button type="button" aria-pressed={brushMode} onclick={() => (brushMode = true)} class="btn {brushMode ? 'btn-on' : 'border-transparent bg-transparent'}">
						<Hammer class="h-4 w-4" />
						{studio.editTool === 'sculpt' ? 'Esculpir' : 'Pintar'}
					</button>
				</div>
				<p class="mx-auto hidden text-[11px] text-ink-muted wide:block coarse:hidden">Atalho: Shift + arrastar</p>
			{/if}

			{#if studio.isLoading}
				<div class="flex min-h-0 flex-1 overflow-y-auto" role="status">
					<div class="pointer-events-auto m-auto w-full max-w-sm rounded-xl border border-border bg-surface p-3 wide:p-4">
						<div class="flex items-start gap-2.5 text-sm font-medium text-ink">
							<RefreshCw class="mt-0.5 h-4 w-4 shrink-0 animate-spin text-accent motion-reduce:animate-none" />
							<span class="min-w-0 break-words">{studio.aiProgress?.detail ?? studio.statusMessage}</span>
						</div>
						{#if studio.aiProgress}
							<div class="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-canvas">
								<div
									class="h-full origin-left rounded-full bg-accent transition-transform duration-200"
									style="transform: scaleX({studio.aiProgress.percent / 100})"
								></div>
							</div>
						{/if}
						{#if studio.aiBusy}
							<div class="mt-2 flex items-center justify-between gap-3">
								<span class="font-mono text-xs text-ink-muted">{studio.aiProgress?.percent ?? 0}% · {studio.jobSeconds}s</span>
								<button type="button" onclick={cancelJob} class="btn">Cancelar</button>
							</div>
						{/if}
					</div>
				</div>
			{:else if !studio.hasModel}
				<div class="flex min-h-0 flex-1 overflow-y-auto">
					<EmptyState
						compact={!wide.current && (studio.mode !== 'view' || panelSnap !== 'collapsed')}
						hint={studio.mode === 'edit' ? 'Crie uma primitiva no painel ou abra um arquivo.' : studio.mode === 'generate' ? 'O modelo gerado aparece aqui.' : 'Abra um demo no painel ou um arquivo.'}
						onopenfile={() => fileInputEl?.click()}
						ongenerate={() => selectMode('generate')}
						ondemo={openDemo}
					/>
				</div>
			{/if}
		</div>

		{#if isDragging}
			<div class="pointer-events-none absolute inset-3 flex items-center justify-center rounded-xl border-2 border-dashed border-accent bg-accent/10">
				<p class="text-sm font-medium text-ink">Solte arquivo 3D (.glb/.obj/.stl/.ply/.splat/.spz) ou imagem</p>
			</div>
		{/if}
	</main>

	<WorkspacePanel title={panelTitle} bind:snap={panelSnap} fill={keyboardArea !== null}>
		{#if studio.mode === 'view'}
			<ViewPanel {studio} onexport={exportModel} ondemo={openDemo} />
		{:else if studio.mode === 'edit'}
			<EditPanel {studio} />
		{:else}
			<GeneratePanel {studio} bind:inputType={generateInputType} expanded={wide.current} onjob={(run, showsModel) => void runJob(run, showsModel)} />
		{/if}
	</WorkspacePanel>

	{#if wide.current}
		{@render statusBar()}
	{/if}
</div>

{#if studio.libraryOpen}
	<LibraryDrawer {studio} onopen={openProject} />
{/if}
