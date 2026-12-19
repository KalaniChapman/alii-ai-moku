// Quick battle odds for the computer players. It fights the same rounds as combat.ts, but
// on counts of units instead of the units themselves and without recording the dice, which
// makes it many times faster. tests/strategist.test.ts checks the two agree.

import { nextFloat, type Rng } from "./rng";
import { UNIT_STATS, type UnitType } from "./rules";

// In the usual casualty order: the first to fall comes first
const ORDER: UnitType[] = ["pololu", "pikoi", "ihe", "koa", "maa", "lua", "alii"];
const [POLOLU, PIKOI, IHE, KOA, MAA, LUA, ALII] = [0, 1, 2, 3, 4, 5, 6];
export type Counts = number[];

export function countsOf(units: { type: UnitType }[]): Counts {
	const c = [0, 0, 0, 0, 0, 0, 0];
	for (const u of units) c[ORDER.indexOf(u.type)]++;
	return c;
}

const p = (need: number) => (13 - need) / 12;
const P = {
	ihe: p(UNIT_STATS.ihe.missile!), maa: p(UNIT_STATS.maa.missile!), aliiShot: p(UNIT_STATS.alii.missile!),
	trip: p(UNIT_STATS.pikoi.missile!), finish: p(UNIT_STATS.pikoi.melee!),
	pololu: p(UNIT_STATS.pololu.melee!), koa: p(UNIT_STATS.koa.melee!), alii: p(UNIT_STATS.alii.melee!),
};
const LUA_CHANCE = (round: number) => p(round >= 4 ? 3 : 7 - round);

// What a unit is worth when it's lost: roughly its price, and far more for the aliʻi
export const WORTH = [2, 3, 4, 4, 5, 7, 24];
export const worthOf = (c: Counts): number => c.reduce((s, n, i) => s + n * WORTH[i], 0);
export const sizeOf = (c: Counts): number => c.reduce((s, n) => s + n, 0);

// A force's punch: numbers times hits (both matter, as each unit is also a life)
const PUNCH = [0.33, 0.45, 0.48, 0.5, 0.58, 0.75, 0.8];
export const punch = (c: Counts): number => sizeOf(c) * c.reduce((s, n, i) => s + n * PUNCH[i], 0);

const total = (c: Counts) => c[0] + c[1] + c[2] + c[3] + c[4] + c[5] + c[6];

function hits(rng: Rng, n: number, chance: number): number {
	let h = 0;
	for (let i = 0; i < n; i++) if (nextFloat(rng) < chance) h++;
	return h;
}

function fall(c: Counts, n: number): void {
	for (let i = 0; i < 7 && n > 0; i++) {
		const k = Math.min(n, c[i]);
		c[i] -= k;
		n -= k;
	}
}

// The first n in casualty order, by type
function first(c: Counts, n: number): Counts {
	return c.map((have) => {
		const k = Math.min(n, have);
		n -= k;
		return k;
	});
}

function round(rng: Rng, a: Counts, d: Counts, n: number, aHolds: boolean): void {
	const shoot = (c: Counts) => hits(rng, c[IHE], P.ihe) + hits(rng, c[MAA], P.maa) + (n === 1 ? hits(rng, c[ALII], P.aliiShot) : 0);
	const aShots = aHolds ? 0 : shoot(a);
	const aTrips = aHolds ? 0 : hits(rng, a[PIKOI], P.trip);
	const dShots = shoot(d);
	const dTrips = hits(rng, d[PIKOI], P.trip);
	fall(d, aShots);
	fall(a, dShots);
	const dDown = first(d, aTrips);
	const aDown = first(a, dTrips);
	const strike = (c: Counts, down: Counts) =>
		hits(rng, c[POLOLU] - down[POLOLU], P.pololu) + hits(rng, c[KOA] - down[KOA], P.koa) + hits(rng, c[LUA] - down[LUA], LUA_CHANCE(n)) + hits(rng, c[ALII] - down[ALII], P.alii);
	const aKills = aHolds ? 0 : strike(a, aDown);
	const dKills = strike(d, dDown);
	for (let i = 0; i < 7; i++) {
		d[i] -= hits(rng, dDown[i], P.finish);
		a[i] -= hits(rng, aDown[i], P.finish);
	}
	fall(d, aKills);
	fall(a, dKills);
}

export interface Odds {
	win: number; // the attackers end up with the moku
	left: Counts; // the attackers left, on average, when they win
	lost: number; // worth of the attackers lost, on average
	killed: number; // worth of the defenders lost, on average
	aliiFalls: number; // chance the attackers' aliʻi falls
}

const cache = new Map<string, Odds>();

// Odds of a land battle, or of a landing met by the defenders' free attack
export function odds(a: Counts, d: Counts, landing: boolean, runs = Math.max(16, 60 - Math.floor((total(a) + total(d)) / 3))): Odds {
	const key = `${a}|${d}|${landing}`;
	const known = cache.get(key);
	if (known) return known;
	const rng = { state: 777 };
	const out: Odds = { win: 0, left: [0, 0, 0, 0, 0, 0, 0], lost: 0, killed: 0, aliiFalls: 0 };
	const aWorth = worthOf(a);
	const dWorth = worthOf(d);
	for (let i = 0; i < runs; i++) {
		const x = a.slice();
		const y = d.slice();
		if (landing) round(rng, x, y, 1, true);
		for (let n = 1; n <= 50 && total(x) && total(y); n++) round(rng, x, y, n, false);
		if (total(x) && !total(y)) {
			out.win++;
			for (let t = 0; t < 7; t++) out.left[t] += x[t];
		}
		out.lost += aWorth - worthOf(x);
		out.killed += dWorth - worthOf(y);
		if (a[ALII] && !x[ALII]) out.aliiFalls++;
	}
	if (out.win) out.left = out.left.map((n) => Math.round(n / out.win));
	out.win /= runs;
	out.lost /= runs;
	out.killed /= runs;
	out.aliiFalls /= runs;
	if (cache.size > 20_000) cache.clear();
	cache.set(key, out);
	return out;
}

// A rough chance of winning from the two sides' punch alone: for the many small judgements
// that don't need the dice
export function roughWin(attack: number, defend: number): number {
	if (defend <= 0) return 1;
	const r = (attack / defend) ** 1.7;
	return r / (1 + r);
}
