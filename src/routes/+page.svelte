<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import {
		CircleQuestionMark,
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
		RotateCcw,
		Save,
		Sparkles,
		Undo2,
		Upload,
		X
	} from '@lucide/svelte';
	import { base } from '$app/paths';
	import ActionMenu, { type StudioAction } from '$lib/components/ActionMenu.svelte';
	import CommandSearch from '$lib/components/editor/CommandSearch.svelte';
	import ContextMenu from '$lib/components/editor/ContextMenu.svelte';
	import EditorBar from '$lib/components/editor/EditorBar.svelte';
	import EditorPanel from '$lib/components/editor/Panel.svelte';
	import GuideCard from '$lib/components/editor/GuideCard.svelte';
	import HelpDialog from '$lib/components/editor/HelpDialog.svelte';
	import type { EditorUi } from '$lib/components/editor/menus';
	import LastOperation from '$lib/components/editor/LastOperation.svelte';
	import ModalBar from '$lib/components/editor/ModalBar.svelte';
	import NodeEditor from '$lib/components/editor/NodeEditor.svelte';
	import SketchBar from '$lib/components/editor/SketchBar.svelte';
	import SketchOverlay from '$lib/components/editor/SketchOverlay.svelte';
	import Timeline from '$lib/components/editor/Timeline.svelte';
	import ToolShelf from '$lib/components/editor/ToolShelf.svelte';
	import UvEditor from '$lib/components/editor/UvEditor.svelte';
	import ViewPad from '$lib/components/editor/ViewPad.svelte';
	import EmptyState from '$lib/components/EmptyState.svelte';
	import GeneratePanel from '$lib/components/GeneratePanel.svelte';
	import LibraryDrawer from '$lib/components/LibraryDrawer.svelte';
	import NewModelDialog from '$lib/components/NewModelDialog.svelte';
	import ViewPanel from '$lib/components/ViewPanel.svelte';
	import WorkspacePanel, { type PanelSnap } from '$lib/components/WorkspacePanel.svelte';
	import { tierLabel } from '$lib/core/domain/capabilities';
	import type { ExportFormat, WorkspaceMode } from '$lib/core/domain/mode';
	import type { SavedProjectMeta } from '$lib/core/domain/project';
	import type { StartKind } from '$lib/state/editor.svelte';
	import { StudioState } from '$lib/state/studio.svelte';

	const studio = new StudioState();
	// Mesma condição da variante `wide` em app.css
	const wide = new MediaQuery('(min-width: 1024px) and (min-height: 500.02px)');

	let viewportEl: HTMLDivElement | undefined = $state();
	let fileInputEl: HTMLInputElement | undefined = $state();
	let isDragging = $state(false);
	let importInputEl: HTMLInputElement | undefined = $state();
	let guideInputEl: HTMLInputElement | undefined = $state();
	let sheet = $state<'new' | 'search' | 'help' | null>(null);
	let guideOpen = $state(false);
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
		{ id: 'edit', label: 'Editar', panel: 'Propriedades', icon: Hammer },
		{ id: 'generate', label: 'Gerar IA', panel: 'Gerar com IA local', icon: Sparkles }
	];
	const panelTitle = $derived(modeItems.find((m) => m.id === studio.mode)?.panel ?? '');
	const ed = studio.editor;
	const editing = $derived(studio.mode === 'edit');
	const dock = $derived(editing ? ed.dock : 'none');
	/** Desenhando em tela pequena, a barra do desenho toma o lugar dos controles de baixo. */
	const sketching = $derived(editing && !wide.current && dock === 'none' && ed.sketch !== null);
	const dockHeight = $derived(dock === 'timeline' ? '6.75rem' : wide.current ? '48%' : '58%');

	const ui: EditorUi = {
		importModel: () => importInputEl?.click(),
		guide: () => (guideOpen = true),
		search: () => (sheet = 'search'),
		help: () => (sheet = 'help')
	};

	$effect(() => {
		void ed.doc;
		untrack(() => studio.scheduleAutosave());
	});

	// Avisos do editor somem sozinhos
	$effect(() => {
		if (!ed.message) return;
		toast = ed.message;
		ed.message = null;
		clearTimeout(toastTimer);
		toastTimer = setTimeout(() => (toast = null), 4500);
	});
	// Fora do desktop, um editor de baixo precisa do espaço do painel
	let snapBeforeDock: typeof panelSnap | null = null;
	$effect(() => {
		const open = dock !== 'none' && !wide.current;
		untrack(() => {
			if (open) {
				snapBeforeDock ??= panelSnap;
				panelSnap = 'collapsed';
			} else if (snapBeforeDock) {
				panelSnap = snapBeforeDock;
				snapBeforeDock = null;
			}
		});
	});

	const actions = $derived<StudioAction[]>([
		{ id: 'new', label: 'Novo', title: 'Novo modelo', icon: FilePlus2, run: () => (sheet = 'new') },
		{ id: 'open', label: 'Abrir', title: 'Abrir arquivo local', icon: Upload, run: () => fileInputEl?.click() },
		{
			id: 'save',
			label: 'Salvar',
			title: 'Salvar na Biblioteca Local (OPFS/IndexedDB)',
			icon: Save,
			disabled: !studio.hasModel,
			run: () => void withToast(studio.saveCurrentToLibrary().then(() => undefined))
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
		},
		...(editing && !wide.current ? [{ id: 'help', label: 'Gestos e atalhos', title: 'Gestos e atalhos', icon: CircleQuestionMark, run: ui.help }] : [])
	]);

	onMount(() => {
		if (!window.isSecureContext) httpsUrl = location.href.replace(/^http:/, 'https:');
		if (viewportEl) {
			void studio.initViewport(viewportEl);
		}
		const onKeyDown = (e: KeyboardEvent) => {
			// Dentro de um campo de texto, Ctrl+Z pertence ao campo
			const el = e.target instanceof HTMLElement ? e.target : null;
			if (studio.mode !== 'edit' || studio.libraryOpen || el?.matches('textarea, input, select') || document.querySelector(':popover-open, dialog[open]')) return;
			if (e.key === 'F3' || e.key === '?') {
				e.preventDefault();
				return e.key === 'F3' ? ui.search() : ui.help();
			}
			// Com foco num botão, Tab, Enter e espaço continuam sendo da página
			if (el?.closest('button, a, summary') && ['Tab', 'Enter', ' '].includes(e.key) && !ed.modal) return;
			if (ed.key(e)) e.preventDefault();
		};
		// Colar: imagem do sistema vira guia; sem imagem, cola os objetos copiados
		const onPaste = (e: ClipboardEvent) => {
			const el = e.target instanceof HTMLElement ? e.target : null;
			if (studio.mode !== 'edit' || el?.matches('textarea, input, select') || document.querySelector('dialog[open]')) return;
			const image = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
			if (image) void addGuide(image);
			else if (ed.mode === 'object') ed.paste();
		};
		// Trocar de aplicativo no celular pode fechar a aba sem aviso
		const onHide = () => document.hidden && void studio.autosave();
		window.addEventListener('paste', onPaste);
		document.addEventListener('visibilitychange', onHide);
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
			window.removeEventListener('paste', onPaste);
			document.removeEventListener('visibilitychange', onHide);
			vv?.removeEventListener('resize', onVisualViewport);
			vv?.removeEventListener('scroll', onVisualViewport);
			clearTimeout(toastTimer);
			studio.destroy();
		};
	});

	/** Só fecha a própria janela: a ação escolhida pode já ter aberto outra. */
	function closeSheet(which: typeof sheet) {
		if (sheet === which) sheet = null;
		// O foco voltaria ao botão de origem, e aí Tab e espaço não chegariam ao editor
		if (editing) viewportEl?.focus({ preventScroll: true });
	}

	async function startNew(kind: StartKind) {
		// O seletor de arquivo só abre dentro do toque
		if (kind === 'guide') return guideInputEl?.click();
		if (!(await studio.newModel(kind))) return;
		panelSnap = wide.current ? 'half' : 'collapsed';
		viewportEl?.focus({ preventScroll: true });
	}

	/** Novo modelo sobre uma imagem: guia de frente e lápis na mão. */
	async function startOnImage(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file || !(await studio.newModel('guide'))) return;
		if (!wide.current) panelSnap = 'collapsed';
		if (await ed.addGuide(file, file.name, 'front')) ed.drawFrom('front');
	}

	async function addGuide(file: File) {
		if (await ed.addGuide(file, file.name, ed.side ?? 'front')) guideOpen = true;
	}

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
		if (file.type.startsWith('image/') && editing) void addGuide(file);
		else if (file.type.startsWith('image/')) {
			studio.setMode('generate');
			panelSnap = 'half';
			generateInputType = 'image';
			studio.setSourceImage(file, file.name.replace(/\.[^.]+$/, ''));
		} else {
			void studio.loadLocalFile(file);
		}
	}

	// Fase de captura: o que o editor usa não chega ao canvas, então a câmera não gira junto.
	let held: PointerEvent | null = null;
	function onViewportPointerDown(e: PointerEvent) {
		if (!editing || !e.isTrusted) return;
		viewportEl?.focus({ preventScroll: true });
		const used = ed.pointerDown(e);
		if (!used) {
			// Segundo dedo: a câmera precisa saber também do primeiro, que o editor tinha segurado
			if (!e.isPrimary && held && !ed.modal) {
				const { pointerId, pointerType, clientX, clientY } = held;
				viewportEl?.querySelector('canvas')?.dispatchEvent(new PointerEvent('pointerdown', { pointerId, pointerType, clientX, clientY, isPrimary: true, bubbles: true }));
			}
			held = null;
			return;
		}
		held = e.pointerType === 'touch' ? e : null;
		e.stopPropagation();
		viewportEl?.setPointerCapture(e.pointerId);
	}

	function onViewportPointerMove(e: PointerEvent) {
		if (!editing) return;
		// O mouse sobre a cena leva os atalhos para ela, como no Blender
		if (e.pointerType === 'mouse' && document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
		ed.pointerMove(e);
	}

	function handleImport(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (file) void studio.importIntoScene(file);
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
			<button type="button" onclick={() => ed.undo()} disabled={!ed.canUndo} class="icon-btn" title="Desfazer (Ctrl+Z)" aria-label="Desfazer">
				<Undo2 class="h-4 w-4" />
			</button>
			<button type="button" onclick={() => ed.redo()} disabled={!ed.canRedo} class="icon-btn" title="Refazer (Ctrl+Shift+Z)" aria-label="Refazer">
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
			accept=".glb,.gltf,.obj,.stl,.ply,.splat,.spz,.ksplat,.studio3d"
			class="hidden"
			onchange={handleFilePick}
		/>
		<input bind:this={importInputEl} type="file" aria-label="Importar para a cena" accept=".glb,.gltf,.obj,.stl,.ply" class="hidden" onchange={handleImport} />
		<input bind:this={guideInputEl} type="file" aria-label="Novo modelo sobre uma imagem" accept="image/*" class="hidden" onchange={startOnImage} />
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
			tabindex="-1"
			style:height={dock === 'none' ? '100%' : `calc(100% - ${dockHeight})`}
			class="w-full touch-none outline-none select-none {editing && (ed.tool === 'box' || ed.tool === 'knife' || ed.tool === 'cursor' || ed.tool === 'draw') ? 'cursor-crosshair' : ''}"
			onpointerdowncapture={onViewportPointerDown}
			onpointermove={onViewportPointerMove}
			onpointerup={(e) => ed.pointerUp(e)}
			onpointercancel={(e) => ed.pointerUp(e)}
			oncontextmenu={(e) => editing && e.preventDefault()}
		></div>

		{#if editing}
			{#if ed.sketch}<SketchOverlay {ed} />{/if}
			<ContextMenu {ed} {ui} />
			{#if ed.box}
				<div class="pointer-events-none fixed z-10 border border-accent bg-accent/15" style:left="{Math.min(ed.box.x0, ed.box.x1)}px" style:top="{Math.min(ed.box.y0, ed.box.y1)}px" style:width="{Math.abs(ed.box.x1 - ed.box.x0)}px" style:height="{Math.abs(ed.box.y1 - ed.box.y0)}px"></div>
			{/if}
			{#if ed.knife}
				<svg class="pointer-events-none fixed inset-0 z-10 h-full w-full" aria-hidden="true"><line x1={ed.knife.x0} y1={ed.knife.y0} x2={ed.knife.x1} y2={ed.knife.y1} stroke="var(--color-accent)" stroke-width="2" /></svg>
			{/if}
			<div class="pointer-events-none absolute inset-x-0 top-0 flex flex-col items-start gap-1 p-1 wide:p-2" style:bottom={dock === 'none' ? '0' : dockHeight}>
				<EditorBar {ed} wide={wide.current} {ui} />
				<div class="flex min-h-0 w-full flex-1 items-start gap-1 pb-13">
					<ToolShelf {ed} />
					<span class="flex-1"></span>
					{#if guideOpen}<GuideCard {ed} onclose={() => (guideOpen = false)} />{/if}
					<ViewPad {ed} {guideOpen} onguide={() => (guideOpen = !guideOpen)} />
				</div>
			</div>
			<div class="pointer-events-none absolute inset-x-0 flex justify-center px-2" style:bottom={sketching ? '0.5rem' : dock === 'none' ? '3.25rem' : `calc(${dockHeight} + 3.25rem)`}><ModalBar {ed} /><SketchBar {ed} /></div>
			<div class="pointer-events-none absolute left-14 wide:left-13" style:bottom={dock === 'none' ? '3.5rem' : `calc(${dockHeight} + 3.5rem)`}>{#if wide.current || !guideOpen}<LastOperation {ed} />{/if}</div>
			{#if dock !== 'none'}
				<div class="absolute inset-x-0 bottom-0 z-10" style:height={dockHeight}>
					{#if dock === 'nodes'}<NodeEditor {ed} />{:else if dock === 'uv'}<UvEditor {ed} />{:else}<Timeline {ed} />{/if}
				</div>
			{/if}
		{/if}

		{#if (studio.hasModel || wide.current) && !sketching}
			<div style:bottom={dock === 'none' ? null : `calc(${dockHeight} + 0.5rem)`} class="absolute bottom-2 left-2 flex items-center rounded-lg border border-border bg-surface/90 wide:bottom-3 wide:left-3 wide:gap-1 wide:p-1">
				<button type="button" onclick={() => studio.resetCamera()} class="icon-btn" title="Resetar câmera" aria-label="Resetar câmera">
					<RotateCcw class="h-4 w-4" />
				</button>
				{#if !editing}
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
				{/if}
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

		{#if !wide.current && !sketching}
			{@render statusBar()}
		{/if}

		{#if studio.isLoading}
			<div class="absolute inset-0 bg-canvas/65"></div>
		{/if}

		<!-- Avisos e cartões dividem a mesma coluna: um empurra o outro em vez de cobrir -->
		<div class="pointer-events-none absolute inset-0 flex flex-col gap-2 p-2 wide:p-3 {editing ? 'pt-16 wide:pt-16' : ''}">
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
			{:else if !studio.hasModel && !editing}
				<div class="flex min-h-0 flex-1 overflow-y-auto">
					<EmptyState
						compact={!wide.current && (studio.mode !== 'view' || panelSnap !== 'collapsed')}
						hint={studio.mode === 'generate' ? 'O modelo gerado aparece aqui.' : 'Abra um demo no painel ou um arquivo.'}
						recovery={studio.recovery}
						onnew={() => (sheet = 'new')}
						onresume={() => { revealScene(); void studio.resumeRecovery(); }}
						onopenfile={() => fileInputEl?.click()}
						ongenerate={() => selectMode('generate')}
						ondemo={openDemo}
					/>
				</div>
			{/if}
		</div>

		{#if isDragging}
			<div class="pointer-events-none absolute inset-3 flex items-center justify-center rounded-xl border-2 border-dashed border-accent bg-accent/10">
				<p class="text-sm font-medium text-ink">{editing ? 'Solte uma imagem para usar de guia, ou um' : 'Solte'} arquivo 3D (.glb/.obj/.stl/.ply/.splat/.spz) ou imagem</p>
			</div>
		{/if}
	</main>

	<WorkspacePanel title={panelTitle} bind:snap={panelSnap} fill={keyboardArea !== null}>
		{#if studio.mode === 'view'}
			<ViewPanel {studio} onexport={exportModel} ondemo={openDemo} />
		{:else if studio.mode === 'edit'}
			<EditorPanel {studio} onsave={() => void studio.downloadProject()} />
		{:else}
			<GeneratePanel {studio} bind:inputType={generateInputType} expanded={wide.current} onjob={(run, showsModel) => void runJob(run, showsModel)} />
		{/if}
	</WorkspacePanel>

	{#if wide.current}
		{@render statusBar()}
	{/if}
</div>

{#if sheet === 'new'}
	<NewModelDialog keeping={studio.unsaved ? studio.activeAssetName : null} onpick={(kind) => void startNew(kind)} ongenerate={() => selectMode('generate')} onclose={() => closeSheet('new')} />
{:else if sheet === 'search'}
	<CommandSearch {ed} {ui} onclose={() => closeSheet('search')} />
{:else if sheet === 'help'}
	<HelpDialog onclose={() => closeSheet('help')} />
{/if}

{#if studio.libraryOpen}
	<LibraryDrawer {studio} onopen={openProject} />
{/if}
