import { describe, expect, it } from "vitest";
import { advanceGame, cleanOrder, pendingPlayers, submitForBot, submitOrder, turnKey, viewFor } from "../src/engine/online";
import { emptyOrders } from "../src/engine/kauwela";
import { landNeighbours, moku } from "../src/engine/board";
import { newGame } from "../src/engine/setup";
import { mokuOwnedBy, unitsInMoku } from "../src/engine/state";
import { nextFloat } from "../src/engine/rng";
import { DEFAULT_STANDING } from "../src/engine/battles";
import type { GameState, PlayerId } from "../src/engine/types";

const seeder = (n: number) => {
	const r = { state: n };
	return () => Math.floor(nextFloat(r) * 2 ** 32);
};
const names = ["Kalani", "Pat", "Dennis", "Adam", "Solomon", "Rich", "Shawn"];

describe("the simple bot", () => {
	it("always has a legal order, in every phase, with 2 to 7 players", { timeout: 120_000 }, () => {
		for (let n = 2; n <= 7; n++) {
			for (let seed = 1; seed <= 4; seed++) {
				let s = newGame(names.slice(0, n), seed, { deal: seed % 2 ? "ranked" : "random", placement: "players" });
				const reseed = seeder(seed * 100 + n);
				for (let i = 0; i < n * 3 * 8 && s.phase.name !== "over"; i++) {
					const p = pendingPlayers(s)[0];
					// player 0 attacks whatever is next door, so the bots have losses to deal with
					if (p === 0 && s.phase.name === "kauwela" && s.round > 1) {
						const land = [];
						for (const m of mokuOwnedBy(s, 0)) {
							const units = unitsInMoku(s, m).filter((u) => u.owner === 0);
							const to = landNeighbours(m).find((x) => s.owner[x] !== 0);
							if (units.length && to) land.push({ units: units.map((u) => u.id), path: [to] });
						}
						const r = submitOrder(s, 0, { ...emptyOrders(), land });
						if (r.ok) {
							s = r.value;
							continue;
						}
					}
					s = submitForBot(s, p, { state: reseed() });
				}
				expect(s.round).toBeGreaterThan(3);
			}
		}
	});

	it("never attacks and never loses a moku by its own doing", () => {
		const s = newGame(names.slice(0, 3), 9, { deal: "random", placement: "random" });
		const before = JSON.stringify(s.owner);
		let t = s;
		for (let i = 0; i < 9; i++) t = submitForBot(t, pendingPlayers(t)[0], { state: i });
		expect(t.round).toBe(2);
		expect(JSON.stringify(t.owner)).toBe(before);
		expect(t.log.some((l) => /attack/i.test(l.text))).toBe(false);
	});

	it("keeps the standing orders of the player it stands in for", () => {
		const s = newGame(names.slice(0, 2), 3, { deal: "random", placement: "random" });
		s.players[1].standing = { ...DEFAULT_STANDING, invaded: "hold" };
		const t = submitForBot(s, 1, { state: 1 });
		expect(t.phase.name === "kauwela" && t.phase.submitted[1].standing?.invaded).toBe("hold");
	});
});

describe("advancing an online game", () => {
	it("plays the computer's turns until a person is needed, keeping every replay", () => {
		const s = newGame(names.slice(0, 3), 4, { deal: "random", placement: "random" });
		const r = advanceGame(s, (p) => p !== 0, seeder(1));
		expect(pendingPlayers(r.state)).toEqual([0]);
		const r2 = advanceGame(r.state, (p) => p !== 0, seeder(2), (x) => submitForBot(x, 0, { state: 1 }));
		expect(turnKey(r2.state)).toBe("1:consolidation");
		expect(r2.replays.map((x) => x.title)).toEqual(["Kauwela plays out"]);
		expect(r2.state.replay).toBeUndefined();
	});

	it("stops when only computers are left, rather than playing on alone", () => {
		const s = newGame(names.slice(0, 2), 4, { deal: "random", placement: "random" });
		const r = advanceGame(s, () => true, seeder(1));
		expect(turnKey(r.state)).toBe("1:kauwela");
	});
});

describe("what a player can see", () => {
	const game = (): GameState => {
		let s = newGame(names.slice(0, 3), 12, { deal: "random", placement: "random" });
		const secret = { ...emptyOrders(), standing: { ...DEFAULT_STANDING, invaded: "retreat" as const }, moku: { [mokuOwnedBy(s, 1)[0]]: { invaded: "hold" as const } } };
		const r = submitOrder(s, 1, secret);
		if (!r.ok) throw new Error(r.error);
		s = r.value;
		return s;
	};
	it("hides other players' orders, standing orders and the dice, and shows who is in", () => {
		const s = game();
		for (const seats of [[0], [2], []] as PlayerId[][]) {
			const v = viewFor(s, seats);
			expect(JSON.stringify(v)).not.toContain("retreat");
			expect(v.rng.state).toBe(0);
			expect(pendingPlayers(v)).toEqual(pendingPlayers(s));
		}
		expect(JSON.stringify(viewFor(s, [1]))).toContain("retreat");
	});
	it("hides other players' Makahiki reports and gifts", () => {
		let s = newGame(names.slice(0, 3), 12, { deal: "random", placement: "random" });
		for (let i = 0; i < 6; i++) s = submitForBot(s, pendingPlayers(s)[0], { state: i });
		expect(turnKey(s)).toBe("1:hiring");
		const v = viewFor(s, [2]);
		expect(Object.keys(v.makahiki!.reports)).toEqual(["2"]);
		expect(v.phase.name === "makahiki" && v.phase.step === "hiring" && Object.keys(v.phase.grants).every((p) => p === "2")).toBe(true);
	});
});

describe("orders from the network", () => {
	const s = newGame(names.slice(0, 2), 5, { deal: "random", placement: "random" });
	const mine = Object.values(s.units).find((u) => u.owner === 0)!;
	const theirs = Object.values(s.waa).find((w) => w.owner === 1)!;
	it.each([
		["nothing", null], ["a list", []], ["text", "hello"],
		["land moves that aren't a list", { waa: {}, land: 4 }],
		["a place that doesn't exist", { waa: {}, land: [{ units: [mine.id], path: ["atlantis"] }] }],
		["a built-in property name as a place", { waa: {}, land: [{ units: [mine.id], path: ["constructor"] }] }],
		["someone else's waʻa", { waa: { [theirs.id]: [{ type: "scuttle" }] }, land: [] }],
		["a made-up action", { waa: { [Object.values(s.waa).find((w) => w.owner === 0)!.id]: [{ type: "teleport" }] }, land: [] }],
		["a short casualty order", { waa: {}, land: [], standing: { ...DEFAULT_STANDING, casualtyOrder: ["koa"] } }],
		["a made-up stance", { waa: {}, land: [], standing: { ...DEFAULT_STANDING, navalStance: "ram" } }],
	])("refuses %s", (_what, x) => {
		expect(cleanOrder(s, 0, x).ok).toBe(false);
	});
	it("counts a unit listed twice once, and drops unknown fields", () => {
		const r = cleanOrder(s, 0, { waa: {}, land: [{ units: [mine.id, mine.id], path: [], extra: 1 }], cheat: true });
		expect(r).toEqual({ ok: true, value: { waa: {}, land: [{ units: [mine.id], path: [] }] } });
	});
	it("passes a real player's orders through unchanged", () => {
		const o = { ...emptyOrders(), standing: structuredClone(DEFAULT_STANDING) };
		expect(cleanOrder(s, 0, o)).toEqual({ ok: true, value: o });
	});
});

describe("rally points", () => {
	it("are kept with the standing orders, from a Kauwela or a consolidation, and hidden from others", () => {
		let s = newGame(["A", "B"], 7, { placement: "random" });
		const mine = mokuOwnedBy(s, 0)[0];
		const island = moku(mine).island;
		const standing = { ...DEFAULT_STANDING, rally: { [island]: { moku: mine, keep: 1 } } };
		const order = cleanOrder(s, 0, { ...emptyOrders(), standing, land: [{ units: [], path: [], rally: true }].slice(1) });
		expect(order.ok).toBe(true);
		expect(cleanOrder(s, 0, { ...emptyOrders(), standing: { ...standing, rally: { Nowhere: { moku: mine } } } }).ok).toBe(false);
		expect(cleanOrder(s, 0, { ...emptyOrders(), standing: { ...standing, rally: { [island]: { moku: mine, keep: -1 } } } }).ok).toBe(false);
		const r = submitOrder(s, 0, order.ok ? order.value : emptyOrders());
		expect(r.ok).toBe(true);
		s = r.ok ? r.value : s;
		expect(s.players[0].standing?.rally?.[island]).toEqual({ moku: mine, keep: 1 });
		expect(viewFor(s, [1]).players[0].standing).toBeUndefined();
	});
});
