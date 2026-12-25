/** Mover, girar e escalar: calcula a matriz do gesto e aplica em objetos, vértices ou ossos. */
import * as THREE from 'three';
import { IDENTITY, patchObject, type EditorDoc, type EdObject, type Transform } from '$lib/core/editor/document';
import type { PolyMesh, Vec3 } from '$lib/core/mesh/poly-mesh';
import { objectMatrix, type EditorViewport, type ViewState } from './viewport';

export type TransformKind = 'move' | 'rotate' | 'scale';
export type PivotMode = 'median' | 'cursor' | 'active' | 'individual';

export interface Constraint {
	/** 'normal' segue a normal das faces selecionadas, como o Extrude. */
	axis: 0 | 1 | 2 | 'normal' | null;
	/** Shift+eixo: trava o eixo e libera os outros dois. */
	plane: boolean;
}

export interface TransformOptions {
	pivot: PivotMode;
	proportional: number;
	bonePart: 'head' | 'tail' | 'both';
	ikChain: number;
}

const toTransform = (m: THREE.Matrix4): Transform => {
	const [p, q, s] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
	m.decompose(p, q, s);
	const e = new THREE.Euler().setFromQuaternion(q);
	return { pos: p.toArray() as Vec3, rot: [e.x, e.y, e.z], scale: s.toArray() as Vec3 };
};

export class TransformSession {
	readonly pivot = new THREE.Vector3();
	/** Normal média da seleção, no mundo. */
	readonly normal = new THREE.Vector3();
	private readonly doc: EditorDoc;
	private readonly object: EdObject | undefined;
	private readonly world = new THREE.Matrix4();
	private roots: { id: string; start: THREE.Matrix4; parent: THREE.Matrix4 }[] = [];
	private verts: { v: number; p: THREE.Vector3; w: number }[] = [];
	private boneNames: string[] = [];
	private readonly isPose: boolean;
	mesh: PolyMesh | null = null;

	constructor(private readonly view: EditorViewport, private readonly camera: THREE.Camera, s: ViewState, private readonly o: TransformOptions) {
		this.doc = s.doc;
		this.isPose = s.mode === 'pose';
		this.object = s.doc.objects.find((x) => x.id === s.active);
		const center = new THREE.Vector3();
		if (s.mode === 'object') {
			const inside = (x: EdObject | undefined): boolean => Boolean(x && (s.selected.has(x.id) || inside(s.doc.objects.find((y) => y.id === x.parent))));
			for (const x of s.doc.objects) {
				if (!s.selected.has(x.id) || inside(s.doc.objects.find((y) => y.id === x.parent))) continue;
				const parent = s.doc.objects.find((y) => y.id === x.parent);
				this.roots.push({ id: x.id, start: objectMatrix(s.doc, x), parent: parent ? objectMatrix(s.doc, parent) : new THREE.Matrix4() });
			}
			for (const r of this.roots) center.add(new THREE.Vector3().setFromMatrixPosition(r.start).divideScalar(this.roots.length));
			if (o.pivot === 'active' && this.object) center.setFromMatrixPosition(objectMatrix(s.doc, this.object));
		} else if (this.object) {
			this.world.copy(objectMatrix(s.doc, this.object));
			if (this.object.kind === 'mesh' && s.mode === 'edit') {
				this.mesh = this.object.mesh!.clone();
				const picked = [...s.sel.verts].map((v) => new THREE.Vector3(...this.mesh!.getVert(v)));
				for (const p of picked) center.add(p.clone().divideScalar(picked.length));
				center.applyMatrix4(this.world);
				for (const f of s.sel.faces) this.normal.add(new THREE.Vector3(...this.mesh.faceNormalRaw(this.mesh.faces[f]!)));
				this.normal.applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(this.world));
				this.collectVerts(s, picked);
			} else if (s.bone) {
				const b = this.object.bones?.find((x) => x.name === s.bone);
				if (s.mode === 'pose') {
					this.boneNames = [s.bone];
					center.setFromMatrixPosition(this.boneWorld(s.doc, s.bone));
				} else if (b) {
					this.boneNames = [s.bone];
					const at = o.bonePart === 'tail' ? b.tail : b.head;
					center.set(...at).applyMatrix4(this.world);
				}
			}
		}
		if (o.pivot === 'cursor') center.set(...s.cursor);
		this.pivot.copy(center);
	}

	get empty(): boolean {
		return !this.roots.length && !this.verts.length && !this.boneNames.length;
	}

	private collectVerts(s: ViewState, picked: THREE.Vector3[]): void {
		const m = this.mesh!;
		const r = this.o.proportional;
		for (let v = 0; v < m.vertCount; v++) {
			const p = new THREE.Vector3(...m.getVert(v));
			let w = s.sel.verts.has(v) ? 1 : 0;
			if (!w && r > 0) {
				let d = Infinity;
				for (const q of picked) d = Math.min(d, p.distanceToSquared(q));
				const t = 1 - Math.sqrt(d) / r;
				if (t > 0) w = t * t * (3 - 2 * t);
			}
			if (w > 0) this.verts.push({ v, p, w });
		}
	}

	/** Matriz do osso (pose incluída) no mundo. */
	private boneWorld(doc: EditorDoc, name: string): THREE.Matrix4 {
		const o = doc.objects.find((x) => x.id === this.object!.id)!;
		return objectMatrix(doc, o).multiply(boneMatrix(o, name));
	}

	// ------------------------------------------------------------ Gesto → matriz

	matrix(kind: TransformKind, from: { x: number; y: number }, to: { x: number; y: number }, c: Constraint, snap: boolean, typed: number | null): THREE.Matrix4 {
		const axes = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
		const axis = c.axis === null ? null : c.axis === 'normal' ? this.normal : axes[c.axis]!;
		const look = this.camera.getWorldDirection(new THREE.Vector3());
		const step = (x: number, s: number): number => (snap ? Math.round(x / s) * s : x);
		const p = this.pivot;
		const around = (m: THREE.Matrix4): THREE.Matrix4 => new THREE.Matrix4().makeTranslation(p.x, p.y, p.z).multiply(m).multiply(new THREE.Matrix4().makeTranslation(-p.x, -p.y, -p.z));
		if (kind === 'move') {
			if (typed !== null) return new THREE.Matrix4().makeTranslation((c.plane && typeof c.axis === 'number' ? axes[(c.axis + 1) % 3]! : (axis ?? axes[0]!)).clone().multiplyScalar(typed));
			const on = (q: { x: number; y: number }): THREE.Vector3 => {
				const ray = this.view.ray(q.x, q.y);
				if (axis && !c.plane) {
					// Ponto da reta do eixo mais próximo do raio do cursor
					const n = axis.clone().cross(ray.direction);
					const denom = n.lengthSq();
					if (denom < 1e-5) return p.clone();
					return p.clone().addScaledVector(axis, ray.origin.clone().sub(p).cross(ray.direction).dot(n) / denom);
				}
				const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(axis && Math.abs(axis.dot(look)) > 0.05 ? axis : look, p);
				return ray.intersectPlane(plane, new THREE.Vector3()) ?? p.clone();
			};
			const d = on(to).sub(on(from));
			if (axis && c.plane) d.addScaledVector(axis, -d.dot(axis));
			if (c.axis === 'normal') d.copy(axis!).multiplyScalar(step(d.dot(axis!), 0.25));
			else d.set(step(d.x, 0.25), step(d.y, 0.25), step(d.z, 0.25));
			return new THREE.Matrix4().makeTranslation(d);
		}
		const o = this.view.screen(p);
		if (kind === 'rotate') {
			const spin = axis ?? look.clone().negate();
			let a = typed !== null ? (typed * Math.PI) / 180 : -(Math.atan2(to.y - o.y, to.x - o.x) - Math.atan2(from.y - o.y, from.x - o.x));
			if (typed === null) {
				a = Math.atan2(Math.sin(a), Math.cos(a));
				if (axis && axis.dot(look) > 0) a = -a;
				a = step(a, Math.PI / 36);
			}
			return around(new THREE.Matrix4().makeRotationAxis(spin, a));
		}
		const reach = Math.max(Math.hypot(from.x - o.x, from.y - o.y), 24);
		const k = typed ?? step(Math.max(0.001, 1 + (Math.hypot(to.x - o.x, to.y - o.y) - Math.hypot(from.x - o.x, from.y - o.y)) / reach), 0.1);
		const v = [0, 1, 2].map((i) => (c.axis === null || (c.axis === i) !== c.plane ? k : 1)) as Vec3;
		return around(new THREE.Matrix4().makeScale(...v));
	}

	// ------------------------------------------------------------ Matriz → documento

	/** Aplica ao estado inicial. Para vértices, altera this.mesh e devolve o mesmo documento. */
	apply(m: THREE.Matrix4): EditorDoc {
		if (this.mesh) {
			const local = this.world.clone().invert().multiply(m).multiply(this.world);
			const q = new THREE.Vector3();
			for (const { v, p, w } of this.verts) {
				q.copy(p).applyMatrix4(local);
				if (w < 1) q.lerpVectors(p, q.clone(), w);
				this.mesh.setVert(v, [q.x, q.y, q.z]);
			}
			return this.doc;
		}
		if (this.roots.length) {
			const next = new Map(this.roots.map((r) => {
				let t = m;
				if (this.o.pivot === 'individual') {
					// Cada objeto gira e escala em torno da própria origem
					const at = new THREE.Vector3().setFromMatrixPosition(r.start);
					const linear = m.clone().setPosition(0, 0, 0);
					const isMove = linear.equals(new THREE.Matrix4());
					if (!isMove) t = new THREE.Matrix4().makeTranslation(at).multiply(linear).multiply(new THREE.Matrix4().makeTranslation(at.clone().negate()));
				}
				return [r.id, toTransform(r.parent.clone().invert().multiply(t).multiply(r.start))] as const;
			}));
			return { ...this.doc, objects: this.doc.objects.map((o) => (next.has(o.id) ? { ...o, ...next.get(o.id) } : o)) };
		}
		const o = this.object;
		const name = this.boneNames[0];
		if (!o || !name) return this.doc;
		const inv = this.world.clone().invert();
		if (this.isPose) return this.applyPose(o, name, m, inv);
		const move = (p: Vec3): Vec3 => new THREE.Vector3(...p).applyMatrix4(this.world).applyMatrix4(m).applyMatrix4(inv).toArray() as Vec3;
		const bones = o.bones!;
		const target = bones.find((b) => b.name === name)!;
		const head = this.o.bonePart !== 'tail' ? move(target.head) : target.head;
		const tail = this.o.bonePart !== 'head' ? move(target.tail) : target.tail;
		const near = (a: Vec3, b: Vec3): boolean => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-5;
		// Juntas encostadas continuam ligadas
		return patchObject(this.doc, o.id, { bones: bones.map((b) => {
			if (b === target) return { ...b, head, tail };
			if (b.parent === name && near(b.head, target.tail)) return { ...b, head: tail };
			if (b.name === target.parent && near(b.tail, target.head)) return { ...b, tail: head };
			return b;
		}) });
	}

	private applyPose(o: EdObject, name: string, m: THREE.Matrix4, inv: THREE.Matrix4): EditorDoc {
		const parentName = o.bones!.find((b) => b.name === name)!.parent;
		const start = boneMatrix(o, name);
		const wanted = inv.clone().multiply(m).multiply(this.world).multiply(start);
		const moved = new THREE.Vector3().setFromMatrixPosition(wanted).distanceTo(new THREE.Vector3().setFromMatrixPosition(start)) > 1e-6;
		if (moved && this.o.ikChain > 0 && parentName) return patchObject(this.doc, o.id, { pose: solveIk(o, name, new THREE.Vector3().setFromMatrixPosition(wanted), this.o.ikChain) });
		const parent = parentName ? boneMatrix(o, parentName) : new THREE.Matrix4();
		const t = toTransform(parent.invert().multiply(wanted));
		const rest = restOffset(o, name);
		t.pos = [t.pos[0] - rest[0], t.pos[1] - rest[1], t.pos[2] - rest[2]];
		return patchObject(this.doc, o.id, { pose: { ...o.pose, [name]: t } });
	}
}

function restOffset(o: EdObject, name: string): Vec3 {
	const b = o.bones!.find((x) => x.name === name)!;
	const p = o.bones!.find((x) => x.name === b.parent);
	return p ? [b.head[0] - p.head[0], b.head[1] - p.head[1], b.head[2] - p.head[2]] : b.head;
}

/** Matriz do osso no espaço da armature, com a pose. */
export function boneMatrix(o: EdObject, name: string): THREE.Matrix4 {
	const b = o.bones!.find((x) => x.name === name)!;
	const t = o.pose?.[name] ?? IDENTITY;
	const rest = restOffset(o, name);
	const local = new THREE.Matrix4().compose(new THREE.Vector3(rest[0] + t.pos[0], rest[1] + t.pos[1], rest[2] + t.pos[2]), new THREE.Quaternion().setFromEuler(new THREE.Euler(...t.rot)), new THREE.Vector3(...t.scale));
	return b.parent ? boneMatrix(o, b.parent).multiply(local) : local;
}

/** Cinemática inversa (CCD): dobra os ossos acima para a junta chegar ao alvo. */
export function solveIk(o: EdObject, name: string, target: THREE.Vector3, chain: number): Record<string, Transform> {
	const work: EdObject = { ...o, pose: { ...o.pose } };
	const links: string[] = [];
	for (let b = o.bones!.find((x) => x.name === name)?.parent; b && links.length < chain; b = o.bones!.find((x) => x.name === b)?.parent) links.push(b);
	for (let it = 0; it < 24; it++) {
		for (const joint of links) {
			const jm = boneMatrix(work, joint);
			const at = new THREE.Vector3().setFromMatrixPosition(jm);
			const end = new THREE.Vector3().setFromMatrixPosition(boneMatrix(work, name));
			if (end.distanceTo(target) < 1e-4) return work.pose!;
			const turn = new THREE.Quaternion().setFromUnitVectors(end.sub(at).normalize(), target.clone().sub(at).normalize());
			const parent = o.bones!.find((x) => x.name === joint)!.parent;
			const pq = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(parent ? boneMatrix(work, parent) : new THREE.Matrix4()));
			const old = work.pose![joint] ?? IDENTITY;
			const q = pq.clone().invert().multiply(turn).multiply(pq).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(...old.rot)));
			const e = new THREE.Euler().setFromQuaternion(q);
			work.pose = { ...work.pose, [joint]: { ...old, rot: [e.x, e.y, e.z] } };
		}
	}
	return work.pose!;
}
