// Champions' single combat
import { describe, expect, it } from "vitest";
import { DEFAULT_STANDING } from "../src/engine/battles";
import { arrangeDuel, championOf, duelPossible, fightDuel, type DuelPlan } from "../src/engine/duel";
import { emptyOrders, previewOrders, submitKauwela } from "../src/engine/kauwela";
import { manaLines } from "../src/engine/mana";
import { DUEL_DAMAGE_NORMAL, DUEL_DAMAGE_SKILLED, type UnitType } from "../src/engine/rules";
import { addUnit, aliiOf, createGame, unitsInMoku } from "../src/engine/state";
import type { GameState, KauwelaOrders, PlayerId, StandingOrders } from "../src/engine/types";

const f = (id: string, type: UnitType) => ({ id, type });
const plan = (a: UnitType, d: UnitType, kind: DuelPlan["kind"] = "champion"): DuelPlan => ({ kind, challenger: "a", a: f("a1", a), d: f("d1", d) });
const orders = (o: Partial<StandingOrders>): StandingOrders => ({ ...DEFAULT_STANDING, ...o });

describe("the duel", () => {
	it("strikes at once each round; damage follows the severity table; hit points 5, or 7 for aliʻi and lua", () => {
		const outcomes = new Set<string>();
		for (let seed = 1; seed <= 2000; seed++) {
			const p = plan(seed % 2 ? "alii" : "koa", "lua", seed % 2 ? "champion" : "champion");
			const r = fightDuel({ state: seed }, p, false);
			expect(r.a.hp).toBe(p.a.type === "alii" ? 7 : 5);
			expect(r.d.hp).toBe(7);
			let hpA = r.a.hp;
			let hpD = r.d.hp;
			for (const round of r.rounds) {
				for (const roll of round.rolls) {
					expect(roll.hit).toBe(roll.roll >= roll.need);
					if (roll.hit && roll.kind !== "trip") {
						const striker = roll.side === "a" ? p.a.type : p.d.type;
						const table = striker === "alii" || striker === "lua" ? DUEL_DAMAGE_SKILLED : DUEL_DAMAGE_NORMAL;
						expect(roll.damage).toBe(table[roll.severity! - 1]);
						if (roll.side === "a") hpD -= roll.damage!;
						else hpA -= roll.damage!;
					}
				}
				expect(round.hpA).toBe(Math.max(0, hpA));
				expect(round.hpD).toBe(Math.max(0, hpD));
			}
			expect(r.winner).toBe(hpA <= 0 && hpD <= 0 ? "both-died" : hpD <= 0 ? "a" : "d");
			outcomes.add(r.winner);
		}
		expect(outcomes).toEqual(new Set(["a", "d", "both-died"]));
	});

	it("lua improve each round; an aliʻi also shoots on 7+ in round 1 only", () => {
		for (let seed = 1; seed <= 300; seed++) {
			const r = fightDuel({ state: seed }, plan("alii", "lua"), false);
			for (const round of r.rounds) {
				const luaStrike = round.rolls.find((x) => x.side === "d" && x.kind === "strike");
				expect(luaStrike?.need).toBe([6, 5, 4][round.round - 1] ?? 3);
				const missile = round.rolls.filter((x) => x.side === "a" && x.kind === "missile");
				expect(missile.length).toBe(round.round === 1 ? 1 : 0);
				if (missile.length) expect(missile[0].need).toBe(7);
			}
		}
	});

	it("a pīkoi trips first on 8+; a trip cancels the other strike, and only then does the pīkoi strike on 5+", () => {
		let trips = 0;
		for (let seed = 1; seed <= 500; seed++) {
			const r = fightDuel({ state: seed }, plan("pikoi", "koa"), false);
			for (const round of r.rounds) {
				const trip = round.rolls.find((x) => x.kind === "trip")!;
				expect(trip.side).toBe("a");
				expect(trip.need).toBe(8);
				const koa = round.rolls.filter((x) => x.side === "d" && x.kind === "strike");
				const pikoi = round.rolls.filter((x) => x.side === "a" && x.kind === "strike");
				if (trip.hit) {
					trips++;
					expect(koa.length).toBe(0);
					expect(pikoi.length).toBe(1);
					expect(pikoi[0].need).toBe(5);
				} else {
					expect(koa.length).toBe(1);
					expect(pikoi.length).toBe(0);
				}
			}
		}
		expect(trips).toBeGreaterThan(100);
	});
});

describe("who fights", () => {
	it("needs 20 units in the battle, 8 on the weaker side, and a way out for the defenders", () => {
		expect(duelPossible(12, 8, true)).toBe(true);
		expect(duelPossible(11, 8, true)).toBe(false);
		expect(duelPossible(15, 7, true)).toBe(false);
		expect(duelPossible(12, 8, false)).toBe(false);
	});

	it("sends the best regular champion: lua, then koa, maʻa, ihe, pīkoi, pololū; never the aliʻi", () => {
		expect(championOf([f("1", "alii"), f("2", "maa"), f("3", "koa")])?.type).toBe("koa");
		expect(championOf([f("1", "alii"), f("2", "lua"), f("3", "koa")])?.type).toBe("lua");
		expect(championOf([f("1", "alii")])).toBeNull();
	});

	it("an aliʻi challenge must be accepted, and comes before a regular one", () => {
		const a = [f("a0", "alii"), f("a1", "koa")];
		const d = [f("d0", "alii"), f("d1", "maa")];
		const r = arrangeDuel(a, d, orders({ challenge: "champion" }), orders({ challenge: "alii", acceptChallenge: false }));
		expect(r && "plan" in r && r.plan).toMatchObject({ kind: "alii", challenger: "d", a: { type: "alii" }, d: { type: "alii" } });
		// no enemy aliʻi: an aliʻi challenger sends a regular champion instead
		const r2 = arrangeDuel(a, [f("d1", "maa")], orders({ challenge: "alii" }), orders({}));
		expect(r2 && "plan" in r2 && r2.plan.kind).toBe("champion");
	});

	it("a regular challenge may be declined", () => {
		const r = arrangeDuel([f("a1", "koa")], [f("d1", "maa")], orders({ challenge: "champion" }), orders({ acceptChallenge: false }));
		expect(r).toEqual({ declined: "d", challenger: "a" });
		expect(arrangeDuel([f("a1", "koa")], [f("d1", "maa")], orders({}), orders({}))).toBeNull();
	});
});

// A big battle on Oʻahu in round 2: Kalani attacks ʻEwa from Waialua
function bigBattle(seed: number, aStand: Partial<StandingOrders>, dStand: Partial<StandingOrders>, aliiBoth = false): { s: GameState; move: KauwelaOrders } {
	const s = createGame(["Kalani", "Pat"], seed);
	s.round = 2;
	s.phase = { name: "kauwela", submitted: {} };
	s.turnOrder = [0, 1];
	s.owner["waialua"] = 0;
	s.owner["ewa"] = 1;
	s.owner["kona-oahu"] = 1; // Pat's way out
	const ids: string[] = [];
	if (aliiBoth) ids.push(addUnit(s, "alii", 0, { at: "moku", moku: "waialua" }).id);
	for (let i = 0; i < 12; i++) ids.push(addUnit(s, i < 2 ? "koa" : "pololu", 0, { at: "moku", moku: "waialua" }).id);
	if (aliiBoth) addUnit(s, "alii", 1, { at: "moku", moku: "ewa" });
	for (let i = 0; i < 9; i++) addUnit(s, i < 2 ? "maa" : "pololu", 1, { at: "moku", moku: "ewa" });
	s.players[0].standing = orders(aStand);
	s.players[1].standing = orders(dStand);
	return { s, move: { waa: {}, land: [{ units: ids, path: ["ewa"] }] } };
}

function play(s: GameState, move: KauwelaOrders): GameState {
	let r = submitKauwela(s, 0, move);
	if (!r.ok) throw new Error(r.error);
	r = submitKauwela(r.value, 1, emptyOrders());
	if (!r.ok) throw new Error(r.error);
	return r.value;
}

const duelOf = (s: GameState) => s.replay!.frames.flatMap((fr) => fr.fights ?? []).find((b) => b.duel)!;
const ev = (s: GameState, pid: PlayerId) => (s.events ?? []).filter((e) => e.player === pid).map((e) => e.kind);

describe("single combat in a battle", () => {
	it("the defenders honour a lost duel: they withdraw, and the attackers take the moku without a battle", () => {
		for (let seed = 1; seed <= 60; seed++) {
			const { s, move } = bigBattle(seed, { challenge: "champion" }, {});
			const after = play(s, move);
			const b = duelOf(after);
			if (b.duel!.winner !== "a") continue;
			expect(b.phases).toEqual([]);
			expect(after.owner["ewa"]).toBe(0);
			expect(unitsInMoku(after, "kona-oahu").length).toBe(8); // nine less the champion
			expect(ev(after, 0)).toContain("battle-won");
			expect(ev(after, 1)).toContain("battle-lost");
			return;
		}
		throw new Error("no seed where the attacker's champion won");
	});

	it("the attackers honour a lost duel: the attack is called off; they never left", () => {
		for (let seed = 1; seed <= 60; seed++) {
			const { s, move } = bigBattle(seed, { challenge: "champion" }, {});
			const after = play(s, move);
			if (duelOf(after).duel!.winner !== "d") continue;
			expect(after.owner["ewa"]).toBe(1);
			expect(unitsInMoku(after, "waialua").length).toBe(11);
			return;
		}
		throw new Error("no seed where the defender's champion won");
	});

	it("dishonouring a lost duel costs mana (−1 defender, −2 attacker), and the battle is fought", () => {
		let seen = 0;
		for (let seed = 1; seed <= 80 && seen < 2; seed++) {
			const { s, move } = bigBattle(seed, { challenge: "champion", honourDuel: false }, { honourDuel: false });
			const after = play(s, move);
			const b = duelOf(after);
			if (b.duel!.winner !== "a" && b.duel!.winner !== "d") continue;
			const loser = b.duel!.winner === "a" ? 1 : 0;
			expect(b.phases.length).toBeGreaterThan(0);
			expect(manaLines(after, loser).find((l) => l.label.includes("dishonoured"))?.change).toBe(loser === 0 ? -2 : -1);
			seen++;
		}
		expect(seen).toBe(2);
	});

	it("the stronger side pays 1 mana for declining; the weaker side doesn't", () => {
		let { s, move } = bigBattle(1, { acceptChallenge: false }, { challenge: "champion" });
		let after = play(s, move);
		expect(ev(after, 0)).toContain("duel-declined"); // Kalani has 12 to Pat's 9
		({ s, move } = bigBattle(1, { challenge: "champion" }, { acceptChallenge: false }));
		after = play(s, move);
		expect(ev(after, 1)).not.toContain("duel-declined");
		expect(duelOf(after)).toBeUndefined();
	});

	it("when both aliʻi fall: no battle, the attackers withdraw, +2 each and no −3", () => {
		for (let seed = 1; seed <= 3000; seed++) {
			const { s, move } = bigBattle(seed, { challenge: "alii" }, {}, true);
			const after = play(s, move);
			const b = duelOf(after);
			if (b.duel!.winner !== "both-died") continue;
			expect(b.duel!.kind).toBe("alii");
			expect(b.outcome).toBe("duel-drawn");
			expect(aliiOf(after, 0)).toBeUndefined();
			expect(aliiOf(after, 1)).toBeUndefined();
			expect(unitsInMoku(after, "waialua").length).toBe(12);
			expect(after.owner["ewa"]).toBe(1);
			for (const pid of [0, 1]) {
				expect(manaLines(after, pid).reduce((t, l) => t + l.change, 0)).toBe(2);
				expect(ev(after, pid)).toContain("alii-lost-duel");
				expect(ev(after, pid)).not.toContain("alii-lost");
			}
			return;
		}
		throw new Error("no seed where both aliʻi fell");
	});

	it("when two regular champions fall, the attackers press on or pull back (about half each)", () => {
		let pressed = 0;
		let pulled = 0;
		for (let seed = 1; seed <= 1500 && pressed + pulled < 40; seed++) {
			const { s, move } = bigBattle(seed, { challenge: "champion" }, {});
			const after = play(s, move);
			const b = duelOf(after);
			if (b.duel!.winner !== "both-died") continue;
			if (b.phases.length) pressed++;
			else {
				pulled++;
				expect(b.outcome).toBe("duel-drawn");
				expect(ev(after, 0)).not.toContain("battle-lost");
			}
		}
		expect(pressed).toBeGreaterThan(5);
		expect(pulled).toBeGreaterThan(5);
	});

	it("no duel in small battles", () => {
		const { s, move } = bigBattle(1, { challenge: "champion" }, {});
		for (const u of unitsInMoku(s, "ewa").slice(0, 3)) delete s.units[u.id]; // 6 defenders
		const r = s.replay;
		const after = play(s, { ...move, land: [{ units: move.land[0].units, path: ["ewa"] }] });
		expect(r).toBeUndefined();
		expect(after.replay!.frames.flatMap((fr) => fr.fights ?? []).some((b) => b.duel)).toBe(false);
	});
});

describe("landings: marching on, and retreating to the waʻa", () => {
	// Kalani's aliʻi (mana 5: two attacks) sails in o2 with 8 koa; Pat holds Kona (Oʻahu) lightly and ʻEwa
	function landingGame(mana: number) {
		const s = createGame(["Kalani", "Pat"], 3);
		s.round = 2;
		s.phase = { name: "kauwela", submitted: {} };
		s.turnOrder = [0, 1];
		s.players[0].mana = mana;
		s.owner["kona-oahu"] = 1;
		s.owner["ewa"] = 1;
		const w = addWaaAt(s);
		const ids = [addUnit(s, "alii", 0, { at: "waa", waa: w }).id];
		for (let i = 0; i < 8; i++) ids.push(addUnit(s, "koa", 0, { at: "waa", waa: w }).id);
		addUnit(s, "pololu", 1, { at: "moku", moku: "kona-oahu" });
		addUnit(s, "pololu", 1, { at: "moku", moku: "ewa" });
		const move: KauwelaOrders = { waa: { [w]: [{ type: "land", moku: "kona-oahu", units: ids }] }, land: [{ units: ids, path: ["ewa"], fromLanding: "kona-oahu" }] };
		return { s, move, ids };
	}
	function addWaaAt(s: GameState): string {
		const id = `w${Object.keys(s.waa).length + 1}`;
		s.waa[id] = { id, name: "Test", type: "waa", owner: 0, position: { state: "sea", sea: "o2" } } as GameState["waa"][string];
		return id;
	}

	it("an aliʻi with two attacks lands, then presses on into the next moku", () => {
		const { s, move } = landingGame(5);
		const after = play(s, move);
		expect(after.owner["kona-oahu"]).toBe(0);
		expect(after.owner["ewa"]).toBe(0);
		expect(aliiOf(after, 0)?.location).toEqual({ at: "moku", moku: "ewa" });
	});

	it("with one attack, the landing uses it: the march on into an enemy-held moku stops", () => {
		const { s, move } = landingGame(4); // two moves, but one attack
		const after = play(s, move);
		expect(after.owner["kona-oahu"]).toBe(0);
		expect(after.owner["ewa"]).toBe(1);
		expect(after.log.some((l) => l.text.includes("no attacks left"))).toBe(true);
	});

	it("any force may march on after landing, into an empty moku, if it has a land move", () => {
		const { s, move } = landingGame(1);
		for (const u of unitsInMoku(s, "ewa")) delete s.units[u.id];
		const after = play(s, move);
		expect(after.owner["ewa"]).toBe(0);
	});

	it("defenders can choose to retreat to their waʻa ahead of a landing", () => {
		const { s, move } = landingGame(1);
		move.land = [];
		// Pat's defenders in Kona (Oʻahu) have a waʻa beached on o2... but the landing is on o2, so it's
		// blocked; put Pat's in ʻEwa instead, with a waʻa on o3, and land Kalani at ʻEwa from o2
		const pw = "pw";
		s.waa[pw] = { id: pw, name: "Pat's", type: "waa", owner: 1, position: { state: "beached", moku: "ewa", sea: "o3" } } as GameState["waa"][string];
		const w = Object.keys(move.waa)[0];
		move.waa[w] = [{ type: "land", moku: "ewa", units: (move.waa[w][0] as { units: string[] }).units }];
		let r = submitKauwela(s, 0, move);
		if (!r.ok) throw new Error(r.error);
		r = submitKauwela(r.value, 1, { ...emptyOrders(), moku: { ewa: { invaded: "retreat", retreatTo: "sea" } } });
		if (!r.ok) throw new Error(r.error);
		const after = r.value;
		expect(after.waa[pw].position).toEqual({ state: "sea", sea: "o3" });
		expect(Object.values(after.units).filter((u) => u.owner === 1 && u.location.at === "waa").length).toBe(1);
		expect(after.owner["ewa"]).toBe(0);
	});
});

describe("pressing inland needs its landing", () => {
	it("is refused when the landing isn't in the orders", () => {
		const s = createGame(["Kalani", "Pat"], 3);
		s.round = 2;
		s.phase = { name: "kauwela", submitted: {} };
		s.turnOrder = [0, 1];
		s.players[0].mana = 5;
		s.owner["ewa"] = 1;
		const w = "wx";
		s.waa[w] = { id: w, name: "Test", type: "waa", owner: 0, position: { state: "sea", sea: "o2" } } as GameState["waa"][string];
		const a = addUnit(s, "alii", 0, { at: "waa", waa: w });
		const r = submitKauwela(s, 0, { waa: {}, land: [{ units: [a.id], path: ["ewa"], fromLanding: "kona-oahu" }] });
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toContain("never lands");
	});
});

describe("random single combats never break the board", () => {
	it("300 big battles with random standing orders", () => {
		const opts = ["never", "champion", "alii"] as const;
		for (let seed = 1; seed <= 300; seed++) {
			const pickO = (k: number) => ({ challenge: opts[(seed * 7 + k) % 3], acceptChallenge: (seed + k) % 3 !== 0, honourDuel: (seed + k) % 4 !== 0 });
			const { s, move } = bigBattle(seed, pickO(1), pickO(2), seed % 2 === 0);
			const after = play(s, move);
			const owners = new Set(unitsInMoku(after, "ewa").map((u) => u.owner));
			expect(owners.size).toBeLessThanOrEqual(1);
			if (owners.size) expect(after.owner["ewa"]).toBe([...owners][0]);
			for (const pid of [0, 1]) expect(Object.values(after.units).filter((u) => u.owner === pid && u.type === "alii").length).toBeLessThanOrEqual(1);
			for (const b of after.replay!.frames.flatMap((fr) => fr.fights ?? [])) {
				if (b.duel) expect(["a", "d", "both-died", "none"]).toContain(b.duel.winner);
			}
		}
	});
});

describe("attacks and moves (12 Dec)", () => {
	function seaGame() {
		const s = createGame(["Kalani", "Pat"], 4);
		s.round = 2;
		s.phase = { name: "kauwela", submitted: {} };
		s.turnOrder = [0, 1];
		for (const k of Object.keys(s.owner)) s.owner[k] = null;
		return s;
	}
	const waaAt = (s: GameState, id: string, owner: PlayerId, sea: string) => {
		s.waa[id] = { id, name: id, type: "waa", owner, position: { state: "sea", sea } } as GameState["waa"][string];
		return id;
	};
	const playBoth = (s: GameState, a: KauwelaOrders, b: KauwelaOrders = emptyOrders()) => {
		let r = submitKauwela(s, 0, a);
		if (!r.ok) throw new Error(r.error);
		r = submitKauwela(r.value, 1, b);
		if (!r.ok) throw new Error(r.error);
		return r.value;
	};
	const navalBattles = (s: GameState) => s.replay!.frames.flatMap((f) => f.fights ?? []).filter((b) => b.kind === "naval").length;

	it("a fleet without an aliʻi starts one battle at sea; later it only defends", () => {
		let passed = 0;
		for (let seed = 1; seed <= 20; seed++) {
		const s = seaGame();
		s.rng.state = seed;
		const k = waaAt(s, "k1", 0, "o1");
		for (let i = 0; i < 6; i++) addUnit(s, "koa", 0, { at: "waa", waa: k });
		waaAt(s, "p1", 1, "o2");
		addUnit(s, "pololu", 1, { at: "waa", waa: "p1" });
		waaAt(s, "p2", 1, "o3");
		addUnit(s, "pololu", 1, { at: "waa", waa: "p2" });
		s.players[1].standing = { ...DEFAULT_STANDING, navalStance: "avoid" };
		const after = playBoth(s, { waa: { [k]: [{ type: "move", to: "o2" }, { type: "move", to: "o3" }] }, land: [] });
		expect(navalBattles(after)).toBeLessThanOrEqual(1);
		if (after.log.some((l) => l.text.includes("pass each other"))) passed++;
		}
		expect(passed).toBeGreaterThan(0);
	});

	it("an aliʻi at mana 10 makes three attacks: a landing, a second landing and a march; a fourth is refused", () => {
		const s = seaGame();
		s.players[0].mana = 10;
		s.owner["kona-oahu"] = 1;
		s.owner["koolaupoko"] = 1;
		s.owner["ewa"] = 1;
		s.owner["waianae"] = 1;
		for (const m of ["kona-oahu", "koolaupoko", "ewa", "waianae"]) addUnit(s, "pololu", 1, { at: "moku", moku: m });
		const w = waaAt(s, "k1", 0, "o2");
		const ids = [addUnit(s, "alii", 0, { at: "waa", waa: w }).id];
		for (let i = 0; i < 8; i++) ids.push(addUnit(s, "koa", 0, { at: "waa", waa: w }).id);
		const after = playBoth(s, {
			waa: { [w]: [{ type: "land", moku: "koolaupoko", units: ids }, { type: "embark", moku: "koolaupoko", units: ids }, { type: "land", moku: "kona-oahu", units: ids }] },
			land: [{ units: ids, path: ["ewa", "waianae"], fromLanding: "kona-oahu" }],
		});
		expect(after.owner["koolaupoko"]).toBe(0);
		expect(after.owner["kona-oahu"]).toBe(0);
		expect(after.owner["ewa"]).toBe(0);
		expect(after.owner["waianae"]).toBe(1); // the fourth attack
		expect(after.log.some((l) => l.text.includes("no attacks left"))).toBe(true);
	});

	it("a waʻa that joins the aliʻi's fleet gets its range, counting what it has already sailed", () => {
		const s = seaGame();
		s.players[0].mana = 3; // two moves: range 4
		const a = waaAt(s, "a1", 0, "o2");
		addUnit(s, "alii", 0, { at: "waa", waa: a });
		const b = waaAt(s, "b1", 0, "o3");
		const mv = (...z: string[]) => z.map((to) => ({ type: "move" as const, to }));
		// 2 alone to meet the aliʻi in o2, then 2 more going with it
		const ok = previewOrders(s, 0, { waa: { [a]: mv("o1", "o2", "o1", "o2"), [b]: mv("o1", "o2", "o1", "o2") }, land: [] });
		expect(ok.errors).toEqual([]);
		const alone = previewOrders(s, 0, { waa: { [b]: mv("o1", "o2", "o1") }, land: [] });
		expect(alone.errors.join()).toContain("moves"); // the aliʻi stays in o2
	});
});

describe("joining the aliʻi's fleet (12 Dec)", () => {
	it("a beached waʻa doesn't join a fleet at sea until it launches", () => {
		const s = createGame(["Kalani", "Pat"], 4);
		s.round = 2;
		s.phase = { name: "kauwela", submitted: {} };
		s.turnOrder = [0, 1];
		s.players[0].mana = 3; // range 4 in the fleet
		s.waa["a1"] = { id: "a1", name: "a1", type: "waa", owner: 0, position: { state: "sea", sea: "o2" } } as GameState["waa"][string];
		addUnit(s, "alii", 0, { at: "waa", waa: "a1" });
		s.waa["b1"] = { id: "b1", name: "b1", type: "waa", owner: 0, position: { state: "beached", moku: "ewa", sea: "o2" } } as GameState["waa"][string];
		// launching into o2 joins: then 4 moves, going where the aliʻi goes a step later
		s.waa["c1"] = { id: "c1", name: "c1", type: "waa", owner: 0, position: { state: "beached", moku: "ewa", sea: "o2" } } as GameState["waa"][string];
		s.units[Object.keys(s.units)[0]].location = { at: "moku", moku: "ewa" };
		const alii = Object.keys(s.units)[0];
		const on = (...z: string[]) => z.map((to) => ({ type: "move" as const, to }));
		const ok = previewOrders(s, 0, { waa: { c1: [{ type: "embark", moku: "ewa", units: [alii] }, { type: "launch" }, ...on("o1", "o2", "o1", "o2")], b1: [{ type: "launch" }, ...on("o1", "o2", "o1", "o2")] }, land: [] });
		expect(ok.errors).toEqual([]);
		s.units[alii].location = { at: "waa", waa: "a1" };
		// the fleet sails away first: b1 launches alone and has only 2
		const alone = previewOrders(s, 0, { waa: { a1: [{ type: "move", to: "o3" }], b1: [{ type: "launch" }, { type: "move", to: "o1" }, { type: "move", to: "o2" }, { type: "move", to: "o1" }] }, land: [] });
		expect(alone.errors.join()).toContain("moves");
	});
});
