<script lang="ts">
	import { Bone, Brush, Hammer, Move3d, Play, Scissors } from '@lucide/svelte';
	import type { PrimitiveKind, TransformMode } from '$lib/adapters/engine-three/three-webgpu-engine.adapter';
	import type { EditTool } from '$lib/core/domain/mode';
	import type { SculptBrushKind } from '$lib/core/geometry/mesh-ops';
	import type { RigPresetKind } from '$lib/core/geometry/rigging';
	import type { StudioState } from '$lib/state/studio.svelte';
	import RangeField from './RangeField.svelte';

	let { studio }: { studio: StudioState } = $props();

	const editTools: { id: EditTool; label: string; title: string; icon: typeof Move3d }[] = [
		{ id: 'transform', label: 'Objeto', title: 'Transform e primitivas', icon: Move3d },
		{ id: 'sculpt', label: 'Sculpt', title: 'Sculpt', icon: Hammer },
		{ id: 'boolean', label: 'Decimate', title: 'Decimate e normais', icon: Scissors },
		{ id: 'paint', label: 'Pintura', title: 'Pintura', icon: Brush },
		{ id: 'rig', label: 'Rigging', title: 'Rigging e pesos', icon: Bone }
	];
	const primitives: { id: PrimitiveKind; label: string }[] = [
		{ id: 'cube', label: 'Cubo' },
		{ id: 'sphere', label: 'Esfera' },
		{ id: 'cylinder', label: 'Cilindro' },
		{ id: 'torus', label: 'Torus' },
		{ id: 'plane', label: 'Plano' }
	];
	const transforms: { id: TransformMode; label: string }[] = [
		{ id: 'translate', label: 'Mover' },
		{ id: 'rotate', label: 'Girar' },
		{ id: 'scale', label: 'Escalar' }
	];
	const brushes: { id: SculptBrushKind; label: string }[] = [
		{ id: 'inflate', label: 'Inflar' },
		{ id: 'smooth', label: 'Suavizar' },
		{ id: 'flatten', label: 'Achatar' },
		{ id: 'pinch', label: 'Pinçar' }
	];
	const rigPresets: { id: RigPresetKind; label: string }[] = [
		{ id: 'humanoid', label: 'Humanoide' },
		{ id: 'arm', label: 'Braço' },
		{ id: 'quadruped', label: 'Quadrúpede' }
	];

	const selectedBone = $derived(studio.bones[studio.selectedBoneIndex]);
</script>

<div class="space-y-3">
	<div class="grid grid-cols-5 gap-1" role="group" aria-label="Ferramentas de edição">
		{#each editTools as tool (tool.id)}
			<button
				type="button"
				title={tool.title}
				aria-pressed={studio.editTool === tool.id}
				onclick={() => studio.setEditTool(tool.id)}
				class="flex min-h-12 min-w-0 flex-col items-center justify-center gap-1 rounded-md border text-[11px] leading-none font-medium {studio.editTool ===
				tool.id
					? 'btn-on'
					: 'border-border-subtle bg-canvas text-ink-muted hover:text-ink'}"
			>
				<tool.icon class="h-4 w-4" />
				{tool.label}
			</button>
		{/each}
	</div>

	{#if studio.editTool === 'transform'}
		<div class="panel-stack">
			<section class="space-y-1.5">
				<h3 class="text-xs font-medium text-ink-muted">Transformar com o gizmo</h3>
				<div class="grid grid-cols-3 gap-1.5">
					{#each transforms as t (t.id)}
						<button
							type="button"
							aria-pressed={studio.transformActive && studio.transformMode === t.id}
							onclick={() => studio.setTransformMode(t.id)}
							class="btn {studio.transformActive && studio.transformMode === t.id ? 'btn-on' : ''}"
						>
							{t.label}
						</button>
					{/each}
				</div>
				<button type="button" onclick={() => studio.toggleTransformGizmo()} class="btn w-full">
					{studio.transformActive ? 'Ocultar gizmo' : 'Mostrar gizmo'}
				</button>
			</section>
			<section class="space-y-1.5">
				<h3 class="text-xs font-medium text-ink-muted">Criar primitiva 3D</h3>
				<div class="grid grid-cols-3 gap-1.5">
					{#each primitives as p (p.id)}
						<button type="button" onclick={() => studio.spawnPrimitive(p.id)} class="btn">{p.label}</button>
					{/each}
				</div>
			</section>
		</div>
	{:else if studio.editTool === 'sculpt'}
		<div class="panel-stack">
			<div class="grid grid-cols-4 gap-1.5 wide:grid-cols-2" role="group" aria-label="Pincéis de sculpt">
				{#each brushes as b (b.id)}
					<button
						type="button"
						aria-pressed={studio.sculptBrush === b.id}
						onclick={() => (studio.sculptBrush = b.id)}
						class="btn px-1 {studio.sculptBrush === b.id ? 'btn-on' : ''}"
					>
						{b.label}
					</button>
				{/each}
			</div>
			<div>
				<RangeField label="Raio" min={0.1} max={2} step={0.05} bind:value={studio.sculptRadius} />
				<RangeField label="Força" min={0.1} max={1.5} step={0.05} bind:value={studio.sculptStrength} />
			</div>
		</div>
	{:else if studio.editTool === 'boolean'}
		<div class="space-y-1.5">
			<RangeField label="Redução" min={0.1} max={0.8} step={0.05} bind:value={studio.decimateRatio} display="{Math.round(studio.decimateRatio * 100)}%" />
			<div class="grid grid-cols-2 gap-1.5">
				<button type="button" onclick={() => void studio.decimate()} class="btn btn-primary">Aplicar Decimate</button>
				<button type="button" onclick={() => studio.recalculateNormals()} class="btn">Recalcular normais</button>
			</div>
		</div>
	{:else if studio.editTool === 'paint'}
		<div>
			<label class="flex min-h-11 items-center justify-between gap-2 text-xs text-ink-muted">
				Cor do pincel
				<input type="color" bind:value={studio.paintColor} class="h-8 w-16 cursor-pointer rounded border border-border bg-transparent coarse:h-11" />
			</label>
			<RangeField label="Raio" min={0.1} max={2} step={0.05} bind:value={studio.paintRadius} />
			<RangeField label="Opacidade" min={0.1} max={1} step={0.05} bind:value={studio.paintOpacity} display="{Math.round(studio.paintOpacity * 100)}%" />
		</div>
	{:else}
		<div class="panel-stack">
			<section class="space-y-1.5">
				<h3 class="text-xs font-medium text-ink-muted">Esqueleto automático</h3>
				<div class="grid grid-cols-3 gap-1.5">
					{#each rigPresets as p (p.id)}
						<button
							type="button"
							aria-pressed={studio.rigPreset === p.id}
							onclick={() => (studio.rigPreset = p.id)}
							class="btn px-1 {studio.rigPreset === p.id ? 'btn-on' : ''}"
						>
							{p.label}
						</button>
					{/each}
				</div>
				<button type="button" onclick={() => void studio.applyRig()} class="btn btn-primary w-full">Criar Esqueleto e Auto-Skin</button>
			</section>

			{#if studio.bones.length > 0}
				<section class="space-y-1.5">
					<div class="grid grid-cols-2 gap-1.5">
						<button type="button" aria-pressed={studio.showWeightHeatmap} onclick={() => studio.toggleHeatmap()} class="btn {studio.showWeightHeatmap ? 'btn-on' : ''}">
							Heatmap Pesos
						</button>
						<button type="button" aria-pressed={studio.demoWave} onclick={() => studio.toggleDemoWave()} class="btn {studio.demoWave ? 'btn-on' : ''}">
							<Play class="h-3.5 w-3.5" />
							Animar
						</button>
					</div>
					<select
						aria-label="Osso"
						value={studio.selectedBoneIndex}
						onchange={(e) => studio.selectBone(Number(e.currentTarget.value))}
						class="field"
					>
						{#each studio.bones as b (b.index)}
							<option value={b.index}>{b.name}</option>
						{/each}
					</select>
					{#if selectedBone}
						<div>
							<RangeField label="Rotação X" min={-1.6} max={1.6} step={0.05} value={selectedBone.rotation[0]} oninput={(v) => studio.setBoneRotationAxis(0, v)} />
							<RangeField label="Rotação Z" min={-1.6} max={1.6} step={0.05} value={selectedBone.rotation[2]} oninput={(v) => studio.setBoneRotationAxis(2, v)} />
						</div>
					{/if}
				</section>
			{/if}
		</div>
	{/if}
</div>
