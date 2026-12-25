import * as THREE from 'three';
import { ADDITION, Brush, Evaluator, INTERSECTION, SUBTRACTION } from 'three-bvh-csg';
import { mergeByDistance, trisToQuads } from '$lib/core/mesh/edit-ops';
import type { BooleanOp } from '$lib/core/mesh/modifiers';
import { fromTriangles, toRenderBuffers, type PolyMesh } from '$lib/core/mesh/poly-mesh';
import { selectAll } from '$lib/core/mesh/selection';

function brush(m: PolyMesh): Brush {
	const b = toRenderBuffers(m);
	const geo = new THREE.BufferGeometry();
	geo.setAttribute('position', new THREE.BufferAttribute(b.positions, 3));
	geo.setAttribute('normal', new THREE.BufferAttribute(b.normals, 3));
	geo.setAttribute('uv', new THREE.BufferAttribute(b.uvs, 2));
	geo.setIndex(new THREE.BufferAttribute(b.indices, 1));
	for (const g of b.groups) geo.addGroup(g.start, g.count, g.material);
	const out = new Brush(geo, b.groups.map(() => new THREE.MeshBasicMaterial()));
	out.updateMatrixWorld();
	return out;
}

/** Operação booleana; as duas malhas precisam estar no mesmo espaço. */
export function meshBoolean(a: PolyMesh, b: PolyMesh, op: BooleanOp): PolyMesh {
	const [x, y] = [brush(a), brush(b)];
	const ev = new Evaluator();
	ev.attributes = ['position', 'normal', 'uv'];
	ev.useGroups = false;
	const r = ev.evaluate(x, y, op === 'union' ? ADDITION : op === 'intersect' ? INTERSECTION : SUBTRACTION);
	const geo = r.geometry;
	const count = geo.drawRange.count === Infinity ? undefined : geo.drawRange.count;
	const index = geo.index ? Array.from(geo.index.array).slice(0, count) : null;
	const pos = geo.getAttribute('position');
	const m = fromTriangles({
		positions: index ? pos.array : pos.array.slice(0, (count ?? pos.count) * 3),
		indices: index,
		uvs: geo.getAttribute('uv').array,
		smooth: a.faces[0]?.smooth ?? false
	});
	for (const o of [x.geometry, y.geometry, geo]) o.dispose();
	mergeByDistance(m, Array.from({ length: m.vertCount }, (_, i) => i), 1e-5);
	trisToQuads(m, selectAll(m), { angle: 1 });
	return m;
}
