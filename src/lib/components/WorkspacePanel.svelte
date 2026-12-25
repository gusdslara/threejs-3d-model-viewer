<script lang="ts" module>
	export type PanelSnap = 'collapsed' | 'half' | 'full';
</script>

<script lang="ts">
	import { ChevronUp } from '@lucide/svelte';
	import type { Snippet } from 'svelte';

	interface Props {
		title: string;
		snap: PanelSnap;
		/** Teclado virtual aberto: o painel ocupa toda a área livre. */
		fill: boolean;
		children: Snippet;
	}

	let { title, snap = $bindable(), fill, children }: Props = $props();

	const TAP_SLOP = 6;
	const FLICK = 0.45; // px/ms

	let panelEl: HTMLElement | undefined = $state();
	let dragHeight = $state<number | null>(null);
	let drag: { y: number; height: number; area: number; lastY: number; lastT: number; speed: number } | null = null;
	let suppressClick = false;

	function toggle() {
		if (suppressClick) {
			suppressClick = false;
			return;
		}
		snap = snap === 'collapsed' ? 'half' : 'collapsed';
	}

	function onDown(e: PointerEvent) {
		if (!panelEl?.parentElement || !e.isPrimary || e.button !== 0) return;
		suppressClick = false;
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		const height = panelEl.offsetHeight;
		const areaTop = panelEl.parentElement.querySelector('main')?.getBoundingClientRect().top ?? 0;
		const area = panelEl.getBoundingClientRect().bottom - areaTop;
		drag = { y: e.clientY, height, area, lastY: e.clientY, lastT: e.timeStamp, speed: 0 };
	}

	function onMove(e: PointerEvent) {
		if (!drag) return;
		const delta = drag.y - e.clientY;
		if (dragHeight === null && Math.abs(delta) < TAP_SLOP) return;
		const dt = Math.max(e.timeStamp - drag.lastT, 1);
		drag.speed = (drag.lastY - e.clientY) / dt;
		drag.lastY = e.clientY;
		drag.lastT = e.timeStamp;
		dragHeight = Math.min(Math.max(drag.height + delta, 44), drag.area * 0.9);
	}

	function onUp(e: PointerEvent) {
		if (drag && dragHeight !== null) {
			const order: PanelSnap[] = ['collapsed', 'half', 'full'];
			const ratio = dragHeight / drag.area;
			if (Math.abs(drag.speed) > FLICK && e.timeStamp - drag.lastT < 80) {
				const next = order.indexOf(snap) + (drag.speed > 0 ? 1 : -1);
				snap = order[Math.min(Math.max(next, 0), 2)] ?? snap;
			} else {
				snap = ratio < 0.27 ? 'collapsed' : ratio < 0.68 ? 'half' : 'full';
			}
			suppressClick = e.type === 'pointerup';
		}
		drag = null;
		dragHeight = null;
	}
</script>

<!-- No retrato o painel flutua sobre a base da área 3D; nos demais layouts é uma coluna que some ao recolher. -->
<aside
	bind:this={panelEl}
	aria-label={title}
	data-snap={snap}
	style:height={dragHeight === null ? null : `${dragHeight}px`}
	class="flex min-h-0 flex-col bg-surface
		sheet:z-20 sheet:self-end sheet:rounded-t-xl sheet:border-t sheet:border-border sheet:[grid-area:main]
		{dragHeight === null ? 'sheet:transition-[height] sheet:duration-200 sheet:ease-out motion-reduce:transition-none' : ''}
		{fill ? 'sheet:h-full' : snap === 'collapsed' ? 'sheet:h-11' : snap === 'half' ? 'sheet:h-[48%] sheet:md:h-[38%]' : 'sheet:h-[88%] sheet:md:h-[72%]'}
		rail:w-[min(19rem,44vw)] rail:border-l rail:border-border rail:[grid-area:panel]
		wide:w-84 wide:border-l wide:border-border wide:[grid-area:panel]
		{snap === 'collapsed' ? 'rail:hidden wide:hidden' : ''}"
>
	<button
		type="button"
		aria-expanded={snap !== 'collapsed'}
		aria-label={snap === 'collapsed' ? 'Abrir painel' : 'Recolher painel'}
		onclick={toggle}
		onpointerdown={onDown}
		onpointermove={onMove}
		onpointerup={onUp}
		onpointercancel={onUp}
		class="relative hidden h-11 shrink-0 touch-none items-center justify-between px-4 pt-1.5 text-xs font-semibold text-ink select-none sheet:flex"
	>
		<span aria-hidden="true" class="absolute top-1.5 left-1/2 h-1 w-9 -translate-x-1/2 rounded-full bg-ink-dim/60"></span>
		<span class="truncate">{title}</span>
		<ChevronUp class="h-4 w-4 shrink-0 text-ink-muted transition-transform motion-reduce:transition-none {snap === 'collapsed' ? '' : 'rotate-180'}" />
	</button>
	<div
		inert={snap === 'collapsed' && dragHeight === null}
		class="min-h-0 flex-1 touch-pan-y overflow-x-hidden overflow-y-auto overscroll-contain px-3 pt-1 pb-4 rail:pt-3 wide:p-3.5"
	>
		{@render children()}
	</div>
</aside>
