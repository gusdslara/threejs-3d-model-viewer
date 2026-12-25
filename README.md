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

## Abrir pelo dev-proxy

```bash
BASE_PATH=/p/3d-studio bun run build
PORT=4395 bun run serve
dev-proxy sync
```

Use sempre o endereço **https**. Por HTTP o navegador bloqueia a GPU e o multi-thread.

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
