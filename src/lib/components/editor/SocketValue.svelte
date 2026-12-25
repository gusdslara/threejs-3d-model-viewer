<script lang="ts">
	import type { SocketDef, PropValue } from '$lib/core/editor/shader-graph';
	import RangeField from '$lib/components/RangeField.svelte';
	import NumberField from './NumberField.svelte';

	/** Valor de um socket sem ligação, no painel de material. */
	let { socket, value, onchange }: { socket: SocketDef; value: PropValue | undefined; onchange: (v: PropValue) => void } = $props();
</script>

{#if socket.type === 'float'}
	<RangeField label={socket.label} min={socket.min ?? 0} max={socket.max ?? 1} step={socket.step ?? 0.01} value={Number(value ?? 0)} oninput={onchange} />
{:else if socket.type === 'color'}
	<label class="flex min-h-8 items-center justify-between gap-2 text-xs text-ink-muted coarse:min-h-11">
		{socket.label}
		<input type="color" value={String(value)} oninput={(e) => onchange(e.currentTarget.value)} class="h-7 w-14 cursor-pointer rounded border border-border bg-canvas coarse:h-11 coarse:w-16" />
	</label>
{:else if socket.type === 'vector' && Array.isArray(value)}
	<p class="text-xs text-ink-muted">{socket.label}</p>
	<div class="grid grid-cols-3 gap-1">
		{#each [0, 1, 2] as i (i)}
			<NumberField bare label="{socket.label} {'XYZ'[i]}" value={Number(value[i])} onchange={(v) => onchange((value as number[]).map((x, k) => (k === i ? v : x)) as [number, number, number])} />
		{/each}
	</div>
{/if}
