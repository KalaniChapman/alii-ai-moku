import { describe, expect, it } from "vitest";
import {
	DEFAULT_COMBAT_ORDERS, estimateLand, estimateNaval, fightLand, fightNaval,
	type BattleSide, type Fighter,
} from "../src/engine/combat";
import type { UnitType } from "../src/engine/rules";

let n = 0;
const army = (spec: Partial<Record<UnitType, number>>): Fighter[] =>
	Object.entries(spec).flatMap(([type, count]) => Array.from({ length: count! }, () => ({ id: `t${n++}`, type: type as UnitType })));

const side = (units: Fighter[], extra: Partial<BattleSide> = {}): BattleSide => ({
	units,
	orders: DEFAULT_COMBAT_ORDERS,
	...extra,
});

const fightToEnd = DEFAULT_COMBAT_ORDERS; // every land battle is fought to the end now

describe("land combat", () => {
	it("is reproducible with the same dice", () => {
		const a = side(army({ koa: 4, pololu: 3 }));
		const d = side(army({ maa: 2, pikoi: 3 }));
		expect(fightLand({ state: 9 }, a, d)).toEqual(fightLand({ state: 9 }, a, d));
	});

	it("is a near coin-flip between identical forces that fight to the end", () => {
		const e = estimateLand(side(army({ koa: 5 }), { orders: fightToEnd }), side(army({ koa: 5 }), { orders: fightToEnd }), {}, 2000);
		expect(e.attackerWins).toBeGreaterThan(0.4);
		expect(e.attackerWins).toBeLessThan(0.6);
	});

	it("lets a much larger force win almost always", () => {
		const e = estimateLand(side(army({ koa: 10 })), side(army({ pololu: 2 }), { orders: fightToEnd }));
		expect(e.attackerWins).toBeGreaterThan(0.97);
	});

	it("makes a landing harder when the defenders take the free attack", () => {
		const a = side(army({ pololu: 6 }), { orders: fightToEnd });
		const d = side(army({ maa: 3, ihe: 2 }), { orders: fightToEnd });
		const plain = estimateLand(a, d, {}, 1500).attackerWins;
		const free = estimateLand(a, d, { defenderFreeRound: true }, 1500).attackerWins;
		expect(free).toBeLessThan(plain - 0.05);
	});

	it("fights every land battle to the end: no one breaks off or retreats", () => {
		for (let seed = 0; seed < 300; seed++) {
			const x = fightLand({ state: seed }, side(army({ koa: 3 })), side(army({ pololu: 9 })));
			expect(["attacker", "defender", "both-destroyed"]).toContain(x.outcome);
			expect(x.attackerLost.length === 3 || x.defenderLost.length === 9).toBe(true);
			expect(x.lines.some((l) => /break off|retreat|get away/.test(l))).toBe(false);
		}
	});

	it("lets no one flee at sea: a naval battle ends with a side gone or after three rounds", () => {
		for (let seed = 0; seed < 300; seed++) {
			const x = fightNaval({ state: seed }, side(army({ pololu: 2 })), side(army({ koa: 8 })));
			expect(["attacker", "defender", "both-destroyed", "undecided"]).toContain(x.outcome);
			if (x.outcome === "undecided") expect(x.rounds).toBe(3);
		}
	});

	it("takes casualties in the chosen order", () => {
		const units = army({ alii: 1, maa: 1, pololu: 4 });
		const r = fightLand({ state: 1 }, side(army({ koa: 6 }), { orders: fightToEnd }), side(units, { orders: fightToEnd }), { maxRounds: 1 });
		const lostTypes = r.defenderLost.map((id) => units.find((u) => u.id === id)!.type);
		// pololū go first: no maʻa or aliʻi lost while pololū remain
		const firstNonPololu = lostTypes.findIndex((t) => t !== "pololu");
		if (firstNonPololu >= 0) expect(lostTypes.filter((t) => t === "pololu").length).toBe(4);
	});

});

describe("naval combat", () => {
	it("lasts at most three rounds", () => {
		for (let s = 0; s < 50; s++) {
			const r = fightNaval({ state: s }, side(army({ pololu: 5 }), { orders: fightToEnd }), side(army({ pololu: 5 }), { orders: fightToEnd }));
			expect(r.rounds).toBeLessThanOrEqual(3);
		}
	});

	it("favours the bigger fleet", () => {
		const e = estimateNaval(side(army({ maa: 6, koa: 4 }), { orders: fightToEnd }), side(army({ pololu: 3 }), { orders: fightToEnd }));
		expect(e.attackerWins).toBeGreaterThan(0.7);
	});
});

describe("battle reports (die-by-die record for the replay)", () => {
	it("account for every casualty, and every hit matches its roll", () => {
		for (let seed = 1; seed <= 300; seed++) {
			const a = side(army({ alii: 1, koa: 2, pikoi: 3, ihe: 2, lua: 1, pololu: 3 }));
			const d = side(army({ alii: 1, maa: 2, pikoi: 2, koa: 2, pololu: 2 }));
			const r = fightLand({ state: seed }, a, d, { defenderFreeRound: seed % 2 === 0 });
			expect(r.phases.flatMap((p) => p.aDead).sort()).toEqual(r.attackerLost.slice().sort());
			expect(r.phases.flatMap((p) => p.dDead).sort()).toEqual(r.defenderLost.slice().sort());
			for (const p of r.phases) {
				for (const roll of p.rolls) {
					expect(roll.roll).toBeGreaterThanOrEqual(1);
					expect(roll.roll).toBeLessThanOrEqual(12);
					expect(roll.hit).toBe(roll.roll >= roll.need);
					if (roll.does === "finish") expect(roll.target).toBeDefined();
				}
				// the free attack: only defenders roll
				if (p.round === 0) expect(p.rolls.every((x) => x.side === "d")).toBe(true);
			}
		}
	});

	it("record naval rolls on a d12 against the land value +1, pīkoi shooting to kill", () => {
		const r = fightNaval({ state: 5 }, side(army({ koa: 4, maa: 2, pikoi: 2 })), side(army({ pololu: 5 })));
		expect(r.phases.length).toBe(r.rounds);
		for (const p of r.phases) {
			expect(p.tripped).toBeUndefined();
			for (const x of p.rolls) {
				expect(x.hit).toBe(x.roll >= x.need);
				expect(x.does).toBeUndefined();
				const land = { koa: 7, maa: 7, pikoi: 8, pololu: 9 }[x.type as "koa"];
				expect(x.need).toBe(land + 1);
			}
		}
		expect(r.phases.flatMap((p) => p.dDead).sort()).toEqual(r.defenderLost.slice().sort());
	});
});
