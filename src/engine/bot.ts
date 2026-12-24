// The cautious computer player. It stands in for someone who has gone quiet. (A seat of the
// computer's own is played to win: see strategist.ts.) It never attacks or expands: in the Kauwela it holds its ground, under the
// player's own standing orders if they left any; in consolidation it brings spare units
// up to its borders; in the Makahiki it hires, and places new units where it is most exposed.
// It sees only what any player can see on the board.

import { MOKU, hasBeach, isPlanet, landNeighbours, moku, PRINCIPAL_MOKU, seaNeighbours, type RegionId } from "./board";
import { canHire, costOf, emptyHiring, grantFor, placementPool, previewConsolidation, promotionFor, randomHiringOrder, validateHiring } from "./makahiki";
import { emptyOrders } from "./kauwela";
import { nextFloat, shuffle, type Rng } from "./rng";
import { SETUP_EXTRA_UNITS, SETUP_MAX_EXTRA_PER_MOKU } from "./rules";
import { draftMinimum } from "./setup";
import { mokuOwnedBy, unitsInMoku, unitsOnWaa } from "./state";
import type { GameState, HiringOrder, KauwelaOrders, PlayerId, SetupOrder } from "./types";

// Enemy units that could march into a moku, or land there from a waʻa close by
export function threat(state: GameState, pid: PlayerId, m: RegionId): number {
	let n = 0;
	for (const b of landNeighbours(m)) n += unitsInMoku(state, b).filter((u) => u.owner !== pid).length;
	for (const w of Object.values(state.waa)) {
		if (w.owner !== pid && w.position.state === "sea" && hasBeach(m, w.position.sea)) n += unitsOnWaa(state, w.id).length;
	}
	return n;
}

const strength = (state: GameState, pid: PlayerId, m: RegionId) => unitsInMoku(state, m).filter((u) => u.owner === pid).length;

// Ranked list: a block of neighbouring moku growing from a random start, so its lands join up
export function botDraft(state: GameState, rng: Rng): RegionId[] {
	const all = shuffle(rng, PRINCIPAL_MOKU.map((m) => m.id));
	const list = [all[0]];
	while (list.length < draftMinimum(state)) {
		const rest = all.filter((m) => !list.includes(m));
		const touching = (m: RegionId) => landNeighbours(m).filter((n) => list.includes(n)).length;
		const best = Math.max(...rest.map(touching));
		list.push(rest.find((m) => touching(m) === best)!);
	}
	return list;
}

// Extra units to the most exposed moku; the aliʻi where there is least to fear
export function botSetup(state: GameState, pid: PlayerId, rng: Rng): SetupOrder {
	const owned = shuffle(rng, mokuOwnedBy(state, pid));
	const byThreat = owned.slice().sort((a, b) => threat(state, pid, b) - threat(state, pid, a));
	const placements: SetupOrder["placements"] = [];
	const extra = SETUP_EXTRA_UNITS.slice();
	for (let round = 0; round < SETUP_MAX_EXTRA_PER_MOKU; round++) {
		for (const m of byThreat) if (extra.length) placements.push({ moku: m, type: extra.pop()! });
	}
	const home = byThreat[byThreat.length - 1];
	const beaches = moku(home).beaches;
	return { placements, aliiMoku: home, aliiBeach: beaches[Math.floor(nextFloat(rng) * beaches.length)].sea };
}

// Hold: no moves. Standing orders are the player's own, remembered from earlier rounds
export function botKauwela(state: GameState, pid: PlayerId): KauwelaOrders {
	const standing = state.players[pid].standing;
	return { ...emptyOrders(), ...(standing ? { standing: structuredClone(standing) } : {}) };
}

// With nowhere of the player's own to land from a sea zone: a neighbouring zone that has one
export function towardsHome(state: GameState, pid: PlayerId, at: RegionId): RegionId | null {
	const home = (z: RegionId) => MOKU.some((m) => state.owner[m.id] === pid && hasBeach(m.id, z) && unitsInMoku(state, m.id).every((u) => u.owner === pid));
	const taken = (z: RegionId) => Object.values(state.waa).some((w) => w.owner !== pid && w.position.state === "sea" && w.position.sea === z);
	return seaNeighbours(at, isPlanet(state)).find((z) => home(z) && !taken(z)) ?? null;
}

export function botConsolidation(state: GameState, pid: PlayerId): KauwelaOrders {
	const orders = emptyOrders();
	const owned = new Set(mokuOwnedBy(state, pid));
	const danger = new Map([...owned].map((m) => [m, threat(state, pid, m)]));

	// steps from each moku to the nearest exposed one, through its own land
	const dist = new Map<RegionId, number>([...owned].filter((m) => danger.get(m)! > 0).map((m) => [m, 0]));
	for (const queue = [...dist.keys()]; queue.length; ) {
		const m = queue.shift()!;
		for (const n of landNeighbours(m)) {
			if (!owned.has(n) || dist.has(n)) continue;
			dist.set(n, dist.get(m)! + 1);
			queue.push(n);
		}
	}
	for (const m of owned) {
		const mine = unitsInMoku(state, m).filter((u) => u.owner === pid);
		const neighbours = landNeighbours(m).filter((n) => owned.has(n));
		// a threatened aliʻi slips away to the safest neighbour
		const alii = mine.find((u) => u.type === "alii");
		if (alii && danger.get(m)! > mine.length) {
			const margin = (x: RegionId) => strength(state, pid, x) - danger.get(x)!;
			const safest = neighbours.slice().sort((a, b) => margin(b) - margin(a))[0];
			if (safest && margin(safest) > margin(m)) orders.land.push({ units: [alii.id], path: [safest] });
		}
		// spare units behind the lines move up, leaving one to hold the moku
		if (danger.get(m) === 0 && dist.has(m)) {
			const spare = mine.filter((u) => u.type !== "alii").slice(1);
			const next = neighbours.filter((n) => dist.get(n) === dist.get(m)! - 1).sort((a, b) => danger.get(b)! - danger.get(a)!)[0];
			if (spare.length && next) orders.land.push({ units: spare.map((u) => u.id), path: [next] });
		}
	}
	// forces left at sea come ashore in the player's own land if they can
	for (const w of Object.values(state.waa)) {
		if (w.owner !== pid || w.position.state !== "sea" || !unitsOnWaa(state, w.id).length) continue;
		const at = w.position.sea;
		const shore = MOKU.find((m) => owned.has(m.id) && hasBeach(m.id, at) && unitsInMoku(state, m.id).every((u) => u.owner === pid));
		const nearer = shore ? null : towardsHome(state, pid, at);
		if (shore) orders.waa[w.id] = [{ type: "beach", moku: shore.id }];
		else if (nearer) orders.waa[w.id] = [{ type: "move", to: nearer }];
	}
	return previewConsolidation(state, pid, orders).errors.length ? emptyOrders() : orders;
}

// Pololū and koa in turn; an odd puaʻa is settled with a pīkoi (everything must be spent)
export function botHiring(state: GameState, pid: PlayerId, rng: Rng): HiringOrder {
	const order = emptyHiring();
	const owned = mokuOwnedBy(state, pid);
	const promo = promotionFor(state, pid);
	if (promo) {
		// the candidate with least to fear where it stands
		const risk = (id: string) => {
			const at = state.units[id].location;
			return at.at === "moku" ? threat(state, pid, at.moku) - strength(state, pid, at.moku) : 50;
		};
		order.promote = promo.units.slice().sort((a, b) => risk(a) - risk(b))[0];
	}
	if (!owned.length) return order;
	if (canHire(state, pid)) {
		let left = state.players[pid].puaa;
		const take = (t: "pololu" | "koa" | "pikoi") => {
			order.hire[t] = (order.hire[t] ?? 0) + 1;
			left -= costOf(t);
		};
		if (left % 2) take("pikoi");
		for (let i = 0; left >= 2; i++) take(i % 2 && left >= costOf("koa") ? "koa" : "pololu");
	}
	const pool = placementPool(state, pid, order.hire);
	const need = new Map(owned.map((m) => [m, threat(state, pid, m) - strength(state, pid, m)]));
	const byNeed = owned.slice().sort((a, b) => need.get(b)! - need.get(a)!);
	// the dearest units to the most exposed moku; one each before any gets a second
	pool.units.sort((a, b) => costOf(b) - costOf(a)).forEach((type, i) => order.units.push({ moku: byNeed[i % byNeed.length], type }));
	const safe = byNeed.slice().reverse();
	pool.waa.forEach((type, i) => {
		const m = safe[i % safe.length];
		order.waa.push({ moku: m, sea: moku(m).beaches[0].sea, type });
	});
	if (grantFor(state, pid).trainingGround) order.trainingGround = safe[0];
	return validateHiring(state, pid, order).length ? randomHiringOrder(state, pid, rng) : order;
}
