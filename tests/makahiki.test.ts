import { describe, expect, it } from "vitest";
import { pendingConsolidationPlayers, pendingHiringPlayers, randomHiringOrder, submitConsolidation, submitHiring, withdrawConsolidation } from "../src/engine/makahiki";
import { addUnit, addWaa, createGame, unitsInMoku, unitsOnWaa } from "../src/engine/state";
import { previewConsolidation } from "../src/engine/makahiki";
import type { GameState, KauwelaOrders, LandMove, PlayerId } from "../src/engine/types";

const L = (land: LandMove[]): KauwelaOrders => ({ waa: {}, land });

function makahikiGame(): GameState {
	const s = createGame(["Kalani", "Pat"], 1);
	s.round = 1;
	s.phase = { name: "makahiki", step: "consolidation", submitted: {} };
	s.turnOrder = [0, 1];
	return s;
}

function submitAll(state: GameState, moves: Record<PlayerId, LandMove[]>): GameState {
	for (const pid of state.turnOrder) {
		const r = submitConsolidation(state, pid, L(moves[pid] ?? []));
		if (!r.ok) throw new Error(r.error);
		state = r.value;
	}
	return state;
}

describe("Consolidation (the end of the Kauwela)", () => {
	it("moves units one moku into own or empty moku, taking empty ones, then starts the next round", () => {
		let s = makahikiGame();
		s.owner["waialua"] = 0;
		s.owner["ewa"] = 1; // held by Pat but empty
		const a = addUnit(s, "pololu", 0, { at: "moku", moku: "waialua" });
		const b = addUnit(s, "koa", 0, { at: "moku", moku: "waialua" });
		addUnit(s, "pololu", 1, { at: "waa", waa: addWaa(s, "waa", 1, { state: "sea", sea: "o1" }).id }); // Pat is still in the game, at sea
		s = submitAll(s, { 0: [{ units: [a.id], path: ["ewa"] }, { units: [b.id], path: ["koolauloa"] }] });
		expect(s.owner["ewa"]).toBe(0);
		expect(s.owner["koolauloa"]).toBe(0);
		// then mana and income; Pat holds nothing, so only Kalani has hiring to do
		expect(s.phase.name === "makahiki" && s.phase.step).toBe("hiring");
		expect(pendingHiringPlayers(s)).toEqual([0]);
		const r = submitHiring(s, 0, randomHiringOrder(s, 0, { state: 3 }));
		if (!r.ok) throw new Error(r.error);
		expect(r.value.round).toBe(2);
		expect(r.value.phase.name).toBe("kauwela");
	});

	it("rejects moves into occupied enemy moku, two-moku moves, and units at sea", () => {
		const s = makahikiGame();
		const a = addUnit(s, "pololu", 0, { at: "moku", moku: "waialua" });
		addUnit(s, "pololu", 1, { at: "moku", moku: "ewa" });
		expect(submitConsolidation(s, 0, L([{ units: [a.id], path: ["ewa"] }])).ok).toBe(false);
		expect(submitConsolidation(s, 0, L([{ units: [a.id], path: ["koolauloa", "koolaupoko"] }])).ok).toBe(false);
		expect(submitConsolidation(s, 0, L([{ units: [a.id], path: ["kona-oahu"] }])).ok).toBe(false);
	});

	it("blocks the later player when two move into the same empty moku", () => {
		let s = makahikiGame();
		const a = addUnit(s, "pololu", 0, { at: "moku", moku: "waialua" });
		const b = addUnit(s, "pololu", 1, { at: "moku", moku: "waianae" });
		s = submitAll(s, { 0: [{ units: [a.id], path: ["ewa"] }], 1: [{ units: [b.id], path: ["ewa"] }] });
		expect(s.owner["ewa"]).toBe(0);
		expect(unitsInMoku(s, "waianae").length).toBe(1);
	});

	it("allows withdrawing until all have submitted", () => {
		const s = makahikiGame();
		const r = submitConsolidation(s, 0, L([]));
		if (!r.ok) throw new Error(r.error);
		expect(pendingConsolidationPlayers(r.value)).toEqual([1]);
		const w = withdrawConsolidation(r.value, 0);
		expect(w.ok && pendingConsolidationPlayers(w.value)).toEqual([0, 1]);
	});

	it("gives each waʻa one action, or one sea zone to sail, but not both", () => {
		const s = makahikiGame();
		const w = addWaa(s, "waa", 0, { state: "beached", moku: "waialua", sea: "o3" });
		const ok: KauwelaOrders = { waa: { [w.id]: [{ type: "launch" }] }, land: [] };
		expect(previewConsolidation(s, 0, ok).errors).toEqual([]);
		const two: KauwelaOrders = { waa: { [w.id]: [{ type: "launch" }, { type: "beach", moku: "waialua" }] }, land: [] };
		expect(previewConsolidation(s, 0, two).errors.join()).toContain("only one action");
		// one on a beach has to launch, which is its one action
		const errors = (id: string, ...actions: KauwelaOrders["waa"][string]) => previewConsolidation(s, 0, { waa: { [id]: actions }, land: [] }).errors.join();
		expect(errors(w.id, { type: "launch" }, { type: "move", to: "o1" })).toContain("only one action");
		expect(errors(w.id, { type: "move", to: "o1" })).toContain("must launch");
		const out = addWaa(s, "waa", 0, { state: "sea", sea: "o3" });
		expect(errors(out.id, { type: "move", to: "o2" })).toBe("");
		expect(errors(out.id, { type: "move", to: "o2" }, { type: "move", to: "kaiwi-channel" })).toContain("only one action");
		expect(errors(out.id, { type: "move", to: "o2" }, { type: "beach", moku: "ewa" })).toContain("only one action");
	});

	it("keeps waʻa out of sea zones with another player's waʻa in them, even empty ones", () => {
		const s = makahikiGame();
		const w = addWaa(s, "waa", 0, { state: "sea", sea: "o3" });
		for (let i = 0; i < 6; i++) addUnit(s, "koa", 0, { at: "waa", waa: w.id });
		addUnit(s, "pololu", 1, { at: "moku", moku: "kona-oahu" }); // so they stay in the game
		const empty = addWaa(s, "waa", 1, { state: "sea", sea: "o2" });
		const sail: KauwelaOrders = { waa: { [w.id]: [{ type: "move", to: "o2" }] }, land: [] };
		expect(previewConsolidation(s, 0, sail).errors.join()).toContain("can't enter O2");
		// launching counts as entering too
		const beached = addWaa(s, "waa", 0, { state: "beached", moku: "waialua", sea: "o3" });
		addWaa(s, "waa", 1, { state: "sea", sea: "o3" });
		expect(previewConsolidation(s, 0, { waa: { [beached.id]: [{ type: "launch" }] }, land: [] }).errors.join()).toContain("can't enter O3");
		// if someone gets there first, it stays where it is
		const t = makahikiGame();
		const a = addWaa(t, "waa", 0, { state: "sea", sea: "o3" });
		const b = addWaa(t, "waa", 1, { state: "sea", sea: "kaiwi-channel" });
		addUnit(t, "pololu", 0, { at: "waa", waa: a.id });
		addUnit(t, "pololu", 1, { at: "waa", waa: b.id });
		const both = submitAll2(t, { [t.turnOrder[0]]: { waa: { [t.turnOrder[0] === 0 ? a.id : b.id]: [{ type: "move", to: "o2" }] }, land: [] }, [t.turnOrder[1]]: { waa: { [t.turnOrder[1] === 0 ? a.id : b.id]: [{ type: "move", to: "o2" }] }, land: [] } });
		const inO2 = [a, b].filter((x) => both.waa[x.id].position.sea === "o2").map((x) => x.owner);
		expect(inO2).toEqual([t.turnOrder[0]]);
		expect(both.log.some((l) => l.text.includes("another player got there first"))).toBe(true);
		expect(both.waa[a.id].owner).toBe(0);
		void empty;
	});

	it("lets a waʻa at sea put units ashore in an empty moku, taking it, but not in an occupied one", () => {
		let s = makahikiGame();
		const w = addWaa(s, "waa", 0, { state: "sea", sea: "o2" });
		const a = addUnit(s, "pololu", 0, { at: "waa", waa: w.id });
		addUnit(s, "pololu", 1, { at: "moku", moku: "kona-oahu" });
		const blocked: KauwelaOrders = { waa: { [w.id]: [{ type: "land", moku: "kona-oahu", units: [a.id] }] }, land: [] };
		expect(previewConsolidation(s, 0, blocked).errors.join()).toContain("occupied");
		const ok: KauwelaOrders = { waa: { [w.id]: [{ type: "land", moku: "ewa", units: [a.id] }] }, land: [] };
		s = submitAll2(s, { 0: ok });
		expect(s.owner["ewa"]).toBe(0);
		expect(unitsOnWaa(s, w.id)).toEqual([]);
	});

	it("puts everyone ashore when a waʻa beaches, taking an unclaimed moku, and they can't also march", () => {
		const s = makahikiGame();
		s.owner["ewa"] = null;
		const w = addWaa(s, "waa", 0, { state: "sea", sea: "o2" });
		const a = addUnit(s, "pololu", 0, { at: "waa", waa: w.id });
		const plan: KauwelaOrders = { waa: { [w.id]: [{ type: "beach", moku: "ewa" }] }, land: [] };
		const t = submitAll2(s, { 0: plan });
		expect(t.owner["ewa"]).toBe(0);
		expect(t.units[a.id].location).toEqual({ at: "moku", moku: "ewa" });
		expect(previewConsolidation(s, 0, { ...plan, land: [{ units: [a.id], path: ["waianae"] }] }).errors.join()).toContain("can't also move by land");
	});

	it("does not let units put ashore also march", () => {
		const s = makahikiGame();
		const w = addWaa(s, "waa", 0, { state: "sea", sea: "o2" });
		const a = addUnit(s, "pololu", 0, { at: "waa", waa: w.id });
		const plan: KauwelaOrders = { waa: { [w.id]: [{ type: "land", moku: "ewa", units: [a.id] }] }, land: [{ units: [a.id], path: ["waianae"] }] };
		expect(previewConsolidation(s, 0, plan).errors.join()).toContain("can't also move by land");
	});

	it("records replay frames for the waʻa step and the land step", () => {
		let s = makahikiGame();
		const w = addWaa(s, "waa", 0, { state: "beached", moku: "waialua", sea: "o3" });
		const a = addUnit(s, "pololu", 0, { at: "moku", moku: "waialua" });
		s = submitAll2(s, { 0: { waa: { [w.id]: [{ type: "launch" }] }, land: [{ units: [a.id], path: ["ewa"] }] } });
		expect(s.replay?.title).toBe("Consolidation, then the Makahiki reckoning");
		expect(s.replay?.frames.map((f) => f.label)).toEqual(["Start", "Waʻa", "Land", "Mana"]);
	});
});

function submitAll2(state: GameState, orders: Record<PlayerId, KauwelaOrders>): GameState {
	for (const pid of state.turnOrder) {
		const r = submitConsolidation(state, pid, orders[pid] ?? { waa: {}, land: [] });
		if (!r.ok) throw new Error(r.error);
		state = r.value;
	}
	return state;
}
