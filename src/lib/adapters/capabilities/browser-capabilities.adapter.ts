import { classifyTier, type RuntimeCapabilities } from '$lib/core/domain/capabilities';
import type { CapabilitiesPort } from '$lib/ports/capabilities.port';

export class BrowserCapabilitiesAdapter implements CapabilitiesPort {
	async detect(): Promise<RuntimeCapabilities> {
		let webgpu = false;
		let shaderF16 = false;
		let maxBufferSizeMb = 0;

		try {
			const gpu = (navigator as Navigator & {
				gpu?: {
					requestAdapter(options?: { powerPreference?: string }): Promise<{
						features: Set<string>;
						limits: { maxBufferSize: number };
					} | null>;
				};
			}).gpu;
			if (gpu) {
				const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
				if (adapter) {
					webgpu = true;
					shaderF16 = adapter.features.has('shader-f16');
					maxBufferSizeMb = Math.round(adapter.limits.maxBufferSize / (1024 * 1024));
				}
			}
		} catch {
			webgpu = false;
		}

		let webgl2 = false;
		try {
			const canvas = document.createElement('canvas');
			webgl2 = Boolean(canvas.getContext('webgl2'));
		} catch {
			webgl2 = false;
		}

		const crossOriginIsolated = Boolean(globalThis.crossOriginIsolated);
		const opfs = typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function';
		const indexedDb = typeof indexedDB !== 'undefined';
		const deviceMemoryGb =
			typeof (navigator as Navigator & { deviceMemory?: number }).deviceMemory === 'number'
				? (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? null
				: null;

		// O iPad se apresenta como Mac, mas só ele tem tela multitoque
		const mobile =
			/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ||
			(/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

		return {
			webgpu,
			shaderF16,
			webgl2,
			crossOriginIsolated,
			opfs,
			indexedDb,
			maxBufferSizeMb,
			deviceMemoryGb,
			mobile,
			tier: classifyTier({ webgpu, crossOriginIsolated })
		};
	}
}
