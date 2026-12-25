<script lang="ts">
	import { Maximize, Move, RotateCw, Scaling, SquareDashed, X } from '@lucide/svelte';
	import { imageFor } from '$lib/core/editor/shader-graph';
	import { uvIslands } from '$lib/core/mesh/uv';
	import type { EditorState } from '$lib/state/editor.svelte';

	let { ed }: { ed: EditorState } = $props();

	type Mode = 'box' | 'move' | 'rotate' | 'scale';
	let canvas: HTMLCanvasElement | undefined = $state();
	let size = $state({ w: 0, h: 0 });
	let view = $state({ x: 20, y: 20, k: 240 });
	let mode = $state<Mode>('move');
	let islands = $state(true);
	/** Cantos escolhidos: "face:canto". */
	let picked = $state.raw<ReadonlySet<string>>(new Set());
	let preview = $state.raw<Map<string, [number, number]> | null>(null);
	let box = $state<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
	let drag: { x: number; y: number; what: 'pan' | 'edit' | 'box'; shift: boolean; moved: boolean } | null = null;
	const touches = new Map<number, { x: number; y: number }>();

	const mesh = $derived(ed.object?.mesh);
	const image = $derived(ed.doc.images.find((i) => ed.material && i.id === imageFor(ed.material.graph, 'color')));
	const picture = $derived.by(() => {
		if (!image) return null;
		const c = document.createElement('canvas');
		c.width = image.width;
		c.height = image.height;
		c.getContext('2d')!.putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
		return c;
	});
	// Na edição, com faces selecionadas, mostra só elas (como no Blender)
	const faces = $derived(!mesh ? [] : ed.mode === 'edit' && ed.sel.faces.size ? [...ed.sel.faces] : mesh.faces.map((_, i) => i));
	const tools: { id: Mode; label: string; icon: typeof Move }[] = [
		{ id: 'box', label: 'Selecionar em caixa', icon: SquareDashed }, { id: 'move', label: 'Mover UV', icon: Move }, { id: 'rotate', label: 'Girar UV', icon: RotateCw }, { id: 'scale', label: 'Escalar UV', icon: Scaling }
	];

	$effect(() => {
		void ed.active;
		picked = new Set();
	});
	const uvAt = (f: number, c: number): [number, number] => preview?.get(f + ':' + c) ?? [mesh!.faces[f]!.uv[c * 2]!, mesh!.faces[f]!.uv[c * 2 + 1]!];
	const px = (u: number, v: number): [number, number] => [view.x + u * view.k, view.y + (1 - v) * view.k];
	const point = (e: PointerEvent) => {
		const r = canvas!.getBoundingClientRect();
		return { x: e.clientX - r.left, y: e.clientY - r.top };
	};

	function fit() {
		const k = Math.max(80, Math.min(size.w, size.h) - 40);
		view = { k, x: (size.w - k) / 2, y: (size.h - k) / 2 };
	}
	$effect(() => {
		if (size.w && size.h) fit();
	});

	$effect(() => {
		if (!canvas || !size.w) return;
		const dpr = Math.min(devicePixelRatio, 2);
		canvas.width = size.w * dpr;
		canvas.height = size.h * dpr;
		const g = canvas.getContext('2d')!;
		g.scale(dpr, dpr);
		const [x, y] = px(0, 1);
		g.fillStyle = '#1b1f27';
		g.fillRect(x, y, view.k, view.k);
		if (picture) g.drawImage(picture, x, y, view.k, view.k);
		g.strokeStyle = '#4a5364';
		g.lineWidth = 1;
		for (let i = 0; i <= 8; i++) {
			g.globalAlpha = i % 8 ? 0.35 : 1;
			g.strokeRect(x, y + (view.k * i) / 8, view.k, 0);
			g.strokeRect(x + (view.k * i) / 8, y, 0, view.k);
		}
		g.globalAlpha = 1;
		if (!mesh) return;
		const normal = new Path2D();
		const chosen = new Path2D();
		for (const f of faces) {
			const n = mesh.faces[f]?.v.length ?? 0;
			let all = n > 0;
			for (let c = 0; c < n; c++) all &&= picked.has(f + ':' + c);
			const p = all ? chosen : normal;
			for (let c = 0; c < n; c++) {
				const [a, b] = px(...uvAt(f, c));
				if (c) p.lineTo(a, b);
				else p.moveTo(a, b);
			}
			p.closePath();
		}
		// Malha densa cobriria a imagem de branco
		g.globalAlpha = Math.max(0.12, Math.min(1, 1500 / faces.length));
		g.strokeStyle = '#d5dae4';
		g.stroke(normal);
		g.globalAlpha = 1;
		g.fillStyle = 'rgba(255,157,46,.25)';
		g.fill(chosen);
		g.strokeStyle = '#ff9d2e';
		g.stroke(chosen);
		if (!islands || picked.size < 3000) {
			g.fillStyle = '#ff9d2e';
			for (const key of picked) {
				const [f, c] = key.split(':').map(Number) as [number, number];
				if (!mesh.faces[f]) continue;
				const [a, b] = px(...uvAt(f, c));
				g.fillRect(a - 2.5, b - 2.5, 5, 5);
			}
		}
		if (box) {
			g.strokeStyle = '#4f8cff';
			g.strokeRect(Math.min(box.x0, box.x1), Math.min(box.y0, box.y1), Math.abs(box.x1 - box.x0), Math.abs(box.y1 - box.y0));
		}
	});

	const inside = (f: number, x: number, y: number): boolean => {
		const n = mesh!.faces[f]!.v.length;
		let hit = false;
		for (let i = 0, j = n - 1; i < n; j = i++) {
			const [ax, ay] = px(...uvAt(f, i));
			const [bx, by] = px(...uvAt(f, j));
			if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) hit = !hit;
		}
		return hit;
	};
	/** Cantos sob o ponto: a ilha inteira ou o vértice com os que estão colados nele. */
	function hit(x: number, y: number): string[] {
		if (!mesh) return [];
		if (islands) {
			const f = faces.find((i) => inside(i, x, y));
			if (f === undefined) return [];
			const island = uvIslands(mesh, faces, 'uv').find((i) => i.includes(f)) ?? [f];
			return island.flatMap((i) => mesh.faces[i]!.v.map((_, c) => i + ':' + c));
		}
		let best: { d: number; v: number; u: [number, number] } | null = null;
		for (const f of faces) mesh.faces[f]!.v.forEach((v, c) => {
			const u = uvAt(f, c);
			const [a, b] = px(...u);
			const d = Math.hypot(a - x, b - y);
			if (d < 22 && (!best || d < best.d)) best = { d, v, u };
		});
		if (!best) return [];
		const { v, u } = best as { v: number; u: [number, number] };
		return faces.flatMap((f) => mesh.faces[f]!.v.flatMap((w, c) => {
			const q = uvAt(f, c);
			return w === v && Math.hypot(q[0] - u[0], q[1] - u[1]) < 1e-4 ? [f + ':' + c] : [];
		}));
	}

	function down(e: PointerEvent) {
		canvas!.setPointerCapture(e.pointerId);
		const p = point(e);
		touches.set(e.pointerId, p);
		if (touches.size > 1) {
			drag = null;
			box = preview = null;
			return;
		}
		if (e.button === 0 && mode === 'box') {
			box = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
			drag = { ...p, what: 'box', shift: e.shiftKey, moved: false };
			return;
		}
		const under = e.button === 0 ? hit(p.x, p.y) : [];
		if (under.length && !under.some((k) => picked.has(k))) picked = new Set(e.shiftKey ? [...picked, ...under] : under);
		drag = { ...p, what: under.length || (e.button === 0 && mode !== 'move' && picked.size) ? 'edit' : 'pan', shift: e.shiftKey, moved: false };
	}
	function move(e: PointerEvent) {
		const p = point(e);
		const old = touches.get(e.pointerId);
		if (!old) return;
		if (touches.size === 2) {
			const q = [...touches].find(([id]) => id !== e.pointerId)![1];
			zoom((p.x + q.x) / 2, (p.y + q.y) / 2, Math.hypot(p.x - q.x, p.y - q.y) / Math.max(10, Math.hypot(old.x - q.x, old.y - q.y)));
		}
		touches.set(e.pointerId, p);
		if (!drag) return;
		if (Math.hypot(p.x - drag.x, p.y - drag.y) > 3) drag.moved = true;
		if (drag.what === 'box' && box) box = { ...box, x1: p.x, y1: p.y };
		else if (drag.what === 'pan') view = { ...view, x: view.x + p.x - old.x, y: view.y + p.y - old.y };
		else if (drag.moved && mesh) {
			const base = [...picked].map((k) => {
				const [f, c] = k.split(':').map(Number) as [number, number];
				return { k, u: mesh.faces[f]!.uv[c * 2]!, v: mesh.faces[f]!.uv[c * 2 + 1]! };
			});
			const cu = base.reduce((s, b) => s + b.u, 0) / base.length;
			const cv = base.reduce((s, b) => s + b.v, 0) / base.length;
			const [cx, cy] = px(cu, cv);
			const a = Math.atan2(drag.y - cy, drag.x - cx) - Math.atan2(p.y - cy, p.x - cx);
			const s = Math.hypot(p.x - cx, p.y - cy) / Math.max(12, Math.hypot(drag.x - cx, drag.y - cy));
			const [du, dv] = [(p.x - drag.x) / view.k, (drag.y - p.y) / view.k];
			preview = new Map(base.map(({ k, u, v }) => {
				if (mode === 'rotate') return [k, [cu + (u - cu) * Math.cos(a) - (v - cv) * Math.sin(a), cv + (u - cu) * Math.sin(a) + (v - cv) * Math.cos(a)]];
				if (mode === 'scale') return [k, [cu + (u - cu) * s, cv + (v - cv) * s]];
				return [k, [u + du, v + dv]];
			}));
		}
	}
	function up(e: PointerEvent) {
		touches.delete(e.pointerId);
		const d = drag;
		drag = null;
		if (!d || !mesh) return;
		if (d.what === 'box' && box) {
			const b = { x0: Math.min(box.x0, box.x1), x1: Math.max(box.x0, box.x1), y0: Math.min(box.y0, box.y1), y1: Math.max(box.y0, box.y1) };
			box = null;
			const found = d.moved ? faces.flatMap((f) => mesh.faces[f]!.v.flatMap((_, c) => {
				const [x, y] = px(...uvAt(f, c));
				return x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1 ? [f + ':' + c] : [];
			})) : hit(d.x, d.y);
			picked = new Set(d.shift ? [...picked, ...found] : found);
		} else if (d.what === 'edit' && preview) {
			const moved = preview;
			ed.record('Editar UV', () => {
				const next = mesh.clone();
				for (const [k, [u, v]] of moved) {
					const [f, c] = k.split(':').map(Number) as [number, number];
					next.faces[f]!.uv[c * 2] = u;
					next.faces[f]!.uv[c * 2 + 1] = v;
				}
				ed.setMesh(next);
			});
		} else if (d.what === 'pan' && !d.moved) picked = new Set();
		preview = null;
	}
	function zoom(x: number, y: number, ratio: number) {
		const k = Math.max(60, Math.min(8000, view.k * ratio));
		view = { k, x: x - ((x - view.x) * k) / view.k, y: y - ((y - view.y) * k) / view.k };
	}
</script>

<section aria-label="Editor de UV" class="flex h-full min-h-0 flex-col bg-canvas">
	<div class="flex shrink-0 items-center gap-1 border-y border-border bg-surface px-1">
		{#each tools as t (t.id)}<button type="button" aria-label={t.label} title={t.label} aria-pressed={mode === t.id} onclick={() => (mode = t.id)} class="icon-btn {mode === t.id ? 'bg-accent/20 text-accent' : ''}"><t.icon class="h-4 w-4" /></button>{/each}
		<button type="button" aria-pressed={islands} onclick={() => (islands = !islands)} class="btn my-0.5">{islands ? 'Ilha' : 'Vértice'}</button>
		<button type="button" class="icon-btn" aria-label="Enquadrar UV" onclick={fit}><Maximize class="h-4 w-4" /></button>
		<span class="flex-1"></span>
		<button type="button" class="icon-btn" aria-label="Fechar editor" onclick={() => (ed.dock = 'none')}><X class="h-4 w-4" /></button>
	</div>
	<div class="relative min-h-0 flex-1" bind:clientWidth={size.w} bind:clientHeight={size.h}>
		<canvas
			bind:this={canvas}
			aria-label="Mapa UV"
			class="absolute inset-0 h-full w-full touch-none"
			onpointerdown={down}
			onpointermove={move}
			onpointerup={up}
			onpointercancel={up}
			onwheel={(e) => {
				e.preventDefault();
				zoom(e.offsetX, e.offsetY, Math.exp(-e.deltaY * 0.0015));
			}}
		></canvas>
		{#if !mesh}<p class="pointer-events-none absolute inset-x-0 top-1/2 text-center text-xs text-ink-muted">Selecione uma malha para ver a UV.</p>{/if}
	</div>
</section>
