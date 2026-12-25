<script lang="ts">
	import { Eye, EyeOff, ImagePlus, PenTool, Trash2, X } from '@lucide/svelte';
	import { untrack } from 'svelte';
	import type { ViewSide } from '$lib/core/mesh/sketch';
	import { SIDE_LABELS, type EditorState } from '$lib/state/editor.svelte';
	import GuideFields from './GuideFields.svelte';

	let { ed, onclose }: { ed: EditorState; onclose: () => void } = $props();

	const sides: ViewSide[] = ['front', 'right', 'top'];
	let side = $state<ViewSide>(untrack(() => ed.side) ?? 'front');
	let input: HTMLInputElement | undefined = $state();
	const guide = $derived(ed.guides.find((o) => ed.guideSide(o) === side));
	const listed = $derived(sides.includes(side) ? sides : [...sides, side]);

	function look(s: ViewSide) {
		side = s;
		const g = ed.guides.find((o) => ed.guideSide(o) === s);
		if (g) ed.showGuide(g.id);
		else ed.lookFrom(s);
	}

	async function pick(e: Event) {
		const el = e.currentTarget as HTMLInputElement;
		const file = el.files?.[0];
		el.value = '';
		if (file) await ed.addGuide(file, file.name, side);
	}
</script>

<section aria-label="Imagem de guia" data-scroll class="pointer-events-auto max-h-full w-64 max-w-[calc(100vw-8rem)] overflow-y-auto overscroll-contain rounded-lg border border-border bg-surface/95 p-2">
	<div class="flex items-center justify-between">
		<h2 class="pl-1 text-xs font-semibold">Imagem de guia</h2>
		<button type="button" aria-label="Fechar guia" onclick={onclose} class="icon-btn"><X class="h-4 w-4" /></button>
	</div>
	<div class="mb-1.5 flex gap-1" role="group" aria-label="Lado da guia">
		{#each listed as s (s)}
			<button type="button" aria-pressed={side === s} onclick={() => look(s)} class="btn min-w-0 flex-1 px-1 {side === s ? 'btn-on' : ''}">{SIDE_LABELS[s]}</button>
		{/each}
	</div>
	<input bind:this={input} type="file" accept="image/*" aria-label="Arquivo da imagem de guia" class="hidden" onchange={pick} />
	{#if guide}
		<GuideFields {ed} o={guide} />
		<div class="mt-1 flex gap-1">
			<button type="button" class="btn flex-1" onclick={() => { onclose(); ed.drawFrom(side); }}><PenTool class="h-4 w-4 shrink-0 coarse:hidden" />Contornar</button>
			<button type="button" class="icon-btn" aria-label="Trocar imagem" title="Trocar imagem" onclick={() => input?.click()}><ImagePlus class="h-4 w-4" /></button>
			<button type="button" class="icon-btn" aria-label={guide.visible ? 'Ocultar guia' : 'Mostrar guia'} onclick={() => ed.patch(guide.id, { visible: !guide.visible }, 'Visibilidade')}>{#if guide.visible}<Eye class="h-4 w-4" />{:else}<EyeOff class="h-4 w-4" />{/if}</button>
			<button type="button" class="icon-btn hover:text-danger" aria-label="Remover guia" onclick={() => ed.removeGuide(guide.id)}><Trash2 class="h-4 w-4" /></button>
		</div>
	{:else}
		<button type="button" class="btn btn-primary w-full" onclick={() => input?.click()}><ImagePlus class="h-4 w-4" />Escolher imagem</button>
		<p class="mt-1.5 px-1 text-xs text-ink-muted">Fica atrás do modelo na vista {SIDE_LABELS[side].toLowerCase()}. Também dá para soltar um arquivo na cena ou colar com Ctrl+V.</p>
	{/if}
</section>
