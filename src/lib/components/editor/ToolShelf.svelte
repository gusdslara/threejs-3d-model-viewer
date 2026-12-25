<script lang="ts">
	import { ArrowUpFromLine, Axis3d, Brush, Copy, Crosshair, FlipHorizontal2, Magnet, Minimize2, MousePointer2, Move3d, PenTool, Rotate3d, Rows3, Scale3d, Slice, Spline, SquareDashed, SquareRoundCorner, SquareStack, Trash2, Contrast, Target } from '@lucide/svelte';
	import type { EditorState, Tool } from '$lib/state/editor.svelte';

	let { ed }: { ed: EditorState } = $props();

	const mesh = $derived(ed.mode === 'edit' && ed.object?.kind === 'mesh');
	const bones = $derived(ed.mode === 'edit' && ed.object?.kind === 'armature');
	interface Item {
		label: string;
		icon: typeof Brush;
		on?: boolean;
		run: () => void;
	}
	const tool = (id: Tool, label: string, icon: typeof Brush): Item => ({ label, icon, on: ed.tool === id, run: () => ed.set('tool', id) });
	const op = (id: string, label: string, icon: typeof Brush): Item => ({ label, icon, run: () => ed.runOperator(id) });

	const items = $derived.by((): Item[] => {
		if (ed.isBrush) return [
			{ label: 'Pincel', icon: Brush, on: ed.brushOn, run: () => (ed.brushOn = true) },
			{ label: 'Girar câmera', icon: Rotate3d, on: !ed.brushOn, run: () => (ed.brushOn = false) },
			...(ed.mode === 'sculpt' ? [{ label: 'Inverter pincel (Ctrl)', icon: Contrast, on: ed.brushInvert, run: () => (ed.brushInvert = !ed.brushInvert) }] : []),
			...(ed.mode === 'weight' ? [] : [{ label: 'Simetria em X', icon: FlipHorizontal2, on: ed.symmetry[0], run: () => (ed.symmetry = [!ed.symmetry[0], ed.symmetry[1], ed.symmetry[2]]) }])
		];
		return [
			tool('select', 'Selecionar (W)', MousePointer2),
			...(ed.mode === 'object' || mesh ? [{ label: 'Somar à seleção (Shift)', icon: SquareStack, on: ed.multi, run: () => (ed.multi = !ed.multi) }, tool('draw', 'Desenhar forma (D)', PenTool)] : []),
			...(ed.mode === 'object' || mesh ? [tool('box', 'Seleção em caixa (B)', SquareDashed)] : []),
			tool('move', 'Mover (G)', Move3d),
			tool('rotate', 'Girar (R)', Rotate3d),
			tool('scale', 'Escalar (S)', Scale3d),
			...(mesh ? [
				op('extrude', 'Extrudar (E)', ArrowUpFromLine), op('inset', 'Inset (I)', Minimize2), op('bevel', 'Bevel (Ctrl B)', SquareRoundCorner),
				op('loop-cut', 'Loop Cut (Ctrl R)', Rows3), tool('knife', 'Faca (K)', Slice),
				{ label: 'Edição proporcional (O)', icon: Target, on: ed.proportional, run: () => (ed.proportional = !ed.proportional) }
			] : []),
			...(bones ? [{ label: 'Extrudar osso (E)', icon: Spline, run: () => ed.extrudeBone() }, { label: 'Apagar osso (X)', icon: Trash2, run: () => ed.deleteBone() }] : []),
			...(ed.mode === 'object' ? [{ label: 'Duplicar (Shift D)', icon: Copy, run: () => ed.duplicate() }, { label: 'Apagar (X)', icon: Trash2, run: () => ed.deleteSelected() }] : []),
			{ label: 'Ímã: encaixar em passos', icon: Magnet, on: ed.snap, run: () => ed.set('snap', !ed.snap) },
			...(ed.mode === 'object' || mesh ? [tool('cursor', 'Cursor 3D', Crosshair)] : []),
			...(ed.mode === 'pose' ? [{ label: 'Inserir keyframe (I)', icon: Axis3d, run: () => ed.keySelected() }] : [])
		];
	});
</script>

<div role="toolbar" aria-label="Ferramentas" aria-orientation="vertical" data-scroll class="pointer-events-auto flex max-h-full min-h-0 w-fit touch-pan-y flex-col overflow-y-auto overscroll-contain rounded-lg border border-border bg-surface/95 [scrollbar-width:none]">
	{#each items as item (item.label)}
		<button type="button" aria-label={item.label} title={item.label} aria-pressed={item.on} onclick={item.run} class="icon-btn {item.on ? 'bg-accent/20 text-accent' : ''}">
			<item.icon class="h-4 w-4" />
		</button>
	{/each}
</div>
