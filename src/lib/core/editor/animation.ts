import type { Vec3 } from '../mesh/poly-mesh';
import { IDENTITY, type AnimProp, type Ease, type EditorDoc, type Keyframe, type Track, type Transform } from './document';

const sameTarget = (t: Track, object: string, bone: string | undefined, prop: AnimProp): boolean =>
	t.object === object && t.bone === bone && t.prop === prop;

/** Valor da trilha em um quadro; segura as pontas fora do intervalo. */
export function sampleTrack(keys: readonly Keyframe[], frame: number): Vec3 {
	const first = keys[0]!;
	if (frame <= first.frame) return first.value;
	const last = keys[keys.length - 1]!;
	if (frame >= last.frame) return last.value;
	const i = keys.findIndex((k) => k.frame > frame) - 1;
	const a = keys[i]!;
	const b = keys[i + 1]!;
	let t = (frame - a.frame) / (b.frame - a.frame);
	if (a.ease === 'constant') t = 0;
	else if (a.ease === 'bezier') t = t * t * (3 - 2 * t);
	return [0, 1, 2].map((k) => a.value[k]! + (b.value[k]! - a.value[k]!) * t) as Vec3;
}

export function insertKey(doc: EditorDoc, object: string, bone: string | undefined, prop: AnimProp, frame: number, value: Vec3, ease: Ease = 'bezier'): EditorDoc {
	const key: Keyframe = { frame, value: [...value], ease };
	const old = doc.tracks.find((t) => sameTarget(t, object, bone, prop));
	const track: Track = {
		object, bone, prop,
		keys: [...(old?.keys.filter((k) => k.frame !== frame) ?? []), key].sort((a, b) => a.frame - b.frame)
	};
	return { ...doc, tracks: [...doc.tracks.filter((t) => t !== old), track] };
}

export function editKeys(doc: EditorDoc, match: (t: Track) => boolean, change: (keys: Keyframe[]) => Keyframe[]): EditorDoc {
	const tracks = doc.tracks.map((t) => (match(t) ? { ...t, keys: change(t.keys).sort((a, b) => a.frame - b.frame) } : t));
	return { ...doc, tracks: tracks.filter((t) => t.keys.length) };
}

/** Aplica a animação no quadro; objetos sem trilha continuam a mesma referência. */
export function poseAt(doc: EditorDoc, frame: number): EditorDoc {
	if (!doc.tracks.length) return doc;
	const byObject = new Map<string, Track[]>();
	for (const t of doc.tracks) byObject.set(t.object, [...(byObject.get(t.object) ?? []), t]);
	return {
		...doc,
		objects: doc.objects.map((o) => {
			const list = byObject.get(o.id);
			if (!list) return o;
			const next = { ...o, pose: o.pose ? { ...o.pose } : o.pose };
			for (const t of list) {
				const value = sampleTrack(t.keys, frame);
				if (t.bone === undefined) next[t.prop] = value;
				else {
					const old: Transform = next.pose?.[t.bone] ?? IDENTITY;
					next.pose = { ...next.pose, [t.bone]: { ...old, [t.prop]: value } };
				}
			}
			return next;
		})
	};
}
