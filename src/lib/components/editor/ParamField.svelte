<script lang="ts">
	import RangeField from '$lib/components/RangeField.svelte';
	import type { ParamSpec, ParamValue } from '$lib/core/mesh/modifiers';

	interface Props {
		spec: ParamSpec;
		value: ParamValue | undefined;
		objects?: { id: string; name: string }[];
		onchange: (value: ParamValue) => void;
	}

	let { spec, value, objects = [], onchange }: Props = $props();
</script>

{#if spec.type === 'number'}
	<RangeField
		label={spec.label}
		min={spec.min}
		max={spec.max}
		step={spec.step}
		value={Number(value ?? spec.default)}
		display={String(Number(Number(value ?? spec.default).toFixed(3)))}
		oninput={onchange}
	/>
{:else if spec.type === 'bool'}
	<label class="check-row">
		<input type="checkbox" checked={Boolean(value)} onchange={(e) => onchange(e.currentTarget.checked)} />
		{spec.label}
	</label>
{:else}
	<label class="grid min-h-8 grid-cols-[6rem_minmax(0,1fr)] items-center gap-2 text-xs text-ink-muted coarse:min-h-11">
		{spec.label}
		<select value={String(value ?? '')} onchange={(e) => onchange(e.currentTarget.value)} class="field min-h-8 coarse:min-h-11">
			{#if spec.type === 'select'}
				{#each spec.options as o (o.value)}<option value={o.value}>{o.label}</option>{/each}
			{:else}
				<option value="">Escolher…</option>
				{#each objects as o (o.id)}<option value={o.id}>{o.name}</option>{/each}
			{/if}
		</select>
	</label>
{/if}
