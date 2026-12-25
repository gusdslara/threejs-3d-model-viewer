<script lang="ts">
	import { Check, X } from '@lucide/svelte';
	import type { EditorState } from '$lib/state/editor.svelte';

	let { ed }: { ed: EditorState } = $props();
	const labels = { move: 'Mover', rotate: 'Girar', scale: 'Escalar' };
</script>

{#if ed.modal}
	<div role="group" aria-label="Transformação em andamento" class="pointer-events-auto mx-auto flex max-w-full items-center gap-1 rounded-lg border border-accent bg-surface p-1 text-xs">
		<span class="hidden px-1.5 font-medium wide:inline">{labels[ed.modal.kind]}</span>
		{#each ['X', 'Y', 'Z'] as axis, i (axis)}
			<button type="button" aria-label="Travar em {axis}" aria-pressed={ed.modal.constraint.axis === i} onclick={() => ed.setConstraint(i as 0 | 1 | 2, false)} class="btn px-2 {ed.modal.constraint.axis === i ? 'btn-on' : ''}">{ed.modal.constraint.plane && ed.modal.constraint.axis === i ? 'sem ' : ''}{axis}</button>
		{/each}
		<input
			type="text"
			inputmode="decimal"
			aria-label="Valor exato"
			placeholder={ed.modal.kind === 'rotate' ? 'graus' : 'valor'}
			value={ed.modal.typed}
			oninput={(e) => ed.typeModal(e.currentTarget.value.replace(',', '.'))}
			onkeydown={(e) => e.key === 'Enter' && ed.confirmModal()}
			class="field min-h-8 w-16 font-mono coarse:min-h-11 coarse:w-20"
		/>
		<button type="button" aria-label="Cancelar transformação" onclick={() => ed.cancelModal()} class="icon-btn"><X class="h-4 w-4" /></button>
		<button type="button" aria-label="Confirmar transformação" onclick={() => ed.confirmModal()} class="icon-btn text-accent"><Check class="h-4 w-4" /></button>
	</div>
{/if}
