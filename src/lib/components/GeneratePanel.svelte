<script lang="ts">
	import { ChevronDown, Image as ImageIcon, Move3d, Sparkles } from '@lucide/svelte';
	import { AI_MODEL_CATALOG, modelsForOutput, type GenerateOutput } from '$lib/core/domain/generation';
	import { formatBytesHuman } from '$lib/core/domain/model-cache';
	import type { StudioState } from '$lib/state/studio.svelte';
	import RangeField from './RangeField.svelte';

	interface Props {
		studio: StudioState;
		inputType: 'image' | 'text';
		/** No desktop há altura de sobra: as escolhas de modelo já abrem expandidas. */
		expanded: boolean;
		/** `showsModel`: ao terminar bem, o resultado é um modelo 3D na cena. */
		onjob: (run: () => Promise<void>, showsModel: boolean) => void;
	}

	let { studio, inputType = $bindable(), expanded, onjob }: Props = $props();

	let prompt = $state('');
	let imageInputEl: HTMLInputElement | undefined = $state();

	// O SD-Turbo precisa de mais memória do que a aba de um celular pode usar
	const textModels = $derived(
		AI_MODEL_CATALOG.filter(
			(m) => m.task === 'text-to-image' && !(studio.capabilities?.mobile && m.estimatedMb > 1000)
		)
	);
	const imageModels = $derived(modelsForOutput(studio.output));
	const activeImageModel = $derived(imageModels.find((m) => m.id === studio.imageModelId));
	const activeTextModel = $derived(textModels.find((m) => m.id === studio.textModelId));
	const secondImageUrl = $derived(studio.cutoutUrl ?? studio.lastDepthPreviewUrl);
	const inputTabs = [
		{ id: 'text', label: 'Texto' },
		{ id: 'image', label: 'Imagem' }
	] as const;
	const outputs: { id: GenerateOutput; label: string; hint: string }[] = [
		{ id: 'mesh', label: 'Objeto 3D', hint: 'Malha editável, exporta em GLB, OBJ e STL.' },
		{ id: 'scene', label: 'Cena', hint: 'Relevo em perspectiva de uma paisagem ou ambiente.' },
		{ id: 'splat', label: 'Splats', hint: 'Nuvem de pontos coloridos, exporta em .splat e .ply.' }
	];
	const sizeLabel = (mb: number): string => (mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${mb} MB`);

	function handleImagePick(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (file) studio.setSourceImage(file, file.name.replace(/\.[^.]+$/, ''));
		input.value = '';
	}
</script>

{#snippet modelSummary(label: string, name: string | undefined, mb: number | undefined)}
	<summary class="flex min-h-9 list-none items-center gap-2 text-xs text-ink-muted coarse:min-h-11 [&::-webkit-details-marker]:hidden">
		<span class="shrink-0">{label}</span>
		<span class="min-w-0 flex-1 truncate text-right font-medium text-ink group-open:invisible">{name}{mb ? ` (${sizeLabel(mb)})` : ''}</span>
		<ChevronDown class="h-4 w-4 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
	</summary>
{/snippet}

<input bind:this={imageInputEl} type="file" accept="image/*" class="hidden" onchange={handleImagePick} />

<div class="panel-stack">
	<section class="space-y-2">
		<div class="hidden wide:block">
			<h2 class="text-sm font-semibold text-ink">Gerar com IA local</h2>
			<p class="mt-0.5 text-xs text-ink-muted">Tudo roda no seu navegador. O modelo é baixado na primeira vez e fica guardado.</p>
		</div>
		<div class="grid grid-cols-2 rounded-lg border border-border-subtle bg-canvas" role="group" aria-label="Gerar a partir de">
			{#each inputTabs as tab (tab.id)}
				<button
					type="button"
					aria-pressed={inputType === tab.id}
					onclick={() => (inputType = tab.id)}
					class="min-h-9 rounded-md text-xs font-medium coarse:min-h-11 {inputType === tab.id ? 'bg-surface-raised text-ink' : 'text-ink-muted hover:text-ink'}"
				>
					{tab.label}
				</button>
			{/each}
		</div>
		<div class="grid grid-cols-3 gap-1.5" role="group" aria-label="O que criar">
			{#each outputs as out (out.id)}
				<button
					type="button"
					aria-pressed={studio.output === out.id}
					onclick={() => studio.setOutput(out.id)}
					class="btn px-1 {studio.output === out.id ? 'btn-on' : ''}"
				>
					{out.label}
				</button>
			{/each}
		</div>
		<p class="text-xs text-ink-muted">{outputs.find((o) => o.id === studio.output)?.hint}</p>
		{#if studio.canAddToScene}
			<label class="check-row"><input type="checkbox" bind:checked={studio.addToScene} />Somar à cena do editor (desmarcado, substitui)</label>
		{/if}
	</section>

	{#if inputType === 'text'}
		<section class="space-y-1.5">
			<label class="block space-y-1">
				<span class="text-xs font-medium text-ink">Descrição</span>
				<textarea bind:value={prompt} rows="2" placeholder="Ex.: um dragão verde de brinquedo" class="field block resize-none py-2 placeholder:text-ink-dim wide:min-h-20"></textarea>
			</label>
			<label class="check-row">
				<input type="checkbox" bind:checked={studio.translatePrompt} />
				Traduzir do português (os modelos só entendem inglês)
			</label>
			<details open={expanded} class="group">
				{@render modelSummary('Modelo de imagem', activeTextModel?.name, activeTextModel?.estimatedMb)}
				<div class="space-y-1.5 pb-1.5">
					<select bind:value={studio.textModelId} aria-label="Modelo de imagem" class="field">
						{#each textModels as model (model.id)}
							<option value={model.id}>{model.name} ({sizeLabel(model.estimatedMb)})</option>
						{/each}
					</select>
					{#if activeTextModel}
						<p class="text-xs text-ink-muted">
							{activeTextModel.description} <strong class="font-medium text-ink">Ideal para:</strong>
							{activeTextModel.bestFor}
						</p>
					{/if}
				</div>
			</details>
			<button
				type="button"
				onclick={() => onjob(() => studio.generateImageFromPrompt(prompt, true), true)}
				disabled={studio.isLoading || !prompt.trim()}
				class="btn btn-primary min-h-11 w-full text-sm"
			>
				<Sparkles class="h-4 w-4" />
				Gerar imagem e 3D
			</button>
			<button
				type="button"
				onclick={() => onjob(() => studio.generateImageFromPrompt(prompt, false), false)}
				disabled={studio.isLoading || !prompt.trim()}
				class="btn min-h-11 w-full"
			>
				<ImageIcon class="h-4 w-4" />
				Gerar só a imagem
			</button>
		</section>
	{/if}

	{#if studio.sourceImageUrl}
		<section class="space-y-1.5">
			<div class="grid gap-2 {secondImageUrl ? 'grid-cols-2' : ''}">
				<figure class="space-y-1">
					<img src={studio.sourceImageUrl} alt="Imagem de origem" class="h-28 w-full rounded-lg border border-border bg-canvas object-contain wide:h-auto wide:aspect-square" />
					<figcaption class="text-xs text-ink-muted">Imagem</figcaption>
				</figure>
				{#if secondImageUrl}
					<figure class="space-y-1">
						<img
							src={secondImageUrl}
							alt={studio.cutoutUrl ? 'Objeto recortado' : 'Mapa de profundidade'}
							class="h-28 w-full rounded-lg border border-border bg-canvas object-contain wide:h-auto wide:aspect-square"
						/>
						<figcaption class="text-xs text-ink-muted">{studio.cutoutUrl ? 'Recorte usado no 3D' : 'Profundidade'}</figcaption>
					</figure>
				{/if}
			</div>
			{#if studio.lastAiSummary}
				<p class="text-xs text-ink-muted">{studio.lastAiSummary}</p>
			{/if}
			{#if studio.lastPromptUsed}
				<p class="text-xs break-words text-ink-muted">Texto usado: {studio.lastPromptUsed}</p>
				{#if studio.translatePrompt}
					<p class="text-xs text-ink-muted">Tradução errada? Desmarque a tradução e escreva em inglês.</p>
				{/if}
			{/if}
			<div class="grid grid-cols-2 gap-1.5">
				<button type="button" onclick={() => imageInputEl?.click()} class="btn">Trocar imagem</button>
				<a href={studio.sourceImageUrl} download="{studio.sourceName || 'imagem'}.png" class="btn">Baixar imagem</a>
			</div>
		</section>
	{:else if inputType === 'image'}
		<button
			type="button"
			onclick={() => imageInputEl?.click()}
			class="flex min-h-20 w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-canvas px-3 text-xs text-ink-muted hover:border-accent/60 hover:text-ink"
		>
			<ImageIcon class="h-5 w-5" />
			Escolher imagem ou arrastar para a cena
		</button>
	{/if}

	<section class="space-y-1.5 border-t border-border-subtle pt-2">
		<details open={expanded} class="group">
			{@render modelSummary('Modelo de 3D', activeImageModel?.name, activeImageModel?.estimatedMb)}
			<div class="space-y-1.5 pb-1.5">
				<select bind:value={studio.imageModelId} aria-label="Modelo de 3D" class="field">
					{#each imageModels as model (model.id)}
						<option value={model.id}>{model.name} ({sizeLabel(model.estimatedMb)})</option>
					{/each}
				</select>
				{#if activeImageModel}
					<p class="text-xs text-ink-muted">
						{activeImageModel.description} <strong class="font-medium text-ink">Ideal para:</strong>
						{activeImageModel.bestFor}
						{#if activeImageModel.nonCommercial}<span class="text-warn"> Uso não comercial.</span>{/if}
					</p>
				{/if}
				{#if activeImageModel?.task === 'image-to-3d'}
					<label class="block space-y-1">
						<span class="text-xs font-medium text-ink">Detalhe da malha</span>
						<select bind:value={studio.meshResolution} class="field">
							<option value={96}>Rápido (96)</option>
							<option value={128}>Normal (128)</option>
							<option value={192}>Alto (192)</option>
							<option value={256}>Máximo (256)</option>
						</select>
					</label>
					<label class="check-row">
						<input type="checkbox" bind:checked={studio.removeBackground} />
						Remover o fundo (RMBG-1.4, 45 MB, uso não comercial)
					</label>
				{:else}
					<div>
						<RangeField label="Profundidade" min={0.2} max={2.5} step={0.05} bind:value={studio.depthScale} />
						<RangeField label="Corte de borda" min={0.05} max={0.6} step={0.01} bind:value={studio.edgeThreshold} />
					</div>
					<label class="check-row">
						<input type="checkbox" bind:checked={studio.depthInvert} />
						Inverter profundidade
					</label>
				{/if}
			</div>
		</details>
		<button
			type="button"
			onclick={() => onjob(() => studio.generate3dFromSource(), true)}
			disabled={studio.isLoading || !studio.sourceImage}
			class="btn min-h-11 w-full text-sm {inputType === 'image' ? 'btn-primary' : ''}"
		>
			<Move3d class="h-4 w-4" />
			Gerar 3D desta imagem
		</button>
	</section>

	<section class="border-t border-border-subtle pt-1 text-xs text-ink-muted">
		<label class="check-row">
			<input type="checkbox" bind:checked={studio.preferWebGpuAi} />
			Usar a GPU quando possível
		</label>
		{#if studio.capabilities && !studio.capabilities.webgpu}
			<p class="pb-1.5">WebGPU não está disponível aqui: a IA usa a CPU e pode levar alguns minutos.</p>
		{/if}
		<div class="flex items-center justify-between gap-2">
			<span>Guardado neste navegador: {formatBytesHuman(studio.storageUsageBytes)}</span>
			<button type="button" onclick={() => void studio.clearDownloadedModels()} disabled={studio.isLoading} class="btn shrink-0">Apagar modelos</button>
		</div>
	</section>
</div>
