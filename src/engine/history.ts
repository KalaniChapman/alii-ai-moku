// The story of a game: the board at the end of every season, with what stood out, for the
// recap. It's kept in the game itself, packed small (about 1 KB a season), and holds only
// what everyone could see.

import { MAJOR_ISLANDS, MOKU, SEAS, region, type RegionId } from "./board";
import { STARTING_MANA, type UnitType } from "./rules";
import type { BattleReport, GameState, Highlight, PlayerId, Season, Unit, Waa } from "./types";

const LETTER: Record<UnitType, string> = { pololu: "p", pikoi: "k", koa: "o", ihe: "i", maa: "m", lua: "l", alii: "a" };
const TYPE = Object.fromEntries(Object.entries(LETTER).map(([t, l]) => [l, t as UnitType]));
const BIG_BATTLE = 14; // units in it, for a battle to be worth a mention

// ---------- packing ----------

const ownersOf = (s: GameState): string => MOKU.map((m) => s.owner[m.id] ?? "-").join("");

// "moku number, owner, then a count and letter for each type", e.g. "12:0:3p1a"
function packUnits(s: GameState): string {
	const at = new Map<string, Map<UnitType, number>>();
	for (const u of Object.values(s.units)) {
		if (u.location.at !== "moku") continue;
		const place = u.location.moku;
		const key = `${MOKU.findIndex((m) => m.id === place)}:${u.owner}`;
		const n = at.get(key) ?? new Map<UnitType, number>();
		n.set(u.type, (n.get(u.type) ?? 0) + 1);
		at.set(key, n);
	}
	return [...at].map(([key, n]) => `${key}:${[...n].map(([t, c]) => `${c}${LETTER[t]}`).join("")}`).join(" ");
}

// "owner, type, sea zone number, moku number (or -), units aboard (an a if the aliʻi is)"
function packWaa(s: GameState): string {
	const aboard = new Map<string, Unit[]>();
	for (const u of Object.values(s.units)) if (u.location.at === "waa") aboard.set(u.location.waa, [...(aboard.get(u.location.waa) ?? []), u]);
	return Object.values(s.waa).map((w) => {
		const at = w.position.state === "beached" ? w.position.moku : null;
		const crew = aboard.get(w.id) ?? [];
		return [w.owner, w.type === "peleleu" ? "p" : "w", SEAS.findIndex((x) => x.id === w.position.sea), at ? MOKU.findIndex((m) => m.id === at) : "-", `${crew.length}${crew.some((u) => u.type === "alii") ? "a" : ""}`].join(":");
	}).join(" ");
}

// The board as it stood at the end of a season
export function seasonBoard(now: GameState, season: Season): GameState {
	const units: Record<string, Unit> = {};
	const waa: Record<string, Waa> = {};
	let n = 0;
	const add = (type: UnitType, owner: PlayerId, location: Unit["location"]) => {
		const id = `h${n++}`;
		units[id] = { id, type, owner, location };
	};
	for (const part of season.units ? season.units.split(" ") : []) {
		const [m, owner, types] = part.split(":");
		for (const [, count, letter] of types.matchAll(/(\d+)([a-z])/g)) for (let i = 0; i < Number(count); i++) add(TYPE[letter], Number(owner), { at: "moku", moku: MOKU[Number(m)].id });
	}
	for (const part of season.waa ? season.waa.split(" ") : []) {
		const [owner, type, sea, m, crew] = part.split(":");
		const id = `hw${n++}`;
		const at = SEAS[Number(sea)].id;
		waa[id] = { id, type: type === "p" ? "peleleu" : "waa", owner: Number(owner), name: "", position: m === "-" ? { state: "sea", sea: at } : { state: "beached", moku: MOKU[Number(m)].id, sea: at } };
		for (let i = 0; i < parseInt(crew); i++) add(i === 0 && crew.endsWith("a") ? "alii" : "pololu", Number(owner), { at: "waa", waa: id });
	}
	const out = new Set(season.out);
	return {
		...now,
		round: season.round,
		units,
		waa,
		owner: Object.fromEntries(MOKU.map((m, i) => [m.id, season.owner[i] === "-" ? null : Number(season.owner[i])])),
		players: now.players.map((p) => ({ ...p, mana: season.mana?.[p.id] ?? p.mana, eliminated: out.has(p.id), trainingGround: null })),
		replay: undefined,
		log: [],
	};
}

export const mokuHeld = (season: Season, pid: PlayerId): number => [...season.owner].filter((o) => o === String(pid)).length;

// ---------- what stood out ----------

const ISLANDS = MAJOR_ISLANDS.map((name) => ({ name, at: MOKU.flatMap((m, i) => (m.island === name ? [i] : [])) }));
const holder = (owner: string, at: number[]): string | null => (at.every((i) => owner[i] === owner[at[0]]) && owner[at[0]] !== "-" ? owner[at[0]] : null);

function leader(s: Season, players: number): PlayerId | null {
	const held = Array.from({ length: players }, (_, p) => mokuHeld(s, p));
	const most = Math.max(...held);
	return held.filter((n) => n === most).length === 1 ? held.indexOf(most) : null;
}

const place = (id: RegionId) => region(id).name;

function battleMark(s: GameState, b: BattleReport): Highlight {
	const [a, d] = [s.players[b.attacker].name, s.players[b.defender].name];
	const end = b.outcome === "attacker" ? `${a} wins.` : b.outcome === "defender" ? `${d} holds.` : b.outcome === "both-destroyed" ? "No one is left standing." : "Neither side prevails.";
	const what = b.kind === "naval" ? `A battle at sea in ${place(b.where)}` : b.invasion ? `${a} lands in ${place(b.where)}` : `${a} attacks ${place(b.where)}`;
	return { text: `${what}: ${a}'s ${b.attackers.length} against ${d}'s ${b.defenders.length}. ${end}`, at: [b.where], kind: "battle" };
}

function marksFor(s: GameState, season: Season, before: Season | undefined, fights: BattleReport[]): Highlight[] {
	const out: Highlight[] = [];
	const name = (p: PlayerId | string) => s.players[Number(p)].name;
	const size = (b: BattleReport) => b.attackers.length + b.defenders.length;
	const biggest = fights.slice().sort((x, y) => size(y) - size(x))[0];
	if (biggest && size(biggest) >= BIG_BATTLE) out.push(battleMark(s, biggest));
	if (season.stage === "kauwela") {
		for (const e of s.events ?? []) {
			if (e.round !== season.round || (e.kind !== "alii-lost" && e.kind !== "alii-lost-duel")) continue;
			out.push({ text: `${name(e.player)}'s aliʻi falls ${region(e.where).kind === "sea" ? "at sea in" : "in"} ${place(e.where)}${e.by === undefined ? "" : e.kind === "alii-lost-duel" ? `, in single combat with ${name(e.by)}'s` : `, to ${name(e.by)}`}.`, at: [e.where], kind: "alii" });
		}
	} else {
		for (const l of s.log) if (l.round === season.round && l.text.includes(" is assassinated in ")) out.push({ text: l.text, at: [], kind: "alii" });
	}
	if (before) {
		for (const i of ISLANDS) {
			const now = holder(season.owner, i.at);
			if (now !== null && now !== holder(before.owner, i.at)) out.push({ text: `${name(now)} holds all of ${i.name}.`, at: i.at.map((m) => MOKU[m].id), kind: "island" });
		}
		for (const p of season.out) if (!before.out.includes(p)) out.push({ text: `${name(p)} is out of the game.`, at: [], kind: "out" });
		const first = leader(season, s.players.length);
		if (first !== null && first !== leader(before, s.players.length)) out.push({ text: `${name(first)} takes the lead, with ${mokuHeld(season, first)} moku.`, at: [], kind: "lead" });
	}
	if (s.phase.name === "over") {
		const last = s.log[s.log.length - 1]?.round === season.round ? s.log.filter((l) => /wins the game!$|ends without a winner\.$/.test(l.text)).pop() : undefined;
		if (last) out.push({ text: last.text, at: [], kind: "win" });
	}
	return out;
}

// ---------- keeping it ----------

const outOf = (s: GameState): PlayerId[] => s.players.filter((p) => p.eliminated).map((p) => p.id);

// Note the board at the end of a season: the start of the game, a Kauwela, or a Makahiki.
// `round` is the round that season belonged to.
export function noteSeason(state: GameState, stage: Season["stage"], round: number, fights: BattleReport[] = []): void {
	const past = state.history ?? (stage === "start" ? [] : historyFromLog(state, round, stage));
	const season: Season = { round, stage, owner: ownersOf(state), units: packUnits(state), waa: packWaa(state), mana: state.players.map((p) => p.mana), out: outOf(state), marks: [] };
	season.marks = marksFor(state, season, past[past.length - 1], fights);
	state.history = [...past, season];
}

// A game begun before seasons were kept: who held what can be worked back from the log,
// though not where the units were
export function historyFromLog(state: GameState, round: number, stage: Season["stage"]): Season[] {
	const byMoku = new Map(MOKU.map((m, i) => [m.name, i]));
	const byPlayer = new Map(state.players.map((p) => [p.name, p.id]));
	const changes: { round: number; stage: Season["stage"]; i: number; from: string; out?: PlayerId }[] = [];
	let makahiki = false;
	for (const l of state.log) {
		if (/^Kauwela, round \d+: orders resolve$/.test(l.text) || / Kauwela begins\.$/.test(l.text)) makahiki = false;
		if (/^Round \d+: consolidation$/.test(l.text)) makahiki = true;
		const where = { round: l.round, stage: (makahiki ? "makahiki" : "kauwela") as Season["stage"] };
		const took = [...byPlayer.keys()].find((n) => l.text.startsWith(`${n} takes `));
		if (took !== undefined) {
			const rest = l.text.slice(took.length + 7);
			const from = [...byPlayer.keys()].find((n) => rest.endsWith(` from ${n}`));
			const i = byMoku.get(from === undefined ? rest : rest.slice(0, -(from.length + 6)));
			if (i !== undefined) changes.push({ ...where, i, from: from === undefined ? "-" : String(byPlayer.get(from)) });
		}
		const gone = [...byPlayer.keys()].find((n) => l.text === `${n} has no units left and is out of the game` || l.text === `${n} has nothing left and is out of the game`);
		if (gone !== undefined) changes.push({ ...where, i: -1, from: "", out: byPlayer.get(gone) });
		const freed = [...byPlayer.keys()].find((n) => l.text.startsWith(`${n}'s moku are unclaimed again: `));
		if (freed !== undefined) for (const m of l.text.slice(`${freed}'s moku are unclaimed again: `.length).split("; ")) if (byMoku.has(m)) changes.push({ ...where, i: byMoku.get(m)!, from: String(byPlayer.get(freed)) });
		// moku whose troops went over: theirs had been whoever lost their last aliʻi
		const over = l.text.match(/^The troops in (.+) go over to /);
		const lost = state.log.slice(0, state.log.indexOf(l)).reverse().find((x) => x.round === l.round && / has no one left to lead them\.$/.test(x.text))?.text.replace(/ has no one left to lead them\.$/, "");
		if (over && lost !== undefined && byMoku.has(over[1]) && byPlayer.has(lost)) changes.push({ ...where, i: byMoku.get(over[1])!, from: String(byPlayer.get(lost)) });
	}
	// every season up to (not including) the one now being noted
	const seasons: Season[] = [{ round: 0, stage: "start", owner: "", out: [], marks: [] }];
	for (let r = 1; r <= round; r++) for (const st of ["kauwela", "makahiki"] as const) {
		if (r === round && st === stage) return unwind(state, seasons, changes);
		seasons.push({ round: r, stage: st, owner: "", out: [], marks: [] });
	}
	return unwind(state, seasons, changes);
}

// Work back from the board as it is now, undoing each season's changes
function unwind(state: GameState, seasons: Season[], changes: { round: number; stage: string; i: number; from: string; out?: PlayerId }[]): Season[] {
	const owner = ownersOf(state).split("");
	let out = outOf(state);
	const left = changes.slice();
	const order = (x: { round: number; stage: string }) => x.round * 2 + (x.stage === "makahiki" ? 1 : 0);
	for (const s of seasons.slice().reverse()) {
		while (left.length && order(left[left.length - 1]) > order(s)) {
			const c = left.pop()!;
			if (c.out !== undefined) out = out.filter((p) => p !== c.out);
			else owner[c.i] = c.from;
		}
		s.owner = owner.join("");
		s.out = out.slice();
	}
	seasons.forEach((s, i) => (s.marks = marksFor({ ...state, phase: { name: "kauwela", submitted: {} } }, s, seasons[i - 1], [])));
	return seasons;
}

// The seasons so far, for watching
export function seasonsOf(state: GameState): Season[] {
	if (state.phase.name === "draft" || state.phase.name === "setup") return [];
	if (state.history?.length) return withMana(state, state.history);
	const over = state.phase.name === "over";
	const makahiki = state.phase.name === "makahiki";
	// the season in hand hasn't been noted: finish with the board as it is now
	const round = over || makahiki ? state.round : state.round - 1;
	const past = historyFromLog(state, round, makahiki ? "kauwela" : "makahiki");
	if (round < 1) return withMana(state, past);
	const s = { ...state, history: past };
	noteSeason(s, makahiki ? "kauwela" : "makahiki", round);
	return withMana(state, s.history);
}

// Seasons worked out from the log, with everyone's mana filled in from it as well. It
// changes only in a Makahiki: the reckoning, then starting again at 0 under a new aliʻi.
function withMana(state: GameState, seasons: Season[]): Season[] {
	if (seasons.every((s) => s.mana)) return seasons;
	const changes = state.log.flatMap((l) => {
		for (const p of state.players) {
			const m = l.text.startsWith(`${p.name}: mana `) ? l.text.slice(p.name.length).match(/^: mana -?\d+ → (-?\d+) /) : null;
			if (m) return [{ round: l.round, player: p.id, to: Number(m[1]) }];
			if (l.text === `${p.name}'s mana starts again at 0 under the new aliʻi`) return [{ round: l.round, player: p.id, to: 0 }];
		}
		return [];
	});
	const mana = state.players.map(() => STARTING_MANA);
	return seasons.map((s) => {
		if (s.stage === "makahiki") for (const c of changes) if (c.round === s.round) mana[c.player] = c.to;
		return s.mana ? s : { ...s, mana: mana.slice() };
	});
}

export function seasonName(s: Season): string {
	return s.stage === "start" ? "The start" : `Round ${s.round} · ${s.stage === "kauwela" ? "after the Kauwela" : "after the Makahiki"}`;
}

