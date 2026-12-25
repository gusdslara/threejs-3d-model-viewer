import type { RuntimeCapabilities } from '$lib/core/domain/capabilities';

export interface CapabilitiesPort {
	detect(): Promise<RuntimeCapabilities>;
}
