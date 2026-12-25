<script lang="ts">
	import { ChevronFirst, ChevronLast, CircleDot, Diamond, DiamondMinus, Pause, Play, X } from '@lucide/svelte';
	import type { EditorState } from '$lib/state/editor.svelte';
	import NumberField from './NumberField.svelte';

	let { ed }: { ed: EditorState } = $props();

	let track: HTMLDivElement | undefined = $state();
	let dragKey = $state<{ from: number; to: number } | null>(null);
	let scrubbing = false;
	const keys = $derived.by(() => {
		void [ed.doc, ed.selected, ed.active, ed.mode];
		return ed.keyFrames();
	});
	const span = $derived(Math.max(1, ed.doc.end - ed.doc.start));
	const pos = (f: number) => ((f - ed.doc.start) / span) * 100;
	const ticks = $derived.by(() => {
		const step = [1, 2, 5, 10, 20, 50, 100, 250, 500, 1000].find((s) => span / s <= 8) ?? 1000;
		const out: number[] = [];
		for (let f = Math.ceil(ed.doc.start / step) * step; f <= ed.doc.end; f += step) out.push(f);
		return out;
	});
	const frameAt = (e: PointerEvent) => {
		const r = track!.getBoundingClientRect();
		return Math.max(ed.doc.start, Math.min(ed.doc.end, Math.round(ed.doc.start + ((e.clientX - r.left) / r.width) * span)));
	};
	function down(e: PointerEvent) {
		track!.setPointerCapture(e.pointerId);
		ed.stop();
		const r = track!.getBoundingClientRect();
		const y = e.clientY - r.top;
		const near = keys.find((k) => Math.abs((pos(k) / 100) * r.width - (e.clientX - r.left)) < 9);
		if (near !== undefined && y > r.height / 2) dragKey = { from: near, to: near };
		else {
			scrubbing = true;
			ed.setFrame(frameAt(e));
		}
	}
	function move(e: PointerEvent) {
		if (dragKey) dragKey.to = frameAt(e);
		else if (scrubbing) ed.setFrame(frameAt(e));
	}
	function up() {
		if (dragKey) {
			const d = dragKey;
			dragKey = null;
			if (d.from === d.to) ed.setFrame(d.from);
			else ed.moveKey(d.from, d.to);
		}
		scrubbing = false;
	}
</script>

<section aria-label="Linha do tempo" class="flex h-full min-h-0 flex-col border-t border-border bg-surface">
	<div data-scroll class="flex shrink-0 items-center gap-0.5 overflow-x-auto px-1 [scrollbar-width:none]">
		<button type="button" class="icon-btn" aria-label="Keyframe anterior" onclick={() => ed.setFrame(keys.filter((k) => k < ed.frame).pop() ?? ed.doc.start)}><ChevronFirst class="h-4 w-4" /></button>
		<button type="button" class="icon-btn text-accent" aria-label={ed.playing ? 'Pausar' : 'Tocar'} onclick={() => ed.play()}>{#if ed.playing}<Pause class="h-4 w-4" />{:else}<Play class="h-4 w-4" />{/if}</button>
		<button type="button" class="icon-btn" aria-label="Próximo keyframe" onclick={() => ed.setFrame(keys.find((k) => k > ed.frame) ?? ed.doc.end)}><ChevronLast class="h-4 w-4" /></button>
		<div class="w-14 shrink-0"><NumberField bare label="Quadro atual" step={1} value={ed.frame} onchange={(v) => ed.setFrame(v)} /></div>
		<button type="button" class="icon-btn" aria-label="Inserir keyframe" title="Inserir keyframe (I)" onclick={() => ed.keySelected()}><Diamond class="h-4 w-4" /></button>
		<button type="button" class="icon-btn" aria-label="Apagar keyframe" title="Apagar keyframe (Alt I)" disabled={!keys.includes(ed.frame)} onclick={() => ed.deleteKey()}><DiamondMinus class="h-4 w-4" /></button>
		<button type="button" class="icon-btn {ed.autoKey ? 'bg-danger/20 text-danger' : ''}" aria-label="Gravar automaticamente" aria-pressed={ed.autoKey} title="Grava um keyframe a cada movimento" onclick={() => (ed.autoKey = !ed.autoKey)}><CircleDot class="h-4 w-4" /></button>
		<select aria-label="Interpolação" value="" disabled={!keys.length} onchange={(e) => { ed.setEase(e.currentTarget.value as 'linear'); e.currentTarget.value = ''; }} class="field min-h-8 coarse:min-h-11 w-32 shrink-0"><option value="" disabled>Interpolação</option><option value="bezier">Suave</option><option value="linear">Linear</option><option value="constant">Constante</option></select>
		<span class="flex-1"></span>
		{#each [{ k: 'start', l: 'Início' }, { k: 'end', l: 'Fim' }, { k: 'fps', l: 'FPS' }] as const as f (f.k)}
			<span class="shrink-0 pl-1.5 text-xs text-ink-muted" aria-hidden="true">{f.l}</span>
			<div class="w-14 shrink-0"><NumberField bare label={f.l} step={1} min={1} value={ed.doc[f.k]} onchange={(v) => ed.setRange({ [f.k]: Math.round(v) })} /></div>
		{/each}
		<button type="button" class="icon-btn" aria-label="Fechar editor" onclick={() => (ed.dock = 'none')}><X class="h-4 w-4" /></button>
	</div>
	<div class="min-h-0 flex-1 px-4 pb-1">
		<div
			bind:this={track}
			role="slider"
			tabindex="0"
			aria-label="Quadro"
			aria-valuemin={ed.doc.start}
			aria-valuemax={ed.doc.end}
			aria-valuenow={ed.frame}
			onkeydown={(e) => {
				if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
					e.stopPropagation();
					ed.setFrame(ed.frame + (e.key === 'ArrowLeft' ? -1 : 1));
				}
			}}
			onpointerdown={down}
			onpointermove={move}
			onpointerup={up}
			onpointercancel={up}
			class="relative h-full min-h-11 cursor-ew-resize touch-none rounded bg-canvas select-none"
		>
			{#each ticks as t (t)}<span class="pointer-events-none absolute top-0 h-full border-l border-border-subtle pl-1 font-mono text-[10px] text-ink-muted" style:left="{pos(t)}%">{pos(t) < 96 ? t : ''}</span>{/each}
			{#each keys as k (k)}<span class="pointer-events-none absolute bottom-2.5 h-2.5 w-2.5 -translate-x-1/2 rotate-45 bg-warn" style:left="{pos(dragKey?.from === k ? dragKey.to : k)}%"></span>{/each}
			<span class="pointer-events-none absolute top-0 h-full w-0.5 -translate-x-1/2 bg-accent" style:left="{pos(ed.frame)}%"></span>
		</div>
	</div>
</section>
