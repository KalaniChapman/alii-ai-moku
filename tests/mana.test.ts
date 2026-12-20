// Milestone 4: mana, leadership, income, hiring and placement, victory
import { describe, expect, it } from "vitest";
import { MOKU } from "../src/engine/board";
import { emptyOrders, submitKauwela } from "../src/engine/kauwela";
import { leaderlessDefections, manaLines, promotionCandidates } from "../src/engine/mana";
import {
	emptyHiring, pendingHiringPlayers, promotionFor, randomHiringOrder, submitConsolidation, submitHiring, placementRoom, validateHiring,
} from "../src/engine/makahiki";
import { mokuOwnedBy, addUnit, addWaa, aliiOf, createGame, unitsInMoku, upgradeState } from "../src/engine/state";
import type { GameEvent, GameState, HiringOrder, PlayerId } from "../src/engine/types";

// Two players on Oʻahu, in Makahiki consolidation of round 2
function game(): GameState {
	const s = createGame(["Kalani", "Pat"], 1);
	s.round = 2;
	s.phase = { name: "makahiki", step: "consolidation", submitted: {} };
	s.turnOrder = [0, 1];
	s.owner["waialua"] = 0;
	s.owner["koolauloa"] = 0;
	s.owner["ewa"] = 1;
	s.owner["waianae"] = 1;
	addUnit(s, "alii", 0, { at: "moku", moku: "waialua" });
	addUnit(s, "alii", 1, { at: "moku", moku: "ewa" });
	return s;
}

function ev(s: GameState, player: PlayerId, kind: GameEvent["kind"], n = 1, extra: Partial<GameEvent> = {}): void {
	for (let i = 0; i < n; i++) (s.events ??= []).push({ round: s.round, player, kind, where: "waialua", ...extra });
}

// Everyone submits empty consolidation orders: the mana phase runs
function toHiring(s: GameState): GameState {
	for (const pid of s.turnOrder) {
		const r = submitConsolidation(s, pid, emptyOrders());
		if (!r.ok) throw new Error(r.error);
		s = r.value;
	}
	return s;
}

function hire(s: GameState, pid: PlayerId, order: HiringOrder): GameState {
	const r = submitHiring(s, pid, order);
	if (!r.ok) throw new Error(r.error);
	return r.value;
}

function hireAllRandom(s: GameState): GameState {
	for (const pid of pendingHiringPlayers(s)) s = hire(s, pid, randomHiringOrder(s, pid, { state: 5 }));
	return s;
}

const grants = (s: GameState, pid: PlayerId) => (s.phase.name === "makahiki" && s.phase.step === "hiring" ? s.phase.grants[pid] : undefined);

describe("mana change for the round", () => {
	it("totals the table: islands, net battles ÷2, net waʻa ÷3 (peleleu ×2), aliʻi events", () => {
		const s = game();
		for (const m of MOKU.filter((m) => m.island === "Oʻahu")) s.owner[m.id] = 0;
		ev(s, 0, "battle-won", 5);
		ev(s, 0, "battle-lost", 2); // net 3 → +1
		ev(s, 0, "waa-captured", 1, { weight: 2 }); // a peleleu
		ev(s, 0, "waa-captured", 2, { weight: 1 }); // net 4 → +1
		ev(s, 0, "enemy-fled-from-alii"); // +1
		ev(s, 0, "alii-killed"); // +2
		ev(s, 0, "free-attack-by-alii", 2); // −2
		ev(s, 0, "alii-retreated"); // −2
		const lines = manaLines(s, 0);
		expect(lines.map((l) => l.change)).toEqual([1, 1, 1, 1, 2, -2, -2]);
		ev(s, 1, "battle-lost", 5); // net −5 → −2
		ev(s, 1, "waa-lost", 3); // −1
		ev(s, 1, "alii-lost", 1); // −3
		expect(manaLines(s, 1).reduce((a, l) => a + l.change, 0)).toBe(-6);
	});

	it("counts battles across all forces, not only where the aliʻi is", () => {
		const s = game();
		ev(s, 0, "battle-won", 2);
		s.events!.forEach((e) => (e.where = "hana"));
		expect(manaLines(s, 0)).toEqual([{ label: "Battles: 2 won, 0 lost", change: 1 }]);
	});
});

describe("mana levels", () => {
	it("gives each level's gift the first time it is reached, and the income bonus every round", () => {
		let s = game();
		s.players[0].mana = 1;
		ev(s, 0, "alii-killed", 2); // +4: 1 → 5
		s = toHiring(s);
		expect(s.players[0].mana).toBe(5);
		expect(grants(s, 0)).toEqual({ units: ["pikoi", "pololu", "pololu"], waa: ["waa", "peleleu"], trainingGround: false });
		// income: 2 moku × 3, plus 2 for level 5
		expect(s.makahiki!.reports[0].income).toEqual({ moku: 6, level: 2, drop: 0, total: 8 });
		expect(s.players[0].manaPeak).toBe(5);
	});

	it("does not give a gift twice to the same aliʻi", () => {
		let s = game();
		s.players[0].mana = 3;
		s.players[0].manaPeak = 5; // has been to 5 before
		ev(s, 0, "alii-killed"); // 3 → 5
		s = toHiring(s);
		expect(grants(s, 0)).toEqual({ units: [], waa: [], trainingGround: false });
	});

	it("goes below 0 with no income penalty for the level itself", () => {
		let s = game();
		s.players[0].mana = 0;
		ev(s, 0, "alii-retreated"); // −2 → −2
		s = toHiring(s);
		expect(s.players[0].mana).toBe(-2);
		// 6 from moku, no level bonus, −1 for a drop of 2
		expect(s.makahiki!.reports[0].income).toEqual({ moku: 6, level: 0, drop: 1, total: 5 });
	});
});

describe("mana drops", () => {
	it("applies one row: a drop of 3 dismantles the training ground; regaining 7 brings it back", () => {
		let s = game();
		s.players[0].mana = 8;
		s.players[0].manaPeak = 8;
		s.players[0].trainingGround = "koolauloa";
		ev(s, 0, "alii-retreated");
		ev(s, 0, "free-attack-by-alii"); // −3: 8 → 5
		s = toHiring(s);
		expect(s.players[0].trainingGround).toBeNull();
		expect(s.players[0].trainingGroundLost).toBe(true);
		expect(s.makahiki!.reports[0].income.drop).toBe(2);
		// next round: +2 back to 7
		s = hireAllRandom(s);
		s.phase = { name: "makahiki", step: "consolidation", submitted: {} };
		ev(s, 0, "alii-killed");
		s = toHiring(s);
		expect(s.players[0].mana).toBe(7);
		expect(grants(s, 0)?.trainingGround).toBe(true);
	});

	it("level 8 brings a koa, a pīkoi and an ihe; a drop of 4 risks one deserter (the lesser aliʻi is gone)", () => {
		let s = game();
		s.players[0].mana = 7;
		s.players[0].manaPeak = 7;
		ev(s, 0, "enemy-fled-from-alii");
		s = toHiring(s);
		expect(grants(s, 0)?.units).toEqual(["koa", "pikoi", "ihe"]);
		s = hireAllRandom(s);
		s.phase = { name: "makahiki", step: "consolidation", submitted: {} };
		ev(s, 0, "alii-retreated", 2); // −4
		s = toHiring(s);
		expect(s.makahiki!.reports[0].effects.some((e) => e.startsWith("Deserted") || e.startsWith("No one deserted (50%"))).toBe(true);
	});

	it("an old saved game's lesser aliʻi becomes a koa", () => {
		const s = game();
		const u = addUnit(s, "koa", 0, { at: "moku", moku: "koolauloa" });
		(u as { type: string }).type = "lesser_alii";
		upgradeState(s);
		expect(s.units[u.id].type).toBe("koa");
	});

	it("deserters are ordinary units, never the aliʻi", () => {
		// a drop of 9: 60% chance three units desert. Try seeds until it happens.
		for (let seed = 1; seed < 50; seed++) {
			let s = game();
			s.rng.state = seed;
			s.players[0].mana = 20; // high enough that a lost aliʻi isn't involved
			for (let i = 0; i < 4; i++) addUnit(s, "pololu", 0, { at: "moku", moku: "koolauloa" });
			ev(s, 0, "battle-lost", 6); // −3
			ev(s, 0, "alii-retreated", 3); // −6
			s = toHiring(s);
			const fx = s.makahiki!.reports[0].effects;
			if (!fx.some((e) => e.startsWith("Deserted")) || fx.includes("The aliʻi is assassinated")) continue;
			const left = Object.values(s.units).filter((u) => u.owner === 0);
			expect(left.filter((u) => u.type === "pololu").length).toBe(1);
			expect(aliiOf(s, 0)).toBeDefined();
			return;
		}
		throw new Error("no seed produced a desertion");
	});
});

describe("aliʻi death, assassination and promotion", () => {
	it("any lua, maʻa or koa can take over, wherever it is (listed best rank, then biggest force)", () => {
		const s = game();
		delete s.units[aliiOf(s, 0)!.id];
		const m1 = addUnit(s, "maa", 0, { at: "moku", moku: "waialua" });
		const k = addUnit(s, "koa", 0, { at: "moku", moku: "koolauloa" });
		const m2 = addUnit(s, "maa", 0, { at: "moku", moku: "koolauloa" });
		addUnit(s, "pololu", 0, { at: "moku", moku: "koolauloa" });
		addUnit(s, "pikoi", 0, { at: "moku", moku: "waialua" });
		expect(promotionCandidates(s, 0).map((u) => u.id)).toEqual([m2.id, m1.id, k.id]);
	});

	it("the player chooses at the end of the Makahiki: any candidate, not necessarily the strongest", () => {
		let s = game();
		delete s.units[aliiOf(s, 0)!.id];
		ev(s, 0, "alii-lost", 1, { by: 1 });
		addUnit(s, "maa", 0, { at: "moku", moku: "waialua" });
		const k = addUnit(s, "koa", 0, { at: "moku", moku: "koolauloa" });
		s = toHiring(s);
		expect(aliiOf(s, 0)).toBeUndefined(); // not yet
		expect(promotionFor(s, 0)?.canDefer).toBe(true);
		const o = randomHiringOrder(s, 0, { state: 1 });
		expect(validateHiring(s, 0, { ...o, promote: undefined }).join()).toContain("Choose your new aliʻi");
		expect(validateHiring(s, 0, { ...o, promote: aliiOf(s, 1)!.id }).join()).toContain("can't become your aliʻi");
		s = hire(s, 0, { ...o, promote: k.id });
		s = hireAllRandom(s);
		expect(aliiOf(s, 0)?.id).toBe(k.id);
	});

	it("may wait one round, but not two", () => {
		let s = game();
		delete s.units[aliiOf(s, 0)!.id];
		ev(s, 0, "alii-lost", 1, { by: 1 });
		const k = addUnit(s, "koa", 0, { at: "moku", moku: "koolauloa" });
		s = toHiring(s);
		s = hire(s, 0, { ...randomHiringOrder(s, 0, { state: 1 }), promote: "wait" });
		s = hireAllRandom(s);
		expect(aliiOf(s, 0)).toBeUndefined();
		expect(s.players[0].promotionDeferred).toBe(2);
		s.phase = { name: "makahiki", step: "consolidation", submitted: {} };
		s = toHiring(s);
		expect(promotionFor(s, 0)?.canDefer).toBe(false);
		const o = randomHiringOrder(s, 0, { state: 1 });
		expect(validateHiring(s, 0, { ...o, promote: "wait" }).join()).toContain("choose your new aliʻi now");
		s = hire(s, 0, { ...o, promote: k.id });
		s = hireAllRandom(s);
		expect(aliiOf(s, 0)?.id).toBe(k.id);
	});

	it("a leaderless player's hired koa can take command the Makahiki after, if it survives", () => {
		let s = game();
		delete s.units[aliiOf(s, 0)!.id];
		addUnit(s, "pololu", 0, { at: "moku", moku: "waialua" }); // enough to stay in the game
		s = toHiring(s); // no one to promote
		expect(promotionFor(s, 0)).toBeUndefined();
		s = hire(s, 0, { hire: { koa: 1, pikoi: 1 }, units: [{ moku: "waialua", type: "koa" }, { moku: "koolauloa", type: "pikoi" }], waa: [] });
		s = hireAllRandom(s);
		expect(aliiOf(s, 0)).toBeUndefined();
		s.phase = { name: "makahiki", step: "consolidation", submitted: {} };
		s = toHiring(s);
		expect(promotionFor(s, 0)?.units.length).toBe(1);
		s = hireAllRandom(s);
		expect(aliiOf(s, 0)?.location).toEqual({ at: "moku", moku: "waialua" });
	});

	it("an aliʻi lost in battle is replaced; mana starts again at 0 and gifts are earned afresh", () => {
		let s = game();
		s.players[0].mana = 6;
		s.players[0].manaPeak = 6;
		delete s.units[aliiOf(s, 0)!.id];
		const k = addUnit(s, "koa", 0, { at: "moku", moku: "koolauloa" });
		ev(s, 0, "alii-lost", 1, { by: 1 });
		s = toHiring(s);
		// this round's mana still counts for income (6 − 3 = 3: +2 for the level, −2 for the drop)...
		expect(s.players[0].mana).toBe(3);
		expect(s.makahiki!.reports[0].newAlii).toBe(true);
		expect(s.makahiki!.reports[0].income).toEqual({ moku: 6, level: 2, drop: 2, total: 6 });
		expect(grants(s, 0)).toEqual({ units: [], waa: [], trainingGround: false });
		// ...then the successor starts afresh at 0
		s = hireAllRandom(s);
		expect(s.units[k.id].type).toBe("alii");
		expect(s.players[0].mana).toBe(0);
		expect(s.players[0].manaPeak).toBe(0);
		// climbing again earns the gifts again
		s.phase = { name: "makahiki", step: "consolidation", submitted: {} };
		ev(s, 0, "alii-killed"); // 0 → 2
		s = toHiring(s);
		expect(grants(s, 0)?.units).toEqual(["pikoi"]);
	});

	it("an assassination kills the aliʻi; someone takes over and mana starts at 0", () => {
		for (let seed = 1; seed < 200; seed++) {
			let s = game();
			s.rng.state = seed;
			s.players[0].mana = 12;
			addUnit(s, "maa", 0, { at: "moku", moku: "waialua" });
			ev(s, 0, "alii-retreated", 5); // −10: 30% assassination
			s = toHiring(s);
			if (!s.makahiki!.reports[0].effects.includes("The aliʻi is assassinated")) continue;
			if (!Object.values(s.units).some((u) => u.owner === 0 && u.type === "maa")) continue; // the maʻa deserted too
			expect(promotionFor(s, 0)).toBeDefined(); // the maʻa may take over: no defection after an assassination
			s = hireAllRandom(s);
			const a = aliiOf(s, 0);
			// the maʻa (if it didn't desert) takes over
			if (a) expect(a.location).toEqual({ at: "moku", moku: "waialua" });
			expect(s.players[0].mana).toBe(0);
			return;
		}
		throw new Error("no seed produced an assassination");
	});
});

describe("no one to promote: troops may go over to the killer", () => {
	// Kalani's last aliʻi is killed by Pat. Kalani has pololū in three moku:
	//   kona-oahu borders Pat in ʻEwa and no other Kalani moku → may defect
	//   waialua and koolauloa border each other → stay loyal
	function leaderless(seed: number): GameState {
		return leaderlessWith(seed, false);
	}
	function leaderlessWith(seed: number, withKoa: boolean): GameState {
		const s = game();
		if (withKoa) addUnit(s, "koa", 0, { at: "moku", moku: "waialua" });
		s.rng.state = seed;
		delete s.units[aliiOf(s, 0)!.id];
		s.owner["kona-oahu"] = 0;
		addUnit(s, "pololu", 0, { at: "moku", moku: "kona-oahu" });
		addUnit(s, "pololu", 0, { at: "moku", moku: "waialua" });
		addUnit(s, "pololu", 0, { at: "moku", moku: "koolauloa" });
		ev(s, 0, "alii-lost", 1, { by: 1 });
		ev(s, 1, "alii-killed");
		leaderlessDefections(s); // at the end of the Kauwela
		return s;
	}

	it("only an exposed, isolated moku can defect, on 50%", () => {
		let went = 0;
		for (let seed = 1; seed <= 200; seed++) {
			const s = leaderless(seed);
			expect(s.owner["waialua"]).toBe(0);
			expect(s.owner["koolauloa"]).toBe(0);
			if (s.owner["kona-oahu"] === 1) {
				went++;
				expect(unitsInMoku(s, "kona-oahu").every((u) => u.owner === 1)).toBe(true);
			}
		}
		expect(went).toBeGreaterThan(70);
		expect(went).toBeLessThan(130);
	});

	it("is checked once on the board as it stands, so one defection can't expose the next moku", () => {
		// koolaupoko borders kona-oahu: if kona-oahu defects, koolaupoko would then border Pat,
		// but it was protected (by kona-oahu) when the check was made
		for (let seed = 1; seed <= 50; seed++) {
			let s = game();
			s.rng.state = seed;
			delete s.units[aliiOf(s, 0)!.id];
			s.owner["kona-oahu"] = 0;
			s.owner["koolaupoko"] = 0;
			addUnit(s, "pololu", 0, { at: "moku", moku: "kona-oahu" });
			addUnit(s, "pololu", 0, { at: "moku", moku: "koolaupoko" });
			ev(s, 0, "alii-lost", 1, { by: 1 });
			leaderlessDefections(s);
			expect(s.owner["koolaupoko"]).toBe(0);
			expect(s.owner["kona-oahu"]).toBe(0);
		}
	});

	it("doesn't happen while someone could take over", () => {
		for (let seed = 1; seed <= 30; seed++) {
			const s = leaderlessWith(seed, true);
			expect(s.owner["kona-oahu"]).toBe(0);
		}
	});

	it("a leaderless player plays on", () => {
		const s = toHiring(leaderless(1));
		expect(aliiOf(s, 0)).toBeUndefined();
		expect(s.players[0].eliminated).toBe(false);
		expect(pendingHiringPlayers(s)).toContain(0);
	});

});

describe("income, hiring and placement", () => {
	it("income is 3 a moku, 1 for Niʻihau and Kahoʻolawe, plus the level bonus", () => {
		let s = game();
		s.owner["niihau"] = 0;
		s = toHiring(s);
		expect(s.makahiki!.reports[0].income).toEqual({ moku: 7, level: 1, drop: 0, total: 8 });
		expect(s.players[0].puaa).toBe(8);
	});

	it("puaʻa must be spent exactly", () => {
		const s = toHiring(game()); // Kalani: 7 puaʻa
		const base = { units: [{ moku: "waialua", type: "pololu" as const }, { moku: "koolauloa", type: "pololu" as const }], waa: [] };
		expect(validateHiring(s, 0, { hire: { pololu: 2 }, ...base }).join()).toContain("3 puaʻa left to spend");
		const ok: HiringOrder = { hire: { pololu: 2, pikoi: 1 }, units: [...base.units, { moku: "waialua", type: "pikoi" }], waa: [] };
		expect(validateHiring(s, 0, ok)).toEqual([]);
	});

	it("spreads new units: one per moku before any gets a second", () => {
		const s = toHiring(game()); // 7 puaʻa
		const bad: HiringOrder = { hire: { pololu: 2, pikoi: 1 }, units: [{ moku: "waialua", type: "pololu" }, { moku: "waialua", type: "pololu" }, { moku: "waialua", type: "pikoi" }], waa: [] };
		expect(validateHiring(s, 0, bad).join()).toContain("spread them out");
	});

	it("puts out a player with no units, whose moku become unclaimed and whose waʻa are removed", () => {
		const s = createGame(["Kalani", "Pat", "Dennis"], 1);
		s.round = 4;
		s.phase = { name: "makahiki", step: "consolidation", submitted: {} };
		s.turnOrder = [0, 1, 2];
		for (const [m, p] of [["waialua", 0], ["ewa", 1], ["hana", 2], ["hilo", 2]] as const) s.owner[m] = p;
		addUnit(s, "alii", 0, { at: "moku", moku: "waialua" });
		const w = addWaa(s, "waa", 1, { state: "sea", sea: "o2" }); // Pat's last unit is at sea: still in
		addUnit(s, "pololu", 1, { at: "waa", waa: w.id });
		const left = addWaa(s, "waa", 2, { state: "beached", moku: "hana", sea: "m3" }); // Dennis has moku, a waʻa and a training ground, but no one
		s.players[2].trainingGround = "hilo";
		const t = toHiring(s);
		expect(t.players.map((p) => p.eliminated)).toEqual([false, false, true]);
		expect([t.owner.hana, t.owner.hilo, t.waa[left.id], t.players[2].trainingGround]).toEqual([null, null, undefined, null]);
		expect(t.owner.ewa).toBe(1);
		expect(Object.values(t.units).some((u) => u.owner === 2)).toBe(false); // no lua trained
		expect(t.turnOrder).not.toContain(2);
		expect(t.phase.name === "makahiki" && t.phase.step === "hiring" && 2 in t.phase.grants).toBe(false);
	});

	it("leaves no moku without a new unit while another has two", () => {
		const s = game();
		s.owner["waianae"] = 0; // three moku, so four units go two, one and one
		const t = toHiring(s);
		const mine = mokuOwnedBy(t, 0);
		expect(mine).toHaveLength(3);
		t.players[0].puaa = 8;
		const order = (...counts: number[]): HiringOrder => ({ hire: { pololu: 4 }, units: counts.flatMap((n, i) => Array.from({ length: n }, () => ({ moku: mine[i], type: "pololu" as const }))), waa: [] });
		expect(validateHiring(t, 0, order(2, 2, 0)).join()).toContain("spread them out");
		expect(validateHiring(t, 0, order(1, 2, 1))).toEqual([]);
		// while placing: the second unit can go to any one moku, but then the others must have theirs
		const room = (...counts: number[]) => [...placementRoom(t, 0, 4, order(...counts).units).values()];
		expect(room(0, 0, 0)).toEqual([2, 2, 2]);
		expect(room(2, 0, 0)).toEqual([0, 1, 1]);
		expect(room(2, 1, 0)).toEqual([0, 0, 1]);
		expect(room(1, 1, 1)).toEqual([1, 1, 1]);
		expect(room(2, 1, 1)).toEqual([0, 0, 0]);
	});

	it("places waʻa on a beach of the player's own moku", () => {
		const s = toHiring(game()); // 7: waʻa 3 + koa 4
		const o: HiringOrder = { hire: { waa: 1, koa: 1 }, units: [{ moku: "waialua", type: "koa" }], waa: [{ moku: "ewa", sea: "o2", type: "waa" }] };
		expect(validateHiring(s, 0, o).join()).toContain("don't hold");
		const beach = MOKU.find((m) => m.id === "waialua")!.beaches[0].sea;
		expect(validateHiring(s, 0, { ...o, waa: [{ moku: "waialua", sea: beach, type: "waa" }] })).toEqual([]);
	});

	it("a single puaʻa can't be spent: the aliʻi eats the pig", () => {
		let s = game();
		s.owner["waialua"] = null;
		s.owner["koolauloa"] = null;
		s.owner["niihau"] = 0; // 1 puaʻa, and the level bonus is lost to a drop
		s.players[0].mana = 2;
		ev(s, 0, "free-attack-by-alii"); // −1: level 1 (+1), drop 1 (−1)
		s = toHiring(s);
		expect(s.makahiki!.reports[0].ateThePig).toBe(true);
		expect(s.players[0].puaa).toBe(0);
		expect(s.log.some((l) => l.text.includes("eats the pig"))).toBe(true);
	});

	it("a training ground is placed, trains its first lua the next round, and is destroyed if taken", () => {
		let s = game();
		s.players[0].mana = 6;
		s.players[0].manaPeak = 6;
		ev(s, 0, "enemy-fled-from-alii"); // → 7
		s = toHiring(s);
		expect(grants(s, 0)?.trainingGround).toBe(true);
		const o = randomHiringOrder(s, 0, { state: 1 });
		o.trainingGround = "koolauloa";
		s = hire(s, 0, o);
		s = hireAllRandom(s);
		expect(s.players[0].trainingGround).toBe("koolauloa");
		const lua = () => Object.values(s.units).filter((u) => u.type === "lua" && u.owner === 0).length;
		expect(lua()).toBe(0);
		s.phase = { name: "makahiki", step: "consolidation", submitted: {} };
		s = toHiring(s);
		expect(lua()).toBe(1);
		expect(unitsInMoku(s, "koolauloa").some((u) => u.type === "lua")).toBe(true);
		// Pat marches in: the ground is destroyed
		s = hireAllRandom(s);
		for (const u of unitsInMoku(s, "koolauloa")) delete s.units[u.id];
		for (const u of unitsInMoku(s, "koolaupoko")) delete s.units[u.id];
		const p = addUnit(s, "koa", 1, { at: "moku", moku: "koolaupoko" });
		s.owner["koolaupoko"] = 1;
		let r = submitKauwela(s, 0, emptyOrders());
		if (!r.ok) throw new Error(r.error);
		r = submitKauwela(r.value, 1, { waa: {}, land: [{ units: [p.id], path: ["koolauloa"] }] });
		if (!r.ok) throw new Error(r.error);
		expect(r.value.owner["koolauloa"]).toBe(1);
		expect(r.value.players[0].trainingGround).toBeNull();
		expect(r.value.players[0].trainingGroundLost).toBe(true);
	});
});

describe("victory", () => {
	it("is won by holding 24 of the 31 moku at the end of Makahiki", () => {
		let s = game();
		for (const m of MOKU.filter((m) => s.owner[m.id] !== 1).slice(0, 24)) s.owner[m.id] = 0;
		s = toHiring(s);
		expect(s.phase).toEqual({ name: "over", winner: 0 });
	});

	it("isn't won with 23 moku, and Niʻihau and Kahoʻolawe count towards the 24", () => {
		const others = (s: GameState) => MOKU.filter((m) => s.owner[m.id] !== 1 && m.id !== "niihau" && m.id !== "kahoolawe");
		let s = game();
		for (const m of others(s).slice(0, 23)) s.owner[m.id] = 0;
		s = toHiring(s);
		expect(s.phase.name).not.toBe("over");
		s = game();
		for (const m of others(s).slice(0, 22)) s.owner[m.id] = 0;
		s.owner["niihau"] = 0;
		s.owner["kahoolawe"] = 0;
		s = toHiring(s);
		expect(s.phase).toEqual({ name: "over", winner: 0 });
	});

	it("is won by the last player left", () => {
		let s = game();
		for (const u of Object.values(s.units)) if (u.owner === 1) delete s.units[u.id];
		s.owner["ewa"] = null;
		s.owner["waianae"] = null;
		s = toHiring(s);
		expect(s.players[1].eliminated).toBe(true);
		expect(s.phase).toEqual({ name: "over", winner: 0 });
	});
});

describe("hiring flow", () => {
	it("players with nothing to do are skipped; the round ends when the rest submit", () => {
		let s = game();
		s = toHiring(s);
		expect(pendingHiringPlayers(s)).toEqual([0, 1]);
		s = hire(s, 0, randomHiringOrder(s, 0, { state: 1 }));
		expect(s.phase.name).toBe("makahiki");
		s = hire(s, 1, randomHiringOrder(s, 1, { state: 1 }));
		expect(s.phase.name).toBe("kauwela");
		expect(s.round).toBe(3);
		expect(s.replay?.title).toBe("Makahiki placement");
		expect(Object.values(s.units).filter((u) => u.owner === 0).length).toBeGreaterThan(1);
		expect(s.players[0].puaa).toBe(0);
	});

	it("an empty order is refused while there are puaʻa to spend", () => {
		const s = toHiring(game());
		expect(validateHiring(s, 0, emptyHiring()).join()).toContain("left to spend");
	});
});
