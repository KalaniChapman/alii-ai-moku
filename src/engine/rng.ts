// Deterministic random numbers. The generator state lives inside GameState,
// so any resolution can be replayed exactly (needed for server-side resolution
// and for debugging a reported game).

export interface Rng {
	state: number;
}

// mulberry32: small, fast, good enough for dice
export function nextFloat(rng: Rng): number {
	rng.state = (rng.state + 0x6d2b79f5) >>> 0;
	let t = rng.state;
	t = Math.imul(t ^ (t >>> 15), t | 1);
	t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// Roll one die with the given number of sides (default d12, as in the rules)
export function roll(rng: Rng, sides = 12): number {
	return Math.floor(nextFloat(rng) * sides) + 1;
}

export function shuffle<T>(rng: Rng, items: T[]): T[] {
	const a = items.slice();
	for (let i = a.length - 1; i > 0; i--) {
		const j = Math.floor(nextFloat(rng) * (i + 1));
		[a[i], a[j]] = [a[j], a[i]];
	}
	return a;
}
