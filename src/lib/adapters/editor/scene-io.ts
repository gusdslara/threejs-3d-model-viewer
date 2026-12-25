/** Leva modelos Three.js para o documento do editor e monta a cena final para exportar ou renderizar. */
import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { poseAt } from '$lib/core/editor/animation';
import { createMaterial, createObject, newId, type EdBone, type EditorDoc, type EdObject, type ImageDoc, type MaterialDoc, type Track, type Transform } from '$lib/core/editor/document';
import { createNode, defaultGraph, type ShaderGraph } from '$lib/core/editor/shader-graph';
import { fromTriangles, type Vec3 } from '$lib/core/mesh/poly-mesh';
import { bakeInput, heightToNormal, inputSource } from './material-compiler';
import { EditorViewport } from './viewport';

const MAX_TEXTURE = 2048;

/** O canvas 2D zera a cor onde o alfa é 0; o WebGL devolve os pixels como estão no arquivo. */
function opaquePixels(src: TexImageSource, width: number, height: number): Uint8ClampedArray<ArrayBuffer> | null {
	const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
	if (!gl) return null;
	const [from, to] = [gl.createTexture(), gl.createTexture()];
	const size = src as { width: number; height: number };
	gl.bindTexture(gl.TEXTURE_2D, from);
	gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
	gl.bindTexture(gl.TEXTURE_2D, to);
	gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
	const [read, draw] = [gl.createFramebuffer(), gl.createFramebuffer()];
	gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
	gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, from, 0);
	gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw);
	gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, to, 0);
	gl.blitFramebuffer(0, 0, size.width, size.height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.LINEAR);
	gl.bindFramebuffer(gl.READ_FRAMEBUFFER, draw);
	const out = new Uint8Array(width * height * 4);
	gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
	const failed = gl.getError() !== gl.NO_ERROR;
	gl.getExtension('WEBGL_lose_context')?.loseContext();
	if (failed) return null;
	for (let i = 3; i < out.length; i += 4) out[i] = 255;
	return new Uint8ClampedArray(out.buffer);
}

function imageDoc(tex: THREE.Texture, name: string, opaque: boolean): ImageDoc | null {
	const src = tex.image as (CanvasImageSource & { width: number; height: number }) | undefined;
	if (!src?.width) return null;
	const k = Math.min(1, MAX_TEXTURE / Math.max(src.width, src.height));
	const canvas = document.createElement('canvas');
	canvas.width = Math.max(1, Math.round(src.width * k));
	canvas.height = Math.max(1, Math.round(src.height * k));
	const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
	ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
	let data = ctx.getImageData(0, 0, canvas.width, canvas.height).data as Uint8ClampedArray<ArrayBuffer>;
	if (opaque) for (let i = 3; i < data.length; i += 4) if (data[i]! < 255) {
		data = opaquePixels(src as TexImageSource, canvas.width, canvas.height) ?? data;
		break;
	}
	return { id: newId('img'), name, width: canvas.width, height: canvas.height, data, srgb: tex.colorSpace === THREE.SRGBColorSpace };
}

export interface Imported {
	objects: EdObject[];
	materials: MaterialDoc[];
	images: ImageDoc[];
	tracks: Track[];
	/** Último quadro da animação; 0 sem animação. */
	end: number;
}

interface Rig {
	id: string;
	skeleton: THREE.Skeleton;
	/** Espaço de repouso → mundo. */
	matrix: THREE.Matrix4;
	bones: EdBone[];
}

export const IMPORT_FPS = 24;
const MAX_FRAMES = 480;

/** Esqueleto do arquivo → armature com a mesma hierarquia, em repouso. */
function importRig(skeleton: THREE.Skeleton): Rig {
	const used = new Set<string>();
	const names = skeleton.bones.map((b, i) => {
		let name = b.name || 'Osso ' + (i + 1);
		while (used.has(name)) name += "'";
		used.add(name);
		return name;
	});
	const heads = skeleton.boneInverses.map((m) => new THREE.Vector3().setFromMatrixPosition(m.clone().invert()));
	const parents = skeleton.bones.map((b) => {
		for (let p = b.parent; p; p = p.parent) {
			const i = skeleton.bones.indexOf(p as THREE.Bone);
			if (i >= 0) return i;
		}
		return -1;
	});
	const root = Math.max(0, parents.indexOf(-1));
	const bones = names.map((name, i): EdBone => {
		const kids = heads.filter((_, k) => parents[k] === i);
		const head = heads[i]!;
		const up = parents[i]! >= 0 ? head.clone().sub(heads[parents[i]!]!) : new THREE.Vector3(0, 0.1, 0);
		const tail = kids.length ? kids.reduce((s, k) => s.addScaledVector(k, 1 / kids.length), new THREE.Vector3()) : head.clone().addScaledVector(up, 0.5);
		if (tail.distanceTo(head) < 1e-6) tail.copy(head).add(up.lengthSq() > 1e-12 ? up.multiplyScalar(0.3) : new THREE.Vector3(0, 0.01, 0));
		return { name, parent: parents[i]! >= 0 ? names[parents[i]!]! : null, head: head.toArray() as Vec3, tail: tail.toArray() as Vec3 };
	});
	return { id: newId('armature'), skeleton, matrix: skeleton.bones[root]!.matrixWorld.clone().multiply(skeleton.boneInverses[root]!), bones };
}

function decompose(m: THREE.Matrix4, near?: Vec3): Transform {
	const [p, q, s] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
	m.decompose(p, q, s);
	const e = new THREE.Euler().setFromQuaternion(q);
	// Mantém os ângulos perto do quadro anterior para a interpolação não dar a volta
	const rot = [e.x, e.y, e.z].map((a, i) => (near ? a + Math.round((near[i]! - a) / (2 * Math.PI)) * 2 * Math.PI : a)) as Vec3;
	return { pos: p.toArray() as Vec3, rot, scale: s.toArray() as Vec3 };
}

/** Toca o clipe quadro a quadro e grava keyframes no formato do editor. */
function sampleClip(root: THREE.Object3D, clip: THREE.AnimationClip, rigs: Rig[], movers: { id: string; node: THREE.Object3D }[]): { tracks: Track[]; end: number } {
	const mixer = new THREE.AnimationMixer(root);
	mixer.clipAction(clip).play();
	const frames = Math.min(MAX_FRAMES, Math.max(1, Math.round(clip.duration * IMPORT_FPS)));
	const tracks = new Map<string, Track>();
	const put = (object: string, bone: string | undefined, frame: number, t: Transform): void => {
		for (const prop of ['pos', 'rot', 'scale'] as const) {
			const key = [object, bone, prop].join('|');
			if (!tracks.has(key)) tracks.set(key, { object, bone, prop, keys: [] });
			tracks.get(key)!.keys.push({ frame, value: t[prop], ease: 'linear' });
		}
	};
	const last = (object: string, bone: string | undefined): Vec3 | undefined => tracks.get([object, bone, 'rot'].join('|'))?.keys.at(-1)?.value;
	for (let f = 0; f <= frames; f++) {
		// O último instante de um clipe em laço já é o primeiro de novo
		mixer.setTime(Math.min(f / IMPORT_FPS, clip.duration - 1e-4));
		root.updateMatrixWorld(true);
		for (const r of rigs) {
			const inv = r.matrix.clone().invert();
			const pose = r.bones.map((b, i) => inv.clone().multiply(r.skeleton.bones[i]!.matrixWorld).multiply(r.skeleton.boneInverses[i]!).multiply(new THREE.Matrix4().makeTranslation(...b.head)));
			r.bones.forEach((b, i) => {
				const p = r.bones.findIndex((x) => x.name === b.parent);
				const t = decompose(p >= 0 ? pose[p]!.clone().invert().multiply(pose[i]!) : pose[i]!, last(r.id, b.name));
				const rest = p >= 0 ? r.bones[p]!.head : [0, 0, 0];
				put(r.id, b.name, f + 1, { ...t, pos: t.pos.map((x, k) => x - (b.head[k]! - rest[k]!)) as Vec3 });
			});
		}
		for (const m of movers) put(m.id, undefined, f + 1, decompose(m.node.matrixWorld, last(m.id, undefined)));
	}
	mixer.stopAllAction();
	root.updateMatrixWorld(true);
	// O que não se mexe não precisa de keyframe em todo quadro
	const list = [...tracks.values()].flatMap((t) => {
		const still = t.keys.every((k) => k.value.every((x, i) => Math.abs(x - t.keys[0]!.value[i]!) < 1e-5));
		const rest = t.prop === 'scale' ? 1 : 0;
		if (!still) return [t];
		return t.bone !== undefined && t.keys[0]!.value.some((x) => Math.abs(x - rest) > 1e-4) ? [{ ...t, keys: [t.keys[0]!] }] : [];
	});
	return { tracks: list, end: frames + 1 };
}

/** Converte tudo que é malha; cada malha vira um objeto com a transformação do mundo já resolvida. */
export function importScene(root: THREE.Object3D, name: string, clips: readonly THREE.AnimationClip[] = []): Imported {
	root.updateMatrixWorld(true);
	const out: Imported = { objects: [], materials: [], images: [], tracks: [], end: 0 };
	const rigs = new Map<THREE.Skeleton, Rig>();
	const movers: { id: string; node: THREE.Object3D }[] = [];
	const images = new Map<string, ImageDoc | null>();
	const materials = new Map<string, MaterialDoc>();
	const toImage = (t: THREE.Texture | null | undefined, label: string, opaque: boolean): ImageDoc | null => {
		if (!t) return null;
		const key = t.source.uuid + t.colorSpace + opaque;
		if (!images.has(key)) {
			const im = imageDoc(t, t.name || label, opaque);
			images.set(key, im);
			if (im) out.images.push(im);
		}
		return images.get(key)!;
	};
	const toMaterial = (m: THREE.Material, vertexColors: boolean): MaterialDoc => {
		const hit = materials.get(m.uuid);
		if (hit) return hit;
		const s = m as THREE.MeshPhysicalMaterial;
		const label = m.name || 'Material';
		const g: ShaderGraph = defaultGraph({
			color: '#' + (s.color?.getHexString() ?? 'cccccc'),
			metallic: s.metalness ?? 0,
			roughness: s.roughness ?? 0.6,
			alpha: m.transparent ? m.opacity : 1,
			emission: '#' + (s.emissive?.getHexString() ?? 'ffffff'),
			emissionStrength: s.emissive && s.emissive.getHex() ? s.emissiveIntensity : 0,
			coat: s.clearcoat ?? 0,
			transmission: s.transmission ?? 0
		});
		const plug = (t: THREE.Texture | null | undefined, input: string, y: number, channel?: 'x' | 'y' | 'z'): void => {
			// O editor tem um mapa UV só: textura presa a outro mapa sairia no lugar errado
			if (t?.channel) return;
			const im = toImage(t, label + ' ' + input, input !== 'color' || (!m.transparent && !m.alphaTest));
			if (!im) return;
			const node = createNode('image', newId('n'), channel ? -560 : -300, y, { image: im.id });
			g.nodes.push(node);
			let from = { id: node.id, out: 'color' };
			if (channel) {
				const sep = createNode('separate', newId('n'), -260, y);
				g.nodes.push(sep);
				g.links.push({ from: node.id, out: 'color', to: sep.id, in: 'vector' });
				from = { id: sep.id, out: channel };
			}
			if (input === 'normal') {
				const nm = createNode('normalMap', newId('n'), -260, y, { strength: s.normalScale?.x ?? 1 });
				node.x = -560;
				g.nodes.push(nm);
				g.links.push({ from: from.id, out: from.out, to: nm.id, in: 'color' });
				from = { id: nm.id, out: 'normal' };
			}
			g.links.push({ from: from.id, out: from.out, to: 'bsdf', in: input });
		};
		plug(s.map, 'color', -160);
		const colorLink = g.links.find((l) => l.to === 'bsdf' && l.in === 'color');
		if (colorLink && (m.transparent || m.alphaTest)) g.links.push({ from: colorLink.from, out: 'alpha', to: 'bsdf', in: 'alpha' });
		plug(s.roughnessMap, 'roughness', 60, 'y');
		plug(s.metalnessMap, 'metallic', 200, 'z');
		plug(s.normalMap, 'normal', 340);
		plug(s.emissiveMap, 'emission', 480);
		if (!s.map && vertexColors) {
			g.nodes.push(createNode('vertexColor', 'cor', -260, -120));
			g.links.push({ from: 'cor', out: 'color', to: 'bsdf', in: 'color' });
		}
		const doc = createMaterial(label, g);
		materials.set(m.uuid, doc);
		out.materials.push(doc);
		return doc;
	};
	const array = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): number[] => {
		const list = new Array<number>(a.count * a.itemSize);
		for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) list[i * a.itemSize + k] = a.getComponent(i, k);
		return list;
	};
	root.traverse((child) => {
		if (!(child instanceof THREE.Mesh) || child.name.startsWith('.')) return;
		const geo = child.geometry as THREE.BufferGeometry;
		const pos = geo.getAttribute('position');
		if (!pos) return;
		const list = (Array.isArray(child.material) ? child.material : [child.material]) as THREE.Material[];
		const colorAttr = geo.getAttribute('color');
		const std = list[0] as THREE.MeshStandardMaterial;
		const uvAttr = geo.getAttribute('uv');
		const uvs = uvAttr ? array(uvAttr) : null;
		// glTF conta V de cima para baixo; o editor usa V para cima
		if (uvs && [std.map, std.normalMap, std.roughnessMap, std.emissiveMap].some((t) => t && !t.flipY)) for (let i = 1; i < uvs.length; i += 2) uvs[i] = 1 - uvs[i]!;
		const positions = array(pos);
		const skinned = child instanceof THREE.SkinnedMesh && child.skeleton?.bones.length ? child : null;
		if (skinned) {
			const p = new THREE.Vector3();
			for (let i = 0; i < positions.length; i += 3) p.set(positions[i]!, positions[i + 1]!, positions[i + 2]!).applyMatrix4(skinned.bindMatrix).toArray(positions, i);
		}
		const mesh = fromTriangles({
			positions,
			indices: geo.index ? array(geo.index) : null,
			uvs,
			colors: colorAttr ? array(colorAttr) : null,
			colorSize: colorAttr?.itemSize,
			smooth: !std.flatShading,
			normals: geo.getAttribute('normal') ? array(geo.getAttribute('normal')) : null,
			materialOf: (t) => geo.groups.find((g) => t * 3 >= g.start && t * 3 < g.start + g.count)?.materialIndex ?? 0
		});
		if (!mesh.faces.length) return;
		let place: Partial<EdObject> = decompose(child.matrixWorld);
		if (skinned) {
			let rig = rigs.get(skinned.skeleton);
			if (!rig) {
				rig = importRig(skinned.skeleton);
				rigs.set(skinned.skeleton, rig);
				out.objects.push({ ...createObject('armature', name + ' (ossos)', { ...decompose(rig.matrix), bones: rig.bones, pose: {} }), id: rig.id });
			}
			const { bones, id } = rig;
			const [si, sw] = [geo.getAttribute('skinIndex'), geo.getAttribute('skinWeight')];
			// Cantos iguais foram soldados: liga cada vértice novo ao primeiro original na mesma posição
			const at = (x: number, y: number, z: number): string => [x, y, z].map((v) => v.toPrecision(6)).join();
			const source = new Map<string, number>();
			for (let i = pos.count - 1; i >= 0; i--) source.set(at(positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!), i);
			for (let v = 0; v < mesh.vertCount; v++) {
				const i = source.get(at(...mesh.getVert(v)))!;
				for (let k = 0; k < 4; k++) {
					const w = sw.getComponent(i, k);
					const b = bones[si.getComponent(i, k)];
					if (w > 0 && b) (mesh.groups[b.name] ??= new Array<number>(mesh.vertCount).fill(0))[v]! += w;
				}
			}
			place = { parent: id, armature: id };
		}
		// O GLTFLoader numera malhas com o nome do nó pai: volta ao nome original
		const label = child.parent?.name && child.name.startsWith(child.parent.name + '_') ? child.parent.name : child.name;
		const object = createObject('mesh', label || name, {
			mesh,
			...place,
			materials: list.map((m) => toMaterial(m, Boolean(colorAttr)).id)
		});
		out.objects.push(object);
		if (!skinned) movers.push({ id: object.id, node: child });
	});
	if (clips[0]) Object.assign(out, sampleClip(root, clips[0], [...rigs.values()], movers));
	return out;
}

/** Cena comum (materiais padrão, texturas assadas, ossos e animação) pronta para os exportadores. */
export async function buildExport(view: EditorViewport, renderer: WebGPURenderer, doc: EditorDoc, frame: number, bakeSize = 1024): Promise<{ scene: THREE.Scene; clips: THREE.AnimationClip[] }> {
	const scene = new THREE.Scene();
	const nodes = new Map<string, THREE.Object3D>();
	const bones = new Map<string, THREE.Bone[]>();
	const lookup = view.lookup(doc);
	const animated = doc.tracks.length > 0;
	const place = (n: THREE.Object3D, o: EdObject): void => {
		n.name = o.name;
		n.position.set(...o.pos);
		n.rotation.set(...o.rot);
		n.scale.set(...o.scale);
	};
	for (const o of doc.objects) {
		if (o.guide) continue;
		const n = new THREE.Group();
		place(n, o);
		if (o.kind === 'light' && o.light) {
			const l = o.light;
			const color = new THREE.Color(l.color);
			const light = l.type === 'sun' ? new THREE.DirectionalLight(color, l.power) : l.type === 'point' ? new THREE.PointLight(color, l.power * 0.08) : new THREE.SpotLight(color, l.power * 0.08, 0, (l.angle * Math.PI) / 360, 0.3);
			if (!(light instanceof THREE.PointLight)) {
				light.target.position.set(0, 0, -1);
				light.add(light.target);
			}
			n.add(light);
		} else if (o.kind === 'camera') n.add(new THREE.PerspectiveCamera(o.fov ?? 45, 16 / 9, 0.1, 500));
		else if (o.kind === 'armature' && o.bones) {
			const list = o.bones.map((b) => Object.assign(new THREE.Bone(), { name: b.name }));
			o.bones.forEach((b, i) => {
				const p = o.bones!.findIndex((x) => x.name === b.parent);
				const from = p >= 0 ? o.bones![p]!.head : [0, 0, 0];
				list[i]!.position.set(b.head[0] - from[0]!, b.head[1] - from[1]!, b.head[2] - from[2]!);
				(p >= 0 ? list[p]! : n).add(list[i]!);
			});
			bones.set(o.id, list);
		}
		n.visible = o.visible;
		nodes.set(o.id, n);
	}
	for (const o of doc.objects) if (!o.guide) ((o.parent && nodes.get(o.parent)) || scene).add(nodes.get(o.id)!);
	scene.updateMatrixWorld(true);

	const baked = new Map<string, THREE.Material>();
	for (const o of doc.objects) {
		if (o.kind !== 'mesh' || !o.mesh || !o.visible) continue;
		const shown = view.evaluated(doc, o, frame);
		if (!shown.faces.length) continue;
		const { geometry, buffers } = view.geometryOf(shown);
		geometry.deleteAttribute('vn');
		const list: THREE.Material[] = [];
		for (let i = 0; i < Math.max(1, o.materials.length); i++) {
			const m = doc.materials.find((x) => x.id === o.materials[i]);
			const needsBake = m && ['color', 'roughness', 'metallic', 'emission', 'normal'].some((k) => inputSource(m.graph, k).kind === 'bake');
			// Material assado depende da malha; o simples é reaproveitado
			const key = (m?.id ?? '-') + (needsBake ? o.id : '');
			if (!baked.has(key)) baked.set(key, await plainMaterial(view, renderer, doc, m, geometry, i, bakeSize, lookup));
			list.push(baked.get(key)!);
		}
		const usesColor = o.materials.some((id) => doc.materials.find((x) => x.id === id)?.graph.nodes.some((n) => n.type === 'vertexColor')) || (!o.materials.length && shown.color);
		if (!usesColor) geometry.deleteAttribute('color');
		const single = buffers.groups.every((g) => g.material === buffers.groups[0]?.material);
		const material = single ? list[Math.min(buffers.groups[0]?.material ?? 0, list.length - 1)]! : Array.from({ length: Math.max(...buffers.groups.map((g) => g.material)) + 1 }, (_, i) => list[Math.min(i, list.length - 1)]!);
		if (single) geometry.clearGroups();
		const holder = nodes.get(o.id)!;
		const arm = doc.objects.find((x) => x.id === o.armature);
		const rig = arm && bones.get(arm.id);
		if (arm?.bones && rig?.length) {
			const names = arm.bones.map((b) => b.name);
			view.skin(geometry, shown, buffers.vertOf, names);
			const mesh = new THREE.SkinnedMesh(geometry, material);
			mesh.name = o.name;
			holder.add(mesh);
			mesh.updateMatrixWorld(true);
			mesh.bind(new THREE.Skeleton(rig), mesh.matrixWorld.clone());
		} else {
			const mesh = new THREE.Mesh(geometry, material);
			mesh.name = o.name;
			holder.add(mesh);
		}
	}
	// Pose atual depois do vínculo, para a malha sair em repouso e o osso posado
	for (const o of doc.objects) o.bones?.forEach((b, i) => {
		const p = o.pose?.[b.name];
		const bone = bones.get(o.id)?.[i];
		if (!p || !bone) return;
		bone.position.add(new THREE.Vector3(...p.pos));
		bone.rotation.set(...p.rot);
		bone.scale.set(...p.scale);
	});
	return { scene, clips: animated ? [clip(doc, nodes, bones)] : [] };
}

function clip(doc: EditorDoc, nodes: Map<string, THREE.Object3D>, bones: Map<string, THREE.Bone[]>): THREE.AnimationClip {
	const tracks: THREE.KeyframeTrack[] = [];
	const frames = Array.from({ length: doc.end - doc.start + 1 }, (_, i) => doc.start + i);
	const poses = frames.map((f) => poseAt(doc, f));
	const times = frames.map((f) => (f - doc.start) / doc.fps);
	for (const t of doc.tracks) {
		const o = doc.objects.find((x) => x.id === t.object && !x.guide);
		if (!o) continue;
		const i = o.bones?.findIndex((b) => b.name === t.bone) ?? -1;
		const target = t.bone === undefined ? nodes.get(o.id) : bones.get(o.id)?.[i];
		if (!target) continue;
		const rest = t.bone === undefined ? new THREE.Vector3() : target.position.clone().sub(new THREE.Vector3(...(o.pose?.[t.bone]?.pos ?? [0, 0, 0])));
		const values = poses.map((d) => {
			const x = d.objects.find((y) => y.id === o.id)!;
			return (t.bone === undefined ? x : x.pose![t.bone]!)[t.prop];
		});
		if (t.prop === 'rot') tracks.push(new THREE.QuaternionKeyframeTrack(target.uuid + '.quaternion', times, values.flatMap((r) => new THREE.Quaternion().setFromEuler(new THREE.Euler(...r)).toArray())));
		else if (t.prop === 'pos') tracks.push(new THREE.VectorKeyframeTrack(target.uuid + '.position', times, values.flatMap((p) => [p[0] + rest.x, p[1] + rest.y, p[2] + rest.z])));
		else tracks.push(new THREE.VectorKeyframeTrack(target.uuid + '.scale', times, values.flat()));
	}
	return new THREE.AnimationClip('Animação', -1, tracks);
}

async function plainMaterial(view: EditorViewport, renderer: WebGPURenderer, doc: EditorDoc, m: MaterialDoc | undefined, geometry: THREE.BufferGeometry, slot: number, size: number, lookup: ReturnType<EditorViewport['lookup']>): Promise<THREE.Material> {
	const mat = new THREE.MeshPhysicalMaterial({ color: '#ffffff', roughness: 0.6, side: THREE.DoubleSide });
	mat.name = m?.name ?? 'Material';
	if (!m) {
		mat.vertexColors = true;
		return mat;
	}
	const g = m.graph;
	const num = (key: string): number | null => {
		const s = inputSource(g, key);
		return s.kind === 'const' ? Number(s.value) : null;
	};
	const canvasTexture = (data: Uint8ClampedArray<ArrayBuffer>, srgb: boolean): THREE.CanvasTexture => {
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = size;
		canvas.getContext('2d')!.putImageData(new ImageData(data, size, size), 0, 0);
		const tex = new THREE.CanvasTexture(canvas);
		tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
		return tex;
	};
	const map = async (key: 'color' | 'emission'): Promise<THREE.Texture | null> => {
		const s = inputSource(g, key);
		if (s.kind === 'const') return null;
		if (s.kind === 'image') {
			const im = doc.images.find((x) => x.id === s.image);
			if (im?.srgb) return view.texture(im);
		}
		return canvasTexture(await bakeInput(renderer, geometry, g, key === 'emission' ? 'emissive' : 'color', size, lookup, slot), true);
	};
	const link = g.links.find((l) => l.to === 'bsdf' && l.in === 'color');
	if (g.nodes.find((n) => n.id === link?.from)?.type === 'vertexColor') mat.vertexColors = true;
	else {
		mat.map = await map('color');
		const s = inputSource(g, 'color');
		if (s.kind === 'const') mat.color.set(String(s.value));
	}
	const [rough, metal] = [num('roughness'), num('metallic')];
	if (rough !== null) mat.roughness = rough;
	if (metal !== null) mat.metalness = metal;
	if (rough === null || metal === null) {
		// glTF guarda rugosidade no verde e metálico no azul da mesma imagem
		const packed = new Uint8ClampedArray(size * size * 4).fill(255);
		const r = rough === null ? await bakeInput(renderer, geometry, g, 'roughness', size, lookup, slot) : null;
		const k = metal === null ? await bakeInput(renderer, geometry, g, 'metallic', size, lookup, slot) : null;
		for (let i = 0; i < packed.length; i += 4) {
			packed[i + 1] = r ? r[i]! : Math.round(rough! * 255);
			packed[i + 2] = k ? k[i]! : Math.round(metal! * 255);
		}
		mat.roughnessMap = mat.metalnessMap = canvasTexture(packed, false);
		mat.roughness = mat.metalness = 1;
	}
	const strength = num('emissionStrength') ?? 1;
	if (strength > 0) {
		mat.emissiveMap = await map('emission');
		const s = inputSource(g, 'emission');
		mat.emissive.set(s.kind === 'const' ? String(s.value) : '#ffffff');
		mat.emissiveIntensity = mat.emissiveMap && s.kind === 'bake' ? 1 : strength;
	}
	const nl = g.links.find((l) => l.to === 'bsdf' && l.in === 'normal');
	const nn = g.nodes.find((n) => n.id === nl?.from);
	const ns = inputSource(g, 'normal');
	if (nn?.type === 'normalMap' && ns.kind === 'image') {
		const im = doc.images.find((x) => x.id === ns.image);
		if (im) mat.normalMap = view.texture(im);
		mat.normalScale.setScalar(Number(nn.values.strength ?? 1));
	} else if (nn?.type === 'bump') mat.normalMap = canvasTexture(heightToNormal(await bakeInput(renderer, geometry, g, 'height', size, lookup, slot), size), false);
	const alpha = num('alpha');
	if (alpha === null) {
		mat.transparent = true;
		const from = g.links.find((l) => l.to === 'bsdf' && l.in === 'alpha')!;
		// Cor e alfa da mesma imagem já saem juntos; senão, junta os dois numa textura
		if (inputSource(g, 'color').kind !== 'image' || from.from !== link?.from || from.out !== 'alpha') {
			const opacity = await bakeInput(renderer, geometry, g, 'alpha', size, lookup, slot);
			const color = await bakeInput(renderer, geometry, g, 'color', size, lookup, slot);
			for (let i = 0; i < color.length; i += 4) color[i + 3] = opacity[i]!;
			mat.map = canvasTexture(color, true);
			mat.color.set('#ffffff');
			mat.vertexColors = false;
		}
	} else if (alpha < 1) {
		mat.transparent = true;
		mat.opacity = alpha;
	}
	mat.clearcoat = num('coat') ?? 0;
	mat.clearcoatRoughness = num('coatRoughness') ?? 0;
	mat.transmission = num('transmission') ?? 0;
	mat.ior = num('ior') ?? 1.5;
	return mat;
}
