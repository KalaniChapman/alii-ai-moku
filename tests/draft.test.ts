import { describe, expect, it } from "vitest";
import { PRINCIPAL_MOKU, landNeighbours } from "../src/engine/board";
import { DEAL_CHART } from "../src/engine/rules";
import {
	draftMinimum, newGame, pendingDraftPlayers, randomDraftList, submitDraft, withdrawDraft,
} from "../src/engine/setup";
import { mokuOwnedBy, unitsInMoku } from "../src/engine/state";
import type { GameState, PlayerId } from "../src/engine/types";
import type { RegionId } from "../src/engine/board";

const NAMES = ["Kalani", "Pat", "Adam", "Dennis", "Rich", "Solomon", "Shawn"];
const ALL = PRINCIPAL_MOKU.map((m) => m.id);

function submitAll(state: GameState, lists: Record<PlayerId, RegionId[]>): GameState {
	for (const p of state.players) {
		const r = submitDraft(state, p.id, lists[p.id]);
		if (!r.ok) throw new Error(r.error);
		state = r.value;
	}
	return state;
}

describe("ranked deal", () => {
	it("starts in the draft phase, with nothing dealt", () => {
		const s = newGame(NAMES.slice(0, 4), 1, { deal: "ranked" });
		expect(s.phase.name).toBe("draft");
		expect(Object.values(s.owner).every((o) => o === null)).toBe(true);
		expect(Object.keys(s.units).length).toBe(0);
		expect(pendingDraftPlayers(s)).toEqual([0, 1, 2, 3]);
	});

	it("asks for twice each player's share, at most all 29", () => {
		for (const n of [2, 3, 4, 5, 6, 7]) {
			const s = newGame(NAMES.slice(0, n), 1, { deal: "ranked" });
			expect(draftMinimum(s)).toBe(Math.min(29, 2 * DEAL_CHART[n].each));
		}
	});

	it("rejects short lists, repeats and the two small moku", () => {
		const s = newGame(NAMES.slice(0, 4), 1, { deal: "ranked" });
		expect(submitDraft(s, 0, ALL.slice(0, 13)).ok).toBe(false);
		expect(submitDraft(s, 0, [...ALL.slice(0, 13), ALL[0]]).ok).toBe(false);
		expect(submitDraft(s, 0, [...ALL.slice(0, 13), "niihau"]).ok).toBe(false);
		expect(submitDraft(s, 0, ALL.slice(0, 14)).ok).toBe(true);
	});

	it("deals in snake order, everyone taking their highest free choice", () => {
		// everyone wants the same moku in the same order: picks alternate along the snake
		let s = newGame(NAMES.slice(0, 3), 5, { deal: "ranked" });
		const order = s.turnOrder.slice();
		const same = ALL.slice(0, draftMinimum(s));
		s = submitAll(s, { 0: same, 1: same, 2: same });
		expect(s.phase.name).toBe("setup");
		const picks = s.draft!.picks;
		expect(s.draft!.order).toEqual(order);
		// round 1 in turn order, round 2 reversed
		expect(picks.slice(0, 3).map((p) => p.player)).toEqual(order);
		expect(picks.slice(3, 6).map((p) => p.player)).toEqual(order.slice().reverse());
		// the first 18 picks take the 18 moku listed, in list order
		expect(picks.slice(0, 18).map((p) => p.moku)).toEqual(same.slice(0, 18));
		// every pick on the list is the player's highest free choice: with identical lists,
		// choice numbers rise one at a time
		expect(picks.slice(0, 18).map((p) => p.choice)).toEqual(same.slice(0, 18).map((_, i) => i + 1));
	});

	it("gives each player their share, a pololū in each, and leaves the rest empty", () => {
		for (const n of [2, 3, 4, 5, 6, 7]) {
			let s = newGame(NAMES.slice(0, n), 100 + n, { deal: "ranked" });
			const rng = { state: 7 + n };
			const lists: Record<PlayerId, RegionId[]> = {};
			for (const p of s.players) lists[p.id] = randomDraftList(s, rng);
			s = submitAll(s, lists);
			for (const p of s.players) {
				const owned = mokuOwnedBy(s, p.id);
				expect(owned.length).toBe(DEAL_CHART[n].each);
				for (const m of owned) expect(unitsInMoku(s, m).map((u) => u.type)).toEqual(["pololu"]);
			}
			expect(s.owner["niihau"]).toBeNull();
			expect(s.owner["kahoolawe"]).toBeNull();
			const empty = ALL.filter((m) => s.owner[m] === null).length;
			expect(empty).toBe(DEAL_CHART[n].empty);
		}
	});

	it("uses the neighbour rule for picks beyond a player's list", () => {
		// 3 players, 9 each, 18 to rank. Two players rank the same 18; the third ranks 18 others
		// that overlap: by the end, the first two run out and fall back on neighbours
		let s = newGame(NAMES.slice(0, 3), 21, { deal: "ranked" });
		const shared = ALL.slice(0, 18);
		const third = ALL.slice(11, 29);
		s = submitAll(s, { 0: shared, 1: shared, 2: third });
		const fallback = s.draft!.picks.filter((p) => p.choice === null);
		expect(fallback.length).toBeGreaterThan(0);
		// each fallback pick is next to at least as many of the player's moku as any other moku free at that moment
		const owner: Record<RegionId, PlayerId | null> = Object.fromEntries(ALL.map((m) => [m, null]));
		for (const p of s.draft!.picks) {
			if (p.choice === null) {
				const free = ALL.filter((m) => owner[m] === null);
				const score = (m: RegionId) => landNeighbours(m).filter((n) => owner[n] === p.player).length;
				const best = Math.max(...free.map(score));
				expect(score(p.moku)).toBe(best);
			}
			owner[p.moku] = p.player;
		}
	});

	it("lets a player withdraw their list until the last one is in", () => {
		let s = newGame(NAMES.slice(0, 2), 3, { deal: "ranked" });
		const r = submitDraft(s, 0, ALL.slice(0, 28));
		expect(r.ok).toBe(true);
		s = (r as { value: GameState }).value;
		expect(pendingDraftPlayers(s)).toEqual([1]);
		const w = withdrawDraft(s, 0);
		expect(w.ok && pendingDraftPlayers(w.value)).toEqual([0, 1]);
	});

	it("places everyone's starting units at random when asked", () => {
		let s = newGame(NAMES.slice(0, 3), 8, { deal: "ranked", placement: "random" });
		const rng = { state: 1 };
		const lists: Record<PlayerId, RegionId[]> = {};
		for (const p of s.players) lists[p.id] = randomDraftList(s, rng);
		s = submitAll(s, lists);
		expect(s.phase.name).toBe("kauwela");
		expect(Object.values(s.units).filter((u) => u.type === "alii").length).toBe(3);
		const r = newGame(NAMES.slice(0, 3), 8, { placement: "random" });
		expect(r.phase.name).toBe("kauwela");
	});

	it("is reproducible with the same seed and lists", () => {
		const run = () => {
			let s = newGame(NAMES.slice(0, 4), 77, { deal: "ranked" });
			const rng = { state: 3 };
			const lists: Record<PlayerId, RegionId[]> = {};
			for (const p of s.players) lists[p.id] = randomDraftList(s, rng);
			return submitAll(s, lists);
		};
		expect(run()).toEqual(run());
	});
});
