<script lang="ts">
	import { base } from '$app/paths';
	import { FilePlus2, History, Sparkles, Upload } from '@lucide/svelte';
	import DemoPicker from './DemoPicker.svelte';

	interface Props {
		/** Fora do desktop, com o painel aberto, sobra pouco espaço: mostra só o essencial. */
		compact: boolean;
		hint: string;
		/** Trabalho da sessão anterior que não foi salvo. */
		recovery: { name: string; updatedAt: number } | null;
		onnew: () => void;
		onresume: () => void;
		onopenfile: () => void;
		ongenerate: () => void;
		ondemo: (id: string) => void;
	}

	let { compact, hint, recovery, onnew, onresume, onopenfile, ongenerate, ondemo }: Props = $props();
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
			Modele do zero, abra um arquivo ou gere um modelo 3D com IA no navegador.
		</p>
		{#if recovery}
			<button type="button" onclick={onresume} class="btn mt-3 w-full justify-start px-3 py-1.5 text-left">
				<History class="h-4 w-4 shrink-0 text-accent" />
				<span class="min-w-0 flex-1"><span class="block">Continuar de onde parou</span><span class="block truncate font-normal text-ink-muted">{recovery.name}, {new Date(recovery.updatedAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</span></span>
			</button>
		{/if}
		<button type="button" onclick={onnew} class="btn btn-primary mt-3 w-full">
			<FilePlus2 class="h-4 w-4" />
			Novo modelo
		</button>
		<div class="mt-2 grid grid-cols-2 gap-2">
			<button type="button" onclick={onopenfile} class="btn">
				<Upload class="h-4 w-4" />
				Abrir arquivo
			</button>
			<button type="button" onclick={ongenerate} class="btn">
				<Sparkles class="h-4 w-4" />
				Gerar com IA
			</button>
		</div>
		<div class="mt-3 border-t border-border-subtle pt-3">
			<DemoPicker label="Selecionar modelo de demo" action="Carregar" onopen={ondemo} />
		</div>
	</div>
{/if}
