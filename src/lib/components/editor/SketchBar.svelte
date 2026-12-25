<script lang="ts">
	import { Check, FlipHorizontal2, Undo2, X } from '@lucide/svelte';
	import type { SketchKind } from '$lib/core/mesh/sketch';
	import type { EditorState } from '$lib/state/editor.svelte';

	let { ed }: { ed: EditorState } = $props();

	const kinds: { id: SketchKind; label: string; title: string }[] = [
		{ id: 'solid', label: 'Sólido', title: 'O contorno ganha espessura' },
		{ id: 'lathe', label: 'Girar', title: 'O perfil gira em volta da linha do meio: copos, rodas, vasos' },
		{ id: 'tube', label: 'Tubo', title: 'Um tubo acompanha o traço: cabos, alças, braços' }
	];
	const count = $derived(ed.sketch?.points.length ?? 0);
	const hint = $derived(
		count === 0 ? (ed.sketchKind === 'lathe' ? 'Desenhe metade do perfil ao lado da linha.' : 'Toque para marcar pontos ou arraste para desenhar.')
		: ed.sketchKind === 'solid' && count > 2 ? 'Toque no primeiro ponto ou confirme para fechar.'
		: 'Arraste um ponto para ajustar. Dois dedos movem a vista.'
	);
</script>

{#if ed.sketch}
	<div role="group" aria-label="Desenhar forma" class="pointer-events-auto flex max-w-full flex-col items-center gap-1 rounded-lg border border-accent bg-surface p-1 text-xs">
		<p class="px-1.5 pt-0.5 text-center text-ink-muted rail:sr-only">{hint}</p>
		<div class="flex max-w-full items-center gap-1">
			{#each kinds as k (k.id)}
				<button type="button" title={k.title} aria-pressed={ed.sketchKind === k.id} onclick={() => (ed.sketchKind = k.id)} class="btn px-2 {ed.sketchKind === k.id ? 'btn-on' : ''}">{k.label}</button>
			{/each}
			{#if ed.canMirrorSketch && ed.sketchKind !== 'lathe'}
				<button type="button" aria-label="Espelhar metade" title="Desenhe metade; a outra é espelhada" aria-pressed={ed.sketchMirror} onclick={() => (ed.sketchMirror = !ed.sketchMirror)} class="icon-btn {ed.sketchMirror ? 'bg-accent/20 text-accent' : ''}"><FlipHorizontal2 class="h-4 w-4" /></button>
			{/if}
			<button type="button" aria-label="Desfazer ponto" disabled={!ed.sketch.past.length} onclick={() => ed.undoPoint()} class="icon-btn"><Undo2 class="h-4 w-4" /></button>
			<button type="button" aria-label="Cancelar desenho" onclick={() => ed.set('tool', 'select')} class="icon-btn"><X class="h-4 w-4" /></button>
			<button type="button" aria-label="Criar forma" disabled={count < 2} onclick={() => ed.finishSketch()} class="icon-btn text-accent"><Check class="h-4 w-4" /></button>
		</div>
	</div>
{/if}
