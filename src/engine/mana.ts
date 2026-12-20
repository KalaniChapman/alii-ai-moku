// Aliʻi succession, and the Makahiki reckoning of mana and income (4.2 rules "Mana System"
// and "Special Rules", with the decisions of 10 Dec 2026).
//
// End of the Kauwela, once every order has played out (news travels slowly):
//   A player whose aliʻi was killed in battle this round, and who has no unit able to take
//   over (lua, maʻa or koa), may lose moku to the killer: each of their moku
//   that borders the killer's forces on land, and no other moku of theirs, joins the killer
//   on 50% (checked once, all at the same time). The rest stay loyal.
//
// The Makahiki reckoning (after consolidation):
//   1. Each player's mana change for the round is totalled from what happened.
//   2. A net drop applies one row of the drop table (desertion, assassination, ...).
//   3. Levels reached for the first time bring their gifts (not in a round the aliʻi died:
//      the successor starts afresh).
//   4. Lua training grounds train a lua (not in the round they were placed).
//   5. Income: the moku held, plus the level bonus, minus the drop penalty. The round's
//      mana counts for income even when the aliʻi has died.
//   6. A player without an aliʻi who has units able to take over chooses one of them, any
//      one, anywhere, with their hiring, or waits a round (once) while the new aliʻi trains.
//      The successor takes command at the end of the Makahiki, and the player's mana starts
//      again at 0 with them, earning the level gifts afresh.

import { landNeighbours, MAJOR_ISLANDS, MOKU, moku, type RegionId } from "./board";
import { nextFloat } from "./rng";
import {
	DEFECT_CHANCE, MANA_DROPS, MANA_FOR, MANA_LEVELS, PROMOTABLE, TRAINING_GROUND_LEVEL,
	UNIT_STATS, type UnitType,
} from "./rules";
import { addUnit, aliiOf, log, setOwner, unitsInMoku, unitsOf, unitsOnWaa } from "./state";
import type { GameState, Grant, ManaLine, ManaReport, PlayerId, Promotion, Unit } from "./types";

// ---------- leadership ----------

// Where a unit is, as a key for grouping troop concentrations
function placeOf(u: Unit): string {
	return u.location.at === "moku" ? `m:${u.location.moku}` : `w:${u.location.waa}`;
}

function placeName(state: GameState, u: Unit): string {
	if (u.location.at === "moku") return moku(u.location.moku).name;
	const w = state.waa[u.location.waa];
	return w ? `the waʻa ${w.name}` : "a waʻa";
}

const RANK: Partial<Record<UnitType, number>> = Object.fromEntries(PROMOTABLE.map((t, i) => [t, i]));

// Every unit that could become aliʻi (lua, maʻa, koa), anywhere: the player
// chooses. Listed best rank first, then biggest force. Empty if no one can take over.
export function promotionCandidates(state: GameState, pid: PlayerId): Unit[] {
	const mine = unitsOf(state, pid);
	const size = new Map<string, number>();
	for (const u of mine) size.set(placeOf(u), (size.get(placeOf(u)) ?? 0) + 1);
	return mine
		.filter((u) => RANK[u.type] !== undefined)
		.sort((a, b) => RANK[a.type]! - RANK[b.type]! || size.get(placeOf(b))! - size.get(placeOf(a))! || a.id.localeCompare(b.id, undefined, { numeric: true }));
}

// The successor takes command; the player's mana starts again at 0 with them
export function promoteUnit(state: GameState, heir: Unit, step?: string): void {
	const p = state.players[heir.owner];
	const was = UNIT_STATS[heir.type].name;
	heir.type = "alii";
	log(state, `${p.name}'s ${was} in ${placeName(state, heir)} becomes their new aliʻi`, step);
	if (p.mana !== 0) log(state, `${p.name}'s mana starts again at 0 under the new aliʻi`, step);
	p.mana = 0;
	p.manaPeak = 0;
	p.promotionDeferred = undefined;
}

export function describeCandidate(state: GameState, u: Unit): string {
	const force = unitsOf(state, u.owner).filter((x) => placeOf(x) === placeOf(u)).length;
	return `${UNIT_STATS[u.type].name} in ${placeName(state, u)} (force of ${force})`;
}

// A leaderless player's moku may go over to the player who killed their last aliʻi
function defections(state: GameState, pid: PlayerId, killer: PlayerId | undefined, step?: string): void {
	const name = state.players[pid].name;
	if (killer === undefined || killer === pid || state.players[killer].eliminated) {
		log(state, `${name} has no one to lead them; their troops stay loyal`, step);
		return;
	}
	const killerName = state.players[killer].name;
	const theirs = (m: RegionId, p: PlayerId) => unitsInMoku(state, m).some((u) => u.owner === p);
	// decide every moku on the board as it stands, then apply, so one defection can't cause another
	const held = MOKU.filter((m) => theirs(m.id, pid)).map((m) => m.id);
	const exposed = held.filter((m) => {
		const n = landNeighbours(m);
		return n.some((x) => theirs(x, killer)) && !n.some((x) => theirs(x, pid));
	});
	const going = exposed.filter(() => nextFloat(state.rng) < DEFECT_CHANCE);
	log(state, `${name} has no one left to lead them.`, step);
	for (const m of going) {
		for (const u of unitsInMoku(state, m)) u.owner = killer;
		// waʻa beached there go with them, and anyone aboard
		for (const w of Object.values(state.waa)) {
			if (w.owner !== pid || w.position.state !== "beached" || w.position.moku !== m) continue;
			w.owner = killer;
			for (const u of unitsOnWaa(state, w.id)) u.owner = killer;
		}
		log(state, `The troops in ${moku(m).name} go over to ${killerName}`, step);
		setOwner(state, m, killer);
	}
	const stay = exposed.length - going.length;
	if (stay) log(state, `${stay === 1 ? "One moku facing" : `${stay} moku facing`} ${killerName} stand${stay === 1 ? "s" : ""} firm`, step);
	if (!exposed.length) log(state, `None of their moku stands alone against ${killerName}; their troops stay loyal`, step);
}

// A player with no units left, ashore or afloat, is out of the game. Their makaʻāinana have
// no one to hold out for: the moku they kept become unclaimed, and their waʻa are given up.
function checkEliminated(state: GameState, step?: string): void {
	for (const p of state.players) {
		if (p.eliminated || unitsOf(state, p.id).length) continue;
		p.eliminated = true;
		p.trainingGround = null;
		state.turnOrder = state.turnOrder.filter((id) => id !== p.id);
		log(state, `${p.name} has no units left and is out of the game`, step);
		const held = MOKU.filter((m) => state.owner[m.id] === p.id);
		for (const m of held) setOwner(state, m.id, null);
		if (held.length) log(state, `${p.name}'s moku are unclaimed again: ${held.map((m) => m.name).join("; ")}`, step);
		for (const w of Object.values(state.waa)) if (w.owner === p.id) delete state.waa[w.id];
	}
}

// End of the Kauwela: a player whose aliʻi died in battle this round, and who has no one
// able to take over, may see their exposed moku go over to the killer
export function leaderlessDefections(state: GameState, step?: string): void {
	for (const p of state.players) {
		if (p.eliminated || aliiOf(state, p.id) || promotionCandidates(state, p.id).length) continue;
		const deaths = (state.events ?? []).filter((e) => e.round === state.round && e.player === p.id && e.kind === "alii-lost");
		if (deaths.length) defections(state, p.id, deaths[deaths.length - 1].by, step); // otherwise leaderless from an earlier round
	}
}

// ---------- mana ----------

const levelOf = (mana: number) => Math.min(10, mana);

// Mana change for the round, line by line
export function manaLines(state: GameState, pid: PlayerId): ManaLine[] {
	const ev = (state.events ?? []).filter((e) => e.round === state.round && e.player === pid);
	const count = (k: string) => ev.filter((e) => e.kind === k).length;
	const weight = (k: string) => ev.filter((e) => e.kind === k).reduce((s, e) => s + (e.weight ?? 1), 0);
	const lines: ManaLine[] = [];
	const add = (label: string, change: number) => {
		if (change) lines.push({ label, change });
	};
	for (const island of MAJOR_ISLANDS) {
		const all = MOKU.filter((m) => m.island === island);
		if (all.every((m) => state.owner[m.id] === pid)) add(`All of ${island} held`, MANA_FOR.majorIsland);
	}
	const won = count("battle-won");
	const lost = count("battle-lost");
	const net = won - lost;
	const bm = Math.sign(net) * Math.floor(Math.abs(net) / MANA_FOR.battlesPer);
	add(`Battles: ${won} won, ${lost} lost`, bm);
	const wc = weight("waa-captured");
	const wl = weight("waa-lost");
	const wnet = wc - wl;
	add(`Waʻa: ${wc} captured, ${wl} lost (a peleleu counts as 2)`, Math.sign(wnet) * Math.floor(Math.abs(wnet) / MANA_FOR.waaPer));
	const n = (k: string, label: string, per: number) => {
		const c = count(k);
		if (c) add(c > 1 ? `${label} (×${c})` : label, c * per);
	};
	// (enemy-fled-from-alii and alii-retreated: only in older saved games)
	n("enemy-fled-from-alii", "An enemy broke off an attack on your aliʻi and fled", MANA_FOR.enemyFled);
	n("alii-killed", "You killed an enemy aliʻi", MANA_FOR.aliiKilled);
	n("free-attack-by-alii", "Your aliʻi took the free attack on a landing", MANA_FOR.freeAttackByAlii);
	n("alii-retreated", "Your aliʻi retreated from a battle", MANA_FOR.aliiRetreated);
	n("alii-lost", "Your aliʻi was killed in battle", MANA_FOR.aliiLost);
	n("duel-declined", "You declined single combat, though stronger", MANA_FOR.duelDeclined);
	const dis = weight("duel-dishonoured");
	if (count("duel-dishonoured")) add("You dishonoured a lost single combat", -dis);
	return lines;
}

// Pick n of a player's units at random (not the aliʻi), for desertion
function deserters(state: GameState, pid: PlayerId, n: number): Unit[] {
	const pool = unitsOf(state, pid).filter((u) => u.type !== "alii");
	const out: Unit[] = [];
	while (out.length < n && pool.length) out.push(pool.splice(Math.floor(nextFloat(state.rng) * pool.length), 1)[0]);
	return out;
}

function remove(state: GameState, units: Unit[]): void {
	for (const u of units) delete state.units[u.id];
}

function tally(units: { type: UnitType }[]): string {
	const counts = new Map<string, number>();
	for (const u of units) counts.set(UNIT_STATS[u.type].name, (counts.get(UNIT_STATS[u.type].name) ?? 0) + 1);
	return [...counts].map(([n, c]) => `${n}${c > 1 ? " ×" + c : ""}`).join(", ");
}

const emptyGrant = (): Grant => ({ units: [], waa: [], trainingGround: false });

// The Makahiki reckoning for every player. Returns what each player receives free to
// place, and for players without an aliʻi, who could take over and whether they may wait.
export function manaPhase(state: GameState, step = "Mana"): { grants: Record<PlayerId, Grant>; promotions: Record<PlayerId, Promotion> } {
	const grants: Record<PlayerId, Grant> = {};
	const reports: Record<PlayerId, ManaReport> = {};
	checkEliminated(state, step); // before any income, gifts or training
	for (const pid of state.turnOrder) {
		const p = state.players[pid];
		if (p.eliminated) continue;
		const g = (grants[pid] = emptyGrant());
		const lines = manaLines(state, pid);
		const change = lines.reduce((s, l) => s + l.change, 0);
		const before = p.mana;
		let after = before + change;
		const effects: string[] = [];
		let dropPuaa = 0;
		let aliiDied = (state.events ?? []).some((e) => e.round === state.round && e.player === pid && (e.kind === "alii-lost" || e.kind === "alii-lost-duel"));
		if (change !== 0) log(state, `${p.name}: mana ${before} → ${after} (${change > 0 ? "+" : ""}${change})`, step);

		// 2. a net drop: one row of the table
		if (change < 0) {
			const row = MANA_DROPS[Math.min(10, -change)];
			dropPuaa = row.puaa;
			effects.push(`−${row.puaa} puaʻa this round`);
			if (row.desert) {
				if (nextFloat(state.rng) < row.desert.chance) {
					const gone = deserters(state, pid, row.desert.units);
					if (gone.length) {
						effects.push(`Deserted: ${tally(gone)}`);
						log(state, `${p.name} loses mana: ${tally(gone)} desert${gone.length === 1 ? "s" : ""}`, step);
						remove(state, gone);
					}
				} else effects.push(`No one deserted (${Math.round(row.desert.chance * 100)}% chance)`);
			}
			if (row.dismantleTrainingGround && p.trainingGround) {
				log(state, `${p.name}'s lua stop training: the training ground in ${moku(p.trainingGround).name} is dismantled`, step);
				effects.push("The lua training ground is dismantled");
				p.trainingGround = null;
				p.trainingGroundLost = true;
			}
			if (row.luaDesert) {
				const gone = unitsOf(state, pid).filter((u) => u.type === "lua");
				if (gone.length) {
					effects.push(`Deserted: ${tally(gone)}`);
					log(state, `${p.name}'s lua desert them`, step);
					remove(state, gone);
				}
			}
			if (row.assassination) {
				const alii = aliiOf(state, pid);
				if (alii && nextFloat(state.rng) < row.assassination) {
					const where = placeName(state, alii);
					delete state.units[alii.id];
					aliiDied = true;
					effects.push("The aliʻi is assassinated");
					log(state, `${p.name}'s aliʻi is assassinated in ${where}!`, step);
					// troops stay loyal after an assassination: there is no conqueror to go over to
					if (!promotionCandidates(state, pid).length) log(state, `${p.name} has no one to lead them; their troops stay loyal`, step);
				} else if (alii) effects.push(`The aliʻi survives (${Math.round(row.assassination * 100)}% assassination chance)`);
			}
		}

		// 3. first-time levels bring their gifts; not when the aliʻi has died (the successor starts afresh)
		if (aliiDied) {
			effects.push("The aliʻi is dead: whoever takes over starts again at mana 0");
		} else {
			const peak = p.manaPeak ?? Math.max(0, Math.min(10, before)); // earlier saves: assume gifts below the current level were had
			for (let lv = peak + 1; lv <= levelOf(after); lv++) {
				const gift = MANA_LEVELS[lv].gift;
				g.units.push(...gift.units);
				g.waa.push(...gift.waa);
				if (gift.trainingGround) g.trainingGround = true;
				const what = [tally(gift.units.map((type) => ({ type }))), gift.waa.map((t) => (t === "peleleu" ? "a waʻa peleleu" : "a waʻa")).join(", "), gift.trainingGround ? "a lua training ground" : ""].filter(Boolean).join(", ");
				if (what) {
					effects.push(`Level ${lv}: ${what}`);
					log(state, `${p.name} reaches mana ${lv}: ${what}`, step);
				}
			}
			p.manaPeak = Math.max(peak, levelOf(after));
			// lost to a drop or the enemy: climbing back past the level brings them again
			if (p.trainingGroundLost && !p.trainingGround && !g.trainingGround && before < TRAINING_GROUND_LEVEL && after >= TRAINING_GROUND_LEVEL) {
				g.trainingGround = true;
				effects.push("Back to level 7: the lua return to train");
				log(state, `${p.name} regains mana 7: the lua return to train`, step);
			}
		}
		if (g.trainingGround) p.trainingGroundLost = false;
		p.mana = after;

		// 4. the training ground trains a lua (it was placed in an earlier Makahiki, after its mana phase)
		if (p.trainingGround) {
			addUnit(state, "lua", pid, { at: "moku", moku: p.trainingGround });
			effects.push(`A lua is trained in ${moku(p.trainingGround).name}`);
			log(state, `${p.name}: a lua finishes training in ${moku(p.trainingGround).name}`, step);
		}

		// 5. income
		const fromMoku = MOKU.filter((m) => state.owner[m.id] === pid).reduce((s, m) => s + m.income, 0);
		const level = after >= 1 ? MANA_LEVELS[levelOf(after)].puaa : 0;
		const total = Math.max(0, fromMoku + level - dropPuaa);
		p.puaa = total;
		reports[pid] = { before, change, after, lines, effects, income: { moku: fromMoku, level, drop: dropPuaa, total }, ...(aliiDied ? { newAlii: true } : {}) };
	}
	checkEliminated(state, step); // the last of a player's units may have deserted
	// 6. who could take over, for those without an aliʻi (chosen with the hiring; promoted at the end of the Makahiki)
	const promotions: Record<PlayerId, Promotion> = {};
	for (const pid of state.turnOrder) {
		if (aliiOf(state, pid)) continue;
		const c = promotionCandidates(state, pid);
		if (!c.length) continue;
		const p = state.players[pid];
		// waiting is allowed for one round only
		const canDefer = p.promotionDeferred !== state.round - 1;
		promotions[pid] = { units: c.map((u) => u.id), canDefer };
		log(state, `${p.name} has no aliʻi: they choose a successor${canDefer ? ", or wait a round" : " (they waited last round, so must choose now)"}`, step);
		if (reports[pid]) reports[pid].promotion = promotions[pid];
	}
	state.makahiki = { round: state.round, reports };
	return { grants, promotions };
}
