// Battles (4.2 rules, "Combat" and "Naval Combat").
//
// These functions only fight: they take two lists of units and the dice, and report who
// died and how it ended. Moving survivors, changing moku control and capturing waʻa are
// done by the caller (kauwela.ts).
//
// Land combat, each round:
//   Missile phase — ihe 8+, maʻa 7+, aliʻi 7+ (first round only), pīkoi trip on 8+.
//   Melee phase   — pololū 9+, koa 7+, aliʻi 6+, lua 6+ / 5+ / 4+ / 3+ by round.
//                   Tripped units don't attack this round; each pīkoi that tripped a unit
//                   tries to kill it on 5+. Tripped units that survive recover.
//   Hits within a phase are simultaneous; casualties come off before the next phase,
//   chosen by each player's casualty order.
// There is no retreating once a battle has begun (decided 15 Dec): a land battle goes on
// until one side is gone. (Defenders may still withdraw ahead of a landing, before any
// fighting: see battles.ts.)
//
// Naval combat: up to 3 rounds; every unit fires once a round with its naval chance.
// Neither side can flee once it starts (a fleet may still avoid a fight before it begins).

import { roll, type Rng } from "./rng";
import { DEFAULT_CASUALTY_ORDER, NAVAL_MAX_ROUNDS, UNIT_STATS, type UnitType } from "./rules";
import type { BattleOutcome, BattlePhase, DieRoll, UnitId } from "./types";

export interface Fighter {
	id: UnitId;
	type: UnitType;
}

export interface CombatOrders {
	casualtyOrder: UnitType[];
}

export const DEFAULT_COMBAT_ORDERS: CombatOrders = {
	casualtyOrder: DEFAULT_CASUALTY_ORDER,
};

export interface BattleSide {
	units: Fighter[];
	orders: CombatOrders;
}

// attacker: defender destroyed; defender: attacker destroyed; undecided: naval battles end after 3 rounds.
// (The "-withdrew" outcomes appear only in battle reports from older saved games.)
export type Outcome = BattleOutcome;

export interface BattleResult {
	outcome: Outcome;
	attackerLost: UnitId[];
	defenderLost: UnitId[];
	rounds: number;
	lines: string[]; // round-by-round summary
	phases: BattlePhase[]; // every die rolled, for playing the battle back
}

const p = (target: number | null) => (target === null ? 0 : (13 - target) / 12);

export function luaTarget(round: number): number {
	return round >= 4 ? 3 : round === 3 ? 4 : round === 2 ? 5 : 6;
}

// Expected kills per round at sea: used by the "engage only if stronger" stance
export function navalStrength(units: Fighter[]): number {
	return units.reduce((s, u) => s + p(UNIT_STATS[u.type].naval), 0);
}

// Take casualties in casualty order (first in the list dies first)
function pickCasualties(units: Fighter[], n: number, order: UnitType[]): Fighter[] {
	const rank = (t: UnitType) => {
		const i = order.indexOf(t);
		return i < 0 ? order.length : i;
	};
	return units.slice().sort((a, b) => rank(a.type) - rank(b.type)).slice(0, n);
}

function remove(units: Fighter[], dead: Fighter[]): Fighter[] {
	const ids = new Set(dead.map((d) => d.id));
	return units.filter((u) => !ids.has(u.id));
}

function names(units: Fighter[]): string {
	const counts = new Map<UnitType, number>();
	for (const u of units) counts.set(u.type, (counts.get(u.type) ?? 0) + 1);
	return [...counts].map(([t, n]) => `${UNIT_STATS[t].name}${n > 1 ? " ×" + n : ""}`).join(", ");
}

interface RoundOut {
	aDead: Fighter[];
	dDead: Fighter[];
	phases: BattlePhase[]; // the round's missile and melee phases, die by die
}

const ids = (units: Fighter[]) => units.map((u) => u.id);

// One land round. Sides flagged `holds` make no attacks this round.
// The dice are rolled in a fixed order (attacker missile, defender missile, attacker melee,
// defender melee, then pīkoi finishing blows), which keeps games replayable from the seed.
function landRound(rng: Rng, a: BattleSide, d: BattleSide, round: number, aHolds: boolean, dHolds: boolean): RoundOut {
	// Missile phase. Pīkoi roll to trip; who they trip is decided after casualties.
	const missile = (side: BattleSide, holds: boolean, tag: "a" | "d") => {
		let kills = 0;
		const rolls: DieRoll[] = [];
		const trippers: DieRoll[] = [];
		if (holds) return { kills, rolls, trippers };
		for (const u of side.units) {
			let need: number | null = null;
			if (u.type === "pikoi") need = 8;
			else if (u.type === "ihe" || u.type === "maa") need = UNIT_STATS[u.type].missile!;
			else if (u.type === "alii" && round === 1) need = 7;
			if (need === null) continue;
			const r = roll(rng);
			const die: DieRoll = { side: tag, unit: u.id, type: u.type, roll: r, need, hit: r >= need };
			if (u.type === "pikoi") {
				die.does = "trip";
				if (die.hit) trippers.push(die);
			} else if (die.hit) kills++;
			rolls.push(die);
		}
		return { kills, rolls, trippers };
	};
	const am = missile(a, aHolds, "a");
	const dm = missile(d, dHolds, "d");
	const dDead1 = pickCasualties(d.units, am.kills, d.orders.casualtyOrder);
	const aDead1 = pickCasualties(a.units, dm.kills, a.orders.casualtyOrder);
	let aUnits = remove(a.units, aDead1);
	let dUnits = remove(d.units, dDead1);
	// Trips land on the units the owner would least mind losing
	const dTripped = pickCasualties(dUnits, am.trippers.length, d.orders.casualtyOrder);
	const aTripped = pickCasualties(aUnits, dm.trippers.length, a.orders.casualtyOrder);
	dTripped.forEach((t, k) => (am.trippers[k].target = t.id));
	aTripped.forEach((t, k) => (dm.trippers[k].target = t.id));
	const missilePhase: BattlePhase = {
		round,
		name: "Missile",
		rolls: [...am.rolls, ...dm.rolls],
		aDead: ids(aDead1),
		dDead: ids(dDead1),
		...(aTripped.length || dTripped.length ? { tripped: [...ids(aTripped), ...ids(dTripped)] } : {}),
	};

	// Melee phase. Each pīkoi that tripped someone then tries to finish them off.
	const melee = (units: Fighter[], tripped: Fighter[], holds: boolean, trippers: DieRoll[], tag: "a" | "d") => {
		const out: { kills: number; specific: Fighter[]; rolls: DieRoll[] } = { kills: 0, specific: [], rolls: [] };
		if (holds) return out;
		const down = new Set(tripped.map((t) => t.id));
		for (const u of units) {
			if (down.has(u.id) || u.type === "pikoi" || u.type === "ihe" || u.type === "maa") continue;
			const need = u.type === "lua" ? luaTarget(round) : UNIT_STATS[u.type].melee!;
			const r = roll(rng);
			out.rolls.push({ side: tag, unit: u.id, type: u.type, roll: r, need, hit: r >= need });
			if (r >= need) out.kills++;
		}
		// (more trips than enemies left: the spare pīkoi have no one to finish)
		for (const t of trippers) {
			if (!t.target) continue;
			const r = roll(rng);
			out.rolls.push({ side: tag, unit: t.unit, type: "pikoi", roll: r, need: 5, hit: r >= 5, does: "finish", target: t.target });
			if (r >= 5) out.specific.push({ id: t.target!, type: (tag === "a" ? dTripped : aTripped).find((f) => f.id === t.target)!.type });
		}
		return out;
	};
	const amel = melee(aUnits, aTripped, aHolds, am.trippers, "a");
	const dmel = melee(dUnits, dTripped, dHolds, dm.trippers, "d");
	const dSpecific = amel.specific;
	const aSpecific = dmel.specific;
	dUnits = remove(dUnits, dSpecific);
	aUnits = remove(aUnits, aSpecific);
	const dDead2 = pickCasualties(dUnits, amel.kills, d.orders.casualtyOrder);
	const aDead2 = pickCasualties(aUnits, dmel.kills, a.orders.casualtyOrder);
	const meleePhase: BattlePhase = {
		round,
		name: "Melee",
		rolls: [...amel.rolls, ...dmel.rolls],
		aDead: ids([...aSpecific, ...aDead2]),
		dDead: ids([...dSpecific, ...dDead2]),
	};
	return {
		aDead: [...aDead1, ...aSpecific, ...aDead2],
		dDead: [...dDead1, ...dSpecific, ...dDead2],
		phases: [missilePhase, meleePhase].filter((ph) => ph.rolls.length || ph.aDead.length || ph.dDead.length),
	};
}

export interface LandOptions {
	defenderFreeRound?: boolean; // invasion: defenders strike once before the invaders can
	maxRounds?: number; // safety stop
}

export function fightLand(rng: Rng, attacker: BattleSide, defender: BattleSide, opts: LandOptions = {}): BattleResult {
	let a = { ...attacker, units: attacker.units.slice() };
	let d = { ...defender, units: defender.units.slice() };
	const aLost: Fighter[] = [];
	const dLost: Fighter[] = [];
	const lines: string[] = [];
	const phases: BattlePhase[] = [];
	const report = (label: string, r: RoundOut) => {
		const bits = [];
		if (r.aDead.length) bits.push(`attackers lose ${names(r.aDead)}`);
		if (r.dDead.length) bits.push(`defenders lose ${names(r.dDead)}`);
		lines.push(`${label}: ${bits.length ? bits.join("; ") : "no losses"}`);
	};
	const apply = (r: RoundOut) => {
		a.units = remove(a.units, r.aDead);
		d.units = remove(d.units, r.dDead);
		aLost.push(...r.aDead);
		dLost.push(...r.dDead);
		phases.push(...r.phases);
	};
	const done = (outcome: Outcome, rounds: number): BattleResult => ({
		outcome,
		attackerLost: aLost.map((u) => u.id),
		defenderLost: dLost.map((u) => u.id),
		rounds,
		lines,
		phases,
	});

	if (opts.defenderFreeRound) {
		const r = landRound(rng, a, d, 1, true, false);
		for (const ph of r.phases) ph.round = 0;
		apply(r);
		report("Free attack on the landing", r);
		if (a.units.length === 0) return done("defender", 0);
	}
	const max = opts.maxRounds ?? 50;
	// fought to the end: one side (or both) is wiped out
	for (let round = 1; round <= max; round++) {
		const r = landRound(rng, a, d, round, false, false);
		apply(r);
		report(`Round ${round}`, r);
		if (a.units.length === 0 && d.units.length === 0) return done("both-destroyed", round);
		if (d.units.length === 0) return done("attacker", round);
		if (a.units.length === 0) return done("defender", round);
	}
	return done("undecided", max);
}

// Naval battle between two fleets in one sea zone. Every unit aboard shoots once a round
// on a d12, needing its naval value (its land value +1); a hit kills. No trips at sea.
export function fightNaval(rng: Rng, attacker: BattleSide, defender: BattleSide): BattleResult {
	let a = { ...attacker, units: attacker.units.slice() };
	let d = { ...defender, units: defender.units.slice() };
	const aLost: Fighter[] = [];
	const dLost: Fighter[] = [];
	const lines: string[] = [];
	const phases: BattlePhase[] = [];
	const done = (outcome: Outcome, rounds: number): BattleResult => ({
		outcome, attackerLost: aLost.map((u) => u.id), defenderLost: dLost.map((u) => u.id), rounds, lines, phases,
	});
	for (let round = 1; round <= NAVAL_MAX_ROUNDS; round++) {
		const rolls: DieRoll[] = [];
		const hits = (units: Fighter[], tag: "a" | "d") => {
			let n = 0;
			for (const u of units) {
				const need = UNIT_STATS[u.type].naval;
				const r = roll(rng);
				const hit = r >= need;
				rolls.push({ side: tag, unit: u.id, type: u.type, roll: r, need, hit });
				if (hit) n++;
			}
			return n;
		};
		const aHits = hits(a.units, "a");
		const dHits = hits(d.units, "d");
		const dDead = pickCasualties(d.units, aHits, d.orders.casualtyOrder);
		const aDead = pickCasualties(a.units, dHits, a.orders.casualtyOrder);
		a.units = remove(a.units, aDead);
		d.units = remove(d.units, dDead);
		aLost.push(...aDead);
		dLost.push(...dDead);
		phases.push({ round, name: "Naval", rolls, aDead: ids(aDead), dDead: ids(dDead) });
		const bits = [];
		if (aDead.length) bits.push(`attackers lose ${names(aDead)}`);
		if (dDead.length) bits.push(`defenders lose ${names(dDead)}`);
		lines.push(`Round ${round}: ${bits.length ? bits.join("; ") : "no losses"}`);
		if (a.units.length === 0 && d.units.length === 0) return done("both-destroyed", round);
		if (d.units.length === 0) return done("attacker", round);
		if (a.units.length === 0) return done("defender", round);
	}
	return done("undecided", NAVAL_MAX_ROUNDS);
}

export interface Estimate {
	attackerWins: number; // attacker ends up holding the moku (defender destroyed)
	defenderHolds: number;
	attackerLosses: number; // average
	defenderLosses: number;
}

// Monte Carlo estimate of a land battle, for planning. Uses its own dice so it doesn't
// disturb the game's.
export function estimateLand(attacker: BattleSide, defender: BattleSide, opts: LandOptions = {}, runs = 400): Estimate {
	const rng = { state: 12345 };
	let aw = 0;
	let al = 0;
	let dl = 0;
	for (let i = 0; i < runs; i++) {
		const r = fightLand(rng, attacker, defender, opts);
		if (r.outcome === "attacker") aw++;
		al += r.attackerLost.length;
		dl += r.defenderLost.length;
	}
	return { attackerWins: aw / runs, defenderHolds: 1 - aw / runs, attackerLosses: al / runs, defenderLosses: dl / runs };
}

export function estimateNaval(attacker: BattleSide, defender: BattleSide, runs = 400): Estimate {
	const rng = { state: 12345 };
	let aw = 0;
	let al = 0;
	let dl = 0;
	for (let i = 0; i < runs; i++) {
		const r = fightNaval(rng, attacker, defender);
		if (r.outcome === "attacker") aw++;
		al += r.attackerLost.length;
		dl += r.defenderLost.length;
	}
	return { attackerWins: aw / runs, defenderHolds: 1 - aw / runs, attackerLosses: al / runs, defenderLosses: dl / runs };
}
