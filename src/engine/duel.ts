// Champions' single combat (4.2 rules, with the decisions of 11 Dec 2026).
//
// Before a land battle or a landing with at least 20 units in it, where the weaker side has
// at least 8 and the defenders have somewhere to retreat, either side may challenge, by its
// standing orders. An aliʻi challenge (both aliʻi present) must be accepted, and takes
// priority over a regular one; otherwise the attacker's challenge counts first. A regular
// challenge may be declined; the stronger side (more units) pays 1 mana for declining.
//
// The duel: both champions strike at once each round, on their land value (lua improve each
// round; an aliʻi also shoots on 7+ in round 1). A hit rolls on the severity table for 1–5
// damage (aliʻi and lua strike harder). Champions have 5 hit points, aliʻi and lua 7. A pīkoi
// champion tries to trip on 8+ first each round: a trip cancels the other champion's strike
// that round, and the pīkoi then strikes on 5+.

import { luaTarget, type Fighter } from "./combat";
import { roll, type Rng } from "./rng";
import {
	CHAMPION_ORDER, DUEL_DAMAGE_NORMAL, DUEL_DAMAGE_SKILLED, DUEL_DEFAULT_HP, DUEL_HP, DUEL_MAX_ROUNDS, DUEL_MIN_UNITS,
	DUEL_MIN_WEAKER, UNIT_STATS, type UnitType,
} from "./rules";
import type { DuelReport, DuelRoll, StandingOrders } from "./types";

export type DuelSide = "a" | "d";

export interface DuelPlan {
	kind: "alii" | "champion";
	challenger: DuelSide;
	a: Fighter;
	d: Fighter;
}

export type DuelArrangement = { plan: DuelPlan } | { declined: DuelSide; challenger: DuelSide } | null;

export const duelHp = (t: UnitType) => DUEL_HP[t] ?? DUEL_DEFAULT_HP;

// A side's regular champion: never the aliʻi
export function championOf(units: Fighter[]): Fighter | null {
	for (const t of CHAMPION_ORDER) {
		const u = units.find((x) => x.type === t);
		if (u) return u;
	}
	return null;
}

// Whether single combat can be offered at all in this battle
export function duelPossible(aCount: number, dCount: number, defenderCanRetreat: boolean): boolean {
	return aCount + dCount >= DUEL_MIN_UNITS && Math.min(aCount, dCount) >= DUEL_MIN_WEAKER && defenderCanRetreat;
}

// Who challenges whom, from both sides' standing orders
export function arrangeDuel(a: Fighter[], d: Fighter[], aOrders: StandingOrders, dOrders: StandingOrders): DuelArrangement {
	const aAlii = a.find((u) => u.type === "alii");
	const dAlii = d.find((u) => u.type === "alii");
	const challenge = { a: aOrders.challenge ?? "never", d: dOrders.challenge ?? "never" };
	// an aliʻi challenge can't be refused, and comes first
	if (aAlii && dAlii) {
		for (const side of ["a", "d"] as const) {
			if (challenge[side] === "alii") return { plan: { kind: "alii", challenger: side, a: aAlii, d: dAlii } };
		}
	}
	for (const side of ["a", "d"] as const) {
		if (challenge[side] === "never") continue;
		const other: DuelSide = side === "a" ? "d" : "a";
		const accepts = (other === "a" ? aOrders : dOrders).acceptChallenge ?? true;
		if (!accepts) return { declined: other, challenger: side };
		const ac = championOf(a);
		const dc = championOf(d);
		if (!ac || !dc) return null;
		return { plan: { kind: "champion", challenger: side, a: ac, d: dc } };
	}
	return null;
}

function strikeNeed(t: UnitType, round: number): number {
	if (t === "lua") return luaTarget(round);
	if (t === "pikoi") return UNIT_STATS.pikoi.melee!; // only after a trip
	return UNIT_STATS[t].melee ?? UNIT_STATS[t].missile!; // ihe and maʻa strike with their missile value
}

function damage(rng: Rng, striker: UnitType): { severity: number; damage: number } {
	const r = roll(rng);
	const table = striker === "alii" || striker === "lua" ? DUEL_DAMAGE_SKILLED : DUEL_DAMAGE_NORMAL;
	return { severity: r, damage: table[r - 1] };
}

// Fight a duel to the death (or both deaths). Every die is recorded for the replay.
export function fightDuel(rng: Rng, plan: DuelPlan, invasion: boolean): DuelReport {
	const hp = { a: duelHp(plan.a.type), d: duelHp(plan.d.type) };
	const champ = { a: plan.a, d: plan.d };
	const rounds: DuelReport["rounds"] = [];
	for (let round = 1; round <= DUEL_MAX_ROUNDS && hp.a > 0 && hp.d > 0; round++) {
		const rolls: DuelRoll[] = [];
		const tripped = { a: false, d: false };
		// pīkoi trip first
		for (const side of ["a", "d"] as const) {
			if (champ[side].type !== "pikoi") continue;
			const r = roll(rng);
			const need = UNIT_STATS.pikoi.missile!;
			rolls.push({ side, kind: "trip", roll: r, need, hit: r >= need });
			if (r >= need) tripped[side === "a" ? "d" : "a"] = true;
		}
		const dealt = { a: 0, d: 0 }; // damage dealt TO each side this round
		for (const side of ["a", "d"] as const) {
			const t = champ[side].type;
			const other: DuelSide = side === "a" ? "d" : "a";
			const shots: { kind: DuelRoll["kind"]; need: number }[] = [];
			if (t === "alii" && round === 1) shots.push({ kind: "missile", need: UNIT_STATS.alii.missile! });
			if (t === "pikoi") {
				if (tripped[other]) shots.push({ kind: "strike", need: strikeNeed(t, round) });
			} else if (!tripped[side]) shots.push({ kind: "strike", need: strikeNeed(t, round) });
			for (const s of shots) {
				const r = roll(rng);
				const die: DuelRoll = { side, kind: s.kind, roll: r, need: s.need, hit: r >= s.need };
				if (die.hit) {
					const dmg = damage(rng, t);
					die.severity = dmg.severity;
					die.damage = dmg.damage;
					dealt[other] += dmg.damage;
				}
				rolls.push(die);
			}
		}
		// strikes land at the same time
		hp.a -= dealt.a;
		hp.d -= dealt.d;
		rounds.push({ round, rolls, hpA: Math.max(0, hp.a), hpD: Math.max(0, hp.d), ...(tripped.a || tripped.d ? { tripped: (["a", "d"] as const).filter((s) => tripped[s]) } : {}) });
	}
	const winner: DuelReport["winner"] = hp.a <= 0 && hp.d <= 0 ? "both-died" : hp.d <= 0 ? "a" : hp.a <= 0 ? "d" : "none";
	return {
		kind: plan.kind,
		challenger: plan.challenger,
		a: { id: plan.a.id, type: plan.a.type, hp: duelHp(plan.a.type) },
		d: { id: plan.d.id, type: plan.d.type, hp: duelHp(plan.d.type) },
		...(invasion ? { invasion: true } : {}),
		rounds,
		winner,
	};
}
