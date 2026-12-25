/** Copia o runtime WASM do ONNX para static/ort, servido pelo próprio app (sem CDN). */
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const target = join(root, 'static/ort');
mkdirSync(target, { recursive: true });
for (const ext of ['mjs', 'wasm']) {
	const name = `ort-wasm-simd-threaded.asyncify.${ext}`;
	copyFileSync(join(root, 'node_modules/onnxruntime-web/dist', name), join(target, name));
}
