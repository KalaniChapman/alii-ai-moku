// Setup phase (4.2 rules, "Setup" and "Starting units").
//
// Moku are dealt in one of two ways, chosen when the game is created:
//   random: dealt at random when the game is created (4.2);
//   ranked: every player submits a ranked list of the principal moku they want; once all
//           lists are in, moku are dealt in snake order (1-2-3-3-2-1…, the order set by
//           dice), each player taking the highest moku on their list still free. A player
//           whose list runs out gets the free moku bordering most of theirs.
// Each moku dealt gets one pololū.
// Each player then submits their whole setup at once (the rules allow all players
// to place simultaneously); when every order is in, they are applied together.
// This avoids 4 email round trips per player that turn-by-turn placement would need.
// With "random" placement, the engine makes every player's setup at random.

import { noteSeason } from "./history";
import { PRINCIPAL_MOKU, hasBeach, landNeighbours, moku } from "./board";
import { nextFloat, shuffle, type Rng } from "./rng";
import { ALII_ESCORT, DEAL_CHART, SETUP_EXTRA_UNITS, SETUP_MAX_EXTRA_PER_MOKU } from "./rules";
import { addUnit, addWaa, clone, computeTurnOrder, createGame, log, mokuOwnedBy } from "./state";
import type { GameOptions, GameState, PlayerId, Result, SetupOrder } from "./types";
import type { RegionId } from "./board";

export const DEFAULT_OPTIONS: GameOptions = { deal: "random", placement: "players", hotseatPrivacy: true };

export function newGame(playerNames: string[], seed: number, options: Partial<GameOptions> = {}): GameState {
	const state = createGame(playerNames, seed);
	state.options = { ...DEFAULT_OPTIONS, ...options };
	if (state.options.deal === "ranked") {
		state.phase = { name: "draft", submitted: {} };
		log(state, `Each player ranks the moku they want (at least ${draftMinimum(state)}); they are dealt in snake order once every list is in`);
		return state;
	}
	dealMoku(state);
	if (state.options.placement === "random") applyRandomSetups(state);
	return state;
}

function dealMoku(state: GameState): void {
	const chart = DEAL_CHART[state.players.length];
	const deck = shuffle(state.rng, PRINCIPAL_MOKU.map((m) => m.id));
	let i = 0;
	for (let n = 0; n < chart.each; n++) {
		for (const pid of state.turnOrder) {
			const m = deck[i++];
			state.owner[m] = pid;
			addUnit(state, "pololu", pid, { at: "moku", moku: m });
		}
	}
	log(state, `Moku dealt: ${chart.each} each, ${deck.length - i} left empty`);
}

// ---- Ranked deal ----

// How many moku each player gets, and how many they must rank (twice that, at most all 29)
export function draftShare(state: GameState): number {
	return DEAL_CHART[state.players.length].each;
}

export function draftMinimum(state: GameState): number {
	return Math.min(PRINCIPAL_MOKU.length, 2 * draftShare(state));
}

export function validateDraft(state: GameState, player: PlayerId, list: RegionId[]): string | null {
	const principal = new Set(PRINCIPAL_MOKU.map((m) => m.id));
	const seen = new Set<RegionId>();
	for (const m of list) {
		if (!principal.has(m)) return `${moku(m)?.name ?? m} can't be chosen: Niʻihau and Kahoʻolawe always start empty`;
		if (seen.has(m)) return `${moku(m).name} is on the list twice`;
		seen.add(m);
	}
	const min = draftMinimum(state);
	if (list.length < min) return `Rank at least ${min} moku (${list.length} so far)`;
	if (!state.players.some((p) => p.id === player)) return "Unknown player";
	return null;
}

export function submitDraft(state: GameState, player: PlayerId, list: RegionId[]): Result<GameState> {
	if (state.phase.name !== "draft") return { ok: false, error: "Not choosing moku now" };
	const error = validateDraft(state, player, list);
	if (error) return { ok: false, error };
	const next = clone(state);
	if (next.phase.name !== "draft") throw new Error("unreachable");
	next.phase.submitted[player] = list.slice();
	if (Object.keys(next.phase.submitted).length === next.players.length) resolveDraft(next);
	return { ok: true, value: next };
}

export function withdrawDraft(state: GameState, player: PlayerId): Result<GameState> {
	if (state.phase.name !== "draft" || !(player in state.phase.submitted)) return { ok: false, error: "No list to withdraw" };
	const next = clone(state);
	if (next.phase.name !== "draft") throw new Error("unreachable");
	delete next.phase.submitted[player];
	return { ok: true, value: next };
}

export function pendingDraftPlayers(state: GameState): PlayerId[] {
	if (state.phase.name !== "draft") return [];
	const submitted = state.phase.submitted;
	return state.players.filter((p) => !(p.id in submitted)).map((p) => p.id);
}

// The free moku bordering most of the player's moku (ties at random); any free moku if none border
function neighbourPick(state: GameState, player: PlayerId, free: RegionId[]): RegionId {
	const score = (m: RegionId) => landNeighbours(m).filter((n) => state.owner[n] === player).length;
	const best = Math.max(...free.map(score));
	const ties = free.filter((m) => score(m) === best);
	return ties[Math.floor(nextFloat(state.rng) * ties.length)];
}

// Deal in snake order: the turn order (set by dice when the game was created), then reversed, and so on
function resolveDraft(state: GameState): void {
	if (state.phase.name !== "draft") return;
	const lists = state.phase.submitted;
	const order = state.turnOrder.slice();
	const share = draftShare(state);
	const picks: NonNullable<GameState["draft"]>["picks"] = [];
	log(state, `Moku dealt from the ranked lists, in snake order starting with ${order.map((p) => state.players[p].name).join(", ")}`);
	for (let r = 0; r < share; r++) {
		const seq = r % 2 === 0 ? order : order.slice().reverse();
		for (const pid of seq) {
			const free = PRINCIPAL_MOKU.map((m) => m.id).filter((m) => state.owner[m] === null);
			const i = lists[pid].findIndex((m) => state.owner[m] === null);
			const m = i >= 0 ? lists[pid][i] : neighbourPick(state, pid, free);
			state.owner[m] = pid;
			addUnit(state, "pololu", pid, { at: "moku", moku: m });
			picks.push({ player: pid, moku: m, choice: i >= 0 ? i + 1 : null });
			const how = i >= 0 ? `choice ${i + 1}` : "list used up: the free moku bordering most of theirs";
			log(state, `${state.players[pid].name} takes ${moku(m).name} (${how})`);
		}
	}
	const empty = PRINCIPAL_MOKU.filter((m) => state.owner[m.id] === null).length;
	log(state, `Moku dealt: ${share} each, ${empty} left empty`);
	state.draft = { order, picks };
	state.phase = { name: "setup", submitted: {} };
	if (state.options?.placement === "random") applyRandomSetups(state);
}

// ---- Placing the starting units ----

export function validateSetupOrder(state: GameState, player: PlayerId, order: SetupOrder): string | null {
	const owned = new Set(mokuOwnedBy(state, player));
	const pool = SETUP_EXTRA_UNITS.slice();
	const perMoku = new Map<string, number>();
	for (const p of order.placements) {
		if (!owned.has(p.moku)) return `You don't control ${p.moku}`;
		const idx = pool.indexOf(p.type);
		if (idx < 0) return `Too many ${p.type} in setup placements`;
		pool.splice(idx, 1);
		perMoku.set(p.moku, (perMoku.get(p.moku) ?? 0) + 1);
		if (perMoku.get(p.moku)! > SETUP_MAX_EXTRA_PER_MOKU) {
			return `At most ${SETUP_MAX_EXTRA_PER_MOKU} extra units may be placed in ${moku(p.moku).name}`;
		}
	}
	if (pool.length > 0) return `Setup placements incomplete: still to place ${pool.join(", ")}`;
	if (!owned.has(order.aliiMoku)) return `Your aliʻi must start in a moku you control`;
	if (!hasBeach(order.aliiMoku, order.aliiBeach)) {
		return `${moku(order.aliiMoku).name} has no beach on ${order.aliiBeach}`;
	}
	return null;
}

export function submitSetup(state: GameState, player: PlayerId, order: SetupOrder): Result<GameState> {
	if (state.phase.name !== "setup") return { ok: false, error: "Not in the setup phase" };
	if (!state.players.some((p) => p.id === player)) return { ok: false, error: "Unknown player" };
	const error = validateSetupOrder(state, player, order);
	if (error) return { ok: false, error };

	const next = clone(state);
	if (next.phase.name !== "setup") throw new Error("unreachable");
	next.phase.submitted[player] = order;

	if (Object.keys(next.phase.submitted).length === next.players.length) {
		applyAllSetups(next);
	}
	return { ok: true, value: next };
}

export function withdrawSetup(state: GameState, player: PlayerId): Result<GameState> {
	if (state.phase.name !== "setup" || !(player in state.phase.submitted)) return { ok: false, error: "No setup to withdraw" };
	const next = clone(state);
	if (next.phase.name !== "setup") throw new Error("unreachable");
	delete next.phase.submitted[player];
	return { ok: true, value: next };
}

// Which players still owe a setup order (used for "waiting on..." and reminder emails)
export function pendingSetupPlayers(state: GameState): PlayerId[] {
	if (state.phase.name !== "setup") return [];
	const submitted = state.phase.submitted;
	return state.players.filter((p) => !(p.id in submitted)).map((p) => p.id);
}

function applyAllSetups(state: GameState): void {
	if (state.phase.name !== "setup") return;
	for (const pid of state.turnOrder) {
		const order = state.phase.submitted[pid];
		for (const p of order.placements) {
			addUnit(state, p.type, pid, { at: "moku", moku: p.moku });
		}
		addUnit(state, "alii", pid, { at: "moku", moku: order.aliiMoku });
		for (const t of ALII_ESCORT) addUnit(state, t, pid, { at: "moku", moku: order.aliiMoku });
		addWaa(state, "waa", pid, { state: "beached", moku: order.aliiMoku, sea: order.aliiBeach });
		const name = state.players[pid].name;
		log(state, `${name}'s aliʻi takes up residence in ${moku(order.aliiMoku).name}`);
	}
	state.round = 1;
	state.turnOrder = computeTurnOrder(state);
	state.phase = { name: "kauwela", submitted: {} };
	log(state, "Setup complete. Kauwela begins.");
	noteSeason(state, "start", 0);
}

// "Random" placement: every player's starting units placed at random, straight away
function applyRandomSetups(state: GameState): void {
	if (state.phase.name !== "setup") return;
	for (const p of state.players) state.phase.submitted[p.id] = randomSetupOrder(state, p.id, state.rng);
	log(state, "Starting units placed at random");
	applyAllSetups(state);
}

// A legal random setup; used by tests, quick-start games and absent players
export function randomSetupOrder(state: GameState, player: PlayerId, rng: Rng): SetupOrder {
	const owned = mokuOwnedBy(state, player);
	const placements: SetupOrder["placements"] = [];
	const perMoku = new Map<string, number>();
	for (const type of SETUP_EXTRA_UNITS) {
		const choices = owned.filter((m) => (perMoku.get(m) ?? 0) < SETUP_MAX_EXTRA_PER_MOKU);
		const m = choices[Math.floor(nextFloat(rng) * choices.length)];
		perMoku.set(m, (perMoku.get(m) ?? 0) + 1);
		placements.push({ moku: m, type });
	}
	const aliiMoku = owned[Math.floor(nextFloat(rng) * owned.length)];
	const beaches = moku(aliiMoku).beaches;
	const aliiBeach = beaches[Math.floor(nextFloat(rng) * beaches.length)].sea;
	return { placements, aliiMoku, aliiBeach };
}

// A random ranked list of the minimum length (tests and quick-start games)
export function randomDraftList(state: GameState, rng: Rng): RegionId[] {
	return shuffle(rng, PRINCIPAL_MOKU.map((m) => m.id)).slice(0, draftMinimum(state));
}
