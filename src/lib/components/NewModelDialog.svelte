<script lang="ts">
	import { Box, FlipHorizontal2, ImagePlus, PenTool, PersonStanding, Shell, Sparkles, SquareDashed } from '@lucide/svelte';
	import type { StartKind } from '$lib/state/editor.svelte';
	import Dialog from './Dialog.svelte';

	interface Props {
		/** Nome da cena com mudanças não salvas, se houver. */
		keeping: string | null;
		onpick: (kind: StartKind) => void;
		ongenerate: () => void;
		onclose: () => void;
	}

	let { keeping, onpick, ongenerate, onclose }: Props = $props();

	const options: { kind: StartKind | 'ai'; label: string; text: string; icon: typeof Box }[] = [
		{ kind: 'guide', label: 'Sobre uma imagem', text: 'Foto ou desenho de fundo para contornar', icon: ImagePlus },
		{ kind: 'draw', label: 'Desenhar forma', text: 'Contorno que vira sólido, tubo ou peça torneada', icon: PenTool },
		{ kind: 'cube', label: 'Cubo', text: 'O começo clássico da modelagem', icon: Box },
		{ kind: 'symmetric', label: 'Simétrico', text: 'Modele um lado, o outro acompanha', icon: FlipHorizontal2 },
		{ kind: 'sculpt', label: 'Esculpir', text: 'Bola de argila, com simetria ligada', icon: Shell },
		{ kind: 'mannequin', label: 'Boneco base', text: 'Corpo em pose T para esculpir e animar', icon: PersonStanding },
		{ kind: 'empty', label: 'Cena vazia', text: 'Só a grade', icon: SquareDashed },
		{ kind: 'ai', label: 'Gerar com IA', text: 'De um texto ou de uma imagem', icon: Sparkles }
	];
</script>

<Dialog title="Novo modelo" wide {onclose}>
	{#if keeping}
		<p class="mb-3 rounded-md border border-border-subtle bg-canvas px-3 py-2 text-xs text-ink-muted">"{keeping}" tem mudanças não salvas e vai para a Biblioteca antes.</p>
	{/if}
	<ul class="grid grid-cols-2 gap-2 sm:grid-cols-4">
		{#each options as o (o.kind)}
			<li class="flex">
				<button
					type="button"
					onclick={() => {
						onclose();
						if (o.kind === 'ai') ongenerate();
						else onpick(o.kind);
					}}
					class="flex w-full flex-col items-start gap-1.5 rounded-lg border border-border bg-surface-raised p-3 text-left hover:border-accent active:border-accent"
				>
					<o.icon class="h-6 w-6 text-accent" strokeWidth={1.5} />
					<span class="text-sm font-medium text-ink">{o.label}</span>
					<span class="text-xs leading-snug text-ink-muted">{o.text}</span>
				</button>
			</li>
		{/each}
	</ul>
</Dialog>
