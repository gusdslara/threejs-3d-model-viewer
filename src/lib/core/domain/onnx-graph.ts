/**
 * Ajustes no grafo ONNX, direto nos bytes do protobuf, para os modelos caberem na memória de um celular.
 */

/**
 * Separa os pesos de um .onnx de arquivo único, sem copiá-los: devolve só o grafo, com cada peso
 * apontando (offset/tamanho) para dentro do próprio arquivo original, usado como "external data".
 * Assim o ONNX Runtime não duplica o modelo inteiro na memória do WASM, que nunca encolhe.
 */
export interface SplitOnnx {
	graph: Uint8Array<ArrayBuffer>;
	/** Quantos bytes de pesos saíram do grafo */
	externalBytes: number;
}

const MODEL_GRAPH = 7;
const GRAPH_NODE = 1;
const GRAPH_INITIALIZER = 5;
const TENSOR_RAW_DATA = 9;
const TENSOR_EXTERNAL_DATA = 13;
const TENSOR_DATA_LOCATION = 14;
/** Tensores pequenos ficam no grafo: o runtime precisa deles para inferir formatos. */
const MIN_EXTERNAL_BYTES = 4096;

interface Field {
	id: number;
	wire: number;
	/** Início do campo, incluindo a tag */
	start: number;
	bodyStart: number;
	end: number;
}

function readVarint(bytes: Uint8Array, at: number): [value: number, next: number] {
	let value = 0;
	let scale = 1;
	for (let i = at; i < at + 10; i++) {
		const byte = bytes[i];
		if (byte === undefined) break;
		value += (byte & 0x7f) * scale;
		if (byte < 0x80) return [value, i + 1];
		scale *= 128;
	}
	throw new Error('Arquivo ONNX inválido.');
}

function* fields(bytes: Uint8Array, start: number, end: number): Generator<Field> {
	let at = start;
	while (at < end) {
		const [tag, afterTag] = readVarint(bytes, at);
		const wire = tag % 8;
		let bodyStart = afterTag;
		let next: number;
		if (wire === 0) next = readVarint(bytes, afterTag)[1];
		else if (wire === 1) next = afterTag + 8;
		else if (wire === 5) next = afterTag + 4;
		else if (wire === 2) {
			const [length, body] = readVarint(bytes, afterTag);
			bodyStart = body;
			next = body + length;
		} else throw new Error('Arquivo ONNX inválido.');
		if (next > end) throw new Error('Arquivo ONNX incompleto.');
		yield { id: Math.floor(tag / 8), wire, start: at, bodyStart, end: next };
		at = next;
	}
}

function varint(value: number): number[] {
	const out: number[] = [];
	let rest = value;
	while (rest >= 128) {
		out.push((rest % 128) | 0x80);
		rest = Math.floor(rest / 128);
	}
	out.push(rest);
	return out;
}

const lengthPrefixed = (id: number, length: number): Uint8Array => Uint8Array.from([...varint(id * 8 + 2), ...varint(length)]);

function textField(id: number, text: string): number[] {
	const body = new TextEncoder().encode(text);
	return [...varint(id * 8 + 2), ...varint(body.length), ...body];
}

function externalEntry(key: string, value: string): number[] {
	const body = [...textField(1, key), ...textField(2, value)];
	return [...varint(TENSOR_EXTERNAL_DATA * 8 + 2), ...varint(body.length), ...body];
}

const sizeOf = (chunks: Uint8Array[]): number => chunks.reduce((sum, c) => sum + c.length, 0);

function concat(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const joined = new Uint8Array(sizeOf(chunks));
	let at = 0;
	for (const chunk of chunks) {
		joined.set(chunk, at);
		at += chunk.length;
	}
	return joined;
}

export function splitOnnxWeights(model: Uint8Array, location: string): SplitOnnx {
	let externalBytes = 0;

	const tensor = (field: Field): Uint8Array[] | null => {
		const inner = [...fields(model, field.bodyStart, field.end)];
		const raw = inner.find((f) => f.id === TENSOR_RAW_DATA && f.wire === 2);
		const length = raw ? raw.end - raw.bodyStart : 0;
		// A GPU só copia múltiplos de 4 bytes
		if (!raw || length < MIN_EXTERNAL_BYTES || length % 4 !== 0) return null;
		externalBytes += length;
		const kept = inner.filter((f) => f !== raw).map((f) => model.subarray(f.start, f.end));
		kept.push(
			Uint8Array.from([
				...externalEntry('location', location),
				...externalEntry('offset', String(raw.bodyStart)),
				...externalEntry('length', String(length)),
				...varint(TENSOR_DATA_LOCATION * 8),
				1
			])
		);
		return kept;
	};

	const out: Uint8Array[] = [];
	for (const top of fields(model, 0, model.length)) {
		if (top.id !== MODEL_GRAPH || top.wire !== 2) {
			out.push(model.subarray(top.start, top.end));
			continue;
		}
		const graph: Uint8Array[] = [];
		for (const f of fields(model, top.bodyStart, top.end)) {
			const moved = f.id === GRAPH_INITIALIZER && f.wire === 2 ? tensor(f) : null;
			if (moved) graph.push(lengthPrefixed(GRAPH_INITIALIZER, sizeOf(moved)), ...moved);
			else graph.push(model.subarray(f.start, f.end));
		}
		out.push(lengthPrefixed(MODEL_GRAPH, sizeOf(graph)), ...graph);
	}

	return { graph: concat(out), externalBytes };
}

interface NodeInfo {
	field: Field;
	op: string;
	inputs: string[];
	outputs: string[];
}

function readNode(bytes: Uint8Array, field: Field): NodeInfo {
	const node: NodeInfo = { field, op: '', inputs: [], outputs: [] };
	const decoder = new TextDecoder();
	for (const f of fields(bytes, field.bodyStart, field.end)) {
		if (f.wire !== 2 || (f.id !== 1 && f.id !== 2 && f.id !== 4)) continue;
		const value = decoder.decode(bytes.subarray(f.bodyStart, f.end));
		if (f.id === 1) node.inputs.push(value);
		else if (f.id === 2) node.outputs.push(value);
		else node.op = value;
	}
	return node;
}

function writeNode(op: string, inputs: string[], outputs: string[], ints: Record<string, number> = {}): Uint8Array {
	const body = [
		...inputs.flatMap((v) => textField(1, v)),
		...outputs.flatMap((v) => textField(2, v)),
		...textField(3, `${outputs[0]}_node`),
		...textField(4, op)
	];
	for (const [name, value] of Object.entries(ints)) {
		// AttributeProto: name = 1, i = 3, type = 20 (INT = 2)
		const attribute = [...textField(1, name), 3 * 8, ...varint(value), ...varint(20 * 8), 2];
		body.push(...varint(5 * 8 + 2), ...varint(attribute.length), ...attribute);
	}
	return Uint8Array.from([...varint(GRAPH_NODE * 8 + 2), ...varint(body.length), ...body]);
}

/**
 * Calcula a atenção (MatMul → Softmax → MatMul) em fatias de consultas. Cada linha da matriz de atenção
 * é independente, então o resultado é o mesmo, mas a matriz inteira nunca existe na memória.
 * `matches` escolhe quais Softmax fatiar, pelo nome da saída. Exige opset 18 (Split com num_outputs).
 */
export function sliceAttention(
	model: Uint8Array,
	slices: number,
	matches: (softmaxOutput: string) => boolean
): { graph: Uint8Array<ArrayBuffer>; sliced: number } {
	const out: Uint8Array[] = [];
	let sliced = 0;
	for (const top of fields(model, 0, model.length)) {
		if (top.id !== MODEL_GRAPH || top.wire !== 2) {
			out.push(model.subarray(top.start, top.end));
			continue;
		}
		const parts = [...fields(model, top.bodyStart, top.end)];
		const nodes = parts.filter((f) => f.id === GRAPH_NODE).map((f) => readNode(model, f));
		const producer = new Map(nodes.flatMap((n) => n.outputs.map((o) => [o, n] as const)));
		const uses = new Map<string, NodeInfo[]>();
		for (const n of nodes) for (const i of n.inputs) uses.set(i, [...(uses.get(i) ?? []), n]);

		const replaced = new Map<Field, Uint8Array[]>();
		for (const softmax of nodes) {
			const [scores = '', weights = ''] = [softmax.inputs[0], softmax.outputs[0]];
			if (softmax.op !== 'Softmax' || !matches(weights)) continue;
			const score = producer.get(scores);
			const [apply, ...others] = uses.get(weights) ?? [];
			if (score?.op !== 'MatMul' || apply?.op !== 'MatMul' || apply.inputs[0] !== weights) continue;
			if (others.length > 0 || uses.get(scores)?.length !== 1) continue;

			const [query = '', key = ''] = score.inputs;
			const value = apply.inputs[1] ?? '';
			const result = apply.outputs[0] ?? '';
			const name = (kind: string, i: number): string => `${result}/${kind}_${i}`;
			const all = Array.from({ length: slices }, (_, i) => i);
			replaced.set(score.field, []);
			replaced.set(softmax.field, []);
			replaced.set(apply.field, [
				writeNode('Split', [query], all.map((i) => name('q', i)), { axis: 2, num_outputs: slices }),
				...all.flatMap((i) => [
					writeNode('MatMul', [name('q', i), key], [name('s', i)]),
					writeNode('Softmax', [name('s', i)], [name('w', i)], { axis: 3 }),
					writeNode('MatMul', [name('w', i), value], [name('r', i)])
				]),
				writeNode('Concat', all.map((i) => name('r', i)), [result], { axis: 2 })
			]);
			sliced++;
		}
		const graph = parts.flatMap((f) => replaced.get(f) ?? [model.subarray(f.start, f.end)]);
		out.push(lengthPrefixed(MODEL_GRAPH, sizeOf(graph)), ...graph);
	}
	return { graph: concat(out), sliced };
}
