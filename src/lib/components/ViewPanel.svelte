<script lang="ts">
	import type { ExportFormat } from '$lib/core/domain/mode';
	import type { StudioState } from '$lib/state/studio.svelte';
	import DemoPicker from './DemoPicker.svelte';
	import RangeField from './RangeField.svelte';

	interface Props {
		studio: StudioState;
		onexport: (format: ExportFormat) => void;
		ondemo: (id: string) => void;
	}

	let { studio, onexport, ondemo }: Props = $props();

	const exportFormats: ExportFormat[] = ['glb', 'gltf', 'obj', 'stl', 'ply', 'splat'];
</script>

<div class="panel-stack">
	<section>
		<h2 class="hidden text-xs font-semibold text-ink wide:block">Cena e visualização</h2>
		<p class="mb-1 hidden text-xs text-ink-muted wide:block">Arraste modelos 3D, splats ou imagens direto para o viewport.</p>
		<RangeField label="Exposição" min={0.4} max={2.5} step={0.05} value={studio.exposure} oninput={(v) => studio.setExposure(v)} />
		{#if studio.stats.splats > 0}
			<RangeField
				label="Tam. do splat"
				min={0.01}
				max={0.15}
				step={0.005}
				value={studio.splatPointSize}
				display={studio.splatPointSize.toFixed(3)}
				oninput={(v) => studio.setSplatPointSize(v)}
			/>
			<RangeField
				label="Opacidade"
				min={0.1}
				max={1}
				step={0.05}
				value={studio.splatOpacity}
				display="{Math.round(studio.splatOpacity * 100)}%"
				oninput={(v) => studio.setSplatOpacity(v)}
			/>
		{/if}
	</section>

	<section class="space-y-1.5">
		<h3 class="text-xs font-medium text-ink-muted">Exportar</h3>
		<div class="grid grid-cols-3 gap-1.5">
			{#each exportFormats as fmt (fmt)}
				<button type="button" disabled={!studio.hasModel} onclick={() => onexport(fmt)} class="btn font-mono uppercase">.{fmt}</button>
			{/each}
		</div>
	</section>

	<section class="space-y-1.5">
		<h3 class="text-xs font-medium text-ink-muted">Modelos de demo</h3>
		<DemoPicker label="Demo" action="Abrir" onopen={ondemo} />
	</section>
</div>
