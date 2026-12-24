// Random legal orders for every player, many games: resolution must never throw, and the
// board must stay consistent afterwards.
import { describe, expect, it } from "vitest";
import { isPlanet, landNeighbours, MOKU, hasBeach, seaNeighbours } from "../src/engine/board";
import { emptyOrders, previewOrders, submitKauwela } from "../src/engine/kauwela";
import { randomHiringOrder, submitConsolidation, submitHiring } from "../src/engine/makahiki";
import { nextFloat, type Rng } from "../src/engine/rng";
import { newGame, randomSetupOrder, submitSetup } from "../src/engine/setup";
import { unitsInMoku, unitsOnWaa } from "../src/engine/state";
import type { GameState, KauwelaOrders, PlayerId, WaaAction } from "../src/engine/types";

const pick = <T>(rng: Rng, xs: T[]): T => xs[Math.floor(nextFloat(rng) * xs.length)];

function randomOrders(s: GameState, pid: PlayerId, rng: Rng): KauwelaOrders {
	const o = emptyOrders();
	const used = new Set<string>();
	// waʻa: a random chain
	for (const w of Object.values(s.waa).filter((w) => w.owner === pid)) {
		const actions: WaaAction[] = [];
		let pos = structuredClone(w.position);
		for (let k = 0; k < 6; k++) {
			const trial = [...actions];
			const r = nextFloat(rng);
			if (pos.state === "beached") {
				if (r < 0.4) {
					const here = unitsInMoku(s, pos.moku).filter((u) => u.owner === pid && !used.has(u.id)).slice(0, 4);
					if (here.length) trial.push({ type: "embark", moku: pos.moku, units: here.map((u) => u.id) });
				} else trial.push({ type: "launch" });
			} else {
				if (r < 0.5) trial.push({ type: "move", to: pick(rng, seaNeighbours(pos.sea, isPlanet(s))) });
				else {
					const shores = MOKU.filter((m) => hasBeach(m.id, pos.state === "sea" ? pos.sea : "")).map((m) => m.id);
					if (!shores.length) continue;
					const m = pick(rng, shores);
					if (r < 0.75) {
						const aboard = unitsOnWaa(previewOrders(s, pid, { ...o, waa: { ...o.waa, [w.id]: actions } }).state, w.id);
						if (aboard.length) trial.push({ type: "land", moku: m, units: aboard.map((u) => u.id) });
					} else trial.push({ type: "beach", moku: m });
				}
			}
			if (trial.length === actions.length) continue;
			const p = previewOrders(s, pid, { ...o, waa: { ...o.waa, [w.id]: trial } });
			if (p.errors.length) continue;
			actions.splice(0, actions.length, ...trial);
			const nw = p.state.waa[w.id];
			if (!nw) break;
			pos = nw.position;
		}
		if (actions.length) {
			o.waa[w.id] = actions;
			for (const a of actions) if (a.type === "embark") a.units.forEach((id) => used.add(id));
		}
	}
	// land moves from random owned moku
	for (const m of MOKU) {
		const mine = unitsInMoku(s, m.id).filter((u) => u.owner === pid && !used.has(u.id));
		if (!mine.length || nextFloat(rng) < 0.4) continue;
		const group = mine.filter(() => nextFloat(rng) < 0.7);
		if (!group.length || !landNeighbours(m.id).length) continue;
		const trial = { ...o, land: [...o.land, { units: group.map((u) => u.id), path: [pick(rng, landNeighbours(m.id))] }] };
		if (previewOrders(s, pid, trial).errors.length) continue;
		o.land = trial.land;
		group.forEach((u) => used.add(u.id));
	}
	return o;
}

function check(s: GameState) {
	for (const p of s.players) {
		if (p.eliminated) continue;
		const units = Object.values(s.units).filter((u) => u.owner === p.id);
		expect(units.filter((u) => u.type === "alii").length, `${p.name} has more than one aliʻi`).toBeLessThanOrEqual(1);
		if (p.trainingGround) expect(s.owner[p.trainingGround], "training ground in a moku they don't hold").toBe(p.id);
	}
	for (const u of Object.values(s.units)) {
		if (u.location.at === "waa") {
			expect(s.waa[u.location.waa], `unit ${u.id} on missing waʻa`).toBeDefined();
			expect(s.waa[u.location.waa].position.state, `unit ${u.id} aboard a beached waʻa`).toBe("sea");
		}
	}
	for (const m of MOKU) {
		const owners = new Set(unitsInMoku(s, m.id).map((u) => u.owner));
		expect(owners.size, `two players' units in ${m.id}`).toBeLessThanOrEqual(1);
	}
}

describe("fuzz: random rounds never break", () => {
	it("resolves 200 random games of up to 6 rounds", { timeout: 900_000 }, () => {
		for (let g = 0; g < 200; g++) {
			const rng = { state: 1000 + g };
			const players = 2 + (g % 6);
			let s = newGame(["A", "B", "C", "D", "E", "F", "G"].slice(0, players), 5000 + g);
			for (const p of s.players) {
				const r = submitSetup(s, p.id, randomSetupOrder(s, p.id, rng));
				if (!r.ok) throw new Error(r.error);
				s = r.value;
			}
			for (let round = 0; round < 6 && s.phase.name !== "over"; round++) {
				for (const pid of s.turnOrder) {
					const orders = randomOrders(s, pid, rng);
					let r;
					try {
						r = submitKauwela(s, pid, orders);
					} catch (e) {
						throw new Error(`game ${g} round ${s.round} player ${pid}: ${(e as Error).stack}`);
					}
					if (!r.ok) throw new Error(`game ${g}: ${r.error}`);
					s = r.value;
				}
				check(s);
				for (const pid of s.turnOrder) {
					const r = submitConsolidation(s, pid, emptyOrders());
					if (!r.ok) throw new Error(r.error);
					s = r.value;
				}
				check(s);
				if (s.phase.name === "over") break;
				for (const pid of s.turnOrder) {
					if (s.phase.name !== "makahiki" || s.phase.step !== "hiring" || pid in s.phase.submitted) continue;
					const r = submitHiring(s, pid, randomHiringOrder(s, pid, rng));
					if (!r.ok) throw new Error(`game ${g} round ${s.round} hiring ${pid}: ${r.error}`);
					s = r.value;
				}
				check(s);
				expect(s.phase.name).toBe("kauwela");
			}
		}
	});
});
