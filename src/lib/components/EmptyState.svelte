<script lang="ts">
	import { base } from '$app/paths';
	import { Sparkles, Upload } from '@lucide/svelte';
	import DemoPicker from './DemoPicker.svelte';

	interface Props {
		/** Fora do desktop, com o painel aberto, sobra pouco espaço: mostra só o essencial. */
		compact: boolean;
		hint: string;
		onopenfile: () => void;
		ongenerate: () => void;
		ondemo: (id: string) => void;
	}

	let { compact, hint, onopenfile, ongenerate, ondemo }: Props = $props();
</script>

{#if compact}
	<div class="m-auto px-4 text-center">
		<h2 class="text-sm font-semibold text-ink">Cena vazia</h2>
		<p class="mt-0.5 text-xs text-ink-muted">{hint}</p>
	</div>
{:else}
	<div class="pointer-events-auto m-auto w-full max-w-sm rounded-xl border border-border bg-surface/95 p-4 text-center rail:max-w-md rail:p-3 wide:max-w-md wide:p-5">
		<img src="{base}/logo.png" alt="" class="mx-auto mb-2 h-11 w-11 rounded-xl border border-border-subtle rail:hidden wide:h-14 wide:w-14" />
		<h2 class="text-base font-semibold tracking-tight text-ink">Cena vazia</h2>
		<p class="mx-auto mt-1 max-w-xs text-xs text-ink-muted rail:max-w-none">
			Abra um arquivo, escolha um demo ou gere um modelo 3D com IA no navegador.
		</p>
		<div class="mt-3 grid grid-cols-2 gap-2">
			<button type="button" onclick={onopenfile} class="btn">
				<Upload class="h-4 w-4" />
				Abrir arquivo
			</button>
			<button type="button" onclick={ongenerate} class="btn btn-primary">
				<Sparkles class="h-4 w-4" />
				Gerar com IA
			</button>
		</div>
		<div class="mt-3 border-t border-border-subtle pt-3">
			<DemoPicker label="Selecionar modelo de demo" action="Carregar" onopen={ondemo} />
		</div>
	</div>
{/if}
