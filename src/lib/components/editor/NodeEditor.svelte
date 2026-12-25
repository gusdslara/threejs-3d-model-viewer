<script lang="ts">
	import { tick } from 'svelte';
	import { ImagePlus, Maximize, Trash2, X } from '@lucide/svelte';
	import { newId } from '$lib/core/editor/document';
	import { connect, createNode, nodeDef, NODES, removeNodes, setNodeValue, type GraphNode, type NodeType, type PropValue, type RampStop, type SocketDef } from '$lib/core/editor/shader-graph';
	import type { EditorState } from '$lib/state/editor.svelte';
	import NumberField from './NumberField.svelte';
	import PopMenu from './PopMenu.svelte';

	let { ed }: { ed: EditorState } = $props();

	const coarse = matchMedia('(pointer: coarse)').matches;
	const ROW = coarse ? 44 : 26;
	const WIDTH = coarse ? 230 : 200;
	const COLORS = { float: '#a3a3a3', color: '#e0c341', vector: '#7a7af0', shader: '#5cc46f' };

	let area: HTMLDivElement | undefined = $state();
	let fileInput: HTMLInputElement | undefined = $state();
	let view = $state({ x: 40, y: 40, k: 1 });
	let picked = $state<string | null>(null);
	/** Ligação em andamento: do socket de saída até o ponteiro. */
	let wire = $state<{ from: string; out: string; x: number; y: number } | null>(null);
	let moving = $state<{ id: string; x: number; y: number; px: number; py: number; dx: number; dy: number } | null>(null);
	const touches = new Map<number, { x: number; y: number }>();

	const material = $derived(ed.material);
	const graph = $derived(material?.graph);

	interface Row {
		kind: 'out' | 'prop' | 'in';
		key: string;
		y: number;
		h: number;
	}
	const linked = (id: string, key: string) => graph!.links.some((l) => l.to === id && l.in === key);
	function rowsOf(n: GraphNode): { rows: Row[]; height: number } {
		const def = nodeDef(n.type);
		let y = ROW;
		const rows: Row[] = [];
		const add = (kind: Row['kind'], key: string, h = ROW) => {
			rows.push({ kind, key, y, h });
			y += h;
		};
		for (const s of def.outputs) add('out', s.key);
		for (const p of def.props) add('prop', p.key, p.type === 'ramp' ? ROW * ((n.values[p.key] as RampStop[]).length + 2) : ROW);
		for (const s of def.inputs) add('in', s.key, s.type === 'vector' && Array.isArray(n.values[s.key]) && !linked(n.id, s.key) ? ROW * 2 : ROW);
		return { rows, height: y + 6 };
	}
	const layout = $derived(new Map((graph?.nodes ?? []).map((n) => [n.id, rowsOf(n)])));
	const at = (n: GraphNode) => (moving?.id === n.id ? { x: n.x + moving.dx, y: n.y + moving.dy } : n);
	function socket(id: string, kind: 'in' | 'out', key: string): { x: number; y: number } | null {
		const n = graph?.nodes.find((x) => x.id === id);
		const r = layout.get(id)?.rows.find((x) => x.kind === kind && x.key === key);
		if (!n || !r) return null;
		const p = at(n);
		return { x: p.x + (kind === 'out' ? WIDTH : 0), y: p.y + r.y + ROW / 2 };
	}
	const curve = (a: { x: number; y: number }, b: { x: number; y: number }) => {
		const c = Math.max(40, Math.abs(b.x - a.x) / 2);
		return 'M' + a.x + ' ' + a.y + 'C' + (a.x + c) + ' ' + a.y + ' ' + (b.x - c) + ' ' + b.y + ' ' + b.x + ' ' + b.y;
	};

	function local(e: { clientX: number; clientY: number }) {
		const r = area!.getBoundingClientRect();
		return { x: (e.clientX - r.left - view.x) / view.k, y: (e.clientY - r.top - view.y) / view.k };
	}

	function fit() {
		if (!graph || !area) return;
		const x0 = Math.min(...graph.nodes.map((n) => n.x));
		const x1 = Math.max(...graph.nodes.map((n) => n.x + WIDTH));
		const y0 = Math.min(...graph.nodes.map((n) => n.y));
		const y1 = Math.max(...graph.nodes.map((n) => n.y + layout.get(n.id)!.height));
		const k = Math.max(0.35, Math.min(1, (area.clientWidth - 40) / (x1 - x0), (area.clientHeight - 40) / (y1 - y0)));
		view = { k, x: (area.clientWidth - (x1 - x0) * k) / 2 - x0 * k, y: Math.max(20, (area.clientHeight - (y1 - y0) * k) / 2) - y0 * k };
	}

	// Enquadra ao abrir e ao trocar de material; no toque fica em 100% para os campos caberem no dedo
	$effect(() => {
		void material?.id;
		if (!area) return;
		requestAnimationFrame(() => {
			if (!coarse) return fit();
			const b = graph?.nodes.find((n) => n.type === 'principled') ?? graph?.nodes[0];
			if (b) view = { k: 1, x: 24 - b.x, y: 12 - b.y };
		});
	});

	function set(node: string, key: string, value: PropValue) {
		if (material) ed.setGraph(material.id, setNodeValue(material.graph, node, key, value), 'Editar nó', node + key);
	}
	function addNode(type: NodeType) {
		if (!material || !area) return;
		// Entra à esquerda de todos, que é de onde vêm as entradas
		const left = Math.min(...material.graph.nodes.map((n) => n.x), 0);
		const n = createNode(type, newId('n'), left - WIDTH - 60, Math.min(...material.graph.nodes.map((n) => n.y), 0));
		ed.setGraph(material.id, { ...material.graph, nodes: [...material.graph.nodes, n] }, 'Adicionar nó');
		picked = n.id;
		if (coarse) view = { ...view, x: 16 - n.x * view.k, y: 12 - n.y * view.k };
		else void tick().then(fit);
	}
	function removePicked() {
		if (!material || !picked) return;
		ed.setGraph(material.id, removeNodes(material.graph, new Set([picked])), 'Apagar nó');
		picked = null;
	}
	function link(to: string, key: string) {
		if (!wire || !material) return;
		const next = connect(material.graph, { from: wire.from, out: wire.out, to, in: key });
		if (next) ed.setGraph(material.id, next, 'Ligar nós');
		else ed.message = 'Esses dois não combinam: a ligação faria um ciclo ou mistura shader com valor.';
		wire = null;
	}

	function startWire(e: PointerEvent, id: string, key: string) {
		e.stopPropagation();
		(e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
		const p = socket(id, 'out', key)!;
		wire = { from: id, out: key, ...p };
	}
	/** Entrada: conclui a ligação ou puxa a que já existe. */
	function tapInput(e: PointerEvent, id: string, key: string) {
		e.stopPropagation();
		if (wire) return link(id, key);
		const l = graph?.links.find((x) => x.to === id && x.in === key);
		if (!l || !material) return;
		(e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
		ed.setGraph(material.id, { ...material.graph, links: material.graph.links.filter((x) => x !== l) }, 'Desligar nó');
		const p = local(e);
		wire = { from: l.from, out: l.out, ...p };
	}

	function down(e: PointerEvent) {
		touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
		area!.setPointerCapture(e.pointerId);
		if (e.target === area || (e.target as Element).closest('svg')) {
			picked = null;
			wire = null;
		}
	}
	function move(e: PointerEvent) {
		if (wire) Object.assign(wire, local(e));
		if (moving) {
			moving.dx = (e.clientX - moving.px) / view.k;
			moving.dy = (e.clientY - moving.py) / view.k;
			return;
		}
		const old = touches.get(e.pointerId);
		if (!old) return;
		const others = [...touches].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
		if (others[0]) {
			const q = others[0];
			const ratio = Math.hypot(e.clientX - q.x, e.clientY - q.y) / Math.max(10, Math.hypot(old.x - q.x, old.y - q.y));
			zoom((e.clientX + q.x) / 2, (e.clientY + q.y) / 2, ratio);
		} else view = { ...view, x: view.x + e.clientX - old.x, y: view.y + e.clientY - old.y };
		touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
	}
	function up(e: PointerEvent) {
		touches.delete(e.pointerId);
		if (moving && material) {
			const m = moving;
			moving = null;
			if (Math.abs(m.dx) + Math.abs(m.dy) > 2) ed.setGraph(material.id, { ...material.graph, nodes: material.graph.nodes.map((n) => (n.id === m.id ? { ...n, x: n.x + m.dx, y: n.y + m.dy } : n)) }, 'Mover nó');
		}
		if (wire) {
			// Soltou em cima de uma entrada?
			const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-in]');
			if (el) link(el.dataset.node!, el.dataset.in!);
		}
	}
	function zoom(cx: number, cy: number, ratio: number) {
		const r = area!.getBoundingClientRect();
		const k = Math.max(0.25, Math.min(2, view.k * ratio));
		const [x, y] = [cx - r.left, cy - r.top];
		view = { k, x: x - ((x - view.x) * k) / view.k, y: y - ((y - view.y) * k) / view.k };
	}

	const addSections = $derived.by(() => {
		const list = Object.entries(NODES) as [NodeType, (typeof NODES)[NodeType]][];
		return ['Shader', 'Textura', 'Entrada', 'Cor', 'Vetor', 'Conversor', 'Saída'].map((title) => ({ title, items: list.filter(([, d]) => d.category === title).map(([type, d]) => ({ label: d.label, run: () => addNode(type) })) }));
	});

	async function pickImage(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file || !picked) return;
		const id = await ed.addImage(file, file.name);
		if (id) set(picked, 'image', id);
	}
</script>

{#snippet socketDot(s: SocketDef, side: string)}
	<span class="absolute {side} top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full border border-canvas" style:background={COLORS[s.type]}></span>
{/snippet}

<section aria-label="Editor de nós" class="flex h-full min-h-0 flex-col bg-canvas">
	<div class="flex shrink-0 items-center gap-1 border-y border-border bg-surface px-1">
		<PopMenu label="Adicionar nó" sections={addSections} class="btn my-0.5" />
		<button type="button" class="icon-btn" aria-label="Enquadrar nós" title="Enquadrar nós" onclick={fit}><Maximize class="h-4 w-4" /></button>
		<button type="button" class="icon-btn" aria-label="Apagar nó" title="Apagar nó" disabled={!picked} onclick={removePicked}><Trash2 class="h-4 w-4" /></button>
		<p class="min-w-0 flex-1 truncate px-1 text-xs text-ink-muted">{wire ? 'Toque na entrada que vai receber a ligação' : (material?.name ?? '')}</p>
		<button type="button" class="icon-btn" aria-label="Fechar editor" onclick={() => (ed.dock = 'none')}><X class="h-4 w-4" /></button>
	</div>
	<input bind:this={fileInput} type="file" accept="image/*" class="hidden" onchange={pickImage} />
	{#if graph && material}
		<div
			bind:this={area}
			role="application"
			aria-label="Nós de {material.name}"
			data-canvas
			class="relative min-h-0 flex-1 touch-none overflow-hidden select-none"
			style="background-image: radial-gradient(var(--color-border-subtle) 1px, transparent 1px); background-size: {20 * view.k}px {20 * view.k}px; background-position: {view.x}px {view.y}px"
			onpointerdown={down}
			onpointermove={move}
			onpointerup={up}
			onpointercancel={up}
			onwheel={(e) => {
				e.preventDefault();
				zoom(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015));
			}}
		>
			<div class="absolute top-0 left-0 origin-top-left" style:transform="translate({view.x}px, {view.y}px) scale({view.k})">
				<svg class="pointer-events-none absolute overflow-visible" width="1" height="1" aria-hidden="true">
					{#each graph.links as l (l.to + l.in)}
						{#if socket(l.from, 'out', l.out) && socket(l.to, 'in', l.in)}
							<path d={curve(socket(l.from, 'out', l.out)!, socket(l.to, 'in', l.in)!)} fill="none" stroke="var(--color-ink-muted)" stroke-width="2" />
						{/if}
					{/each}
					{#if wire && socket(wire.from, 'out', wire.out)}<path d={curve(socket(wire.from, 'out', wire.out)!, wire)} fill="none" stroke="var(--color-accent)" stroke-width="2" />{/if}
				</svg>
				{#each graph.nodes as n (n.id)}
					<div
						role="group"
						aria-label={nodeDef(n.type).label}
						class="absolute rounded-md border bg-surface text-xs {picked === n.id ? 'z-10 border-accent' : 'border-border'}"
						style:left="{at(n).x}px"
						style:top="{at(n).y}px"
						style:width="{WIDTH}px"
						style:height="{layout.get(n.id)!.height}px"
					>
						<button
							type="button"
							class="flex w-full cursor-grab items-center rounded-t-md bg-surface-raised px-2.5 text-left font-medium text-ink"
							style:height="{ROW}px"
							onpointerdown={(e) => {
								e.stopPropagation();
								area!.setPointerCapture(e.pointerId);
								picked = n.id;
								moving = { id: n.id, x: n.x, y: n.y, px: e.clientX, py: e.clientY, dx: 0, dy: 0 };
							}}
							onfocus={() => (picked = n.id)}
							onkeydown={(e) => (e.key === 'Delete' || e.key === 'x') && removePicked()}>{nodeDef(n.type).label}</button
						>
						{#each nodeDef(n.type).outputs as s (s.key)}
							<button type="button" aria-label="Saída {s.label} de {nodeDef(n.type).label}" class="relative flex w-full items-center justify-end pr-3 text-ink-muted hover:text-ink" style:height="{ROW}px" onpointerdown={(e) => startWire(e, n.id, s.key)}>
								{s.label}{@render socketDot(s, '-right-[5px]')}
							</button>
						{/each}
						<!-- Campos não movem nem dão zoom -->
						<div role="presentation" onpointerdown={(e) => (e.target as Element).closest('input,select,button') && e.stopPropagation()}>
							{#each nodeDef(n.type).props as p (p.key)}
								<div class="flex items-center gap-1 px-2" style:height="{p.type === 'ramp' ? ROW * ((n.values[p.key] as RampStop[]).length + 2) : ROW}px">
									{#if p.type === 'select'}
										<select aria-label={p.label} value={String(n.values[p.key])} onchange={(e) => set(n.id, p.key, e.currentTarget.value)} class="field h-full min-h-0 px-1">{#each p.options ?? [] as opt (opt.value)}<option value={opt.value}>{opt.label}</option>{/each}</select>
									{:else if p.type === 'image'}
										<select aria-label={p.label} value={String(n.values[p.key])} onchange={(e) => set(n.id, p.key, e.currentTarget.value)} class="field h-full min-h-0 px-1"><option value="">Nenhuma</option>{#each ed.doc.images as im (im.id)}<option value={im.id}>{im.name}</option>{/each}</select>
										<button type="button" class="icon-btn h-full" aria-label="Abrir imagem" onclick={() => { picked = n.id; fileInput?.click(); }}><ImagePlus class="h-4 w-4" /></button>
									{:else if p.type === 'number'}
										<NumberField label={p.label} step={0.05} value={Number(n.values[p.key])} onchange={(v) => set(n.id, p.key, v)} />
									{:else if p.type === 'color'}
										<input type="color" aria-label={p.label} value={String(n.values[p.key])} oninput={(e) => set(n.id, p.key, e.currentTarget.value)} class="h-full w-full bg-transparent" />
									{:else if p.type === 'bool'}
										<label class="check-row min-h-0"><input type="checkbox" checked={Boolean(n.values[p.key])} onchange={(e) => set(n.id, p.key, e.currentTarget.checked)} />{p.label}</label>
									{:else}
										<div class="w-full">
											<div class="rounded-sm" style="height: {ROW - 6}px; background: linear-gradient(90deg, {[...(n.values[p.key] as RampStop[])].sort((a, b) => a.at - b.at).map((s) => s.color + ' ' + s.at * 100 + '%').join(', ')})"></div>
											{#each n.values[p.key] as RampStop[] as stop, i (i)}
												<div class="flex items-center gap-1" style:height="{ROW}px">
													<input type="color" aria-label="Cor {i + 1}" value={stop.color} oninput={(e) => set(n.id, p.key, (n.values[p.key] as RampStop[]).map((s, k) => (k === i ? { ...s, color: e.currentTarget.value } : s)))} class="h-5 w-8 shrink-0 bg-transparent coarse:h-11 coarse:w-11" />
													<input type="range" aria-label="Posição {i + 1}" min="0" max="1" step="0.01" value={stop.at} oninput={(e) => set(n.id, p.key, (n.values[p.key] as RampStop[]).map((s, k) => (k === i ? { ...s, at: Number(e.currentTarget.value) } : s)))} class="min-w-0 flex-1 accent-accent coarse:h-11" />
													<button type="button" class="icon-btn h-5 w-5 coarse:h-11 coarse:w-11" aria-label="Remover cor {i + 1}" disabled={(n.values[p.key] as RampStop[]).length < 3} onclick={() => set(n.id, p.key, (n.values[p.key] as RampStop[]).filter((_, k) => k !== i))}><X class="h-3 w-3" /></button>
												</div>
											{/each}
											<button type="button" class="w-full text-center text-accent" style:height="{ROW}px" onclick={() => set(n.id, p.key, [...(n.values[p.key] as RampStop[]), { at: 0.5, color: '#808080' }])}>Adicionar cor</button>
										</div>
									{/if}
								</div>
							{/each}
							{#each nodeDef(n.type).inputs as s (s.key)}
								<div class="relative flex flex-wrap items-center" style:height="{layout.get(n.id)!.rows.find((r) => r.kind === 'in' && r.key === s.key)!.h}px">
									<button type="button" data-in={s.key} data-node={n.id} aria-label="Entrada {s.label} de {nodeDef(n.type).label}" class="relative flex shrink-0 items-center pl-3 text-left text-ink-muted hover:text-ink {s.default === undefined || linked(n.id, s.key) || s.type === 'vector' ? 'w-full' : 'w-[58%]'}" style:height="{ROW}px" onpointerdown={(e) => tapInput(e, n.id, s.key)}>
										{@render socketDot(s, '-left-[5px]')}<span class="truncate">{s.label}</span>
									</button>
									{#if s.default !== undefined && !linked(n.id, s.key)}
										{#if s.type === 'float'}
											<div class="w-[42%] pr-2"><NumberField bare label={s.label} step={s.step} min={s.min} max={s.max} value={Number(n.values[s.key])} onchange={(v) => set(n.id, s.key, v)} /></div>
										{:else if s.type === 'color'}
											<input type="color" aria-label={s.label} value={String(n.values[s.key])} oninput={(e) => set(n.id, s.key, e.currentTarget.value)} class="h-5 w-[38%] cursor-pointer bg-transparent coarse:h-11" />
										{:else if Array.isArray(n.values[s.key])}
											<div class="grid w-full grid-cols-3 gap-0.5 px-2" style:height="{ROW}px">
												{#each [0, 1, 2] as i (i)}<NumberField bare label="{s.label} {'XYZ'[i]}" value={Number((n.values[s.key] as number[])[i])} onchange={(v) => set(n.id, s.key, (n.values[s.key] as number[]).map((x, k) => (k === i ? v : x)) as [number, number, number])} />{/each}
											</div>
										{/if}
									{/if}
								</div>
							{/each}
						</div>
					</div>
				{/each}
			</div>
		</div>
	{:else}
		<div class="m-auto space-y-2 p-4 text-center">
			<p class="text-xs text-ink-muted">{ed.object?.kind === 'mesh' ? 'Este objeto ainda não tem material.' : 'Selecione uma malha para editar o material dela.'}</p>
			{#if ed.object?.kind === 'mesh'}<button type="button" class="btn btn-primary" onclick={() => ed.addMaterial()}>Novo material</button>{/if}
		</div>
	{/if}
</section>
