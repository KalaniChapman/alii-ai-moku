// Kauwela: the season of war. Every player submits orders; when all are in, they resolve
// step by step. Naval steps come first (each waʻa does one action per step), then land steps
// (each group moves one moku per step). Within a step, players act in priority order.
//
// A landing or march into a moku with enemy units in it is a battle, fought there and then
// (battles.ts); so is a waʻa entering coastal waters where an enemy fleet is at sea.
//
// Attacks and moves (decided 12 Dec 2026). Each unit may start one attack per Kauwela, or
// its aliʻi's number (2 at mana 5, 3 at mana 10) while with the aliʻi's force or fleet:
// marching into an enemy-held moku, landing in one, or engaging enemy waʻa at sea all count.
// Defending never counts. Units out of attacks can still move, by land or sea. Each unit
// marches one moku (or its aliʻi's moves); landing and sailing don't use land moves. Units
// may board after marching, and march on after landing.
// The aliʻi's fleet (21 Dec 2026): the waʻa that are with the aliʻi, step by step. A waʻa is
// with the aliʻi for a step if it begins the step where the aliʻi is (the same sea zone, or
// beached in the same moku) and either stays there or goes where the aliʻi goes in that step.
// Those steps may use the aliʻi's sailing range (2 × its moves), actions and attacks. A waʻa
// can join part-way through, and loses the bonuses as soon as it parts from the aliʻi. What
// it has already used counts throughout.
// Waʻa actions (decided 12 Dec 2026): 3 per waʻa, plus 2 for each move level of the aliʻi
// (5 at mana 3, 7 at mana 8) while with the aliʻi, checked step by step.
// A battle at sea costs no action: the waʻa paid for it with the sea move or launch that
// brought it there. A fleet that stays put and chooses to fight an arriving enemy pays nothing
// but the attack (it is defending aggressively).

import { noteSeason } from "./history";
import { hasBeach, isAdjacent, isPlanet, landNeighbours, moku, region, sea } from "./board";
import { attackMoku, captureBeached, navalContact } from "./battles";
import { leaderlessDefections } from "./mana";
import { aliiAttackCount, WAA_STATS } from "./rules";
import type { AttackGate } from "./battles";
import { clone, log, setOwner, unitsInMoku, unitsOnWaa } from "./state";
import type { BattleReport, GameState, KauwelaOrders, LandMove, PlayerId, ReplayFrame, Result, Unit, UnitId, Waa, WaaAction, WaaId, WaaPosition } from "./types";
import type { RegionId } from "./board";

// Number of moves an aliʻi (and units travelling with it) gets, by mana (4.2 rules)
export function aliiMoveCount(mana: number): number {
	if (mana >= 8) return 3;
	if (mana >= 3) return 2;
	return 1;
}

export const BASE_WAA_RANGE = 2;

// What an aliʻi's mana lets it do in a Kauwela: land moves, attacks, and for waʻa going with
// it, sea zones and actions
export function aliiCommand(mana: number): { moves: number; attacks: number; range: number; actions: number } {
	const moves = aliiMoveCount(mana);
	return { moves, attacks: aliiAttackCount(mana), range: BASE_WAA_RANGE * moves, actions: WAA_ACTION_LIMIT + WAA_ACTIONS_PER_MOVE * (moves - 1) };
}

// The same, in words
export function aliiCommandText(mana: number): string {
	const c = aliiCommand(mana);
	const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
	return `${n(c.moves, "land move")}, ${n(c.attacks, "attack")}; waʻa going with it: ${n(c.range, "sea zone")}, ${n(c.actions, "action")}`;
}
// Actions other than sailing (launch, beach, take aboard, put ashore, scuttle) per waʻa per Kauwela
export const WAA_ACTION_LIMIT = 3;
// Extra actions for each move level of the aliʻi, for waʻa in its fleet
export const WAA_ACTIONS_PER_MOVE = 2;

export function countsAsAction(a: WaaAction): boolean {
	return a.type !== "move";
}

// Why a waʻa has only the usual limit, when its aliʻi could give it more
const loneNote = (state: GameState, w: Waa, usual: boolean): string =>
	usual && aliiMoveCount(state.players[w.owner].mana) > 1 ? ". Only waʻa going with the aliʻi, step by step, can do more" : "";

// Group a waʻa's actions into resolution steps. Taking units aboard while beached is part
// of launching (or of whatever the waʻa does next), so it takes no step of its own and
// doesn't count against the action limit.
export function waaSteps(start: WaaPosition, actions: WaaAction[]): { steps: WaaAction[][]; actionCount: number } {
	const steps: WaaAction[][] = [];
	let pending: WaaAction[] = [];
	let beached = start.state === "beached";
	let actionCount = 0;
	for (const a of actions) {
		if (a.type === "embark" && beached) {
			pending.push(a);
			continue;
		}
		if (countsAsAction(a)) actionCount++;
		steps.push([...pending, a]);
		pending = [];
		if (a.type === "launch") beached = false;
		if (a.type === "beach") beached = true;
	}
	if (pending.length) steps.push(pending);
	return { steps, actionCount };
}

// Sea zones a waʻa may move this Kauwela: 2, multiplied by the aliʻi's moves when the
// waʻa is with the player's aliʻi for this step (`fleet`: those that are)
export function waaRange(state: GameState, waa: Waa, fleet?: Set<WaaId>): number {
	return BASE_WAA_RANGE * (inAliiFleet(state, waa, fleet) ? aliiMoveCount(state.players[waa.owner].mana) : 1);
}

// Actions a waʻa may take this Kauwela: 3, or 3 + 2 per extra aliʻi move (5, 7) when the
// waʻa is with the player's aliʻi for this step (`fleet`: those that are)
export function waaActionLimit(state: GameState, waa: Waa, fleet?: Set<WaaId>): number {
	const moves = inAliiFleet(state, waa, fleet) ? aliiMoveCount(state.players[waa.owner].mana) : 1;
	return WAA_ACTION_LIMIT + WAA_ACTIONS_PER_MOVE * (moves - 1);
}

function inAliiFleet(state: GameState, waa: Waa, fleet?: Set<WaaId>): boolean {
	return !!fleet?.has(waa.id) || unitsOnWaa(state, waa.id).some((u) => u.type === "alii" && u.owner === waa.owner);
}

// ---- Who is with the aliʻi, step by step ----

export const placeOfWaa = (p: WaaPosition): string => (p.state === "sea" ? `sea:${p.sea}` : `moku:${p.moku}`);

// Where a waʻa will be after a step's actions, if all goes to plan
function placeAfter(p: WaaPosition, group: WaaAction[] | undefined): string {
	let at = placeOfWaa(p);
	for (const a of group ?? []) {
		if (a.type === "launch") at = `sea:${p.sea}`;
		else if (a.type === "move") at = `sea:${a.to}`;
		else if (a.type === "beach") at = `moku:${a.moku}`;
	}
	return at;
}

function aliiPlace(state: GameState, pid: PlayerId): string | null {
	const alii = Object.values(state.units).find((u) => u.type === "alii" && u.owner === pid);
	if (!alii) return null;
	if (alii.location.at === "moku") return `moku:${alii.location.moku}`;
	const w = state.waa[alii.location.waa];
	return w ? placeOfWaa(w.position) : null;
}

// Work out, as a step begins, where each aliʻi is and is going, and which waʻa are with it
function musterFleets(state: GameState, ctx: Ctx, order: PlayerId[], plan: Map<WaaId, WaaAction[][]>, step: number): void {
	ctx.fleet.clear();
	ctx.alii.clear();
	for (const pid of order) {
		const at = aliiPlace(state, pid);
		ctx.aliiPlaces.push(at);
		if (!at) continue;
		const alii = Object.values(state.units).find((u) => u.type === "alii" && u.owner === pid)!;
		const mine = Object.values(state.waa).filter((w) => w.owner === pid);
		const group = (w: Waa) => (ctx.captured.has(w.id) ? undefined : plan.get(w.id)?.[step]);
		// the waʻa the aliʻi is aboard, or boards in this step
		const carrier = mine.find((w) => (alii.location.at === "waa" && alii.location.waa === w.id) || group(w)?.some((a) => a.type === "embark" && a.units.includes(alii.id)));
		const ashore = carrier && group(carrier)?.find((a) => a.type === "land" && a.units.includes(alii.id));
		const next = ashore ? `moku:${(ashore as { moku: RegionId }).moku}` : carrier ? placeAfter(carrier.position, group(carrier)) : at;
		ctx.alii.set(pid, { at, next });
		for (const w of mine) {
			const from = placeOfWaa(w.position);
			const to = placeAfter(w.position, group(w));
			if (from === at && (to === next || to === from)) ctx.fleet.add(w.id);
		}
	}
}

// Attacks for units landing from a waʻa: the aliʻi's number if it's among them, or landing
// beside them from another waʻa; otherwise 1
function landingAllowance(state: GameState, ctx: Ctx, w: Waa, units: Unit[], target: RegionId): number {
	const a = ctx.alii.get(w.owner);
	const led = units.some((u) => u.type === "alii" && u.owner === w.owner) || (!!a && a.at === placeOfWaa(w.position) && a.next === `moku:${target}`);
	return led ? aliiAttackCount(state.players[w.owner].mana) : 1;
}

// How many attacks a force may make: its aliʻi's number if the aliʻi is with it (or its waʻa are
// with the aliʻi's), otherwise 1
export function attackAllowance(state: GameState, units: Unit[], carriers: Waa[] = [], fleet?: Set<WaaId>): number {
	const alii = units.find((u) => u.type === "alii") ?? carriers.flatMap((w) => unitsOnWaa(state, w.id)).find((u) => u.type === "alii" && u.owner === w0owner(carriers));
	if (alii) return aliiAttackCount(state.players[alii.owner].mana);
	const fleetWaa = carriers.find((w) => fleet?.has(w.id));
	return fleetWaa ? aliiAttackCount(state.players[fleetWaa.owner].mana) : 1;
}
const w0owner = (ws: Waa[]) => ws[0]?.owner;

// Whether a force still has an attack: every unit in it must
function canAttack(ctx: Ctx, units: Unit[], allowance: number): boolean {
	return units.every((u) => (ctx.attacksUsed.get(u.id) ?? 0) < allowance);
}

function spendAttack(ctx: Ctx, units: Unit[]): void {
	for (const u of units) ctx.attacksUsed.set(u.id, (ctx.attacksUsed.get(u.id) ?? 0) + 1);
}

// The naval side of the attack rules, for battles.ts
function gateFor(state: GameState, ctx: Ctx): AttackGate {
	return {
		canInitiate: (fleet: Waa[], units: Unit[]) => canAttack(ctx, units, attackAllowance(state, units, fleet, ctx.fleet)),
		spend: (units: Unit[]) => spendAttack(ctx, units),
		captured: (w: Waa, by: Waa) => void ctx.following.set(w.id, by.id),
	};
}

export function emptyOrders(): KauwelaOrders {
	return { waa: {}, land: [] };
}

// Per-resolution bookkeeping
export interface Ctx {
	strict: boolean; // validation: report problems instead of skipping them
	noCombat?: boolean; // Makahiki: landings in occupied moku are not allowed
	errors: string[];
	movesUsed: Map<WaaId, number>;
	actionsUsed: Map<WaaId, number>; // actions (not sailing, not loading while beached) by each waʻa this Kauwela
	cameBySea: Set<UnitId>; // units landed this Kauwela (a march after landing starts from where they came ashore)
	landMovesUsed: Map<UnitId, number>; // moku marched by each unit this Kauwela
	attacksUsed: Map<UnitId, number>; // attacks started by each unit this Kauwela
	fleet: Set<WaaId>; // waʻa with their aliʻi in this step
	alii: Map<PlayerId, { at: string; next: string }>; // where each aliʻi is as this step begins, and where it's going
	aliiPlaces: (string | null)[]; // where the aliʻi is as each step begins (previews: one player)
	following: Map<WaaId, WaaId>; // waʻa captured at sea this Kauwela, and the waʻa each goes on with
	captured: Set<WaaId>; // waʻa that changed hands this Kauwela: they take no orders until the next
	halted: Set<LandMove>; // land moves stopped by contact
	inland: Map<LandMove, number>; // a march after a landing: moku of the path done so far
	battles: RegionId[]; // where fighting happened since the last replay frame
	reports: BattleReport[]; // and the battles themselves
}

export function fail(ctx: Ctx, state: GameState, msg: string, step: string): void {
	if (ctx.strict) ctx.errors.push(`${step}: ${msg}`);
	else log(state, `Order not carried out: ${msg}`, step);
}

function waaLabel(state: GameState, w: Waa): string {
	return `${state.players[w.owner].name}'s waʻa ${w.name}`;
}

function enemyUnitsIn(state: GameState, mokuId: string, player: PlayerId) {
	return unitsInMoku(state, mokuId).filter((u) => u.owner !== player);
}

// Waʻa captured at sea that go where this one goes
function followers(state: GameState, w: Waa, ctx: Ctx): Waa[] {
	return [...ctx.following].filter(([, lead]) => lead === w.id).map(([id]) => state.waa[id]).filter((f) => f && f.owner === w.owner && f.position.state === "sea");
}

const withPrizes = (prizes: Waa[]) => (prizes.length ? `, with the captured ${prizes.map((f) => f.name).join(" and ")}` : "");

// A force has entered a moku no one is defending (any longer): it takes the moku, and any
// enemy waʻa beached there. (Planning previews leave the waʻa alone: captured waʻa take no
// orders until the next Kauwela.)
export function takeMoku(state: GameState, mokuId: string, player: PlayerId, step: string, ctx: Ctx): void {
	const prev = state.owner[mokuId];
	if (prev !== player) changeHands(state, mokuId, player, step);
	if (!ctx.strict) captureBeached(state, mokuId, player, step);
}

function changeHands(state: GameState, mokuId: string, player: PlayerId, step: string): void {
	const prev = state.owner[mokuId];
	const from = prev === null ? "" : ` from ${state.players[prev].name}`;
	log(state, `${state.players[player].name} takes ${moku(mokuId).name}${from}`, step);
	const at = state.log.length;
	setOwner(state, mokuId, player);
	for (let i = at; i < state.log.length; i++) state.log[i].step = step; // the training ground note, if any
}

// The moku a waʻa can reach from where it is: its own beach, or any moku with a beach on its sea zone
function canReachShore(w: Waa, mokuId: string): boolean {
	if (w.position.state === "beached") return w.position.moku === mokuId;
	return hasBeach(mokuId, w.position.sea);
}

// Waʻa landing on the same enemy-held shore in the same step: everyone comes ashore together
// and fights as one force. (If the shore has been cleared meanwhile, each simply lands.)
function landTogether(state: GameState, pid: PlayerId, target: RegionId, landings: { w: Waa; action: Extract<WaaAction, { type: "beach" | "land" }> }[], ctx: Ctx, step: string): void {
	const live = landings.filter((x) => state.waa[x.w.id] && x.w.owner === pid);
	if (!enemyUnitsIn(state, target, pid).length || live.length === 1) {
		for (const x of live) doWaaAction(state, x.w, x.action, ctx, step);
		return;
	}
	const going: { w: Waa; action: (typeof live)[number]["action"]; units: Unit[] }[] = [];
	const empty: typeof live = []; // no one aboard: they beach once the others have taken the shore
	for (const { w, action } of live) {
		const who = waaLabel(state, w);
		const units = action.type === "beach" ? unitsOnWaa(state, w.id) : action.units.map((id) => state.units[id]).filter((u) => u && u.location.at === "waa" && u.location.waa === w.id);
		if (!units.length) {
			if (action.type === "beach") empty.push({ w, action });
			continue;
		}
		if (!canAttack(ctx, units, landingAllowance(state, ctx, w, units, target))) {
			log(state, `${who} stays off ${moku(target).name}: those aboard have no attacks left this Kauwela`, step);
			continue;
		}
		going.push({ w, action, units });
	}
	const rest = () => {
		for (const x of empty) {
			if (enemyUnitsIn(state, target, pid).length) log(state, `${waaLabel(state, x.w)} stays off ${moku(target).name}: enemy units hold the shore and no one is aboard`, step);
			else if (state.waa[x.w.id]) doWaaAction(state, x.w, x.action, ctx, step);
		}
	};
	if (!going.length) return rest();
	if (going.length === 1) {
		doWaaAction(state, going[0].w, going[0].action, ctx, step);
		return rest();
	}
	const force = going.flatMap((x) => x.units);
	spendAttack(ctx, force);
	log(state, `${state.players[pid].name}'s waʻa ${going.map((x) => x.w.name).join(", ").replace(/, ([^,]*)$/, " and $1")} land together at ${moku(target).name}, held by the enemy`, step);
	// the sea they come from: where most of them are
	const seas = going.map((x) => x.w.position.sea);
	const from = seas.slice().sort((a, b) => seas.filter((z) => z === b).length - seas.filter((z) => z === a).length)[0];
	const lead = going.find((x) => x.w.position.sea === from)!.w;
	const end = attackMoku(state, force, target, { kind: "waa", waa: lead.id, sea: from }, step, ctx.battles, ctx.reports);
	if (end !== "won") return rest(); // the survivors are still aboard their own waʻa
	for (const { w, action } of going) {
		if (!state.waa[w.id]) continue;
		if (action.type === "beach") {
			const seaId = w.position.sea;
			for (const x of [w, ...followers(state, w, ctx)]) if (state.waa[x.id]) x.position = { state: "beached", moku: target, sea: seaId };
		}
	}
	for (const u of force) if (state.units[u.id]) ctx.cameBySea.add(u.id);
	takeMoku(state, target, pid, step, ctx);
	rest();
}

export function doWaaAction(state: GameState, w: Waa, action: WaaAction, ctx: Ctx, step: string): void {
	const pid = w.owner;
	const who = waaLabel(state, w);
	switch (action.type) {
		case "launch": {
			if (w.position.state !== "beached") return fail(ctx, state, `${who} is already at sea`, step);
			const at = w.position;
			w.position = { state: "sea", sea: at.sea };
			// waʻa captured at sea that beached with it put out with it again
			const prizes = [...ctx.following].filter(([, lead]) => lead === w.id).map(([id]) => state.waa[id])
				.filter((f) => f && f.owner === pid && f.position.state === "beached" && f.position.moku === at.moku && f.position.sea === at.sea);
			for (const x of prizes) x.position = { state: "sea", sea: at.sea };
			log(state, `${who} launches into ${sea(at.sea).name}${withPrizes(prizes)}`, step);
			if (!ctx.strict && !ctx.noCombat) navalContact(state, w, step, ctx.battles, ctx.reports, gateFor(state, ctx));
			return;
		}
		case "move": {
			if (w.position.state !== "sea") return fail(ctx, state, `${who} must launch before moving`, step);
			const to = region(action.to);
			if (to.kind !== "sea" || !isAdjacent(w.position.sea, action.to, isPlanet(state))) {
				return fail(ctx, state, `${who} cannot sail from ${sea(w.position.sea).name} to ${to.name}`, step);
			}
			const used = ctx.movesUsed.get(w.id) ?? 0;
			const range = waaRange(state, w, ctx.fleet);
			if (used >= range) return fail(ctx, state, `${who} has used all ${range} of its moves${loneNote(state, w, range === BASE_WAA_RANGE)}`, step);
			ctx.movesUsed.set(w.id, used + 1);
			const prizes = followers(state, w, ctx);
			for (const x of [w, ...prizes]) x.position = { state: "sea", sea: action.to };
			log(state, `${who} sails into ${to.name}${withPrizes(prizes)}`, step);
			if (!ctx.strict && !ctx.noCombat) navalContact(state, w, step, ctx.battles, ctx.reports, gateFor(state, ctx));
			return;
		}
		case "beach": {
			if (w.position.state !== "sea") return fail(ctx, state, `${who} is already ashore`, step);
			if (!hasBeach(action.moku, w.position.sea)) {
				return fail(ctx, state, `${moku(action.moku).name} has no beach on ${sea(w.position.sea).name}`, step);
			}
			const seaId = w.position.sea;
			const aboard = unitsOnWaa(state, w.id);
			const prizes = followers(state, w, ctx);
			const ashore = () => {
				for (const x of [w, ...prizes]) if (state.waa[x.id]) x.position = { state: "beached", moku: action.moku, sea: seaId };
			};
			// Beaching where enemy units hold the shore is a landing in force: everyone aboard
			// comes ashore and fights (the defenders get their free attack, as with any landing)
			if (enemyUnitsIn(state, action.moku, pid).length > 0) {
				if (ctx.noCombat) {
					if (ctx.strict) return fail(ctx, state, `${moku(action.moku).name} is occupied by another player; no landings there in Makahiki`, step);
					log(state, `${who} cannot beach at ${moku(action.moku).name}: another player's units are there`, step);
					return;
				}
				if (aboard.length === 0 && !ctx.strict) {
					log(state, `${who} stays off ${moku(action.moku).name}: enemy units hold the shore and no one is aboard`, step);
					return;
				}
				if (ctx.strict) {
					// planning preview: assume the landing succeeds, so later orders see the units ashore
					w.position = { state: "beached", moku: action.moku, sea: seaId };
					for (const u of aboard) {
						u.location = { at: "moku", moku: action.moku };
						ctx.cameBySea.add(u.id);
					}
					return;
				}
				if (!canAttack(ctx, aboard, landingAllowance(state, ctx, w, aboard, action.moku))) {
					log(state, `${who} stays off ${moku(action.moku).name}: those aboard have no attacks left this Kauwela`, step);
					return;
				}
				spendAttack(ctx, aboard);
				log(state, `${who} beaches at ${moku(action.moku).name}, held by the enemy: everyone aboard lands`, step);
				const end = attackMoku(state, aboard, action.moku, { kind: "waa", waa: w.id, sea: seaId }, step, ctx.battles, ctx.reports);
				if (end !== "won" || !state.waa[w.id]) return; // the waʻa stays at sea with any survivors
				ashore();
				for (const u of aboard) if (state.units[u.id]) ctx.cameBySea.add(u.id);
				takeMoku(state, action.moku, pid, step, ctx);
				return;
			}
			// On a friendly or empty shore everyone aboard comes ashore as part of beaching, and
			// the moku is theirs. An empty waʻa takes nothing.
			ashore();
			const landed = aboard.length ? `, putting ${aboard.length} unit${aboard.length > 1 ? "s" : ""} ashore` : "";
			log(state, `${who} beaches at ${moku(action.moku).name}${landed}${withPrizes(prizes)}`, step);
			if (!aboard.length) return;
			for (const u of aboard) {
				u.location = { at: "moku", moku: action.moku };
				ctx.cameBySea.add(u.id);
			}
			takeMoku(state, action.moku, pid, step, ctx);
			return;
		}
		case "embark": {
			if (!canReachShore(w, action.moku)) return fail(ctx, state, `${who} cannot reach ${moku(action.moku).name}`, step);
			const capacity = WAA_STATS[w.type].capacity;
			let aboard = unitsOnWaa(state, w.id).length;
			let taken = 0;
			for (const id of action.units) {
				const u = state.units[id];
				if (!u && !ctx.strict) continue; // fell in a landing earlier this Kauwela
				if (!u || u.owner !== pid || u.location.at !== "moku" || u.location.moku !== action.moku) {
					fail(ctx, state, `a unit to pick up is not in ${moku(action.moku).name}`, step);
					continue;
				}
				if (aboard >= capacity) {
					fail(ctx, state, `${who} is full (${capacity} units)`, step);
					break;
				}
				u.location = { at: "waa", waa: w.id };
				aboard++;
				taken++;
			}
			if (taken) log(state, `${who} takes ${taken} unit${taken > 1 ? "s" : ""} aboard at ${moku(action.moku).name}`, step);
			return;
		}
		case "land": {
			if (!canReachShore(w, action.moku)) return fail(ctx, state, `${who} cannot reach ${moku(action.moku).name}`, step);
			const units = action.units.map((id) => state.units[id]).filter((u) => u && u.location.at === "waa" && u.location.waa === w.id);
			// beaching has already put its units ashore: an order to land them there as well is harmless
			const ashore = w.position.state === "beached" ? action.units.filter((id) => state.units[id]?.owner === pid && state.units[id].location.at === "moku" && (state.units[id].location as { moku: RegionId }).moku === action.moku).length : 0;
			if (units.length + ashore < action.units.length) fail(ctx, state, `some units to land are not aboard ${w.name}`, step);
			if (units.length === 0) return;
			if (ctx.noCombat && enemyUnitsIn(state, action.moku, pid).length > 0) {
				if (ctx.strict) return fail(ctx, state, `${moku(action.moku).name} is occupied by another player; no landings there in Makahiki`, step);
				log(state, `${who} cannot land at ${moku(action.moku).name}: another player got there first; the units stay aboard`, step);
				return;
			}
			if (!ctx.strict && enemyUnitsIn(state, action.moku, pid).length > 0) {
				const seaId = w.position.sea;
				if (!canAttack(ctx, units, landingAllowance(state, ctx, w, units, action.moku))) {
					log(state, `${who} can't land at ${moku(action.moku).name}: the units have no attacks left this Kauwela, and stay aboard`, step);
					return;
				}
				spendAttack(ctx, units);
				const end = attackMoku(state, units, action.moku, { kind: "waa", waa: w.id, sea: seaId }, step, ctx.battles, ctx.reports);
				if (end !== "won") return; // survivors (if any) are still aboard
				for (const u of units) if (state.units[u.id]) ctx.cameBySea.add(u.id);
				takeMoku(state, action.moku, pid, step, ctx);
				return;
			}
			for (const u of units) {
				u.location = { at: "moku", moku: action.moku };
				ctx.cameBySea.add(u.id);
			}
			log(state, `${who} lands ${units.length} unit${units.length > 1 ? "s" : ""} at ${moku(action.moku).name}`, step);
			takeMoku(state, action.moku, pid, step, ctx);
			return;
		}
		case "scuttle": {
			if (w.position.state !== "beached") return fail(ctx, state, `${who} must be beached to be scuttled`, step);
			if (unitsOnWaa(state, w.id).length > 0) return fail(ctx, state, `${who} must be empty to be scuttled`, step);
			delete state.waa[w.id];
			log(state, `${who} is scuttled at ${moku(w.position.moku).name}`, step);
			return;
		}
	}
}

// No one stays aboard a waʻa on a beach: units told to board a waʻa that then didn't launch
// are back ashore. (Planning previews leave them aboard, as the launch may be the next order.)
export function backAshore(state: GameState, w: Waa | undefined): void {
	if (!w || w.position.state !== "beached") return;
	for (const u of unitsOnWaa(state, w.id)) u.location = { at: "moku", moku: w.position.moku };
}

// Where a land move sets out from: its aliʻi's moku, or else its first unit's
function startOf(state: GameState, move: LandMove): RegionId | null {
	const units = move.units.map((id) => state.units[id]).filter((u) => u && u.location.at === "moku");
	const lead = units.find((u) => u.type === "alii") ?? units[0];
	return lead && lead.location.at === "moku" ? lead.location.moku : null;
}

// Moku a marching force may move: 1, or the aliʻi's moves if it is with them
function landMoveLimit(state: GameState, move: LandMove): number {
	const hasAlii = move.units.some((id) => state.units[id]?.type === "alii");
	const owner = state.units[move.units[0]]?.owner;
	return hasAlii && owner !== undefined ? aliiMoveCount(state.players[owner].mana) : 1;
}

// A march after a landing: how far it may go (the force's land moves; the landing used none)
export function inlandLimit(state: GameState, units: Unit[]): number {
	const alii = units.find((u) => u.type === "alii");
	return alii ? aliiMoveCount(state.players[alii.owner].mana) : 1;
}

// Check a march after a landing. The units landing are aboard a waʻa when the Kauwela starts;
// units of the player's already in the moku where they land, or in moku on the way, join them.
function checkInland(state: GameState, pid: PlayerId, move: LandMove, ctx: Ctx, used: Set<UnitId>): void {
	const label = "Marching on after landing";
	const units = move.units.map((id) => state.units[id]);
	for (const u of units) if (!u || u.owner !== pid) return fail(ctx, state, "a march includes a unit that isn't yours", label);
	const route = new Set([move.fromLanding!, ...move.path.slice(0, -1)]);
	for (const u of units) {
		if (used.has(u.id)) return fail(ctx, state, "a unit is given two land moves", label);
		used.add(u.id);
		// (checked after the first naval step: the force may already be ashore somewhere)
		if (u.location.at === "moku" && !route.has(u.location.moku) && !ctx.cameBySea.has(u.id)) return fail(ctx, state, "units joining a march after a landing must be in a moku on its way", label);
	}
	const limit = inlandLimit(state, units);
	if (move.path.length > limit) return fail(ctx, state, `the force has ${limit} land move${limit > 1 ? "s" : ""}; the march is ${move.path.length} moku`, label);
	let at = move.fromLanding!;
	for (const next of move.path) {
		if (!landNeighbours(at).includes(next)) return fail(ctx, state, `${moku(at).name} does not border ${region(next).name} by land`, label);
		at = next;
	}
}

// March one moku: into an empty or friendly moku, or an attack if enemy units are there.
// Returns false if the march stops.
function marchOne(state: GameState, pid: PlayerId, units: Unit[], here: RegionId, target: RegionId, allowance: { moves: number; attacks: number }, ctx: Ctx, step: string, how: string): boolean {
	const name = state.players[pid].name;
	if (units.some((u) => (ctx.landMovesUsed.get(u.id) ?? 0) >= allowance.moves)) {
		log(state, `${name}'s force in ${moku(here).name} has used its land moves this Kauwela and stops`, step);
		return false;
	}
	for (const u of units) ctx.landMovesUsed.set(u.id, (ctx.landMovesUsed.get(u.id) ?? 0) + 1);
	if (!ctx.strict && enemyUnitsIn(state, target, pid).length > 0) {
		if (!canAttack(ctx, units, allowance.attacks)) {
			log(state, `${name}'s force in ${moku(here).name} has no attacks left this Kauwela and stops`, step);
			return false;
		}
		spendAttack(ctx, units);
		const end = attackMoku(state, units, target, { kind: "moku", moku: here }, step, ctx.battles, ctx.reports);
		if (end !== "won") return false;
		takeMoku(state, target, pid, step, ctx);
		return true;
	}
	for (const u of units) u.location = { at: "moku", moku: target };
	log(state, `${name} ${how} ${units.length} unit${units.length > 1 ? "s" : ""} from ${moku(here).name} to ${moku(target).name}`, step);
	takeMoku(state, target, pid, step, ctx);
	return true;
}

// One moku of a march after a landing, once the force is ashore where it landed (or further along)
function doInlandStep(state: GameState, pid: PlayerId, move: LandMove, ctx: Ctx, step: string): void {
	if (ctx.halted.has(move)) return;
	const k = ctx.inland.get(move) ?? 0;
	if (k >= move.path.length) return;
	const here = k === 0 ? move.fromLanding! : move.path[k - 1];
	// those already there join the force that landed, once it's ashore
	const units = move.units
		.map((id) => state.units[id])
		.filter((u) => u && u.location.at === "moku" && u.location.moku === here);
	if (!units.length || (k === 0 && !units.some((u) => ctx.cameBySea.has(u.id)))) return; // not ashore yet (or the landing failed)
	ctx.inland.set(move, k + 1);
	const alii = units.find((u) => u.type === "alii");
	const allowance = alii
		? { moves: aliiMoveCount(state.players[pid].mana), attacks: aliiAttackCount(state.players[pid].mana) }
		: { moves: 1, attacks: 1 };
	if (!marchOne(state, pid, units, here, move.path[k], allowance, ctx, step, "marches")) ctx.halted.add(move);
}

// Check a land move against the state at the start of the land steps
function checkLandMove(state: GameState, pid: PlayerId, move: LandMove, ctx: Ctx, used: Set<UnitId>): void {
	const label = "Land move";
	if (move.units.length === 0) return fail(ctx, state, "a land move has no units", label);
	if (move.path.length === 0) return fail(ctx, state, "a land move has no destination", label);
	if (move.fromLanding) return checkInland(state, pid, move, ctx, used);
	const start = startOf(state, move);
	const withAlii = move.units.some((id) => state.units[id]?.type === "alii");
	// an aliʻi gathers up units it passes on the way; they then share its moves and attacks
	const joinAt = new Set(withAlii ? move.path.slice(0, -1) : []);
	for (const id of move.units) {
		const u = state.units[id];
		if (!u || u.owner !== pid) return fail(ctx, state, "a land move includes a unit that isn't yours", label);
		if (used.has(id)) return fail(ctx, state, "a unit is given two land moves from the same place", label);
		used.add(id);
		if (u.location.at !== "moku") return fail(ctx, state, "a unit given a land move will be aboard a waʻa when it should set off (to march after landing, add the march to the landing)", label);
		if (u.location.moku !== start && !joinAt.has(u.location.moku)) {
			return fail(ctx, state, withAlii ? "units joining an aliʻi must be in a moku on its route" : "units moving together must start in the same moku", label);
		}
	}
	const limit = landMoveLimit(state, move);
	if (move.path.length > limit) {
		return fail(ctx, state, `a land move of ${move.path.length} moku exceeds the limit of ${limit}`, label);
	}
	let at = start;
	if (!at) return;
	for (const next of move.path) {
		if (!landNeighbours(at).includes(next)) {
			return fail(ctx, state, `${moku(at).name} does not border ${region(next).name} by land`, label);
		}
		at = next;
	}
}

function doLandStep(state: GameState, pid: PlayerId, move: LandMove, k: number, ctx: Ctx, step: string): void {
	if (move.fromLanding) return doInlandStep(state, pid, move, ctx, step);
	if (ctx.halted.has(move) || k >= move.path.length) return;
	const from = k === 0 ? startOf(state, move) : move.path[k - 1];
	// units that joined along the way are picked up here too
	const units = move.units
		.map((id) => state.units[id])
		.filter((u) => u && u.location.at === "moku" && u.location.moku === from);
	if (units.length === 0) {
		ctx.halted.add(move);
		return;
	}
	const here = (units[0].location as { moku: string }).moku;
	const target = move.path[k];
	if (!landNeighbours(here).includes(target)) {
		ctx.halted.add(move);
		return fail(ctx, state, `${moku(here).name} does not border ${region(target).name}`, step);
	}
	const alii = units.find((u) => u.type === "alii");
	const allowance = alii
		? { moves: aliiMoveCount(state.players[pid].mana), attacks: aliiAttackCount(state.players[pid].mana) }
		: { moves: 1, attacks: 1 };
	if (!marchOne(state, pid, units, here, target, allowance, ctx, step, "moves")) ctx.halted.add(move);
}

export function newCtx(strict: boolean): Ctx {
	return { strict, errors: [], movesUsed: new Map(), actionsUsed: new Map(), cameBySea: new Set(), landMovesUsed: new Map(), attacksUsed: new Map(), fleet: new Set(), alii: new Map(), aliiPlaces: [], following: new Map(), captured: new Set(), halted: new Set(), inland: new Map(), battles: [], reports: [] };
}

// Snapshot of where everything is, for replaying a resolution one move at a time
export function snapshot(state: GameState, label: string, logFrom: number, battles?: RegionId[], player?: PlayerId, fights?: BattleReport[]): ReplayFrame {
	return {
		label,
		...(player !== undefined ? { player } : {}),
		...(battles?.length ? { battles: [...new Set(battles)] } : {}),
		...(fights?.length ? { fights: fights.slice() } : {}),
		units: structuredClone(state.units),
		waa: structuredClone(state.waa),
		owner: { ...state.owner },
		log: state.log.slice(logFrom).map((l) => l.text),
	};
}

// Run orders through the steps. Each step is one waʻa action for every waʻa (players in
// priority order), then one moku of every land move (same order). So naval forces get a
// slight initiative, but land attacks happen in step 1, and later landings may find the
// situation ashore has changed.
// In strict mode (validation and previews) only the given players' orders run, problems
// are collected, and contacts are not checked.
function runKauwela(state: GameState, orders: Record<PlayerId, KauwelaOrders>, order: PlayerId[], strict: boolean, frames?: ReplayFrame[]): Ctx {
	const ctx = newCtx(strict);
	// each waʻa's actions grouped into steps, worked out from where it starts
	const waaPlan = new Map<WaaId, WaaAction[][]>();
	for (const pid of order) {
		for (const [waaId, actions] of Object.entries(orders[pid]?.waa ?? {})) {
			const w = state.waa[waaId];
			waaPlan.set(waaId, w ? waaSteps(w.position, actions).steps : actions.map((a) => [a]));
		}
	}
	const navalSteps = Math.max(0, ...[...waaPlan.values()].map((g) => g.length));
	const navalStepsOf = (_m: LandMove) => navalSteps;
	// a march inland starts once its force is ashore, which may be as late as the last naval step
	const landSteps = Math.max(0, ...order.flatMap((pid) => (orders[pid]?.land ?? []).map((m) => m.path.length + (m.fromLanding ? navalStepsOf(m) : 0))));
	const steps = Math.max(navalSteps, landSteps);
	frames?.push(snapshot(state, "Start", state.log.length));
	const startOwner = new Map(Object.values(state.waa).map((w) => [w.id, w.owner]));
	const noteCaptures = () => {
		for (const w of Object.values(state.waa)) if (startOwner.get(w.id) !== w.owner) ctx.captured.add(w.id);
	};
	// One replay frame per waʻa action and per land move, so the replay can show them one by one.
	// Nothing logged means nothing happened, so no frame.
	let logFrom = state.log.length;
	const mark = (step: string, pid: PlayerId): void => {
		noteCaptures();
		if (frames && state.log.length > logFrom) frames.push(snapshot(state, step, logFrom, ctx.battles, pid, ctx.reports));
		logFrom = state.log.length;
		ctx.battles = [];
		ctx.reports = [];
	};
	for (let i = 0; i < steps; i++) {
		const step = `Step ${i + 1}`;
		logFrom = state.log.length;
		ctx.battles = [];
		ctx.reports = [];
		musterFleets(state, ctx, order, waaPlan, i);
		for (const pid of order) {
			// a player's landings on the same enemy-held shore in this step are one battle, fought
			// once their other waʻa have acted
			const landings = new Map<RegionId, { w: Waa; action: Extract<WaaAction, { type: "beach" | "land" }> }[]>();
			for (const waaId of Object.keys(orders[pid]?.waa ?? {})) {
				const group = waaPlan.get(waaId)?.[i];
				if (!group || ctx.captured.has(waaId)) continue;
				for (const action of group) {
					const w = state.waa[waaId];
					if (!w) {
						if (strict) ctx.errors.push(`${step}: waʻa ${waaId} no longer exists`);
						break;
					}
					if (w.owner !== pid) {
						ctx.errors.push(`${step}: waʻa ${w.name} is not yours`);
						break;
					}
					// the action limit, checked as each action happens (being with the aliʻi raises it)
					const free = action.type === "embark" && w.position.state === "beached";
					if (countsAsAction(action) && !free) {
						const used = ctx.actionsUsed.get(w.id) ?? 0;
						const limit = waaActionLimit(state, w, ctx.fleet);
						if (used >= limit) {
							fail(ctx, state, `Waʻa ${w.name} has used all its actions; the limit is ${limit} (sailing between sea zones doesn't count)${loneNote(state, w, limit === WAA_ACTION_LIMIT)}`, step);
							continue;
						}
						ctx.actionsUsed.set(w.id, used + 1);
					}
					if (!strict && !ctx.noCombat && (action.type === "beach" || action.type === "land") && w.position.state === "sea" && hasBeach(action.moku, w.position.sea) && enemyUnitsIn(state, action.moku, pid).length) {
						landings.set(action.moku, [...(landings.get(action.moku) ?? []), { w, action }]);
						continue;
					}
					doWaaAction(state, w, action, ctx, step);
				}
				if (!strict) backAshore(state, state.waa[waaId]);
				mark(step, pid);
			}
			for (const [target, together] of landings) {
				landTogether(state, pid, target, together, ctx, step);
				mark(step, pid);
			}
		}
		if (i === 0 && strict) {
			// Land moves are checked against the board as it stands when they start
			const used = new Set<UnitId>();
			for (const pid of order) for (const m of orders[pid]?.land ?? []) checkLandMove(state, pid, m, ctx, used);
			if (ctx.errors.length) return ctx;
		}
		for (const pid of order) {
			for (const m of orders[pid]?.land ?? []) {
				doLandStep(state, pid, m, i, ctx, step);
				mark(step, pid);
			}
		}
	}
	if (strict) {
		// a march inland needs the landing it follows
		for (const pid of order) {
			for (const m of orders[pid]?.land ?? []) {
				if (m.fromLanding && !ctx.inland.has(m) && !ctx.halted.has(m)) ctx.errors.push(`Marching on after landing: the force never lands at ${moku(m.fromLanding).name} (no landing there in your orders)`);
			}
		}
	}
	return ctx;
}

// A player's orders applied to the current board, ignoring everyone else's.
// Used to validate orders and to preview where things will end up.
export function previewOrders(state: GameState, pid: PlayerId, orders: KauwelaOrders): { state: GameState; errors: string[]; aliiPlaces: (string | null)[] } {
	const s = clone({ ...state, log: [], replay: undefined, history: undefined }); // none of these matter to a preview, and they're big
	const ctx = runKauwela(s, { [pid]: orders }, [pid], true);
	return { state: s, errors: ctx.errors, aliiPlaces: [...ctx.aliiPlaces, aliiPlace(s, pid)] };
}

export function submitKauwela(state: GameState, pid: PlayerId, orders: KauwelaOrders): Result<GameState> {
	if (state.phase.name !== "kauwela") return { ok: false, error: "Not in Kauwela" };
	const { errors } = previewOrders(state, pid, orders);
	if (errors.length) return { ok: false, error: errors.join("\n") };
	const next = clone(state);
	if (next.phase.name !== "kauwela") throw new Error("unreachable");
	next.phase.submitted[pid] = structuredClone(orders);
	if (orders.standing) next.players[pid].standing = structuredClone(orders.standing); // remembered for later rounds
	if (next.turnOrder.every((p) => p in (next.phase as { submitted: object }).submitted)) {
		resolveKauwela(next);
	}
	return { ok: true, value: next };
}

export function pendingKauwelaPlayers(state: GameState): PlayerId[] {
	if (state.phase.name !== "kauwela") return [];
	const submitted = state.phase.submitted;
	return state.turnOrder.filter((p) => !(p in submitted));
}

function resolveKauwela(state: GameState): void {
	if (state.phase.name !== "kauwela") return;
	log(state, `Kauwela, round ${state.round}: orders resolve`);
	const frames: ReplayFrame[] = [];
	runKauwela(state, state.phase.submitted, state.turnOrder, false, frames);
	// once everything has played out: forces whose aliʻi fell, with no one to take over, may go over to the killer
	const from = state.log.length;
	leaderlessDefections(state, "Aftermath");
	if (state.log.length > from) frames.push(snapshot(state, "Aftermath", from));
	state.replay = { round: state.round, title: "Kauwela plays out", frames };
	// consolidation closes the Kauwela; the Makahiki proper (mana, income, hiring) follows it
	state.phase = { name: "makahiki", step: "consolidation", submitted: {} };
	log(state, "Consolidation: the Kauwela's last moves");
	noteSeason(state, "kauwela", state.round, frames.flatMap((f) => f.fights ?? []));
}

// Take back submitted orders while others are still planning
export function withdrawKauwela(state: GameState, pid: PlayerId): Result<GameState> {
	if (state.phase.name !== "kauwela" || !(pid in state.phase.submitted)) return { ok: false, error: "No orders to withdraw" };
	const next = clone(state);
	if (next.phase.name === "kauwela") delete next.phase.submitted[pid];
	return { ok: true, value: next };
}
