// Helpers for creating and querying GameState.

import { MOKU, type RegionId } from "./board";

const MOKU_BY_ID = Object.fromEntries(MOKU.map((m) => [m.id, m]));
import { roll } from "./rng";
import { PLAYER_COLOURS, STARTING_MANA, type UnitType, type WaaType } from "./rules";
import type { GameState, PlayerId, Unit, UnitLocation, Waa, WaaPosition } from "./types";

const WAA_NAMES = [
	"Kūkaʻilimoku", "Kūnuiākea", "Kūkealiʻi", "Kūʻula", "Hōkūloa", "Manu Kū", "Kaiholo",
	"Kaʻahumanu", "Makani Kona", "Mālamalama", "Nā Aliʻi Mano", "Pāʻū", "Kahaʻi", "Makaliʻi",
	"Kāneʻolouma", "Hōkūʻula", "Pīmoe", "Hāloa", "Pelehonuamea", "Ka Mano Nui", "Lonomakua",
	"Kūkaua", "Nalu Nui", "Mākāhā", "Hōkūleʻa", "Hawaiʻiloa", "Kaʻimi Nalu", "Pulelehua",
	"Mano Niho", "Kalani Nui",
];

export function createGame(playerNames: string[], seed: number): GameState {
	if (playerNames.length < 2 || playerNames.length > 7) {
		throw new Error("Aliʻi Ai Moku needs 2 to 7 players");
	}
	const state: GameState = {
		schemaVersion: 1,
		rng: { state: seed >>> 0 },
		round: 0,
		phase: { name: "setup", submitted: {} },
		players: playerNames.map((name, i) => ({
			id: i,
			name,
			colour: PLAYER_COLOURS[i],
			mana: STARTING_MANA,
			puaa: 0,
			eliminated: false,
		})),
		turnOrder: [],
		owner: Object.fromEntries(MOKU.map((m) => [m.id, null])),
		units: {},
		waa: {},
		nextId: 1,
		log: [],
	};
	state.turnOrder = computeTurnOrder(state);
	return state;
}

// Deep copy; engine functions never mutate their input state
export function clone(state: GameState): GameState {
	// finished seasons never change, and there can be many: share them
	const { history, ...rest } = state;
	const copy: GameState = structuredClone(rest);
	if (history) copy.history = history;
	return copy;
}

export function log(state: GameState, text: string, step?: string): void {
	state.log.push(step ? { round: state.round, text, step } : { round: state.round, text });
}

export function addUnit(state: GameState, type: UnitType, owner: PlayerId, location: UnitLocation): Unit {
	const unit: Unit = { id: `u${state.nextId++}`, type, owner, location };
	state.units[unit.id] = unit;
	return unit;
}

export function addWaa(state: GameState, type: WaaType, owner: PlayerId, position: WaaPosition): Waa {
	// the first name no other waʻa has, so they can be told apart
	const used = new Set(Object.values(state.waa).map((w) => w.name));
	let n = 0;
	const nth = () => `${WAA_NAMES[n % WAA_NAMES.length]}${n < WAA_NAMES.length ? "" : ` ${Math.floor(n / WAA_NAMES.length) + 1}`}`;
	while (used.has(nth())) n++;
	const name = nth();
	const waa: Waa = { id: `w${state.nextId++}`, type, owner, name, position };
	state.waa[waa.id] = waa;
	return waa;
}

export function unitsInMoku(state: GameState, mokuId: RegionId): Unit[] {
	return Object.values(state.units).filter((u) => u.location.at === "moku" && u.location.moku === mokuId);
}

export function unitsOnWaa(state: GameState, waaId: string): Unit[] {
	return Object.values(state.units).filter((u) => u.location.at === "waa" && u.location.waa === waaId);
}

// Change who holds a moku. A lua training ground in a moku taken by someone else is destroyed.
export function setOwner(state: GameState, mokuId: RegionId, player: PlayerId | null): void {
	const prev = state.owner[mokuId];
	if (prev === player) return;
	state.owner[mokuId] = player;
	if (prev !== null && state.players[prev].trainingGround === mokuId) {
		const p = state.players[prev];
		p.trainingGround = null;
		p.trainingGroundLost = true;
		state.log.push({ round: state.round, text: `${p.name}'s lua training ground in ${MOKU_BY_ID[mokuId]?.name ?? mokuId} is destroyed` });
	}
}

// Bring an older saved game up to the current rules: the lesser aliʻi was dropped on
// 10 Dec 2026, and any still on the board become koa
export function upgradeState(state: GameState): GameState {
	for (const u of Object.values(state.units)) if ((u.type as string) === "lesser_alii") u.type = "koa";
	for (const g of Object.values(state.phase.name === "makahiki" && state.phase.step === "hiring" ? state.phase.grants : {})) {
		g.units = g.units.map((t) => ((t as string) === "lesser_alii" ? "koa" : t));
	}
	for (const p of state.players) delete (p as { lesserAliiDeserted?: boolean }).lesserAliiDeserted;
	comeAshore(state);
	return state;
}

// Until 17 Dec 2026 units could stay aboard a waʻa on a beach. Now beaching puts them ashore
// and takes the moku, so in older games they come ashore here. Orders already submitted for
// such a waʻa are kept working: its units board again as it launches.
function comeAshore(state: GameState): void {
	for (const w of Object.values(state.waa)) {
		if (w.position.state !== "beached") continue;
		const at = w.position.moku;
		const aboard = unitsOnWaa(state, w.id);
		const holder = state.owner[at];
		if (!aboard.length || (holder !== null && holder !== w.owner) || unitsInMoku(state, at).some((u) => u.owner !== w.owner)) continue;
		for (const u of aboard) u.location = { at: "moku", moku: at };
		state.log.push({ round: state.round, text: `${state.players[w.owner].name}'s ${aboard.length} unit${aboard.length > 1 ? "s" : ""} aboard ${w.name} come ashore at ${MOKU_BY_ID[at].name}${holder === null ? " and take it" : ""} (rule: no one stays aboard a beached waʻa)` });
		if (holder === null) setOwner(state, at, w.owner);
		const submitted = state.phase.name === "kauwela" || (state.phase.name === "makahiki" && state.phase.step === "consolidation") ? state.phase.submitted[w.owner] : undefined;
		const actions = submitted?.waa[w.id];
		if (!submitted || !actions) continue;
		const launch = actions.findIndex((a) => a.type === "launch");
		if (launch < 0) continue;
		const landed = new Set(actions.slice(0, launch).flatMap((a) => (a.type === "land" ? a.units : [])));
		const staying = aboard.map((u) => u.id).filter((id) => !landed.has(id));
		submitted.waa[w.id] = [
			...(staying.length ? [{ type: "embark" as const, moku: at, units: staying }] : []),
			...actions.filter((a, i) => !(i < launch && a.type === "land")),
		];
	}
}

export function aliiOf(state: GameState, player: PlayerId): Unit | undefined {
	return Object.values(state.units).find((u) => u.owner === player && u.type === "alii");
}

export function unitsOf(state: GameState, player: PlayerId): Unit[] {
	return Object.values(state.units).filter((u) => u.owner === player);
}

export function mokuOwnedBy(state: GameState, player: PlayerId): RegionId[] {
	return Object.keys(state.owner).filter((m) => state.owner[m] === player);
}

// Highest mana first; ties broken by a d12 roll (re-rolled until distinct)
export function computeTurnOrder(state: GameState): PlayerId[] {
	const active = state.players.filter((p) => !p.eliminated);
	const tiebreak = new Map<PlayerId, number>();
	for (const p of active) tiebreak.set(p.id, roll(state.rng) + Math.floor(roll(state.rng, 1000)) / 1000);
	return active
		.slice()
		.sort((a, b) => b.mana - a.mana || tiebreak.get(b.id)! - tiebreak.get(a.id)!)
		.map((p) => p.id);
}
