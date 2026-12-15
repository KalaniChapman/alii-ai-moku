// Numbers taken from the 4.2 rules (Unit Costs and Abilities, Setup chart), with the
// revised combat chart (9 Dec 2026): sea values are the land values +1, all on a d12.

export type UnitType = "pololu" | "pikoi" | "koa" | "ihe" | "maa" | "lua" | "alii";
export type WaaType = "waa" | "peleleu";

export interface UnitStats {
	name: string; // display name
	cost: number | null; // null = cannot be hired
	// d12 roll needed to hit on land; null = does not attack in that phase
	missile: number | null;
	melee: number | null;
	naval: number; // d12 roll needed to hit at sea: one shot per unit per round, a hit kills (land value +1)
}

export const UNIT_STATS: Record<UnitType, UnitStats> = {
	pololu: { name: "Pololū", cost: 2, missile: null, melee: 9, naval: 10 },
	// Pīkoi trip on 8+ in the missile phase, then try to kill the tripped unit on 5+ in melee.
	// At sea they don't trip: they shoot to kill on 9+.
	pikoi: { name: "Pīkoi", cost: 3, missile: 8, melee: 5, naval: 9 },
	koa: { name: "Koa", cost: 4, missile: null, melee: 7, naval: 8 },
	ihe: { name: "Ihe", cost: 4, missile: 8, melee: null, naval: 9 },
	maa: { name: "Maʻa", cost: 5, missile: 7, melee: null, naval: 8 },
	// Lua improve in later rounds of land combat (5+, 4+, 3+); see combat code
	lua: { name: "Lua", cost: null, missile: null, melee: 6, naval: 7 },
	// Aliʻi fight in melee every round, and also with missiles in the first round on land.
	// At sea: one shot a round like everyone else, on their melee value +1.
	alii: { name: "Aliʻi", cost: null, missile: 7, melee: 6, naval: 7 },
};

export const HIREABLE_UNITS: UnitType[] = ["pololu", "pikoi", "koa", "ihe", "maa"];

export const WAA_STATS: Record<WaaType, { name: string; cost: number; capacity: number }> = {
	waa: { name: "Waʻa", cost: 3, capacity: 10 },
	peleleu: { name: "Waʻa peleleu", cost: 5, capacity: 20 },
};

// Moku dealt to each player at setup, by player count
export const DEAL_CHART: Record<number, { each: number; empty: number }> = {
	2: { each: 14, empty: 1 },
	3: { each: 9, empty: 2 },
	4: { each: 7, empty: 1 },
	5: { each: 5, empty: 4 },
	6: { each: 4, empty: 5 },
	7: { each: 4, empty: 1 },
};

// Extra units each player places during setup, on top of one pololū per dealt moku
export const SETUP_EXTRA_UNITS: UnitType[] = ["pololu", "pololu", "pololu", "pololu", "pikoi", "pikoi"];
export const SETUP_MAX_EXTRA_PER_MOKU = 2;
// The aliʻi starts with these escorts, plus the moku's starting pololū
export const ALII_ESCORT: UnitType[] = ["maa", "koa"];

export const STARTING_MANA = 1;
// Moku needed to win, out of all 31 (Niʻihau and Kahoʻolawe count). Decided 12 Dec 2026, replacing 4.2's 22 of the 29 principal moku.
export const VICTORY_MOKU = 24;

export const PLAYER_COLOURS = ["#d94c3d", "#2f7fd8", "#e0b52c", "#3aa35b", "#8e4fc9", "#e07b2c", "#2bb3b1"];

// No retreating once a battle has begun (decided 15 Dec 2026); the 4.2 escape chances are retired.
// Avoiding a battle at sea before it starts:
export const NAVAL_AVOID = 0.5; // avoiding naval combat (7-12)
export const NAVAL_MAX_ROUNDS = 3;
export const WAA_CAPTURE = 0.75; // 4-12 on a d12

// Attacks an aliʻi (and the units with it) gets in one Kauwela, by mana: a second at 5, a third at 10
export function aliiAttackCount(mana: number): number {
	if (mana >= 10) return 3;
	if (mana >= 5) return 2;
	return 1;
}

export const DEFAULT_CASUALTY_ORDER: UnitType[] = ["pololu", "pikoi", "ihe", "koa", "maa", "lua", "alii"];

// ---- Mana (4.2 rules, "Mana System"; Milestone 4 decisions of 10 Dec 2026) ----

// Mana each event is worth. Battles and waʻa are totalled first (see mana.ts).
export const MANA_FOR = {
	majorIsland: 1, // each of Kauaʻi, Oʻahu, Maui, Hawaiʻi wholly held at the end of the round
	battlesPer: 2, // +1 per 2 net battles won (−1 per 2 net lost), across all forces
	waaPer: 3, // +1 per 3 net waʻa captured (−1 per 3 net lost); a peleleu counts as 2
	enemyFled: 1, // older saved games only: an enemy broke off an attack on your aliʻi (no longer possible)
	aliiKilled: 2, // you kill an enemy aliʻi
	freeAttackByAlii: -1, // your aliʻi takes the free attack against troops coming ashore
	aliiRetreated: -2, // older saved games only: your aliʻi retreated during a battle (no longer possible)
	aliiLost: -3, // your aliʻi is killed in battle (not when both aliʻi fall in single combat)
	duelDeclined: -1, // the stronger side declines a regular champion's challenge
	// dishonouring a lost duel: −1 for a defender who won't withdraw, −2 for an attacker who attacks anyway
};

// What a free gift of a level is: units placed with the Makahiki's new units, waʻa on
// any beach you hold, a lua training ground in one of your moku
export interface LevelGift {
	units: UnitType[];
	waa: WaaType[];
	trainingGround?: boolean;
}

// Mana levels 1–10. Income bonus every round at that level; the gift only the first time
// the level is reached (once per aliʻi: a newly promoted aliʻi earns them again).
// Above 10, level 10 applies. At 0 or below there is no bonus.
export const MANA_LEVELS: Record<number, { puaa: number; gift: LevelGift }> = {
	1: { puaa: 1, gift: { units: [], waa: [] } },
	2: { puaa: 1, gift: { units: ["pikoi"], waa: [] } },
	3: { puaa: 2, gift: { units: [], waa: ["waa"] } }, // and the aliʻi moves twice
	4: { puaa: 2, gift: { units: ["pololu", "pololu"], waa: [] } },
	5: { puaa: 2, gift: { units: [], waa: ["peleleu"] } }, // and a second attack
	6: { puaa: 2, gift: { units: ["lua"], waa: [] } },
	7: { puaa: 3, gift: { units: [], waa: [], trainingGround: true } }, // +1 lua each round from then on
	8: { puaa: 3, gift: { units: ["koa", "pikoi", "ihe"], waa: [] } }, // and three moves (a koa in place of 4.2's lesser aliʻi, dropped 10 Dec)
	9: { puaa: 3, gift: { units: ["koa", "maa"], waa: [] } },
	10: { puaa: 4, gift: { units: [], waa: [] } }, // and a third attack
};
export const TRAINING_GROUND_LEVEL = 7;

// A net drop in one round applies that one row (a drop of more than 10 uses the −10 row)
export interface DropEffect {
	puaa: number; // income lost this round
	desert?: { chance: number; units: number };
	dismantleTrainingGround?: boolean;
	luaDesert?: boolean;
	assassination?: number;
}
export const MANA_DROPS: Record<number, DropEffect> = {
	1: { puaa: 1 },
	2: { puaa: 1, desert: { chance: 0.3, units: 1 } },
	3: { puaa: 2, dismantleTrainingGround: true },
	4: { puaa: 2, desert: { chance: 0.5, units: 1 } }, // 4.2: lesser aliʻi desert (dropped 10 Dec)
	5: { puaa: 2, desert: { chance: 0.7, units: 1 } },
	6: { puaa: 2, desert: { chance: 0.4, units: 2 } },
	7: { puaa: 3, luaDesert: true },
	8: { puaa: 3, desert: { chance: 0.8, units: 2 }, assassination: 0.1 },
	9: { puaa: 3, desert: { chance: 0.6, units: 3 }, assassination: 0.2 },
	10: { puaa: 4, desert: { chance: 0.8, units: 3 }, assassination: 0.3 },
};

// Who can take over when the aliʻi dies (the player chooses which): any unit above pololū, pīkoi and ihe.
// Listed best first.
export const PROMOTABLE: UnitType[] = ["lua", "maa", "koa"];

// When a player's last aliʻi is killed and no one can take over: each moku of theirs that
// borders the killer's forces on land, and no other moku of theirs, joins the killer on this chance
export const DEFECT_CHANCE = 0.5;

// ---- Champions' single combat (4.2 "Champions' Single Combat", with the decisions of 11 Dec 2026) ----
export const DUEL_MIN_UNITS = 20; // in the whole battle
export const DUEL_MIN_WEAKER = 8; // on the weaker side
export const DUEL_HP: Partial<Record<UnitType, number>> = { alii: 7, lua: 7 }; // everyone else 5
export const DUEL_DEFAULT_HP = 5;
export const DUEL_PRESS_ON = 0.5; // two regular champions kill each other: the attackers press on
export const DUEL_MAX_ROUNDS = 100; // a safety net; a duel almost never lasts more than a few
// A hit's damage, by the striker: 1 minor, 2 moderate, 3 severe, 4 mortal, 5 critical.
// Index = d12 roll − 1.
export const DUEL_DAMAGE_NORMAL = [1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 5];
export const DUEL_DAMAGE_SKILLED = [1, 2, 2, 2, 3, 3, 3, 3, 4, 4, 5, 5]; // aliʻi and lua
// Who a side sends as a regular champion: the first of these it has
export const CHAMPION_ORDER: UnitType[] = ["lua", "koa", "maa", "ihe", "pikoi", "pololu"];
