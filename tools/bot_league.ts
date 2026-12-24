// Plays computer players against each other, to tune them and to check that a change really
// helps. Each table seats the entrants in turn, so no one gains from going first.
//
//	npx esbuild tools/bot_league.ts --bundle --platform=node --format=esm --outfile=/tmp/league.mjs
//	node /tmp/league.mjs games=40 players=4 a=new b=simple
//	node /tmp/league.mjs a=new b=new,fear:0.3,koa:0.6      (the same bot with other settings)
import { landNeighbours, MOKU } from "../src/engine/board";
import { botConsolidation, botDraft, botHiring, botKauwela, botSetup } from "../src/engine/bot";
import { pendingPlayers, submitOrder, type AnyOrder } from "../src/engine/online";
import { emptyOrders } from "../src/engine/kauwela";
import { randomHiringOrder } from "../src/engine/makahiki";
import { newGame } from "../src/engine/setup";
import { aliiOf, mokuOwnedBy } from "../src/engine/state";
import { strategistConsolidation, strategistHiring, strategistKauwela, TEMPER, type Temper } from "../src/engine/strategist";
import type { GameState, KauwelaOrders, PlayerId } from "../src/engine/types";

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.split("=") as [string, string]));
const games = Number(args.games ?? 40);
const players = Number(args.players ?? 4);
const rounds = Number(args.rounds ?? 25);
const entrant = (spec: string) => {
	const [kind, ...sets] = spec.split(",");
	const t: Temper = { ...TEMPER };
	for (const x of sets) {
		const [k, v] = x.split(":");
		(t as unknown as Record<string, unknown>)[k] = v === "true" ? true : v === "false" ? false : Number(v);
	}
	return { spec, kind, t };
};
const side = [entrant(args.a ?? "new"), entrant(args.b ?? "simple")];
const time: Record<string, number[]> = {};
const bad: string[] = [];

function order(s: GameState, p: PlayerId, e: (typeof side)[0], rng: { state: number }): AnyOrder {
	const simple = e.kind === "simple";
	if (s.phase.name === "draft") return botDraft(s, rng);
	if (s.phase.name === "setup") return botSetup(s, p, rng);
	if (s.phase.name === "makahiki") {
		if (s.phase.step === "consolidation") return simple ? botConsolidation(s, p) : strategistConsolidation(s, p, e.t);
		return simple ? botHiring(s, p, rng) : strategistHiring(s, p, rng, e.t);
	}
	return simple ? botKauwela(s, p) : strategistKauwela(s, p, e.t);
}

const tally = side.map(() => ({ seats: 0, wins: 0, moku: 0, out: 0, sailed: 0, landings: 0, aliiLost: 0, scuttled: 0, lonely: 0, waaLost: 0, idle: 0, troops: 0 }));
let finished = 0;
let kahiki = 0; // waʻa sent through Kaʻapuni Honua Channel (Planet Hawaiʻi)
let length = 0;
for (let g = 0; g < games; g++) {
	// half the seats each, swapped every other game with the same deal
	const seat = (p: number) => (p + g) % 2;
	let s = newGame(["A", "B", "C", "D", "E", "F", "G"].slice(0, players), 1000 + (g >> 1), { deal: "random", placement: "players", ...(args.planet ? { planet: true } : {}) });
	const rng = { state: g * 7919 + 1 };
	while (s.phase.name !== "over" && s.round <= rounds) {
		const p = pendingPlayers(s)[0];
		const e = side[seat(p)];
		const key = `${e.spec} ${s.phase.name === "makahiki" ? s.phase.step : s.phase.name}`;
		const t0 = performance.now();
		const o = order(s, p, e, rng);
		(time[key] ??= []).push(performance.now() - t0);
		if (s.phase.name === "kauwela") {
			// how often the aliʻi goes to sea, and how many landings it makes
			const alii = aliiOf(s, p)?.id;
			for (const acts of Object.values((o as KauwelaOrders).waa)) {
				if (acts.some((x) => x.type === "move" && x.to === "kaapuni-honua")) kahiki++;
				if (!acts.some((x) => x.type === "embark" && x.units.includes(alii ?? ""))) continue;
				tally[seat(p)].sailed++;
				tally[seat(p)].landings += acts.filter((x) => x.type === "beach").length;
			}
		}
		if (s.phase.name === "kauwela" || (s.phase.name === "makahiki" && s.phase.step === "consolidation")) for (const acts of Object.values((o as KauwelaOrders).waa ?? {})) if (acts.some((x) => x.type === "scuttle")) tally[seat(p)].scuttled++;
		if (s.phase.name === "kauwela") {
			// troops on land of theirs with no border, past one a moku: doing nothing
			const owned = new Set(MOKU.filter((m) => s.owner[m.id] === p).map((m) => m.id));
			const behind = (m: string) => owned.has(m) && !landNeighbours(m).some((n) => !owned.has(n));
			const seen = new Set<string>();
			for (const u of Object.values(s.units)) {
				if (u.owner !== p || u.location.at !== "moku") continue;
				tally[seat(p)].troops++;
				if (!behind(u.location.moku)) continue;
				// a whole piece of land with no border: everything past one a moku is idle
				if (seen.has(u.location.moku)) tally[seat(p)].idle++;
				else seen.add(u.location.moku);
			}
		}
		const r = submitOrder(s, p, o);
		if (r.ok) {
			const was = s;
			s = r.value;
			for (const w of Object.values(was.waa)) if (s.waa[w.id] && s.waa[w.id].owner !== w.owner) tally[seat(w.owner)].waaLost++;
			if (was.phase.name === "kauwela" && s.phase.name !== "kauwela") for (const pl of s.players) {
				const a = Object.values(s.units).find((u) => u.owner === pl.id && u.type === "alii");
				if (a && a.location.at === "moku") {
					const m = a.location.moku;
					if (Object.values(s.units).filter((u) => u.owner === pl.id && u.location.at === "moku" && u.location.moku === m).length - 1 < 2) tally[seat(pl.id)].lonely++;
				}
			}
		}
		else {
			bad.push(`game ${g} round ${s.round} ${key}: ${r.error}`);
			const f = submitOrder(s, p, s.phase.name === "makahiki" && s.phase.step === "hiring" ? randomHiringOrder(s, p, rng) : emptyOrders());
			if (!f.ok) throw new Error(f.error);
			s = f.value;
		}
	}
	if (s.phase.name === "over") finished++;
	length += s.round;
	if (args.say) console.log(`game ${g}: round ${s.round} ${s.phase.name} ${s.players.map((p) => `${side[seat(p.id)].kind} ${mokuOwnedBy(s, p.id).length}`).join(" | ")}`);
	for (const p of s.players) {
		const t = tally[seat(p.id)];
		t.seats++;
		t.moku += mokuOwnedBy(s, p.id).length;
		if (p.eliminated) t.out++;
		t.aliiLost += s.events?.filter((x) => x.player === p.id && x.kind.startsWith("alii-lost")).length ?? 0;
		if (s.phase.name === "over" && s.phase.winner === p.id) t.wins++;
	}
}
if (args.planet) console.log(`waʻa sent through Kaʻapuni Honua Channel: ${kahiki}`);
console.log(`${games} games of ${players}: ${finished} won within ${rounds} rounds, ${(length / games).toFixed(1)} rounds each`);
side.forEach((e, i) => console.log(`  ${e.spec.padEnd(34)} wins ${String(tally[i].wins).padStart(3)}  moku ${(tally[i].moku / tally[i].seats).toFixed(1)}  out ${tally[i].out}/${tally[i].seats}  aliʻi sailed ${tally[i].sailed} (${tally[i].landings} landings), fell ${tally[i].aliiLost}, aliʻi nearly alone ${tally[i].lonely}, waʻa scuttled ${tally[i].scuttled}, waʻa lost to capture ${tally[i].waaLost}, idle ${((100 * tally[i].idle) / Math.max(1, tally[i].troops)).toFixed(0)}% of troops`));
if (args.time) for (const [k, v] of Object.entries(time)) console.log(`  ${k.padEnd(40)} mean ${(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1)} ms  worst ${Math.max(...v).toFixed(0)} ms`);
if (bad.length) console.log(`${bad.length} illegal orders, e.g. ${bad.slice(0, 5).join("\n  ")}`);
