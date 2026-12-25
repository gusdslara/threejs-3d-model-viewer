<script lang="ts">
	import { ChevronDown } from '@lucide/svelte';
	import type { EditorState } from '$lib/state/editor.svelte';
	import ParamField from './ParamField.svelte';

	let { ed }: { ed: EditorState } = $props();
	let open = $state(true);
</script>

{#if ed.lastOp && !ed.modal}
	<section aria-label="Ajustar última operação" class="pointer-events-auto w-64 max-w-full rounded-lg border border-border bg-surface/95">
		<button type="button" aria-expanded={open} onclick={() => (open = !open)} class="flex min-h-8 w-full items-center justify-between px-2.5 text-xs font-medium text-ink coarse:min-h-11">
			{ed.lastOp.label}
			<ChevronDown class="h-4 w-4 text-ink-muted {open ? '' : '-rotate-90'}" />
		</button>
		{#if open}
			<div class="max-h-44 overflow-y-auto px-2.5 pb-2" data-scroll>
				{#each ed.lastOp.specs as spec (spec.key)}
					<ParamField {spec} value={ed.lastOp.params[spec.key]} onchange={(v) => ed.adjustLast(spec.key, v)} />
				{/each}
			</div>
		{/if}
	</section>
{/if}
