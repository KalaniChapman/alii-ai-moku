import { describe, expect, it } from "vitest";
import { landNeighbours } from "../src/engine/board";
import { aliiMoveCount, emptyOrders, pendingKauwelaPlayers, previewOrders, submitKauwela, withdrawKauwela } from "../src/engine/kauwela";
import { submitConsolidation, pendingHiringPlayers, randomHiringOrder, submitHiring } from "../src/engine/makahiki";
import { addUnit, addWaa, createGame, unitsInMoku, unitsOnWaa, upgradeState } from "../src/engine/state";
import type { GameState, KauwelaOrders, PlayerId, WaaAction } from "../src/engine/types";
import { DEFAULT_STANDING } from "../src/engine/battles";

// A bare two-player game on Oʻahu, already in Kauwela, with a known turn order
function oahuGame(): GameState {
	const s = createGame(["Kalani", "Pat"], 1);
	s.round = 1;
	s.phase = { name: "kauwela", submitted: {} };
	s.turnOrder = [0, 1];
	return s;
}

function submitAll(state: GameState, orders: Record<PlayerId, KauwelaOrders>): GameState {
	for (const pid of state.turnOrder) {
		const r = submitKauwela(state, pid, orders[pid] ?? emptyOrders());
		if (!r.ok) throw new Error(r.error);
		state = r.value;
	}
	return state;
}

const types = (s: GameState, m: string) => unitsInMoku(s, m).map((u) => u.type).sort();

describe("aliʻi movement by mana", () => {
	it("gives 1 move below mana 3, 2 from mana 3, 3 from mana 8", () => {
		expect([0, 1, 2, 3, 7, 8, 10].map(aliiMoveCount)).toEqual([1, 1, 1, 2, 2, 3, 3]);
	});
});

describe("land moves", () => {
	it("moves into an empty unclaimed moku and takes it", () => {
		let s = oahuGame();
		s.owner["waialua"] = 0;
		const a = addUnit(s, "pololu", 0, { at: "moku", moku: "waialua" });
		s = submitAll(s, { 0: { waa: {}, land: [{ units: [a.id], path: ["koolauloa"] }] } });
		expect(types(s, "koolauloa")).toEqual(["pololu"]);
		expect(s.owner["koolauloa"]).toBe(0);
		expect(s.owner["waialua"]).toBe(0); // left empty, still held
		expect(s.phase.name).toBe("makahiki");
	});

	it("rejects non-adjacent and over-long moves", () => {
		const s = oahuGame();
		const a = addUnit(s, "pololu", 0, { at: "moku", moku: "waialua" });
		expect(submitKauwela(s, 0, { waa: {}, land: [{ units: [a.id], path: ["kona-oahu"] }] }).ok).toBe(false);
		expect(submitKauwela(s, 0, { waa: {}, land: [{ units: [a.id], path: ["ewa", "kona-oahu"] }] }).ok).toBe(false);
	});

	it("lets an aliʻi with mana 3 move two moku, taking its escort along", () => {
		let s = oahuGame();
		s.players[0].mana = 3;
		const alii = addUnit(s, "alii", 0, { at: "moku", moku: "waialua" });
		const koa = addUnit(s, "koa", 0, { at: "moku", moku: "waialua" });
		const move = { units: [alii.id, koa.id], path: ["ewa", "kona-oahu"] };
		s = submitAll(s, { 0: { waa: {}, land: [move] } });
		expect(types(s, "kona-oahu")).toEqual(["alii", "koa"]);
		expect(s.owner["ewa"]).toBe(0);
	});

	it("rejects a unit given two moves, or units starting in different moku", () => {
		const s = oahuGame();
		const a = addUnit(s, "pololu", 0, { at: "moku", moku: "waialua" });
		const b = addUnit(s, "pololu", 0, { at: "moku", moku: "ewa" });
		const twice = { waa: {}, land: [{ units: [a.id], path: ["ewa"] }, { units: [a.id], path: ["waianae"] }] };
		expect(submitKauwela(s, 0, twice).ok).toBe(false);
		const split = { waa: {}, land: [{ units: [a.id, b.id], path: ["waianae"] }] };
		expect(submitKauwela(s, 0, split).ok).toBe(false);
	});

	it("resolves in priority order: the first player takes an empty moku, the second must fight for it", () => {
		let s = oahuGame();
		const a = addUnit(s, "pololu", 0, { at: "moku", moku: "waialua" });
		const b = addUnit(s, "pololu", 1, { at: "moku", moku: "waianae" });
		s = submitAll(s, {
			0: { waa: {}, land: [{ units: [a.id], path: ["ewa"] }] },
			1: { waa: {}, land: [{ units: [b.id], path: ["ewa"] }] },
		});
		const texts = s.log.map((l) => l.text);
		expect(texts.findIndex((t) => t.includes("Kalani moves 1 unit from Waialua to ʻEwa"))).toBeLessThan(texts.findIndex((t) => t.startsWith("Pat attacks ʻEwa")));
		expect(texts.findIndex((t) => t.startsWith("Pat attacks ʻEwa"))).toBeGreaterThan(-1);
	});

	it("settles a land attack by battle: the winner holds the moku", () => {
		for (let seed = 1; seed <= 20; seed++) {
			let s = oahuGame();
			s.rng.state = seed;
			s.owner["ewa"] = 1;
			addUnit(s, "pololu", 1, { at: "moku", moku: "ewa" });
			const a = addUnit(s, "koa", 0, { at: "moku", moku: "waialua" });
			s = submitAll(s, { 0: { waa: {}, land: [{ units: [a.id], path: ["ewa"] }] } });
			const inEwa = unitsInMoku(s, "ewa");
			expect(new Set(inEwa.map((u) => u.owner)).size).toBeLessThanOrEqual(1); // never both sides left in the moku
			if (inEwa.length) expect(s.owner["ewa"]).toBe(inEwa[0].owner);
			if (s.owner["ewa"] === 0) expect(s.events?.some((e) => e.kind === "battle-won" && e.player === 0)).toBe(true);
		}
	});
});

describe("waʻa", () => {
	function withWaa() {
		const s = oahuGame();
		s.owner["waialua"] = 0;
		const w = addWaa(s, "waa", 0, { state: "beached", moku: "waialua", sea: "o3" });
		const units = [0, 1, 2].map(() => addUnit(s, "pololu", 0, { at: "moku", moku: "waialua" }));
		return { s, w, ids: units.map((u) => u.id) };
	}

	it("embarks, sails, lands and takes the moku, staying at sea", () => {
		const { s, w, ids } = withWaa();
		const plan: KauwelaOrders = {
			waa: {
				[w.id]: [
					{ type: "embark", moku: "waialua", units: ids },
					{ type: "launch" },
					{ type: "move", to: "o2" },
					{ type: "land", moku: "kona-oahu", units: ids },
				],
			},
			land: [],
		};
		const after = submitAll(s, { 0: plan });
		expect(types(after, "kona-oahu")).toEqual(["pololu", "pololu", "pololu"]);
		expect(after.owner["kona-oahu"]).toBe(0);
		expect(after.waa[w.id].position).toEqual({ state: "sea", sea: "o2" });
		expect(unitsOnWaa(after, w.id)).toEqual([]);
	});

	it("limits a waʻa to 2 moves, or 4 with a mana-3 aliʻi aboard", () => {
		const { s, w } = withWaa();
		const route: KauwelaOrders = {
			waa: { [w.id]: [{ type: "launch" }, { type: "move", to: "o1" }, { type: "move", to: "o2" }, { type: "move", to: "o3" }] },
			land: [],
		};
		expect(previewOrders(s, 0, route).errors.length).toBeGreaterThan(0);

		s.players[0].mana = 3;
		const alii = addUnit(s, "alii", 0, { at: "moku", moku: "waialua" });
		const withAlii: KauwelaOrders = {
			waa: { [w.id]: [{ type: "embark", moku: "waialua", units: [alii.id] }, ...route.waa[w.id]] },
			land: [],
		};
		expect(previewOrders(s, 0, withAlii).errors).toEqual([]);
	});

	it("only sails to adjacent sea zones and beaches where there is a beach", () => {
		const { s, w } = withWaa();
		const bad1 = { waa: { [w.id]: [{ type: "launch" as const }, { type: "move" as const, to: "m1" }] }, land: [] };
		expect(previewOrders(s, 0, bad1).errors.length).toBe(1);
		const bad2 = { waa: { [w.id]: [{ type: "launch" as const }, { type: "beach" as const, moku: "kona-oahu" }] }, land: [] };
		expect(previewOrders(s, 0, bad2).errors.length).toBe(1); // Kona, Oʻahu has no beach on O3
		const bad3 = { waa: { [w.id]: [{ type: "move" as const, to: "o1" }] }, land: [] };
		expect(previewOrders(s, 0, bad3).errors.length).toBe(1); // must launch first
	});

	it("allows 3 actions besides sailing, however many sea moves come between them", () => {
		const { s, w, ids } = withWaa();
		s.owner["ewa"] = 0;
		const chain: KauwelaOrders = {
			waa: {
				[w.id]: [
					{ type: "embark", moku: "waialua", units: ids },
					{ type: "launch" },
					{ type: "move", to: "o2" },
					{ type: "land", moku: "ewa", units: [ids[0]] },
					{ type: "move", to: "o3" },
				],
			},
			land: [],
		};
		expect(previewOrders(s, 0, chain).errors).toEqual([]); // launch and land: loading at the beach is free
		chain.waa[w.id].push({ type: "land", moku: "waianae", units: [ids[1]] });
		expect(previewOrders(s, 0, chain).errors).toEqual([]);
		chain.waa[w.id].push({ type: "land", moku: "waianae", units: [ids[2]] });
		expect(previewOrders(s, 0, chain).errors.join()).toContain("limit is 3");
	});

	it("gives waʻa going with the aliʻi 2 more actions per move level (3, 5, 7)", () => {
		const shuttle = (n: number): WaaAction[] => {
			const out: WaaAction[] = [];
			for (let i = 0; i < n; i++) out.push(i % 2 === 0 ? { type: "launch" } : { type: "beach", moku: "waialua" });
			return out;
		};
		const { s, w } = withWaa();
		const alii = addUnit(s, "alii", 0, { at: "moku", moku: "waialua" });
		// beaching puts the aliʻi ashore, so it has to board again each time
		const withAlii = (n: number) => shuttle(n).flatMap((a): WaaAction[] => (a.type === "launch" ? [{ type: "embark", moku: "waialua", units: [alii.id] }, a] : [a]));
		const other = addWaa(s, "waa", 0, { state: "beached", moku: "waialua", sea: "o3" }); // on the same beach, keeping in step
		const lone = addWaa(s, "waa", 0, { state: "beached", moku: "waianae", sea: "o3" });
		s.owner["waianae"] = 0;
		const orders = (n: number, m = n): KauwelaOrders => ({
			waa: { [w.id]: withAlii(n), [other.id]: shuttle(m) },
			land: [],
		});
		s.players[0].mana = 0;
		expect(previewOrders(s, 0, orders(3)).errors).toEqual([]);
		expect(previewOrders(s, 0, orders(4)).errors.join()).toContain("limit is 3");
		s.players[0].mana = 3;
		expect(previewOrders(s, 0, orders(5)).errors).toEqual([]);
		expect(previewOrders(s, 0, orders(6, 5)).errors.join()).toContain("limit is 5");
		expect(previewOrders(s, 0, orders(5, 6)).errors.join()).toContain("limit is 3"); // the other going on alone is back to 3
		s.players[0].mana = 8;
		expect(previewOrders(s, 0, orders(7)).errors).toEqual([]);
		expect(previewOrders(s, 0, orders(8, 7)).errors.join()).toContain("limit is 7");
		// a waʻa elsewhere keeps 3
		const away: KauwelaOrders = { waa: { [lone.id]: [{ type: "launch" }, { type: "beach", moku: "waianae" }, { type: "launch" }, { type: "beach", moku: "waianae" }] }, land: [] };
		expect(previewOrders(s, 0, away).errors.join()).toContain("limit is 3");
	});

	it("records a replay frame for each move, tagged with the player", () => {
		let s = oahuGame();
		const a = addUnit(s, "pololu", 0, { at: "moku", moku: "waialua" });
		const b = addUnit(s, "pololu", 1, { at: "moku", moku: "kona-oahu" });
		s = submitAll(s, { 0: { waa: {}, land: [{ units: [a.id], path: ["waianae"] }] }, 1: { waa: {}, land: [{ units: [b.id], path: ["koolaupoko"] }] } });
		const frames = s.replay!.frames;
		expect(frames.map((f) => f.label)).toEqual(["Start", "Step 1", "Step 1"]);
		expect(frames.map((f) => f.player)).toEqual([undefined, 0, 1]);
		// the first frame shows Kalani's move only; Pat's follows in the next
		expect(frames[1].units[a.id].location).toEqual({ at: "moku", moku: "waianae" });
		expect(frames[1].units[b.id].location).toEqual({ at: "moku", moku: "kona-oahu" });
		expect(frames[2].units[b.id].location).toEqual({ at: "moku", moku: "koolaupoko" });
	});

	it("treats beaching on an enemy-held shore as a landing: everyone aboard fights", () => {
		let s = oahuGame();
		s.owner["waianae"] = 1;
		const w = addWaa(s, "waa", 0, { state: "sea", sea: "o3" });
		const force = [0, 1, 2, 3, 4, 5].map(() => addUnit(s, "koa", 0, { at: "waa", waa: w.id }));
		addUnit(s, "pololu", 1, { at: "moku", moku: "waianae" });
		// the planner sees the units ashore after the beach order
		const plan: KauwelaOrders = { waa: { [w.id]: [{ type: "beach", moku: "waianae" }] }, land: [] };
		const pv = previewOrders(s, 0, plan);
		expect(pv.errors).toEqual([]);
		expect(unitsInMoku(pv.state, "waianae").filter((u) => u.owner === 0).length).toBe(6);
		s = submitAll(s, { 0: plan });
		const texts = s.log.map((l) => l.text).join("\n");
		expect(texts).toContain("everyone aboard lands");
		expect(texts).toContain("Kalani lands at Waiʻanae");
		const fights = s.replay!.frames.flatMap((f) => f.fights ?? []);
		expect(fights.length).toBe(1);
		expect(fights[0].invasion).toBe(true);
		if (fights[0].outcome === "attacker") {
			expect(s.owner["waianae"]).toBe(0);
			expect(s.waa[w.id].position).toEqual({ state: "beached", moku: "waianae", sea: "o3" });
			for (const u of force) if (s.units[u.id]) expect(s.units[u.id].location).toEqual({ at: "moku", moku: "waianae" });
		} else {
			expect(s.waa[w.id]?.position.state ?? "sea").toBe("sea");
		}
	});

	it("keeps an empty waʻa off an enemy-held shore", () => {
		let s = oahuGame();
		s.owner["waianae"] = 1;
		const w = addWaa(s, "waa", 0, { state: "sea", sea: "o3" });
		addUnit(s, "pololu", 1, { at: "moku", moku: "waianae" });
		s = submitAll(s, { 0: { waa: { [w.id]: [{ type: "beach", moku: "waianae" }] }, land: [] } });
		expect(s.waa[w.id].position).toEqual({ state: "sea", sea: "o3" });
		expect(s.log.map((l) => l.text).join()).toContain("stays off");
	});

	it("beaches an empty waʻa if the shore was cleared in an earlier step, but not in the same step", () => {
		const from = landNeighbours("waianae")[0];
		for (const launchFirst of [true, false]) {
			let s = oahuGame();
			s.owner["waianae"] = 1;
			s.owner[from] = 0;
			s.owner["waialua"] = 0;
			const w = addWaa(s, "waa", 0, launchFirst ? { state: "beached", moku: "waialua", sea: "o3" } : { state: "sea", sea: "o3" });
			const force = Array.from({ length: 12 }, () => addUnit(s, "koa", 0, { at: "moku", moku: from }));
			addUnit(s, "pololu", 1, { at: "moku", moku: "waianae" });
			const beach = { type: "beach" as const, moku: "waianae" };
			s = submitAll(s, { 0: { waa: { [w.id]: launchFirst ? [{ type: "launch" }, beach] : [beach] }, land: [{ units: force.map((u) => u.id), path: ["waianae"] }] } });
			expect(s.owner["waianae"]).toBe(0); // the march wins in step 1 either way
			// beaching in step 2 finds the shore friendly; beaching in step 1 comes before the march
			expect(s.waa[w.id].position).toEqual(launchFirst ? { state: "beached", moku: "waianae", sea: "o3" } : { state: "sea", sea: "o3" });
		}
	});

	describe("beaching puts everyone ashore", () => {
		const setup = (owner: number | null, type: "pololu" | "alii" = "pololu") => {
			const s = oahuGame();
			s.owner["waianae"] = owner;
			const w = addWaa(s, "waa", 0, { state: "sea", sea: "o3" });
			const units = [addUnit(s, type, 0, { at: "waa", waa: w.id }), addUnit(s, "koa", 0, { at: "waa", waa: w.id })];
			return { s, w, ids: units.map((u) => u.id) };
		};
		const beach = { type: "beach" as const, moku: "waianae" };
		it.each([["unclaimed", null], ["friendly", 0], ["an enemy's, but empty", 1]])("on a shore that is %s, taking the moku, for one action", (_w, owner) => {
			const { s, w, ids } = setup(owner as number | null);
			const t = submitAll(s, { 0: { waa: { [w.id]: [beach] }, land: [] } });
			expect(t.owner["waianae"]).toBe(0);
			expect(t.waa[w.id].position.state).toBe("beached");
			for (const id of ids) expect(t.units[id].location).toEqual({ at: "moku", moku: "waianae" });
		});
		it("but an empty waʻa takes nothing", () => {
			const { s, w, ids } = setup(null);
			for (const id of ids) delete s.units[id];
			expect(submitAll(s, { 0: { waa: { [w.id]: [beach] }, land: [] } }).owner["waianae"]).toBe(null);
		});
		it("and they can march on, or board again and leave", () => {
			const { s, w, ids } = setup(null);
			s.owner["waialua"] = null;
			const on = submitAll(s, { 0: { waa: { [w.id]: [beach] }, land: [{ units: ids, path: ["waialua"], fromLanding: "waianae" }] } });
			expect(on.units[ids[0]].location).toEqual({ at: "moku", moku: "waialua" });
			const off = submitAll(s, { 0: { waa: { [w.id]: [beach, { type: "embark", moku: "waianae", units: [ids[0]] }, { type: "launch" }] }, land: [] } });
			expect(off.units[ids[0]].location).toEqual({ at: "waa", waa: w.id });
			expect(off.units[ids[1]].location).toEqual({ at: "moku", moku: "waianae" });
		});
		it("and units already where they land march on with them", () => {
			const { s, w, ids } = setup(0);
			s.owner["waialua"] = null;
			const here = [addUnit(s, "pololu", 0, { at: "moku", moku: "waianae" }).id, addUnit(s, "pololu", 0, { at: "moku", moku: "waianae" }).id];
			const left = addUnit(s, "pololu", 0, { at: "moku", moku: "waianae" }).id;
			const on = submitAll(s, { 0: { waa: { [w.id]: [beach] }, land: [{ units: [...ids, ...here], path: ["waialua"], fromLanding: "waianae" }] } });
			for (const id of [...ids, ...here]) expect(on.units[id].location).toEqual({ at: "moku", moku: "waialua" });
			expect(on.units[left].location).toEqual({ at: "moku", moku: "waianae" }); // the one left behind
			// but not a unit already given a march of its own, nor one off the route
			expect(previewOrders(s, 0, { waa: { [w.id]: [beach] }, land: [{ units: [here[0]], path: ["ewa"] }, { units: [...ids, here[0]], path: ["waialua"], fromLanding: "waianae" }] }).errors.length).toBeGreaterThan(0);
			const away = addUnit(s, "pololu", 0, { at: "moku", moku: "ewa" }).id;
			s.owner["ewa"] = 0;
			expect(previewOrders(s, 0, { waa: { [w.id]: [beach] }, land: [{ units: [...ids, away], path: ["waialua"], fromLanding: "waianae" }] }).errors.length).toBeGreaterThan(0);
		});
		it("units told to board a waʻa that never launches stay ashore", () => {
			const { s, w, ids } = setup(0);
			const t = submitAll(s, { 0: { waa: { [w.id]: [beach, { type: "embark", moku: "waianae", units: ids }] }, land: [] } });
			for (const id of ids) expect(t.units[id].location).toEqual({ at: "moku", moku: "waianae" });
		});
		it("accepts an older order to land them as well", () => {
			const { s, w, ids } = setup(null);
			expect(previewOrders(s, 0, { waa: { [w.id]: [beach, { type: "land", moku: "waianae", units: ids }] }, land: [] }).errors).toEqual([]);
		});
	});

	describe("the aliʻi's bonuses are only for waʻa going with the aliʻi, step by step", () => {
		const mv = (...z: string[]): WaaAction[] => z.map((to) => ({ type: "move", to }));
		const at = (mana: number) => {
			const s = oahuGame();
			s.players[0].mana = mana;
			for (const u of Object.values(s.units)) if (u.type === "alii" && u.owner === 0) delete s.units[u.id];
			const lead = addWaa(s, "waa", 0, { state: "sea", sea: "m3" });
			addUnit(s, "alii", 0, { at: "waa", waa: lead.id });
			return { s, lead };
		};
		const errors = (s: GameState, waa: KauwelaOrders["waa"]) => previewOrders(s, 0, { waa, land: [] }).errors.join();

		it("sailing: all the way together, but not off alone, nor after only passing by", () => {
			const { s, lead } = at(3); // 4 sea zones
			const mate = addWaa(s, "waa", 0, { state: "sea", sea: "m3" });
			const far = mv("m4", "m2", "m1", "m4");
			expect(errors(s, { [lead.id]: far, [mate.id]: far })).toBe("");
			expect(errors(s, { [mate.id]: far, [lead.id]: far })).toBe(""); // whichever is ordered first
			expect(errors(s, { [mate.id]: far })).toContain("Only waʻa going with the aliʻi");
			expect(errors(s, { [lead.id]: mv("m4", "m2"), [mate.id]: far })).toContain("used all 2"); // the aliʻi stops; it doesn't
			expect(errors(s, { [lead.id]: mv("m4", "m2", "m3"), [mate.id]: mv("m4", "m2", "m1") })).toContain("used all 2"); // they part
			const passing = addWaa(s, "waa", 0, { state: "sea", sea: "m4" });
			expect(errors(s, { [passing.id]: mv("m3", "m2", "m1") })).toContain("used all 2");
		});

		it("joining part-way: what it has used already counts", () => {
			const { s, lead } = at(3);
			const late = addWaa(s, "waa", 0, { state: "sea", sea: "m1" });
			// they meet in M2 after the first step, then sail on together
			expect(errors(s, { [lead.id]: mv("m2", "m1", "m4", "m3"), [late.id]: mv("m2", "m1", "m4", "m3") })).toBe("");
			expect(errors(s, { [lead.id]: mv("m2", "m1", "m4", "m3"), [late.id]: mv("m2", "m1", "m4", "m3", "m2") })).not.toBe("");
		});

		it("actions: more than 3 only beside the aliʻi", () => {
			const { s } = at(3);
			s.owner["waialua"] = 0;
			for (const w of Object.keys(s.waa)) delete s.waa[w];
			for (const u of Object.values(s.units)) if (u.type === "alii" && u.owner === 0) u.location = { at: "moku", moku: "waialua" };
			const w = addWaa(s, "waa", 0, { state: "beached", moku: "waialua", sea: "o3" });
			const shuttle: WaaAction[] = [{ type: "launch" }, { type: "beach", moku: "waialua" }, { type: "launch" }, { type: "beach", moku: "waialua" }];
			expect(errors(s, { [w.id]: shuttle })).toContain("limit is 3"); // the aliʻi stayed on the beach
		});

		it("attacks: a second landing only where the aliʻi lands too", () => {
			const second = (together: boolean) => {
				const { s, lead } = at(5);
				const mate = addWaa(s, "waa", 0, { state: "sea", sea: "m3" });
				for (const w of [lead, mate]) for (let i = 0; i < 9; i++) addUnit(s, "koa", 0, { at: "waa", waa: w.id });
				for (const m of ["kaupo", "hana", "honuaula"]) {
					s.owner[m] = 1;
					addUnit(s, "pololu", 1, { at: "moku", moku: m });
				}
				const crew = unitsOnWaa(s, mate.id).map((u) => u.id);
				const led = unitsOnWaa(s, lead.id).map((u) => u.id);
				const twice = (units: string[], then: string): WaaAction[] => [{ type: "beach", moku: "kaupo" }, { type: "embark", moku: "kaupo", units }, { type: "launch" }, { type: "beach", moku: then }];
				// the mate lands second at Kaupō, so fights there only if the aliʻi's waʻa didn't win; put it first
				const t = submitAll(s, { 0: { waa: { [mate.id]: twice(crew, "hana").slice(0, together ? 4 : 3).concat(together ? [] : [{ type: "land", moku: "hana", units: crew }]), [lead.id]: twice(led, together ? "hana" : "kaupo") }, land: [] } });
				return t;
			};
			expect(second(true).owner["hana"]).toBe(0);
			const apart = second(false);
			expect(apart.owner["hana"]).toBe(1);
			expect(apart.log.some((l) => l.text.includes("no attacks left"))).toBe(true);
		});
	});

	it("brings units ashore in a game saved under the old rule, keeping submitted orders working", () => {
		const s = oahuGame();
		s.owner["waianae"] = null;
		const w = addWaa(s, "waa", 0, { state: "beached", moku: "waianae", sea: "o3" });
		const ids = [0, 1].map(() => addUnit(s, "pololu", 0, { at: "waa", waa: w.id }).id);
		if (s.phase.name !== "kauwela") throw new Error();
		s.phase.submitted[0] = { waa: { [w.id]: [{ type: "land", moku: "waianae", units: [ids[0]] }, { type: "launch" }] }, land: [] };
		const t = upgradeState(structuredClone(s));
		expect(t.owner["waianae"]).toBe(0);
		expect(unitsOnWaa(t, w.id)).toEqual([]);
		expect(t.log.length).toBe(s.log.length + 1);
		expect(upgradeState(structuredClone(t))).toEqual(t); // once only
		const r = submitKauwela(t, 1, { waa: {}, land: [] });
		if (!r.ok) throw new Error(r.error);
		expect(r.value.units[ids[0]].location).toEqual({ at: "moku", moku: "waianae" });
		expect(r.value.units[ids[1]].location).toEqual({ at: "waa", waa: w.id });
	});

	it("loads units at the beach as part of launching, in the same step", () => {
		let { s, w, ids } = withWaa();
		const plan: KauwelaOrders = {
			waa: { [w.id]: [{ type: "embark", moku: "waialua", units: ids }, { type: "launch" }, { type: "move", to: "o2" }] },
			land: [],
		};
		s = submitAll(s, { 0: plan });
		expect(s.replay?.frames.map((f) => f.label)).toEqual(["Start", "Step 1", "Step 2"]);
		expect(s.replay!.frames[1].log.join(" ")).toContain("takes 3 units aboard");
		expect(s.replay!.frames[1].log.join(" ")).toContain("launches");
	});

	it("holds 10 units", () => {
		const { s, w } = withWaa();
		const many = Array.from({ length: 9 }, () => addUnit(s, "pololu", 0, { at: "moku", moku: "waialua" }).id);
		const all = unitsInMoku(s, "waialua").map((u) => u.id);
		expect(all.length).toBe(12);
		const r = previewOrders(s, 0, { waa: { [w.id]: [{ type: "embark", moku: "waialua", units: all }] }, land: [] });
		expect(r.errors.length).toBeGreaterThan(0);
		expect(many.length).toBe(9);
	});

	it("stops units that came by sea from also moving by land", () => {
		const { s, w, ids } = withWaa();
		const plan: KauwelaOrders = {
			waa: { [w.id]: [{ type: "embark", moku: "waialua", units: ids }, { type: "launch" }, { type: "land", moku: "waianae", units: ids }] },
			land: [{ units: ids, path: ["ewa"] }],
		};
		expect(previewOrders(s, 0, plan).errors.length).toBeGreaterThan(0);
	});

	it("fights a landing against a defended moku: winners come ashore, a repulsed landing stays aboard", () => {
		let wins = 0;
		for (let seed = 1; seed <= 30; seed++) {
			const { s, w, ids } = withWaa();
			s.rng.state = seed;
			s.owner["waianae"] = 1;
			addUnit(s, "pololu", 1, { at: "moku", moku: "waianae" });
			const plan: KauwelaOrders = {
				waa: { [w.id]: [{ type: "embark", moku: "waialua", units: ids }, { type: "launch" }, { type: "land", moku: "waianae", units: ids }] },
				land: [],
			};
			const after = submitAll(s, { 0: plan });
			const ashore = unitsInMoku(after, "waianae");
			if (after.owner["waianae"] === 0) {
				wins++;
				expect(ashore.every((u) => u.owner === 0)).toBe(true);
				expect(unitsOnWaa(after, w.id).length).toBe(0);
			} else {
				expect(ashore.every((u) => u.owner === 1)).toBe(true);
			}
		}
		expect(wins).toBeGreaterThan(0);
	});

	it("lets defenders who choose to retreat fall back, so the landing comes ashore unopposed", () => {
		const { s, w, ids } = withWaa();
		s.owner["waianae"] = 1;
		s.owner["ewa"] = 1;
		const d = addUnit(s, "pololu", 1, { at: "moku", moku: "waianae" });
		const plan: KauwelaOrders = {
			waa: { [w.id]: [{ type: "embark", moku: "waialua", units: ids }, { type: "launch" }, { type: "land", moku: "waianae", units: ids }] },
			land: [],
		};
		const after = submitAll(s, { 0: plan, 1: { waa: {}, land: [], moku: { waianae: { invaded: "retreat", retreatTo: "ewa" } } } });
		expect(after.units[d.id].location).toEqual({ at: "moku", moku: "ewa" });
		expect(after.owner["waianae"]).toBe(0);
		expect(unitsInMoku(after, "waianae").length).toBe(3);
	});

	it("fights enemy waʻa in coastal waters, but not in a channel", () => {
		const { s, w, ids } = withWaa();
		const e1 = addWaa(s, "waa", 1, { state: "sea", sea: "o2" });
		addUnit(s, "pololu", 1, { at: "waa", waa: e1.id });
		const e2 = addWaa(s, "waa", 1, { state: "sea", sea: "kaiwi-channel" });
		addUnit(s, "pololu", 1, { at: "waa", waa: e2.id });
		const plan: KauwelaOrders = {
			waa: { [w.id]: [{ type: "embark", moku: "waialua", units: ids }, { type: "launch" }, { type: "move", to: "o2" }, { type: "move", to: "kaiwi-channel" }] },
			land: [],
		};
		const after = submitAll(s, { 0: plan });
		const battles = after.log.filter((l) => l.text.startsWith("Battle at sea"));
		expect(battles.length).toBe(1);
		expect(battles[0].text).toContain("O2");
		expect(after.replay?.frames.some((f) => f.battles?.includes("o2"))).toBe(true);
	});

	it("lets a waʻa set to avoid battle sometimes slip past", () => {
		let slipped = 0;
		for (let seed = 1; seed <= 40; seed++) {
			const { s, w, ids } = withWaa();
			s.rng.state = seed;
			const e = addWaa(s, "waa", 1, { state: "sea", sea: "o2" });
			addUnit(s, "koa", 1, { at: "waa", waa: e.id });
			const plan: KauwelaOrders = {
				waa: { [w.id]: [{ type: "embark", moku: "waialua", units: ids }, { type: "launch" }, { type: "move", to: "o2" }] },
				land: [],
				waaStance: { [w.id]: "avoid" },
			};
			const after = submitAll(s, { 0: plan });
			if (after.log.some((l) => l.text.includes("avoid battle"))) slipped++;
		}
		expect(slipped).toBeGreaterThan(8);
		expect(slipped).toBeLessThan(32);
	});

	it("scuttles only an empty, beached waʻa", () => {
		const { s, w, ids } = withWaa();
		const loaded = { waa: { [w.id]: [{ type: "embark" as const, moku: "waialua", units: ids }, { type: "scuttle" as const }] }, land: [] };
		expect(previewOrders(s, 0, loaded).errors.length).toBe(1);
		const after = submitAll(s, { 0: { waa: { [w.id]: [{ type: "scuttle" }] }, land: [] } });
		expect(after.waa[w.id]).toBeUndefined();
	});
});

describe("step order: naval action, then land move, each step", () => {
	function race(landingStep: 1 | 2) {
		let s = oahuGame();
		const marcher = addUnit(s, "pololu", 0, { at: "moku", moku: "waialua" });
		// Player 1's waʻa starts at sea with a koa aboard
		const w = addWaa(s, "waa", 1, { state: "sea", sea: landingStep === 1 ? "o2" : "o3" });
		const koa = addUnit(s, "koa", 1, { at: "waa", waa: w.id });
		const actions: WaaAction[] = landingStep === 1
			? [{ type: "land", moku: "ewa", units: [koa.id] }]
			: [{ type: "move", to: "o2" }, { type: "land", moku: "ewa", units: [koa.id] }];
		s = submitAll(s, {
			0: { waa: {}, land: [{ units: [marcher.id], path: ["ewa"] }] },
			1: { waa: { [w.id]: actions }, land: [] },
		});
		return s;
	}

	it("lets a step-1 landing reach a moku before a land move does", () => {
		const s = race(1);
		const texts = s.log.map((l) => l.text);
		expect(texts.findIndex((t) => t.includes("lands 1 unit at ʻEwa"))).toBeGreaterThan(-1);
		expect(texts.findIndex((t) => t.startsWith("Kalani attacks ʻEwa"))).toBeGreaterThan(texts.findIndex((t) => t.includes("lands 1 unit at ʻEwa")));
	});

	it("lets a land move reach a moku before a landing planned for step 2", () => {
		const s = race(2);
		const texts = s.log.map((l) => l.text);
		expect(texts.findIndex((t) => t.includes("Kalani moves 1 unit from Waialua to ʻEwa"))).toBeGreaterThan(-1);
		expect(texts.findIndex((t) => t.startsWith("Pat lands at ʻEwa"))).toBeGreaterThan(texts.findIndex((t) => t.includes("Kalani moves 1 unit from Waialua to ʻEwa")));
	});

	it("records a replay frame for the start and for each step", () => {
		const s = race(2);
		const frames = s.replay!.frames;
		expect(frames.map((f) => f.label)).toEqual(["Start", "Step 1", "Step 1", "Step 2"]);
		const last = frames[frames.length - 1];
		for (const u of Object.values(s.units)) expect(last.units[u.id]).toEqual(u);
		expect(frames[2].player).toBe(0);
		expect(frames[2].log.some((t) => t.includes("moves 1 unit from Waialua to ʻEwa"))).toBe(true);
		expect(last.battles).toEqual(["ewa"]);
	});

	it("lets a unit march and then go aboard (12 Dec)", () => {
		const s = oahuGame();
		s.owner["waialua"] = 0;
		const w = addWaa(s, "waa", 0, { state: "sea", sea: "o2" });
		const a = addUnit(s, "pololu", 0, { at: "moku", moku: "waialua" });
		const plan: KauwelaOrders = {
			waa: { [w.id]: [{ type: "move", to: "o3" }, { type: "embark", moku: "ewa", units: [a.id] }] },
			land: [{ units: [a.id], path: ["ewa"] }],
		};
		const p = previewOrders(s, 0, plan);
		expect(p.errors).toEqual([]);
		expect(p.state.units[a.id].location).toEqual({ at: "waa", waa: w.id });
	});
});

describe("round flow", () => {
	it("waits for all players, resolves, then Makahiki leads to the next round", () => {
		const s = oahuGame();
		s.owner["waialua"] = 0;
		s.owner["ewa"] = 1;
		addUnit(s, "pololu", 0, { at: "moku", moku: "waialua" });
		addUnit(s, "pololu", 1, { at: "moku", moku: "ewa" });
		const r = submitKauwela(s, 0, emptyOrders());
		expect(r.ok && pendingKauwelaPlayers(r.value)).toEqual([1]);
		if (!r.ok) return;
		const r2 = submitKauwela(r.value, 1, emptyOrders());
		expect(r2.ok && r2.value.phase.name).toBe("makahiki");
		if (!r2.ok) return;
		let next = r2.value;
		for (const pid of next.turnOrder) {
			const r3 = submitConsolidation(next, pid, emptyOrders());
			if (!r3.ok) throw new Error(r3.error);
			next = r3.value;
		}
		// then hiring and placement
		for (const pid of pendingHiringPlayers(next)) {
			const r4 = submitHiring(next, pid, randomHiringOrder(next, pid, { state: 9 }));
			if (!r4.ok) throw new Error(r4.error);
			next = r4.value;
		}
		expect(next.round).toBe(2);
		expect(next.phase).toEqual({ name: "kauwela", submitted: {} });
	});

	it("lets a player withdraw submitted orders until everyone has submitted", () => {
		const s = oahuGame();
		const r = submitKauwela(s, 0, emptyOrders());
		if (!r.ok) throw new Error(r.error);
		const w = withdrawKauwela(r.value, 0);
		expect(w.ok && pendingKauwelaPlayers(w.value)).toEqual([0, 1]);
		expect(withdrawKauwela(s, 1).ok).toBe(false);
	});

	it("previews without changing the real state", () => {
		const s = oahuGame();
		const a = addUnit(s, "pololu", 0, { at: "moku", moku: "waialua" });
		const before = JSON.stringify(s);
		const p = previewOrders(s, 0, { waa: {}, land: [{ units: [a.id], path: ["ewa"] }] });
		expect(JSON.stringify(s)).toBe(before);
		expect(unitsInMoku(p.state, "ewa").length).toBe(1);
	});
});

describe("aliʻi and battle rules", () => {
	it("forbids attacking a moku with an aliʻi in it in the first round", () => {
		let s = oahuGame();
		addUnit(s, "alii", 1, { at: "moku", moku: "ewa" });
		const a = addUnit(s, "koa", 0, { at: "moku", moku: "waialua" });
		s = submitAll(s, { 0: { waa: {}, land: [{ units: [a.id], path: ["ewa"] }] } });
		expect(s.units[a.id].location).toEqual({ at: "moku", moku: "waialua" });
		expect(s.log.some((l) => l.text.includes("cannot attack ʻEwa in the first round"))).toBe(true);
	});

	// A sea battle between two fleets in O2: Kalani sails in from Waialua; Pat waits there
	function fleetsMeet(kalaniAlii: boolean, patAlii: boolean, round: number, patStance: "engage" | "avoid" = "engage", seed = 1) {
		let s = oahuGame();
		s.round = round;
		s.rng.state = seed;
		s.owner["waialua"] = 0;
		s.players[1].standing = { ...DEFAULT_STANDING, navalStance: patStance };
		const w = addWaa(s, "waa", 0, { state: "beached", moku: "waialua", sea: "o3" });
		const ids = [0, 1, 2].map(() => addUnit(s, "koa", 0, { at: "moku", moku: "waialua" }).id);
		if (kalaniAlii) ids.push(addUnit(s, "alii", 0, { at: "moku", moku: "waialua" }).id);
		const e = addWaa(s, "waa", 1, { state: "sea", sea: "o2" });
		for (let i = 0; i < 3; i++) addUnit(s, "koa", 1, { at: "waa", waa: e.id });
		if (patAlii) addUnit(s, "alii", 1, { at: "waa", waa: e.id });
		const plan: KauwelaOrders = {
			waa: { [w.id]: [{ type: "embark", moku: "waialua", units: ids }, { type: "launch" }, { type: "move", to: "o2" }] },
			land: [],
		};
		s = submitAll(s, { 0: plan });
		return s.log.filter((l) => l.text.startsWith("Battle at sea")).length;
	}

	it("forbids sea battles against an aliʻi's fleet in the first round", () => {
		expect(fleetsMeet(true, true, 1)).toBe(0); // aliʻi meets aliʻi: neither may start it
		expect(fleetsMeet(false, true, 1, "avoid")).toBe(0); // sailing into an aliʻi's fleet can't start one
		expect(fleetsMeet(true, true, 2)).toBe(1); // from round 2, anything goes
	});

	it("still lets an aliʻi's fleet attack a fleet without one in the first round, with no escape roll", () => {
		for (let seed = 1; seed <= 20; seed++) {
			expect(fleetsMeet(true, false, 1, "engage", seed)).toBe(1); // Kalani's aliʻi attacks; Pat was willing, so defends
		}
		expect(fleetsMeet(false, true, 1)).toBe(1); // Pat's aliʻi fleet takes on the arrivals
	});

	it("lets an aliʻi pick up units on its march, and they share its moves", () => {
		let s = oahuGame();
		s.players[0].mana = 3;
		const alii = addUnit(s, "alii", 0, { at: "moku", moku: "waialua" });
		const joiner = addUnit(s, "koa", 0, { at: "moku", moku: "ewa" });
		s = submitAll(s, { 0: { waa: {}, land: [{ units: [alii.id, joiner.id], path: ["ewa", "kona-oahu"] }] } });
		expect(types(s, "kona-oahu")).toEqual(["alii", "koa"]);
	});

	it("does not let units off the aliʻi's route join it", () => {
		const s = oahuGame();
		s.players[0].mana = 3;
		const alii = addUnit(s, "alii", 0, { at: "moku", moku: "waialua" });
		const far = addUnit(s, "koa", 0, { at: "moku", moku: "koolaupoko" });
		expect(previewOrders(s, 0, { waa: {}, land: [{ units: [alii.id, far.id], path: ["ewa", "kona-oahu"] }] }).errors.length).toBe(1);
	});

	it("gives an aliʻi below mana 5 only one attack, even with two moves", () => {
		let s = oahuGame();
		s.round = 2;
		s.players[0].mana = 3;
		const alii = addUnit(s, "alii", 0, { at: "moku", moku: "waialua" });
		const koa = Array.from({ length: 8 }, () => addUnit(s, "koa", 0, { at: "moku", moku: "waialua" }).id);
		addUnit(s, "pololu", 1, { at: "moku", moku: "ewa" });
		addUnit(s, "pololu", 1, { at: "moku", moku: "kona-oahu" });
		s.rng.state = 4;
		s = submitAll(s, { 0: { waa: {}, land: [{ units: [alii.id, ...koa], path: ["ewa", "kona-oahu"] }] } });
		if (s.owner["ewa"] === 0) expect(s.log.some((l) => l.text.includes("no attacks left"))).toBe(true);
	});

	it("remembers a player's standing orders for later rounds", () => {
		const s = oahuGame();
		const standing = { invaded: "hold" as const, navalStance: "avoid" as const, casualtyOrder: ["koa" as const] };
		const r = submitKauwela(s, 0, { waa: {}, land: [], standing });
		expect(r.ok && r.value.players[0].standing).toEqual(standing);
	});
});
