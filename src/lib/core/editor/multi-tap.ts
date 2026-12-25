/** Reconhece toques curtos com dois ou três dedos, sem confundir com pinça ou arrasto. */
export class MultiTap {
	private readonly down = new Map<number, { x: number; y: number }>();
	private fingers = 0;
	private start = 0;
	private moved = false;

	constructor(private readonly maxMs = 300, private readonly slop = 12) {}

	press(id: number, x: number, y: number, now: number): void {
		if (!this.down.size) {
			this.fingers = 0;
			this.start = now;
			this.moved = false;
		}
		this.down.set(id, { x, y });
		this.fingers = Math.max(this.fingers, this.down.size);
	}

	move(id: number, x: number, y: number): void {
		const p = this.down.get(id);
		if (p && Math.hypot(x - p.x, y - p.y) > this.slop) this.moved = true;
	}

	/** Quantos dedos tocaram juntos, quando o último sai; 0 se não foi um toque. */
	release(id: number, now: number): number {
		if (!this.down.delete(id) || this.down.size) return 0;
		return !this.moved && now - this.start <= this.maxMs && this.fingers > 1 ? this.fingers : 0;
	}

	cancel(): void {
		this.down.clear();
		this.moved = true;
	}
}
