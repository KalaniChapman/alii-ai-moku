import { describe, expect, it } from "vitest";
import { MOKU, PRINCIPAL_MOKU, REGIONS, SEAS, region } from "../src/engine/board";
import { DEAL_CHART } from "../src/engine/rules";
import { newGame, pendingSetupPlayers, randomSetupOrder, submitSetup } from "../src/engine/setup";
import { mokuOwnedBy, unitsInMoku } from "../src/engine/state";
import type { GameState } from "../src/engine/types";

const NAMES = ["Kalani", "Pat", "Adam", "Dennis", "Rich", "Solomon", "Shawn"];

describe("board data", () => {
	it("has 31 moku (29 principal) and 20 sea zones, and Kaʻapuni Honua Channel for Planet Hawaiʻi", () => {
		expect(MOKU.length).toBe(31);
		expect(PRINCIPAL_MOKU.length).toBe(29);
		expect(SEAS.length).toBe(21);
		expect(SEAS[20].id).toBe("kaapuni-honua"); // last, so the recap's records of older games still line up
	});

	it("has symmetric adjacency", () => {
		for (const r of REGIONS) {
			for (const n of r.adjacent) expect(region(n).adjacent).toContain(r.id);
		}
	});

	it("has a border crossing point between every pair of neighbouring sea zones", () => {
		for (const s of SEAS) {
			for (const n of s.adjacent) if (region(n).kind === "sea") expect(s.gates[n]).toBeDefined();
		}
	});

	it("gives every moku at least one beach, each on an adjacent sea zone", () => {
		for (const m of MOKU) {
			expect(m.beaches.length).toBeGreaterThan(0);
			for (const b of m.beaches) expect(m.adjacent).toContain(b.sea);
		}
	});
});

function completeSetup(state: GameState): GameState {
	const rng = { state: 99 };
	for (const p of state.players) {
		const r = submitSetup(state, p.id, randomSetupOrder(state, p.id, rng));
		if (!r.ok) throw new Error(r.error);
		state = r.value;
	}
	return state;
}

describe("setup", () => {
	for (const n of [2, 3, 4, 5, 6, 7]) {
		it(`deals moku correctly for ${n} players`, () => {
			const s = newGame(NAMES.slice(0, n), 1234 + n);
			const chart = DEAL_CHART[n];
			for (const p of s.players) {
				const owned = mokuOwnedBy(s, p.id);
				expect(owned.length).toBe(chart.each);
				for (const m of owned) {
					const units = unitsInMoku(s, m);
					expect(units.map((u) => u.type)).toEqual(["pololu"]);
				}
			}
			const unowned = PRINCIPAL_MOKU.filter((m) => s.owner[m.id] === null);
			expect(unowned.length).toBe(chart.empty);
			expect(s.owner["niihau"]).toBeNull();
			expect(s.owner["kahoolawe"]).toBeNull();
		});
	}

	it("is deterministic for a given seed", () => {
		expect(newGame(NAMES.slice(0, 4), 42)).toEqual(newGame(NAMES.slice(0, 4), 42));
		expect(newGame(NAMES.slice(0, 4), 42)).not.toEqual(newGame(NAMES.slice(0, 4), 43));
	});

	it("rejects illegal setup orders", () => {
		const s = newGame(NAMES.slice(0, 4), 7);
		const mine = mokuOwnedBy(s, 0);
		const theirs = mokuOwnedBy(s, 1);
		const good = randomSetupOrder(s, 0, { state: 1 });

		const tooMany = { ...good, placements: good.placements.map((p) => ({ ...p, moku: mine[0] })) };
		expect(submitSetup(s, 0, tooMany).ok).toBe(false);

		const wrongMoku = { ...good, aliiMoku: theirs[0] };
		expect(submitSetup(s, 0, wrongMoku).ok).toBe(false);

		const wrongUnits = { ...good, placements: good.placements.map((p) => ({ ...p, type: "koa" as const })) };
		expect(submitSetup(s, 0, wrongUnits).ok).toBe(false);

		const missing = { ...good, placements: good.placements.slice(1) };
		expect(submitSetup(s, 0, missing).ok).toBe(false);

		expect(submitSetup(s, 0, good).ok).toBe(true);
	});

	it("waits for every player, then starts Kauwela with the right forces", () => {
		let s = newGame(NAMES.slice(0, 4), 2024);
		const before = JSON.stringify(s);
		const r = submitSetup(s, 0, randomSetupOrder(s, 0, { state: 5 }));
		expect(r.ok).toBe(true);
		expect(JSON.stringify(s)).toBe(before); // input not mutated
		if (!r.ok) return;
		expect(pendingSetupPlayers(r.value)).toEqual([1, 2, 3]);
		expect(r.value.phase.name).toBe("setup");

		s = completeSetup(s);
		expect(s.phase.name).toBe("kauwela");
		expect(s.round).toBe(1);
		for (const p of s.players) {
			const units = Object.values(s.units).filter((u) => u.owner === p.id);
			// 7 starting pololū + 4 pololū + 2 pīkoi + ali'i + ma'a + koa
			expect(units.length).toBe(7 + 6 + 3);
			expect(units.filter((u) => u.type === "alii").length).toBe(1);
			const waa = Object.values(s.waa).filter((w) => w.owner === p.id);
			expect(waa.length).toBe(1);
			const alii = units.find((u) => u.type === "alii")!;
			expect(alii.location).toEqual({ at: "moku", moku: (waa[0].position as { moku: string }).moku });
		}
	});

	it("survives a JSON round trip", () => {
		const s = completeSetup(newGame(NAMES.slice(0, 5), 77));
		expect(JSON.parse(JSON.stringify(s))).toEqual(s);
	});
});
