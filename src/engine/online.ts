// What the game server needs on top of the rules: one way to submit in any phase, checking
// of orders that arrive over the network, the computer's turns, and each player's view of
// the game with everyone else's secrets left out.

import { botConsolidation, botDraft, botHiring, botKauwela, botSetup } from "./bot";
import { strategistConsolidation, strategistHiring, strategistKauwela } from "./strategist";
import { REGION_BY_ID } from "./board";
import { emptyOrders, pendingKauwelaPlayers, submitKauwela, withdrawKauwela } from "./kauwela";
import { emptyHiring, pendingConsolidationPlayers, pendingHiringPlayers, randomHiringOrder, submitConsolidation, submitHiring, withdrawConsolidation, withdrawHiring } from "./makahiki";
import type { Rng } from "./rng";
import { DEFAULT_CASUALTY_ORDER, type UnitType } from "./rules";
import { pendingDraftPlayers, pendingSetupPlayers, randomSetupOrder, submitDraft, submitSetup, withdrawDraft, withdrawSetup } from "./setup";
import { clone } from "./state";
import type { GameState, HiringOrder, KauwelaOrders, LandMove, MokuOrders, NavalStance, PlayerId, Result, SetupOrder, StandingOrders, WaaAction } from "./types";
import type { RegionId } from "./board";

export type AnyOrder = RegionId[] | SetupOrder | KauwelaOrders | HiringOrder;
export type Replay = NonNullable<GameState["replay"]>;

// The turn being waited on, e.g. "2:kauwela". Orders name it, so one sent late can't be taken for the next turn's.
export function turnKey(s: GameState): string {
	return `${s.round}:${s.phase.name === "makahiki" ? s.phase.step : s.phase.name}`;
}

export function turnName(s: GameState): string {
	switch (s.phase.name) {
		case "draft": return "Setup: ranking moku";
		case "setup": return "Setup: placing starting units";
		case "kauwela": return `Round ${s.round}: Kauwela orders`;
		case "makahiki": return s.phase.step === "consolidation" ? `Round ${s.round}: consolidation` : `Round ${s.round}: hiring and placement`;
		case "over": return "Game over";
	}
}

export function pendingPlayers(s: GameState): PlayerId[] {
	return [...pendingDraftPlayers(s), ...pendingSetupPlayers(s), ...pendingKauwelaPlayers(s), ...pendingConsolidationPlayers(s), ...pendingHiringPlayers(s)];
}

export function submitOrder(s: GameState, pid: PlayerId, order: AnyOrder): Result<GameState> {
	switch (s.phase.name) {
		case "draft": return submitDraft(s, pid, order as RegionId[]);
		case "setup": return submitSetup(s, pid, order as SetupOrder);
		case "kauwela": return submitKauwela(s, pid, order as KauwelaOrders);
		case "makahiki": return s.phase.step === "consolidation" ? submitConsolidation(s, pid, order as KauwelaOrders) : submitHiring(s, pid, order as HiringOrder);
		case "over": return { ok: false, error: "The game is over" };
	}
}

export function withdrawOrder(s: GameState, pid: PlayerId): Result<GameState> {
	switch (s.phase.name) {
		case "draft": return withdrawDraft(s, pid);
		case "setup": return withdrawSetup(s, pid);
		case "kauwela": return withdrawKauwela(s, pid);
		case "makahiki": return s.phase.step === "consolidation" ? withdrawConsolidation(s, pid) : withdrawHiring(s, pid);
		case "over": return { ok: false, error: "The game is over" };
	}
}

// ---------- checking orders from the network ----------
// The rules check that an order is legal. This checks its shape first, keeping only known
// fields, so a broken or tampered order can't jam everyone's turn when it is played out.

class BadOrder extends Error {}
const bad = (): never => {
	throw new BadOrder("That order couldn't be read. Reload the page and try again.");
};
const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : bad());
const arr = (x: unknown, max = 500): unknown[] => (Array.isArray(x) && x.length <= max ? x : bad());
const str = (x: unknown): string => (typeof x === "string" && x.length <= 60 ? x : bad());
const reg = (x: unknown): RegionId => (typeof x === "string" && Object.hasOwn(REGION_BY_ID, x) ? x : bad());
const mok = (x: unknown): RegionId => (REGION_BY_ID[reg(x)].kind === "moku" ? (x as RegionId) : bad());
const one = <T extends string>(x: unknown, of: readonly T[]): T => (of.includes(x as T) ? (x as T) : bad());
const ids = (x: unknown): string[] => [...new Set(arr(x).map(str))];
const STANCES: readonly NavalStance[] = ["engage", "avoid", "if-stronger"];
const INVADED = ["free-attack", "hold", "retreat"] as const;

function cleanStanding(x: unknown): StandingOrders {
	const o = obj(x);
	const casualtyOrder = arr(o.casualtyOrder, 20).map(str) as UnitType[];
	if ([...casualtyOrder].sort().join() !== [...DEFAULT_CASUALTY_ORDER].sort().join()) bad();
	return {
		invaded: one(o.invaded, INVADED),
		navalStance: one(o.navalStance, STANCES),
		casualtyOrder,
		...(o.challenge !== undefined ? { challenge: one(o.challenge, ["never", "champion", "alii"] as const) } : {}),
		...(o.acceptChallenge !== undefined ? { acceptChallenge: o.acceptChallenge === true } : {}),
		...(o.honourDuel !== undefined ? { honourDuel: o.honourDuel === true } : {}),
		...(o.duelReviewed !== undefined ? { duelReviewed: o.duelReviewed === true } : {}),
		...(o.rally !== undefined ? { rally: cleanRally(o.rally) } : {}),
	};
}

// Rally points: at most one moku for each island, on that island, and how many to leave behind
function cleanRally(x: unknown): NonNullable<StandingOrders["rally"]> {
	const out: NonNullable<StandingOrders["rally"]> = {};
	for (const [island, v] of Object.entries(obj(x))) {
		const r = obj(v);
		const m = mok(r.moku);
		if ((REGION_BY_ID[m] as { island?: string }).island !== island) bad();
		const keep = r.keep === undefined ? undefined : Number(r.keep);
		if (keep !== undefined && !(Number.isInteger(keep) && keep >= 0 && keep <= 20)) bad();
		out[island] = { moku: m, ...(keep ? { keep } : {}) };
	}
	return out;
}

function cleanWaaAction(x: unknown): WaaAction {
	const o = obj(x);
	switch (o.type) {
		case "launch": return { type: "launch" };
		case "scuttle": return { type: "scuttle" };
		case "move": return REGION_BY_ID[reg(o.to)].kind === "sea" ? { type: "move", to: o.to as RegionId } : bad();
		case "beach": return { type: "beach", moku: mok(o.moku) };
		case "embark": return { type: "embark", moku: mok(o.moku), units: ids(o.units) };
		case "land": return { type: "land", moku: mok(o.moku), units: ids(o.units) };
		default: return bad();
	}
}

function cleanKauwela(s: GameState, pid: PlayerId, x: unknown): KauwelaOrders {
	const o = obj(x);
	const out: KauwelaOrders = { waa: {}, land: [] };
	for (const [id, actions] of Object.entries(obj(o.waa ?? {}))) {
		if (!Object.hasOwn(s.waa, id) || s.waa[id].owner !== pid) bad();
		const list = arr(actions, 40).map(cleanWaaAction);
		if (list.length) out.waa[id] = list;
	}
	for (const m of arr(o.land ?? [])) {
		const l = obj(m);
		const move: LandMove = { units: ids(l.units), path: arr(l.path, 10).map(mok) };
		if (l.fromLanding !== undefined) move.fromLanding = mok(l.fromLanding);
		out.land.push(move);
	}
	if (o.standing !== undefined) out.standing = cleanStanding(o.standing);
	if (o.moku !== undefined) {
		out.moku = {};
		for (const [id, v] of Object.entries(obj(o.moku))) {
			const m = obj(v);
			const r: MokuOrders = {};
			if (m.invaded !== undefined) r.invaded = one(m.invaded, INVADED);
			if (m.retreatTo !== undefined) r.retreatTo = m.retreatTo === "sea" ? "sea" : mok(m.retreatTo);
			out.moku[mok(id)] = r;
		}
	}
	if (o.waaStance !== undefined) {
		out.waaStance = {};
		for (const [id, v] of Object.entries(obj(o.waaStance))) if (Object.hasOwn(s.waa, id)) out.waaStance[id] = one(v, STANCES);
	}
	return out;
}

function cleanHiring(x: unknown): HiringOrder {
	const o = obj(x);
	const hire: HiringOrder["hire"] = {};
	for (const [t, n] of Object.entries(obj(o.hire))) {
		if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 200) bad();
		hire[str(t) as UnitType] = n as number;
	}
	const out: HiringOrder = {
		hire,
		units: arr(o.units).map((u) => ({ moku: mok(obj(u).moku), type: str(obj(u).type) as UnitType })),
		waa: arr(o.waa).map((w) => ({ moku: mok(obj(w).moku), sea: reg(obj(w).sea), type: one(obj(w).type, ["waa", "peleleu"] as const) })),
	};
	if (o.trainingGround) out.trainingGround = mok(o.trainingGround);
	if (o.promote) out.promote = str(o.promote);
	return out;
}

export function cleanOrder(s: GameState, pid: PlayerId, x: unknown): Result<AnyOrder> {
	try {
		switch (s.phase.name) {
			case "draft": return { ok: true, value: arr(x, 60).map(mok) };
			case "setup": {
				const o = obj(x);
				return { ok: true, value: {
					placements: arr(o.placements, 20).map((p) => ({ moku: mok(obj(p).moku), type: str(obj(p).type) as UnitType })),
					aliiMoku: mok(o.aliiMoku),
					aliiBeach: reg(o.aliiBeach),
				} };
			}
			case "kauwela": return { ok: true, value: cleanKauwela(s, pid, x) };
			case "makahiki": return { ok: true, value: s.phase.step === "hiring" ? cleanHiring(x) : cleanKauwela(s, pid, x) };
			case "over": return { ok: false, error: "The game is over" };
		}
	} catch (e) {
		if (e instanceof BadOrder) return { ok: false, error: e.message };
		throw e;
	}
}

// ---------- the computer's turns ----------

// There are two computer players. The careful one (bot.ts) holds its ground and never risks
// its forces: it usually stands in for a person who has gone quiet. The other (strategist.ts)
// plays to win: it usually has a seat of its own. Players can choose either.
function botOrder(s: GameState, pid: PlayerId, rng: Rng, toWin: boolean): AnyOrder {
	if (toWin && s.phase.name === "kauwela") return strategistKauwela(s, pid);
	if (toWin && s.phase.name === "makahiki") return s.phase.step === "consolidation" ? strategistConsolidation(s, pid) : strategistHiring(s, pid, rng);
	switch (s.phase.name) {
		case "draft": return botDraft(s, rng);
		case "setup": return botSetup(s, pid, rng);
		case "makahiki": return s.phase.step === "consolidation" ? botConsolidation(s, pid) : botHiring(s, pid, rng);
		default: return botKauwela(s, pid);
	}
}

// Something always legal, should the bot's own order ever be refused
function fallbackOrder(s: GameState, pid: PlayerId, rng: Rng): AnyOrder {
	if (s.phase.name === "setup") return randomSetupOrder(s, pid, rng);
	if (s.phase.name === "makahiki" && s.phase.step === "hiring") return s.phase.grants[pid] || s.players[pid].puaa ? randomHiringOrder(s, pid, rng) : emptyHiring();
	return emptyOrders();
}

export function submitForBot(s: GameState, pid: PlayerId, rng: Rng, toWin = false): GameState {
	const r = submitOrder(s, pid, botOrder(s, pid, rng, toWin));
	if (r.ok) return r.value;
	const f = submitOrder(s, pid, fallbackOrder(s, pid, rng));
	if (!f.ok) throw new Error(`The computer has no legal order in ${turnKey(s)}: ${r.error} / ${f.error}`);
	return f.value;
}

// The server may only compute for 2 seconds per request. Should a chain of computer turns
// ever take this long, the rest give quick, cautious orders.
const THINKING_MS = 900;

// Take the computer's turns until a person is being waited on (or the game ends). With no
// people left to wait for, it stops rather than play on by itself. Returns every
// resolution on the way, so no one misses one, and leaves them out of the state.
// `toWin` says which computer players play to win.
// `reseed` gives fresh dice before each submission: the dice can't be worked out from earlier rolls.
export function advanceGame(start: GameState, isBot: (p: PlayerId) => boolean, reseed: () => number, first?: (s: GameState) => GameState, toWin: (p: PlayerId) => boolean = () => false): { state: GameState; replays: Replay[] } {
	let s = clone(start);
	const began = Date.now();
	const replays: Replay[] = [];
	const step = (f: (s: GameState) => GameState) => {
		s.rng = { state: reseed() >>> 0 };
		delete s.replay;
		s = f(s);
		if (s.replay) replays.push(s.replay);
		delete s.replay;
	};
	if (first) step(first);
	for (let guard = 0; guard < 500; guard++) {
		const waiting = pendingPlayers(s);
		const bot = waiting.find(isBot);
		if (bot === undefined) break;
		// anyone still in the game who isn't a computer?
		if (!s.players.some((p) => !p.eliminated && !isBot(p.id))) break;
		step((x) => submitForBot(x, bot, { state: reseed() >>> 0 }, toWin(bot) && Date.now() - began < THINKING_MS));
	}
	return { state: s, replays };
}

// ---------- what each player may see ----------

// The game as seen by the holder of these seats (none for a spectator). Left out: the dice,
// other players' orders (only that they are in), their standing orders, and their
// Makahiki reports and choices.
export function viewFor(state: GameState, seats: PlayerId[]): GameState {
	const s = clone(state);
	const mine = (p: PlayerId | string) => seats.includes(Number(p));
	s.rng = { state: 0 };
	for (const p of s.players) if (!mine(p.id)) delete p.standing;
	if (s.phase.name !== "over") {
		const sub = s.phase.submitted as Record<string, unknown>;
		for (const p of Object.keys(sub)) if (!mine(p)) sub[p] = null;
	}
	if (s.phase.name === "makahiki" && s.phase.step === "hiring") {
		for (const rec of [s.phase.grants, s.phase.promotions ?? {}]) for (const p of Object.keys(rec)) if (!mine(p)) delete (rec as Record<string, unknown>)[p];
	}
	if (s.makahiki) for (const p of Object.keys(s.makahiki.reports)) if (!mine(p)) delete (s.makahiki.reports as Record<string, unknown>)[p];
	return s;
}
