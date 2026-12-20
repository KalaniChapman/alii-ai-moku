// Waʻa captured on an undefended shore, and waʻa captured at sea going on with their captor (20 Dec 2026)
import { describe, expect, it } from "vitest";
import { emptyOrders, previewOrders, submitKauwela } from "../src/engine/kauwela";
import { submitConsolidation } from "../src/engine/makahiki";
import { DEFAULT_CASUALTY_ORDER } from "../src/engine/rules";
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

describe("waʻa with no units aboard, sailed by makaʻāinana", () => {
	const meet = (mine: number, theirs: number, seed: number, stance: "engage" | "avoid" = "engage") => {
		const s = blank(seed);
		const w = afloat(s, 0, "m2", mine);
		const o = afloat(s, 1, "m3", theirs);
		const standing = { invaded: "free-attack" as const, navalStance: stance, casualtyOrder: DEFAULT_CASUALTY_ORDER };
		const after = play(s, { 0: { waa: { [w.id]: [{ type: "move", to: "m3" }] }, land: [], standing }, 1: { ...emptyOrders(), standing } });
		return { after, mine: after.waa[w.id], theirs: after.waa[o.id], fights: after.replay!.frames.flatMap((f) => [...(f.fights ?? []), ...(f.battles ?? [])]) };
	};

	it("pass each other by, with no battle", () => {
		for (let seed = 1; seed <= 10; seed++) {
			const r = meet(0, 0, seed);
			expect([r.mine.owner, r.theirs.owner, r.fights.length]).toEqual([0, 1, 0]);
			expect(r.after.log.some((l) => /[Bb]attle at sea/.test(l.text))).toBe(false);
			expect(captures(r.after)).toEqual([]);
		}
	});

	it("are taken by any enemy with units aboard, whoever arrives and whatever their orders, with no roll", () => {
		for (const stance of ["engage", "avoid"] as const) for (let seed = 1; seed <= 10; seed++) {
			const taker = meet(1, 0, seed, stance); // a single unit is enough
			expect([taker.theirs.owner, taker.fights.length, captures(taker.after)]).toEqual([0, 0, ["waa-captured:0:1", "waa-lost:1:1"]]);
			const taken = meet(0, 2, seed, stance);
			expect([taken.mine.owner, taken.fights.length]).toEqual([1, 0]);
		}
	});

	it("cost no attack to take: the fleet can still land and fight", () => {
		const s = blank();
		const w = afloat(s, 0, "m2", 6);
		const o = afloat(s, 1, "m3", 0);
		ashore(s, 1, "hana", 1);
		const after = play(s, { 0: { waa: { [w.id]: [{ type: "move", to: "m3" }, { type: "beach", moku: "hana" }] }, land: [] } });
		expect(after.waa[o.id].owner).toBe(0);
		expect(after.log.some((l) => l.text.includes("no attacks left"))).toBe(false);
		expect(after.owner.hana).toBe(0);
	});

	it("sail with any of their fleet that has units: the fleet is one", () => {
		const s = blank();
		const w = afloat(s, 0, "m2", 1);
		const empty = afloat(s, 1, "m3", 0);
		afloat(s, 1, "m3", 8);
		const after = play(s, { 0: { waa: { [w.id]: [{ type: "move", to: "m3" }] }, land: [] } });
		expect(after.waa[empty.id].owner).toBe(1);
	});

	it("never share a name", () => {
		const s = blank();
		for (let i = 0; i < 40; i++) {
			addWaa(s, "waa", 0, { state: "sea", sea: "m2" });
			if (i % 3 === 0) delete s.waa[Object.keys(s.waa)[0]];
		}
		const names = Object.values(s.waa).map((w) => w.name);
		expect(new Set(names).size).toBe(names.length);
	});
});

it("a battle report says where the attack came from", () => {
	const s = blank();
	const march = ashore(s, 0, "kaupo", 8);
	ashore(s, 1, "hana", 2);
	ashore(s, 1, "lahaina", 2);
	const w = afloat(s, 0, "m4", 8);
	const after = play(s, { 0: { waa: { [w.id]: [{ type: "beach", moku: "lahaina" }] }, land: [{ units: march.map((u) => u.id), path: ["hana"] }] } });
	const fights = after.replay!.frames.flatMap((f) => f.fights ?? []);
	expect(fights.map((f) => [f.where, f.from, !!f.invasion]).sort()).toEqual([["hana", "kaupo", false], ["lahaina", "m4", true]]);
});

describe("waʻa landing on the same shore in the same step", () => {
	const setup = () => {
		const s = blank();
		const a = afloat(s, 0, "m4", 5, "pololu");
		const b = afloat(s, 0, "m4", 5, "pololu");
		const c = afloat(s, 0, "m3", 4, "pololu");
		ashore(s, 1, "honuaula", 9);
		return { s, a, b, c };
	};
	it("fight as one force, in one battle, against one free attack", () => {
		const { s, a, b, c } = setup();
		const spare = afloat(s, 0, "m4", 0);
		const t = play(s, { 0: { waa: { [a.id]: [{ type: "beach", moku: "honuaula" }], [b.id]: [{ type: "beach", moku: "honuaula" }], [c.id]: [{ type: "land", moku: "honuaula", units: unitsOnWaa(s, c.id).map((u) => u.id) }], [spare.id]: [{ type: "beach", moku: "honuaula" }] }, land: [] } });
		const fights = t.replay!.frames.flatMap((f) => f.fights ?? []);
		expect(fights).toHaveLength(1);
		expect(fights[0].attackers).toHaveLength(14);
		expect(fights[0].from).toBe("m4"); // where most came from
		expect(t.log.some((l) => / land together at Honuaʻula/.test(l.text))).toBe(true);
		if (t.owner.honuaula === 0) {
			expect([t.waa[a.id].position.state, t.waa[b.id].position.state, t.waa[c.id].position.state, t.waa[spare.id].position.state]).toEqual(["beached", "beached", "sea", "beached"]);
		}
	});
	it("but separately in different steps, or for different shores", () => {
		const { s, a, b } = setup();
		ashore(s, 1, "kahoolawe", 1);
		const t = play(s, { 0: { waa: { [a.id]: [{ type: "beach", moku: "honuaula" }], [b.id]: [{ type: "beach", moku: "kahoolawe" }] }, land: [] } });
		expect(t.replay!.frames.flatMap((f) => f.fights ?? [])).toHaveLength(2);
	});
	it("win more often together than one after another", () => {
		let joint = 0;
		let apart = 0;
		for (let seed = 1; seed <= 40; seed++) {
			const one = setup();
			one.s.rng = { state: seed };
			const both = { [one.a.id]: [{ type: "beach" as const, moku: "honuaula" }], [one.b.id]: [{ type: "beach" as const, moku: "honuaula" }] };
			if (play(one.s, { 0: { waa: both, land: [] } }).owner.honuaula === 0) joint++;
			const two = setup();
			two.s.rng = { state: seed };
			const later = { [two.a.id]: [{ type: "beach" as const, moku: "honuaula" }], [two.b.id]: [{ type: "move" as const, to: "m3" }, { type: "move" as const, to: "m4" }, { type: "beach" as const, moku: "honuaula" }] };
			if (play(two.s, { 0: { waa: later, land: [] } }).owner.honuaula === 0) apart++;
		}
		expect(joint).toBeGreaterThan(apart);
	});
});
