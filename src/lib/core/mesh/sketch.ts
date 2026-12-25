/** Desenho sobre um plano (em geral, por cima de uma imagem de guia) que vira malha. */
import { recalcNormals } from './edit-ops';
import { add, cross, dot, len, mul, norm, PolyMesh, sub, type Vec3 } from './poly-mesh';

export type SketchKind = 'solid' | 'lathe' | 'tube';
export type Vec2 = [number, number];
export type ViewSide = 'front' | 'back' | 'right' | 'left' | 'top' | 'bottom';

export interface SketchPlane {
	origin: Vec3;
	/** Direita e cima de quem olha; n aponta para o observador. */
	u: Vec3;
	v: Vec3;
	n: Vec3;
}

const PLANES: Record<ViewSide, [Vec3, Vec3]> = {
	front: [[1, 0, 0], [0, 1, 0]],
	back: [[-1, 0, 0], [0, 1, 0]],
	right: [[0, 0, -1], [0, 1, 0]],
	left: [[0, 0, 1], [0, 1, 0]],
	top: [[1, 0, 0], [0, 0, -1]],
	bottom: [[1, 0, 0], [0, 0, 1]]
};

export function planeOf(side: ViewSide, origin: Vec3 = [0, 0, 0]): SketchPlane {
	const [u, v] = PLANES[side];
	return { origin, u, v, n: cross(u, v) };
}

/** Lado de onde se olha; null quando a vista está inclinada. toCamera vai do alvo para a câmera. */
export function facingSide(toCamera: Vec3, tolerance = 0.9986): ViewSide | null {
	const d = norm(toCamera);
	const sides = Object.keys(PLANES) as ViewSide[];
	return sides.find((s) => dot(planeOf(s).n, d) >= tolerance) ?? null;
}

export const toPlane = (p: SketchPlane, w: Vec3): Vec2 => [dot(sub(w, p.origin), p.u), dot(sub(w, p.origin), p.v)];
export const fromPlane = (p: SketchPlane, q: Vec2, depth = 0): Vec3 => add(p.origin, add(add(mul(p.u, q[0]), mul(p.v, q[1])), mul(p.n, depth)));

const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function signedArea(pts: readonly Vec2[]): number {
	return pts.reduce((sum, a, i) => {
		const b = pts[(i + 1) % pts.length]!;
		return sum + a[0] * b[1] - b[0] * a[1];
	}, 0) / 2;
}

/** Ramer–Douglas–Peucker: um traço à mão livre vira poucos pontos editáveis. */
export function simplifyPath(pts: readonly Vec2[], tolerance: number): Vec2[] {
	if (pts.length < 3) return [...pts];
	const [a, b] = [pts[0]!, pts[pts.length - 1]!];
	const l = dist(a, b);
	let far = 0;
	let at = 0;
	for (let i = 1; i < pts.length - 1; i++) {
		const p = pts[i]!;
		const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / (l * l))) : 0;
		const d = dist(p, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
		if (d > far) [far, at] = [d, i];
	}
	if (far <= tolerance) return [a, b];
	return [...simplifyPath(pts.slice(0, at + 1), tolerance).slice(0, -1), ...simplifyPath(pts.slice(at), tolerance)];
}

/** Passa uma curva pelos pontos (Catmull-Rom), com steps trechos entre cada par. */
export function curvePath(pts: readonly Vec2[], steps: number, closed: boolean): Vec2[] {
	const n = pts.length;
	if (steps < 2 || n < 3) return [...pts];
	const at = (i: number): Vec2 => (closed ? pts[(i + n) % n]! : pts[Math.max(0, Math.min(n - 1, i))]!);
	const out: Vec2[] = [];
	for (let i = 0; i < (closed ? n : n - 1); i++) {
		const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
		for (let s = 0; s < steps; s++) {
			const t = s / steps;
			out.push([0, 1].map((k) => 0.5 * (2 * b[k]! + (c[k]! - a[k]!) * t + (2 * a[k]! - 5 * b[k]! + 4 * c[k]! - d[k]!) * t * t + (3 * b[k]! - a[k]! - 3 * c[k]! + d[k]!) * t * t * t)) as Vec2);
		}
	}
	if (!closed) out.push([...pts[n - 1]!]);
	return out;
}

/** O contorno passa por cima dele mesmo? Assim não há dentro e fora para preencher. */
export function crossesItself(pts: readonly Vec2[]): boolean {
	const n = pts.length;
	const side = (a: Vec2, b: Vec2, c: Vec2): number => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
	for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
		if (i === 0 && j === n - 1) continue;
		const [a, b, c, d] = [pts[i]!, pts[i + 1]!, pts[j]!, pts[(j + 1) % n]!];
		if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
	}
	return false;
}

const clean = (pts: readonly Vec2[], closed: boolean): Vec2[] => {
	const size = Math.max(...pts.map((p) => Math.hypot(p[0], p[1])), 1e-6);
	const out = pts.filter((p, i) => i === 0 || dist(p, pts[i - 1]!) > size * 1e-5);
	if (closed && out.length > 1 && dist(out[0]!, out[out.length - 1]!) <= size * 1e-5) out.pop();
	return out;
};

/** Contorno fechado com espessura; espessura 0 deixa só a face. */
export function extrudeOutline(path: readonly Vec2[], plane: SketchPlane, thickness: number): PolyMesh {
	let pts = clean(path, true);
	if (pts.length < 3) throw new Error('Marque pelo menos três pontos para fechar uma forma.');
	if (crossesItself(pts)) throw new Error('O contorno cruza ele mesmo. Desfaça o último ponto e contorne por fora.');
	if (signedArea(pts) < 0) pts = pts.reverse();
	const m = new PolyMesh();
	const n = pts.length;
	const [xs, ys] = [pts.map((p) => p[0]), pts.map((p) => p[1])];
	const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
	const size = Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0) || 1;
	const uv = pts.flatMap((p) => [(p[0] - x0) / size, (p[1] - y0) / size]);
	const front = pts.map((p) => m.addVert(fromPlane(plane, p, thickness / 2)));
	m.addFace(front, { uv });
	if (thickness <= 0) return m;
	const back = pts.map((p) => m.addVert(fromPlane(plane, p, -thickness / 2)));
	const flipped = pts.map((_, i) => n - 1 - i);
	m.addFace(flipped.map((i) => back[i]!), { uv: flipped.flatMap((i) => uv.slice(i * 2, i * 2 + 2)) });
	for (let i = 0; i < n; i++) {
		const j = (i + 1) % n;
		m.addFace([front[i]!, back[i]!, back[j]!, front[j]!], { uv: [i / n, 1, i / n, 0, (i + 1) / n, 0, (i + 1) / n, 1] });
	}
	return m;
}

/** Torno: gira o perfil em volta da linha vertical que passa pela origem do plano. */
export function latheProfile(path: readonly Vec2[], plane: SketchPlane, segments: number, closed: boolean, caps: 'both' | 'bottom' | 'none'): PolyMesh {
	const pts = clean(path, closed);
	if (pts.length < 2) throw new Error('Marque pelo menos dois pontos do perfil.');
	const reach = Math.max(...pts.map((p) => Math.abs(p[0])));
	if (reach < 1e-6) throw new Error('Desenhe o perfil ao lado da linha do meio: é em volta dela que ele gira.');
	const m = new PolyMesh();
	const n = Math.max(3, Math.round(segments));
	const rings = pts.map(([r, h]) => {
		const radius = Math.abs(r) < reach * 0.02 ? 0 : Math.abs(r);
		return Array.from({ length: radius ? n : 1 }, (_, i) => {
			const a = (i / n) * Math.PI * 2;
			return m.addVert(add(fromPlane(plane, [Math.cos(a) * radius, h]), mul(plane.n, Math.sin(a) * radius)));
		});
	});
	const rows = closed ? rings.length : rings.length - 1;
	for (let r = 0; r < rows; r++) {
		const [a, b] = [rings[r]!, rings[(r + 1) % rings.length]!];
		if (a.length === 1 && b.length === 1) continue;
		const [v0, v1] = [r / rows, (r + 1) / rows];
		for (let s = 0; s < n; s++) {
			const t = (s + 1) % n;
			const [u0, u1] = [s / n, (s + 1) / n];
			if (a.length === 1) m.addFace([a[0]!, b[s]!, b[t]!], { uv: [(u0 + u1) / 2, v0, u0, v1, u1, v1], smooth: true });
			else if (b.length === 1) m.addFace([a[s]!, b[0]!, a[t]!], { uv: [u0, v0, (u0 + u1) / 2, v1, u1, v0], smooth: true });
			else m.addFace([a[s]!, b[s]!, b[t]!, a[t]!], { uv: [u0, v0, u0, v1, u1, v1, u1, v0], smooth: true });
		}
	}
	if (!closed && caps !== 'none') {
		const ends = [0, pts.length - 1].filter((i) => rings[i]!.length > 1);
		const low = pts[0]![1] <= pts[pts.length - 1]![1] ? 0 : pts.length - 1;
		for (const i of ends) if (caps === 'both' || i === low) m.addFace([...rings[i]!]);
	}
	m.autoSmooth = 40;
	recalcNormals(m);
	return m;
}

/** Tubo que acompanha o traço: cabos, braços, galhos, alças. */
export function tubePath(path: readonly Vec2[], plane: SketchPlane, radius: number, sides: number, closed: boolean): PolyMesh {
	const pts = clean(path, closed);
	if (pts.length < 2) throw new Error('Marque pelo menos dois pontos do caminho.');
	const n = Math.max(3, Math.round(sides));
	const count = pts.length;
	const m = new PolyMesh();
	const world = pts.map((p) => fromPlane(plane, p));
	const rings = world.map((p, i) => {
		const before = closed || i > 0 ? norm(sub(p, world[(i - 1 + count) % count]!)) : null;
		const after = closed || i < count - 1 ? norm(sub(world[(i + 1) % count]!, p)) : null;
		const along = norm(add(before ?? after!, after ?? before!));
		// Nas dobras o anel alarga para o tubo não afinar; o limite evita bicos em curvas fechadas
		const half = before && after ? Math.max(dot(along, after), 0.4) : 1;
		const out = cross(plane.n, len(along) ? along : after!);
		return Array.from({ length: n }, (_, k) => {
			const a = (k / n) * Math.PI * 2;
			return m.addVert(add(p, add(mul(out, (Math.cos(a) * radius) / half), mul(plane.n, Math.sin(a) * radius))));
		});
	});
	for (let r = 0; r < (closed ? count : count - 1); r++) {
		const [a, b] = [rings[r]!, rings[(r + 1) % count]!];
		for (let s = 0; s < n; s++) {
			const t = (s + 1) % n;
			m.addFace([a[s]!, b[s]!, b[t]!, a[t]!], { uv: [s / n, r / count, s / n, (r + 1) / count, (s + 1) / n, (r + 1) / count, (s + 1) / n, r / count], smooth: true });
		}
	}
	if (!closed) for (const ring of [rings[0]!, rings[count - 1]!]) m.addFace([...ring]);
	m.autoSmooth = 60;
	recalcNormals(m);
	return m;
}
