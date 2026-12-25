<script lang="ts">
	import type { Vec2 } from '$lib/core/mesh/sketch';
	import type { EditorState } from '$lib/state/editor.svelte';

	let { ed }: { ed: EditorState } = $props();

	let svg: SVGSVGElement | undefined = $state();
	const s = $derived(ed.sketch);
	const axis = $derived(s !== null && (ed.sketchKind === 'lathe' || (ed.sketchMirror && ed.canMirrorSketch)));
	const box = $derived.by(() => {
		void ed.viewTick;
		return svg?.getBoundingClientRect() ?? { left: 0, top: 0, width: 0, height: 0 };
	});
	const at = (p: Vec2) => {
		const q = ed.sketchScreen(p);
		return { x: q.x - box.left, y: q.y - box.top };
	};
	const path = (list: Vec2[]) => list.map((p) => { const q = at(p); return q.x.toFixed(1) + ',' + q.y.toFixed(1); }).join(' ');
	const flip = (list: Vec2[]) => list.map((p): Vec2 => [-p[0], p[1]]);
	const all = $derived(s ? [...s.points, ...(ed.sketchDraft ?? [])] : []);
	const line = $derived(axis ? [at([0, -1000]), at([0, 1000])] : null);
</script>

<svg bind:this={svg} data-sketch class="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
	{#if s && box.width}
		{#if line}<line x1={line[0]!.x} y1={line[0]!.y} x2={line[1]!.x} y2={line[1]!.y} stroke="var(--color-warn)" stroke-width="1.5" stroke-dasharray="6 5" />{/if}
		{#if ed.sketchKind === 'solid' && all.length > 2}<polygon points={path(all)} fill="var(--color-accent)" fill-opacity="0.18" />{/if}
		<!-- Traço duplo: legível sobre foto clara ou escura -->
		<polyline points={path(all)} fill="none" stroke="var(--color-canvas)" stroke-width="5" stroke-linejoin="round" stroke-opacity="0.7" />
		<polyline points={path(all)} fill="none" stroke="var(--color-accent)" stroke-width="2.5" stroke-linejoin="round" />
		{#if axis && all.length}<polyline points={path(flip(all))} fill="none" stroke="var(--color-accent)" stroke-width="1.5" stroke-dasharray="4 4" />{/if}
		{#each s.points.map(at) as q, i (i)}
			<circle cx={q.x} cy={q.y} r={i === 0 ? 7 : 4.5} fill={i === 0 ? 'var(--color-warn)' : 'var(--color-ink)'} stroke="var(--color-canvas)" stroke-width="1.5" />
		{/each}
	{/if}
</svg>
