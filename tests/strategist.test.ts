// The computer player that plays to win
import { describe, expect, it } from "vitest";
import { DEFAULT_COMBAT_ORDERS, estimateLand, type Fighter } from "../src/engine/combat";
import { countsOf, odds } from "../src/engine/odds";
import { advanceGame, pendingPlayers, submitForBot, submitOrder, type AnyOrder } from "../src/engine/online";
import { moku } from "../src/engine/board";
import { botDraft, botSetup } from "../src/engine/bot";
import { newGame } from "../src/engine/setup";
import { addUnit, addWaa, aliiOf, createGame, mokuOwnedBy } from "../src/engine/state";
import { strategistConsolidation, strategistHiring, strategistKauwela, TEMPER } from "../src/engine/strategist";
import type { UnitType } from "../src/engine/rules";
import type { GameState, PlayerId } from "../src/engine/types";

const names = ["A", "B", "C", "D", "E", "F", "G"];
const force = (s: string): Fighter[] => s.split(" ").map((t, i) => ({ id: `${s}${i}`, type: t as UnitType }));

describe("quick odds", () => {
	it("agree with the real battles", () => {
		const cases = [
			["pololu pololu pololu", "pololu pololu"], ["koa maa pololu pololu", "koa ihe pololu"], ["pikoi pikoi pololu pololu", "koa koa pololu"],
			["lua lua pololu", "koa koa pololu pololu"], ["alii koa maa pololu", "pikoi pikoi ihe koa"], ["ihe ihe maa koa pololu pololu", "alii koa pikoi pololu pololu"],
		];
		for (const [a, d] of cases) for (const landing of [false, true]) {
			const slow = estimateLand({ units: force(a), orders: DEFAULT_COMBAT_ORDERS }, { units: force(d), orders: DEFAULT_COMBAT_ORDERS }, { defenderFreeRound: landing }, 4000).attackerWins;
			const quick = odds(countsOf(force(a)), countsOf(force(d)), landing, 4000).win;
			expect(Math.abs(slow - quick), `${a} against ${d}${landing ? " (landing)" : ""}: ${slow} and ${quick}`).toBeLessThan(0.04);
		}
	});
});

// What it wants to do, with no second chance if that isn't legal
function wanted(s: GameState, p: PlayerId, rng: { state: number }): AnyOrder {
	if (s.phase.name === "draft") return botDraft(s, rng);
	if (s.phase.name === "setup") return botSetup(s, p, rng);
	if (s.phase.name === "makahiki") return s.phase.step === "consolidation" ? strategistConsolidation(s, p) : strategistHiring(s, p, rng);
	return strategistKauwela(s, p);
}

describe("the computer player that plays to win", () => {
	it("only ever gives legal orders, with 2 to 7 players", { timeout: 240_000 }, () => {
		for (let n = 2; n <= 7; n++) for (let seed = 1; seed <= 2; seed++) {
			let s = newGame(names.slice(0, n), seed * 10 + n, { deal: seed % 2 ? "ranked" : "random", placement: "players" });
			const rng = { state: seed };
			while (s.phase.name !== "over" && s.round <= 9) {
				const r = submitOrder(s, pendingPlayers(s)[0], wanted(s, pendingPlayers(s)[0], rng));
				if (!r.ok) throw new Error(`${n} players, seed ${seed}, round ${s.round}: ${r.error}`);
				s = r.value;
			}
		}
	});

	it("beats the cautious one", { timeout: 240_000 }, () => {
		for (let seed = 1; seed <= 4; seed++) {
			let s = newGame(names.slice(0, 2), seed, { deal: "random", placement: "random" });
			const bold = seed % 2;
			const rng = { state: seed };
			while (s.phase.name !== "over" && s.round <= 15) {
				const p = pendingPlayers(s)[0];
				s = submitForBot(s, p, rng, p === bold);
			}
			expect(mokuOwnedBy(s, bold).length).toBeGreaterThan(20);
		}
	});

	it("walks into undefended moku, but not into a hopeless fight", () => {
		const s = createGame(["A", "B"], 1);
		s.round = 3;
		s.phase = { name: "kauwela", submitted: {} };
		s.owner.kaupo = 0;
		s.owner.honuaula = 1;
		s.owner.kohala = 1;
		for (let i = 0; i < 4; i++) addUnit(s, "pololu", 0, { at: "moku", moku: "kaupo" });
		for (let i = 0; i < 12; i++) addUnit(s, "koa", 1, { at: "moku", moku: "honuaula" });
		const to = strategistKauwela(s, 0).land.flatMap((m) => m.path);
		expect(to).toContain("hana");
		expect(to).not.toContain("honuaula");
	});

	// The aliʻi and a strong force on Niʻihau, with nothing to march to; Kauaʻi lies across the channel
	const onNiihau = (mana: number): GameState => {
		const s = createGame(["A", "B"], 1);
		s.round = 3;
		s.phase = { name: "kauwela", submitted: {} };
		s.players[0].mana = mana;
		s.owner.niihau = 0;
		s.owner.ewa = 1;
		addUnit(s, "alii", 0, { at: "moku", moku: "niihau" });
		for (let i = 0; i < 8; i++) addUnit(s, "koa", 0, { at: "moku", moku: "niihau" });
		addUnit(s, "alii", 1, { at: "moku", moku: "ewa" });
		addWaa(s, "waa", 0, { state: "beached", moku: "niihau", sea: moku("niihau").beaches[0].sea });
		return s;
	};
	const sailing = (s: GameState) => {
		const orders = strategistKauwela(s, 0);
		const alii = aliiOf(s, 0)!.id;
		return { orders, acts: Object.values(orders.waa).find((a) => a.some((x) => x.type === "embark" && x.units.includes(alii))) };
	};

	it("takes its aliʻi to sea", () => {
		const s = onNiihau(0);
		const { orders, acts } = sailing(s);
		expect(acts?.filter((x) => x.type === "beach")).toHaveLength(1);
		const next = submitOrder(s, 0, orders);
		expect(next.ok).toBe(true);
		const done = submitOrder(next.ok ? next.value : s, 1, { waa: {}, land: [] });
		if (!done.ok) throw new Error(done.error);
		expect(aliiOf(done.value, 0)!.location).not.toEqual({ at: "moku", moku: "niihau" });
		expect(mokuOwnedBy(done.value, 0).length).toBeGreaterThan(1);
	});

	it("uses the extra sailing and marching its aliʻi's mana brings", () => {
		const s = onNiihau(8);
		const { orders } = sailing(s);
		const done = submitOrder((submitOrder(s, 0, orders) as { value: GameState }).value, 1, { waa: {}, land: [] });
		if (!done.ok) throw new Error(done.error);
		expect(mokuOwnedBy(done.value, 0).length).toBeGreaterThan(3);
		expect(done.value.log.filter((l) => l.text.includes("not carried out"))).toEqual([]);
	});

	it("keeps its aliʻi ashore when a stronger fleet is waiting", () => {
		const s = onNiihau(0);
		const z = moku("niihau").beaches[0].sea;
		const w = addWaa(s, "peleleu", 1, { state: "sea", sea: z });
		for (let i = 0; i < 18; i++) addUnit(s, "koa", 1, { at: "waa", waa: w.id });
		expect(sailing(s).acts).toBeUndefined();
	});

	it("takes its own seats online, while the cautious one stands in for people", () => {
		const s = newGame(names.slice(0, 3), 4, { deal: "random", placement: "random" });
		s.round = 2;
		const r = advanceGame(s, (p) => p !== 0, () => 5, undefined, (p) => p === 1);
		const sent = r.state.phase.name === "kauwela" ? r.state.phase.submitted : {};
		expect(sent[1].land.length).toBeGreaterThan(0);
		expect(sent[2].land).toHaveLength(0);
	});
});

describe("the computer looks after its aliʻi and its waʻa", () => {
	// who is left beside the aliʻi once its orders are carried out (by land; none sail here)
	const guards = (s: GameState, orders: ReturnType<typeof strategistKauwela>) => {
		const alii = Object.values(s.units).find((u) => u.owner === 0 && u.type === "alii")!;
		const moving = new Map(orders.land.flatMap((o) => o.units.map((id) => [id, o.path[o.path.length - 1]] as const)));
		const at = (u: { id: string; location: { at: string; moku?: string } }) => moving.get(u.id) ?? u.location.moku;
		return Object.values(s.units).filter((u) => u.owner === 0 && u.id !== alii.id && at(u) === at(alii)).length;
	};
	const oahu = () => {
		const s = createGame(["A", "B"], 1);
		s.round = 3;
		s.phase = { name: "kauwela", submitted: {} };
		for (const m of ["waialua", "koolauloa", "koolaupoko", "kona-oahu", "waianae"]) s.owner[m] = 0;
		s.owner.ewa = 1;
		addUnit(s, "alii", 0, { at: "moku", moku: "koolaupoko" });
		for (let i = 0; i < 6; i++) addUnit(s, "pololu", 0, { at: "moku", moku: "koolaupoko" });
		for (let i = 0; i < 20; i++) addUnit(s, "koa", 1, { at: "moku", moku: "ewa" });
		addUnit(s, "alii", 1, { at: "moku", moku: "ewa" });
		return s;
	};

	it("doesn't leave its aliʻi behind on its own when the troops move up", () => {
		const s = oahu();
		const orders = strategistKauwela(s, 0);
		expect(orders.land.length).toBeGreaterThan(0); // they do move up
		expect(guards(s, orders)).toBeGreaterThanOrEqual(2);
			const before = strategistKauwela(s, 0, { ...TEMPER, guard: false }); // as it was: everyone but the aliʻi moves up
		expect(guards(s, before)).toBeLessThan(2);
	});

	it("scuttles the waʻa it can't fill when an enemy fleet could take them", () => {
		const s = createGame(["A", "B"], 1);
		s.round = 3;
		s.phase = { name: "kauwela", submitted: {} };
		s.owner.niihau = 0;
		s.owner.waimea = 1;
		addUnit(s, "alii", 0, { at: "moku", moku: "niihau" });
		addUnit(s, "pololu", 0, { at: "moku", moku: "niihau" });
		const sea = moku("niihau").beaches[0].sea;
		for (let i = 0; i < 4; i++) addWaa(s, "waa", 0, { state: "beached", moku: "niihau", sea });
		const theirs = addWaa(s, "waa", 1, { state: "sea", sea: "k3" });
		for (let i = 0; i < 6; i++) addUnit(s, "koa", 1, { at: "waa", waa: theirs.id });
		addUnit(s, "alii", 1, { at: "moku", moku: "waimea" });
		const scuttled = (t?: typeof TEMPER) => Object.values(strategistKauwela(s, 0, t).waa).filter((a) => a.some((x) => x.type === "scuttle")).length;
		expect(scuttled()).toBe(3); // one kept: room for both of them
		expect(scuttled({ ...TEMPER, scuttle: false })).toBe(0);
	});
});

describe("the computer uses troops with nothing to do", () => {
	// Kauaʻi and Niʻihau all its own and quiet; a fight on Maui, too far to reach in one Kauwela
	const quiet = () => {
		const s = createGame(["A", "B"], 1);
		s.round = 4;
		s.phase = { name: "kauwela", submitted: {} };
		for (const m of ["niihau", "hanalei", "kawaihau", "lihue", "koloa", "waimea", "hana", "koolau-maui"]) s.owner[m] = 0;
		for (const m of ["kaupo", "honuaula", "hamakua-maui", "wailuku", "lahaina"]) s.owner[m] = 1;
		addUnit(s, "alii", 0, { at: "moku", moku: "hana" });
		for (let i = 0; i < 3; i++) addUnit(s, "pololu", 0, { at: "moku", moku: "hana" });
		addUnit(s, "pololu", 0, { at: "moku", moku: "koolau-maui" });
		for (let i = 0; i < 8; i++) addUnit(s, "koa", 0, { at: "moku", moku: "waimea" });
		addWaa(s, "waa", 0, { state: "beached", moku: "waimea", sea: moku("waimea").beaches[0].sea });
		addUnit(s, "alii", 1, { at: "moku", moku: "wailuku" });
		for (let i = 0; i < 4; i++) addUnit(s, "pololu", 1, { at: "moku", moku: "kaupo" });
		return s;
	};
	const sails = (orders: ReturnType<typeof strategistKauwela>) => Object.values(orders.waa).some((a) => a.some((x) => x.type === "embark") && a.some((x) => x.type === "move"));

	it("ships them towards a fight across the islands, a stretch at a time", () => {
		const s = quiet();
		expect(sails(strategistKauwela(s, 0))).toBe(true);
		expect(sails(strategistKauwela(s, 0, { ...TEMPER, far: false }))).toBe(false); // as it was: they wait
	});
});
