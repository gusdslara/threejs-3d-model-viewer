<script lang="ts">
	import { ImagePlus, Lock, LockOpen, ScanEye } from '@lucide/svelte';
	import type { ViewSide } from '$lib/core/mesh/sketch';
	import { SIDE_LABELS, type EditorState } from '$lib/state/editor.svelte';

	let { ed, guideOpen, onguide }: { ed: EditorState; guideOpen: boolean; onguide: () => void } = $props();

	const pairs: { at: ViewSide; other: ViewSide; label: string }[] = [
		{ at: 'front', other: 'back', label: 'Frente' },
		{ at: 'right', other: 'left', label: 'Lado' },
		{ at: 'top', other: 'bottom', label: 'Topo' }
	];
	const cell = 'icon-btn min-w-11 text-[11px] font-medium leading-none';
	const on = 'bg-accent/20 text-accent';
</script>

<div role="toolbar" aria-label="Vistas e guia" aria-orientation="vertical" data-scroll class="pointer-events-auto flex max-h-full min-h-0 w-fit shrink-0 touch-pan-y flex-col overflow-y-auto overscroll-contain rounded-lg border border-border bg-surface/95 [scrollbar-width:none]">
	{#each pairs.map((p) => ({ ...p, active: ed.side === p.at || ed.side === p.other })) as p (p.at)}
		<!-- Tocar de novo na vista em que se está mostra o lado oposto -->
		<button type="button" aria-label="Vista: {p.label}" title="{SIDE_LABELS[p.at]}; de novo, {SIDE_LABELS[p.other].toLowerCase()}" aria-pressed={p.active} onclick={() => ed.lookFrom(ed.side === p.at ? p.other : p.at)} class="{cell} {p.active ? on : ''}">
			{ed.side === p.other ? SIDE_LABELS[p.other].slice(0, 7) : p.label}
		</button>
	{/each}
	<button type="button" aria-label="Vista livre" title="Vista livre em perspectiva" aria-pressed={!ed.side && !ed.ortho} onclick={() => ed.lookFree()} class="{cell} {!ed.side && !ed.ortho ? on : ''}">3D</button>
	<button type="button" aria-label="Imagem de guia" title="Imagem de guia" aria-pressed={guideOpen} onclick={onguide} class="{cell} {guideOpen ? on : ed.guides.length ? 'text-accent' : ''}"><ImagePlus class="h-4 w-4" /></button>
	<button type="button" aria-label="Raio X" title="Raio X: ver através da malha (Alt+Z)" aria-pressed={ed.xray} onclick={() => ed.set('xray', !ed.xray)} class="{cell} {ed.xray ? on : ''}"><ScanEye class="h-4 w-4" /></button>
	<button type="button" aria-label="Travar giro da vista" title="Travar: arrastar desliza a vista em vez de girar" aria-pressed={ed.viewLock} onclick={() => ed.toggleLock()} class="{cell} {ed.viewLock ? on : ''}">
		{#if ed.viewLock}<Lock class="h-4 w-4" />{:else}<LockOpen class="h-4 w-4" />{/if}
	</button>
</div>
