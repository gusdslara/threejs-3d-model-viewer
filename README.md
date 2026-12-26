# 3D Studio

Visualizador, editor e gerador de modelos 3D que roda inteiro no navegador (Svelte 5, Three.js, ONNX Runtime Web).

## Comandos

```bash
bun install
bun run dev          # desenvolvimento
bun run check        # tipos
bun run test         # testes unitários
bun run build        # gera build/ (necessário antes dos testes de tela)
bun run test:e2e     # testes de tela
bun run test:ai      # testa com os modelos de IA reais (baixa ~1,5 GB)
```

## Editor

Aba **Editar**, com os modos do Blender que fazem sentido no navegador. Os atalhos são os mesmos (G, R, S, E, I, Ctrl+R, Ctrl+B, K, Tab…).

| Área | O que há |
| --- | --- |
| Novo modelo | cubo, simétrico, bola para esculpir, boneco base, desenhar forma ou contornar uma imagem |
| Imagem de guia | uma por vista (frente, lado, topo): escolher, soltar na cena ou colar; nunca é exportada |
| Desenhar forma (D) | contorno por pontos ou à mão livre que vira sólido, peça torneada ou tubo, com espelho |
| Objeto | hierarquia, luzes, câmera, cursor 3D, Boolean, modificadores não destrutivos |
| Edição | vértice/aresta/face, extrudar, inset, bevel, corte em anel, faca, costuras e UV |
| Escultura | pincéis com simetria, Remesh |
| Pintura | cor de vértice, textura e pesos |
| Material | nós ligados ao Principled BSDF; na exportação GLB viram texturas |
| Esqueleto | ossos, pesos automáticos, pose, IK, keyframes e linha do tempo |

Tudo funciona por toque, caneta, mouse e teclado: segurar o dedo é o botão direito, dois dedos desfazem, dois toques entram
na edição, e com caneta em uso o dedo só gira a câmera. **?** mostra a lista completa e **F3** busca qualquer comando.

O editor salva sozinho a cada poucos segundos; se a aba fechar, a tela inicial oferece "Continuar de onde parou". Trocar de
cena com mudanças não salvas guarda a anterior na Biblioteca.

O eixo **Y** aponta para cima, como no glTF (no Blender é o Z). O projeto completo é salvo em `.studio3d`.

Camadas: `core/mesh` e `core/editor` são funções puras sobre um documento imutável; `adapters/editor` desenha com
Three.js; `state/editor.svelte.ts` liga os dois à tela. A cena só é redesenhada quando algo muda: quem altera o
conteúdo fora de um evento de entrada precisa chamar `redraw()` ou `refresh()` do `EditorHost`.

## Abrir pelo dev-proxy

```bash
BASE_PATH=/p/3d-studio bun run build
PORT=4395 bun run serve
dev-proxy sync
```

Use sempre o endereço **https**. Por HTTP o navegador bloqueia a GPU e o multi-thread.

## Publicar na VPS

`deployer up` envia o projeto, gera a imagem (`Dockerfile`) e publica em https://3dstudio.unrender.pro (`vps-deploy.json`).

## IA local

| Etapa | Modelo | Download | Licença |
| --- | --- | --- | --- |
| Português → inglês | opus-mt-ROMANCE-en | ~115 MB | ver página do modelo |
| Texto → imagem | SDXS DreamShaper | 881 MB | OpenRAIL++-M |
| Texto → imagem | SD-Turbo | 1,7 GB | Stability Community |
| Recorte do fundo | RMBG-1.4 | 45 MB | não comercial |
| Imagem → objeto 3D | TripoSR | 485 MB | MIT |
| Imagem → relevo | Depth Anything V2 Small / Base | 27 / 195 MB | Apache-2.0 / não comercial |

Os modelos ficam no cache do navegador, em partes de 16 MB. Cada geração roda em `src/workers/neural.worker.ts`,
primeiro na GPU (WebGPU) e, se ela não suportar o modelo, na CPU.

### Memória

Celulares fecham a aba que usa memória demais. Por isso:

- cada etapa roda em um worker próprio, com um só modelo, encerrado antes da próxima (`neural-worker.client.ts`);
- os pesos saem do grafo ONNX e a atenção do TripoSR é calculada em 8 fatias (`onnx-graph.ts`);
- a imagem pronta fica guardada: se a aba cair, a próxima abertura continua dela (`generation-checkpoint.adapter.ts`).

Pico medido na CPU, texto → 3D: 1,7 GB (antes 3,4 GB). O SD-Turbo não aparece em celulares.
