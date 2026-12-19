// The numbers in the rules page (public/rules.html) match the ones the game uses
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { aliiMoveCount, BASE_WAA_RANGE, WAA_ACTION_LIMIT, WAA_ACTIONS_PER_MOVE } from "../src/engine/kauwela";
import { aliiAttackCount, DEAL_CHART, DUEL_DAMAGE_NORMAL, DUEL_DAMAGE_SKILLED, MANA_DROPS, MANA_FOR, MANA_LEVELS, UNIT_STATS, VICTORY_MOKU, WAA_STATS, type UnitType, type WaaType } from "../src/engine/rules";

const html = readFileSync("public/rules.html", "utf8");
const text = (s: string) => s.replace(/<[^>]+>/g, "").replace(/−/g, "-").trim();
const cells = (row: string) => [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => text(m[1]));
const row = (attr: string, value: string | number) => cells(html.match(new RegExp(`<tr data-${attr}="${value}">([\\s\\S]*?)</tr>`))![1]);
const num = (s: string) => Number(s.match(/-?\d+/)?.[0]);

test("units and waʻa", () => {
	for (const [t, u] of Object.entries(UNIT_STATS) as [UnitType, (typeof UNIT_STATS)[UnitType]][]) {
		const [, name, cost, missile, melee, sea] = row("unit", t);
		expect(name.startsWith(u.name)).toBe(true);
		expect(cost).toBe(u.cost === null ? "not for hire" : String(u.cost));
		expect([missile === "–" ? null : num(missile), melee === "–" ? null : num(melee), num(sea)]).toEqual([u.missile, u.melee, u.naval]);
	}
	for (const [t, w] of Object.entries(WAA_STATS) as [WaaType, (typeof WAA_STATS)[WaaType]][]) expect(row("waa", t).slice(2).map(num)).toEqual([w.cost, w.capacity]);
});

test("the deal, the damage table and winning", () => {
	const rows = [...html.match(/<table id="deal-table">([\s\S]*?)<\/table>/)![1].matchAll(/<tr>([\s\S]*?)<\/tr>/g)].slice(1).map((m) => cells(m[1]).slice(1).map(Number));
	expect(rows).toEqual([Object.values(DEAL_CHART).map((d) => d.each), Object.values(DEAL_CHART).map((d) => d.empty)]);
	const dmg = [...html.match(/<table id="damage-table">([\s\S]*?)<\/table>/)![1].matchAll(/<tr>([\s\S]*?)<\/tr>/g)].slice(1).map((m) => cells(m[1]));
	const range = (table: number[], d: number) => [table.indexOf(d) + 1, table.lastIndexOf(d) + 1];
	for (const [d, a, b] of dmg) {
		const ends = (s: string) => { const [x, y] = s.split("–").map(Number); return [x, y ?? x]; };
		expect([ends(a), ends(b)]).toEqual([range(DUEL_DAMAGE_NORMAL, num(d)), range(DUEL_DAMAGE_SKILLED, num(d))]);
	}
	expect(html).toContain(`hold ${VICTORY_MOKU} of the 31 moku`);
});

test("the aliʻi's command", () => {
	for (const m of [2, 3, 5, 8, 10]) {
		const moves = aliiMoveCount(m);
		expect(row("mana", m).slice(1).map(Number)).toEqual([moves, aliiAttackCount(m), BASE_WAA_RANGE * moves, WAA_ACTION_LIMIT + WAA_ACTIONS_PER_MOVE * (moves - 1)]);
	}
});

test("mana", () => {
	for (const k of ["aliiKilled", "freeAttackByAlii", "duelDeclined", "aliiLost", "majorIsland"] as const) expect(num(row("event", k)[1])).toBe(MANA_FOR[k]);
	expect(row("event", "battlesPer")[1]).toContain(`every ${MANA_FOR.battlesPer} `);
	expect(row("event", "waaPer")[1]).toContain(`every ${MANA_FOR.waaPer} `);
	for (const [lv, l] of Object.entries(MANA_LEVELS)) {
		const [, puaa, gift, alii] = row("level", lv);
		expect(num(puaa)).toBe(l.puaa);
		const want = [...new Set(l.gift.units)].map((t) => UNIT_STATS[t].name.toLowerCase()).concat(l.gift.waa.map((w) => WAA_STATS[w].name.toLowerCase()), l.gift.trainingGround ? ["training ground"] : []);
		for (const w of want) expect(gift).toContain(w);
		expect(gift === "").toBe(want.length === 0);
		const n = Number(lv);
		const gains = aliiMoveCount(n) > aliiMoveCount(n - 1) ? "moves" : aliiAttackCount(n) > aliiAttackCount(n - 1) ? "attacks" : "";
		expect(alii.split(" ")[0]).toBe(gains);
	}
	for (const [k, d] of Object.entries(MANA_DROPS)) {
		const [, puaa, rest] = row("drop", k);
		expect(-num(puaa)).toBe(d.puaa);
		if (d.desert) expect(rest).toContain(`${Math.round(d.desert.chance * 100)}% chance that ${d.desert.units} unit`);
		if (d.assassination) expect(rest).toContain(`${Math.round(d.assassination * 100)}% chance that your aliʻi`);
	}
});
