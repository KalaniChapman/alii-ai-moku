// Fighting during Kauwela resolution: sets up battles from the board and the players'
// standing orders, fights them (combat.ts), and applies the results to the board.

import { landNeighbours, moku, region, type RegionId } from "./board";
import { fightLand, fightNaval, navalStrength, type BattleResult, type BattleSide, type CombatOrders, type Fighter } from "./combat";
import { nextFloat } from "./rng";
import { DEFAULT_CASUALTY_ORDER, DUEL_PRESS_ON, NAVAL_AVOID, UNIT_STATS, WAA_CAPTURE, WAA_STATS } from "./rules";
import { arrangeDuel, duelPossible, fightDuel } from "./duel";
import { log, unitsInMoku, unitsOnWaa } from "./state";
import type { BattleReport, DuelReport, GameEvent, GameState, PlayerId, StandingOrders, Unit, Waa, WaaId } from "./types";

export const DEFAULT_STANDING: StandingOrders = {
	invaded: "free-attack",
	navalStance: "engage",
	casualtyOrder: DEFAULT_CASUALTY_ORDER,
	challenge: "never",
	acceptChallenge: true,
	honourDuel: true,
};

// A player's standing orders for this Kauwela
export function standingFor(state: GameState, pid: PlayerId): StandingOrders {
	const submitted = state.phase.name === "kauwela" ? state.phase.submitted[pid]?.standing : undefined;
	return submitted ?? state.players[pid].standing ?? DEFAULT_STANDING;
}

function mokuOrders(state: GameState, pid: PlayerId, mokuId: RegionId) {
	return state.phase.name === "kauwela" ? state.phase.submitted[pid]?.moku?.[mokuId] ?? {} : {};
}

function combatOrders(state: GameState, pid: PlayerId): CombatOrders {
	return { casualtyOrder: standingFor(state, pid).casualtyOrder };
}

export function record(state: GameState, player: PlayerId, kind: GameEvent["kind"], where: RegionId, extra: Pick<GameEvent, "by" | "weight"> = {}): void {
	(state.events ??= []).push({ round: state.round, player, kind, where, ...extra });
}

// For waʻa won and lost: a peleleu counts as two
const waaWeight = (w: Waa) => (w.type === "peleleu" ? 2 : 1);

const fighters = (units: Unit[]): Fighter[] => units.map((u) => ({ id: u.id, type: u.type }));

function tally(units: Unit[]): string {
	const counts = new Map<string, number>();
	for (const u of units) counts.set(UNIT_STATS[u.type].name, (counts.get(UNIT_STATS[u.type].name) ?? 0) + 1);
	return [...counts].map(([n, c]) => `${n}${c > 1 ? " ×" + c : ""}`).join(", ");
}

// Where defenders in a moku could withdraw to: ahead of a landing, after honouring a lost
// duel, and (for single combat to be offered at all) somewhere they could go
type Retreat = { kind: "moku"; to: RegionId } | { kind: "waa"; waa: WaaId } | null;

export function retreatFor(state: GameState, pid: PlayerId, mokuId: RegionId, survivors: number, blockedBeach?: RegionId): Retreat {
	const clear = (m: RegionId) => !unitsInMoku(state, m).some((u) => u.owner !== pid);
	const wanted = mokuOrders(state, pid, mokuId).retreatTo;
	const neighbours = landNeighbours(mokuId).filter(clear);
	// beached waʻa big enough to take everyone, not on the beach the enemy landed at
	const ship = () => Object.values(state.waa).find(
		(w) => w.owner === pid && w.position.state === "beached" && w.position.moku === mokuId && w.position.sea !== blockedBeach &&
			WAA_STATS[w.type].capacity - unitsOnWaa(state, w.id).length >= survivors,
	);
	if (wanted === "sea") {
		const w = ship();
		if (w) return { kind: "waa", waa: w.id };
	} else if (wanted && neighbours.includes(wanted) && (state.owner[wanted] === pid || state.owner[wanted] === null)) return { kind: "moku", to: wanted };
	const friendly = neighbours
		.filter((m) => state.owner[m] === pid)
		.sort((a, b) => unitsInMoku(state, b).length - unitsInMoku(state, a).length);
	if (friendly.length) return { kind: "moku", to: friendly[0] };
	const empty = neighbours.filter((m) => state.owner[m] === null);
	if (empty.length) return { kind: "moku", to: empty[0] };
	const waa = ship();
	return waa ? { kind: "waa", waa: waa.id } : null;
}

function killUnits(state: GameState, ids: string[]): Unit[] {
	const dead = ids.map((id) => state.units[id]).filter(Boolean);
	for (const u of dead) delete state.units[u.id];
	return dead;
}

// Aliʻi deaths change mana for both sides
function noteDeaths(state: GameState, dead: Unit[], killer: PlayerId, where: RegionId, step: string): void {
	for (const u of dead) {
		if (u.type !== "alii") continue;
		record(state, killer, "alii-killed", where);
		record(state, u.owner, "alii-lost", where, { by: killer });
		log(state, `${state.players[u.owner].name}'s aliʻi is killed in ${region(where).name}!`, step);
	}
}

function retreatUnits(state: GameState, units: Unit[], r: NonNullable<Retreat>, step: string): void {
	if (r.kind === "moku") {
		for (const u of units) u.location = { at: "moku", moku: r.to };
		log(state, `${state.players[units[0].owner].name}'s force falls back to ${moku(r.to).name}`, step);
	} else {
		const w = state.waa[r.waa];
		for (const u of units) u.location = { at: "waa", waa: w.id };
		w.position = { state: "sea", sea: w.position.sea };
		log(state, `${state.players[w.owner].name}'s force puts out to sea aboard ${w.name}`, step);
	}
}

// Whoever wins a land battle, or marches or lands in a moku no one is defending, takes any
// enemy waʻa beached there
export function captureBeached(state: GameState, mokuId: RegionId, winner: PlayerId, step: string): void {
	for (const w of Object.values(state.waa)) {
		if (w.owner === winner || w.position.state !== "beached" || w.position.moku !== mokuId) continue;
		if (unitsOnWaa(state, w.id).length > 0) continue;
		record(state, winner, "waa-captured", mokuId, { weight: waaWeight(w) });
		record(state, w.owner, "waa-lost", mokuId, { weight: waaWeight(w) });
		log(state, `${state.players[winner].name} captures ${state.players[w.owner].name}'s waʻa ${w.name}`, step);
		w.owner = winner;
	}
}

function battleLines(state: GameState, r: BattleResult, step: string): void {
	for (const line of r.lines) log(state, `  ${line}`, step);
}

export type LandBattleEnd = "won" | "lost" | "withdrew" | "held";

// An attack on a moku with enemy units in it, by land (from a neighbouring moku) or from
// the sea (a landing). Returns how it ended for the attacker; the attackers' positions
// are updated here (they end in the moku if they won).
export function attackMoku(
	state: GameState,
	attackers: Unit[],
	target: RegionId,
	from: { kind: "moku"; moku: RegionId } | { kind: "waa"; waa: WaaId; sea: RegionId },
	step: string,
	battles: RegionId[],
	reports: BattleReport[], // each battle fought, die by die, for the replay
): LandBattleEnd {
	const pid = attackers[0].owner;
	const name = state.players[pid].name;
	const enemyUnits = unitsInMoku(state, target).filter((u) => u.owner !== pid);

	// No attacks on aliʻi in the first round of play
	if (state.round === 1 && enemyUnits.some((u) => u.type === "alii")) {
		log(state, `${name} cannot attack ${moku(target).name} in the first round: an aliʻi is there`, step);
		return "held";
	}

	// Fight each enemy present in turn (usually just one)
	const enemies = [...new Set(enemyUnits.map((u) => u.owner))];
	let force = attackers;
	for (const def of enemies) {
		const defenders = unitsInMoku(state, target).filter((u) => u.owner === def);
		if (!defenders.length) continue;
		const defName = state.players[def].name;
		battles.push(target);
		const invasion = from.kind === "waa";
		const response = invasion ? mokuOrders(state, def, target).invaded ?? standingFor(state, def).invaded : "hold";
		log(state, `${name} ${invasion ? "lands at" : "attacks"} ${moku(target).name} with ${tally(force)}, against ${defName}'s ${tally(defenders)}`, step);

		if (invasion && response === "retreat") {
			const r = retreatFor(state, def, target, defenders.length, from.sea);
			if (r) {
				log(state, `${defName} chooses not to fight the landing`, step);
				retreatUnits(state, defenders, r, step);
				if (r.kind === "moku") captureBeached(state, target, pid, step);
				continue;
			}
			log(state, `${defName} has nowhere to retreat to, and stands to fight`, step);
		}

		const defRetreat = retreatFor(state, def, target, defenders.length, invasion ? from.sea : undefined);
		const before = { attackers: fighters(force), defenders: fighters(defenders) };

		// Champions' single combat, if anyone challenges
		const d = singleCombat(state, pid, def, force, defenders, target, invasion, !!defRetreat, step);
		let defendersNow = defenders.filter((u) => state.units[u.id]);
		force = force.filter((u) => state.units[u.id]);
		const base = {
			kind: "land" as const,
			where: target,
			attacker: pid,
			defender: def,
			...(invasion ? { invasion: true } : {}),
			attackers: before.attackers,
			defenders: before.defenders,
			...(d.duel ? { duel: d.duel } : {}),
			...(d.declined ? { declined: d.declined } : {}),
		};
		const honourRetreat = d.result === "attacker" ? retreatFor(state, def, target, defendersNow.length, invasion ? from.sea : undefined) : null;
		if (d.result === "attacker" && defendersNow.length && !honourRetreat) {
			log(state, `${defName} has nowhere left to withdraw to, and stands to fight`, step);
		} else if (d.result === "attacker") {
			// the defenders honour the duel: they withdraw unharmed, and the attackers take the moku
			const r2 = honourRetreat;
			if (r2 && defendersNow.length) retreatUnits(state, defendersNow, r2, step);
			record(state, pid, "battle-won", target);
			record(state, def, "battle-lost", target);
			if (!r2 || r2.kind === "moku") captureBeached(state, target, pid, step);
			reports.push({ ...base, phases: [], outcome: "attacker" });
			continue;
		}
		else if (d.result === "defender") {
			// the attackers honour the duel: the attack is called off; they never left
			record(state, def, "battle-won", target);
			record(state, pid, "battle-lost", target);
			log(state, `${name} calls off the attack on ${moku(target).name}`, step);
			reports.push({ ...base, phases: [], outcome: "defender" });
			return "withdrew";
		}
		else if (d.result === "drawn") {
			reports.push({ ...base, phases: [], outcome: "duel-drawn" });
			return "withdrew";
		}
		if (!defendersNow.length) {
			// only the champion was defending, and fell
			reports.push({ ...base, phases: [], outcome: "attacker" });
			record(state, pid, "battle-won", target);
			record(state, def, "battle-lost", target);
			captureBeached(state, target, pid, step);
			continue;
		}
		if (!force.length) {
			reports.push({ ...base, phases: [], outcome: "defender" });
			return "lost";
		}

		// The battle: no free attack once a duel has been fought (only the champion came ashore)
		const freeRound = invasion && response === "free-attack" && !d.duel;
		if (freeRound && defendersNow.some((u) => u.type === "alii")) record(state, def, "free-attack-by-alii", target);
		// Fought to the end: no one retreats once the battle has begun
		const aSide: BattleSide = { units: fighters(force), orders: combatOrders(state, pid) };
		const dSide: BattleSide = { units: fighters(defendersNow), orders: combatOrders(state, def) };
		const r = fightLand(state.rng, aSide, dSide, { defenderFreeRound: freeRound });
		reports.push({
			...base,
			...(d.duel ? { attackers: aSide.units.map((u) => ({ ...u })), defenders: dSide.units.map((u) => ({ ...u })) } : {}),
			phases: r.phases,
			outcome: r.outcome,
		});
		battleLines(state, r, step);
		const aDead = killUnits(state, r.attackerLost);
		const dDead = killUnits(state, r.defenderLost);
		noteDeaths(state, aDead, def, target, step);
		noteDeaths(state, dDead, pid, target, step);
		force = force.filter((u) => state.units[u.id]);
		const dLeft = defendersNow.filter((u) => state.units[u.id]);
		defendersNow = dLeft;

		switch (r.outcome) {
			case "attacker": {
				record(state, pid, "battle-won", target);
				record(state, def, "battle-lost", target);
				log(state, `${name} wins the battle for ${moku(target).name}`, step);
				captureBeached(state, target, pid, step);
				break;
			}
			case "defender":
				record(state, def, "battle-won", target);
				record(state, pid, "battle-lost", target);
				log(state, `${defName} holds ${moku(target).name}; the attackers are wiped out`, step);
				return "lost";
			case "both-destroyed":
				log(state, `Both sides are wiped out in ${moku(target).name}`, step);
				return "lost";
			default:
				// "undecided" (a safety limit on rounds; not reached in practice)
				log(state, `The battle for ${moku(target).name} is inconclusive`, step);
				return "withdrew";
		}
	}
	// Attackers hold the moku
	for (const u of force) u.location = { at: "moku", moku: target };
	return force.length ? "won" : "lost";
}

// ---- Champions' single combat ----

type DuelResult = "attacker" | "defender" | "drawn" | "fight";

// Arrange and fight a duel if anyone challenges. "attacker" / "defender": the loser honours
// it and there's no battle; "drawn": both aliʻi fell, or both champions fell and the
// attackers pull back; "fight": no duel, a declined challenge, a dishonoured duel, or
// the attackers pressing on after both champions fell.
function singleCombat(
	state: GameState, pid: PlayerId, def: PlayerId, force: Unit[], defenders: Unit[], target: RegionId,
	invasion: boolean, defenderCanRetreat: boolean, step: string,
): { result: DuelResult; duel?: DuelReport; declined?: "a" | "d" } {
	if (!duelPossible(force.length, defenders.length, defenderCanRetreat)) return { result: "fight" };
	const aOrders = standingFor(state, pid);
	const dOrders = standingFor(state, def);
	const arr = arrangeDuel(fighters(force), fighters(defenders), aOrders, dOrders);
	if (!arr) return { result: "fight" };
	const who = (s: "a" | "d") => state.players[s === "a" ? pid : def].name;
	if ("declined" in arr) {
		const decliner = arr.declined === "a" ? pid : def;
		const stronger = arr.declined === "a" ? force.length > defenders.length : defenders.length > force.length;
		log(state, `${who(arr.challenger)} challenges to single combat; ${who(arr.declined)} declines${stronger ? " (−1 mana: the stronger side)" : ""}`, step);
		if (stronger) record(state, decliner, "duel-declined", target);
		return { result: "fight", declined: arr.declined };
	}
	const p = arr.plan;
	const champName = (s: "a" | "d") => `${who(s)}'s ${UNIT_STATS[p[s].type].name}`;
	log(state, p.kind === "alii"
		? `${who(p.challenger)}'s aliʻi challenges the enemy aliʻi to single combat, and it must be accepted`
		: `${who(p.challenger)} challenges to single combat: ${champName("a")} against ${champName("d")}`, step);
	const duel = fightDuel(state.rng, p, invasion);
	const ids = { a: p.a.id, d: p.d.id };
	const owners = { a: pid, d: def };
	const loserFalls = (loser: "a" | "d") => {
		const dead = killUnits(state, [ids[loser]]);
		noteDeaths(state, dead, owners[loser === "a" ? "d" : "a"], target, step);
	};
	const honours = (side: "a" | "d") => (side === "a" ? aOrders : dOrders).honourDuel ?? true;
	switch (duel.winner) {
		case "a":
		case "d": {
			const loser = duel.winner === "a" ? "d" : "a";
			log(state, `${champName(duel.winner)} kills ${champName(loser)} in single combat after ${duel.rounds.length} round${duel.rounds.length > 1 ? "s" : ""}`, step);
			loserFalls(loser);
			if (honours(loser)) {
				duel.aftermath = loser === "d" ? `${who("d")} honours the result and withdraws` : `${who("a")} honours the result and calls off the attack`;
				if (loser === "d") log(state, `${who("d")} honours the duel and withdraws from ${moku(target).name}`, step);
				return { result: loser === "d" ? "attacker" : "defender", duel };
			}
			const cost = loser === "a" ? 2 : 1;
			record(state, owners[loser], "duel-dishonoured", target, { weight: cost });
			duel.aftermath = `${who(loser)} dishonours the result and fights on (−${cost} mana)`;
			log(state, `${who(loser)} dishonours the duel and fights on (−${cost} mana)`, step);
			return { result: "fight", duel };
		}
		case "both-died": {
			killUnits(state, [ids.a, ids.d]);
			if (p.kind === "alii") {
				// a legendary duel: both aliʻi fall; no battle follows, and no defections
				for (const [me, them] of [[pid, def], [def, pid]] as const) {
					record(state, me, "alii-killed", target);
					record(state, me, "alii-lost-duel", target, { by: them });
				}
				duel.aftermath = `Both aliʻi fall. ${who("a")} withdraws with their aliʻi's body`;
				log(state, `Both aliʻi fall in single combat in ${moku(target).name}! ${who("a")} withdraws with their aliʻi's body`, step);
				return { result: "drawn", duel };
			}
			log(state, `Both champions fall in single combat`, step);
			if (nextFloat(state.rng) < DUEL_PRESS_ON) {
				duel.aftermath = `Both champions fall; ${who("a")}'s army presses on`;
				log(state, `${who("a")}'s army presses on`, step);
				return { result: "fight", duel };
			}
			duel.aftermath = `Both champions fall; ${who("a")}'s army pulls back`;
			log(state, `${who("a")}'s army pulls back`, step);
			return { result: "drawn", duel };
		}
		default:
			duel.aftermath = "Neither champion can finish the other; the attack is called off";
			log(state, "Neither champion can finish the other; the attack is called off", step);
			return { result: "drawn", duel };
	}
}

// ---- Naval ----

function stanceFor(state: GameState, w: Waa): StandingOrders["navalStance"] {
	const o = state.phase.name === "kauwela" ? state.phase.submitted[w.owner]?.waaStance?.[w.id] : undefined;
	return o ?? standingFor(state, w.owner).navalStance;
}

function fleetIn(state: GameState, pid: PlayerId, seaId: RegionId): Waa[] {
	return Object.values(state.waa).filter((w) => w.owner === pid && w.position.state === "sea" && w.position.sea === seaId);
}

function fleetUnits(state: GameState, fleet: Waa[]): Unit[] {
	return fleet.flatMap((w) => unitsOnWaa(state, w.id));
}

function wantsFight(stance: StandingOrders["navalStance"], own: number, enemy: number): boolean {
	return stance === "engage" || (stance === "if-stronger" && own > enemy);
}

// The loser's empty waʻa: captured on 4+ if the winner has crew to spare, otherwise lost.
// A captured waʻa goes on with the waʻa that took it: the one that has just arrived, if it's
// the winner's, or else the winner's waʻa with the most units aboard.
function captureAtSea(state: GameState, winner: PlayerId, loserFleet: Waa[], seaId: RegionId, step: string, mover: Waa, gate?: AttackGate): void {
	const crewed = fleetIn(state, winner, seaId)
		.map((w) => ({ w, n: unitsOnWaa(state, w.id).length }))
		.filter((x) => x.n > 0)
		.sort((a, b) => Number(b.w.id === mover.id) - Number(a.w.id === mover.id) || b.n - a.n);
	let spare = fleetUnits(state, fleetIn(state, winner, seaId)).length - fleetIn(state, winner, seaId).length;
	for (const w of loserFleet) {
		if (!state.waa[w.id] || unitsOnWaa(state, w.id).length > 0) continue;
		const loser = w.owner;
		record(state, loser, "waa-lost", seaId, { weight: waaWeight(w) });
		if (spare > 0 && nextFloat(state.rng) < WAA_CAPTURE) {
			w.owner = winner;
			spare--;
			record(state, winner, "waa-captured", seaId, { weight: waaWeight(w) });
			log(state, `${state.players[winner].name} captures the waʻa ${w.name}`, step);
			if (crewed.length) gate?.captured(w, crewed[0].w);
		} else {
			delete state.waa[w.id];
			log(state, `The waʻa ${w.name} is lost at sea`, step);
		}
	}
}

// The attack rules at sea (kauwela.ts): a fleet with no attacks left won't start a battle
export interface AttackGate {
	canInitiate(fleet: Waa[], units: Unit[]): boolean;
	spend(units: Unit[]): void;
	captured(w: Waa, by: Waa): void; // a waʻa taken at sea, and the waʻa it goes on with
}

// A waʻa has just entered (or launched into) a sea zone: fight any enemy fleets there.
// The side that wants the fight starts it (the mover, if both do), and spends an attack.
export function navalContact(state: GameState, mover: Waa, step: string, battles: RegionId[], reports: BattleReport[], gate?: AttackGate): void {
	if (mover.position.state !== "sea") return;
	const seaId = mover.position.sea;
	const zone = region(seaId);
	if (zone.kind !== "sea" || zone.channel) return;
	const pid = mover.owner;
	const enemies = [...new Set(Object.values(state.waa)
		.filter((w) => w.owner !== pid && w.position.state === "sea" && w.position.sea === seaId)
		.map((w) => w.owner))];
	for (const def of enemies) {
		if (!state.waa[mover.id]) return;
		const aFleet = fleetIn(state, pid, seaId);
		const dFleet = fleetIn(state, def, seaId);
		if (!aFleet.length) return; // all taken or sunk by an earlier enemy
		if (!dFleet.length) continue;
		const aUnits = fleetUnits(state, aFleet);
		const dUnits = fleetUnits(state, dFleet);
		const aS = navalStrength(fighters(aUnits));
		const dS = navalStrength(fighters(dUnits));
		const able = (fleet: Waa[], units: Unit[]) => !gate || gate.canInitiate(fleet, units);
		// First round of play: no one may start a fight with a fleet that has an aliʻi aboard
		// (the aliʻi's whole fleet in this zone is protected, as its force is on land)
		const firstRound = state.round === 1;
		const aliiAboard = (units: Unit[]) => units.some((u) => u.type === "alii");
		const aBarred = firstRound && aliiAboard(dUnits);
		const dBarred = firstRound && aliiAboard(aUnits);
		const aWouldFight = wantsFight(stanceFor(state, mover), aS, dS) && able(aFleet, aUnits);
		const dWouldFight = dFleet.some((w) => wantsFight(stanceFor(state, w), dS, aS)) && able(dFleet, dUnits);
		const aWants = aWouldFight && !aBarred;
		const dWants = dWouldFight && !dBarred;
		const name = state.players[pid].name;
		const defName = state.players[def].name;
		if (!aWants && !dWants) {
			if ((aWouldFight && aBarred) || (dWouldFight && dBarred)) {
				log(state, `${name}'s and ${defName}'s waʻa cannot fight in ${zone.name} in the first round: an aliʻi is aboard`, step);
			} else log(state, `${name}'s and ${defName}'s waʻa pass each other in ${zone.name}`, step);
			continue;
		}
		// The side that didn't want the fight tries to slip away; one barred only from starting
		// it (first round, the enemy has an aliʻi aboard) was willing, so just defends
		const unwilling = aWants ? !dWouldFight : !aWouldFight;
		if (aWants !== dWants && unwilling) {
			const avoider = aWants ? defName : name;
			if (nextFloat(state.rng) < NAVAL_AVOID) {
				log(state, `${avoider}'s waʻa avoid battle in ${zone.name}`, step);
				continue;
			}
			log(state, `${avoider}'s waʻa fail to slip away in ${zone.name}`, step);
		}
		gate?.spend(aWants ? aUnits : dUnits);
		battles.push(seaId);
		log(state, `Battle at sea in ${zone.name}: ${name}'s ${tally(aUnits) || "empty waʻa"} against ${defName}'s ${tally(dUnits) || "empty waʻa"}`, step);
		// a fleet with nobody aboard can't fight
		if (!aUnits.length && !dUnits.length) {
			log(state, `Neither fleet has anyone aboard; they drift apart`, step);
			continue;
		}
		if (!aUnits.length || !dUnits.length) {
			if (!dUnits.length) captureAtSea(state, pid, dFleet, seaId, step, mover, gate);
			if (!aUnits.length) captureAtSea(state, def, aFleet, seaId, step, mover, gate);
			continue;
		}
		const r = fightNaval(
			state.rng,
			{ units: fighters(aUnits), orders: combatOrders(state, pid) },
			{ units: fighters(dUnits), orders: combatOrders(state, def) },
		);
		reports.push({
			kind: "naval",
			where: seaId,
			attacker: pid,
			defender: def,
			attackers: fighters(aUnits),
			defenders: fighters(dUnits),
			phases: r.phases,
			outcome: r.outcome,
		});
		battleLines(state, r, step);
		noteDeaths(state, killUnits(state, r.attackerLost), def, seaId, step);
		noteDeaths(state, killUnits(state, r.defenderLost), pid, seaId, step);
		if (r.outcome === "attacker" || r.outcome === "both-destroyed") captureAtSea(state, pid, dFleet, seaId, step, mover, gate);
		if (r.outcome === "defender" || r.outcome === "both-destroyed") captureAtSea(state, def, aFleet, seaId, step, mover, gate);
		// three rounds without a result ("undecided") is inconclusive: no battle won or lost
		if (r.outcome === "attacker") {
			record(state, pid, "battle-won", seaId);
			record(state, def, "battle-lost", seaId);
		} else if (r.outcome === "defender") {
			record(state, def, "battle-won", seaId);
			record(state, pid, "battle-lost", seaId);
		}
		const verdict = {
			attacker: `${name} wins at sea`,
			defender: `${defName} wins at sea`,
			"both-destroyed": "Both fleets are wiped out",
			"attacker-withdrew": "", // older saved games only
			"defender-withdrew": "",
			undecided: "After three rounds, the fleets draw apart",
			"duel-drawn": "",
		}[r.outcome];
		log(state, verdict, step);
	}
}

