// The computer player that plays to win. It fills the seats set to "The computer".
// (Someone who has gone quiet is stood in for by the cautious one in bot.ts instead.)
//
// Like any player it sees only the board: not the dice, nor anyone's orders. Each turn it
// lists what its forces could do (march, attack, land from the sea, join up), scores each by
// the same battle odds players are shown, and takes the best, again and again, until
// nothing is worth doing. A move's score is the moku it would win, what each side would
// lose, and how much weaker it would leave the moku the force came from.
//
// It has to be quick: online, all the computers' turns run on the server within one request.

import { hasBeach, isPlanet, landNeighbours, MOKU, moku, region, seaNeighbours, type RegionId } from "./board";
import { botHiring, threat, towardsHome } from "./bot";
import { DEFAULT_STANDING } from "./battles";
import { aliiMoveCount, BASE_WAA_RANGE, emptyOrders, previewOrders, WAA_ACTION_LIMIT, WAA_ACTIONS_PER_MOVE } from "./kauwela";
import { canHire, costOf, emptyHiring, grantFor, placementPool, previewConsolidation, promotionFor, validateHiring } from "./makahiki";
import { countsOf, odds, punch, roughWin, sizeOf, type Counts } from "./odds";
import type { Rng } from "./rng";
import { aliiAttackCount, VICTORY_MOKU, WAA_STATS, type UnitType, type WaaType } from "./rules";
import type { GameState, HiringOrder, KauwelaOrders, PlayerId, Unit, Waa, WaaAction } from "./types";

// How it plays. Tuned by having versions of it play each other (tools/bot_league.ts).
export interface Temper {
	win: number; // the least chance of winning it will attack on
	aliiWin: number; // and with its aliʻi in the force
	fear: number; // how likely it thinks an enemy who could attack a moku is to do it
	land: number; // what holding a moku is worth, in puaʻa
	kills: number; // what killing a puaʻa's worth of enemies is worth
	sea: boolean; // whether it uses its waʻa
	aliiSea: boolean; // and whether its aliʻi sails with them
	fleet: number; // how many waʻa's worth of troops it will carry from one place
	koa: number; // of what it hires, the share in stronger units than pololū
	guard: boolean; // whether it keeps its aliʻi with its troops, never left on its own
	far: boolean; // whether it ships idle troops to a front too far to reach in one Kauwela, over several
	gather: boolean; // whether a march takes along its units where it lands, or passes, as one force
	scuttle: boolean; // whether it scuttles waʻa it can't fill when enemies could take them
}
export const TEMPER: Temper = { win: 0.5, aliiWin: 0.9, fear: 0.35, land: 10, kills: 1, sea: true, aliiSea: true, fleet: 4, koa: 0.15, guard: true, scuttle: true, far: true, gather: true };

// Units an aliʻi should never be left with fewer of
const GUARDS = 2;

const ALII_AT = 6;

// The board as one player sees it, indexed for quick lookups
class View {
	readonly at = new Map<RegionId, Unit[]>(); // every unit ashore
	readonly aboard = new Map<string, Unit[]>();
	readonly mine: RegionId[] = [];
	readonly held = new Map<PlayerId, number>(); // moku held by each player
	readonly planet: boolean; // Planet Hawaiʻi: the sea wraps round

	constructor(readonly s: GameState, readonly pid: PlayerId, readonly t: Temper) {
		this.planet = isPlanet(s);
		for (const u of Object.values(s.units)) {
			const [map, key] = u.location.at === "moku" ? [this.at, u.location.moku] : [this.aboard, u.location.waa];
			const list = map.get(key);
			if (list) list.push(u);
			else map.set(key, [u]);
		}
		for (const m of MOKU) {
			const o = s.owner[m.id];
			if (o === null) continue;
			this.held.set(o, (this.held.get(o) ?? 0) + 1);
			if (o === pid) this.mine.push(m.id);
		}
	}

	enemies(m: RegionId): Unit[] {
		return (this.at.get(m) ?? []).filter((u) => u.owner !== this.pid);
	}

	// The board doesn't change while a turn is being planned, so each of these is worked out once
	private readonly dangersKnown = new Map<string, number[]>();
	private fleetsKnown: { sea: RegionId; moku: RegionId | null; punch: number }[] | null = null;
	private readonly afloatKnown = new Map<RegionId, number>();

	// Enemy waʻa that could be used this Kauwela, with the punch of the troops aboard or beside them
	enemyFleets(): { sea: RegionId; moku: RegionId | null; punch: number }[] {
		return (this.fleetsKnown ??= Object.values(this.s.waa).flatMap((w) => {
			if (w.owner === this.pid) return [];
			const crew = (w.position.state === "sea" ? this.aboard.get(w.id) ?? [] : this.enemies(w.position.moku)).slice(0, WAA_STATS[w.type].capacity);
			return crew.length ? [{ sea: w.position.sea, moku: w.position.state === "beached" ? w.position.moku : null, punch: punch(countsOf(crew)) }] : [];
		}));
	}

	// Enemy units aboard waʻa at sea in a zone
	enemiesAfloat(z: RegionId): number {
		let n = this.afloatKnown.get(z);
		if (n === undefined) {
			n = 0;
			for (const w of Object.values(this.s.waa)) if (w.owner !== this.pid && w.position.state === "sea" && w.position.sea === z) n += this.aboard.get(w.id)?.length ?? 0;
			this.afloatKnown.set(z, n);
		}
		return n;
	}

	// Whether enemy waʻa with troops could reach this sea zone this Kauwela: then an empty waʻa
	// there, sailed by the makaʻāinana, would be theirs for the taking
	private readonly nearKnown = new Map<RegionId, boolean>();
	fleetNear(z: RegionId): boolean {
		let near = this.nearKnown.get(z);
		if (near === undefined) {
			const zones = new Set([z]);
			for (let d = 0, edge = [z]; d < BASE_WAA_RANGE; d++) {
				const next: RegionId[] = [];
				for (const x of edge) for (const n of seaNeighbours(x, this.planet)) if (!zones.has(n)) {
					zones.add(n);
					next.push(n);
				}
				edge = next;
			}
			near = this.enemyFleets().some((f) => zones.has(f.sea));
			this.nearKnown.set(z, near);
		}
		return near;
	}

	// Enemy forces that could attack a moku this Kauwela, strongest first, as their punch
	dangers(m: RegionId, without?: RegionId): number[] {
		const key = `${m}|${without ?? ""}`;
		const known = this.dangersKnown.get(key);
		if (known) return known;
		const out: number[] = [];
		for (const n of landNeighbours(m)) {
			if (n === without) continue;
			const e = this.enemies(n);
			if (e.length) out.push(punch(countsOf(e)));
		}
		// waʻa that could land here, at two thirds: landing is hard
		const beaches = new Set(moku(m).beaches.map((b) => b.sea));
		for (const f of this.enemyFleets()) if (beaches.has(f.sea) || seaNeighbours(f.sea, this.planet).some((z) => beaches.has(z))) out.push(f.punch * 0.66);
		out.sort((a, b) => b - a);
		this.dangersKnown.set(key, out);
		return out;
	}

	// The chance a force keeps a moku until the round is out
	keeps(m: RegionId, force: number, without?: RegionId): number {
		let p = 1;
		for (const d of this.dangers(m, without).slice(0, 3)) p *= 1 - this.t.fear * roughWin(d, force);
		return p;
	}

	// What a moku is worth to hold
	worth(m: RegionId): number {
		const r = moku(m);
		let v = this.t.land * (r.income === 3 ? 1 : 0.5);
		const owner = this.s.owner[m];
		if (owner !== null && owner !== this.pid) v += 4 + ((this.held.get(owner) ?? 0) >= VICTORY_MOKU - 6 ? 8 : 0); // and it's one fewer for them
		const island = MOKU.filter((x) => x.island === r.island);
		const ours = island.filter((x) => this.s.owner[x.id] === this.pid).length;
		if (island.length > 3) v += (5 * ours) / island.length; // whole islands bring mana
		if (this.mine.length >= VICTORY_MOKU - 6) v += 6;
		return v;
	}

	prizes(m: RegionId): number {
		return Object.values(this.s.waa).filter((w) => w.owner !== this.pid && w.position.state === "beached" && w.position.moku === m).length;
	}
}

interface Plan {
	score: number;
	units: Unit[];
	from: RegionId | null; // null: from a waʻa at sea
	path: RegionId[]; // by land: from where they are, or on from the last landing
	waa?: Waa; // or by waʻa
	legs?: Leg[]; // its landings, one after another
	to: RegionId;
}

// One landing: the sea zones sailed through, then the moku the waʻa beaches at (none: it
// stays at sea, on its way somewhere further)
interface Leg {
	sail: RegionId[];
	to?: RegionId;
}
const places = (p: Plan): RegionId[] => [...(p.legs ?? []).flatMap((l) => (l.to ? [l.to] : [])), ...p.path, p.to];

// A few sensible sizes of force to send from one place: one scout, the pick of the units, all of them
function forces(units: Unit[], cap = Infinity): Unit[][] {
	const strong = units.slice().sort((a, b) => rank(b.type) - rank(a.type));
	const out: Unit[][] = [];
	for (const n of new Set([1, 2, 3, Math.ceil(units.length / 2), Math.ceil((units.length * 3) / 4), units.length - 1, units.length])) {
		if (n < 1 || n > units.length || n > cap) continue;
		out.push(n <= 2 && n < units.length ? strong.slice(-n) : strong.slice(0, n));
	}
	if (units.length > cap) out.push(strong.slice(0, cap));
	return out;
}
const RANK: Record<UnitType, number> = { pololu: 0, pikoi: 1, ihe: 2, koa: 3, maa: 4, lua: 5, alii: 6 };
const rank = (t: UnitType) => RANK[t];
const minus = (all: Unit[], some: Unit[]) => all.filter((u) => !some.includes(u));

// The worth of one attack, or of walking into an undefended moku
function attackScore(v: View, force: Counts, target: RegionId, origin: RegionId | null, landing: boolean, defenders = countsOf(v.enemies(target))): { score: number; win: number; left: Counts; alii: number } {
	const t = v.t;
	const alii = force[ALII_AT] > 0;
	if (!sizeOf(defenders)) {
		const keep = v.keeps(target, punch(force));
		// left empty it would stay ours too, if no one comes: what counts is the moku changing hands
		return { score: v.worth(target) * (0.35 + 0.65 * keep) + 3 * v.prizes(target) - (alii ? 30 * (1 - keep) : 0), win: 1, left: force, alii: 0 };
	}
	const none = { score: -Infinity, win: 0, left: force, alii: 0 };
	const quick = roughWin(punch(force), punch(defenders) * (landing ? 1.6 : 1));
	if (quick < t.win * 0.6) return none;
	const o = odds(force, defenders, landing);
	if (o.win < (alii ? t.aliiWin : t.win)) return none;
	const keep = v.keeps(target, punch(o.left), origin ?? undefined);
	const score = o.win * (v.worth(target) * (0.35 + 0.65 * keep) + 3 * v.prizes(target)) + t.kills * o.killed - o.lost + (o.win - 0.5) * 2 - (alii ? 10 * (1 - keep) : 0);
	return { score, win: o.win, left: o.left, alii: o.aliiFalls };
}

// What it costs to take units away from where they are
function exposure(v: View, from: RegionId, all: Unit[], leaving: Unit[]): number {
	const before = v.keeps(from, punch(countsOf(all)));
	const after = v.keeps(from, punch(countsOf(minus(all, leaving))));
	const alii = all.some((u) => u.type === "alii") && !leaving.some((u) => u.type === "alii");
	// an aliʻi left with hardly anyone is in danger next round, wherever the enemy is now
	const guards = all.length - leaving.length - 1;
	const alone = alii && v.t.guard ? 8 * Math.max(0, Math.min(GUARDS, all.length - 1) - guards) : 0;
	return (v.worth(from) + (alii ? 30 : 0)) * (before - after) + alone;
}

// The steps from each of a player's moku to the nearest place there's something to do:
// a border, or, on an island with nothing left to take, a beach with a waʻa
function toTheFront(v: View, owned: Set<RegionId>): Map<RegionId, number> {
	const dist = new Map<RegionId, number>();
	const spread = (seeds: RegionId[]) => {
		for (const m of seeds) if (!dist.has(m)) dist.set(m, 0);
		for (const queue = seeds.slice(); queue.length; ) {
			const m = queue.shift()!;
			for (const n of landNeighbours(m)) {
				if (!owned.has(n) || dist.has(n)) continue;
				dist.set(n, dist.get(m)! + 1);
				queue.push(n);
			}
		}
	};
	spread([...owned].filter((m) => landNeighbours(m).some((n) => !owned.has(n))));
	if (v.t.sea) spread(Object.values(v.s.waa).filter((w) => w.owner === v.pid && w.position.state === "beached" && owned.has(w.position.moku) && !dist.has(w.position.moku)).map((w) => (w.position as { moku: RegionId }).moku));
	return dist;
}

// What some units would add to a force already in a moku: to holding it, and to attacking from it
function joinGain(v: View, to: RegionId, there: Unit[], more: Unit[], taken: Set<RegionId>): number {
	const now = punch(countsOf(there));
	const then = punch(countsOf([...there, ...more]));
	let attack = 0;
	for (const x of landNeighbours(to)) {
		if (v.s.owner[x] === v.pid || taken.has(x)) continue;
		const foe = punch(countsOf(v.enemies(x)));
		attack = Math.max(attack, (roughWin(then, foe) - roughWin(now, foe)) * v.worth(x) * 0.5);
	}
	return attack + v.worth(to) * (v.keeps(to, then) - v.keeps(to, now));
}

// A player's land in pieces that join up, and whether each has a border with anyone else
function pieces(owned: Set<RegionId>): { moku: RegionId[]; border: boolean }[] {
	const out: { moku: RegionId[]; border: boolean }[] = [];
	const seen = new Set<RegionId>();
	for (const m of owned) {
		if (seen.has(m)) continue;
		const part = [m];
		seen.add(m);
		for (let i = 0; i < part.length; i++) for (const n of landNeighbours(part[i])) if (owned.has(n) && !seen.has(n)) {
			seen.add(n);
			part.push(n);
		}
		out.push({ moku: part, border: part.some((x) => landNeighbours(x).some((n) => !owned.has(n))) });
	}
	return out;
}

// Where a waʻa can get to from a sea zone, and how: each zone within range, by a way with no
// stronger enemy on it. (One on a beach has to launch first, so its own zone must be clear.)
function reach(v: View, start: RegionId, launching: boolean, force: number, range = BASE_WAA_RANGE): Map<RegionId, RegionId[]> {
	const clear = (z: RegionId) => {
		if ((region(z) as { channel?: boolean }).channel) return true;
		return v.enemiesAfloat(z) * 1.6 <= force;
	};
	const out = new Map<RegionId, RegionId[]>();
	if (launching && !clear(start)) return out;
	out.set(start, []);
	for (let d = 0, edge = [start]; d < range && edge.length; d++) {
		const next: RegionId[] = [];
		for (const z of edge) for (const n of seaNeighbours(z, v.planet)) {
			if (out.has(n) || !clear(n)) continue;
			out.set(n, [...out.get(z)!, n]);
			next.push(n);
		}
		edge = next;
	}
	return out;
}

// The chance a fleet is caught and beaten at sea on its way: by enemy waʻa already out, or
// ones that could put out with the troops beside them. (No one can be fought in a channel.)
function seaRisk(v: View, zones: RegionId[], force: number): number {
	let worst = 0;
	for (const f of v.enemyFleets()) {
		if (zones.some((z) => !(region(z) as { channel?: boolean }).channel && (z === f.sea || seaNeighbours(z, v.planet).includes(f.sea)))) worst = Math.max(worst, f.punch);
	}
	worst = worst ? roughWin(worst, force) : 0;
	return v.t.fear * worst;
}

export function strategistKauwela(state: GameState, pid: PlayerId, t: Temper = TEMPER): KauwelaOrders {
	const v = new View(state, pid, t);
	const orders = emptyOrders();
	const owned = new Set(v.mine);
	const free = new Map<RegionId, Unit[]>(); // units without orders yet
	for (const [m, units] of v.at) {
		const us = units.filter((u) => u.owner === pid);
		if (us.length) free.set(m, us);
	}
	const taken = new Set<RegionId>(); // moku already being gone for
	const fleet = t.sea ? Object.values(state.waa).filter((w) => w.owner === pid) : [];
	const used = new Set<string>();
	const firstRound = state.round === 1;
	const barred = (m: RegionId) => firstRound && v.enemies(m).some((u) => u.type === "alii");
	const moves = aliiMoveCount(state.players[pid].mana);
	const attacks = aliiAttackCount(state.players[pid].mana);

	const landPlans = (from: RegionId, units: Unit[]): Plan[] => {
		const out: Plan[] = [];
		const targets = landNeighbours(from).filter((m) => !owned.has(m) && !taken.has(m) && !barred(m));
		const alii = units.find((u) => u.type === "alii");
		const others = units.filter((u) => u.type !== "alii");
		for (const to of targets) {
			for (const f of others.length ? forces(others) : []) {
				const a = attackScore(v, countsOf(f), to, from, false);
				if (a.score > 0) out.push({ score: a.score - exposure(v, from, units, f), units: f, from, path: [to], to });
			}
		}
		if (!alii) return out;
		// the aliʻi goes with all the others or not at all, as far as its mana allows
		if (others.length) march(from, countsOf(units), 0, 1, 0, (path, score) => out.push({ score: score - exposure(v, from, units, units), units, from, path, to: path[path.length - 1] }));
		return out;
	};

	// Every march the aliʻi's force could make from a moku, one step at a time, with its score
	const march = (from: RegionId, start: Counts, sofar: number, odds1: number, fought: number, found: (path: RegionId[], score: number) => void) => {
		const walk = (path: RegionId[], force: Counts, score: number, chance: number, fights: number) => {
			const here = path.length ? path[path.length - 1] : from;
			if (path.length >= moves) return;
			for (const to of landNeighbours(here)) {
				if (to === from || path.includes(to) || barred(to) || taken.has(to)) continue;
				const enemy = v.enemies(to).length > 0;
				if (enemy && fights >= attacks) continue;
				if (owned.has(to)) {
					walk([...path, to], force, score, chance, fights);
					continue;
				}
				const a = attackScore(v, force, to, here, false);
				if (a.score === -Infinity || chance * a.win < t.aliiWin) continue;
				const sum = score + chance * a.score;
				found([...path, to], sum);
				walk([...path, to], a.left, sum, chance * a.win, fights + (enemy ? 1 : 0));
			}
		};
		walk([], start, sofar, odds1, fought);
	};

	const settled = new Set(pieces(owned).filter((x) => !x.border).flatMap((x) => x.moku)); // land with nothing left to take beside it
	// Landings by one waʻa. With the aliʻi aboard it sails further, and may land, take everyone
	// back aboard and land again, with the aliʻi's attacks.
	const voyages = (w: Waa, at: RegionId | null, f: Unit[], cost: number, found: (plan: Plan) => void) => {
		const alii = f.some((u) => u.type === "alii");
		const led = alii;
		const range = BASE_WAA_RANGE * (led ? moves : 1);
		const actions = WAA_ACTION_LIMIT + WAA_ACTIONS_PER_MOVE * (led ? moves - 1 : 0);
		const mostLegs = led ? Math.floor((actions + (at ? 0 : 1)) / 2) : 1;
		const go = (zone: RegionId, launching: boolean, legs: Leg[], sailed: number, force: Counts, score: number, chance: number, fights: number) => {
			const next: { leg: Leg; zone: RegionId; left: Counts; score: number; after: number; chance: number; fights: number }[] = [];
			for (const [z, sail] of reach(v, zone, launching, sizeOf(force), range - sailed)) {
				const risk = alii ? 30 * seaRisk(v, [zone, ...sail], punch(force)) : 0;
				for (const r of MOKU) {
					if (owned.has(r.id) || taken.has(r.id) || barred(r.id) || !hasBeach(r.id, z) || legs.some((l) => l.to === r.id)) continue;
					if (!legs.length && at && landNeighbours(at).includes(r.id) && !led) continue; // march instead
					const enemy = v.enemies(r.id).length > 0;
					if (enemy && fights >= (led ? attacks : 1)) continue;
					const a = attackScore(v, force, r.id, null, true);
					if (a.score === -Infinity || (alii && chance * a.win < t.aliiWin)) continue;
					const sum = score + chance * a.score - risk - sail.length * 0.5 - 0.5;
					const leg = { sail, to: r.id };
					if (sum > 0) found({ score: sum - cost, units: f, from: at, path: [], waa: w, legs: [...legs, leg], to: r.id });
					// going on leaves the moku empty behind them
					const after = sum - chance * a.win * v.worth(r.id) * 0.65 * (v.keeps(r.id, punch(a.left)) - v.keeps(r.id, 0));
					next.push({ leg, zone: z, left: a.left, score: sum, after, chance: chance * a.win, fights: fights + (enemy ? 1 : 0) });
				}
			}
			if (!led) return;
			// follow up only the most promising, to stay quick
			for (const x of next.sort((a, b) => b.score - a.score).slice(0, legs.length ? 2 : 4)) {
				const all = [...legs, x.leg];
				if (alii) march(x.leg.to!, x.left, x.after, x.chance, x.fights, (path, score) => {
					if (!path.some((m) => all.some((l) => l.to === m))) found({ score: score - cost, units: f, from: at, path, waa: w, legs: all, to: path[path.length - 1] });
				});
				if (all.length < mostLegs) go(x.zone, true, all, sailed + x.leg.sail.length, x.left, x.after, x.chance, x.fights);
			}
		};
		go(w.position.sea, at !== null, [], 0, countsOf(f), 0, 1, 0);
	};

	const seaPlans = (w: Waa): Plan[] => {
		const out: Plan[] = [];
		const at = w.position.state === "beached" ? w.position.moku : null;
		const all = at ? free.get(at) ?? [] : v.aboard.get(w.id) ?? [];
		const room = WAA_STATS[w.type].capacity;
		const alii = all.find((u) => u.type === "alii");
		const crew = all.filter((u) => u !== alii);
		// who could go: some of the troops, and the aliʻi with some of them (from sea, everyone aboard lands)
		const parties = at ? forces(crew, room) : all.length ? [all] : [];
		if (at && alii && t.aliiSea) for (const f of forces(crew, room - 1)) parties.push([...f, alii]);
		for (const f of parties) {
			const led = f.includes(alii!);
			const cost = at ? exposure(v, at, all, f) : 0;
			// troops with nothing to do here can be shipped to a border of ours
			if (!at || settled.has(at)) {
				for (const [zone, sail] of reach(v, w.position.sea, !!at, f.length, BASE_WAA_RANGE * (led ? moves : 1))) {
					for (const r of MOKU) {
						if (!owned.has(r.id) || settled.has(r.id) || !hasBeach(r.id, zone) || v.enemies(r.id).length) continue;
						if (led && v.keeps(r.id, punch(countsOf([...(free.get(r.id) ?? []), ...f]))) < 0.85) continue;
						const risk = led ? 30 * seaRisk(v, [w.position.sea, ...sail], punch(countsOf(f))) : 0;
						const score = joinGain(v, r.id, free.get(r.id) ?? [], f, taken) + f.length * 0.15 - cost - risk - sail.length * 0.5 - 0.5;
						if (score > 0.5) out.push({ score, units: f, from: at, path: [], waa: w, legs: [{ sail, to: r.id }], to: r.id });
					}
				}
			}
			if (t.far && (!at || settled.has(at))) farShipping(w, at, f, led, cost, out);
			voyages(w, at, f, cost, (plan) => out.push(plan));
		}
		return out;
	};

	// Troops with nothing to do where they are, and a front too far to reach this Kauwela: the
	// first stretch of the way there, to a beach of ours along it, or else out at sea where no
	// enemy is likely to catch them. The rest of the way follows in later rounds.
	const farShipping = (w: Waa, at: RegionId | null, f: Unit[], led: boolean, cost: number, out: Plan[]) => {
		const range = BASE_WAA_RANGE * (led ? moves : 1);
		const ways = reach(v, w.position.sea, !!at, f.length, 30);
		const force = punch(countsOf(f));
		for (const r of MOKU) {
			if (!owned.has(r.id) || settled.has(r.id) || v.enemies(r.id).length) continue;
			let way: RegionId[] | null = null;
			for (const b of r.beaches) {
				const p = ways.get(b.sea);
				if (p && (!way || p.length < way.length)) way = p;
			}
			if (!way || way.length <= range) continue; // near enough to go straight there
			const gain = joinGain(v, r.id, free.get(r.id) ?? [], f, taken);
			if (gain <= 0) continue;
			const turns = Math.ceil(way.length / range);
			const first = way.slice(0, range);
			const value = gain * 0.75 ** (turns - 1) + f.length * 0.15 - cost - first.length * 0.3 - 1;
			// the furthest beach of ours on the way, where they'd be safe
			let leg: Leg | null = null;
			for (let i = first.length; i >= 1 && !leg; i--) {
				const stop = MOKU.find((m) => m.id !== at && owned.has(m.id) && hasBeach(m.id, first[i - 1]) && !v.enemies(m.id).length && v.keeps(m.id, punch(countsOf([...(free.get(m.id) ?? []), ...f]))) >= (led ? 0.85 : 0.6));
				if (stop) leg = { sail: first.slice(0, i), to: stop.id };
			}
			// or out at sea, if nothing could catch them there
			const risk = seaRisk(v, leg ? leg.sail : first, force) * 30 * (led ? 2 : 1);
			if (!leg && risk <= 3) leg = { sail: first };
			if (!leg) continue;
			const score = value - risk;
			if (score > 0.5) out.push({ score, units: f, from: at, path: [], waa: w, legs: [leg], to: leg.to ?? r.id });
		}
	};

	// the best thing to do, then the next best with the units that are left
	const byPlace = new Map<string, Plan[]>();
	for (let i = 0; i < 40; i++) {
		for (const [m, units] of free) if (units.length && !byPlace.has(m)) byPlace.set(m, landPlans(m, units));
		for (const w of fleet) if (!used.has(w.id) && !byPlace.has(w.id)) byPlace.set(w.id, seaPlans(w));
		let best: Plan | null = null;
		for (const list of byPlace.values()) for (const x of list) if (x.score > (best?.score ?? 0.5) && !places(x).some((m) => taken.has(m))) best = x;
		if (!best) break;
		const plan = best;
		const ids = plan.units.map((u) => u.id);
		const marching = ids.slice(); // and any gathered up on the way
		// units of ours where a march on from a landing sets off, or that an aliʻi's march
		// passes, go along with it as one force (one stays where enemies could come)
		if (t.gather && plan.path.length) {
			const ashore = plan.legs?.[plan.legs.length - 1]?.to;
			const stops = [...(plan.waa && ashore ? [ashore] : []), ...(plan.waa || plan.units.some((u) => u.type === "alii") ? plan.path.slice(0, -1) : [])];
			for (const m of stops) {
				if (!owned.has(m) || v.enemies(m).length || m === plan.from) continue;
				const there = (free.get(m) ?? []).filter((u) => u.type !== "alii" && !marching.includes(u.id)).sort((a, b) => rank(a.type) - rank(b.type));
				const go = there.slice(v.dangers(m).length ? 1 : 0);
				if (!go.length) continue;
				marching.push(...go.map((u) => u.id));
				free.set(m, minus(free.get(m)!, go));
				byPlace.delete(m);
			}
		}
		if (plan.waa) {
			const acts: WaaAction[] = [];
			let ashore = plan.from;
			for (const leg of plan.legs!) {
				if (ashore) acts.push({ type: "embark", moku: ashore, units: ids }, { type: "launch" });
				for (const z of leg.sail) acts.push({ type: "move", to: z });
				if (leg.to) acts.push({ type: "beach", moku: leg.to });
				ashore = leg.to ?? null;
			}
			orders.waa[plan.waa.id] = acts;
			if (plan.path.length) orders.land.push({ units: marching, path: plan.path, fromLanding: ashore! });
			used.add(plan.waa.id);
			byPlace.delete(plan.waa.id);
		} else orders.land.push({ units: marching, path: plan.path });
		for (const m of places(plan)) if (!owned.has(m)) taken.add(m);
		if (plan.from) {
			free.set(plan.from, minus(free.get(plan.from)!, plan.units));
			byPlace.delete(plan.from);
			for (const w of fleet) if (w.position.state === "beached" && w.position.moku === plan.from) byPlace.delete(w.id);
		}
	}

	gather(v, owned, free, orders, taken);
	rejoin(v, owned, free, orders);
	if (t.sea) tidyWaa(v, owned, free, orders, used);
	if (t.sea) thinFleet(v, free, orders, used);
	orders.standing = { ...DEFAULT_STANDING, navalStance: "if-stronger", duelReviewed: true };
	orders.moku = answers(v, free);
	if (!previewOrders(state, pid, orders).errors.length) return orders;
	// something doesn't fit together: keep the marches, which can't clash, and leave the waʻa
	const land = { ...orders, waa: {} };
	return previewOrders(state, pid, land).errors.length ? { ...emptyOrders(), standing: orders.standing } : land;
}

// Units with nothing to attack move up to where they're needed, and small forces on a
// border join a neighbour if together they could take something
function gather(v: View, owned: Set<RegionId>, free: Map<RegionId, Unit[]>, orders: KauwelaOrders, taken: Set<RegionId>): void {
	const dist = toTheFront(v, owned);
	const coming = new Map<RegionId, Unit[]>();
	const force = (m: RegionId) => [...(free.get(m) ?? []), ...(coming.get(m) ?? [])];
	const go = (from: RegionId, to: RegionId, units: Unit[]) => {
		orders.land.push({ units: units.map((u) => u.id), path: [to] });
		free.set(from, minus(free.get(from)!, units));
		coming.set(to, [...(coming.get(to) ?? []), ...units]);
	};
	const places = [...free.keys()].filter((m) => owned.has(m)).sort((a, b) => (dist.get(b) ?? 0) - (dist.get(a) ?? 0));
	for (const m of places) {
		const units = free.get(m)!;
		if (!units.length) continue;
		const alii = units.find((u) => u.type === "alii");
		const near = landNeighbours(m).filter((n) => owned.has(n));
		if (!near.length) continue;
		const d = dist.get(m) ?? 0;
		if (d > 0) {
			// behind the lines an empty moku is safe, unless it can be reached from the sea
			const keep = v.dangers(m).length ? 1 : 0;
			const spare = units.filter((u) => u.type !== "alii").sort((a, b) => rank(a.type) - rank(b.type)).slice(keep);
			const next = near.filter((n) => dist.get(n) === d - 1).sort((a, b) => punch(countsOf(force(b))) - punch(countsOf(force(a))))[0];
			if (!next || !spare.length) continue;
			if (alii && v.t.guard) {
				// the aliʻi goes up with them, unless where they're going is likely to fall; then
				// enough stay with it
				if (v.keeps(next, punch(countsOf([...force(next), ...spare, alii]))) >= 0.5) go(m, next, [...spare, alii]);
				else {
					const staying = units.length - 1 - spare.length;
					const send = spare.slice(Math.max(0, GUARDS - staying));
					if (send.length) go(m, next, send);
				}
			} else go(m, next, alii && v.keeps(next, punch(countsOf([...force(next), ...spare]))) > 0.85 ? [...spare, alii] : spare);
			continue;
		}
		const now = v.keeps(m, punch(countsOf(units)));
		// on the border: worth joining a neighbour?
		let best: { to: RegionId; units: Unit[]; score: number } | null = null;
		for (const n of near) {
			if (dist.get(n)! > 0) continue;
			const there = force(n);
			const score = joinGain(v, n, there, units, taken) - v.worth(m) * (now - v.keeps(m, 0));
			if (score > (best?.score ?? 1.5)) best = { to: n, units, score };
		}
		if (best) {
			go(m, best.to, best.units);
			continue;
		}
		// an aliʻi in danger slips away to somewhere safer
		if (alii && now < 0.8) {
			const safest = near.map((n) => ({ n, k: v.keeps(n, punch(countsOf([...force(n), alii]))) })).sort((a, b) => b.k - a.k)[0];
			if (safest && safest.k > now + 0.08) go(m, safest.n, [alii]);
		}
	}
}

// An aliʻi left with fewer than GUARDS units, and not going anywhere, joins the biggest force
// next door (counting those on their way there)
function rejoin(v: View, owned: Set<RegionId>, free: Map<RegionId, Unit[]>, orders: KauwelaOrders): void {
	if (!v.t.guard) return;
	for (const [m, units] of free) {
		const alii = units.find((u) => u.type === "alii");
		if (!alii || units.length - 1 >= GUARDS) continue;
		const arriving = (n: RegionId) => orders.land.filter((o) => !o.fromLanding && o.path[o.path.length - 1] === n).reduce((k, o) => k + o.units.length, 0);
		const here = units.length - 1 + arriving(m);
		if (here >= GUARDS) continue;
		const best = landNeighbours(m)
			.filter((n) => owned.has(n) && !v.enemies(n).length)
			.map((n) => ({ n, k: (free.get(n)?.length ?? 0) + arriving(n) }))
			.sort((a, b) => b.k - a.k)[0];
		if (!best || best.k < GUARDS || best.k <= here) continue;
		orders.land.push({ units: [alii.id], path: [best.n] });
		free.set(m, minus(units, [alii]));
		free.set(best.n, [...(free.get(best.n) ?? []), alii]);
	}
}

// Waʻa on a beach that no one is going to sail, where enemies could take them: keep as many as
// would carry the troops there, and scuttle the rest, so they can't be captured (and the
// captor gain mana for them). With no troops there at all, none are kept.
function thinFleet(v: View, free: Map<RegionId, Unit[]>, orders: KauwelaOrders, used: Set<string>): void {
	if (!v.t.scuttle) return;
	const byBeach = new Map<RegionId, Waa[]>();
	for (const w of Object.values(v.s.waa)) {
		if (w.owner !== v.pid || used.has(w.id) || orders.waa[w.id] || w.position.state !== "beached") continue;
		if ((v.aboard.get(w.id) ?? []).length) continue;
		byBeach.set(w.position.moku, [...(byBeach.get(w.position.moku) ?? []), w]);
	}
	for (const [m, list] of byBeach) {
		const threatened = v.dangers(m).length > 0 || list.some((w) => w.position.state === "beached" && v.fleetNear(w.position.sea));
		if (!threatened) continue;
		let room = (free.get(m) ?? []).length;
		for (const w of list.slice().sort((a, b) => WAA_STATS[b.type].capacity - WAA_STATS[a.type].capacity)) {
			if (room > 0) {
				room -= WAA_STATS[w.type].capacity;
				continue;
			}
			orders.waa[w.id] = [{ type: "scuttle" }];
			used.add(w.id);
		}
	}
}

// Waʻa that aren't going anywhere: those left at sea come home, and one on a beach that's
// about to be lost puts out to sea rather than be captured
function tidyWaa(v: View, owned: Set<RegionId>, free: Map<RegionId, Unit[]>, orders: KauwelaOrders, used: Set<string>): void {
	for (const w of Object.values(v.s.waa)) {
		if (w.owner !== v.pid || used.has(w.id)) continue;
		if (w.position.state === "sea") {
			let best: { m: RegionId; sail: RegionId[]; score: number } | null = null;
			const crew = v.aboard.get(w.id) ?? [];
			for (const [zone, sail] of reach(v, w.position.sea, false, crew.length)) for (const m of owned) {
				if (!hasBeach(m, zone) || v.enemies(m).length) continue;
				// sailed by the makaʻāinana alone, as short a way as can be with enemies about
				const risky = !crew.length && v.t.scuttle && v.fleetNear(w.position.sea);
				const score = v.keeps(m, punch(countsOf([...(free.get(m) ?? []), ...crew]))) * 10 + (landNeighbours(m).some((n) => !owned.has(n)) ? 1 : 0) - sail.length * (risky ? 5 : 0.3);
				if (score > (best?.score ?? -Infinity)) best = { m, sail, score };
			}
			if (best) orders.waa[w.id] = [...best.sail.map((to): WaaAction => ({ type: "move", to })), { type: "beach", moku: best.m }];
		} else if (owned.has(w.position.moku)) {
			const here = free.get(w.position.moku) ?? [];
			const lone = v.keeps(w.position.moku, punch(countsOf(here))) < 0.6;
			const at = w.position.sea;
			const enemyAfloat = Object.values(v.s.waa).some((o) => o.owner !== v.pid && o.position.state === "sea" && o.position.sea === at);
			// out to sea with no one aboard only where no enemy fleet could come for it
			if (lone) orders.waa[w.id] = [{ type: enemyAfloat || (v.t.scuttle && v.fleetNear(at)) ? "scuttle" : "launch" }];
		}
	}
}

// Withdraw ahead of a landing that can't be beaten; with the aliʻi there and the fight
// well in hand, let them land (the free attack would cost mana)
function answers(v: View, free: Map<RegionId, Unit[]>): KauwelaOrders["moku"] {
	const out: NonNullable<KauwelaOrders["moku"]> = {};
	for (const m of v.mine) {
		const units = free.get(m) ?? [];
		if (!units.length) continue;
		const ours = punch(countsOf(units));
		let worst = 0;
		for (const w of Object.values(v.s.waa)) {
			if (w.owner === v.pid) continue;
			const from = w.position.state === "sea" ? v.aboard.get(w.id) ?? [] : v.enemies(w.position.moku);
			if (from.length && moku(m).beaches.some((b) => b.sea === w.position.sea || seaNeighbours(w.position.sea, v.planet).includes(b.sea))) worst = Math.max(worst, punch(countsOf(from.slice(0, WAA_STATS[w.type].capacity))));
		}
		if (!worst) continue;
		const alii = units.some((u) => u.type === "alii");
		if (worst > ours * (alii ? 2.2 : 6)) out[m] = { invaded: "retreat" };
		else if (alii && ours > worst * 2) out[m] = { invaded: "hold" };
	}
	return out;
}

export function strategistConsolidation(state: GameState, pid: PlayerId, t: Temper = TEMPER): KauwelaOrders {
	const v = new View(state, pid, t);
	const orders = emptyOrders();
	const owned = new Set(v.mine);
	const free = new Map<RegionId, Unit[]>();
	for (const m of v.mine) {
		const us = (v.at.get(m) ?? []).filter((u) => u.owner === pid);
		if (us.length) free.set(m, us);
	}
	const taken = new Set<RegionId>();
	// no fighting now, so anything empty next door is there to be walked into
	for (let i = 0; i < 20; i++) {
		let best: Plan | null = null;
		for (const [m, units] of free) {
			const others = units.filter((u) => u.type !== "alii");
			if (!others.length) continue;
			for (const to of landNeighbours(m)) {
				if (owned.has(to) || taken.has(to) || v.at.get(to)?.length) continue;
				for (const f of forces(others)) {
					const score = attackScore(v, countsOf(f), to, m, false).score - exposure(v, m, units, f);
					if (score > (best?.score ?? 0.5)) best = { score, units: f, from: m, path: [to], to };
				}
			}
		}
		if (!best) break;
		orders.land.push({ units: best.units.map((u) => u.id), path: best.path });
		free.set(best.from!, minus(free.get(best.from!)!, best.units));
		taken.add(best.to);
	}
	gather(v, owned, free, orders, taken);
	rejoin(v, owned, free, orders);
	// forces at sea come ashore: on something empty if they can, or else at home
	for (const w of Object.values(state.waa)) {
		if (w.owner !== pid || w.position.state !== "sea") continue;
		const crew = v.aboard.get(w.id) ?? [];
		const zone = w.position.sea;
		const shores = MOKU.filter((m) => hasBeach(m.id, zone) && !v.enemies(m.id).length && !taken.has(m.id) && (owned.has(m.id) || crew.length)).map((m) => ({ m: m.id, score: (owned.has(m.id) ? 0 : v.worth(m.id)) + 8 * v.keeps(m.id, punch(countsOf([...(free.get(m.id) ?? []), ...crew]))) }));
		const to = shores.sort((a, b) => b.score - a.score)[0];
		if (!to) {
			const nearer = towardsHome(state, pid, zone);
			if (nearer) orders.waa[w.id] = [{ type: "move", to: nearer }];
			continue;
		}
		orders.waa[w.id] = [{ type: "beach", moku: to.m }];
		if (!owned.has(to.m)) taken.add(to.m);
	}
	if (t.sea) thinFleet(v, free, orders, new Set(Object.keys(orders.waa)));
	if (!previewConsolidation(state, pid, orders).errors.length) return orders;
	const land = { ...orders, waa: {} };
	return previewConsolidation(state, pid, land).errors.length ? emptyOrders() : land;
}

export function strategistHiring(state: GameState, pid: PlayerId, rng: Rng, t: Temper = TEMPER): HiringOrder {
	const v = new View(state, pid, t);
	const order = emptyHiring();
	const owned = new Set(v.mine);
	if (promotionFor(state, pid)) order.promote = botHiring(state, pid, rng).promote;
	if (!v.mine.length) return order;
	const dist = toTheFront(v, owned);
	const strengthAt = (m: RegionId) => (v.at.get(m) ?? []).filter((u) => u.owner === pid);

	// waʻa for land with nothing left to take beside it: enough to carry off the troops there
	const gift = grantFor(state, pid);
	const ports: { moku: RegionId; type: WaaType }[] = [];
	if (t.sea) {
		for (const part of pieces(owned)) {
			if (part.border) continue;
			const troops = part.moku.reduce((n, m) => n + strengthAt(m).filter((u) => u.type !== "alii").length, 0) + part.moku.length;
			let room = Object.values(state.waa)
				.filter((w) => w.owner === pid && (w.position.state === "beached" ? part.moku.includes(w.position.moku) : part.moku.some((x) => hasBeach(x, w.position.sea))))
				.reduce((n, w) => n + WAA_STATS[w.type].capacity, 0);
			const port = part.moku.slice().sort((a, b) => strengthAt(b).length - strengthAt(a).length)[0];
			while (room < Math.min(troops, t.fleet * 10)) {
				const type: WaaType = troops - room > 12 ? "peleleu" : "waa";
				ports.push({ moku: port, type });
				room += WAA_STATS[type].capacity;
			}
		}
	}
	if (canHire(state, pid)) {
		let left = state.players[pid].puaa;
		const take = (x: "pololu" | "koa" | "pikoi" | "waa" | "peleleu") => {
			order.hire[x] = (order.hire[x] ?? 0) + 1;
			left -= costOf(x);
		};
		for (const x of ports.slice(gift.waa.length)) if (left - costOf(x.type) >= 3) take(x.type);
		if (left % 2 && left >= 3) take("pikoi");
		const budget = left * t.koa;
		for (let spent = 0; spent + 4 <= budget && left >= 4; spent += 4) take("koa");
		while (left >= 2) take("pololu");
	}
	const pool = placementPool(state, pid, order.hire);
	// where they're needed: on the borders, most where there's something to win or lose
	const need = (m: RegionId) => {
		const d = dist.get(m) ?? 9;
		const danger = v.dangers(m)[0] ?? 0;
		const ours = punch(countsOf(strengthAt(m)));
		const chance = Math.max(0, ...landNeighbours(m).filter((n) => !owned.has(n)).map((n) => v.worth(n) * roughWin(ours + 1, punch(countsOf(v.enemies(n))))));
		return -5 * d + chance * 0.5 + v.worth(m) * roughWin(danger, ours + 0.5);
	};
	const spots = v.mine.map((m) => ({ m, n: need(m) })).sort((a, b) => b.n - a.n).map((x) => x.m);
	pool.units.sort((a, b) => rank(b) - rank(a)).forEach((type, i) => order.units.push({ moku: spots[i % spots.length], type }));
	const havens = [...ports.map((x) => x.moku), ...v.mine.slice().sort((a, b) => strengthAt(b).length * v.keeps(b, punch(countsOf(strengthAt(b)))) - strengthAt(a).length * v.keeps(a, punch(countsOf(strengthAt(a)))))];
	pool.waa.forEach((type, i) => {
		const m = havens[i % havens.length];
		// the beach with most to reach from it
		const open = (sea: RegionId) => MOKU.filter((x) => !owned.has(x.id) && (hasBeach(x.id, sea) || seaNeighbours(sea, isPlanet(state)).some((z) => hasBeach(x.id, z)))).length;
		order.waa.push({ moku: m, sea: moku(m).beaches.slice().sort((a, b) => open(b.sea) - open(a.sea))[0].sea, type });
	});
	if (gift.trainingGround) order.trainingGround = v.mine.slice().sort((a, b) => threat(state, pid, a) - threat(state, pid, b) || (dist.get(a) ?? 9) - (dist.get(b) ?? 9))[0];
	return validateHiring(state, pid, order).length ? botHiring(state, pid, rng) : order;
}

