<script lang="ts">
	interface Props {
		label: string;
		value: number;
		step?: number;
		min?: number;
		max?: number;
		/** Mostra só o campo; o rótulo fica para leitores de tela. */
		bare?: boolean;
		onchange: (value: number) => void;
	}

	let { label, value, step = 0.1, min = -Infinity, max = Infinity, bare = false, onchange }: Props = $props();

	let text = $state<string | null>(null);
	let drag: { x: number; value: number; moved: boolean } | null = null;
	const shown = $derived(text ?? String(Number(value.toFixed(3))));

	function set(next: number) {
		if (Number.isFinite(next)) onchange(Math.max(min, Math.min(max, Number(next.toFixed(5)))));
	}

	function commit() {
		if (text !== null) set(Number(text.replace(',', '.')));
		text = null;
	}

	// Arrastar o rótulo muda o valor, como nos campos do Blender
	function down(e: PointerEvent) {
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		drag = { x: e.clientX, value, moved: false };
	}
	function move(e: PointerEvent) {
		if (!drag) return;
		const delta = Math.round((e.clientX - drag.x) / 4);
		if (delta) drag.moved = true;
		if (drag.moved) set(drag.value + delta * step * (e.shiftKey ? 0.1 : 1));
	}
</script>

<label class="flex min-w-0 items-center gap-2 text-xs text-ink-muted">
	{#if bare}
		<span class="sr-only">{label}</span>
	{:else}
		<span
			role="presentation"
			class="flex min-h-8 min-w-0 flex-1 cursor-ew-resize touch-none items-center leading-tight select-none coarse:min-h-11"
			onpointerdown={down}
			onpointermove={move}
			onpointerup={() => (drag = null)}
			onpointercancel={() => (drag = null)}>{label}</span
		>
	{/if}
	<input
		type="text"
		inputmode="decimal"
		autocomplete="off"
		value={shown}
		onfocus={(e) => e.currentTarget.select()}
		oninput={(e) => (text = e.currentTarget.value)}
		onblur={commit}
		onkeydown={(e) => {
			if (e.key === 'Enter') e.currentTarget.blur();
			else if (e.key === 'Escape') {
				text = null;
				e.currentTarget.blur();
			} else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
				e.preventDefault();
				text = null;
				set(value + (e.key === 'ArrowUp' ? step : -step));
			}
		}}
		class="field min-h-8 px-1.5 coarse:min-h-11 text-right font-mono {bare ? 'w-full' : 'w-20 shrink-0'}"
	/>
</label>
