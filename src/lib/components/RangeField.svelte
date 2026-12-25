<script lang="ts">
	interface Props {
		label: string;
		value: number;
		min: number;
		max: number;
		step: number;
		/** Texto do valor; por padrão, duas casas decimais. */
		display?: string;
		oninput?: (value: number) => void;
	}

	let { label, value = $bindable(), min, max, step, display, oninput }: Props = $props();
</script>

<label class="grid min-h-8 grid-cols-[6rem_minmax(0,1fr)_2.75rem] items-center gap-2 text-xs text-ink-muted coarse:min-h-11">
	<span class="leading-tight">{label}</span>
	<input
		type="range"
		{min}
		{max}
		{step}
		{value}
		oninput={(e) => {
			value = Number(e.currentTarget.value);
			oninput?.(value);
		}}
		class="w-full touch-pan-y accent-accent coarse:h-11"
	/>
	<span class="text-right font-mono text-ink">{display ?? value.toFixed(2)}</span>
</label>
