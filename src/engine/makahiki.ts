// Consolidation, which closes the Kauwela, and then the Makahiki: the season of planning.
//
// 1. Consolidation (the end of the Kauwela, run as its own step once the fighting has resolved): every player may move units one moku by land, into their own moku or
//    an empty one (taking it), and give each waʻa one action that isn't sailing: launch,
//    beach, take units aboard, put units ashore, or scuttle. Orders are submitted together.
//    Waʻa actions are carried out first, then land moves, players in priority order. There
//    is no fighting, so a move or landing into a moku another player has just entered is blocked.
// 2. The Makahiki reckoning (mana.ts): the round's mana change and its effects, new turn
//    order, income. Victory is checked here: 24 of the 31 moku, or the last player left.
// 3. Hiring and placement, submitted together, with the choice of a new aliʻi where needed: puaʻa must be spent exactly. New units go
//    into the player's own moku, one per moku before any gets a second; waʻa on any beach
//    of theirs. Gifts from mana levels are placed the same way. Then the next round begins.

import { noteSeason } from "./history";
import { hasBeach, landNeighbours, moku, MOKU, region } from "./board";
import { manaPhase, promoteUnit } from "./mana";
import { nextFloat, shuffle, type Rng } from "./rng";
import { HIREABLE_UNITS, UNIT_STATS, VICTORY_MOKU, WAA_STATS, type UnitType, type WaaType } from "./rules";
import { backAshore, doWaaAction, fail, newCtx, snapshot, takeMoku, waaSteps, type Ctx } from "./kauwela";
import { addUnit, addWaa, aliiOf, clone, computeTurnOrder, log, mokuOwnedBy, unitsInMoku } from "./state";
import type { GameState, Grant, HiringOrder, KauwelaOrders, PlayerId, Promotion, ReplayFrame, Result, UnitId } from "./types";

const WAA_STEP = "Waʻa";
const LAND_STEP = "Land";

function runConsolidation(state: GameState, orders: Record<PlayerId, KauwelaOrders>, order: PlayerId[], strict: boolean, frames?: ReplayFrame[]): Ctx {
	const ctx = newCtx(strict);
	ctx.noCombat = true;
	if (strict) {
		for (const pid of order) {
			for (const [waaId, actions] of Object.entries(orders[pid]?.waa ?? {})) {
				const w = state.waa[waaId];
				const name = w?.name ?? waaId;
				// one action, or one sea zone, but not both
				const sailed = actions.filter((a) => a.type === "move").length;
				if (w && waaSteps(w.position, actions).actionCount + sailed > 1) ctx.errors.push(`Waʻa ${name}: only one action in consolidation, or sailing one sea zone`);
			}
		}
	}
	frames?.push(snapshot(state, "Start", state.log.length));
	// one replay frame per waʻa action and per land move
	let logFrom = state.log.length;
	const mark = (step: string, pid: PlayerId): void => {
		if (frames && state.log.length > logFrom) frames.push(snapshot(state, step, logFrom, undefined, pid));
		logFrom = state.log.length;
	};
	for (const pid of order) {
		for (const [waaId, actions] of Object.entries(orders[pid]?.waa ?? {})) {
			const w = state.waa[waaId];
			if (!w || actions.length === 0) continue;
			if (w.owner !== pid) {
				ctx.errors.push(`Waʻa ${w.name} is not yours`);
				continue;
			}
			// loading at the beach comes free with the one action
			for (const a of waaSteps(w.position, actions).steps.flat()) {
				if (!state.waa[waaId]) continue;
				// as on land, no entering a place another player holds: launching and sailing both count
				const into = a.type === "move" ? a.to : a.type === "launch" ? w.position.sea : null;
				if (into !== null && Object.values(state.waa).some((o) => o.owner !== pid && o.position.state === "sea" && o.position.sea === into)) {
					if (strict) fail(ctx, state, `Waʻa ${w.name} can't enter ${region(into).name} in consolidation: another player's waʻa are there`, WAA_STEP);
					else log(state, `${state.players[pid].name}'s waʻa ${w.name} can't enter ${region(into).name}: another player got there first`, WAA_STEP);
					continue;
				}
				doWaaAction(state, w, a, ctx, WAA_STEP);
			}
			if (!strict) backAshore(state, state.waa[waaId]);
			mark(WAA_STEP, pid);
		}
	}

	const used = new Set<UnitId>();
	for (const pid of order) {
		const name = state.players[pid].name;
		for (const m of orders[pid]?.land ?? []) {
			try {
				if (m.path.length !== 1) {
					fail(ctx, state, "consolidation moves are one moku only", LAND_STEP);
					continue;
				}
				const units = m.units.map((id) => state.units[id]);
				if (strict) {
					let from: string | null = null;
					let bad: string | null = null;
					for (const u of units) {
						if (!u || u.owner !== pid) bad = "a move includes a unit that isn't yours";
						else if (used.has(u.id)) bad = "a unit is given two moves";
						else if (u.location.at !== "moku") bad = "a unit given a land move is aboard a waʻa";
						else if (ctx.cameBySea.has(u.id)) bad = "units put ashore from a waʻa can't also move by land";
						else if (from !== null && u.location.moku !== from) bad = "units moving together must start in the same moku";
						else from = u.location.moku;
						if (u) used.add(u.id);
					}
					if (!bad && from && !landNeighbours(from).includes(m.path[0])) bad = `${moku(from).name} does not border ${moku(m.path[0]).name} by land`;
					if (bad) {
						fail(ctx, state, bad, LAND_STEP);
						continue;
					}
				}
				const movers = units.filter((u) => u && u.location.at === "moku");
				if (movers.length === 0) continue;
				const from = (movers[0].location as { moku: string }).moku;
				const to = m.path[0];
				if (unitsInMoku(state, to).some((u) => u.owner !== pid)) {
					if (strict) fail(ctx, state, `${moku(to).name} is occupied by another player`, LAND_STEP);
					else log(state, `${name}'s move from ${moku(from).name} to ${moku(to).name} is blocked: another player got there first`, LAND_STEP);
					continue;
				}
				for (const u of movers) u.location = { at: "moku", moku: to };
				log(state, `${name} moves ${movers.length} unit${movers.length > 1 ? "s" : ""} from ${moku(from).name} to ${moku(to).name}`, LAND_STEP);
				takeMoku(state, to, pid, LAND_STEP, ctx);
			} finally {
				mark(LAND_STEP, pid);
			}
		}
	}
	return ctx;
}

// A player's consolidation orders applied to the current board, ignoring everyone else's
export function previewConsolidation(state: GameState, pid: PlayerId, orders: KauwelaOrders): { state: GameState; errors: string[] } {
	const s = clone({ ...state, log: [], replay: undefined, history: undefined });
	const ctx = runConsolidation(s, { [pid]: orders }, [pid], true);
	return { state: s, errors: ctx.errors };
}

export function submitConsolidation(state: GameState, pid: PlayerId, orders: KauwelaOrders): Result<GameState> {
	if (state.phase.name !== "makahiki" || state.phase.step !== "consolidation") return { ok: false, error: "Not in Makahiki consolidation" };
	const { errors } = previewConsolidation(state, pid, orders);
	if (errors.length) return { ok: false, error: errors.join("\n") };
	const next = clone(state);
	if (next.phase.name !== "makahiki" || next.phase.step !== "consolidation") throw new Error("unreachable");
	next.phase.submitted[pid] = structuredClone(orders);
	if (orders.standing) next.players[pid].standing = structuredClone(orders.standing); // remembered for later rounds (rally points can change now too)
	if (next.turnOrder.every((p) => p in (next.phase as { submitted: object }).submitted)) {
		const frames: ReplayFrame[] = [];
		log(next, `Round ${next.round}: consolidation`);
		runConsolidation(next, next.phase.submitted, next.turnOrder, false, frames);
		const from = next.log.length;
		log(next, "Makahiki begins: mana is reckoned", "Mana");
		const { grants, promotions } = manaPhase(next);
		next.turnOrder = computeTurnOrder(next);
		log(next, `Order for the next round: ${next.turnOrder.map((p) => next.players[p].name).join(", ")}`, "Mana");
		const winner = checkVictory(next, "Mana");
		if (winner === undefined) notePigs(next);
		frames.push(snapshot(next, "Mana", from));
		next.replay = { round: next.round, title: "Consolidation, then the Makahiki reckoning", frames };
		if (winner === undefined) startHiring(next, grants, promotions);
		else noteSeason(next, "makahiki", next.round);
	}
	return { ok: true, value: next };
}

// 24 of the 31 moku, or the last player left. Returns the winner, or undefined if the game goes on.
function checkVictory(state: GameState, step: string): PlayerId | null | undefined {
	const active = state.players.filter((p) => !p.eliminated);
	const big = active.find((p) => mokuOwnedBy(state, p.id).length >= VICTORY_MOKU);
	const winner = big ?? (active.length === 1 ? active[0] : active.length === 0 ? null : undefined);
	if (winner === undefined) return undefined;
	state.phase = { name: "over", winner: winner ? winner.id : null };
	if (winner) log(state, big ? `${winner.name} holds ${mokuOwnedBy(state, winner.id).length} moku and wins the game!` : `${winner.name} is the last aliʻi standing and wins the game!`, step);
	else log(state, "No one is left. The game ends without a winner.", step);
	return winner ? winner.id : null;
}

// ---------- hiring and placement ----------

export function costOf(type: UnitType | WaaType): number {
	return type === "waa" || type === "peleleu" ? WAA_STATS[type].cost : UNIT_STATS[type].cost ?? Infinity;
}

const HIREABLE: (UnitType | WaaType)[] = [...HIREABLE_UNITS, "waa", "peleleu"];
const isWaa = (t: string): t is WaaType => t === "waa" || t === "peleleu";

// Can this player spend their puaʻa? Only with 2 or more (nothing costs 1) and somewhere to put it
export function canHire(state: GameState, pid: PlayerId): boolean {
	return state.players[pid].puaa >= 2 && mokuOwnedBy(state, pid).length > 0;
}

export function grantFor(state: GameState, pid: PlayerId): Grant {
	return state.phase.name === "makahiki" && state.phase.step === "hiring" ? state.phase.grants[pid] ?? { units: [], waa: [], trainingGround: false } : { units: [], waa: [], trainingGround: false };
}

// How many more new units each of a player's moku may take, when they have `total` to place and
// have placed some. Every moku gets one before any gets a second, and so on: with 4 units and
// 3 moku, one moku gets two and the others one each, in whichever order they're placed.
export function placementRoom(state: GameState, pid: PlayerId, total: number, placed: { moku: string }[]): Map<string, number> {
	const owned = mokuOwnedBy(state, pid);
	const each = owned.length ? Math.floor(total / owned.length) : 0;
	const count = (m: string) => placed.filter((x) => x.moku === m).length;
	let extra = owned.length ? total % owned.length : 0; // moku that get one more than the rest
	for (const m of owned) if (count(m) > each) extra -= count(m) - each;
	return new Map(owned.map((m) => [m, Math.max(0, each - count(m)) + (count(m) <= each && extra > 0 ? 1 : 0)]));
}

export function promotionFor(state: GameState, pid: PlayerId): Promotion | undefined {
	return state.phase.name === "makahiki" && state.phase.step === "hiring" ? state.phase.promotions?.[pid] : undefined;
}

function hasSomethingToDo(state: GameState, pid: PlayerId, g: Grant, promotion: Promotion | undefined): boolean {
	if (promotion) return true; // a new aliʻi to choose (or wait)
	if (mokuOwnedBy(state, pid).length === 0) return false;
	return canHire(state, pid) || g.units.length > 0 || g.waa.length > 0 || g.trainingGround;
}

// Nothing costs 1: a player with a single puaʻa can't spend it, so the aliʻi eats the pig
function notePigs(state: GameState): void {
	for (const pid of state.turnOrder) {
		const p = state.players[pid];
		if (p.puaa !== 1 || mokuOwnedBy(state, pid).length === 0) continue;
		const report = state.makahiki?.reports[pid];
		if (report) report.ateThePig = true;
		log(state, `${p.name} has a single puaʻa and nothing to spend it on. The aliʻi eats the pig.`, "Mana");
		p.puaa = 0;
	}
}

function startHiring(state: GameState, grants: Record<PlayerId, Grant>, promotions: Record<PlayerId, Promotion>): void {
	const submitted: Record<PlayerId, HiringOrder> = {};
	for (const pid of state.turnOrder) {
		const p = state.players[pid];
		// gifts need a moku to go to
		if (mokuOwnedBy(state, pid).length === 0) grants[pid] = { units: [], waa: [], trainingGround: false };
		const g = grants[pid] ?? { units: [], waa: [], trainingGround: false };
		if (!hasSomethingToDo(state, pid, g, promotions[pid])) {
			if (mokuOwnedBy(state, pid).length === 0 && (p.puaa > 0 || g.units.length || g.waa.length || g.trainingGround)) {
				log(state, `${p.name} holds no moku, so has nowhere to raise new forces`, "Mana");
			}
			submitted[pid] = emptyHiring();
		}
	}
	state.phase = { name: "makahiki", step: "hiring", submitted, grants, promotions };
	if (state.turnOrder.every((p) => p in submitted)) resolveHiring(state);
}

export function emptyHiring(): HiringOrder {
	return { hire: {}, units: [], waa: [] };
}

// Everything a player has to place: what they hire plus what they were given
export function placementPool(state: GameState, pid: PlayerId, hire: HiringOrder["hire"]): { units: UnitType[]; waa: WaaType[] } {
	const g = grantFor(state, pid);
	const units: UnitType[] = [...g.units];
	const waa: WaaType[] = [...g.waa];
	for (const [t, n] of Object.entries(hire)) for (let i = 0; i < (n ?? 0); i++) (isWaa(t) ? waa : units).push(t as never);
	return { units, waa };
}

export function hireCost(hire: HiringOrder["hire"]): number {
	return Object.entries(hire).reduce((s, [t, n]) => s + costOf(t as UnitType) * (n ?? 0), 0);
}

const sameMultiset = <T>(a: T[], b: T[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

export function validateHiring(state: GameState, pid: PlayerId, order: HiringOrder): string[] {
	const errors: string[] = [];
	const p = state.players[pid];
	const owned = new Set(mokuOwnedBy(state, pid));
	for (const [t, n] of Object.entries(order.hire)) {
		if (!HIREABLE.includes(t as UnitType)) errors.push(`${t} can't be hired`);
		else if (!Number.isInteger(n) || (n ?? 0) < 0) errors.push(`Bad number of ${t}`);
	}
	const cost = hireCost(order.hire);
	if (canHire(state, pid)) {
		if (cost > p.puaa) errors.push(`That costs ${cost} puaʻa; you have ${p.puaa}`);
		else if (cost < p.puaa) errors.push(`${p.puaa - cost} puaʻa left to spend: all puaʻa must be spent`);
	} else if (cost > 0) errors.push("You have nothing to spend");
	const pool = placementPool(state, pid, order.hire);
	const units = order.units.map((x) => x.type);
	if (!sameMultiset(units, pool.units)) {
		const left = pool.units.length - units.length;
		errors.push(left > 0 ? `${left} unit${left > 1 ? "s" : ""} still to place` : "The units placed don't match what you're getting");
	}
	const per = new Map<string, number>();
	for (const x of order.units) {
		if (!owned.has(x.moku)) errors.push(`You don't hold ${MOKU_NAME(x.moku)}`);
		per.set(x.moku, (per.get(x.moku) ?? 0) + 1);
	}
	// every moku gets one new unit before any gets a second, and so on
	const counts = [...owned].map((m) => [m, per.get(m) ?? 0] as const).sort((a, b) => b[1] - a[1]);
	if (counts.length && units.length === pool.units.length) {
		const [most, n] = counts[0];
		const [least, k] = counts[counts.length - 1];
		if (n > k + 1) errors.push(`${MOKU_NAME(most)} has ${n} new units and ${MOKU_NAME(least)} ${k || "none"}; spread them out (one per moku before any gets a second)`);
	}
	if (!sameMultiset(order.waa.map((x) => x.type), pool.waa)) {
		const left = pool.waa.length - order.waa.length;
		errors.push(left > 0 ? `${left} waʻa still to place` : "The waʻa placed don't match what you're getting");
	}
	for (const x of order.waa) {
		if (!owned.has(x.moku)) errors.push(`You don't hold ${MOKU_NAME(x.moku)}`);
		else if (!hasBeach(x.moku, x.sea)) errors.push(`${MOKU_NAME(x.moku)} has no beach on that sea`);
	}
	if (grantFor(state, pid).trainingGround) {
		if (!order.trainingGround) errors.push("Choose a moku for your lua training ground");
		else if (!owned.has(order.trainingGround)) errors.push(`You don't hold ${MOKU_NAME(order.trainingGround)}`);
	} else if (order.trainingGround) errors.push("You have no training ground to place");
	const promo = promotionFor(state, pid);
	if (promo) {
		if (!order.promote) errors.push(promo.canDefer ? "Choose your new aliʻi, or to wait a round" : "Choose your new aliʻi (you waited last round)");
		else if (order.promote === "wait" ? !promo.canDefer : !promo.units.includes(order.promote)) errors.push(order.promote === "wait" ? "You waited last round: choose your new aliʻi now" : "That unit can't become your aliʻi");
	} else if (order.promote) errors.push("You have an aliʻi");
	return [...new Set(errors)];
}

const MOKU_NAME = (id: string) => {
	try {
		return moku(id).name;
	} catch {
		return id;
	}
};

export function submitHiring(state: GameState, pid: PlayerId, order: HiringOrder): Result<GameState> {
	if (state.phase.name !== "makahiki" || state.phase.step !== "hiring") return { ok: false, error: "Not in Makahiki hiring" };
	const errors = validateHiring(state, pid, order);
	if (errors.length) return { ok: false, error: errors.join("\n") };
	const next = clone(state);
	if (next.phase.name !== "makahiki" || next.phase.step !== "hiring") throw new Error("unreachable");
	next.phase.submitted[pid] = structuredClone(order);
	if (next.turnOrder.every((p) => p in (next.phase as { submitted: object }).submitted)) resolveHiring(next);
	return { ok: true, value: next };
}

export function withdrawHiring(state: GameState, pid: PlayerId): Result<GameState> {
	if (state.phase.name !== "makahiki" || state.phase.step !== "hiring" || !(pid in state.phase.submitted)) return { ok: false, error: "No orders to withdraw" };
	const next = clone(state);
	if (next.phase.name === "makahiki" && next.phase.step === "hiring") delete next.phase.submitted[pid];
	return { ok: true, value: next };
}

export function pendingHiringPlayers(state: GameState): PlayerId[] {
	if (state.phase.name !== "makahiki" || state.phase.step !== "hiring") return [];
	const submitted = state.phase.submitted;
	return state.turnOrder.filter((p) => !(p in submitted));
}

// A player's placements applied to a copy of the board, for previews
export function applyHiringOrder(state: GameState, pid: PlayerId, order: HiringOrder, step = "Placement"): void {
	const p = state.players[pid];
	const placed: string[] = [];
	for (const x of order.units) {
		addUnit(state, x.type, pid, { at: "moku", moku: x.moku });
		placed.push(`${UNIT_STATS[x.type].name} in ${MOKU_NAME(x.moku)}`);
	}
	for (const x of order.waa) {
		addWaa(state, x.type, pid, { state: "beached", moku: x.moku, sea: x.sea });
		placed.push(`${WAA_STATS[x.type].name} at ${MOKU_NAME(x.moku)}`);
	}
	if (order.trainingGround) {
		p.trainingGround = order.trainingGround;
		placed.push(`a lua training ground in ${MOKU_NAME(order.trainingGround)}`);
	}
	const spent = hireCost(order.hire);
	if (placed.length) log(state, `${p.name}${spent ? ` spends ${spent} puaʻa and` : ""} places: ${placed.join("; ")}`, step);
	p.puaa = 0;
}

function resolveHiring(state: GameState): void {
	if (state.phase.name !== "makahiki" || state.phase.step !== "hiring") return;
	const frames: ReplayFrame[] = [snapshot(state, "Start", state.log.length)];
	log(state, `Makahiki, round ${state.round}: new forces are placed`);
	let from = state.log.length;
	// new aliʻi first
	for (const pid of state.turnOrder) {
		const promo = state.phase.promotions?.[pid];
		if (!promo || aliiOf(state, pid)) continue;
		const want = state.phase.submitted[pid]?.promote;
		if (want === "wait" && promo.canDefer) {
			state.players[pid].promotionDeferred = state.round;
			log(state, `${state.players[pid].name}'s new aliʻi needs more training: they will take command next Makahiki`, "Placement");
		} else {
			const heir = state.units[want && want !== "wait" && promo.units.includes(want) ? want : promo.units[0]];
			if (heir) promoteUnit(state, heir, "Placement");
		}
		if (state.log.length > from) frames.push(snapshot(state, "Placement", from, undefined, pid));
		from = state.log.length;
	}
	for (const pid of state.turnOrder) {
		applyHiringOrder(state, pid, state.phase.submitted[pid] ?? emptyHiring());
		if (state.log.length > from) frames.push(snapshot(state, "Placement", from, undefined, pid));
		from = state.log.length;
	}
	state.replay = { round: state.round, title: "Makahiki placement", frames };
	endRound(state);
}

// A legal hiring order chosen at random: used by tests, and for players who don't submit
export function randomHiringOrder(state: GameState, pid: PlayerId, rng: Rng): HiringOrder {
	const order = emptyHiring();
	if (canHire(state, pid)) {
		let left = state.players[pid].puaa;
		while (left >= 2) {
			const options = HIREABLE.filter((t) => costOf(t) <= left && left - costOf(t) !== 1);
			const t = options[Math.floor(nextFloat(rng) * options.length)];
			order.hire[t] = (order.hire[t] ?? 0) + 1;
			left -= costOf(t);
		}
	}
	const owned = mokuOwnedBy(state, pid);
	if (!owned.length) {
		const promo = promotionFor(state, pid);
		return promo ? { ...emptyHiring(), promote: promo.units[0] } : emptyHiring();
	}
	const pool = placementPool(state, pid, order.hire);
	const spots = shuffle(rng, owned);
	pool.units.forEach((type, i) => order.units.push({ moku: spots[i % spots.length], type }));
	const coast = owned.filter((m) => MOKU.find((x) => x.id === m)!.beaches.length > 0);
	pool.waa.forEach((type, i) => {
		const m = coast[i % coast.length];
		order.waa.push({ moku: m, sea: MOKU.find((x) => x.id === m)!.beaches[0].sea, type });
	});
	if (grantFor(state, pid).trainingGround) order.trainingGround = spots[0];
	const promo = promotionFor(state, pid);
	if (promo) order.promote = promo.units[0];
	return order;
}

export function withdrawConsolidation(state: GameState, pid: PlayerId): Result<GameState> {
	if (state.phase.name !== "makahiki" || state.phase.step !== "consolidation" || !(pid in state.phase.submitted)) return { ok: false, error: "No orders to withdraw" };
	const next = clone(state);
	if (next.phase.name === "makahiki" && next.phase.step === "consolidation") delete next.phase.submitted[pid];
	return { ok: true, value: next };
}

export function pendingConsolidationPlayers(state: GameState): PlayerId[] {
	if (state.phase.name !== "makahiki" || state.phase.step !== "consolidation") return [];
	const submitted = state.phase.submitted;
	return state.turnOrder.filter((p) => !(p in submitted));
}

function endRound(state: GameState): void {
	state.round += 1;
	state.phase = { name: "kauwela", submitted: {} };
	log(state, `Round ${state.round}. Kauwela begins.`);
	noteSeason(state, "makahiki", state.round - 1);
}
