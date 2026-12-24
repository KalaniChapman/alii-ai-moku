// Game state. Everything here is plain JSON-serialisable data, so a game can be
// stored on a server, sent to each player's browser, and resolved anywhere.

import type { RegionId } from "./board";
import type { Rng } from "./rng";
import type { UnitType, WaaType } from "./rules";

// ---- Standing orders: how forces behave in battle, decided while planning ----
export type InvadedResponse = "free-attack" | "hold" | "retreat";
export type NavalStance = "engage" | "avoid" | "if-stronger";

export interface StandingOrders {
	invaded: InvadedResponse; // when enemies land in one of your moku ("retreat": withdraw before any fighting)
	// (older saves may also hold breakOff and aliiRetreats: retired 15 Dec, when retreating mid-battle was dropped)
	navalStance: NavalStance;
	casualtyOrder: UnitType[]; // first in the list dies first
	// Champions' single combat (optional, so earlier saves still load)
	challenge?: DuelChallenge; // whether this player challenges before a big battle
	acceptChallenge?: boolean; // accept a regular champion's challenge (an aliʻi challenge must be accepted)
	honourDuel?: boolean; // if our champion loses: honour it (withdraw / call off the attack), or fight on (costs mana)
	duelReviewed?: boolean; // the player has looked at these since aliʻi became targets (round 2)
	// Rally points, by island: each Kauwela and consolidation the player's units elsewhere on
	// the island gather towards that moku, leaving `keep` in each, while none of the land joined
	// to it borders anyone else's. Only the interface reads these: it fills in the moves.
	rally?: Record<string, { moku: RegionId; keep?: number }>;
}

export type DuelChallenge = "never" | "champion" | "alii";

// Overrides for one moku this Kauwela
export interface MokuOrders {
	invaded?: InvadedResponse;
	retreatTo?: RegionId | "sea"; // a neighbouring moku, or "sea": to their waʻa and out to sea
}

export type PlayerId = number;
export type UnitId = string;
export type WaaId = string;

export interface Player {
	id: PlayerId;
	name: string;
	colour: string;
	mana: number;
	puaa: number;
	eliminated: boolean;
	standing?: StandingOrders; // the player's current defaults (kept from round to round)
	// Milestone 4 (optional, so earlier saves still load)
	manaPeak?: number; // highest level whose gift this player's current aliʻi has received
	trainingGround?: RegionId | null; // moku with their lua training ground
	trainingGroundLost?: boolean; // dismantled or destroyed: regaining level 7 brings it back
	promotionDeferred?: number; // round in which they chose to wait before naming a new aliʻi (once only)
}

export type UnitLocation = { at: "moku"; moku: RegionId } | { at: "waa"; waa: WaaId };

export interface Unit {
	id: UnitId;
	type: UnitType;
	owner: PlayerId;
	location: UnitLocation;
}

export type WaaPosition = { state: "beached"; moku: RegionId; sea: RegionId } | { state: "sea"; sea: RegionId };

export interface Waa {
	id: WaaId;
	type: WaaType;
	owner: PlayerId;
	name: string;
	position: WaaPosition;
}

// How a game is set up, chosen when it is created (optional, so earlier saves still load)
export interface GameOptions {
	deal: "random" | "ranked"; // moku dealt at random, or chosen from each player's ranked list
	placement: "players" | "random"; // starting units placed by each player, or at random
	computers?: PlayerId[]; // on one screen: the players the computer plays (online, the server keeps track)
	hotseatPrivacy: boolean; // on one screen: a hand-over screen between players, keeping each one's orders secret
	planet?: boolean; // Planet Hawaiʻi: the sea wraps round from one end of the chain to the other (fixed for the game)
}

// One player's complete setup, submitted at once (the rules allow simultaneous placement)
export interface SetupOrder {
	// Extra units: exactly the SETUP_EXTRA_UNITS pool, at most 2 per moku, in own moku
	placements: { moku: RegionId; type: UnitType }[];
	// Home moku for the ali'i and escort, and the beach its wa'a sits on
	aliiMoku: RegionId;
	aliiBeach: RegionId;
}

// ---- Kauwela orders ----
// A waʻa follows a list of actions, one per resolution step. Only `move` uses range.
export type WaaAction =
	| { type: "launch" } // put to sea from its beach, into that beach's sea zone
	| { type: "move"; to: RegionId } // to an adjacent sea zone
	| { type: "beach"; moku: RegionId } // come ashore at a moku with a beach on the current sea zone
	| { type: "embark"; moku: RegionId; units: UnitId[] } // take units aboard from a moku on the current sea zone
	| { type: "land"; moku: RegionId; units: UnitId[] } // put units ashore at a moku on the current sea zone
	| { type: "scuttle" }; // destroy this waʻa (must be beached)

// A group of land units moving together, one moku per land step
export interface LandMove {
	units: UnitId[];
	path: RegionId[];
	// Pressing inland after a landing (4.2): units landing at this moku this Kauwela, led by an
	// aliʻi with two or more attacks, march on from there using the aliʻi's further attacks
	fromLanding?: RegionId;
	rally?: boolean; // filled in by a rally point (the interface's own mark; not sent)
}

export interface KauwelaOrders {
	waa: Record<WaaId, WaaAction[]>;
	land: LandMove[];
	standing?: StandingOrders; // this player's defaults; kept for later rounds
	moku?: Record<RegionId, MokuOrders>; // overrides for particular moku
	waaStance?: Record<WaaId, NavalStance>; // overrides for particular waʻa
}

// Things that change mana, recorded as they happen and totalled in Makahiki (Milestone 4)
export interface GameEvent {
	round: number;
	player: PlayerId;
	kind:
		| "battle-won" | "battle-lost" | "alii-killed" | "alii-lost"
		| "alii-retreated" | "enemy-fled-from-alii" // older saved games only: no longer recorded
		| "free-attack-by-alii" | "waa-captured" | "waa-lost"
		| "alii-lost-duel" // both aliʻi fell in single combat: the −3 is waived
		| "duel-declined" | "duel-dishonoured";
	where: RegionId;
	by?: PlayerId; // alii-lost: who killed it
	weight?: number; // waa-captured / waa-lost: a peleleu counts as 2
}

// ---- Makahiki: mana, income, hiring and placement ----

// What a player receives free this Makahiki, to place along with what they hire
export interface Grant {
	units: UnitType[];
	waa: WaaType[];
	trainingGround: boolean; // place a new lua training ground
}

// One player's hiring and placement, submitted at once
export interface HiringOrder {
	hire: Partial<Record<UnitType | WaaType, number>>; // what to buy; costs must add up to exactly their puaʻa
	units: { moku: RegionId; type: UnitType }[]; // where every new unit goes (hired and free)
	waa: { moku: RegionId; sea: RegionId; type: WaaType }[]; // every new waʻa, on a beach of one of their moku
	trainingGround?: RegionId;
	promote?: UnitId | "wait"; // a player without an aliʻi: which unit becomes aliʻi, or wait a round (once)
}

export interface ManaLine {
	label: string;
	change: number;
}

export interface ManaReport {
	before: number;
	change: number;
	after: number; // after any reset for a new aliʻi
	lines: ManaLine[];
	effects: string[]; // what the drop or the levels brought
	income: { moku: number; level: number; drop: number; total: number };
	ateThePig?: boolean; // one puaʻa, nothing to spend it on
	newAlii?: boolean; // the aliʻi died: the successor starts again at mana 0
	promotion?: Promotion; // no aliʻi: who could take over at the end of the Makahiki
}

// A player without an aliʻi: who could take over, and whether they may wait a round
export interface Promotion {
	units: UnitId[];
	canDefer: boolean;
}

export type Phase =
	| { name: "draft"; submitted: Record<PlayerId, RegionId[]> } // ranked lists of moku, best first
	| { name: "setup"; submitted: Record<PlayerId, SetupOrder> }
	| { name: "kauwela"; submitted: Record<PlayerId, KauwelaOrders> }
	| { name: "makahiki"; step: "consolidation"; submitted: Record<PlayerId, KauwelaOrders> }
	| { name: "makahiki"; step: "hiring"; submitted: Record<PlayerId, HiringOrder>; grants: Record<PlayerId, Grant>; promotions?: Record<PlayerId, Promotion> }
	| { name: "over"; winner: PlayerId | null };

export interface LogEntry {
	round: number;
	text: string;
	step?: string; // e.g. "Naval 2", "Land 1" during Kauwela resolution
}

// Positions after each resolution step, so every player can watch the Kauwela play out
// ---- Battle reports: every die rolled in a battle, for playing it back ----
export type BattleOutcome = "attacker" | "defender" | "attacker-withdrew" | "defender-withdrew" | "both-destroyed" | "undecided" | "duel-drawn";

// Champions' single combat, die by die
export interface DuelRoll {
	side: "a" | "d";
	kind: "trip" | "missile" | "strike";
	roll: number;
	need: number;
	hit: boolean;
	severity?: number; // the d12 for how bad the hit is
	damage?: number; // 1 minor … 5 critical
}

export interface DuelReport {
	kind: "alii" | "champion";
	challenger: "a" | "d";
	a: { id: UnitId; type: UnitType; hp: number };
	d: { id: UnitId; type: UnitType; hp: number };
	invasion?: boolean;
	rounds: { round: number; rolls: DuelRoll[]; hpA: number; hpD: number; tripped?: ("a" | "d")[] }[];
	winner: "a" | "d" | "both-died" | "none";
	aftermath?: string; // what the armies did: honoured, fought on, pressed on, withdrew
}

export interface DieRoll {
	side: "a" | "d"; // attacker or defender
	unit: UnitId;
	type: UnitType;
	roll: number; // d12
	need: number; // hits on roll >= need
	hit: boolean;
	does?: "trip" | "finish"; // pīkoi: trips in the missile phase, finishes off the tripped unit in melee
	target?: UnitId; // the unit tripped or finished off
}

export interface BattlePhase {
	round: number; // 0 = the defenders' free attack on a landing
	name: "Missile" | "Melee" | "Naval";
	rolls: DieRoll[];
	aDead: UnitId[]; // casualties from this phase
	dDead: UnitId[];
	tripped?: UnitId[]; // knocked down by pīkoi: they don't strike in this round's melee
	notes?: string[]; // break-offs, escapes
}

export interface BattleReport {
	kind: "land" | "naval";
	where: RegionId;
	attacker: PlayerId;
	defender: PlayerId;
	invasion?: boolean; // a landing from the sea
	from?: RegionId; // where the attackers came from: a moku, or for a landing a sea zone (not in older replays)
	attackers: { id: UnitId; type: UnitType }[];
	defenders: { id: UnitId; type: UnitType }[];
	phases: BattlePhase[];
	outcome: BattleOutcome;
	duel?: DuelReport; // single combat before (or instead of) the battle
	declined?: "a" | "d"; // a challenge that was declined
}

export interface ReplayFrame {
	label: string; // the step this frame belongs to ("Start", "Step 1", "Waʻa", "Land"); consecutive frames with the same label make up one step
	player?: PlayerId; // whose waʻa action or land move this frame shows
	battles?: RegionId[]; // where fighting happened in this frame
	fights?: BattleReport[]; // the battles themselves, die by die
	units: Record<UnitId, Unit>;
	waa: Record<WaaId, Waa>;
	owner: Record<RegionId, PlayerId | null>;
	log: string[];
}

// The board at the end of a season, packed small for the recap (see history.ts)
export interface Season {
	round: number;
	stage: "start" | "kauwela" | "makahiki";
	owner: string; // one character for each moku: the holder's number, or "-"
	units?: string; // left out for seasons worked out from an older game's log
	waa?: string;
	mana?: number[];
	out: PlayerId[];
	marks: Highlight[];
}

// Something worth pausing on in the recap
export interface Highlight {
	text: string;
	at: RegionId[];
	kind: "battle" | "alii" | "island" | "out" | "lead" | "win";
}

export interface GameState {
	schemaVersion: 1;
	rng: Rng;
	round: number;
	phase: Phase;
	players: Player[];
	turnOrder: PlayerId[]; // priority order for the current round, highest mana first
	owner: Record<RegionId, PlayerId | null>; // moku control
	units: Record<UnitId, Unit>;
	waa: Record<WaaId, Waa>;
	nextId: number;
	log: LogEntry[];
	options?: GameOptions;
	draft?: { order: PlayerId[]; picks: { player: PlayerId; moku: RegionId; choice: number | null }[] }; // how a ranked deal went (choice: place on the list; null = by neighbours)
	events?: GameEvent[];
	history?: Season[]; // every season so far, for the recap
	makahiki?: { round: number; reports: Record<PlayerId, ManaReport> }; // the latest mana and income, for the hiring screen
	replay?: { round: number; title: string; frames: ReplayFrame[] }; // the latest resolution, for watching
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
