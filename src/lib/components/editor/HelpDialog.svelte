<script lang="ts">
	import { MediaQuery } from 'svelte/reactivity';
	import Dialog from '../Dialog.svelte';

	let { onclose }: { onclose: () => void } = $props();

	const coarse = new MediaQuery('(pointer: coarse)');
	let touch = $state(coarse.current);

	const gestures: { title: string; rows: [string, string][] }[] = [
		{ title: 'Câmera', rows: [['Girar', 'Um dedo'], ['Aproximar e deslizar', 'Dois dedos'], ['Vistas alinhadas', 'Frente, Lado e Topo, à direita'], ['Deslizar com um dedo', 'Cadeado, à direita']] },
		{ title: 'Selecionar', rows: [['Selecionar', 'Toque'], ['Somar à seleção', 'Botão de quadrados empilhados'], ['Menu de ações', 'Segurar o dedo'], ['Entrar na edição', 'Dois toques no objeto'], ['Laço de arestas', 'Dois toques na malha']] },
		{ title: 'Editar', rows: [['Desfazer', 'Toque com dois dedos'], ['Refazer', 'Toque com três dedos'], ['Mover depois de extrudar', 'Arrastar e soltar'], ['Valor exato', 'Campo na barra da transformação']] },
		{ title: 'Pincéis e caneta', rows: [['Pintar ou esculpir', 'Arrastar sobre o modelo'], ['Girar a câmera', 'Arrastar fora do modelo'], ['Com caneta', 'A caneta pinta, o dedo gira']] }
	];
	const keys: { title: string; rows: [string, string][] }[] = [
		{ title: 'Câmera', rows: [['Girar', 'Arrastar'], ['Deslizar', 'Botão direito'], ['Aproximar', 'Roda'], ['Frente, lado, topo', 'Num 1, 3, 7'], ['Enquadrar', '.'], ['Raio X', 'Alt Z']] },
		{ title: 'Selecionar', rows: [['Somar', 'Shift clique'], ['Em caixa', 'B'], ['Tudo, nada', 'A, Alt A'], ['Menu de ações', 'Clique direito'], ['Laço de arestas', 'Alt clique'], ['Vértice, aresta, face', '1, 2, 3']] },
		{ title: 'Transformar', rows: [['Mover, girar, escalar', 'G, R, S'], ['Travar eixo', 'X, Y, Z'], ['Valor exato', 'Digitar o número'], ['Confirmar, cancelar', 'Enter, Esc'], ['Encaixar em passos', 'Ctrl']] },
		{ title: 'Modelar', rows: [['Entrar e sair da edição', 'Tab'], ['Desenhar forma', 'D'], ['Extrudar', 'E'], ['Inset, Bevel', 'I, Ctrl B'], ['Loop Cut, Faca', 'Ctrl R, K'], ['Criar face', 'F']] },
		{ title: 'Pincéis', rows: [['Esculpir', 'Ctrl Tab'], ['Inverter', 'Ctrl'], ['Suavizar', 'Shift'], ['Tamanho', '[ e ]']] },
		{ title: 'Geral', rows: [['Buscar comando', 'F3'], ['Desfazer, refazer', 'Ctrl Z, Ctrl Shift Z'], ['Duplicar', 'Shift D'], ['Colar imagem de guia', 'Ctrl V']] }
	];
</script>

<Dialog title="Gestos e atalhos" wide {onclose}>
	<div class="mb-3 flex gap-1.5" role="group" aria-label="Como você usa">
		<button type="button" aria-pressed={touch} onclick={() => (touch = true)} class="btn flex-1 {touch ? 'btn-on' : ''}">Toque e caneta</button>
		<button type="button" aria-pressed={!touch} onclick={() => (touch = false)} class="btn flex-1 {touch ? '' : 'btn-on'}">Mouse e teclado</button>
	</div>
	<div class="grid gap-x-6 gap-y-4 sm:grid-cols-2">
		{#each touch ? gestures : keys as g (g.title)}
			<section>
				<h3 class="mb-1 text-xs font-semibold text-ink">{g.title}</h3>
				<dl>
					{#each g.rows as [what, how] (what)}
						<div class="flex items-baseline justify-between gap-3 border-b border-border-subtle py-1.5 text-xs"><dt class="text-ink-muted">{what}</dt><dd class="text-right text-ink">{how}</dd></div>
					{/each}
				</dl>
			</section>
		{/each}
	</div>
</Dialog>
