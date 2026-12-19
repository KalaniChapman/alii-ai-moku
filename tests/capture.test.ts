// Waʻa captured on an undefended shore, and waʻa captured at sea going on with their captor (20 Dec 2026)
import { describe, expect, it } from "vitest";
import { emptyOrders, previewOrders, submitKauwela } from "../src/engine/kauwela";
import { submitConsolidation } from "../src/engine/makahiki";
import { addUnit, addWaa, createGame, unitsOnWaa } from "../src/engine/state";
import type { GameState, KauwelaOrders, PlayerId, Unit, Waa } from "../src/engine/types";

function blank(seed = 1): GameState {
	const s = createGame(["A", "B"], seed);
	s.round = 3;
	s.phase = { name: "kauwela", submitted: {} };
	s.turnOrder = [0, 1];
	for (const [p, m] of [[0, "waimea"], [1, "kau"]] as const) {
		s.owner[m] = p;
		addUnit(s, "alii", p, { at: "moku", moku: m });
	}
	return s;
}
const ashore = (s: GameState, p: PlayerId, m: string, n = 1): Unit[] => {
	s.owner[m] = p;
	return Array.from({ length: n }, () => addUnit(s, "pololu", p, { at: "moku", moku: m }));
};
const afloat = (s: GameState, p: PlayerId, sea: string, n: number, type: "koa" | "pololu" = "koa"): Waa => {
	const w = addWaa(s, "waa", p, { state: "sea", sea });
	for (let i = 0; i < n; i++) addUnit(s, type, p, { at: "waa", waa: w.id });
	return w;
};
function play(s: GameState, orders: Record<PlayerId, KauwelaOrders>, submit: typeof submitKauwela = submitKauwela): GameState {
	for (const p of s.turnOrder) {
		const r = submit(s, p, orders[p] ?? emptyOrders());
		if (!r.ok) throw new Error(r.error);
		s = r.value;
	}
	return s;
}
const captures = (s: GameState) => (s.events ?? []).filter((e) => e.kind === "waa-captured" || e.kind === "waa-lost").map((e) => `${e.kind}:${e.player}:${e.weight}`).sort();

describe("taking an undefended moku captures the waʻa beached there", () => {
	it("by marching in, and it counts for mana like any capture", () => {
		const s = blank();
		const [u] = ashore(s, 0, "kaupo");
		s.owner.hana = 1;
		const w = addWaa(s, "peleleu", 1, { state: "beached", moku: "hana", sea: "m3" });
		const land = [{ units: [u.id], path: ["hana"] }];
		const after = play(s, { 0: { waa: {}, land } });
		expect([after.owner.hana, after.waa[w.id].owner]).toEqual([0, 0]);
		expect(captures(after)).toEqual(["waa-captured:0:2", "waa-lost:1:2"]);
		// a planning preview doesn't count on it: a captured waʻa takes no orders this Kauwela
		expect(previewOrders(s, 0, { waa: {}, land }).state.waa[w.id].owner).toBe(1);
	});

	it("by beaching there", () => {
		const s = blank();
		s.owner.hana = 1;
		const w = addWaa(s, "waa", 1, { state: "beached", moku: "hana", sea: "m3" });
		const mine = afloat(s, 0, "m3", 1);
		const after = play(s, { 0: { waa: { [mine.id]: [{ type: "beach", moku: "hana" }] }, land: [] } });
		expect(after.waa[w.id].owner).toBe(0);
	});

	it("in consolidation too", () => {
		let s = blank();
		const [u] = ashore(s, 0, "kaupo");
		s.owner.hana = 1;
		const w = addWaa(s, "waa", 1, { state: "beached", moku: "hana", sea: "m3" });
		s = play(s, {});
		s = play(s, { 0: { waa: {}, land: [{ units: [u.id], path: ["hana"] }] } }, submitConsolidation);
		expect(s.waa[w.id].owner).toBe(0);
	});

	it("but not a waʻa that launches first, nor your own", () => {
		const s = blank();
		const [u] = ashore(s, 0, "kaupo");
		s.owner.hana = 1;
		const w = addWaa(s, "waa", 1, { state: "beached", moku: "hana", sea: "m3" });
		const after = play(s, { 0: { waa: {}, land: [{ units: [u.id], path: ["hana"] }] }, 1: { waa: { [w.id]: [{ type: "launch" }] }, land: [] } });
		expect([after.owner.hana, after.waa[w.id].owner]).toEqual([0, 1]);
	});

	it("and its old owner's later orders for it are dropped", () => {
		const s = blank();
		const [u] = ashore(s, 0, "kaupo");
		s.owner.hana = 1;
		const w = afloat(s, 1, "m3", 0);
		// it beaches empty in step 1; the march takes Hāna after it; its launch in step 2 never happens
		const after = play(s, {
			0: { waa: {}, land: [{ units: [u.id], path: ["hana"] }] },
			1: { waa: { [w.id]: [{ type: "beach", moku: "hana" }, { type: "launch" }] }, land: [] },
		});
		expect([after.waa[w.id].owner, after.waa[w.id].position.state]).toEqual([0, "beached"]);
	});
});

describe("a waʻa captured at sea goes on with its captor", () => {
	// enough seeds that the 4+ capture roll comes up, with the fight always won
	const seeds = Array.from({ length: 30 }, (_, i) => i + 1);

	it("sails on and beaches with the waʻa that took it", () => {
		let captured = 0;
		for (const seed of seeds) {
			const s = blank(seed);
			const mine = afloat(s, 0, "m2", 9);
			const theirs = afloat(s, 1, "m3", 1, "pololu");
			const after = play(s, { 0: { waa: { [mine.id]: [{ type: "move", to: "m3" }, { type: "move", to: "m4" }, { type: "beach", moku: "kahoolawe" }] }, land: [] } });
			const prize = after.waa[theirs.id];
			if (!prize || prize.owner !== 0) continue;
			captured++;
			expect(prize.position).toEqual(after.waa[mine.id].position);
			expect(prize.position).toEqual({ state: "beached", moku: "kahoolawe", sea: "m4" });
			expect(unitsOnWaa(after, prize.id)).toHaveLength(0);
		}
		expect(captured).toBeGreaterThan(10);
	});

	it("takes none of its old owner's orders", () => {
		let captured = 0;
		for (const seed of seeds) {
			const s = blank(seed);
			const mine = afloat(s, 0, "m2", 9);
			const theirs = afloat(s, 1, "m3", 1, "pololu");
			const after = play(s, {
				0: { waa: { [mine.id]: [{ type: "move", to: "m3" }] }, land: [] },
				1: { waa: { [theirs.id]: [{ type: "move", to: "m2" }, { type: "move", to: "m1" }] }, land: [] },
			});
			const prize = after.waa[theirs.id];
			if (!prize || prize.owner !== 0) continue;
			captured++;
			expect(prize.position).toEqual(after.waa[mine.id].position);
		}
		expect(captured).toBeGreaterThan(5);
	});

	it("goes with the defenders' waʻa when they are the ones to win", () => {
		let captured = 0;
		for (const seed of seeds) {
			const s = blank(seed);
			const a = afloat(s, 0, "m2", 1, "pololu");
			const b = afloat(s, 1, "m4", 9);
			const r = play(s, {
				0: { waa: { [a.id]: [{ type: "move", to: "m4" }] }, land: [] },
				1: { waa: { [b.id]: [{ type: "move", to: "m3" }] }, land: [] },
			});
			const prize = r.waa[a.id];
			if (!prize || prize.owner !== 1) continue;
			captured++;
			expect(prize.position).toEqual(r.waa[b.id].position);
		}
		expect(captured).toBeGreaterThan(5);
	});
});
