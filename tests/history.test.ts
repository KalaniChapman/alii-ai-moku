// The record of every season, for the recap
import { describe, expect, it } from "vitest";
import { MOKU } from "../src/engine/board";
import { historyFromLog, mokuHeld, seasonBoard, seasonsOf } from "../src/engine/history";
import { advanceGame, pendingPlayers, submitForBot, viewFor } from "../src/engine/online";
import { newGame } from "../src/engine/setup";
import { mokuOwnedBy, unitsInMoku } from "../src/engine/state";
import type { GameState } from "../src/engine/types";

// Computers playing to win, with every board along the way
function playOut(players: number, seed: number, rounds: number): { s: GameState; boards: Map<string, GameState> } {
	let s = newGame(["Kalani", "Pat", "Dennis", "Adam"].slice(0, players), seed, { deal: "random", placement: "random" });
	const boards = new Map<string, GameState>([["0:start", s]]);
	const rng = { state: seed };
	while (s.phase.name !== "over" && s.round <= rounds) {
		const before = s.history!.length;
		s = submitForBot(s, pendingPlayers(s)[0], rng, true);
		if (s.history!.length > before) boards.set(`${s.history![s.history!.length - 1].round}:${s.history![s.history!.length - 1].stage}`, s);
	}
	return { s, boards };
}
const force = (s: GameState) => MOKU.map((m) => unitsInMoku(s, m.id).map((u) => `${u.owner}${u.type}`).sort().join());
const fleet = (s: GameState) => Object.values(s.waa).map((w) => `${w.owner}${w.type}${w.position.sea}${w.position.state === "beached" ? w.position.moku : ""}${Object.values(s.units).filter((u) => u.location.at === "waa" && u.location.waa === w.id).length}`).sort();

describe("the history of a game", () => {
	it("has every season, and each gives back the board as it was", { timeout: 60_000 }, () => {
		for (const [players, seed] of [[2, 1], [4, 2], [4, 3]]) {
			const { s, boards } = playOut(players, seed, 12);
			expect(s.history!.length).toBe(boards.size);
			for (const h of s.history!) {
				const was = boards.get(`${h.round}:${h.stage}`)!;
				const now = seasonBoard(s, h);
				expect(now.owner).toEqual(was.owner);
				expect(force(now)).toEqual(force(was));
				expect(fleet(now)).toEqual(fleet(was));
				for (const p of s.players) expect(mokuHeld(h, p.id)).toBe(mokuOwnedBy(was, p.id).length);
			}
			expect(JSON.stringify(s.history).length / s.history!.length).toBeLessThan(2500);
		}
	});

	it("notes what stood out, and how it ended", { timeout: 60_000 }, () => {
		const { s } = playOut(2, 1, 30);
		expect(s.phase.name).toBe("over");
		const marks = s.history!.flatMap((h) => h.marks);
		expect(marks[marks.length - 1].text).toMatch(/wins the game!$/);
		expect(marks.filter((m) => m.kind === "win")).toHaveLength(1);
		expect(marks.some((m) => m.kind === "island")).toBe(true);
		expect(marks.filter((m) => m.kind === "alii").length).toBe(s.events!.filter((e) => e.kind.startsWith("alii-lost")).length + s.log.filter((l) => l.text.includes("is assassinated")).length);
	});

	it("can be worked out from the log for a game begun before it was kept", { timeout: 60_000 }, () => {
		// (in the last two, players with no units go out while they still hold moku)
		for (const [players, seed] of [[2, 1], [4, 2], [4, 3], [3, 4], [4, 9], [4, 27]]) {
			const { s } = playOut(players, seed, 14);
			const real = s.history!;
			const last = real[real.length - 1];
			const old = { ...s, history: undefined };
			const worked = [...historyFromLog(old, last.round, last.stage), last];
			expect(worked.map((h) => `${h.round}${h.stage} ${h.owner} ${h.out}`)).toEqual(real.map((h) => `${h.round}${h.stage} ${h.owner} ${h.out}`));
			expect(seasonsOf(old).map((h) => h.owner)).toEqual(real.map((h) => h.owner));
			// mana too, and where only some seasons were kept in full
			expect(seasonsOf(old).map((h) => h.mana)).toEqual(real.map((h) => h.mana));
			const part = real.map((h, i) => (i < real.length / 2 ? { ...h, mana: undefined } : h));
			expect(seasonsOf({ ...s, history: part }).map((h) => h.mana)).toEqual(real.map((h) => h.mana));
			// and it's carried on from there
			if (s.phase.name !== "over") {
				let t: GameState = { ...old };
				while (!t.history) t = submitForBot(t, pendingPlayers(t)[0], { state: 5 }, true);
				expect(t.history.length).toBe(real.length + 1);
			}
		}
	});

	it("is the same for everyone online, and gives nothing away", () => {
		const s = newGame(["Kalani", "Pat", "Dennis"], 5, { deal: "random", placement: "random" });
		const r = advanceGame(s, (p) => p !== 0, () => 7, undefined, () => true).state;
		expect(viewFor(r, []).history).toEqual(r.history);
		expect(r.history).toHaveLength(1); // orders already in don't show
	});
});
