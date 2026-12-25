<script lang="ts">
	import { Box, Circle, Dot, Eye, Globe, Menu, Minus, Plus, Search, Square, Sun } from '@lucide/svelte';
	import type { Shading } from '$lib/adapters/editor/viewport';
	import { MODE_LABELS, type EditorState } from '$lib/state/editor.svelte';
	import type { EditorMode } from '$lib/adapters/editor/viewport';
	import { addMenu, boneMenu, meshMenus, objectMenu, selectMenu, viewMenu, type EditorUi } from './menus';
	import PopMenu, { type MenuSection } from './PopMenu.svelte';

	let { ed, wide, ui }: { ed: EditorState; wide: boolean; ui: EditorUi } = $props();

	let width = $state(0);
	const editingMesh = $derived(ed.mode === 'edit' && ed.object?.kind === 'mesh');
	// Na edição de malha são muitos menus: sem largura para todos, vão para um só
	const roomy = $derived(wide && (width === 0 || width >= (editingMesh ? 950 : 600)));

	const shadings: { id: Shading; label: string; icon: typeof Box }[] = [
		{ id: 'wireframe', label: 'Aramado', icon: Globe },
		{ id: 'solid', label: 'Sólido', icon: Circle },
		{ id: 'material', label: 'Material', icon: Eye },
		{ id: 'rendered', label: 'Renderizado', icon: Sun }
	];
	const parts = [
		{ id: 'vert', label: 'Vértices (1)', icon: Dot },
		{ id: 'edge', label: 'Arestas (2)', icon: Minus },
		{ id: 'face', label: 'Faces (3)', icon: Square }
	] as const;
	const menus = $derived.by((): { label: string; sections: MenuSection[] }[] => {
		if (editingMesh) return [{ label: 'Selecionar', sections: selectMenu(ed) }, ...meshMenus(ed)];
		if (ed.mode === 'pose') return [{ label: 'Pose', sections: boneMenu(ed) }];
		if (ed.mode === 'edit') return [{ label: 'Ossos', sections: boneMenu(ed) }];
		if (ed.mode === 'object') return [{ label: 'Selecionar', sections: selectMenu(ed) }, { label: 'Objeto', sections: objectMenu(ed) }];
		return [];
	});
	const shadingMenu = $derived<MenuSection>({ title: 'Sombreado', items: shadings.map((s) => ({ label: s.label, checked: ed.shading === s.id, run: () => ed.setShading(s.id) })) });
	const canAdd = $derived(ed.mode === 'object' || editingMesh);
</script>

<div bind:clientWidth={width} role="toolbar" aria-label="Barra do editor" class="pointer-events-auto flex w-full items-center gap-1 rounded-lg border border-border bg-surface/95 p-0.5 wide:p-1">
	<select aria-label="Modo do editor" value={ed.mode} onchange={(e) => ed.setMode(e.currentTarget.value as EditorMode)} class="field min-h-8 w-32 min-w-24 coarse:min-h-11 shrink border-border bg-surface-raised font-medium wide:w-36">
		{#each ed.modes as m (m)}<option value={m}>{MODE_LABELS[m]}</option>{/each}
	</select>
	{#if editingMesh}
		<div class="flex shrink-0" role="group" aria-label="Tipo de seleção">
			{#each parts as p (p.id)}
				<button type="button" aria-label={p.label} title={p.label} aria-pressed={ed.selectMode === p.id} onclick={() => ed.setSelectMode(p.id)} class="icon-btn {ed.selectMode === p.id ? 'bg-accent/20 text-accent' : ''}">
					<p.icon class="h-4 w-4" strokeWidth={p.id === 'vert' ? 5 : 2} />
				</button>
			{/each}
		</div>
	{/if}
	{#if roomy}
		{#if canAdd}<PopMenu label="Adicionar" sections={addMenu(ed, ui)} class="btn border-transparent bg-transparent" />{/if}
		{#each menus as m (m.label)}<PopMenu label={m.label} sections={m.sections} class="btn border-transparent bg-transparent px-2" />{/each}
		<span class="flex-1"></span>
		<button type="button" aria-label="Buscar comando" title="Buscar comando (F3)" onclick={ui.search} class="icon-btn"><Search class="h-4 w-4" /></button>
		<PopMenu label="Vista" sections={viewMenu(ed, ui)} class="btn border-transparent bg-transparent" />
		<div class="flex shrink-0" role="group" aria-label="Sombreado">
			{#each shadings as s (s.id)}
				<button type="button" aria-label={s.label} title="{s.label} (Z alterna)" aria-pressed={ed.shading === s.id} onclick={() => ed.setShading(s.id)} class="icon-btn {ed.shading === s.id ? 'bg-accent/20 text-accent' : ''}">
					<s.icon class="h-4 w-4" />
				</button>
			{/each}
		</div>
	{:else}
		<span class="flex-1"></span>
		{#if canAdd}
			<PopMenu label="Adicionar" sections={addMenu(ed, ui)} class="icon-btn"><Plus class="h-5 w-5" /></PopMenu>
		{/if}
		<PopMenu label="Ações e vista" sections={[viewMenu(ed, ui)[0]!, ...menus.flatMap((m) => m.sections.map((s, i) => ({ ...s, title: s.title ?? (i === 0 ? m.label : undefined) }))), shadingMenu, ...viewMenu(ed, ui).slice(1)]} class="icon-btn">
			<Menu class="h-5 w-5" />
		</PopMenu>
	{/if}
</div>
