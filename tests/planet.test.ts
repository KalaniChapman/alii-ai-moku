import { describe, expect, it } from "vitest";
import { WRAP, PLANET_LINKS, SEAS, isAdjacent, seaNeighbours } from "../src/engine/board";
import { emptyOrders, previewOrders, submitKauwela } from "../src/engine/kauwela";
import { addWaa, createGame } from "../src/engine/state";
import { newGame } from "../src/engine/setup";
import { strategistKauwela } from "../src/engine/strategist";
import type { GameState } from "../src/engine/types";

// Planet Hawaiʻi: Kaʻapuni Honua Channel joins K1, N1, H2 and H3, and only in games with the option on
function game(planet: boolean): GameState {
	const s = createGame(["Kalani", "Pat"], 1);
	s.round = 1;
	s.phase = { name: "kauwela", submitted: {} };
	s.turnOrder = [0, 1];
	if (planet) s.options = { deal: "random", placement: "players", hotseatPrivacy: false, planet: true };
	return s;
}

describe("Planet Hawaiʻi", () => {
	it("joins the four end zones through Kaʻapuni Honua Channel, and nothing else changes", () => {
		expect(seaNeighbours(WRAP, true).sort()).toEqual(["h2", "h3", "k1", "n1"]);
		expect(seaNeighbours(WRAP, false)).toEqual([]);
		for (const l of PLANET_LINKS) {
			expect(isAdjacent(l.zone, WRAP, true)).toBe(true);
			expect(isAdjacent(WRAP, l.zone, true)).toBe(true);
			expect(isAdjacent(l.zone, WRAP, false)).toBe(false);
		}
		expect(isAdjacent("k1", "h2", true)).toBe(false); // only by way of the channel
		for (const z of SEAS) if (z.id !== WRAP && !PLANET_LINKS.some((l) => l.zone === z.id)) expect(seaNeighbours(z.id, true)).toEqual(seaNeighbours(z.id, false));
		expect(SEAS.find((z) => z.id === WRAP)?.channel).toBe(true);
	});

	it("lets a waʻa sail from K1 through Kaʻapuni Honua Channel to H2, only on Planet Hawaiʻi", () => {
		for (const planet of [false, true]) {
			const s = game(planet);
			const w = addWaa(s, "waa", 0, { state: "sea", sea: "k1" });
			const orders = { ...emptyOrders(), waa: { [w.id]: [{ type: "move" as const, to: WRAP }, { type: "move" as const, to: "h2" }] } };
			expect(previewOrders(s, 0, orders).errors.length === 0).toBe(planet);
			if (!planet) continue;
			const r = submitKauwela(s, 0, orders);
			expect(r.ok).toBe(true);
		}
	});

	it("is fixed when the game is made", () => {
		expect(newGame(["A", "B"], 3, { planet: true }).options?.planet).toBe(true);
		expect(newGame(["A", "B"], 3).options?.planet).toBeFalsy();
	});

	it("the computer plays a whole Kauwela with it on", () => {
		const s = newGame(["A", "B", "C", "D"], 5, { placement: "random", planet: true });
		for (const p of s.players) expect(previewOrders(s, p.id, strategistKauwela(s, p.id)).errors).toEqual([]);
	});
});
