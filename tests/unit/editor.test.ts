import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { meshBoolean } from '../../src/lib/adapters/editor/boolean';
import { importScene } from '../../src/lib/adapters/editor/scene-io';
import { boneMatrix, solveIk } from '../../src/lib/adapters/editor/transform-session';
import { editKeys, insertKey, poseAt, sampleTrack } from '../../src/lib/core/editor/animation';
import { createImage, createMaterial, createObject, DocHistory, emptyDoc, findObject, removeObjects, type EditorDoc } from '../../src/lib/core/editor/document';
import { canRun, defaultParams, MESH_OPERATORS } from '../../src/lib/core/editor/operators';
import { loadDoc, saveDoc } from '../../src/lib/core/editor/serialize';
import { connect, createNode, defaultGraph, imageFor, removeNodes } from '../../src/lib/core/editor/shader-graph';
import { edgeKey } from '../../src/lib/core/mesh/poly-mesh';
import { createPrimitive } from '../../src/lib/core/mesh/primitives';
import { selectAll } from '../../src/lib/core/mesh/selection';
import { autoWeights, presetBones } from '../../src/lib/core/mesh/skinning';

const withObjects = (...objects: EditorDoc['objects']): EditorDoc => ({ ...emptyDoc(), objects });

describe('operadores', () => {
	test('todos rodam no cubo inteiro sem gerar pontos inválidos', () => {
		for (const op of MESH_OPERATORS) {
			const mesh = createPrimitive('cube', 1);
			const sel = selectAll(mesh);
			expect(canRun(op, sel), op.id).toBe(true);
			const params = defaultParams(op, { mesh, sel });
			let out;
			try {
				out = op.run({ mesh, sel, mode: 'face', cursor: [0, 0, 0], view: [[1, 0, 0], [0, 1, 0]] }, params);
			} catch (err) {
				// Recusar com explicação é resposta válida (ex.: preencher malha já fechada)
				expect((err as Error).message.length, op.id).toBeGreaterThan(8);
				continue;
			}
			expect(mesh.pos.every(Number.isFinite), op.id).toBe(true);
			expect(mesh.faces.every((f) => f.v.every((v) => v < mesh.vertCount) && f.uv.length === f.v.length * 2), op.id).toBe(true);
			expect([...out.verts].every((v) => v < mesh.vertCount), op.id).toBe(true);
		}
	});
});

describe('documento', () => {
	test('desfazer e refazer devolvem o mesmo documento', () => {
		const h = new DocHistory<{ doc: EditorDoc }>();
		const a = { doc: emptyDoc() };
		const b = { doc: withObjects(createObject('empty', 'x')) };
		h.push('Adicionar', a);
		expect(h.undo(b)!.state).toBe(a);
		expect(h.canUndo).toBe(false);
		expect(h.redo(a)!.state).toBe(b);
	});

	test('apagar o pai solta os filhos e remove as trilhas', () => {
		const parent = createObject('armature', 'rig', { bones: [], pose: {} });
		const child = createObject('mesh', 'corpo', { mesh: createPrimitive('cube', 1), parent: parent.id, armature: parent.id });
		const doc = insertKey(withObjects(parent, child), parent.id, undefined, 'pos', 1, [1, 2, 3]);
		const next = removeObjects(doc, new Set([parent.id]));
		expect(next.objects).toHaveLength(1);
		expect(next.objects[0]!.parent).toBeNull();
		expect(next.objects[0]!.armature).toBeUndefined();
		expect(next.tracks).toEqual([]);
	});

	test('projeto salvo volta igual: malha, costuras, cores, nós, imagem e animação', async () => {
		const mesh = createPrimitive('uvsphere', 1, 12);
		mesh.seams.add(edgeKey(0, 1));
		mesh.color = mesh.pos.map((_, i) => (i % 3) / 4);
		mesh.groups = { Braço: Array.from({ length: mesh.vertCount }, (_, i) => (i % 2 ? 1 : 0.25)) };
		mesh.autoSmooth = 35;
		const image = createImage('tinta', 8, [10, 200, 30]);
		const mat = createMaterial('Tinta');
		const o = createObject('mesh', 'Bola', { mesh, materials: [mat.id], pos: [1, 2, 3] });
		let doc: EditorDoc = { ...withObjects(o), materials: [mat], images: [image] };
		doc = insertKey(doc, o.id, undefined, 'rot', 10, [0, 1, 0]);
		const back = await loadDoc((await saveDoc(doc)).buffer);
		const m = findObject(back, o.id)!.mesh!;
		expect(m.faces).toEqual(mesh.faces.map((f) => ({ ...f, uv: f.uv.map((x) => expect.closeTo(x, 5)) })));
		expect([...m.seams]).toEqual([...mesh.seams]);
		expect(m.groups).toEqual(mesh.groups);
		expect(m.autoSmooth).toBe(35);
		expect(back.tracks).toEqual(doc.tracks);
		expect(back.materials).toEqual(doc.materials);
		expect(back.images[0]!.width).toBe(8);
	});
});

test('guia sobrevive ao salvar e abrir', async () => {
	const im = createImage('foto', 2);
	const guide = { image: im.id, aspect: 0.75, size: 2, opacity: 0.6, depth: 'back', locked: true, alignedOnly: true } as const;
	const doc: EditorDoc = { ...emptyDoc(), images: [im], objects: [createObject('empty', 'Guia frente', { guide })] };
	const bytes = await saveDoc(doc);
	const back = await loadDoc(bytes.buffer);
	expect(back.objects[0]!.guide).toEqual(guide);
	expect(back.images[0]!.data).toEqual(im.data);
});

describe('animação', () => {
	test('interpola, segura as pontas e respeita degrau', () => {
		const keys = [{ frame: 1, value: [0, 0, 0] as [number, number, number], ease: 'linear' as const }, { frame: 11, value: [10, 0, 0] as [number, number, number], ease: 'constant' as const }, { frame: 21, value: [20, 0, 0] as [number, number, number], ease: 'linear' as const }];
		expect(sampleTrack(keys, 6)[0]).toBeCloseTo(5);
		expect(sampleTrack(keys, 15)[0]).toBe(10);
		expect(sampleTrack(keys, 99)[0]).toBe(20);
	});

	test('keyframe repetido substitui; objeto sem trilha mantém a referência', () => {
		const [a, b] = [createObject('empty', 'a'), createObject('empty', 'b')];
		let doc = insertKey(withObjects(a, b), a.id, undefined, 'pos', 5, [1, 0, 0]);
		doc = insertKey(doc, a.id, undefined, 'pos', 5, [7, 0, 0]);
		expect(doc.tracks[0]!.keys).toHaveLength(1);
		const posed = poseAt(doc, 5);
		expect(posed.objects[0]!.pos).toEqual([7, 0, 0]);
		expect(posed.objects[1]).toBe(b);
		expect(editKeys(doc, () => true, () => []).tracks).toEqual([]);
	});
});

describe('nós de material', () => {
	test('recusa ciclo e mistura de shader com valor; entrada aceita uma ligação só', () => {
		const math = [createNode('math', 'a'), createNode('math', 'b')];
		const g = { ...defaultGraph(), nodes: [...defaultGraph().nodes, ...math] };
		const one = connect(g, { from: 'a', out: 'value', to: 'b', in: 'a' })!;
		expect(one).not.toBeNull();
		expect(connect(one, { from: 'b', out: 'value', to: 'a', in: 'a' })).toBeNull();
		expect(connect(g, { from: 'a', out: 'value', to: 'output', in: 'surface' })).toBeNull();
		const twice = connect(connect(one, { from: 'a', out: 'value', to: 'bsdf', in: 'roughness' })!, { from: 'b', out: 'value', to: 'bsdf', in: 'roughness' })!;
		expect(twice.links.filter((l) => l.to === 'bsdf' && l.in === 'roughness')).toHaveLength(1);
		expect(removeNodes(twice, new Set(['b'])).links.some((l) => l.from === 'b' || l.to === 'b')).toBe(false);
	});
});

describe('boolean', () => {
	const volume = (op: 'difference' | 'union' | 'intersect') => {
		const b = createPrimitive('cube', 1);
		for (let i = 0; i < b.pos.length; i++) b.pos[i]! += 0.5;
		return Math.abs(meshBoolean(createPrimitive('cube', 1), b, op).signedVolume());
	};
	test('volumes de cubos que se cruzam em um oitavo', () => {
		const one = Math.abs(createPrimitive('cube', 1).signedVolume());
		const eighth = volume('intersect');
		expect(eighth).toBeGreaterThan(0);
		expect(volume('difference')).toBeCloseTo(one - eighth, 4);
		expect(volume('union')).toBeCloseTo(one * 2 - eighth, 4);
	});
});

describe('esqueleto', () => {
	test('pesos automáticos somam 1 e seguem o osso mais próximo', () => {
		const m = createPrimitive('cylinder', 1, 24);
		const { min, max } = m.bounds();
		const bones = presetBones('arm', max[1] - min[1]);
		autoWeights(m, bones, (p) => [p[0], p[1] - min[1], p[2]]);
		for (let v = 0; v < m.vertCount; v++) {
			const sum = bones.reduce((q, b) => q + (m.groups[b.name]?.[v] ?? 0), 0);
			expect(sum).toBeCloseTo(1, 4);
			const low = m.pos[v * 3 + 1]! < 0;
			const root = m.groups[bones[0]!.name]?.[v] ?? 0;
			if (low) expect(root).toBeGreaterThan(0.5);
			else expect(root).toBeLessThan(0.5);
		}
	});

	test('IK leva a ponta da cadeia ao alvo', () => {
		const o = createObject('armature', 'rig', { bones: presetBones('arm', 3), pose: {} });
		const last = o.bones!.at(-1)!.name;
		const start = new THREE.Vector3().setFromMatrixPosition(boneMatrix(o, last));
		const target = start.clone().multiplyScalar(0.7).add(new THREE.Vector3(0.5, 0, 0));
		const pose = solveIk(o, last, target, 3);
		const end = new THREE.Vector3().setFromMatrixPosition(boneMatrix({ ...o, pose }, last));
		expect(end.distanceTo(target)).toBeLessThan(0.02);
	});

	test('importar arquivo com esqueleto e animação reproduz a mesma deformação', () => {
		const geo = new THREE.CylinderGeometry(0.2, 0.2, 2, 8, 4);
		const pos = geo.getAttribute('position');
		const idx: number[] = [];
		const wgt: number[] = [];
		for (let i = 0; i < pos.count; i++) {
			const t = (pos.getY(i) + 1) / 2;
			idx.push(0, 1, 0, 0);
			wgt.push(1 - t, t, 0, 0);
		}
		geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
		geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(wgt, 4));
		const [hip, knee] = [new THREE.Bone(), new THREE.Bone()];
		hip.name = 'quadril';
		knee.name = 'joelho';
		hip.position.y = -1;
		knee.position.y = 1;
		hip.add(knee);
		const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial());
		mesh.add(hip);
		const root = new THREE.Group();
		root.add(mesh);
		root.scale.setScalar(2);
		root.updateMatrixWorld(true);
		mesh.bind(new THREE.Skeleton([hip, knee]));
		const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 1);
		const clip = new THREE.AnimationClip('dobra', 1, [new THREE.QuaternionKeyframeTrack('joelho.quaternion', [0, 1], [0, 0, 0, 1, ...q.toArray()])]);
		const got = importScene(root, 'perna', [clip]);
		expect(got.end).toBe(25);
		const doc = poseAt({ ...emptyDoc(), objects: got.objects, tracks: got.tracks }, 13);
		const rig = doc.objects.find((o) => o.kind === 'armature')!;
		const body = doc.objects.find((o) => o.kind === 'mesh')!;
		expect(body.armature).toBe(rig.id);

		const mixer = new THREE.AnimationMixer(root);
		mixer.clipAction(clip).play();
		mixer.setTime(0.5);
		root.updateMatrixWorld(true);
		mesh.skeleton.update();
		const world = new THREE.Matrix4().compose(new THREE.Vector3(...rig.pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(...rig.rot)), new THREE.Vector3(...rig.scale));
		for (let v = 0; v < body.mesh!.vertCount; v++) {
			const p = new THREE.Vector3(...body.mesh!.getVert(v));
			let source = 0;
			while (p.distanceTo(new THREE.Vector3().fromBufferAttribute(pos, source).applyMatrix4(mesh.bindMatrix)) > 1e-4) source++;
			expect(source).toBeLessThan(pos.count);
			const want = mesh.getVertexPosition(source, new THREE.Vector3()).applyMatrix4(mesh.matrixWorld);
			const mine = new THREE.Vector3();
			for (const b of rig.bones!) {
				const w = body.mesh!.groups[b.name]?.[v] ?? 0;
				mine.addScaledVector(p.clone().sub(new THREE.Vector3(...b.head)).applyMatrix4(boneMatrix(rig, b.name)), w);
			}
			expect(mine.applyMatrix4(world).distanceTo(want)).toBeLessThan(1e-3);
		}
	});
});

test('imagem ligada na cor é a que recebe a pintura', () => {
	const g = defaultGraph();
	const img = createNode('image', 'im', 0, 0, { image: 'tinta' });
	const linked = connect({ ...g, nodes: [...g.nodes, img] }, { from: 'im', out: 'color', to: 'bsdf', in: 'color' })!;
	expect(imageFor(linked, 'color')).toBe('tinta');
	expect(imageFor(g, 'color')).toBeNull();
});
