// The game in the browser. Hot-seat: every player plans in turn on one screen, and the
// browser runs the rules. Online: each player has their own, and the game server runs the
// rules and sends each one only what they may see (see "online games" below).

import { hasBeach, isPlanet, WRAP, WRAP_CORNERS, planetLink, type Corner, landNeighbours, moku, region, sea, seaNeighbours, MOKU, PRINCIPAL_MOKU, type RegionId } from "./engine/board";
import { submitForBot } from "./engine/online";
import {
	aliiCommand, aliiCommandText, aliiMoveCount, BASE_WAA_RANGE, emptyOrders, inlandLimit, placeOfWaa, WAA_ACTION_LIMIT, waaSteps, pendingKauwelaPlayers, previewOrders, submitKauwela, waaRange,
	waaActionLimit, withdrawKauwela,
} from "./engine/kauwela";
import {
	applyHiringOrder, canHire, costOf, emptyHiring, grantFor, hireCost, pendingConsolidationPlayers, pendingHiringPlayers, placementRoom,
	placementPool, previewConsolidation, promotionFor, submitConsolidation, submitHiring, validateHiring, withdrawConsolidation, withdrawHiring,
} from "./engine/makahiki";
import { mokuHeld, seasonBoard, seasonName, seasonsOf } from "./engine/history";
import { describeCandidate } from "./engine/mana";
import { ALII_ESCORT, HIREABLE_UNITS, PLAYER_COLOURS, SETUP_EXTRA_UNITS, SETUP_MAX_EXTRA_PER_MOKU, UNIT_STATS, VICTORY_MOKU, WAA_STATS, type UnitType, type WaaType } from "./engine/rules";
import { DEFAULT_STANDING } from "./engine/battles";
import { DEFAULT_COMBAT_ORDERS, estimateLand, type Estimate } from "./engine/combat";
import {
	draftMinimum, draftShare, newGame, pendingDraftPlayers, pendingSetupPlayers, submitDraft, submitSetup, validateDraft, validateSetupOrder,
	withdrawDraft, withdrawSetup,
} from "./engine/setup";
import { addUnit, addWaa, aliiOf, clone, mokuOwnedBy, upgradeState, unitsInMoku, unitsOnWaa } from "./engine/state";
import type { BattleReport, DuelChallenge, GameOptions, GameState, HiringOrder, InvadedResponse, KauwelaOrders, LandMove, NavalStance, PlayerId, ReplayFrame, Season, SetupOrder, StandingOrders, Unit, UnitId, WaaAction, WaaId } from "./engine/types";
import { makeCloud, type GameProgress, type UsageReport } from "./cloud";
import { gamesDialog, joinDialog, lobbyDialog, onlinePanel, type GameRow, type GameView, type JoinInfo, type LocalRow } from "./ui/onlineView";
import { seaPath } from "./ui/seaPath";
import { BattleBox, iconUrl, regionBox } from "./ui/battleView";
import { beachPoint, fullView, iconFor, labelPoint, renderBoard, startMovers, waaIcon, waaPoint, waaStacks, type Mover, type Route, type ViewBox } from "./ui/boardView";
import "./style.css";

const params = new URLSearchParams(location.search);
let seed = Number(params.get("seed") ?? Date.now() % 1_000_000);
const playerCount = Number(params.get("players") ?? 4);
const NAMES = ["Kalani", "Pat", "Dennis", "Adam", "Solomon", "Rich", "Shawn"];
// Each default player's usual colour: green, blue, orange, purple, red, gold, teal
const DEFAULT_COLOURS = ["#3aa35b", "#2f7fd8", "#e07b2c", "#8e4fc9", "#d94c3d", "#e0b52c", "#2bb3b1"];

const UNIT_ORDER: UnitType[] = ["alii", "lua", "koa", "maa", "ihe", "pikoi", "pololu"];

// Replay timing in ms, per speed
// (hold is the pause on a frame; each extra log line, e.g. a battle's rounds, adds perLine, up to 6 lines)
const SPEEDS = { slow: { move: 1400, hold: 2200, perLine: 450 }, normal: { move: 900, hold: 1300, perLine: 300 }, fast: { move: 450, hold: 600, perLine: 150 } };
type Speed = keyof typeof SPEEDS;
// "moves": each waʻa action and land move in turn; "steps": everything in a step at once
type ReplayMode = "moves" | "steps";
// time per battle phase in the battle box
const PHASE_MS: Record<Speed, number> = { slow: 2400, normal: 1500, fast: 750 };
const BATTLE_BOX_W = 470; // keep in step with #battle in style.css

// ---------- state ----------

// A player's starting units as they're being placed (the aliʻi comes with its escort and waʻa)
interface SetupDraft {
	placements: SetupOrder["placements"];
	aliiMoku?: RegionId;
	aliiBeach?: RegionId;
}

// The new-game screen's choices
interface NewGameSettings {
	names: string[];
	colours: string[];
	options: GameOptions;
	seed: number | null; // null: a random seed
}

const COLOUR_NAMES: Record<string, string> = {
	"#d94c3d": "Red", "#2f7fd8": "Blue", "#e0b52c": "Gold", "#3aa35b": "Green", "#8e4fc9": "Purple", "#e07b2c": "Orange", "#2bb3b1": "Teal",
};

// Links with ?players=N (and optionally &seed, &deal=ranked, &place=players) start a game
// straight away, as before: random deal and random placement unless asked otherwise.
// Without them, the new-game screen opens.
const quickStart = params.has("players");
let ngForm = {
	count: playerCount,
	names: NAMES.slice(),
	colours: DEFAULT_COLOURS.slice(),
	deal: "random" as GameOptions["deal"],
	placement: "players" as GameOptions["placement"],
	privacy: true,
	planet: false,
	seed: "",
	error: "",
	// online games
	online: false,
	title: "",
	kinds: ["me", "invite", "invite", "invite", "invite", "invite", "invite"] as ("me" | "invite" | "computer")[],
	emails: ["", "", "", "", "", "", ""],
	remind: "2",
	takeover: "7",
	standIn: "careful",
};
let newGameOpen = false;
// The opening screen: the main menu, over everything but the dialogs opened from it
let menuOpen = !quickStart;
let menuError: string | null = null;
let signInOpen = false; // the sign-in dialog, asked for from the menu

let game: GameState = startGame(quickStart
	? {
		names: NAMES.slice(0, playerCount),
		colours: DEFAULT_COLOURS.slice(0, playerCount),
		options: { deal: params.get("deal") === "ranked" ? "ranked" : "random", placement: params.get("place") === "players" ? "players" : "random", hotseatPrivacy: params.get("private") === "1" },
		seed,
	}
	: { names: NAMES.slice(0, 4), colours: DEFAULT_COLOURS.slice(0, 4), options: { deal: "ranked", placement: "players", hotseatPrivacy: false }, seed }); // an empty board behind the new-game screen
let planner: PlayerId | null = null; // whose orders are being entered
let kDrafts: Record<PlayerId, KauwelaOrders> = {}; // Kauwela orders being entered (kept after submitting, for withdrawing)
let cDrafts: Record<PlayerId, KauwelaOrders> = {}; // Makahiki consolidation orders
let hDrafts: Record<PlayerId, HiringOrder> = {}; // Makahiki hiring and placement
let dDrafts: Record<PlayerId, RegionId[]> = {}; // ranked lists of moku (ranked deal)
let sDrafts: Record<PlayerId, SetupDraft> = {}; // starting units being placed
let handover: PlayerId | null = null; // hot-seat privacy: waiting for this player to take the computer
let selectedMoku: RegionId | null = null;
let selectedWaa: WaaId | null = null;
let fleetSel: WaaId[] | null = null; // several waʻa given orders together
let stack: { ids: WaaId[]; picks: typeof picks; from: RegionId | null } | null = null; // a stack of waʻa clicked: which one? (picks: units waiting to board)
let picks: Partial<Record<UnitType, number>> = {};
let mode:
	| { kind: "idle" }
	| { kind: "path"; units: UnitId[]; from: RegionId; path: RegionId[]; limit: number; fromLanding?: boolean; waa?: WaaId; joinBase?: UnitId[] }
	| { kind: "waaShore"; waa: WaaId; moku: RegionId } // at sea, a shore chosen: beach, land some, or take some aboard?
	| { kind: "waaUnits"; waa: WaaId; op: "embark" | "land"; moku: RegionId }
	| { kind: "place"; what: "unit"; type: UnitType }
	| { kind: "place"; what: "waa"; type: WaaType; moku?: RegionId } // moku: chosen, now choosing its beach
	| { kind: "place"; what: "ground" }
	| { kind: "place"; what: "setup"; type: UnitType } // a starting unit
	| { kind: "place"; what: "alii"; moku?: RegionId } = { kind: "idle" }; // moku: chosen, now choosing its waʻa's beach
// the orders window: the orders as they were when it opened, for taking changes back
let windowStart: KauwelaOrders | null = null;
let windowNote: string | null = null; // a one-time remark in the window
let defenceOpen = false; // "If enemies land here" expanded
let showFinished = false; // the finished games in "My games"
let showBots = false; // the computer players in an online game's panel
let stanceOpen = false; // "If it meets enemy waʻa" expanded
let confirming = false; // review-and-submit dialog open
let standingOpen = false; // standing orders section expanded
let alertBox: string | null = null;
let playback: {
	all: ReplayFrame[];
	frames: ReplayFrame[];
	i: number;
	moveI: number; // the move you were on before switching to whole steps
	playing: boolean;
	speed: Speed;
	timer: number | null;
	token: number; // bumped to cancel an animation in progress
	battle: BattleBox | null; // the battle being shown
	busy: boolean; // a move is being shown (gliding, sliding or fighting)
	during: GameState | null; // the board shown while battles play (before their outcome)
} | null = null;
// The recap: the whole game so far, a season at a time
let recap: { seasons: Season[]; i: number; playing: boolean; timer: number | null } | null = null;
let recapSpeed: Speed = "normal";
let showBattles = true; // play battles out in the battle box
let replayMode: ReplayMode = "moves"; // kept between replays
const view = fullView();

function startGame(settings: NewGameSettings): GameState {
	seed = settings.seed ?? Math.floor(Math.random() * 1_000_000);
	const s = newGame(settings.names, seed, settings.options);
	s.players.forEach((p, i) => (p.colour = settings.colours[i]));
	return s;
}

// In a game on this computer: the players the computer plays
const isBot = (p: PlayerId) => !online && !!game.options?.computers?.includes(p);
const people = () => game.players.filter((p) => !p.eliminated && !isBot(p.id));

const inDraft = () => game.phase.name === "draft";
const inSetup = () => game.phase.name === "setup";
// On one screen, keep each player's orders from the others: a hand-over screen between
// players, and another player's tab only behind it
const privacyOn = () => !!game.options?.hotseatPrivacy && game.phase.name !== "over" && people().length > 1;

// Hand the computer to the next player still to submit
function nextPlanner(): void {
	if (online) {
		// my own seats only: one still to submit, else the one I was looking at
		const mine = game.turnOrder.filter((p) => online!.mine.includes(p));
		const waiting = pending();
		planner = mine.find((p) => waiting.includes(p)) ?? (planner !== null && mine.includes(planner) ? planner : mine[0] ?? null);
		handover = null;
		return;
	}
	computersPlay();
	planner = pending().find((p) => !isBot(p)) ?? null;
	handover = privacyOn() ? planner : null;
}

// The computer players give their orders as soon as a turn begins, unseen, so everyone else
// is only waiting on people. If that settles the turn (the people had nothing to do), what
// happened is kept to be watched. With no people left in the game it waits to be told to
// play on, a round at a time.
function computersPlay(on = false): void {
	for (let guard = 0; guard < 100 && !online; guard++) {
		const pid = pending().find(isBot);
		if (pid === undefined || (!people().length && !on)) return;
		const before = phaseKey(game);
		const replay = game.replay;
		game = submitForBot(game, pid, { state: (seed * 31 + game.round * 977 + pid * 131 + before.length) >>> 0 }, true);
		if (phaseKey(game) === before) continue;
		forgetDrafts(before);
		if (game.replay && game.replay !== replay && !/^(draft|setup)$/.test(before)) replayQueue.push(game.replay);
		if (!people().length && before === "makahiki-hiring") return;
	}
}

// With no people left in a game on this computer (every side played by the computer, or every
// person out), the computers can be watched playing on, round after round, or the game
// finished at once
let watching = false; // playing on by itself, each round's replays one after another
let finishing = false; // playing straight to the end, without replays
const watchable = () => !online && !people().length && game.phase.name !== "over";

// The next round, and its replays; when watching, the one after follows once they've played
function playOn(): void {
	computersPlay(true);
	if (nextReplay()) return draw();
	if (watching && watchable()) window.setTimeout(() => watching && !playback && watchable() && playOn(), 800);
	draw();
}

// Every round to the end, without replays, a round at a time so the page keeps drawing
async function finishGame(): Promise<void> {
	watching = false;
	finishing = true;
	endPlayback();
	replayQueue = [];
	draw();
	for (let guard = 0; guard < 200 && finishing && watchable(); guard++) {
		computersPlay(true);
		replayQueue = [];
		draw();
		await new Promise((res) => window.setTimeout(res, 30));
	}
	finishing = false;
	nextPlanner();
	draw();
}

// Orders being worked on are done with once their turn has been played out
function forgetDrafts(turn: string): void {
	if (turn === "draft") dDrafts = {};
	if (turn === "setup") sDrafts = {};
	if (turn === "kauwela") kDrafts = {};
	if (turn === "makahiki-consolidation") cDrafts = {};
	if (turn === "makahiki-hiring") hDrafts = {};
}
// The online game being shown, if any (see "online games")
let online: GameView | null = null;
let onlineKey: string | null = null; // watching with a view-only link
let onlineDialog: null | "games" | "opening" = null;
// Moving the game on this computer online: who plays each seat there
let moving: { title: string; kinds: ("me" | "invite" | "computer")[]; emails: string[]; standIn: "careful" | "bold"; error: string } | null = null;
let gameRows: GameRow[] | null = null;
let joining: JoinInfo | null = null;
let onlineBusy = false; // waiting for the server
let onlineError: string | null = null;
let onlineInfo: string | null = null;
let onlineConfirm: string | null = null; // something asked for that needs a second click
let onlineToken = 0; // goes up with each view taken in, so an older one can't overwrite it
let checking = false;
let replayQueue: NonNullable<GameState["replay"]>[] = [];
let pendingLink: { join: string | null; id: string | null; key: string | null } | null = null;
let rewatching: PlayerId | null = null; // a player watching the last replay again, mid-planning

// ---------- saving ----------
// The game is saved in the browser after every change, so a reload or a closed tab
// loses nothing; it can also be saved to a file and loaded on another computer.
// Quick-start links (testing) never save, so they can't overwrite a real game.

const SAVE_KEY = "alii-ai-moku:save";

interface SaveFile {
	app: "alii-ai-moku";
	version: 1;
	savedAt: string; // ISO date and time
	seed: number;
	game: GameState;
	recordId?: string; // this game's usage record, when it was started signed in
	drafts?: {
		kauwela?: Record<PlayerId, KauwelaOrders>;
		consolidation?: Record<PlayerId, KauwelaOrders>;
		hiring?: Record<PlayerId, HiringOrder>;
		ranking?: Record<PlayerId, RegionId[]>;
		setup?: Record<PlayerId, SetupDraft>;
	};
}

// Finished games on this computer go to a list of their own, without the last replay
const FINISHED_KEY = "alii-ai-moku:finished";
const FINISHED_MOST = 20;

const sameGame = (a: SaveFile, b: SaveFile) => a.seed === b.seed && a.game.players.map((p) => p.name).join() === b.game.players.map((p) => p.name).join() && JSON.stringify(a.game.log[0]) === JSON.stringify(b.game.log[0]);
const finishedId = (s: SaveFile) => `f${s.seed}-${s.game.round}-${s.game.log.length}`;

function finishedGames(): SaveFile[] {
	try {
		const list = JSON.parse(localStorage.getItem(FINISHED_KEY) ?? "[]") as unknown;
		return Array.isArray(list) ? list.map((x) => parseSave(JSON.stringify(x))).filter((x): x is SaveFile => typeof x !== "string") : [];
	} catch {
		return [];
	}
}

// Keep as many as there's room for, newest first. False if not even the newest fits.
function keepFinished(list: SaveFile[]): boolean {
	for (let n = Math.min(list.length, FINISHED_MOST); n >= 0; n--) {
		try {
			localStorage.setItem(FINISHED_KEY, JSON.stringify(list.slice(0, n)));
			return n > 0 || !list.length;
		} catch {
			// out of space: let the oldest go
		}
	}
	return false;
}

// Move a finished game to the list, and out of the place for the game in progress
function fileFinished(save: SaveFile): void {
	const id = finishedId(save);
	const list = finishedGames();
	if (!list.some((x) => finishedId(x) === id)) {
		const { replay: _, ...rest } = save.game;
		if (!keepFinished([{ ...save, drafts: undefined, game: rest }, ...list])) return;
	}
	const current = storedSave();
	if (current && sameGame(current, save)) localStorage.removeItem(SAVE_KEY);
}

let realGame = false; // a game worth saving (not the empty board behind the first new-game screen, nor a quick start)
let notice: string | null = null; // a one-time message at the top of the panel
let saveTimer: number | null = null;
let saveWarned = false;

function saveData(): SaveFile {
	return {
		app: "alii-ai-moku",
		version: 1,
		savedAt: new Date().toISOString(),
		seed,
		game,
		recordId: recordId ?? undefined,
		drafts: { kauwela: kDrafts, consolidation: cDrafts, hiring: hDrafts, ranking: dDrafts, setup: sDrafts },
	};
}

function writeAutosave(): void {
	saveTimer = null;
	if (!realGame) return;
	const data = saveData();
	if (game.phase.name === "over") return fileFinished(data);
	try {
		localStorage.setItem(SAVE_KEY, JSON.stringify(data));
	} catch {
		// most likely out of space: the replay is the bulky part, and can be dropped
		try {
			localStorage.setItem(SAVE_KEY, JSON.stringify({ ...data, game: { ...data.game, replay: undefined } }));
		} catch {
			if (!saveWarned) notice = "This browser couldn't save the game automatically. Use \"save to file\" to keep it.";
			saveWarned = true;
		}
	}
}

// Save shortly after a change (several changes in quick succession make one save)
function scheduleAutosave(): void {
	if (!realGame || saveTimer !== null) return;
	saveTimer = window.setTimeout(writeAutosave, 400);
}

// A saved game read from the browser or a file, checked enough to be safe to load
function parseSave(text: string): SaveFile | string {
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		return "That file isn't an Aliʻi Ai Moku saved game (it couldn't be read).";
	}
	const d = data as Partial<SaveFile> & Partial<GameState>;
	// a bare game state (from the test tools) is accepted too
	const save: Partial<SaveFile> = d.app === "alii-ai-moku" ? d : { app: "alii-ai-moku", version: 1, savedAt: "", seed, game: d as GameState };
	const g = save.game as Partial<GameState> | undefined;
	if (!g || g.schemaVersion !== 1 || !Array.isArray(g.players) || !g.phase || typeof g.owner !== "object" || typeof g.units !== "object") {
		return "That file isn't an Aliʻi Ai Moku saved game.";
	}
	return save as SaveFile;
}

function applySave(save: SaveFile): void {
	dropOnline();
	endPlayback();
	game = upgradeState(save.game);
	seed = typeof save.seed === "number" ? save.seed : seed;
	kDrafts = save.drafts?.kauwela ?? {};
	cDrafts = save.drafts?.consolidation ?? {};
	hDrafts = save.drafts?.hiring ?? {};
	dDrafts = save.drafts?.ranking ?? {};
	sDrafts = save.drafts?.setup ?? {};
	recordId = typeof save.recordId === "string" ? save.recordId : null;
	recordSynced = "";
	realGame = true;
	newGameOpen = false;
	confirming = false;
	resetSelection();
	nextPlanner();
}

function describeSave(save: SaveFile): string {
	const g = save.game;
	const when = save.savedAt ? new Date(save.savedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
	const stage = g.phase.name === "draft" || g.phase.name === "setup" ? "setup" : g.phase.name === "over" ? "finished" : `round ${g.round}`;
	return `${g.players.map((p) => p.name).join(", ")}: ${stage}${when ? `, saved ${when}` : ""}`;
}

function saveToFile(): void {
	const data = saveData();
	const stage = game.phase.name === "draft" || game.phase.name === "setup" ? "setup" : game.phase.name === "over" ? "finished" : `round-${game.round}`;
	const day = new Date().toISOString().slice(0, 10);
	const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
	const a = document.createElement("a");
	a.href = URL.createObjectURL(blob);
	a.download = `alii-ai-moku-${stage}-${day}.json`;
	document.body.appendChild(a);
	a.click();
	a.remove();
	window.setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
	notice = `Saved to ${a.download} (in your downloads).`;
}

function loadFromFile(): void {
	const input = document.createElement("input");
	input.type = "file";
	input.accept = ".json,application/json";
	input.addEventListener("change", async () => {
		const file = input.files?.[0];
		if (!file) return;
		const save = parseSave(await file.text());
		if (typeof save === "string") {
			if (newGameOpen) ngForm.error = save;
			else if (menuOpen) menuError = save;
			else alertBox = save;
		} else {
			applySave(save);
			menuOpen = false;
			notice = `Loaded ${file.name}: ${describeSave(save)}.`;
		}
		draw();
	});
	input.click();
}

// ---------- accounts and usage records ----------
// On the published site players sign in (an emailed link or 6-digit code) before playing.
// Each game they start is recorded: setup choices, rounds reached, and whether it ended.
// The copy opened from disk has no sign-in and keeps no records.

const CONTACT_EMAIL = "a7ii.ai.moku@gmail.com"; // shown in the privacy note
const cloud = makeCloud();
// development copies skip sign-in for quick-start test links
const signInRequired = () => !onlineKey && cloud !== null && cloud.email() === null && !(import.meta.env.DEV && quickStart);
let signIn = { step: "email" as "email" | "code", email: "", code: "", busy: false, error: "", info: "", showPrivacy: false };
let infoDialog: null | "privacy" | "usage" = null;
let usageData: UsageReport | string | null = null;
let isAdminUser = false;
let deleteConfirm = false;
let recordId: string | null = null; // this game's usage record
let recordSynced = ""; // the progress last sent
let recordProblem: string | null = null; // why the last usage record couldn't be saved (shown to admins)

// Note whether a usage record was saved. Players aren't troubled with it: the game itself
// is unaffected. Redraws only when the message changes, since drawing can send a record.
function noteRecord(what: string, error: string | null): void {
	const problem = error === null ? null : `${what} couldn't be recorded: ${error}`;
	if (problem === recordProblem) return;
	recordProblem = problem;
	if (isAdminUser) draw();
}

// Count one visit per browser session. Marked as counted only once it is saved, so a
// visit that was refused is tried again the next time the page loads.
async function countVisit(): Promise<void> {
	if (!cloud) return;
	const KEY = "alii-ai-moku:visit";
	try {
		if (sessionStorage.getItem(KEY) !== null) return;
	} catch {
		// storage blocked: count the visit anyway
	}
	const error = await cloud.recordVisit();
	noteRecord("A visit", error);
	if (error !== null) return;
	try {
		sessionStorage.setItem(KEY, "1");
	} catch {
		// storage blocked: a reload will count again
	}
}

function gameProgress(): GameProgress {
	return {
		rounds: inDraft() || inSetup() ? 0 : game.round,
		ended: game.phase.name === "over",
		outcome: game.phase.name === "over" ? (game.phase.winner !== null ? "won" : "no-winner") : null,
	};
}

// Send the game's progress when it changes (a new round, the end)
function syncRecord(): void {
	if (online || !cloud || !recordId || !cloud.email()) return;
	const p = gameProgress();
	const key = JSON.stringify(p);
	if (key === recordSynced) return;
	recordSynced = key;
	void cloud.updateGame(recordId, p).then((error) => noteRecord("This game's progress", error));
}

function startRecord(): void {
	recordId = null;
	recordSynced = "";
	if (!cloud || !cloud.email()) return;
	recordId = crypto.randomUUID();
	const progress = gameProgress();
	recordSynced = JSON.stringify(progress);
	const o = game.options!;
	void cloud.startGame({ id: recordId, players: game.players.length, deal: o.deal, placement: o.placement, hotseat_privacy: o.hotseatPrivacy, rounds: progress.rounds })
		.then((error) => noteRecord("This game", error));
}

async function refreshAdmin(): Promise<void> {
	isAdminUser = cloud && cloud.email() ? await cloud.isAdmin() : false;
	draw();
}

async function sendSignIn(): Promise<void> {
	if (!cloud) return;
	const email = signIn.email.trim();
	if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
		signIn.error = "That doesn't look like an email address.";
		return draw();
	}
	signIn = { ...signIn, email, busy: true, error: "", info: "" };
	draw();
	const error = await cloud.sendCode(email);
	signIn.busy = false;
	if (error) signIn.error = error;
	else signIn = { ...signIn, step: "code", code: "", info: "" };
	draw();
}

async function verifySignIn(): Promise<void> {
	if (!cloud) return;
	const code = signIn.code.replace(/\s/g, "");
	if (!/^\d{6,10}$/.test(code)) {
		signIn.error = "The code is the number in the email (6 digits).";
		return draw();
	}
	signIn = { ...signIn, busy: true, error: "" };
	draw();
	const error = await cloud.verifyCode(signIn.email, code);
	signIn.busy = false;
	if (error) signIn.error = error;
	else {
		signIn = { step: "email", email: "", code: "", busy: false, error: "", info: "", showPrivacy: false };
		signInOpen = false;
	}
	draw();
}

async function openUsage(): Promise<void> {
	if (!cloud) return;
	infoDialog = "usage";
	usageData = null;
	draw();
	usageData = await cloud.usage();
	draw();
}

async function deleteAccount(): Promise<void> {
	if (!cloud) return;
	const error = await cloud.deleteAccount();
	deleteConfirm = false;
	if (error) notice = `Your account couldn't be deleted: ${error}`;
	else {
		infoDialog = null;
		if (online) leaveOnline();
		recordId = null;
		notice = "Your account has been deleted. Games saved in this browser are still here.";
	}
	draw();
}

function privacyText(): string {
	const contact = CONTACT_EMAIL ? `<a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>` : "Kalani";
	return `<p>Aliʻi Ai Moku is run by Kalani L. Chapman. To play here you sign in with your email address; there's no password.</p>
		<h3>What is kept</h3>
		<ul>
			<li>Your email address, and when your account was made and last used.</li>
			<li>For each game you start on one computer: when it started and last changed, the number of players, the setup choices, the rounds reached, and whether it finished. Not the players' names, and not the game itself, which stays in your browser.</li>
			<li>For online games: the whole game (the names players choose to use, their moves, and how it went), who hosts it and who holds each seat. The game server needs these to run it. Other players see the names used in the game, not email addresses. If a host types in your email address to invite you, it's kept only until you join, the game ends, or the game is cancelled (at most 60 days if it never starts).</li>
			<li>You can delete an online game, or leave it, under "My games". A game no one else is playing in is deleted completely. If others are playing, they keep the game, and the computer takes your seat.</li>
			<li>A count of visits to the site: the time, and whether the visitor was signed in. Nothing that identifies anyone.</li>
		</ul>
		<h3>Why</h3>
		<p>To sign you in, to send you sign-in emails, to run online games and email you when it's your turn (you can turn those off in each game), and so Kalani can see how many people play and how far games get.</p>
		<h3>Where it's kept</h3>
		<p>With Supabase, in Sydney, Australia. Emails are sent through Gmail (Google). Both hold it on Kalani's behalf. It isn't shared, sold, or used for anything else.</p>
		<h3>Your choices</h3>
		<p>You can ask to see or correct what's held about you by contacting ${contact}. You can delete your account here at any time: your email address is removed, and your game records are kept without it. In online games still being played, the computer takes over your seat.</p>
		<p class="hint">Games played on one computer are saved in that browser, and that copy never leaves it.</p>`;
}

function signInDialog(): string {
	const s = signIn;
	let body: string;
	if (s.step === "email") {
		body = `<p>Enter your email address and we'll send you a sign-in link and a 6-digit code. There's no password.</p>
			<input id="si-email" type="email" autocomplete="email" value="${esc(s.email)}" placeholder="you@example.com" aria-label="Email address" ${s.busy ? "disabled" : ""} />
			${s.error ? `<div class="errors"><p>${esc(s.error)}</p></div>` : ""}
			<div class="dialog-buttons"><button class="primary" data-act="si-send" ${s.busy ? "disabled" : ""}>${s.busy ? "Sending…" : "Email me a sign-in link"}</button></div>`;
	} else {
		body = `<p>Check your email: we've sent a sign-in link and a 6-digit code to <b>${esc(s.email)}</b>. Click the link in the email, or type the code here.</p>
			<input id="si-code" inputmode="numeric" autocomplete="one-time-code" maxlength="8" value="${esc(s.code)}" placeholder="123456" aria-label="6-digit code" ${s.busy ? "disabled" : ""} />
			${s.error ? `<div class="errors"><p>${esc(s.error)}</p></div>` : ""}
			<p class="hint">Nothing after a few minutes? Check your spam or junk folder.</p>
			<div class="dialog-buttons">
				<button data-act="si-back" ${s.busy ? "disabled" : ""}>Use a different address</button>
				<button data-act="si-send" ${s.busy ? "disabled" : ""}>Send another</button>
				<button class="primary" data-act="si-verify" ${s.busy ? "disabled" : ""}>${s.busy ? "Signing in…" : "Sign in"}</button>
			</div>`;
	}
	return `<div class="dialog signin" role="dialog" aria-modal="true">
		<h2>Aliʻi Ai Moku</h2>
		<h3>Sign in to play</h3>
		${body}
		<p class="hint">We keep your email address, a record of the games you start, and the online games you play. <button class="link" data-act="si-privacy">${s.showPrivacy ? "Hide the details" : "Privacy details"}</button></p>
		${s.showPrivacy ? `<div class="privacy">${privacyText()}</div>` : ""}
		${menuOpen ? `<div class="dialog-buttons"><button data-act="si-close">Back to the menu</button></div>` : ""}
		<p class="copyright">Aliʻi Ai Moku™ was created by Kalani L. Chapman ©</p>
	</div>`;
}

function privacyDialog(): string {
	const email = cloud?.email();
	let account = "";
	if (email) {
		account = deleteConfirm
			? `<div class="errors"><p>Delete your account (${esc(email)})? This can't be undone. Games saved in this browser stay here.</p></div>
				<div class="dialog-buttons"><button data-act="delete-cancel">Cancel</button><button class="primary danger" data-act="delete-account">Yes, delete my account</button></div>`
			: `<h3>Your account</h3><p>Signed in as <b>${esc(email)}</b>.</p><button data-act="delete-ask">Delete my account…</button>`;
	}
	return `<div class="dialog privacy-dialog" role="dialog" aria-modal="true">
		<h2>Privacy</h2>
		${privacyText()}
		${account}
		<div class="dialog-buttons"><button class="primary" data-act="info-close">Close</button></div>
	</div>`;
}

function usageDialog(): string {
	const when = (t: string | null) => (t ? new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "");
	let body: string;
	if (usageData === null) body = `<p class="hint">Loading…</p>`;
	else if (typeof usageData === "string") body = `<div class="errors"><p>${esc(usageData)}</p></div>`;
	else {
		const u = usageData;
		const finished = u.games.filter((g) => g.ended_at).length;
		const recent = u.visits.filter((v) => Date.now() - new Date(v.day).getTime() < 30 * 86400_000).reduce((n, v) => n + v.visits, 0);
		body = `<p><b>${u.users.length}</b> accounts · <b>${u.games.length}</b> games (${finished} finished) · <b>${recent}</b> visits in the last 30 days</p>
			<h3>Accounts</h3>
			<table class="usage"><tr><th>Email</th><th>Joined</th><th>Last signed in</th><th>Games</th></tr>
			${u.users.map((x) => `<tr><td>${esc(x.email)}</td><td>${when(x.created)}</td><td>${when(x.last_sign_in)}</td><td>${x.games}</td></tr>`).join("")}</table>
			<h3>Games</h3>
			<table class="usage"><tr><th>Started</th><th>Host</th><th>Players</th><th>Setup</th><th>Round</th><th>Ended</th></tr>
			${u.games.map((g) => `<tr><td>${when(g.started_at)}</td><td>${esc(g.host ?? "(deleted account)")}</td><td>${g.players}</td><td>${g.deal} deal, ${g.placement === "players" ? "placed by players" : "random placement"}${g.hotseat_privacy ? "" : ", no secrecy"}</td><td>${g.rounds || "setup"}</td><td>${g.ended_at ? `${when(g.ended_at)}${g.outcome === "won" ? " (won)" : ""}` : ""}</td></tr>`).join("")}</table>
			${u.online ? `<h3>Online games</h3>
			<table class="usage"><tr><th>Created</th><th>Host</th><th>Players</th><th>State</th><th>Round</th><th>Last change</th></tr>
			${u.online.map((g) => `<tr><td>${when(g.created_at)}</td><td>${esc(g.host ?? "(deleted account)")}</td><td>${g.players}${g.computers ? ` (${g.computers} computer)` : ""}</td><td>${g.status === "lobby" ? "waiting for players" : g.status === "over" ? "finished" : "playing"}</td><td>${g.round || ""}</td><td>${when(g.updated_at)}</td></tr>`).join("")}</table>` : ""}
			<h3>Visits by day</h3>
			<table class="usage"><tr><th>Day</th><th>Visits</th><th>Signed in</th></tr>
			${u.visits.slice(0, 30).map((v) => `<tr><td>${v.day}</td><td>${v.visits}</td><td>${v.signed_in}</td></tr>`).join("")}</table>`;
	}
	return `<div class="dialog usage-dialog" role="dialog" aria-modal="true">
		<h2>Usage</h2>
		${recordProblem ? `<div class="errors"><p>${esc(recordProblem)}</p></div>` : ""}
		${body}
		<div class="dialog-buttons"><button data-act="usage-refresh">Refresh</button><button class="primary" data-act="info-close">Close</button></div>
	</div>`;
}
const inKauwela = () => game.phase.name === "kauwela";
const inConsolidation = () => game.phase.name === "makahiki" && game.phase.step === "consolidation";
const inHiring = () => game.phase.name === "makahiki" && game.phase.step === "hiring";
const phaseKey = (s: GameState) => (s.phase.name === "makahiki" ? `makahiki-${s.phase.step}` : s.phase.name);

// in turn order, so hand-overs follow the tabs
const byTurn = (ids: PlayerId[]) => game.turnOrder.filter((p) => ids.includes(p));

function pending(): PlayerId[] {
	if (inDraft()) return byTurn(pendingDraftPlayers(game));
	if (inSetup()) return byTurn(pendingSetupPlayers(game));
	if (inKauwela()) return byTurn(pendingKauwelaPlayers(game));
	if (inConsolidation()) return byTurn(pendingConsolidationPlayers(game));
	if (inHiring()) return byTurn(pendingHiringPlayers(game));
	return [];
}

// The hiring and placement being entered
function hDraft(): HiringOrder {
	if (planner === null) return emptyHiring();
	return (hDrafts[planner] ??= emptyHiring());
}

function isSubmitted(pid: PlayerId): boolean {
	return !pending().includes(pid);
}

// The orders being entered for the current phase (Kauwela, or Makahiki consolidation)
function draft(): KauwelaOrders {
	if (planner === null) return emptyOrders();
	const drafts = inKauwela() ? kDrafts : cDrafts;
	if (!drafts[planner]) {
		drafts[planner] = emptyOrders();
		// standing orders go with consolidation too, for the rally points they carry
		if (inKauwela() || inConsolidation()) drafts[planner].standing = structuredClone(game.players[planner].standing ?? DEFAULT_STANDING);
		rallyMoves(drafts[planner]);
	}
	return drafts[planner];
}

// ---- rally points ----
// On an island where none of the player's land joined to the rally point borders anyone
// else's, their units elsewhere on it move towards it, leaving `keep` in each moku. The moves
// are added to the orders like any others (marked, so they can be made again when the rally
// point changes), and can be removed or replaced.

// The player's land joined to a moku by land, and whether any of it borders someone else's
function joinedLand(m: RegionId, pid: PlayerId): { moku: RegionId[]; border: boolean } {
	const owned = (x: RegionId) => game.owner[x] === pid;
	const out = [m];
	for (let i = 0; i < out.length; i++) for (const n of landNeighbours(out[i])) if (owned(n) && !out.includes(n)) out.push(n);
	return { moku: out, border: out.some((x) => landNeighbours(x).some((n) => !owned(n))) };
}

function rallyMoves(d: KauwelaOrders): void {
	d.land = d.land.filter((o) => !o.rally);
	const rally = d.standing?.rally;
	if (!rally || planner === null || !(inKauwela() || inConsolidation())) return;
	const pid = planner;
	const busy = new Set<UnitId>(d.land.flatMap((o) => o.units));
	for (const acts of Object.values(d.waa)) for (const a of acts) if (a.type === "embark" || a.type === "land") a.units.forEach((u) => busy.add(u));
	for (const { moku: target, keep = 0 } of Object.values(rally)) {
		if (game.owner[target] !== pid) continue;
		const land = joinedLand(target, pid);
		if (land.border) continue;
		// steps to the rally point
		const dist = new Map<RegionId, number>([[target, 0]]);
		for (const queue = [target]; queue.length; ) {
			const m = queue.shift()!;
			for (const n of landNeighbours(m)) if (land.moku.includes(n) && !dist.has(n)) {
				dist.set(n, dist.get(m)! + 1);
				queue.push(n);
			}
		}
		for (const m of land.moku) {
			if (m === target) continue;
			const here = unitsInMoku(game, m).filter((u) => u.owner === pid && !busy.has(u.id));
			// the cheapest stay behind; the aliʻi goes only with others
			const stay = here.filter((u) => u.type !== "alii").sort((a, b) => (UNIT_STATS[a.type].cost ?? 99) - (UNIT_STATS[b.type].cost ?? 99)).slice(0, keep);
			let go = here.filter((u) => !stay.includes(u));
			if (go.every((u) => u.type === "alii") && stay.length) go = [];
			if (!go.length) continue;
			const limit = inKauwela() && go.some((u) => u.type === "alii") ? aliiMoveCount(game.players[pid].mana) : 1;
			const path: RegionId[] = [];
			for (let at = m; path.length < limit && dist.get(at)! > 0; ) {
				at = landNeighbours(at).find((n) => dist.get(n) === dist.get(at)! - 1)!;
				path.push(at);
			}
			d.land.push({ units: go.map((u) => u.id), path, rally: true });
		}
	}
}

// Units given another order are taken out of the moves a rally point made for them
function releaseRally(ids: UnitId[]): void {
	const d = draft();
	d.land = d.land.flatMap((o) => (o.rally ? (o.units.some((u) => ids.includes(u)) ? (o.units.filter((u) => !ids.includes(u)).length ? [{ ...o, units: o.units.filter((u) => !ids.includes(u)) }] : []) : [o]) : [o]));
}

// The island's rally point, if there's one
const rallyOf = (island: string) => standing().rally?.[island];

function setRally(island: string, value: { moku: RegionId; keep?: number } | null): void {
	const d = draft();
	const st = (d.standing ??= structuredClone(DEFAULT_STANDING));
	const rally = { ...(st.rally ?? {}) };
	if (value) rally[island] = value;
	else delete rally[island];
	st.rally = rally;
	rallyMoves(d);
}

function standing(): StandingOrders {
	return draft().standing ?? DEFAULT_STANDING;
}

// ---------- battle estimates ----------

const estimateCache = new Map<string, Estimate>();

// Chance a planned attack takes the moku, from the forces there now. The enemy's standing
// orders aren't known, so they are assumed to be the defaults (free attack on landings).
function estimateAttack(attackers: Unit[], target: RegionId, landing: boolean): { est: Estimate; defenders: Unit[] } | null {
	if (planner === null) return null;
	const defenders = unitsInMoku(game, target).filter((u) => u.owner !== planner);
	if (!defenders.length || !attackers.length) return null;
	const key = `${attackers.map((u) => u.id).join()}|${defenders.map((u) => u.id).join()}|${landing}|${JSON.stringify(standing())}`;
	let est = estimateCache.get(key);
	if (!est) {
		const s = standing();
		const mine = { casualtyOrder: s.casualtyOrder };
		est = estimateLand(
			{ units: attackers.map((u) => ({ id: u.id, type: u.type })), orders: mine },
			{ units: defenders.map((u) => ({ id: u.id, type: u.type })), orders: DEFAULT_COMBAT_ORDERS },
			{ defenderFreeRound: landing },
		);
		estimateCache.set(key, est);
	}
	return { est, defenders };
}

function estimateText(attackers: Unit[], target: RegionId, landing: boolean): string {
	const r = estimateAttack(attackers, target, landing);
	if (!r) return "";
	const pct = Math.round(r.est.attackerWins * 100);
	const cls = pct >= 70 ? "good" : pct >= 40 ? "even" : "bad";
	const them = esc(game.players[r.defenders[0].owner].name);
	return `<div class="estimate ${cls}">⚔ vs ${tally(r.defenders)} (${them}): <b>${pct}% to take it</b>
		<span class="hint">Losses (average): you ${r.est.attackerLosses.toFixed(1)}, ${them} ${r.est.defenderLosses.toFixed(1)}${landing ? "; assumes they take the free attack" : ""}</span></div>`;
}

// The current player's orders played out on a copy of the board
function preview(orders: KauwelaOrders): { state: GameState; errors: string[]; aliiPlaces?: (string | null)[] } {
	if (planner === null) return { state: game, errors: [] };
	return inKauwela() ? previewOrders(game, planner, orders) : previewConsolidation(game, planner, orders);
}

function resetSelection(): void {
	selectedMoku = null;
	selectedWaa = null;
	stack = null;
	fleetSel = null;
	picks = {};
	mode = { kind: "idle" };
	windowNote = null;
}

// ---------- derived views of the plan ----------

// The board after this player's waʻa orders only
function navalPreview(): GameState {
	if (planner === null) return game;
	return preview({ waa: draft().waa, land: [] }).state;
}

function planErrors(): string[] {
	if (planner === null || !(inKauwela() || inConsolidation())) return [];
	return preview(draft()).errors;
}

// Units that can still be given a land move from a moku
function landMovable(mokuId: RegionId): Unit[] {
	if (planner === null) return [];
	const busy = new Set<UnitId>();
	const d = draft();
	d.land.forEach((m) => !m.rally && m.units.forEach((id) => busy.add(id)));
	// units planned to go aboard (or ashore from) a waʻa can't also march
	for (const actions of Object.values(d.waa)) for (const a of actions) if (a.type === "embark" || a.type === "land") a.units.forEach((id) => busy.add(id));
	return unitsInMoku(game, mokuId).filter((u) => u.owner === planner && !busy.has(u.id));
}

// Units a waʻa could take aboard from a moku, or put ashore, at the end of its current plan
function waaUnitPool(waaId: WaaId, op: "embark" | "land", mokuId: RegionId): Unit[] {
	const after = navalPreview();
	if (op === "land") return unitsOnWaa(after, waaId);
	// it goes aboard in the step its next action falls in (taking units aboard on a beach goes
	// with the launch)
	const w = game.waa[waaId];
	return embarkPool(mokuId, w ? waaSteps(w.position, draft().waa[waaId] ?? []).steps.filter((g) => g.some((a) => a.type !== "embark")).length : 0, waaId);
}

// The player's units in a moku when a waʻa takes them aboard in step `step` (counting from 0).
// Each step the waʻa act first, then every land move goes one moku, so those marching in have
// to have got there in an earlier step; those still to march on from there can't go aboard.
// (Moves to a rally point don't count: units in them are free to be given other orders.) Units
// other waʻa take aboard, or this one already has (`own`: its orders before this), aren't there.
function embarkPool(mokuId: RegionId, step: number, waaId: WaaId, own = draft().waa[waaId] ?? []): Unit[] {
	const land = draft().land.filter((o) => !o.rally);
	const before = land.map((m) => ({ ...m, path: m.path.slice(0, step) })).filter((m) => m.path.length);
	const waa = { ...Object.fromEntries(Object.entries(draft().waa).filter(([id]) => id !== waaId)), ...(own.length ? { [waaId]: own } : {}) };
	const at = preview({ ...draft(), waa, land: before }).state;
	const marching = new Set(land.filter((m) => m.path.length > step).flatMap((m) => m.units));
	return unitsInMoku(at, mokuId).filter((u) => u.owner === planner && !marching.has(u.id));
}

// After orders are taken back: units that won't be there to go aboard any more come out of
// the waʻa orders that took them aboard (and orders with no one left go)
function pruneEmbarks(): void {
	const d = draft();
	for (const [id, acts] of Object.entries(d.waa)) {
		const w = game.waa[id];
		if (!w) continue;
		const out: WaaAction[] = [];
		for (const a of acts) {
			if (a.type !== "embark") {
				out.push(a);
				continue;
			}
			const step = waaSteps(w.position, out).steps.filter((g) => g.some((x) => x.type !== "embark")).length;
			const there = new Set(embarkPool(a.moku, step, id, out).map((u) => u.id));
			const units = a.units.filter((u) => there.has(u));
			if (units.length) out.push({ ...a, units });
		}
		d.waa[id] = out;
		if (!out.length) delete d.waa[id];
	}
}

// Every unit in a pool picked, as many as there's room for, the strongest first
function allPicked(pool: Unit[], room = Infinity): typeof picks {
	const out: typeof picks = {};
	for (const t of UNIT_ORDER) {
		const n = Math.min(pool.filter((u) => u.type === t).length, room);
		if (n) out[t] = n;
		room -= n;
	}
	return out;
}

// Moving units on land: clicking one of your moku picks everyone there who can still move (the
// aliʻi too), so a second click on a neighbour sends them; clicking a unit on the map picks
// only that kind
const movingPhase = () => canPlan() && (inKauwela() || inConsolidation());

function selectMoku(id: RegionId, only?: UnitType): void {
	resetSelection();
	selectedMoku = id;
	openWindow();
	if (!movingPhase()) return;
	const pool = landMovable(id);
	picks = only ? { [only]: pool.filter((u) => u.type === only).length } : allPicked(pool);
	if (!pickedUnits(pool).length) picks = {};
}

function pickedUnits(pool: Unit[]): UnitId[] {
	const out: UnitId[] = [];
	for (const t of UNIT_ORDER) {
		const n = picks[t] ?? 0;
		out.push(...pool.filter((u) => u.type === t).slice(0, n).map((u) => u.id));
	}
	return out;
}

const waaMovesPlanned = (waaId: WaaId) => (draft().waa[waaId] ?? []).filter((a) => a.type === "move").length;
const waaActionsPlanned = (waaId: WaaId) => {
	const w = game.waa[waaId];
	return w ? waaSteps(w.position, draft().waa[waaId] ?? []).actionCount : 0;
};

// While planning, the map shows this player's plan played out: units and waʻa at their
// planned positions (drawn faded), with moku ownership left as it really is.
function planView(): { state: GameState; planned: Set<string> } {
	if (planner === null || handover !== null) return { state: game, planned: new Set() };
	if (inDraft()) return { state: game, planned: new Set() };
	if (inSetup()) return setupPreview();
	if (inHiring()) {
		// new units and waʻa where they're to be placed (faded)
		const after = clone(game);
		applyHiringOrder(after, planner, hDraft());
		const planned = new Set<string>([...Object.keys(after.units), ...Object.keys(after.waa)].filter((id) => !(id in game.units) && !(id in game.waa)));
		if (hDraft().trainingGround) planned.add(`tg:${planner}`);
		return { state: after, planned };
	}
	if (!inKauwela() && !inConsolidation()) return { state: game, planned: new Set() };
	const after = preview(draft()).state;
	after.owner = game.owner;
	const planned = new Set<string>();
	for (const u of Object.values(after.units)) {
		if (JSON.stringify(u.location) !== JSON.stringify(game.units[u.id]?.location)) planned.add(u.id);
	}
	for (const w of Object.values(after.waa)) {
		if (JSON.stringify(w.position) !== JSON.stringify(game.waa[w.id]?.position)) planned.add(w.id);
	}
	return { state: after, planned };
}

// Units picked in the selected moku, ready to move by clicking a neighbour
function pickedHere(): UnitId[] {
	if (mode.kind !== "idle" || !selectedMoku || selectedWaa) return [];
	return pickedUnits(landMovable(selectedMoku));
}

function targetsForMode(): Set<RegionId> {
	const t = new Set<RegionId>();
	if (mode.kind === "place") {
		if (planner === null) return t;
		const owned = mokuOwnedBy(game, planner);
		if (mode.what === "setup") {
			for (const m of owned) if (sDraft().placements.filter((x) => x.moku === m).length < SETUP_MAX_EXTRA_PER_MOKU) t.add(m);
			return t;
		}
		if (mode.what === "alii") {
			if (mode.moku) for (const b of moku(mode.moku).beaches) t.add(b.sea);
			for (const m of owned) if (m !== mode.moku) t.add(m);
			return t;
		}
		if (mode.what === "unit") {
			const total = placementPool(game, planner, hDraft().hire).units.length;
			for (const [m, room] of placementRoom(game, planner, total, hDraft().units)) if (room > 0) t.add(m);
		} else if (mode.what === "waa") {
			// step 2: the sea zones of the chosen moku's beaches (or another coastal moku, to change your mind)
			if (mode.moku) for (const b of moku(mode.moku).beaches) t.add(b.sea);
			for (const m of owned) if (moku(m).beaches.length && m !== mode.moku) t.add(m);
		} else for (const m of owned) t.add(m);
		return t;
	}
	if (mode.kind === "path" || pickedHere().length) {
		const last = mode.kind === "path" ? (mode.path.length ? mode.path[mode.path.length - 1] : mode.from) : selectedMoku!;
		for (const n of landTargets(last)) t.add(n);
	} else if (mode.kind === "waaShore" || mode.kind === "waaUnits") t.add(mode.moku);
	else if (mode.kind === "idle" && fleetSel && canPlan() && fleetTogether(fleetSel)) {
		const d = fleetDestinations(fleetSel);
		for (const x of [...d.seas, ...d.shores]) t.add(x);
	} else if (mode.kind === "idle" && selectedWaa && canPlan()) {
		const d = waaDestinations(selectedWaa);
		for (const x of [...d.seas, ...d.shores]) t.add(x);
	}
	return t;
}

// The way between two points through these sea zones, round any land: by the middle of each
// border crossed when there are several zones. On Planet Hawaiʻi, Kaʻapuni Honua Channel is in
// two corners of the board: a way that comes in at one corner and goes out at the other jumps
// across, marked by a point [NaN, NaN].
const JUMP: [number, number] = [NaN, NaN];
const cornerOf = (p: [number, number]): Corner => (p[0] < 800 ? "nw" : "se");
function voyage(from: [number, number], to: [number, number], seas: RegionId[]): [number, number][] {
	const pts: [number, number][] = [from];
	const here = () => pts[pts.length - 1];
	for (let i = 1; i < seas.length; i++) {
		const [a, b] = [seas[i - 1], seas[i]];
		const link = planetLink(a, b);
		// out of the channel at the other corner from the one it came in by
		if (link && a === WRAP && cornerOf(here()) !== link.corner) pts.push(JUMP, WRAP_CORNERS[link.corner].waa);
		if (i === seas.length - 1) break; // the last stretch goes straight to the end
		// sailing through three or more zones could take different ways round an island: hold to the order given
		const gate = link ? link.gate : sea(a).gates[b];
		if (gate) pts.push(...seaPath(here(), gate, [a, b]).slice(1));
	}
	// ending in the channel: at the corner it came in by
	if (seas.length >= 2 && seas[seas.length - 1] === WRAP) {
		const corner = planetLink(seas[seas.length - 2], WRAP)?.corner;
		if (corner && cornerOf(to) !== corner) {
			const [p, q] = [WRAP_CORNERS[cornerOf(to)].waa, WRAP_CORNERS[corner].waa];
			to = [to[0] - p[0] + q[0], to[1] - p[1] + q[1]];
		}
	}
	pts.push(...seaPath(here(), to, seas.slice(-2)).slice(1));
	return pts;
}

function routes(): Route[] {
	if (planner === null || handover !== null || inDraft() || inSetup()) return [];
	const out: Route[] = [];
	const colour = game.players[planner].colour;
	for (const [i, m] of draft().land.entries()) {
		const u = game.units[m.units[0]];
		const start = m.fromLanding ?? (u && u.location.at === "moku" ? u.location.moku : null);
		if (!start) continue;
		out.push({ key: `land:${i}`, colour, points: [labelPoint(start), ...m.path.map(labelPoint)] });
	}
	for (const [waaId, actions] of Object.entries(draft().waa)) {
		const w = game.waa[waaId];
		if (!w) continue;
		const stops: { p: [number, number]; seas: RegionId[] }[] = []; // each stop, and the seas sailed to it
		const { state: after, planned } = planView();
		let seaId = w.position.sea;
		let seas: RegionId[] = [seaId];
		for (const a of actions) {
			if (a.type === "move") seas.push((seaId = a.to));
			else if (a.type === "beach") {
				stops.push({ p: beachPoint(a.moku, seaId), seas });
				seas = [seaId];
			}
		}
		const end = after.waa[waaId];
		// still at sea: the line goes to where it's drawn
		if (end?.position.state === "sea") stops.push({ p: waaPoint(after, end, planned), seas });
		else if (end && stops.length) stops[stops.length - 1].p = waaPoint(after, end, planned);
		const pts: [number, number][] = [waaPoint(game, w)];
		for (const s of stops) pts.push(...voyage(pts[pts.length - 1], s.p, s.seas).slice(1));
		if (pts.length < 2) continue;
		out.push({ key: `waa:${waaId}`, colour, points: pts, dashed: true });
	}
	return out;
}

// ---------- describing orders ----------

function esc(s: string): string {
	return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function tally(units: (Unit | undefined)[]): string {
	const counts = new Map<UnitType, number>();
	for (const u of units) if (u) counts.set(u.type, (counts.get(u.type) ?? 0) + 1);
	return UNIT_ORDER.filter((t) => counts.has(t))
		.map((t) => `${UNIT_STATS[t].name}${counts.get(t)! > 1 ? " ×" + counts.get(t) : ""}`)
		.join(", ");
}

function describeAction(a: WaaAction): string {
	switch (a.type) {
		case "launch": return "Launch";
		case "move": return `Sail to ${region(a.to).name}`;
		case "beach": return `Beach at ${moku(a.moku).name}`;
		case "embark": return `Take ${tally(a.units.map((id) => game.units[id]))} aboard at ${moku(a.moku).name}`;
		case "land": return `Put ${tally(a.units.map((id) => game.units[id]))} ashore at ${moku(a.moku).name}`;
		case "scuttle": return "Scuttle";
	}
}

function describeLandMove(m: LandMove): string {
	const u = game.units[m.units[0]];
	const from = m.fromLanding ? moku(m.fromLanding).name : u && u.location.at === "moku" ? moku(u.location.moku).name : "?";
	const how = m.fromLanding ? "After landing, marching on: " : "";
	return `${how}${tally(m.units.map((id) => game.units[id]))}: ${from} → ${m.path.map((p) => moku(p).name).join(" → ")}`;
}

// ---------- actions ----------

function addWaaAction(waaId: WaaId, action: WaaAction): void {
	if (action.type === "embark") releaseRally(action.units);
	(draft().waa[waaId] ??= []).push(action);
}

function onRegionClick(id: RegionId): void {
	if (playback || recap || confirming || newGameOpen || handover !== null) return;
	if (inDraft() && planner !== null && !isSubmitted(planner)) {
		toggleRank(id);
		return draw();
	}
	if (mode.kind === "place") {
		if (!targetsForMode().has(id)) return;
		placeAt(id);
		return draw();
	}
	if (mode.kind === "path") {
		// the last moku clicked again: stop there (or, before any step, give up)
		if (id === (mode.path[mode.path.length - 1] ?? mode.from)) {
			if (mode.path.length) finishPath();
			else mode = { kind: "idle" };
			return draw();
		}
		if (!targetsForMode().has(id)) return;
		mode.path.push(id);
		if (mode.path.length >= mode.limit) finishPath();
		else joinHere();
		return draw();
	}
	if (pickedHere().length && targetsForMode().has(id)) {
		// Clicking a neighbouring moku with units picked sends them there
		const path = startPath();
		if (path) {
			path.path.push(id);
			if (path.path.length >= path.limit) finishPath();
			else joinHere();
		}
		return draw();
	}
	if (mode.kind === "idle" && fleetSel && targetsForMode().has(id)) {
		fleetSend(fleetSel, id);
		return draw();
	}
	if (mode.kind === "idle" && selectedWaa && targetsForMode().has(id)) {
		sendWaa(selectedWaa, id);
		return draw();
	}
	// the selected moku clicked again: let it go
	if (mode.kind === "idle" && selectedMoku === id && !selectedWaa && !fleetSel && !stack) {
		resetSelection();
		return draw();
	}
	selectMoku(id);
	draw();
}

// One of the unit pictures on the map clicked: one of yours, where it isn't somewhere to move
// to, picks that kind of unit there; otherwise it's the same as clicking the moku
function onUnitClick(id: RegionId, type: UnitType, owner: PlayerId): void {
	if (playback || recap || confirming || newGameOpen || handover !== null) return;
	const target = mode.kind === "path" || (pickedHere().length && selectedMoku !== id && targetsForMode().has(id));
	if (owner !== planner || !movingPhase() || target || mode.kind !== "idle" || selectedWaa || fleetSel) return onRegionClick(id);
	if (!landMovable(id).some((u) => u.type === type)) return onRegionClick(id);
	selectMoku(id, type);
	draw();
}

// A waʻa, or a stack of them, clicked on the map. With several, the window asks which.
function onWaaClick(ids: WaaId[]): void {
	if (playback || recap || confirming || newGameOpen || handover !== null) return;
	// units picked in a moku go aboard only a waʻa that's there
	const w = game.waa[ids[0]];
	const there = !!w && !!selectedMoku && (w.position.state === "beached" ? w.position.moku === selectedMoku : hasBeach(selectedMoku, w.position.sea));
	const chosen = pickedHere().length && there ? { ...picks } : {};
	const from = selectedMoku;
	resetSelection();
	stack = { ids, picks: chosen, from };
	if (ids.length === 1) return chooseWaa(ids[0]);
	openWindow();
	draw();
}

function chooseWaa(id: WaaId): void {
	const waiting = stack;
	resetSelection();
	selectedWaa = id;
	openWindow();
	if (waiting?.from && Object.keys(waiting.picks).length) boardChosen(id, waiting.from, waiting.picks);
	else pickCrew([id]);
	draw();
}

// A waʻa (or fleet) on a beach with no orders yet: everyone there who can go is picked to go
// aboard, the aliʻi first, as many as there's room for
function pickCrew(ids: WaaId[]): void {
	const w = navalPreview().waa[ids[0]];
	if (!movingPhase() || !w || w.owner !== planner || w.position.state !== "beached" || ids.some((id) => draft().waa[id]?.length)) return;
	const room = ids.reduce((n, id) => n + waaRoom(id), 0);
	picks = allPicked(waaUnitPool(ids[0], "embark", w.position.moku), room);
}

// Which of the waʻa in a stack? Each with its name, who's aboard, and whether it has orders
function stackBody(ids: WaaId[]): string {
	const after = navalPreview();
	const mine = game.waa[ids[0]]?.owner === planner;
	const rows = ids.map((id) => {
		const w = after.waa[id] ?? game.waa[id];
		if (!w) return "";
		const crew = unitsOnWaa(after.waa[id] ? after : game, id);
		const orders = draft().waa[id]?.length ? " · has orders" : "";
		const text = `<b>${esc(w.name)}${w.type === "peleleu" ? " (peleleu)" : ""}</b><span>${crew.length}/${WAA_STATS[w.type].capacity} aboard${crew.length ? `: ${tally(crew)}` : ""}${orders}</span>`;
		return mine ? `<button class="choice" data-act="open-waa" data-waa="${id}">${text}</button>` : `<p class="choice still">${text}</p>`;
	}).join("");
	const waiting = stack && Object.values(stack.picks).some(Boolean);
	const all = mine && canPlan() && ids.length > 1 ? `<button class="go" data-act="fleet-open">Give orders to all ${ids.length} together</button><p class="hint">They sail, land and fight as one fleet.</p>` : "";
	return (mine ? `<p>${waiting ? "Which waʻa should they board?" : "Which waʻa?"}</p>` : `<p class="hint">They belong to ${esc(game.players[game.waa[ids[0]].owner].name)}.</p>`) + rows + all;
}

// The player's other waʻa where this one is, to go straight to them
function stackMates(waaId: WaaId): string {
	const { state: after, planned } = planView();
	const ids = waaStacks(after, planned).find((s) => s.waa.some((w) => w.id === waaId))?.waa.map((w) => w.id) ?? [];
	if (ids.length < 2) return "";
	return `<h4>Also here</h4><div class="chips">${ids.filter((id) => id !== waaId).map((id) => `<button class="chip" data-act="open-waa" data-waa="${id}"><i class="ic ic-waa"></i>${esc(after.waa[id].name)} <span class="stat">${unitsOnWaa(after, id).length}/${WAA_STATS[after.waa[id].type].capacity}</span></button>`).join("")}</div>`;
}

// ---------- the orders window ----------
// Click a moku or a waʻa and its window opens at the lower left of the map. The map stays
// live: places the units or the waʻa can go are highlighted, and clicking one gives the order.

const canPlan = () => planner !== null && handover === null && !playback && !recap && (inKauwela() || inConsolidation()) && !isSubmitted(planner);

function openWindow(): void {
	windowNote = null;
	windowStart = canPlan() ? structuredClone(draft()) : null;
}

function windowChanged(): boolean {
	return windowStart !== null && JSON.stringify([windowStart.land, windowStart.waa]) !== JSON.stringify([draft().land, draft().waa]);
}

function waaRoom(waaId: WaaId): number {
	const after = navalPreview();
	const w = after.waa[waaId];
	return w ? WAA_STATS[w.type].capacity - unitsOnWaa(after, waaId).length : 0;
}

// Units picked in a moku, then a waʻa clicked: they're going aboard
function boardChosen(waaId: WaaId, from: RegionId, chosen: typeof picks): void {
	const w = navalPreview().waa[waaId];
	if (!w || w.owner !== planner || !canPlan()) return;
	const here = w.position.state === "beached" ? w.position.moku === from : hasBeach(from, w.position.sea);
	if (!here) {
		windowNote = `${w.name} isn't at ${moku(from).name}, so those units can't board it.`;
		return;
	}
	if (w.position.state === "sea") {
		if (waaActionsLeft(waaId) < 1) {
			windowNote = `${w.name} has no actions left to take units aboard.`;
			return;
		}
		mode = { kind: "waaUnits", waa: waaId, op: "embark", moku: from };
	}
	const pool = waaUnitPool(waaId, "embark", from);
	let room = waaRoom(waaId);
	let left = 0;
	for (const t of UNIT_ORDER) {
		const want = Math.min(chosen[t] ?? 0, pool.filter((u) => u.type === t).length);
		const n = Math.min(want, room);
		if (n) picks[t] = n;
		room -= n;
		left += want - n;
	}
	if (left) windowNote = `${w.name} is full: ${left} unit${left > 1 ? "s" : ""} won't fit.`;
}

// The aliʻi's extra sailing, actions and attacks are only for waʻa going with the aliʻi, step
// by step. Would this one be beside the aliʻi as its next step begins? Then it may have them,
// if it goes on with the aliʻi.
function besideAlii(waaId: WaaId): Set<WaaId> {
	const after = navalPreview();
	const w = after.waa[waaId];
	const start = game.waa[waaId];
	if (!inKauwela() || !w || !start) return new Set();
	const places = preview(draft()).aliiPlaces ?? [];
	const n = waaSteps(start.position, draft().waa[waaId] ?? []).steps.length;
	return new Set(places[Math.min(n, places.length - 1)] === placeOfWaa(w.position) ? [waaId] : []);
}

function waaActionsLeft(waaId: WaaId): number {
	const after = navalPreview();
	const w = after.waa[waaId];
	if (!w) return 0;
	// in consolidation, sailing a sea zone takes the place of the one action
	const limit = inKauwela() ? waaActionLimit(after, w, besideAlii(waaId)) : 1 - waaMovesPlanned(waaId);
	return limit - waaActionsPlanned(waaId);
}

// Could these be added to a waʻa's orders? Tried out on a copy of the board.
let tried = { key: "", results: new Map<string, boolean>() };
function couldAdd(waaId: WaaId, extra: WaaAction[]): boolean {
	const d = draft();
	const key = JSON.stringify([game.round, planner, d.waa, d.land]);
	if (tried.key !== key) tried = { key, results: new Map() };
	const what = JSON.stringify([waaId, extra]);
	const before = tried.results.get(what);
	if (before !== undefined) return before;
	const errors = (waa: KauwelaOrders["waa"]) => preview({ waa, land: d.land }).errors.length;
	const ok = errors({ ...d.waa, [waaId]: [...(d.waa[waaId] ?? []), ...extra] }) <= errors(d.waa);
	tried.results.set(what, ok);
	return ok;
}

// Where a waʻa could go next, from where its orders so far leave it
// Kauwela: everywhere a waʻa could get to from where its orders have taken it so far, and the
// steps that take it there (launching first if it's on a beach, then the shortest way, and
// beaching if it's a shore). A destination clicked is a whole voyage, not one step of it.
function waaVoyages(waaId: WaaId): Map<RegionId, WaaAction[]> {
	const out = new Map<RegionId, WaaAction[]>();
	const after = navalPreview();
	const w = after.waa[waaId];
	if (!inKauwela() || !w || w.owner !== planner) return out;
	const beached = w.position.state === "beached";
	const actionsLeft = waaActionsLeft(waaId);
	if (beached && actionsLeft < 1) return out;
	const movesLeft = waaRange(after, w, besideAlii(waaId)) - waaMovesPlanned(waaId);
	const start: WaaAction[] = beached ? [{ type: "launch" }] : [];
	// past the usual limits it can go only where the aliʻi goes: those are tried out in full
	const fits = (seq: WaaAction[]) => {
		const moves = waaMovesPlanned(waaId) + seq.filter((a) => a.type === "move").length;
		const acts = waaActionsPlanned(waaId) + seq.filter((a) => a.type !== "move").length;
		return moves <= BASE_WAA_RANGE && acts <= WAA_ACTION_LIMIT ? acts - waaActionsPlanned(waaId) <= actionsLeft : couldAdd(waaId, seq);
	};
	const ways = new Map<RegionId, RegionId[]>([[w.position.sea, []]]);
	for (let d = 0, edge = [w.position.sea]; d < movesLeft && edge.length; d++) {
		const next: RegionId[] = [];
		for (const z of edge) for (const n of seaNeighbours(z, isPlanet(game))) if (!ways.has(n)) {
			ways.set(n, [...ways.get(z)!, n]);
			next.push(n);
		}
		edge = next;
	}
	for (const [z, way] of ways) {
		const seq: WaaAction[] = [...start, ...way.map((to): WaaAction => ({ type: "move", to }))];
		if (seq.length && fits(seq)) out.set(z, seq);
		for (const m of MOKU) {
			if (!hasBeach(m.id, z) || out.has(m.id) || (beached && !way.length && w.position.state === "beached" && m.id === w.position.moku)) continue;
			const there: WaaAction[] = [...seq, { type: "beach", moku: m.id }];
			if (fits(there)) out.set(m.id, there);
		}
	}
	return out;
}

function waaDestinations(waaId: WaaId): { seas: RegionId[]; shores: RegionId[] } {
	if (inKauwela()) {
		const v = [...waaVoyages(waaId).keys()];
		return { seas: v.filter((x) => region(x).kind === "sea"), shores: v.filter((x) => region(x).kind === "moku") };
	}
	const after = navalPreview();
	const w = after.waa[waaId];
	if (!w || w.owner !== planner) return { seas: [], shores: [] };
	const at = w.position.sea;
	const canAct = waaActionsLeft(waaId) > 0;
	const canSail = inConsolidation() ? canAct && w.position.state === "sea" : waaMovesPlanned(waaId) < waaRange(after, w, besideAlii(waaId));
	// past the usual limits it can go only where the aliʻi goes; in consolidation, not among enemy waʻa
	const check = inConsolidation() || waaActionsPlanned(waaId) >= WAA_ACTION_LIMIT || waaMovesPlanned(waaId) >= BASE_WAA_RANGE;
	const ok = (...extra: WaaAction[]) => !check || couldAdd(waaId, extra);
	if (w.position.state === "beached") {
		if (!canAct) return { seas: [], shores: [] };
		return { seas: [...(ok({ type: "launch" }) ? [at] : []), ...(canSail ? seaNeighbours(at, isPlanet(game)).filter((to) => ok({ type: "launch" }, { type: "move", to })) : [])], shores: [] };
	}
	return {
		seas: canSail ? seaNeighbours(at, isPlanet(game)).filter((to) => ok({ type: "move", to })) : [],
		shores: canAct ? MOKU.filter((m) => hasBeach(m.id, at)).map((m) => m.id).filter((m) => ok({ type: "beach", moku: m }) || inConsolidation()) : [],
	};
}

// ---- several waʻa given orders together ----

// Are they all in the same place, once their orders so far are played out?
function fleetTogether(ids: WaaId[]): boolean {
	const after = navalPreview();
	const at = ids.map((id) => after.waa[id]).filter(Boolean);
	return at.length === ids.length && at.every((w) => placeOfWaa(w.position) === placeOfWaa(at[0].position) && w.position.sea === at[0].position.sea);
}

// Where all of them could go next
function fleetDestinations(ids: WaaId[]): { seas: RegionId[]; shores: RegionId[] } {
	const each = ids.map(waaDestinations);
	const common = (k: "seas" | "shores") => each[0][k].filter((x) => each.every((d) => d[k].includes(x)));
	return { seas: common("seas"), shores: common("shores") };
}

// Launch every waʻa from the beach, sharing out the units picked to go, the aliʻi first
function fleetLaunch(ids: WaaId[]): void {
	const w = navalPreview().waa[ids[0]];
	if (w?.position.state !== "beached") return;
	const chosen = pickedUnits(waaUnitPool(ids[0], "embark", w.position.moku)).sort((a, b) => Number(game.units[b]?.type === "alii") - Number(game.units[a]?.type === "alii"));
	for (const id of ids) {
		const share = chosen.splice(0, waaRoom(id));
		if (share.length) addWaaAction(id, { type: "embark", moku: w.position.moku, units: share });
		addWaaAction(id, { type: "launch" });
	}
	picks = {};
}

function fleetSend(ids: WaaId[], to: RegionId): void {
	windowNote = null;
	const seq = waaVoyages(ids[0]).get(to);
	if (seq && (seq.some((a) => a.type === "move") || seq[0].type === "launch")) {
		// the same way for all of them: launch together, sail, and beach together
		if (seq[0].type === "launch") fleetLaunch(ids);
		for (const a of seq) if (a.type !== "launch") for (const id of ids) addWaaAction(id, a);
		return;
	}
	if (region(to).kind === "sea") {
		const w = navalPreview().waa[ids[0]];
		if (w?.position.state === "beached") fleetLaunch(ids);
		for (const id of ids) if (navalPreview().waa[id]?.position.sea !== to) addWaaAction(id, { type: "move", to });
	} else for (const id of ids) addWaaAction(id, { type: "beach", moku: to });
}

function fleetBody(ids: WaaId[]): string {
	const after = navalPreview();
	if (!fleetTogether(ids)) {
		return `<p>These waʻa are no longer all in the same place, so give each its own orders.</p><div class="chips">${ids.filter((id) => game.waa[id]).map((id) => `<button class="chip" data-act="open-waa" data-waa="${id}"><i class="ic ic-waa"></i>${esc(game.waa[id].name)}</button>`).join("")}</div>`;
	}
	const ws = ids.map((id) => after.waa[id]);
	const w = ws[0];
	const cargo = ids.flatMap((id) => unitsOnWaa(after, id));
	const room = ids.reduce((n, id) => n + waaRoom(id), 0);
	const capacity = ws.reduce((n, x) => n + WAA_STATS[x.type].capacity, 0);
	const d = fleetDestinations(ids);
	const steps = Math.max(0, ...ids.map((id) => (draft().waa[id] ?? []).length));
	let html = `<p class="stat">${ws.map((x) => esc(x.name)).join(", ")}</p>`;
	if (steps) html += `<h4>Voyage</h4><ol class="steps voyage">${voyageSteps(ids[0], draft().waa[ids[0]] ?? [], false)}</ol><button class="link" data-act="fleet-undo">Undo the last step, for all</button>`;
	if (w.position.state === "beached") {
		const at = w.position.moku;
		if (d.seas.length) {
			const pool = waaUnitPool(ids[0], "embark", at);
			const n = pickedUnits(pool).length;
			html += transfer(pool, `In ${moku(at).name}`, `Aboard ${cargo.length + n}/${capacity}`, room, cargo);
			html += `<div class="buttons"><button class="go" data-act="fleet-launch">${n ? `Launch all ${ids.length} with ${n} unit${n > 1 ? "s" : ""}` : `Launch all ${ids.length}`}</button></div>`;
			if (d.seas.length > 1 || d.shores.length) html += `<p class="hint">…or click a highlighted sea zone or shore to launch them all and go there.</p>`;
		} else html += `<p class="hint">They can't all leave the beach: give each its own orders.</p>`;
	} else {
		html += `<p>At sea in ${region(w.position.sea).name}. Aboard (${cargo.length}/${capacity}): ${cargo.length ? tally(cargo) : "no one"}.</p>`;
		if (d.seas.length) html += `<h4>Sail to</h4><div class="chips">${chips("go", d.seas)}</div>`;
		if (d.shores.length) html += `<h4>Beach at</h4><div class="chips">${chips("go", d.shores)}</div><p class="hint">Everyone aboard every waʻa comes ashore. On an enemy-held shore they land and fight as one force. To put only some ashore, give a waʻa its own orders.</p>`;
		if (!d.seas.length && !d.shores.length) html += `<p class="hint">They have no more they can all do together.</p>`;
	}
	const sail = Math.min(...ids.map((id) => waaRange(after, after.waa[id], besideAlii(id)) - waaMovesPlanned(id)));
	const acts = Math.min(...ids.map(waaActionsLeft));
	html += `<p class="stat">${inKauwela() ? `Together they can sail ${Math.max(0, sail)} more sea zone${sail === 1 ? "" : "s"} and take ${Math.max(0, acts)} more action${acts === 1 ? "" : "s"}` : "One action, or one sea zone, for each"}.</p>`;
	return html + `<p class="hint">Or open one of them: <span class="chips">${ids.map((id) => `<button class="chip" data-act="open-waa" data-waa="${id}">${esc(after.waa[id].name)}</button>`).join("")}</span></p>`;
}

// Other waʻa of this player landing on the same shore in the same step as this one's action
// i: they'll fight as one force
function landingTogether(waaId: WaaId, i: number, target: RegionId): { units: Unit[]; names: string[] } {
	const out = { units: [] as Unit[], names: [] as string[] };
	const own = game.waa[waaId];
	if (!own) return out;
	const step = waaSteps(own.position, (draft().waa[waaId] ?? []).slice(0, i + 1)).steps.length - 1;
	for (const [id, acts] of Object.entries(draft().waa)) {
		const w = game.waa[id];
		if (id === waaId || !w) continue;
		const groups = waaSteps(w.position, acts).steps;
		const last = groups[step]?.[groups[step].length - 1];
		if (!last || (last.type !== "beach" && last.type !== "land") || last.moku !== target) continue;
		const upTo = groups.slice(0, step).flat().length + groups[step].length - 1;
		const before = preview({ waa: { [id]: acts.slice(0, upTo) }, land: [] }).state;
		const units = last.type === "beach" ? unitsOnWaa(before, id) : last.units.map((u) => before.units[u]).filter(Boolean);
		if (!units.length) continue;
		out.units.push(...units);
		out.names.push(w.name);
	}
	return out;
}

// The orders that would take a waʻa along with the aliʻi's, step by step, with the units
// picked to board it (or already aboard). Null if it can't, or they don't start together.
function followOrders(waaId: WaaId): WaaAction[] | null {
	const w = game.waa[waaId];
	const alii = planner === null ? undefined : aliiOf(game, planner);
	if (!inKauwela() || !w || !alii || draft().waa[waaId]?.length) return null;
	const lead = Object.entries(draft().waa).find(([id, acts]) => id !== waaId && ((alii.location.at === "waa" && alii.location.waa === id) || acts.some((a) => a.type === "embark" && a.units.includes(alii.id))));
	const leader = lead && game.waa[lead[0]];
	if (!lead || !leader || placeOfWaa(leader.position) !== placeOfWaa(w.position) || leader.position.sea !== w.position.sea) return null;
	let ashore = w.position.state === "beached" ? w.position.moku : null;
	const crew = ashore ? pickedUnits(waaUnitPool(waaId, "embark", ashore)) : unitsOnWaa(game, waaId).map((u) => u.id);
	const out: WaaAction[] = [];
	for (const a of lead[1]) {
		if (a.type === "launch") {
			if (ashore && crew.length) out.push({ type: "embark", moku: ashore, units: crew });
			ashore = null;
			out.push(a);
		} else if (a.type === "move") out.push(a);
		else if (a.type === "beach") {
			out.push(a);
			ashore = a.moku;
		} else if (a.type !== "embark" || !ashore) return null; // stops for units at sea: the two would fall out of step
	}
	return out.length && couldAdd(waaId, out) ? out : null;
}

// Launch with whoever has been picked to go aboard
function launchWaa(waaId: WaaId): void {
	const w = navalPreview().waa[waaId];
	if (w?.position.state !== "beached") return;
	const units = pickedUnits(waaUnitPool(waaId, "embark", w.position.moku));
	if (units.length) addWaaAction(waaId, { type: "embark", moku: w.position.moku, units });
	addWaaAction(waaId, { type: "launch" });
	picks = {};
}

// A highlighted place clicked: launch, sail, or go to a shore
function sendWaa(waaId: WaaId, to: RegionId): void {
	const w = navalPreview().waa[waaId];
	if (!w) return;
	windowNote = null;
	// Kauwela: the whole way there, with everyone picked aboard; a shore in the zone it's
	// already at sea in still asks what to do there
	const seq = waaVoyages(waaId).get(to);
	if (seq && !(w.position.state === "sea" && seq.length === 1 && seq[0].type === "beach" && (unitsOnWaa(navalPreview(), waaId).length || waaUnitPool(waaId, "embark", to).length))) {
		for (const a of seq) {
			if (a.type === "launch") launchWaa(waaId);
			else addWaaAction(waaId, a);
		}
		return;
	}
	if (region(to).kind === "sea") {
		if (w.position.state === "beached") launchWaa(waaId);
		if (to !== w.position.sea) addWaaAction(waaId, { type: "move", to });
		return;
	}
	const cargo = unitsOnWaa(navalPreview(), waaId);
	// with no one to put ashore or take aboard, going to a shore can only mean beaching
	if (!cargo.length && !waaUnitPool(waaId, "embark", to).length) addWaaAction(waaId, { type: "beach", moku: to });
	else mode = { kind: "waaShore", waa: waaId, moku: to };
}

// Take back a waʻa's last step (launching and the boarding that goes with it are one step)
function undoWaaStep(waaId: WaaId): void {
	const list = draft().waa[waaId];
	if (!list) return;
	if (list.pop()?.type === "launch") while (list[list.length - 1]?.type === "embark") list.pop();
	if (!list.length) delete draft().waa[waaId];
}

function unitTile(t: UnitType, n: number, delta: 1 | -1, max: number, room: number, disabled: boolean): string {
	const name = UNIT_STATS[t].name;
	return `<button class="tile" data-act="pick" data-type="${t}" data-delta="${delta}" data-max="${max}" data-room="${room}" ${disabled ? "disabled" : ""} title="${delta > 0 ? "Choose" : "Put back"} one ${name}"><i class="ic ic-${t}"></i>${name}${n > 1 ? ` <b>×${n}</b>` : ""}</button>`;
}

// Two boxes side by side: click a unit to move it across
function transfer(pool: Unit[], left: string, right: string, room: number, aboard: Unit[] = []): string {
	const count = (list: Unit[], t: UnitType) => list.filter((u) => u.type === t).length;
	const chosen = pickedUnits(pool).length;
	const full = chosen >= room;
	const l = UNIT_ORDER.filter((t) => count(pool, t) > (picks[t] ?? 0)).map((t) => unitTile(t, count(pool, t) - (picks[t] ?? 0), 1, count(pool, t), room, full)).join("");
	const x = UNIT_ORDER.filter((t) => Math.min(picks[t] ?? 0, count(pool, t))).map((t) => unitTile(t, Math.min(picks[t]!, count(pool, t)), -1, count(pool, t), room, false)).join("");
	const already = aboard.length ? `<p class="hint">${tally(aboard)}</p>` : "";
	const counts = Object.fromEntries(UNIT_ORDER.filter((t) => count(pool, t)).map((t) => [t, count(pool, t)]));
	return `<div class="transfer"><div><h4>${left}</h4>${l || `<p class="hint">No one</p>`}${l && !full ? `<button class="link" data-act="pick-all" data-room="${room}" data-counts='${JSON.stringify(counts)}'>All →</button>` : ""}</div>
		<div class="to"><h4>${right}</h4>${already}${x || (already ? "" : `<p class="hint">Click units to add them</p>`)}${x ? `<button class="link" data-act="pick-none">← None</button>` : ""}</div></div>`;
}

const chips = (act: string, ids: RegionId[], enabled = true): string =>
	ids.map((id) => {
		const foe = region(id).kind === "moku" && unitsInMoku(game, id).some((u) => u.owner !== planner);
		return `<button class="chip ${foe ? "foe" : ""}" data-act="${act}" data-id="${id}" ${enabled ? "" : "disabled"} ${foe ? `title="Enemy units are there"` : ""}>${region(id).name}${foe ? " ⚔" : ""}</button>`;
	}).join("");

function ordersWindow(): string {
	if (!canPlan() || confirming || newGameOpen) return "";
	const body = windowBody();
	if (!body) return "";
	const errors = planErrors();
	const changed = windowChanged();
	return `<div class="ow-head"><h3>${body.title}</h3><button class="ow-close" data-act="ow-done" aria-label="Close" title="Close (orders are kept)">✕</button></div>
		<div class="ow-body">${windowNote ? `<div class="notice"><p>${esc(windowNote)}</p></div>` : ""}${body.html}
		${errors.length ? `<div class="errors">${errors.map((e) => `<p>${esc(e)}</p>`).join("")}</div>` : ""}</div>
		<div class="ow-foot">${changed ? `<button data-act="ow-cancel" title="Put the orders back as they were when this window opened">Undo all</button>` : ""}<button class="primary" data-act="ow-done">Done</button></div>`;
}

function windowBody(): { title: string; html: string } | null {
	if (mode.kind === "path") return { title: mode.fromLanding ? `Marching on from ${moku(mode.from).name}` : `March from ${moku(mode.from).name}`, html: pathBody(mode) };
	if (fleetSel && canPlan()) return { title: `Fleet of ${fleetSel.length} waʻa`, html: fleetBody(fleetSel) };
	if (stack && game.waa[stack.ids[0]]) return { title: `${stack.ids.length} waʻa`, html: stackBody(stack.ids) };
	if (selectedWaa && game.waa[selectedWaa]) return { title: `Waʻa ${esc(game.waa[selectedWaa].name)}`, html: waaBody(selectedWaa) };
	if (selectedMoku && region(selectedMoku).kind === "moku") return { title: moku(selectedMoku).name, html: mokuBody(selectedMoku) };
	return null;
}

function pathBody(m: Extract<typeof mode, { kind: "path" }>): string {
	const left = m.limit - m.path.length;
	let html = `<p>${tally(m.units.map((id) => game.units[id]))}</p><p class="ow-route">${[m.from, ...m.path].map((x) => moku(x).name).join(" → ")}</p>`;
	const here = m.path[m.path.length - 1];
	// those of the player's where it's got to go on with it, unless left behind
	const pool = joiners(m);
	if (pool.length) html += `<h4>Your units in ${moku(here ?? m.from).name}</h4>${transfer(pool, "Staying", "Joining the march", 99)}`;
	html += `<h4>${m.path.length ? "March on to" : "March to"} <span class="stat">(${left} move${left === 1 ? "" : "s"} left)</span></h4><div class="chips">${chips("go", [...targetsForMode()])}</div>`;
	if (m.fromLanding) html += `<p class="hint">Marching into enemy-held moku needs attacks to spare: the landing used one if it was opposed.</p>`;
	return html + `<div class="buttons">${m.path.length ? `<button data-act="path-done">Stop at ${moku(here).name}</button>` : ""}<button data-act="cancel">Back</button></div>`;
}

function waaBody(waaId: WaaId): string {
	const actual = game.waa[waaId];
	if (actual.owner !== planner) return `<p class="hint">Belongs to ${esc(game.players[actual.owner].name)}.</p>`;
	const after = navalPreview();
	const w = after.waa[waaId];
	const actions = draft().waa[waaId] ?? [];
	const voyage = actions.length ? `<h4>Voyage</h4><ol class="steps voyage">${voyageSteps(waaId, actions, true)}</ol><button class="link" data-act="ow-undo">Undo the last step</button>` : "";
	if (!w) return voyage;
	const cargo = unitsOnWaa(after, waaId);
	const capacity = WAA_STATS[w.type].capacity;
	if (mode.kind === "waaUnits") {
		const boarding = mode.op === "embark";
		const at = moku(mode.moku).name;
		const pool = waaUnitPool(waaId, mode.op, mode.moku);
		const n = pickedUnits(pool).length;
		return voyage + (boarding ? transfer(pool, `In ${at}`, `Going aboard ${cargo.length + n}/${capacity}`, waaRoom(waaId), cargo) : transfer(pool, "Staying aboard", `Ashore at ${at}`, 99))
			+ `<div class="buttons"><button class="go" data-act="units-confirm" ${n ? "" : "disabled"}>${boarding ? `Take ${n || ""} aboard` : `Put ${n || ""} ashore`}</button><button data-act="cancel">Back</button></div>`;
	}
	if (mode.kind === "waaShore") {
		const m = mode.moku;
		const foe = unitsInMoku(game, m).some((u) => u.owner !== planner);
		const b = (op: string, label: string, note: string) => `<button class="choice" data-act="waa-shore" data-op="${op}"><b>${label}</b><span>${note}</span></button>`;
		let html = voyage + `<h4>At ${moku(m).name}</h4>`;
		html += b("beach", "Beach here", cargo.length ? (foe ? "Everyone aboard lands and fights" : "Everyone aboard comes ashore") : foe ? "Only if the shore has been cleared" : "The waʻa comes ashore, empty");
		if (cargo.length) html += b("land", "Put some ashore…", "The waʻa stays at sea");
		if (waaUnitPool(waaId, "embark", m).length && waaRoom(waaId) > 0) html += b("embark", "Take units aboard…", "The waʻa stays at sea");
		return html + `<div class="buttons"><button data-act="cancel">Back</button></div>`;
	}
	const d = waaDestinations(waaId);
	const acts = waaActionsPlanned(waaId);
	const limit = acts + waaActionsLeft(waaId);
	const moves = waaMovesPlanned(waaId);
	const range = inKauwela() ? waaRange(after, w, besideAlii(waaId)) : 0;
	const budget = `<p class="stat">${inKauwela() ? `${acts} of ${limit} actions used · sailed ${moves} of ${range}` : `${acts + waaMovesPlanned(waaId)} of 1 used · one action, or sailing one sea zone`}</p>`;
	let html = voyage;
	if (w.position.state === "beached") {
		const at = w.position.moku;
		if (d.seas.length) {
			const pool = waaUnitPool(waaId, "embark", at);
			const n = pickedUnits(pool).length;
			html += transfer(pool, `In ${moku(at).name}`, `Aboard ${cargo.length + n}/${capacity}`, waaRoom(waaId), cargo);
			html += `<div class="buttons"><button class="go" data-act="waa-launch">${n ? `Launch with ${n} unit${n > 1 ? "s" : ""}` : "Launch empty"}</button>${cargo.length ? "" : `<button data-act="waa-scuttle" title="Destroy this waʻa so no one can capture it">Scuttle</button>`}</div>`;
			if (d.seas.length > 1 || d.shores.length) html += `<p class="hint">…or click a highlighted sea zone or shore on the map: it launches with them, sails the shortest way there, and beaches if it's a shore.</p>`;
		} else html += `<p class="hint">Beached at ${moku(at).name}, with no actions left.</p>`;
	} else {
		html += `<p>At sea in ${region(w.position.sea).name}. Aboard (${cargo.length}/${capacity}): ${cargo.length ? tally(cargo) : "no one"}.</p>`;
		if (d.seas.length) html += `<h4>Sail to</h4><div class="chips">${chips("go", d.seas)}</div>`;
		if (d.shores.length) html += `<h4>Go to the shore at</h4><div class="chips">${chips("go", d.shores)}</div>`;
		html += d.seas.length || d.shores.length ? `<p class="hint">Or click a highlighted place on the map.</p>` : `<p class="hint">No actions or moves left.</p>`;
	}
	const follow = followOrders(waaId);
	if (follow) {
		const n = follow[0].type === "embark" ? follow[0].units.length : 0;
		html += `<div class="buttons"><button class="go" data-act="waa-follow">Go with the aliʻi's waʻa${n ? `, with ${n} unit${n > 1 ? "s" : ""}` : ""}</button></div><p class="hint">Gives it the same voyage, step by step.</p>`;
	}
	html += budget;
	const led = besideAlii(waaId).size > 0 && aliiMoveCount(game.players[planner!].mana) > 1 && !cargo.some((u) => u.type === "alii");
	if (led) html += `<p class="hint">It's beside the aliʻi, so it can do more than 3 actions or 2 sea zones, but only by going where the aliʻi's waʻa goes, step by step.${follow || acts || moves ? "" : " Give the aliʻi's waʻa its orders first."}</p>`;
	html += stackMates(waaId);
	if (inKauwela() && !cargo.length && !(w.position.state === "beached" && Object.values(picks).some(Boolean))) html += `<p class="hint">With no units aboard, makaʻāinana sail it. They won't fight: any enemy fleet with units that meets it takes it.</p>`;
	else if (inKauwela()) {
		const cur = draft().waaStance?.[waaId] ?? "";
		const opts: [string, string][] = [["", `Standing order (${NAVAL_LABEL[standing().navalStance].toLowerCase()})`], ...Object.entries(NAVAL_LABEL)];
		html += `<details class="ow-more" data-more="stance" ${stanceOpen ? "open" : ""}><summary>If it meets enemy waʻa: ${cur ? NAVAL_LABEL[cur as NavalStance].toLowerCase() : "standing order"}</summary>${select("set-waa-stance", `data-waa="${waaId}"`, opts, cur)}</details>`;
	}
	return html;
}

function mokuBody(id: RegionId): string {
	const owner = game.owner[id];
	let html = `<p class="stat">${moku(id).island} · income ${moku(id).income} · ${owner === null ? "unclaimed" : owner === planner ? "yours" : `held by ${esc(game.players[owner].name)}`}</p>`;
	const foes = unitsInMoku(game, id).filter((u) => u.owner !== planner);
	if (foes.length) return html + `<p>${tally(foes)} <span class="stat">(${esc(game.players[foes[0].owner].name)})</span></p>`;
	// orders already given from here
	const given = draft().land.map((m, i) => ({ m, i })).filter(({ m }) => !m.fromLanding && game.units[m.units[0]]?.location.at === "moku" && (game.units[m.units[0]].location as { moku: RegionId }).moku === id);
	if (given.length) html += `<h4>Orders from here</h4><ul class="orders">${given.map(({ m, i }) => landOrder(m, i, true)).join("")}</ul>`;
	const pool = landMovable(id);
	const after = navalPreview();
	const waa = Object.values(after.waa).filter((w) => w.owner === planner && (w.position.state === "beached" ? w.position.moku === id : hasBeach(id, w.position.sea)) && waaActionsLeft(w.id) > 0);
	if (pool.length) {
		const n = pickedUnits(pool).length;
		html += transfer(pool, "Staying", "Moving", 99);
		html += `<h4>${inKauwela() ? "March to" : "Move to"}</h4><div class="chips">${chips("go", landTargets(id), n > 0)}</div>`;
		if (waa.length) html += `<h4>Board</h4><div class="chips">${waa.map((w) => `<button class="chip" data-act="board" data-waa="${w.id}" ${n ? "" : "disabled"}><i class="ic ic-waa"></i>${esc(w.name)}${w.position.state === "sea" ? " (at sea)" : ""}</button>`).join("")}</div>`;
		html += `<p class="hint">${n ? "Click a highlighted moku, or a waʻa, on the map to send them. Click a unit on the map to pick only that kind." : "Choose who moves, then where to."}</p>`;
	} else if (!given.length) html += `<p class="hint">You have no units here to move.</p>`;
	if (owner === planner && movingPhase()) html += rallyPanel(id);
	if (inKauwela() && owner === planner) html += mokuDefencePanel(id);
	return html;
}

// Making a moku the island's rally point, or changing how many stay behind
function rallyPanel(id: RegionId): string {
	const island = moku(id).island;
	const r = rallyOf(island);
	const active = !joinedLand(id, planner!).border;
	if (r?.moku === id) {
		const keep = r.keep ?? 0;
		return `<h4>⚑ Rally point for ${island}</h4>
			<p class="hint">Each Kauwela and consolidation your units elsewhere on ${island} move towards here, added to your orders where you can change them${active ? "" : `. Not now: some of your land joined to it borders someone else's`}.</p>
			<label class="rally-keep">Leave in each moku ${select("rally-keep", `data-island="${esc(island)}"`, [0, 1, 2, 3, 4, 5].map((n) => [String(n), n ? String(n) : "none"]), String(keep))}</label>
			<div class="buttons"><button data-act="rally-off" data-island="${esc(island)}">No rally point</button></div>`;
	}
	const now = r ? ` (now ${moku(r.moku).name})` : "";
	return `<div class="buttons"><button data-act="rally-on" data-moku="${id}" title="Your units elsewhere on ${island} gather here each Kauwela and consolidation, while none of your land there borders anyone else's">⚑ Make this ${island}'s rally point${now}</button></div>`;
}

// Moku that units here could march to
function landTargets(from: RegionId): RegionId[] {
	// consolidation can't enter moku occupied by another player
	return landNeighbours(from).filter((n) => !(inConsolidation() && unitsInMoku(game, n).some((u) => u.owner !== planner)));
}

function startPath(): { path: RegionId[]; limit: number } | null {
	if (!selectedMoku || planner === null) return null;
	const units = pickedUnits(landMovable(selectedMoku));
	if (units.length === 0) return null;
	const hasAlii = units.some((id) => game.units[id].type === "alii");
	const limit = inKauwela() && hasAlii ? aliiMoveCount(game.players[planner].mana) : 1;
	const m = { kind: "path" as const, units, from: selectedMoku, path: [] as RegionId[], limit };
	mode = m;
	return m;
}

// A march that can go on from where it's got to takes the player's units there along with it
// (an aliʻi gathers up those it passes; after a landing, those already where it lands). They
// show as joining in the window, where any can be left behind.
function joiners(m: Extract<typeof mode, { kind: "path" }>): Unit[] {
	const here = m.path[m.path.length - 1] ?? (m.fromLanding ? m.from : undefined);
	if (!here || m.path.length >= m.limit || !(m.fromLanding || m.units.some((id) => game.units[id]?.type === "alii"))) return [];
	return landMovable(here).filter((u) => !(m.joinBase ?? m.units).includes(u.id));
}

function joinHere(): void {
	if (mode.kind !== "path") return;
	mode.joinBase = mode.units.slice();
	const pool = joiners(mode);
	picks = allPicked(pool);
	mode.units = [...mode.joinBase, ...pickedUnits(pool)];
}

// The units picked to join changed: the march is those it had, and them
function rejoinPicked(): void {
	if (mode.kind !== "path" || !mode.joinBase) return;
	mode.units = [...mode.joinBase, ...pickedUnits(joiners(mode))];
}

function finishPath(): void {
	if (mode.kind !== "path" || mode.path.length === 0) return;
	releaseRally(mode.units);
	draft().land.push({ units: mode.units, path: mode.path, ...(mode.fromLanding ? { fromLanding: mode.from } : {}) });
	// the window stays open where the order was given, for more
	const { from, fromLanding } = mode;
	resetSelection();
	// a march on from a landing is the end of that voyage's orders: the window closes, and the
	// march shows on the map and in the list
	if (!fromLanding) {
		// any still there are picked, ready for the next
		selectedMoku = from;
		picks = allPicked(landMovable(from));
	}
}

function submitCurrent(): void {
	if (planner === null) return;
	const order = inSetup() ? setupOrderOf(sDraft()) : null;
	if (inSetup() && !order) {
		alertBox = "Place your aliʻi before submitting";
		return;
	}
	if (online) return void submitOnline(inDraft() ? dDraft() : inSetup() ? order! : inHiring() ? hDraft() : draft());
	const r = inDraft() ? submitDraft(game, planner, dDraft())
		: inSetup() ? submitSetup(game, planner, order!)
		: inKauwela() ? submitKauwela(game, planner, draft()) : inConsolidation() ? submitConsolidation(game, planner, draft()) : submitHiring(game, planner, hDraft());
	if (!r.ok) {
		alertBox = r.error;
		return;
	}
	const before = phaseKey(game);
	game = r.value;
	resetSelection();
	if (before === "draft" || before === "setup") {
		// the moku are dealt, or the starting units are on the board: on to the next player or step
		if (phaseKey(game) !== before) forgetDrafts(before);
		nextPlanner();
		return;
	}
	if (phaseKey(game) !== before) {
		// everyone is in: watch what happened, then go on to the next step
		forgetDrafts(before);
		planner = null;
		handover = null;
		startPlayback();
		if (!playback) nextPlanner(); // nothing to watch
		return;
	}
	nextPlanner();
}

// ---------- online games ----------
// The game lives on the server. This browser holds my own view of it: submitting sends the
// orders, and the reply is the game as it stands afterwards. While the page is open it asks
// every few seconds whether anything has changed. Orders being worked on stay in this browser.

const SITE = location.origin + location.pathname;
const POLL_MS = 15_000;
const LINK_KEY = "alii-ai-moku:link"; // an invitation or game link waiting for its reader to sign in
const draftsKey = (id: string) => `alii-ai-moku:online:${id}`;

// Keep the address in step, so a reload or a bookmark comes back to the same game
function showAddress(query: string): void {
	const testing = import.meta.env.DEV && params.has("fakecloud") ? "fakecloud=1" : "";
	const q = [query, testing].filter(Boolean).join("&");
	history.replaceState(null, "", SITE + (q ? `?${q}` : ""));
}

type Replay = NonNullable<GameState["replay"]>;

// ---------- moving a game online ----------

function openMoving(): void {
	const bots = new Set(game.options?.computers ?? []);
	moving = { title: "", kinds: game.players.map((p) => (bots.has(p.id) ? "computer" : "me")), emails: game.players.map(() => ""), standIn: "careful", error: "" };
}

function readMoving(): void {
	if (!moving) return;
	const root = document.getElementById("modal")!;
	moving.title = root.querySelector<HTMLInputElement>("#mv-title")?.value ?? moving.title;
	root.querySelectorAll<HTMLSelectElement>(".mv-kind").forEach((el) => (moving!.kinds[Number(el.dataset.i)] = el.value as "me" | "invite" | "computer"));
	root.querySelectorAll<HTMLInputElement>(".mv-email").forEach((el) => (moving!.emails[Number(el.dataset.i)] = el.value));
	moving.standIn = (root.querySelector<HTMLSelectElement>("#mv-standin")?.value as "careful" | "bold") ?? moving.standIn;
}

function movingDialog(): string {
	const m = moving!;
	const signedIn = !!cloud?.email();
	const rows = game.players.map((p, i) => {
		const kind = select("mv-kind", `class="mv-kind" data-i="${i}" aria-label="Who plays ${esc(p.name)}"`, [["me", "Me"], ["invite", "Someone I invite"], ["computer", "The computer"]], m.kinds[i]);
		const email = m.kinds[i] === "invite" ? `<input class="mv-email" data-i="${i}" type="email" placeholder="Their email (or send the link yourself)" value="${esc(m.emails[i])}" />` : "";
		return `<div class="mv-row"><span class="swatch" style="background:${p.colour}"></span><b>${esc(p.name)}</b>${kind}${email}</div>`;
	}).join("");
	const body = signedIn
		? `<label>Name of the game <input id="mv-title" maxlength="60" placeholder="Aliʻi Ai Moku" value="${esc(m.title)}" /></label>
			<h3>Who plays each seat online</h3>${rows}
			<label>When the computer stands in for someone, it plays ${select("", `id="mv-standin"`, [["careful", "carefully: holds and defends"], ["bold", "to win: attacks"]], m.standIn)}</label>
			<p class="hint">The game goes on from exactly where it is, with any orders already given. The computer plays an invited seat until its player arrives. Once it's online, the copy kept in this browser is removed; use “save to file” first if you'd like a copy. Afterwards, the game's panel has a view-only link for spectators.</p>`
		: `<p>Sign in first, so the game can be kept online under your name.</p>`;
	return `<div class="dialog moving" role="dialog" aria-modal="true"><h2>Put this game online</h2>${m.error ? `<div class="errors"><p>${esc(m.error)}</p></div>` : ""}${body}
		<div class="dialog-buttons"><button data-act="mv-close">Cancel</button>${signedIn ? `<button class="primary" data-act="mv-go" ${onlineBusy ? "disabled" : ""}>${onlineBusy ? "Moving it…" : "Put it online"}</button>` : `<button class="primary" data-act="si-open">Sign in</button>`}</div></div>`;
}

async function moveOnline(): Promise<void> {
	readMoving();
	const m = moving!;
	if (!m.kinds.includes("me")) {
		m.error = "Take at least one seat yourself.";
		return draw();
	}
	if (saveTimer !== null) {
		clearTimeout(saveTimer);
		writeAutosave();
	}
	const local = saveData();
	onlineBusy = true;
	m.error = "";
	draw();
	const { replay: _, ...state } = local.game;
	const r = await ask<GameView>({
		action: "import", title: m.title, standIn: m.standIn, state,
		seats: m.kinds.map((kind, i) => ({ kind, email: kind === "invite" ? m.emails[i].trim() : "" })),
	});
	onlineBusy = false;
	if (failed(r)) {
		m.error = r.error;
		return draw();
	}
	// orders being worked on for my seats come too
	const mine = new Set(m.kinds.flatMap((k, i) => (k === "me" ? [i] : [])));
	const only = <T,>(x: Record<number, T> | undefined) => Object.fromEntries(Object.entries(x ?? {}).filter(([p]) => mine.has(Number(p))));
	const d = local.drafts ?? {};
	try {
		localStorage.setItem(draftsKey(r.id), JSON.stringify({ turn: r.turn, seen: r.replays, drafts: { kauwela: only(d.kauwela), consolidation: only(d.consolidation), hiring: only(d.hiring), ranking: only(d.ranking), setup: only(d.setup) } } satisfies OnlineMemory));
		localStorage.removeItem(SAVE_KEY);
	} catch {
		// storage blocked: the orders being worked on are lost, the game isn't
	}
	realGame = false;
	moving = null;
	await showOnline(r, null, true);
	notice = "This game is online now. Further down this panel are the view-only link for spectators and the invitation links.";
	draw();
}

// Show one of the online dialogs, or nothing
function onlineModal(): string {
	if (moving && !signInOpen) return movingDialog();
	if (onlineDialog === "games") return gamesDialog({ games: cloud?.email() ? gameRows : [], local: localRows(), error: onlineError, busy: onlineBusy, confirm: onlineConfirm, signedIn: cloud ? !!cloud.email() : null, showFinished });
	if (joining) return joinDialog(joining, onlineBusy);
	if (onlineDialog === "opening") {
		return `<div class="dialog" role="dialog" aria-modal="true"><h2>Online game</h2>${onlineError ? `<div class="errors"><p>${esc(onlineError)}</p></div><div class="dialog-buttons"><button data-act="og-close">Close</button>${cloud?.email() ? `<button class="primary" data-act="og-list">My games</button>` : ""}</div>` : `<p class="hint">Opening the game…</p>`}</div>`;
	}
	if (online?.status === "lobby" && !menuOpen && !newGameOpen && !infoDialog) return lobbyDialog(online, SITE, onlineError, onlineInfo, onlineBusy, onlineConfirm);
	return "";
}

async function ask<T>(request: Record<string, unknown>): Promise<T | { error: string }> {
	if (!cloud) return { error: "Online games need the website." };
	return (await cloud.server(request)) as T | { error: string };
}
const failed = (x: unknown): x is { error: string } => !!x && typeof x === "object" && "error" in x;

function storedSave(): SaveFile | null {
	try {
		const text = localStorage.getItem(SAVE_KEY);
		const save = text ? parseSave(text) : null;
		return save && typeof save !== "string" ? save : null;
	} catch {
		return null;
	}
}

// What this browser remembers of an online game: orders being worked on, and replays watched
interface OnlineMemory {
	turn: string | null;
	seen: number;
	drafts?: SaveFile["drafts"];
}

function onlineMemory(id: string): OnlineMemory | null {
	try {
		return JSON.parse(localStorage.getItem(draftsKey(id)) ?? "null") as OnlineMemory | null;
	} catch {
		return null;
	}
}

function saveOnlineDrafts(): void {
	if (!online || onlineKey || !online.game) return;
	const m: OnlineMemory = { turn: online.turn, seen: online.replays, drafts: { kauwela: kDrafts, consolidation: cDrafts, hiring: hDrafts, ranking: dDrafts, setup: sDrafts } };
	try {
		localStorage.setItem(draftsKey(online.id), JSON.stringify(m));
	} catch {
		// storage full or blocked: orders still work, but a reload would lose unsubmitted ones
	}
}

// Set the online game aside (the hot-seat game isn't brought back)
function dropOnline(): void {
	if (!online) return;
	online = null;
	onlineKey = null;
	onlineDialog = null;
	onlineError = onlineInfo = onlineConfirm = null;
	replayQueue = [];
	showAddress("");
}

// Back to the game saved on this computer, or the new-game screen
function leaveOnline(): void {
	endPlayback();
	dropOnline();
	const save = storedSave();
	if (save && save.game.phase.name !== "over") return applySave(save);
	emptyTable();
}

// No game being shown: an empty board behind the menu
function emptyTable(): void {
	game = newGame(NAMES.slice(0, 4), 1, { deal: "ranked", placement: "players", hotseatPrivacy: false });
	realGame = false;
	menuOpen = true;
	resetSelection();
	nextPlanner();
}

// Take in a new view of the game. `opening`: it's just been opened, rather than followed along.
async function showOnline(v: GameView, key: string | null, opening: boolean): Promise<void> {
	const id = v.id;
	const memory = opening ? onlineMemory(id) : null;
	const seen = opening ? memory?.seen ?? Math.max(0, v.replays - 1) : online!.replays;
	const token = ++onlineToken;
	// what has happened since: the last few resolutions, at most
	let fresh: Replay[] = [];
	if (v.replays > 0 && (v.replays > seen || !game.replay || opening)) {
		const r = await ask<{ replays: { n: number; replay: Replay }[] }>({ action: "replays", id, key, from: Math.max(1, Math.min(seen + 1, v.replays), v.replays - 2) });
		if (token !== onlineToken) return; // something newer has been opened
		if (!failed(r)) {
			fresh = r.replays.filter((x) => x.n > seen).map((x) => x.replay);
			if (!fresh.length) v.game!.replay = r.replays[r.replays.length - 1]?.replay; // seen already, but there to watch again
		}
	}
	if (opening) {
		if (!online && realGame) writeAutosave(); // keep the hot-seat game as it is
		endPlayback();
		realGame = false;
		newGameOpen = false;
		menuOpen = false;
		notice = null;
		joining = null;
		infoDialog = null;
		resetSelection();
		// a finished game isn't opened again just by coming back to the site
		showAddress(v.status === "over" && !key ? "" : `game=${id}${key ? `&key=${key}` : ""}`);
	}
	const turned = opening || online?.turn !== v.turn;
	const old = game.replay;
	if (!opening && v.status === "over" && !key) showAddress("");
	online = v;
	onlineKey = key;
	onlineDialog = null;
	onlineError = null;
	if (!v.game) {
		// still waiting for players: an empty board behind the waiting room
		game = newGame(v.seats.map((s) => s.name), 1, { deal: "ranked", placement: "players", hotseatPrivacy: false });
		game.players.forEach((p, i) => (p.colour = v.seats[i].colour));
		planner = null;
		return draw();
	}
	game = upgradeState(v.game);
	if (!game.replay && !opening) game.replay = old;
	if (turned) {
		const d = memory?.turn === v.turn ? memory?.drafts : undefined;
		kDrafts = d?.kauwela ?? {};
		cDrafts = d?.consolidation ?? {};
		hDrafts = d?.hiring ?? {};
		dDrafts = d?.ranking ?? {};
		sDrafts = d?.setup ?? {};
		confirming = false;
		resetSelection();
	}
	// orders sent from another computer
	if (game.phase.name !== "over") {
		const drafts = (inDraft() ? dDrafts : inSetup() ? sDrafts : inKauwela() ? kDrafts : inHiring() ? hDrafts : cDrafts) as Record<PlayerId, unknown>;
		for (const [p, o] of Object.entries(game.phase.submitted)) if (o) drafts[Number(p)] = structuredClone(o);
	}
	if (turned || planner === null || !v.mine.includes(planner)) {
		planner = null;
		nextPlanner();
	}
	if (fresh.length) {
		replayQueue = fresh;
		nextReplay();
		return;
	}
	draw();
}

// Play the next resolution I haven't seen. False if there are none.
function nextReplay(): boolean {
	const r = replayQueue.shift();
	if (!r) return false;
	game.replay = r;
	startPlayback();
	return playback !== null;
}

async function openOnline(id: string, key: string | null): Promise<void> {
	onlineError = onlineInfo = onlineConfirm = null;
	onlineDialog = "opening";
	onlineBusy = true;
	draw();
	const r = await ask<GameView>({ action: "view", id, key });
	onlineBusy = false;
	if (failed(r)) {
		onlineError = r.error;
		return draw();
	}
	await showOnline(r, key, true);
}

// Ask the server to do something to this game, and show the game as it is afterwards
async function askOnline(request: Record<string, unknown>, done: string | null = null): Promise<boolean> {
	if (!online || onlineBusy) return false;
	const id = online.id;
	onlineBusy = true;
	onlineError = onlineInfo = onlineConfirm = null;
	draw();
	const r = await ask<GameView>({ ...request, id });
	onlineBusy = false;
	if (online?.id !== id) return false; // gone elsewhere meanwhile
	if (failed(r)) {
		onlineError = r.error;
		draw();
		void checkOnline(true);
		return false;
	}
	await showOnline(r, null, false);
	onlineInfo = done;
	if (!playback) draw();
	return true;
}

async function submitOnline(order: unknown): Promise<void> {
	const sent = await askOnline({ action: "submit", seat: planner, turn: online!.turn, order });
	if (!sent || playback) return;
	resetSelection();
	nextPlanner(); // if I hold another seat, its turn next
	draw();
}

// Has anything changed? Not while I'm watching a replay or in the middle of a request.
async function checkOnline(keepError = false): Promise<void> {
	if (!online || onlineBusy || playback || recap || checking || menuOpen) return;
	const { id, version } = online;
	const key = onlineKey;
	checking = true;
	try {
		const s = await ask<{ version: number }>({ action: "status", id, key });
		if (failed(s) || s.version === version || online?.id !== id || onlineBusy || playback) return;
		const v = await ask<GameView>({ action: "view", id, key });
		if (failed(v) || online?.id !== id || onlineBusy || playback || v.version < online.version) return;
		const error = onlineError;
		const info = onlineInfo;
		// don't redraw under someone typing an address
		if (document.activeElement?.classList.contains("lb-email") && v.status === "lobby") return;
		await showOnline(v, key, false);
		if (keepError) onlineError = error;
		onlineInfo = info;
		if (!playback) draw();
	} finally {
		checking = false;
	}
}
window.setInterval(() => {
	if (!document.hidden) void checkOnline();
}, POLL_MS);
document.addEventListener("visibilitychange", () => {
	if (!document.hidden) void checkOnline();
});

async function openGames(): Promise<void> {
	onlineDialog = "games";
	newGameOpen = false;
	joining = null;
	onlineError = onlineConfirm = null;
	if (!cloud?.email()) return draw(); // only the games in this browser
	onlineBusy = true;
	draw();
	const r = await ask<{ games: GameRow[] }>({ action: "list" });
	onlineBusy = false;
	if (failed(r)) onlineError = r.error;
	else gameRows = r.games;
	draw();
}

// The games kept in this browser: the one in progress, and finished ones
function localRows(): LocalRow[] {
	if (saveTimer !== null) {
		clearTimeout(saveTimer);
		writeAutosave(); // up to the last change
	}
	const current = storedSave();
	return [
		...(current && current.game.phase.name !== "over" ? [{ id: "here", text: describeSave(current), finished: false }] : []),
		...finishedGames().map((s) => {
			const w = s.game.phase.name === "over" ? s.game.phase.winner : null;
			return { id: finishedId(s), text: `${describeSave(s).replace(": finished", `: ${w === null ? "finished" : `${s.game.players[w].name} won`} in round ${s.game.round}`)}`, finished: true };
		}),
	];
}

function openLocal(id: string): void {
	const save = id === "here" ? storedSave() : finishedGames().find((s) => finishedId(s) === id);
	onlineDialog = null;
	onlineConfirm = null;
	if (!save) return;
	applySave(save);
	menuOpen = false;
	notice = null;
}

function deleteLocal(id: string): void {
	onlineConfirm = null;
	const gone = id === "here" ? storedSave() : finishedGames().find((s) => finishedId(s) === id);
	if (id === "here") localStorage.removeItem(SAVE_KEY);
	else keepFinished(finishedGames().filter((s) => finishedId(s) !== id));
	// if it's the one on the board, clear the board, or it would be saved again
	if (gone && realGame && !online && sameGame(saveData(), gone)) {
		endPlayback();
		emptyTable();
	}
}

// Delete an online game, or leave it to the others
async function deleteOnline(id: string, bold: boolean): Promise<void> {
	onlineBusy = true;
	onlineError = null;
	draw();
	const r = await ask<{ done: string }>({ action: "leave", id, bold });
	onlineBusy = false;
	if (failed(r)) {
		onlineError = r.error;
		return draw();
	}
	try {
		localStorage.removeItem(draftsKey(id));
	} catch {
		// storage blocked: nothing was kept
	}
	if (online?.id === id) leaveOnline();
	await openGames();
}

async function createOnline(): Promise<void> {
	readNewGameForm();
	const f = ngForm;
	const settings = newGameSettings();
	if (typeof settings === "string") {
		f.error = settings;
		return draw();
	}
	onlineBusy = true;
	f.error = "";
	draw();
	const r = await ask<GameView>({
		action: "create", title: f.title, deal: f.deal, placement: f.placement, planet: f.planet,
		remindDays: Number(f.remind) || null, takeoverDays: Number(f.takeover) || null, standIn: f.standIn,
		seats: settings.names.map((name, i) => ({ name, colour: settings.colours[i], kind: f.kinds[i], email: f.kinds[i] === "invite" ? f.emails[i].trim() : "" })),
	});
	onlineBusy = false;
	if (failed(r)) {
		f.error = r.error;
		return draw();
	}
	f.emails = f.emails.map(() => "");
	f.title = "";
	await showOnline(r, null, true);
}

async function cancelOnline(): Promise<void> {
	if (!online) return;
	const r = await ask<{ cancelled: boolean }>({ action: "cancel", id: online.id });
	if (failed(r)) {
		onlineError = r.error;
		return draw();
	}
	leaveOnline();
	void openGames();
}

async function openInvitation(token: string): Promise<void> {
	joining = { token };
	draw();
	const r = await ask<{ joined?: string } & Omit<JoinInfo, "token">>({ action: "peek", token });
	if (failed(r)) joining = { token, error: r.error };
	else if (r.joined) {
		joining = null;
		return openOnline(r.joined, null);
	} else joining = { token, ...r };
	draw();
}

async function joinOnline(): Promise<void> {
	if (!joining || onlineBusy) return;
	const name = document.querySelector<HTMLInputElement>("#jn-name")?.value ?? joining.name;
	onlineBusy = true;
	draw();
	const r = await ask<GameView>({ action: "join", token: joining.token, name });
	onlineBusy = false;
	if (failed(r)) {
		joining = { ...joining, name, error: r.error };
		return draw();
	}
	joining = null;
	await showOnline(r, null, true);
}

async function copyText(text: string, what: string): Promise<void> {
	try {
		await navigator.clipboard.writeText(text);
		onlineInfo = `${what} copied. Paste it into a message.`;
	} catch {
		window.prompt(`Copy this ${what.toLowerCase()}:`, text);
	}
	draw();
}

// A link in the address: ?join=… (an invitation), ?game=… (a game), with &key=… to watch
// without signing in. Signing in can lose the address, so the link is noted down first.
function noteLink(): void {
	const join = params.get("join");
	const id = params.get("game");
	if (!cloud || (!join && !id)) return;
	pendingLink = { join, id, key: params.get("key") };
	onlineKey = pendingLink.key;
	if (!pendingLink.key) {
		try {
			localStorage.setItem(LINK_KEY, JSON.stringify(pendingLink));
		} catch {
			// storage blocked: the link still works if they're signed in already
		}
	}
	newGameOpen = false;
	menuOpen = false; // straight to the game, or the invitation
	onlineDialog = "opening";
}

async function followLink(): Promise<void> {
	if (!cloud) return;
	let link = pendingLink;
	if (link?.key && link.id) {
		pendingLink = null;
		return openOnline(link.id, link.key);
	}
	if (!cloud.email()) return;
	try {
		link ??= JSON.parse(localStorage.getItem(LINK_KEY) ?? "null") as typeof link;
		localStorage.removeItem(LINK_KEY);
	} catch {
		// storage blocked
	}
	pendingLink = null;
	if (!link) return;
	newGameOpen = false;
	menuOpen = false;
	onlineDialog = null;
	if (link.join) return openInvitation(link.join);
	if (link.id) return openOnline(link.id, null);
}

// ---------- choosing moku (ranked deal) and placing starting units ----------

function dDraft(): RegionId[] {
	if (planner === null) return [];
	return (dDrafts[planner] ??= []);
}

function sDraft(): SetupDraft {
	if (planner === null) return { placements: [] };
	return (sDrafts[planner] ??= { placements: [] });
}

const PRINCIPAL = new Set(PRINCIPAL_MOKU.map((m) => m.id));

// Clicking a moku while ranking adds it to the end of the list, or takes it off
function toggleRank(id: RegionId): void {
	if (region(id).kind !== "moku") return;
	if (!PRINCIPAL.has(id)) {
		alertBox = `${moku(id).name} always starts empty, so it can't be ranked`;
		return;
	}
	const list = dDraft();
	const i = list.indexOf(id);
	if (i >= 0) list.splice(i, 1);
	else list.push(id);
}

function setupOrderOf(d: SetupDraft): SetupOrder | null {
	if (!d.aliiMoku || !d.aliiBeach) return null;
	return { placements: d.placements, aliiMoku: d.aliiMoku, aliiBeach: d.aliiBeach };
}

// Extra starting units not yet placed
function setupUnplaced(): UnitType[] {
	const left = SETUP_EXTRA_UNITS.slice();
	for (const p of sDraft().placements) {
		const i = left.indexOf(p.type);
		if (i >= 0) left.splice(i, 1);
	}
	return left;
}

function countList(types: UnitType[]): string {
	const counts = new Map<UnitType, number>();
	for (const t of types) counts.set(t, (counts.get(t) ?? 0) + 1);
	return [...counts].map(([t, n]) => `${UNIT_STATS[t].name}${n > 1 ? ` ×${n}` : ""}`).join(", ");
}

// What still stops this setup from being submitted
function setupErrors(): string[] {
	if (planner === null) return [];
	const d = sDraft();
	const out: string[] = [];
	const left = setupUnplaced();
	if (left.length) out.push(`Still to place: ${countList(left)}`);
	if (!d.aliiMoku) out.push("Still to place: your aliʻi, with its escort and waʻa");
	if (!out.length) {
		const e = validateSetupOrder(game, planner, setupOrderOf(d)!);
		if (e) out.push(e);
	}
	return out;
}

// The board with this player's starting units where they're to go (faded)
function setupPreview(): { state: GameState; planned: Set<string> } {
	const after = clone(game);
	if (planner === null) return { state: after, planned: new Set() };
	const d = sDraft();
	for (const p of d.placements) addUnit(after, p.type, planner, { at: "moku", moku: p.moku });
	if (d.aliiMoku) {
		addUnit(after, "alii", planner, { at: "moku", moku: d.aliiMoku });
		for (const t of ALII_ESCORT) addUnit(after, t, planner, { at: "moku", moku: d.aliiMoku });
		if (d.aliiBeach) addWaa(after, "waa", planner, { state: "beached", moku: d.aliiMoku, sea: d.aliiBeach });
	}
	const planned = new Set<string>([...Object.keys(after.units), ...Object.keys(after.waa)].filter((id) => !(id in game.units) && !(id in game.waa)));
	return { state: after, planned };
}

// Spread the extra units not yet placed over the moku with fewest so far; put the aliʻi,
// if not yet placed, with the most units
function placeSetupRest(): void {
	if (planner === null) return;
	const d = sDraft();
	const owned = mokuOwnedBy(game, planner);
	for (const type of setupUnplaced()) {
		const counts = owned.map((m) => [m, d.placements.filter((x) => x.moku === m).length] as const).filter(([, n]) => n < SETUP_MAX_EXTRA_PER_MOKU);
		if (!counts.length) break;
		const min = Math.min(...counts.map(([, n]) => n));
		d.placements.push({ moku: counts.find(([, n]) => n === min)![0], type });
	}
	if (!d.aliiMoku && owned.length) {
		const size = (m: RegionId) => d.placements.filter((x) => x.moku === m).length;
		const best = owned.slice().sort((a, b) => size(b) - size(a))[0];
		d.aliiMoku = best;
		d.aliiBeach = moku(best).beaches[0].sea;
	}
}

// ---------- hiring and placement ----------

// What is still to be placed: the pool less what's been placed
function unplaced(): { units: UnitType[]; waa: WaaType[]; ground: boolean } {
	if (planner === null) return { units: [], waa: [], ground: false };
	const pool = placementPool(game, planner, hDraft().hire);
	const units = pool.units.slice();
	for (const x of hDraft().units) {
		const i = units.indexOf(x.type);
		if (i >= 0) units.splice(i, 1);
	}
	const waa = pool.waa.slice();
	for (const x of hDraft().waa) {
		const i = waa.indexOf(x.type);
		if (i >= 0) waa.splice(i, 1);
	}
	return { units, waa, ground: grantFor(game, planner).trainingGround && !hDraft().trainingGround };
}

// id is a moku, or (placing a waʻa, once its moku is chosen) the sea zone of the beach wanted
function placeAt(id: RegionId): void {
	if (mode.kind !== "place") return;
	if (mode.what === "setup") {
		sDraft().placements.push({ moku: id, type: mode.type });
		if (!setupUnplaced().includes(mode.type)) mode = { kind: "idle" };
		return;
	}
	if (mode.what === "alii") {
		const s = sDraft();
		if (region(id).kind === "moku") {
			const beaches = moku(id).beaches;
			if (beaches.length > 1) {
				// step 1 of 2: moku chosen; now pick the beach for its waʻa (by its sea zone)
				mode = { kind: "place", what: "alii", moku: id };
				return;
			}
			s.aliiMoku = id;
			s.aliiBeach = beaches[0].sea;
		} else if (mode.moku) {
			s.aliiMoku = mode.moku;
			s.aliiBeach = id;
		} else return;
		mode = { kind: "idle" };
		return;
	}
	const d = hDraft();
	if (mode.what === "unit") d.units.push({ moku: id, type: mode.type });
	else if (mode.what === "waa") {
		if (region(id).kind === "moku") {
			const beaches = moku(id).beaches;
			if (beaches.length > 1) {
				// step 1 of 2: moku chosen; now pick which beach (by its sea zone)
				mode = { kind: "place", what: "waa", type: mode.type, moku: id };
				return;
			}
			d.waa.push({ moku: id, sea: beaches[0].sea, type: mode.type });
		} else if (mode.moku) d.waa.push({ moku: mode.moku, sea: id, type: mode.type });
		else return;
	} else d.trainingGround = id;
	// keep placing the same kind while there are more of it (a waʻa starts again at choosing the moku)
	const left = unplaced();
	if (mode.what === "unit") {
		if (!left.units.includes(mode.type)) mode = { kind: "idle" };
	} else if (mode.what === "waa") {
		mode = left.waa.includes(mode.type) ? { kind: "place", what: "waa", type: mode.type } : { kind: "idle" };
	} else mode = { kind: "idle" };
}

// Fewer hired: take back placements that no longer have a unit to go with them
function trimPlacements(): void {
	if (planner === null) return;
	const d = hDraft();
	const pool = placementPool(game, planner, d.hire);
	const keep = <T extends { type: string }>(list: T[], allowed: string[]): T[] => {
		const left = allowed.slice();
		const out: T[] = [];
		for (const x of list) {
			const i = left.indexOf(x.type);
			if (i >= 0) {
				left.splice(i, 1);
				out.push(x);
			}
		}
		return out;
	};
	d.units = keep(d.units, pool.units);
	d.waa = keep(d.waa, pool.waa);
}

// Put everything not yet placed into the moku with fewest new units so far
function placeRest(): void {
	if (planner === null) return;
	const d = hDraft();
	const owned = mokuOwnedBy(game, planner);
	if (!owned.length) return;
	const left = unplaced();
	for (const type of left.units) {
		const counts = owned.map((m) => [m, d.units.filter((x) => x.moku === m).length] as const);
		const min = Math.min(...counts.map(([, n]) => n));
		// among the emptiest, prefer moku with fewest units already there
		const choice = counts.filter(([, n]) => n === min).map(([m]) => m).sort((a, b) => unitsInMoku(game, a).length - unitsInMoku(game, b).length)[0];
		d.units.push({ moku: choice, type });
	}
	const coast = owned.filter((m) => moku(m).beaches.length);
	const home = aliiOf(game, planner);
	const homeMoku = home?.location.at === "moku" && coast.includes(home.location.moku) ? home.location.moku : coast[0];
	for (const type of left.waa) if (homeMoku) d.waa.push({ moku: homeMoku, sea: moku(homeMoku).beaches[0].sea, type });
}

function handleAction(act: string, data: DOMStringMap): void {
	switch (act) {
		case "tab":
			if (online ? !online.mine.includes(Number(data.pid)) : isBot(Number(data.pid))) break;
			if (privacyOn() && Number(data.pid) !== planner) handover = Number(data.pid);
			planner = Number(data.pid);
			resetSelection();
			break;
		case "bots-on":
			computersPlay(true);
			if (nextReplay()) return;
			break;
		case "bots-watch":
			watching = true;
			return playOn();
		case "bots-stop":
			watching = false;
			finishing = false;
			break;
		case "bots-finish":
			void finishGame();
			return;
		case "handover-ok":
			handover = null;
			break;
		case "menu":
			if (playback?.playing) handleAction("pb-play", {}); // a replay waits
			if (recap?.playing) handleAction("rc-play", {});
			menuOpen = true;
			menuError = null;
			break;
		case "menu-continue":
			menuOpen = false;
			notice = null;
			void checkOnline(); // anything that happened meanwhile
			break;
		case "menu-kept":
			openLocal("here");
			break;
		case "menu-online":
			void openGames();
			return;
		case "si-open":
			signInOpen = true;
			break;
		case "command-ok":
			commandSeen.add(commandKey());
			try {
				localStorage.setItem(COMMAND_KEY, JSON.stringify([...commandSeen].slice(-200)));
			} catch {
				// private browsing: shown again after a reload
			}
			break;
		case "units-ref":
			unitsOpen = !unitsOpen;
			try {
				localStorage.setItem(UNITS_KEY, unitsOpen ? "open" : "closed");
			} catch {
				// private browsing: it's only remembered until the page is closed
			}
			return draw();
		case "mv-open":
			openMoving();
			break;
		case "mv-kind":
			readMoving();
			break;
		case "mv-close":
			moving = null;
			break;
		case "mv-go":
			void moveOnline();
			return;
		case "si-close":
			signInOpen = false;
			break;
		case "rules":
			openRules();
			return;
		case "save-file":
			saveToFile();
			break;
		case "load-file":
			loadFromFile();
			break;
		case "notice-ok":
			notice = null;
			break;
		// signing in, privacy and usage
		case "si-send":
			void sendSignIn();
			return;
		case "si-verify":
			void verifySignIn();
			return;
		case "si-back":
			signIn = { ...signIn, step: "email", code: "", error: "" };
			break;
		case "si-privacy":
			signIn.showPrivacy = !signIn.showPrivacy;
			break;
		case "sign-out":
			// the game keeps its record, so its rounds count again once its host signs back in
			// (the database ignores updates from anyone else)
			if (online) leaveOnline(); // the next person to sign in shouldn't see it
			if (cloud) void cloud.signOut().then(() => draw());
			recordSynced = "";
			isAdminUser = false;
			break;
		case "privacy":
			infoDialog = "privacy";
			deleteConfirm = false;
			break;
		case "usage":
		case "usage-refresh":
			void openUsage();
			return;
		case "info-close":
			infoDialog = null;
			deleteConfirm = false;
			break;
		case "delete-ask":
			deleteConfirm = true;
			break;
		case "delete-cancel":
			deleteConfirm = false;
			break;
		case "delete-account":
			void deleteAccount();
			return;
		// ranking moku
		case "rank-move": {
			const list = dDraft();
			const i = Number(data.i);
			const j = i + Number(data.delta);
			if (j >= 0 && j < list.length) [list[i], list[j]] = [list[j], list[i]];
			break;
		}
		case "rank-rm":
			dDraft().splice(Number(data.i), 1);
			break;
		case "rank-clear":
			dDraft().length = 0;
			break;
		// placing starting units
		case "setup-place":
			mode = { kind: "place", what: "setup", type: data.type as UnitType };
			selectedMoku = null;
			break;
		case "setup-alii":
			mode = { kind: "place", what: "alii" };
			selectedMoku = null;
			break;
		case "setup-rm":
			sDraft().placements.splice(Number(data.i), 1);
			break;
		case "setup-rm-alii": {
			const d = sDraft();
			delete d.aliiMoku;
			delete d.aliiBeach;
			break;
		}
		case "setup-rest":
			placeSetupRest();
			mode = { kind: "idle" };
			break;
		case "set-alii-beach":
			sDraft().aliiBeach = data.value!;
			break;
		// the new-game screen
		case "ng-count":
			readNewGameForm();
			ngForm.count = Number(data.value);
			break;
		case "ng-colour":
			readNewGameForm(); // redraw so the swatch shows the new colour
			break;
		case "ng-cancel":
			newGameOpen = false;
			if (!quickStartDone()) menuOpen = true;
			ngForm.error = "";
			break;
		case "ng-start": {
			readNewGameForm();
			const settings = newGameSettings();
			if (typeof settings === "string") {
				ngForm.error = settings;
				break;
			}
			dropOnline();
			endPlayback();
			replayQueue = [];
			game = startGame(settings);
			kDrafts = {};
			cDrafts = {};
			hDrafts = {};
			dDrafts = {};
			sDrafts = {};
			newGameOpen = false;
			menuOpen = false;
			realGame = true;
			notice = null;
			startRecord();
			ngForm.error = "";
			resetSelection();
			nextPlanner();
			break;
		}
		case "pick": {
			const t = data.type as UnitType;
			const max = Number(data.max);
			picks[t] = Math.max(0, Math.min(max, (picks[t] ?? 0) + Number(data.delta)));
			rejoinPicked();
			break;
		}
		case "pick-none":
			picks = {};
			rejoinPicked();
			break;
		case "pick-all": {
			// as many as fit, the strongest first
			const counts = JSON.parse(data.counts!) as Partial<Record<UnitType, number>>;
			let room = Number(data.room);
			picks = {};
			for (const t of UNIT_ORDER) {
				const n = Math.min(counts[t] ?? 0, room);
				if (n) picks[t] = n;
				room -= n;
			}
			rejoinPicked();
			break;
		}
		case "path-join": {
			if (mode.kind !== "path") break;
			const here = mode.path[mode.path.length - 1];
			const units = mode.units;
			mode.units = [...units, ...pickedUnits(landMovable(here).filter((u) => !units.includes(u.id)))];
			picks = {};
			break;
		}
		case "set-standing": {
			const s = standing();
			const v = data.value!;
			if (data.field === "invaded") s.invaded = v as InvadedResponse;
			if (data.field === "navalStance") s.navalStance = v as NavalStance;
			if (data.field === "challenge") s.challenge = v as DuelChallenge;
			if (data.field === "acceptChallenge") s.acceptChallenge = v === "yes";
			if (data.field === "honourDuel") s.honourDuel = v === "yes";
			draft().standing = s;
			break;
		}
		case "casualty-move": {
			const order = standing().casualtyOrder.slice();
			const i = Number(data.i);
			const j = i + Number(data.delta);
			if (j >= 0 && j < order.length) [order[i], order[j]] = [order[j], order[i]];
			draft().standing = { ...standing(), casualtyOrder: order };
			break;
		}
		case "set-moku": {
			const m = data.moku!;
			const d = draft();
			const o = { ...(d.moku?.[m] ?? {}) };
			const v = data.value || undefined;
			if (data.field === "invaded") o.invaded = v as InvadedResponse | undefined;
			if (data.field === "retreatTo") o.retreatTo = v;
			d.moku = { ...(d.moku ?? {}), [m]: o };
			break;
		}
		case "set-waa-stance": {
			const d = draft();
			const v = data.value || undefined;
			d.waaStance = { ...(d.waaStance ?? {}) };
			if (v) d.waaStance[data.waa!] = v as NavalStance;
			else delete d.waaStance[data.waa!];
			break;
		}
		case "path-done":
			finishPath();
			break;
		case "cancel":
			if (mode.kind === "path" && mode.waa) selectedWaa = mode.waa;
			mode = { kind: "idle" };
			picks = {};
			break;
		case "go":
			onRegionClick(data.id!);
			return;
		case "board":
			onWaaClick([data.waa!]);
			return;
		case "open-waa":
			if (stack) chooseWaa(data.waa!);
			else {
				picks = {};
				mode = { kind: "idle" };
				onWaaClick([data.waa!]);
			}
			return;
		case "fleet-open": {
			const ids = stack?.ids.filter((id) => game.waa[id]?.owner === planner) ?? [];
			const waiting = stack?.picks ?? {};
			resetSelection();
			fleetSel = ids;
			picks = waiting;
			if (!Object.keys(picks).length) pickCrew(ids);
			openWindow();
			break;
		}
		case "fleet-launch":
			if (fleetSel) fleetLaunch(fleetSel);
			break;
		case "fleet-undo":
			for (const id of fleetSel ?? []) undoWaaStep(id);
			picks = {};
			break;
		case "waa-launch":
			if (selectedWaa) launchWaa(selectedWaa);
			break;
		case "waa-follow": {
			const orders = selectedWaa ? followOrders(selectedWaa) : null;
			if (selectedWaa && orders) {
				draft().waa[selectedWaa] = structuredClone(orders);
				picks = {};
			}
			break;
		}
		case "waa-scuttle":
			if (selectedWaa) addWaaAction(selectedWaa, { type: "scuttle" });
			break;
		case "waa-shore": {
			if (mode.kind !== "waaShore") break;
			const { waa, moku: at } = mode;
			picks = {};
			if (data.op === "beach") {
				addWaaAction(waa, { type: "beach", moku: at });
				mode = { kind: "idle" };
			} else mode = { kind: "waaUnits", waa, op: data.op as "embark" | "land", moku: at };
			break;
		}
		case "rally-on": {
			const m = data.moku!;
			const keep = rallyOf(moku(m).island)?.keep;
			setRally(moku(m).island, { moku: m, ...(keep ? { keep } : {}) });
			selectMoku(m);
			break;
		}
		case "rally-off":
			setRally(data.island!, null);
			if (selectedMoku) selectMoku(selectedMoku);
			break;
		case "rally-keep": {
			const r = rallyOf(data.island!);
			if (r) setRally(data.island!, { moku: r.moku, ...(Number(data.value) ? { keep: Number(data.value) } : {}) });
			if (selectedMoku) selectMoku(selectedMoku);
			break;
		}
		case "units-confirm": {
			if (mode.kind !== "waaUnits") break;
			const units = pickedUnits(waaUnitPool(mode.waa, mode.op, mode.moku));
			if (units.length) addWaaAction(mode.waa, { type: mode.op, moku: mode.moku, units });
			mode = { kind: "idle" };
			picks = {};
			windowNote = null;
			break;
		}
		case "ow-undo":
			if (selectedWaa) undoWaaStep(selectedWaa);
			picks = {};
			mode = { kind: "idle" };
			break;
		case "ow-done":
			resetSelection();
			break;
		case "ow-cancel":
			if (windowStart && planner !== null) {
				const d = draft();
				d.land = structuredClone(windowStart.land);
				d.waa = structuredClone(windowStart.waa);
			}
			mode = { kind: "idle" };
			picks = {};
			break;
		case "inland": {
			const units = data.units!.split(",");
			mode = { kind: "path", units, from: data.moku!, path: [], limit: inlandLimit(game, units.map((id) => game.units[id]).filter(Boolean)), fromLanding: true, ...(selectedWaa ? { waa: selectedWaa } : {}) };
			joinHere(); // units already there march on with them
			if (!windowStart) openWindow();
			selectedMoku = null;
			selectedWaa = null;
			break;
		}
		case "duel-reviewed":
			draft().standing = { ...standing(), duelReviewed: true };
			break;
		case "rm-land":
			draft().land.splice(Number(data.i), 1);
			pruneEmbarks();
			break;
		case "rm-waa-action": {
			const list = draft().waa[data.waa!];
			list.splice(Number(data.i));
			if (list.length === 0) delete draft().waa[data.waa!];
			break;
		}
		case "review":
			confirming = true;
			break;
		case "review-cancel":
			confirming = false;
			break;
		case "review-submit":
			confirming = false;
			submitCurrent();
			break;
		case "hire": {
			if (planner === null) break;
			const t = data.type as UnitType | WaaType;
			const d = hDraft();
			const n = Math.max(0, (d.hire[t] ?? 0) + Number(data.delta));
			if (n) d.hire[t] = n;
			else delete d.hire[t];
			trimPlacements();
			break;
		}
		case "place":
			if (data.what === "ground") mode = { kind: "place", what: "ground" };
			else if (data.what === "waa") mode = { kind: "place", what: "waa", type: data.type as WaaType };
			else mode = { kind: "place", what: "unit", type: data.type as UnitType };
			selectedMoku = null;
			selectedWaa = null;
			break;
		case "place-rest":
			placeRest();
			mode = { kind: "idle" };
			break;
		case "rm-place": {
			const d = hDraft();
			if (data.what === "ground") delete d.trainingGround;
			else (data.what === "waa" ? d.waa : d.units).splice(Number(data.i), 1);
			break;
		}
		case "set-promote":
			hDraft().promote = data.value || undefined;
			break;
		case "set-waa-beach": {
			const x = hDraft().waa[Number(data.i)];
			if (x) x.sea = data.value!;
			break;
		}
		case "withdraw": {
			if (planner === null) break;
			if (online) {
				resetSelection();
				void askOnline({ action: "withdraw", seat: planner, turn: online.turn });
				return;
			}
			const r = inDraft() ? withdrawDraft(game, planner) : inSetup() ? withdrawSetup(game, planner)
				: inKauwela() ? withdrawKauwela(game, planner) : inConsolidation() ? withdrawConsolidation(game, planner) : withdrawHiring(game, planner);
			if (r.ok) game = r.value;
			resetSelection();
			break;
		}
		case "pb-play":
			if (playback) {
				playback.playing = !playback.playing;
				if (playback.battle) {
					// a battle is showing: pause or resume it; the replay carries on after it
					if (playback.playing) playback.battle.play();
					else playback.battle.pause();
				} else if (playback.playing && !playback.busy) {
					if (playback.i >= playback.frames.length - 1) {
						cancelReplayWork();
						playback.i = 0;
						snapView();
					}
					scheduleNext(true);
				} else if (!playback.playing) clearTimer();
				// (resumed part-way through a move: that move carries on to the next by itself)
			}
			break;
		case "pb-prev":
			if (playback) {
				cancelReplayWork();
				playback.playing = false;
				playback.i = Math.max(0, playback.i - 1);
				snapView();
			}
			break;
		case "pb-next":
			if (playback) {
				cancelReplayWork();
				playback.playing = false;
				void advance();
				return;
			}
			break;
		case "pb-battles":
			showBattles = !showBattles;
			if (!showBattles && playback?.battle) playback.battle.skip();
			break;
		case "pb-speed":
			if (playback) playback.speed = data.speed as Speed;
			break;
		case "pb-mode":
			setReplayMode(data.mode as ReplayMode);
			break;
		case "pb-end":
			endPlayback();
			if (nextReplay()) return;
			if (watching && watchable()) {
				window.setTimeout(() => watching && !playback && watchable() && playOn(), 800);
				break;
			}
			watching = false;
			void checkOnline(); // anything that happened while watching
			break;
		case "rc-open":
			startRecap();
			break;
		case "rc-close":
			stopRecap();
			nextPlanner();
			void checkOnline(); // anything that happened while watching
			break;
		case "rc-go":
			goToSeason(Number(data.i));
			break;
		case "rc-prev":
			goToSeason((recap?.i ?? 0) - 1);
			break;
		case "rc-next":
			goToSeason((recap?.i ?? 0) + 1);
			break;
		case "rc-play":
			if (!recap) break;
			recap.playing = !recap.playing;
			if (recap.playing && recap.i >= recap.seasons.length - 1) recap.i = 0; // again, from the start
			nextSeason();
			break;
		case "rc-speed":
			recapSpeed = data.speed as Speed;
			nextSeason();
			break;
		case "pb-watch":
			rewatching = planner;
			startPlayback();
			return;
		case "new-game":
			onlineDialog = null;
			newGameOpen = true;
			ngForm.error = "";
			break;
		// online games
		case "og-new":
			onlineDialog = null;
			newGameOpen = true;
			ngForm.online = true;
			ngForm.error = "";
			break;
		case "ng-where":
			readNewGameForm();
			ngForm.online = data.value === "online";
			ngForm.error = "";
			break;
		case "ng-kind":
			readNewGameForm();
			nameComputers();
			break;
		case "menu-solo":
			// the quickest way in: one person against three computer players
			ngForm = { ...ngForm, online: false, count: 4, error: "", placement: "random", kinds: ngForm.kinds.map((_, i) => (i ? "computer" : "me")) };
			nameComputers();
			newGameOpen = true;
			break;
		case "og-create":
			void createOnline();
			return;
		case "og-list":
			void openGames();
			return;
		case "og-open":
			void openOnline(data.id!, null);
			return;
		case "og-close":
			onlineDialog = null;
			joining = null;
			onlineError = null;
			if (!online) onlineKey = null;
			if (!online && !realGame) menuOpen = true;
			break;
		case "og-leave":
			leaveOnline();
			break;
		case "og-join":
			void joinOnline();
			return;
		case "og-confirm":
			onlineConfirm = data.what || null;
			break;
		case "og-delete":
			void deleteOnline(data.id!, data.bold === "1");
			return;
		case "local-open":
			openLocal(data.id!);
			break;
		case "local-del":
			deleteLocal(data.id!);
			break;
		case "og-copy":
			void copyText(data.text!, data.what!);
			return;
		case "og-invite": {
			const seat = Number(data.seat);
			const email = document.querySelector<HTMLInputElement>(`.lb-email[data-seat="${seat}"]`)?.value ?? "";
			void askOnline({ action: "invite", seat, email }, "Invitation sent.");
			return;
		}
		case "og-start":
			void askOnline({ action: "start" });
			return;
		case "og-cancel":
			void cancelOnline();
			return;
		case "og-computer":
			void askOnline({ action: "computer", seat: Number(data.seat), on: data.on === "1", ...(data.bold !== undefined ? { bold: data.bold === "1" } : {}) });
			return;
		case "og-notify":
			void askOnline({ action: "notify", on: !online?.notify });
			return;
	}
	draw();
}

// ---------- replay ----------

function clearTimer(): void {
	if (playback?.timer) clearTimeout(playback.timer);
	if (playback) playback.timer = null;
}

// Stop whatever the replay is in the middle of (a move animation, a zoom, a battle), so it
// can jump somewhere else. Pending steps check the token and quietly give up.
function cancelReplayWork(): void {
	if (!playback) return;
	const pb = playback;
	clearTimer();
	pb.token++;
	pb.battle?.close();
	pb.battle = null;
	pb.during = null;
	pb.busy = false;
	glide++; // stops a glide where it is
}

// Put the view straight onto what the current frame shows, without gliding
function snapView(): void {
	if (!playback) return;
	const { frames, i } = playback;
	Object.assign(view, i > 0 ? moveView(frameState(frames[i - 1]), frameState(frames[i]), frames[i]) : fullView());
}

function startPlayback(): void {
	const all = game.replay?.frames;
	if (!all?.length) return;
	stopRecap();
	cancelReplayWork();
	Object.assign(view, fullView()); // watch the whole board
	playback = { all, frames: framesFor(all, replayMode), i: 0, moveI: 0, playing: true, speed: playback?.speed ?? "normal", timer: null, token: 0, battle: null, busy: false, during: null };
	draw();
	scheduleNext(false);
}

// The engine records one frame per waʻa action or land move; frames with the same label
// belong to the same step. In "steps" mode each step's frames are merged into one: the
// board as it stands at the end of the step, with all its log lines and battles.
function framesFor(all: ReplayFrame[], mode: ReplayMode): ReplayFrame[] {
	if (mode === "moves") return all;
	const out: ReplayFrame[] = [];
	for (const f of all) {
		const prev = out[out.length - 1];
		if (prev && prev.label === f.label) {
			const battles = [...new Set([...(prev.battles ?? []), ...(f.battles ?? [])])];
			const fights = [...(prev.fights ?? []), ...(f.fights ?? [])];
			out[out.length - 1] = {
				label: f.label,
				units: f.units,
				waa: f.waa,
				owner: f.owner,
				log: [...prev.log, ...f.log],
				...(battles.length ? { battles } : {}),
				...(fights.length ? { fights } : {}),
			};
		} else out.push({ ...f, player: undefined });
	}
	return out;
}

// Index of the step (group of same-label frames) that frame i belongs to
function stepIndex(frames: ReplayFrame[], i: number): number {
	let n = 0;
	for (let k = 1; k <= i; k++) if (frames[k].label !== frames[k - 1].label) n++;
	return n;
}

// Switch between one-move-at-a-time and whole steps, staying at the same point in the round.
// Going from moves to steps shows the step the current move is in. Going back returns to
// the move you were on if you're still in its step; otherwise it shows the step's last
// move, so the board doesn't jump.
function setReplayMode(mode: ReplayMode): void {
	if (!playback || mode === replayMode) {
		replayMode = mode;
		return;
	}
	replayMode = mode;
	cancelReplayWork();
	const pb = playback;
	if (mode === "steps") {
		pb.moveI = pb.i;
		pb.i = stepIndex(pb.frames, pb.i);
		pb.frames = framesFor(pb.all, mode);
	} else {
		const step = pb.i;
		pb.frames = framesFor(pb.all, mode);
		if (stepIndex(pb.frames, pb.moveI) === step) pb.i = pb.moveI;
		else {
			let i = 0;
			while (i + 1 < pb.frames.length && stepIndex(pb.frames, i + 1) <= step) i++;
			pb.i = i;
		}
	}
	snapView();
	if (pb.playing) scheduleNext(false);
}

// How long to wait on a frame: longer when there's more to read
function holdFor(f: ReplayFrame, speed: Speed): number {
	const sp = SPEEDS[speed];
	return sp.hold + Math.min(Math.max(f.log.length - 1, 0), 6) * sp.perLine;
}

function endPlayback(): void {
	stopRecap();
	cancelReplayWork();
	if (playback) Object.assign(view, fullView());
	playback = null;
	if (rewatching !== null && pending().includes(rewatching)) {
		// back to the player who stopped to watch it again, with no hand-over
		planner = rewatching;
		handover = null;
	} else nextPlanner();
	rewatching = null;
}

// Wait on the current frame, then animate to the next
function scheduleNext(immediate: boolean): void {
	if (!playback) return;
	clearTimer();
	const pb = playback;
	pb.timer = window.setTimeout(() => {
		if (playback !== pb || !pb.playing) return;
		if (pb.i >= pb.frames.length - 1) {
			pb.playing = false;
			draw();
			void animateView(fullView(), SPEEDS[pb.speed].move); // finish on the whole board
			// watching the computers play on: on to the next replay, or the next round
			if (watching) window.setTimeout(() => playback === pb && !pb.playing && watching && handleAction("pb-end", {}), 1500);
			return;
		}
		void advance();
	}, immediate ? 0 : holdFor(pb.frames[pb.i], pb.speed));
}

const wait = (ms: number) => new Promise<void>((res) => window.setTimeout(res, ms));

// Move to the next frame: glide the map to where it happens, slide the pieces, then play
// each battle (if battles are shown) in the battle box. The map stays there until the next
// move, and glides straight on to that one.
async function advance(): Promise<void> {
	if (!playback || playback.i >= playback.frames.length - 1) return;
	const pb = playback;
	clearTimer();
	const token = ++pb.token;
	const stale = () => playback !== pb || pb.token !== token;
	const prev = frameState(pb.frames[pb.i]);
	pb.i += 1;
	const frame = pb.frames[pb.i];
	const fights = showBattles ? frame.fights ?? [] : [];
	const ms = SPEEDS[pb.speed].move;
	pb.busy = true;
	document.getElementById("side")!.innerHTML = sidebar();

	const target = fights.length ? battleView(fights.map((f) => f.where)) : moveView(prev, frameState(frame), frame);
	if (fights.length || !alreadyInView(target)) {
		drawBoard(prev);
		await animateView(target, ms * 0.8);
		if (stale()) return;
	}
	// While battles play, the board shows the fighters still standing and the moku still held
	// by whoever held it, so the outcome isn't given away before the battle box shows it
	const during = fights.length ? beforeBattles(prev, frameState(frame), fights) : frameState(frame);
	const { base, movers } = transition(prev, during);
	drawBoard(base, { movers, battles: frame.battles });
	startMovers(document.querySelector("#board svg")!, ms);
	await wait(ms + 50);
	if (stale()) return;
	pb.during = fights.length ? during : null;
	draw();

	for (const report of fights) {
		const box = new BattleBox(document.getElementById("battle")!, report, {
			players: game.players,
			phaseMs: () => PHASE_MS[pb.speed],
			autoClose: () => pb.playing,
		});
		pb.battle = box;
		document.getElementById("side")!.innerHTML = sidebar();
		await box.done;
		if (stale()) return;
		pb.battle = null;
	}
	if (fights.length) {
		pb.during = null;
		draw(); // the board and log as they stand after the battles
	}
	pb.busy = false;
	if (pb.playing) scheduleNext(false);
}

// The board as the battles begin: this frame's positions, but with the units that fall in
// its battles still standing where they were, and the battle sites still held by their
// previous owners
function beforeBattles(prev: GameState, cur: GameState, fights: BattleReport[]): GameState {
	const s = clone(cur);
	for (const f of fights) {
		for (const u of [...f.attackers, ...f.defenders]) if (!s.units[u.id] && prev.units[u.id]) s.units[u.id] = structuredClone(prev.units[u.id]);
		if (f.kind === "land") s.owner[f.where] = prev.owner[f.where];
	}
	// a waʻa sunk in battle keeps its place until the battle is over
	for (const w of Object.values(prev.waa)) if (!s.waa[w.id] && Object.values(s.units).some((u) => u.location.at === "waa" && u.location.waa === w.id)) s.waa[w.id] = structuredClone(w);
	return s;
}

// A view of the battle sites, in the part of the board the battle box doesn't cover
function battleView(where: RegionId[]): ViewBox {
	const boxes = where.map(regionBox);
	const x0 = Math.min(...boxes.map((b) => b.x));
	const y0 = Math.min(...boxes.map((b) => b.y));
	const x1 = Math.max(...boxes.map((b) => b.x + b.w));
	const y1 = Math.max(...boxes.map((b) => b.y + b.h));
	const boardEl = document.getElementById("board")!;
	const W = boardEl.clientWidth || 1000;
	const H = boardEl.clientHeight || 700;
	const full = fullView();
	// a viewBox with the board's own shape, so the map fills it exactly
	let w = Math.max((x1 - x0) * 3.5, full.w / 3);
	let h = (w * H) / W;
	if ((y1 - y0) * 2.2 > h) {
		h = (y1 - y0) * 2.2;
		w = (h * W) / H;
	}
	const open = Math.max(0.35, (W - BATTLE_BOX_W - 32) / W); // share of the width left of the box
	const y = Math.max(full.y, Math.min(full.y + full.h - h, (y0 + y1) / 2 - h / 2)); // not past the map's top or bottom
	return { x: (x0 + x1) / 2 - (w * open) / 2, y: h < full.h ? y : (y0 + y1) / 2 - h / 2, w, h };
}

// A view of everything that changes in a frame: pieces that move (both ends of the move),
// appear or are lost, moku that change hands, and fighting
function moveView(prev: GameState, cur: GameState, frame: ReplayFrame): ViewBox {
	const pts: [number, number][] = [];
	for (const m of transition(prev, cur).movers) pts.push(m.from, m.to);
	const changed = (s: GameState, other: GameState) => {
		for (const u of Object.values(s.units)) {
			const at = other.units[u.id] ? null : unitPoint(s, u);
			if (at) pts.push(at);
		}
		for (const w of Object.values(s.waa)) if (!other.waa[w.id]) pts.push(waaPoint(s, w));
	};
	changed(prev, cur);
	changed(cur, prev);
	for (const w of Object.values(cur.waa)) if (prev.waa[w.id] && prev.waa[w.id].owner !== w.owner) pts.push(waaPoint(cur, w));
	for (const m of MOKU) if (prev.owner[m.id] !== cur.owner[m.id]) pts.push(labelPoint(m.id));
	for (const id of frame.battles ?? []) pts.push(labelPoint(id));
	const full = fullView();
	if (!pts.length) return full; // nothing to look at in particular
	const xs = pts.map((p) => p[0]);
	const ys = pts.map((p) => p[1]);
	const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
	const boardEl = document.getElementById("board")!;
	const shape = (boardEl.clientHeight || 700) / (boardEl.clientWidth || 1000);
	// room around the action, and never closer than a third of the map
	const w = Math.max((x1 - x0) * 1.8, ((y1 - y0) * 1.8) / shape, full.w / 3);
	const h = w * shape;
	if (w >= full.w * 0.9 || h >= full.h) return full;
	// centred on the action, without showing what lies beyond the edge of the map
	const within = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
	return { x: within((x0 + x1) / 2 - w / 2, full.x, full.x + full.w - w), y: within((y0 + y1) / 2 - h / 2, full.y, full.y + full.h - h), w, h };
}

// No need to move the map if it's at much the same zoom and the action is near the middle
function alreadyInView(target: ViewBox): boolean {
	const size = view.w / target.w;
	const dx = Math.abs(view.x + view.w / 2 - target.x - target.w / 2);
	const dy = Math.abs(view.y + view.h / 2 - target.y - target.h / 2);
	return size > 0.95 && size < 1.3 && dx < target.w * 0.15 && dy < target.h * 0.15;
}

// Glide the map's view to a target. A later glide, or anything that stops the replay's
// current move, takes over from this one.
let glide = 0;
function animateView(target: ViewBox, ms: number): Promise<void> {
	const me = ++glide;
	const from = { ...view };
	const centre = (v: ViewBox): [number, number] => [v.x + v.w / 2, v.y + v.h / 2];
	const [ax, ay] = centre(from);
	const [bx, by] = centre(target);
	// between places far apart, pull back on the way so the board can be followed
	const widest = Math.max(from.w, target.w);
	const back = Math.min(Math.max(0, Math.hypot(bx - ax, by - ay) - widest * 0.5) * 0.8, Math.max(0, fullView().w - widest));
	const start = performance.now();
	return new Promise((res) => {
		const tick = (now: number) => {
			if (me !== glide) return res();
			const t = Math.max(0, Math.min(1, (now - start) / ms));
			const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2; // ease in-out
			const w = from.w + (target.w - from.w) * e + back * Math.sin(Math.PI * e);
			const ratio = from.h / from.w + (target.h / target.w - from.h / from.w) * e;
			const h = w * ratio;
			view.x = ax + (bx - ax) * e - w / 2;
			view.y = ay + (by - ay) * e - h / 2;
			view.w = w;
			view.h = h;
			if (t === 1) Object.assign(view, target);
			document.querySelector("#board svg")?.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
			if (t < 1) requestAnimationFrame(tick);
			else res();
		};
		requestAnimationFrame(tick);
	});
}

function frameState(f: ReplayFrame): GameState {
	const s = clone(game);
	s.units = structuredClone(f.units);
	s.waa = structuredClone(f.waa);
	s.owner = { ...f.owner };
	return s;
}

function unitPoint(s: GameState, u: Unit): [number, number] | null {
	if (u.location.at === "moku") return labelPoint(u.location.moku);
	const w = s.waa[u.location.waa];
	return w ? waaPoint(s, w) : null;
}

// The board for an animated step: the new positions with the moving pieces taken out,
// and the moving pieces sliding from old to new
function transition(prev: GameState, cur: GameState): { base: GameState; movers: Mover[] } {
	const base = clone(cur);
	const groups = new Map<string, Mover>();
	for (const u of Object.values(cur.units)) {
		const before = prev.units[u.id];
		if (!before || JSON.stringify(before.location) === JSON.stringify(u.location)) continue;
		const from = unitPoint(prev, before);
		const to = unitPoint(cur, u);
		delete base.units[u.id];
		if (!from || !to) continue;
		const key = `${u.owner}:${u.type}:${from}:${to}`;
		const g = groups.get(key);
		if (g) g.count++;
		else groups.set(key, { icon: iconFor(u.type), colour: cur.players[u.owner].colour, from, to, count: 1 });
	}
	for (const w of Object.values(cur.waa)) {
		const before = prev.waa[w.id];
		if (!before) continue;
		if (JSON.stringify(before.position) === JSON.stringify(w.position)) {
			// one captured where it lies changes colour once the captor has arrived
			base.waa[w.id].owner = before.owner;
			continue;
		}
		delete base.waa[w.id];
		const cargo = unitsOnWaa(cur, w.id).length;
		const from = waaPoint(prev, before);
		const to = waaPoint(cur, w);
		const key = `waa:${before.owner}:${from}:${to}`;
		const g = groups.get(key);
		if (g) {
			g.count += cargo;
			g.waa!++;
			if (w.type === "peleleu") g.icon = waaIcon(w.type);
		} else {
			const seas = before.position.sea === w.position.sea ? [w.position.sea] : [before.position.sea, w.position.sea];
			groups.set(key, { icon: waaIcon(w.type), colour: cur.players[before.owner].colour, from, to, via: voyage(from, to, seas), count: cargo, waa: 1 });
		}
	}
	// cargo of a moving waʻa travels with it
	for (const u of Object.values(base.units)) if (u.location.at === "waa" && !base.waa[u.location.waa]) delete base.units[u.id];
	return { base, movers: [...groups.values()] };
}

// ---------- the recap ----------
// The board at the end of every season, one after another, with the turning points picked
// out. It uses the history kept in the game, so it works part-way through as well.

const RECAP: Record<Speed, { season: number; mark: number }> = { slow: { season: 1800, mark: 2400 }, normal: { season: 1000, mark: 1600 }, fast: { season: 500, mark: 800 } };

const canRecap = () => !playback && !recap && (game.phase.name === "over" || game.round >= 2 || inConsolidation() || inHiring());

function startRecap(): void {
	const seasons = seasonsOf(game);
	if (!seasons.length) return;
	resetSelection();
	Object.assign(view, fullView());
	recap = { seasons, i: 0, playing: true, timer: null };
	nextSeason();
}

function stopRecap(): void {
	if (recap?.timer) clearTimeout(recap.timer);
	recap = null;
}

// Wait on this season, longer if something happened, then go on to the next
function nextSeason(): void {
	const r = recap;
	if (!r) return;
	if (r.timer) clearTimeout(r.timer);
	r.timer = null;
	if (!r.playing) return;
	const pace = RECAP[recapSpeed];
	r.timer = window.setTimeout(() => {
		if (recap !== r || !r.playing) return;
		if (r.i >= r.seasons.length - 1) r.playing = false;
		else r.i++;
		draw();
		nextSeason();
	}, pace.season + Math.min(3, r.seasons[r.i].marks.length) * pace.mark);
}

function goToSeason(i: number): void {
	if (!recap) return;
	recap.i = Math.max(0, Math.min(recap.seasons.length - 1, i));
	recap.playing = false;
	nextSeason();
}

// One number for each player, season by season: moku held, or mana. Clicking goes to that
// season.
function recapChart(of: "moku" | "mana"): string {
	const { seasons, i } = recap!;
	const value = (s: Season, p: PlayerId): number | undefined => (of === "moku" ? mokuHeld(s, p) : s.mana?.[p]);
	const all = seasons.flatMap((s) => game.players.map((p) => value(s, p.id))).filter((v): v is number => v !== undefined);
	const top = Math.max(of === "moku" ? VICTORY_MOKU : 10, ...all);
	const low = Math.min(0, ...all);
	const [W, H, L, R, T, B] = [292, of === "moku" ? 150 : 130, 20, 8, 8, 18];
	const x = (n: number) => L + (seasons.length > 1 ? (n * (W - L - R)) / (seasons.length - 1) : 0);
	const y = (v: number) => H - B - ((v - low) * (H - T - B)) / (top - low);
	// a player who is out has no mana to follow
	const shown = (s: Season, p: PlayerId) => (of === "mana" && s.out.includes(p) ? undefined : value(s, p));
	const lines = game.players.map((p) => {
		const points = seasons.flatMap((s, n) => {
			const v = shown(s, p.id);
			return v === undefined ? [] : [`${x(n).toFixed(1)},${y(v).toFixed(1)}`];
		});
		return `<polyline points="${points.join(" ")}" style="stroke:${p.colour}"><title>${esc(p.name)}</title></polyline>`;
	}).join("");
	const dots = game.players.map((p) => {
		const v = shown(seasons[i], p.id);
		return v === undefined ? "" : `<circle cx="${x(i)}" cy="${y(v)}" r="3.5" style="fill:${p.colour}" />`;
	}).join("");
	const marks = seasons.map((s, n) => (s.marks.some((m) => m.kind !== "lead") ? `<path class="rc-mark" d="M ${x(n)} ${H - B + 3} l 3 5 h -6 z" />` : "")).join("");
	const each = (W - L - R) / Math.max(1, seasons.length - 1);
	const hits = seasons.map((s, n) => `<rect class="rc-hit" data-act="rc-go" data-i="${n}" x="${x(n) - each / 2}" y="0" width="${each}" height="${H}"><title>${seasonName(s)}</title></rect>`).join("");
	const label = (v: number) => `<text x="${L - 4}" y="${y(v) + 3}" text-anchor="end">${String(v).replace("-", "−")}</text>`;
	const goal = of === "moku" ? `<line class="rc-win" x1="${L}" y1="${y(VICTORY_MOKU)}" x2="${W - R}" y2="${y(VICTORY_MOKU)}" />${label(VICTORY_MOKU)}` : label(top);
	return `<svg class="rc-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${of === "moku" ? "Moku held by each player" : "Each player's mana"} over the game">
		<line class="rc-axis" x1="${L}" y1="${y(0)}" x2="${W - R}" y2="${y(0)}" />${label(0)}${goal}${low < -1 ? label(low) : ""}
		<line class="rc-now" x1="${x(i)}" y1="${T}" x2="${x(i)}" y2="${H - B}" />${lines}${dots}${marks}
		<text x="${W - R}" y="${H - 2}" text-anchor="end">round ${seasons[seasons.length - 1].round}</text>${hits}</svg>`;
}

function recapPanel(): string {
	const r = recap!;
	const s = r.seasons[r.i];
	const last = r.i === r.seasons.length - 1;
	const held = game.players.map((p) => ({ p, n: mokuHeld(s, p.id) })).sort((a, b) => b.n - a.n);
	const highlights = r.seasons.flatMap((x, n) => x.marks.filter((m) => m.kind !== "lead").map((m) => `<li><button class="link" data-act="rc-go" data-i="${n}">${x.stage === "start" ? "Start" : `Round ${x.round}`}</button> ${esc(m.text)}</li>`));
	return `<div class="panel playback recap"><h2>${game.phase.name === "over" ? "The whole game" : "The story so far"}</h2>
		<p class="step-no">${seasonName(s)}</p>
		<div class="pb-controls">
			<button data-act="rc-prev" ${r.i === 0 ? "disabled" : ""} title="Previous season">◀</button>
			<button data-act="rc-play">${r.playing ? "Pause" : last ? "Replay" : "Play"}</button>
			<button data-act="rc-next" ${last ? "disabled" : ""} title="Next season">▶</button>
			<span class="speeds">${(Object.keys(SPEEDS) as Speed[]).map((v) => `<button class="speed ${recapSpeed === v ? "on" : ""}" data-act="rc-speed" data-speed="${v}">${v}</button>`).join("")}</span>
		</div>
		<h3>Moku held</h3>${recapChart("moku")}
		<h3>Mana</h3>${recapChart("mana")}
		<ol class="players rc-held">${held.map(({ p, n }) => `<li><span class="swatch" style="background:${p.colour}"></span>${esc(p.name)} <span class="stat">${s.out.includes(p.id) ? "out" : `${n} moku${s.mana ? ` · mana ${s.mana[p.id]}` : ""}`}</span></li>`).join("")}</ol>
		${s.units === undefined ? `<p class="hint">This game began before full histories were kept, so its early rounds show who held each moku, but not where the units were.</p>` : ""}
		<p class="hint"><span class="rc-key">▲</span> A highlight: something in the list below happened then. Click a chart to go there.</p>
		<button class="primary" data-act="rc-close">${last ? "Close" : "Stop watching"}</button>
		${highlights.length ? `<h3>Highlights</h3><ul class="rc-list">${highlights.join("")}</ul>` : ""}</div>`;
}

// The season and what happened in it, written over the map
function drawCaption(): void {
	const el = document.getElementById("caption")!;
	const s = recap && !menuOpen ? recap.seasons[recap.i] : null;
	el.innerHTML = s ? `<p class="rc-when">${seasonName(s)}</p>${s.marks.map((m) => `<p class="rc-${m.kind}">${esc(m.text)}</p>`).join("")}` : "";
	el.classList.toggle("open", s !== null);
}

// ---------- rendering ----------

function drawBoard(state: GameState, extra: { planned?: Set<string>; movers?: Mover[]; battles?: RegionId[]; marks?: RegionId[] } = {}): void {
	const watching = playback !== null || recap !== null;
	document.getElementById("board")!.replaceChildren(
		renderBoard(state, {
			planned: extra.planned,
			battles: extra.battles,
			movers: extra.movers,
			marks: extra.marks,
			selected: watching || handover !== null ? null : selectedMoku ?? (mode.kind === "path" ? mode.from : null),
			selectedWaa: watching || handover !== null ? null : selectedWaa ?? fleetSel?.[0] ?? null,
			targets: watching ? undefined : targetsForMode(),
			routes: watching ? undefined : routes(),
			badges: rankBadges(),
			mine: canPlan() ? planner : null,
			onRegionClick,
			onWaaClick,
			onUnitClick,
			rally: canPlan() && movingPhase() ? Object.values(standing().rally ?? {}).map((r) => r.moku) : undefined,
			picked: selectedMoku && mode.kind === "idle" && !selectedWaa ? { moku: selectedMoku, types: new Set(UNIT_ORDER.filter((t) => (picks[t] ?? 0) > 0)) } : undefined,
			view,
		}),
	);
}

// The player's ranked list, numbered on the map
function rankBadges(): Map<RegionId, string> | undefined {
	if (playback || recap || !inDraft() || planner === null || handover !== null) return undefined;
	return new Map(dDraft().map((m, i) => [m, String(i + 1)]));
}

function draw(): void {
	scheduleAutosave();
	syncRecord();
	saveOnlineDrafts();
	document.title = online && !onlineKey && pending().some((p) => online!.mine.includes(p)) ? "● Your turn · Aliʻi Ai Moku" : "Aliʻi Ai Moku";
	if (recap) {
		const s = recap.seasons[recap.i];
		const marks = s.marks.flatMap((m) => (m.kind === "island" ? [] : m.at));
		drawBoard(seasonBoard(game, s), { marks: s.marks.some((m) => m.kind === "battle") ? marks.filter((id) => !s.marks.some((m) => m.kind === "battle" && m.at.includes(id))) : marks, battles: s.marks.filter((m) => m.kind === "battle").flatMap((m) => m.at) });
	} else if (playback) {
		drawBoard(playback.during ?? frameState(playback.frames[playback.i]), { battles: playback.frames[playback.i].battles });
	} else {
		const pv = planView();
		drawBoard(pv.state, { planned: pv.planned });
	}
	// A problem drawing the panel must never freeze the screen silently
	try {
		drawMenu();
		drawCaption();
		drawUnitsRef();
		drawCommand();
		document.getElementById("side")!.innerHTML = sidebar();
		drawWindow();
		settleOrders();
		const modal = signInRequired() && infoDialog !== "privacy" ? (!menuOpen || signInOpen ? signInDialog() : "") : onlineModal() || (confirming ? reviewDialog() : newGameOpen ? newGameDialog()
			: infoDialog === "privacy" ? privacyDialog() : infoDialog === "usage" ? usageDialog() : "");
		document.getElementById("modal")!.innerHTML = modal;
		document.getElementById("modal")!.classList.toggle("open", modal !== "");
	} catch (e) {
		console.error(e);
		resetSelection();
		confirming = false;
		document.getElementById("side")!.innerHTML = `<div class="errors"><p><b>Something went wrong drawing this panel.</b> The selection was cleared; your orders are kept. Please tell Claude: ${esc(String(e))} (seed ${seed}, round ${game.round})</p></div>` + sidebar();
	}
}

// ---------- the aliʻi's command, when the Makahiki changes it ----------
// When a player's mana crosses a level that changes what the aliʻi can do (land moves,
// attacks, how far waʻa with it sail and how much they do), a notice in the middle of the map
// says so as their hiring opens, once.

const COMMAND_KEY = "alii-ai-moku:command-seen";
const commandSeen = (() => {
	try {
		return new Set<string>(JSON.parse(localStorage.getItem(COMMAND_KEY) ?? "[]"));
	} catch {
		return new Set<string>();
	}
})();
const commandKey = () => `${online?.id ?? seed}:${game.round}:${planner}`;

function commandNews(): string {
	if (planner === null || !inHiring() || menuOpen || playback || recap || handover !== null || confirming || commandSeen.has(commandKey())) return "";
	const r = game.makahiki?.reports[planner];
	if (!r) return "";
	const [a, b] = [aliiCommand(r.before), aliiCommand(r.after)];
	if (a.moves === b.moves && a.attacks === b.attacks) return "";
	const up = b.moves + b.attacks > a.moves + a.attacks;
	const row = (what: string, x: number, y: number) => (x === y ? "" : `<li>${what}: <b>${x} → ${y}</b></li>`);
	return `<div class="cmd-box ${up ? "up" : "down"}"><h3>${r.newAlii ? "A new aliʻi starts again at mana 0" : up ? "Your aliʻi's command grows" : "Your aliʻi's command shrinks"}</h3>
		<p class="stat">${esc(game.players[planner].name)} · mana ${r.before} → ${r.after}</p>
		<ul>${row("Land moves", a.moves, b.moves)}${row("Attacks", a.attacks, b.attacks)}${row("Sea zones for waʻa going with the aliʻi", a.range, b.range)}${row("Actions for those waʻa", a.actions, b.actions)}</ul>
		<p class="hint">Units marching with the aliʻi, and waʻa sailing with it, share these. Point at the aliʻi on the map, or see the units table, any time.</p>
		<div class="buttons"><button class="primary" data-act="command-ok">OK</button></div></div>`;
}

function drawCommand(): void {
	const el = document.getElementById("command")!;
	const html = commandNews();
	el.classList.toggle("open", html !== "");
	if (el.dataset.html !== html) {
		el.innerHTML = html;
		el.dataset.html = html;
	}
}

// ---------- the units at a glance ----------
// A small table in the upper right of the map, folded to a button when not wanted. Open the
// first time; after that, as the player last left it (in this browser).

const UNITS_KEY = "alii-ai-moku:units";
let unitsOpen = (() => {
	try {
		return localStorage.getItem(UNITS_KEY) !== "closed";
	} catch {
		return true;
	}
})();

function unitsRef(): string {
	const s = UNIT_STATS;
	const n = (v: number | null) => (v === null ? "–" : `${v}+`);
	const rows: [UnitType, string, string, string, string, string][] = [
		["pololu", "long spear", "", n(s.pololu.missile), n(s.pololu.melee), n(s.pololu.naval)],
		["pikoi", "tripping cord", "the tripped can't strike", `${n(s.pikoi.missile)} trip`, `${n(s.pikoi.melee)} tripped`, n(s.pikoi.naval)],
		["koa", "warrior", "", n(s.koa.missile), n(s.koa.melee), n(s.koa.naval)],
		["ihe", "throwing spear", "", n(s.ihe.missile), n(s.ihe.melee), n(s.ihe.naval)],
		["maa", "sling", "", n(s.maa.missile), n(s.maa.melee), n(s.maa.naval)],
		["lua", "hand-to-hand", "better each round; mana only", n(s.lua.missile), `${n(s.lua.melee)} ▸ 3+`, n(s.lua.naval)],
		["alii", "you", "bonuses for those with you", `${n(s.alii.missile)} rd 1`, n(s.alii.melee), n(s.alii.naval)],
	];
	const body = rows.map(([type, what, special, missile, melee, sea]) => `<tr>
		<td><span class="ur-icon"><img src="${iconUrl(iconFor(type))}" alt="" /></span></td>
		<td><span class="ur-name">${UNIT_STATS[type].name}</span><span class="ur-what">${what}${special ? ` · ${special}` : ""}</span></td>
		<td class="ur-missile">${missile}</td><td>${melee}</td><td class="ur-sea">${sea}</td></tr>`).join("");
	return `<div class="ur-head"><b>Units</b><span><a href="rules.html#units" target="_blank" rel="noopener">rules table</a> <button class="link" data-act="units-ref" aria-expanded="true" aria-label="Fold the units table">▴</button></span></div>
		<table><thead><tr><th></th><th></th><th>missile</th><th>melee</th><th>sea</th></tr></thead><tbody>${body}</tbody></table>
		<p class="ur-foot">d12: roll the number or higher to hit</p>${planner !== null && !inDraft() ? `<p class="ur-foot">${esc(game.players[planner].name)}'s aliʻi, mana ${game.players[planner].mana}: ${aliiCommandText(game.players[planner].mana)}</p>` : ""}`;
}

function drawUnitsRef(): void {
	const el = document.getElementById("units-ref")!;
	const shown = !menuOpen && !recap && !inDraft();
	el.className = shown ? (unitsOpen ? "open" : "folded") : "";
	const html = !shown ? "" : unitsOpen ? unitsRef() : `<button data-act="units-ref" aria-expanded="false">Units ▾</button>`;
	if (el.innerHTML !== html && el.dataset.html !== html) {
		el.innerHTML = html;
		el.dataset.html = html;
	}
}

// ---------- the opening screen ----------

// The picture behind the menu: src/title/battle.jpg if there is one, otherwise the game's
// own map. (The painting isn't in the public repository: see .gitignore.)
const TITLE_ART = Object.values(import.meta.glob<string>("./title/battle.jpg", { eager: true, query: "?url", import: "default" }))[0] ?? null;

function drawMenu(): void {
	const el = document.getElementById("menu")!;
	const html = menuOpen ? mainMenu() : "";
	el.classList.toggle("open", menuOpen);
	// what's behind it can't be reached with the keyboard meanwhile
	for (const id of ["board", "side", "orders"]) document.getElementById(id)!.inert = menuOpen;
	if (html === menuHtml) return; // unchanged: keep the keyboard's place
	menuHtml = html;
	el.innerHTML = html;
}
let menuHtml = "";

function mainMenu(): string {
	const item = (act: string, label: string, note = "", primary = false) =>
		`<button class="menu-item ${primary ? "main" : ""}" data-act="${act}"><b>${label}</b>${note ? `<span>${note}</span>` : ""}</button>`;
	const account = cloud?.email();
	let items = "";
	if (signInRequired()) items += item("si-open", "Sign in to play", "By email, with no password", true);
	else {
		const over = game.phase.name === "over" && (online || realGame);
		const kept = !online && realGame && !over ? null : storedSave();
		const going = over ? "" : online ? esc(online.title || "Your online game") : realGame ? esc(describeSave({ ...saveData(), savedAt: "" })) : "";
		if (going || quickStart) items += item("menu-continue", "Continue", going, true);
		// another game in this browser, behind the one being looked at
		else if (kept && kept.game.phase.name !== "over") items += item("menu-kept", "Continue", esc(describeSave({ ...kept, savedAt: "" })), true);
		if (over) items += item("menu-continue", "Back to the finished game");
		items += item("menu-solo", "Play against the computer", "", !going && !quickStart);
		items += item("new-game", "New game");
		items += item("menu-online", "My games");
		items += item("load-file", "Load a saved game");
	}
	items += item("rules", "Rules");
	const small = [`<button class="link" data-act="privacy">Privacy</button>`];
	if (isAdminUser) small.push(`<button class="link" data-act="usage">Usage</button>`);
	if (account) small.push(`<button class="link" data-act="sign-out">Sign out</button>`);
	return `<img class="menu-art ${TITLE_ART ? "" : "plain"}" src="${TITLE_ART ?? "map.jpg"}" alt="" />
		<div class="menu-shade"></div>
		<nav class="menu-panel" aria-label="Main menu">
			<h1>Aliʻi Ai Moku</h1>
			<p class="menu-sub">The chief who eats the islands</p>
			${menuError ? `<div class="errors"><p>${esc(menuError)}</p></div>` : ""}
			<div class="menu-items">${items}</div>
			<p class="menu-small">${account ? `Signed in as ${esc(account)}<br />` : ""}${small.join(" · ")}</p>
			<p class="copyright">Aliʻi Ai Moku™ was created by Kalani L. Chapman ©</p>
		</nav>
		${TITLE_ART ? `<p class="menu-credit">Painting: <i>Battle at Nuʻuanu Pali</i> (detail), Herb Kawainui Kāne</p>` : ""}`;
}

// The rules open in their own tab, so they can be read beside the game. The single-file
// copy of the game carries them inside it.
function openRules(): void {
	const inside = (window as unknown as { AAM_RULES?: string }).AAM_RULES;
	const url = inside ? URL.createObjectURL(new Blob([inside], { type: "text/html" })) : "rules.html";
	window.open(url, "_blank");
}

function drawWindow(): void {
	const box = document.getElementById("orders")!;
	const html = ordersWindow();
	// keep the keyboard's place, and the scroll, as the window is rebuilt
	const was = document.activeElement instanceof HTMLElement && box.contains(document.activeElement) ? { ...document.activeElement.dataset } : null;
	const scroll = box.querySelector(".ow-body")?.scrollTop ?? 0;
	box.innerHTML = html;
	box.classList.toggle("open", html !== "");
	const body = box.querySelector(".ow-body");
	if (body) body.scrollTop = scroll;
	if (was?.act) {
		const same = [...box.querySelectorAll<HTMLButtonElement>("button[data-act]")].filter((b) => !b.disabled && b.dataset.act === was.act);
		(same.find((b) => Object.entries(was).every(([k, v]) => b.dataset[k] === v)) ?? same[0])?.focus();
	}
}

function sidebar(): string {
	let html = `<h1>Aliʻi Ai Moku</h1>`;
	if (notice) html += `<div class="notice"><p>${esc(notice)}</p><button class="link" data-act="notice-ok">OK</button></div>`;
	if (recap) return html + recapPanel();
	if (playback) {
		const t = game.replay?.title ?? "";
		const season = t.startsWith("Kauwela") ? "Kauwela (action)" : t.startsWith("Consolidation") ? "End of the Kauwela, and the Makahiki" : "Makahiki (planning)";
		html += `<p class="phase">Round ${game.replay?.round} · ${season}</p>`;
		html += playbackPanel();
	} else if (online?.status === "lobby") html += `<p class="phase">Waiting for players</p>`;
	else {
		const phase = inDraft() ? "Setup · choosing moku" : inSetup() ? "Setup · starting units" : inKauwela() ? "Kauwela (action)" : inConsolidation() ? "Kauwela · consolidation" : inHiring() ? "Makahiki · hiring and placement" : "Game over";
		html += inDraft() || inSetup() ? `<p class="phase">${phase}</p>` : `<p class="phase">Round ${game.round} · ${phase}</p>`;
		if (inDraft() || inSetup() || inKauwela() || inConsolidation() || inHiring()) html += planningPanel();
		if (game.phase.name === "over") html += gameOverPanel();
	}
	html += `<h2>Players</h2><ol class="players">`;
	for (const pid of game.turnOrder) {
		const p = game.players[pid];
		const leaderless = aliiOf(game, pid) || inDraft() || inSetup() ? "" : ` · <span class="warn" title="No aliʻi: a koa, maʻa or lua they hire can be promoted the Makahiki after, if it survives">no aliʻi</span>`;
		html += `<li><span class="swatch" style="background:${p.colour}"></span>${esc(p.name)} <span class="stat">mana ${p.mana} · ${mokuOwnedBy(game, p.id).length} moku${leaderless}</span></li>`;
	}
	html += `</ol>`;
	if (canRecap() && game.phase.name !== "over") html += `<p><button class="link" data-act="rc-open">Watch the story so far</button></p>`;
	const out = game.players.filter((p) => p.eliminated);
	if (out.length) html += `<p class="stat">Out of the game: ${out.map((p) => esc(p.name)).join(", ")}</p>`;
	if (selectedMoku && mode.kind === "idle" && !playback && handover === null && !(canPlan() && region(selectedMoku).kind === "moku")) html += mokuInfo(selectedMoku);
	if (online && online.status !== "lobby") html += onlinePanel(online, { watching: onlineKey !== null, site: SITE, error: onlineError, info: onlineInfo, busy: onlineBusy, confirm: onlineConfirm, hasLocal: storedSave() !== null, showBots });
	html += `<p class="seed"><button class="link" data-act="menu">main menu</button> · <button class="link" data-act="rules">rules</button>${realGame ? ` · <button class="link" data-act="save-file">save to file</button>` : ""}${realGame && !online && cloud && game.phase.name !== "over" ? ` · <button class="link" data-act="mv-open">put this game online</button>` : ""}</p>`;
	if (realGame) html += `<p class="hint">Saved automatically in this browser after every change.</p>`;
	if (!online) html += `<p class="seed">seed ${seed}</p>`;
	if (isAdminUser && recordProblem) html += `<div class="errors"><p>${esc(recordProblem)}</p></div>`;
	html += `<p class="copyright">Aliʻi Ai Moku™ was created by Kalani L. Chapman ©</p>`;
	return html;
}

function playbackPanel(): string {
	const pb = playback!;
	const f = pb.frames[pb.i];
	const last = pb.i === pb.frames.length - 1;
	const title = game.replay?.title ?? "Results";
	let html = `<div class="panel playback"><h2>${esc(title)}</h2>`;
	html += `<div class="pb-mode">${(["moves", "steps"] as ReplayMode[]).map((m) => `<button class="mode ${replayMode === m ? "on" : ""}" data-act="pb-mode" data-mode="${m}">${m === "moves" ? "One move at a time" : "Whole steps"}</button>`).join("")}</div>`;
	html += `<label class="pb-battles"><input type="checkbox" data-act="pb-battles" ${showBattles ? "checked" : ""}> Play out battles, dice by dice</label>`;
	// above the text, so they stay put as it grows and shrinks
	const unit = replayMode === "moves" ? "move" : "step";
	html += `<div class="pb-controls">
		<button data-act="pb-prev" ${pb.i === 0 ? "disabled" : ""} title="Previous ${unit}">◀</button>
		<button data-act="pb-play">${pb.playing ? "Pause" : last ? "Replay" : "Play"}</button>
		<button data-act="pb-next" ${last ? "disabled" : ""} title="Next ${unit}">▶</button>
		<span class="speeds">${(Object.keys(SPEEDS) as Speed[]).map((s) => `<button class="speed ${pb.speed === s ? "on" : ""}" data-act="pb-speed" data-speed="${s}">${s}</button>`).join("")}</span>
	</div>`;
	html += `<p class="step-no">${esc(stepHeading(pb, f))}</p>`;
	if (f.player !== undefined) {
		const p = game.players[f.player];
		html += `<p class="pb-player" style="color:${p.colour}">${esc(p.name)}</p>`;
	}
	// while a battle is playing in the battle box, leave its outcome out of the log
	let lines = f.log;
	if (pb.battle) {
		const cut = lines.findIndex((t) => /^\s+(Round|Free attack)/.test(t));
		if (cut >= 0) lines = [...lines.slice(0, cut), "⚔ The battle is being fought…"];
	}
	html += lines.length ? `<ul class="log">${lines.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : `<p class="hint">${f.label === "Start" ? "Positions as orders begin." : "Nothing happened in this step."}</p>`;
	const next = inConsolidation() ? "consolidation" : inHiring() ? "hiring and placement" : game.phase.name === "over" ? "the final board" : `planning round ${game.round}`;
	html += `<button class="primary" data-act="pb-end">${last ? "Continue to" : "Skip to"} ${next}</button>`;
	if (watching) html += `<p class="hint">Playing on by itself, round after round.</p><button data-act="bots-stop">Stop after this round</button>`;
	return html + `</div>`;
}

// e.g. "Step 2 of 3 · move 4 of 7", "Land moves · move 2 of 5", "Before the first step"
function stepHeading(pb: NonNullable<typeof playback>, f: ReplayFrame): string {
	if (f.label === "Start") return "Before the first step";
	let text: string;
	if (/^Step/.test(f.label)) {
		const steps = pb.all.filter((g) => /^Step/.test(g.label)).map((g) => g.label);
		const total = new Set(steps).size;
		text = `${f.label} of ${total}`;
	} else text = ({ Land: "Land moves", "Waʻa": "Waʻa actions", Aftermath: "After the fighting", Mana: "The Makahiki reckoning: mana and income", Placement: "New forces placed" } as Record<string, string>)[f.label] ?? f.label;
	if (replayMode === "moves") {
		// position of this frame among the consecutive frames of its step
		let first = pb.i;
		while (first > 0 && pb.frames[first - 1].label === f.label) first--;
		let end = pb.i;
		while (end + 1 < pb.frames.length && pb.frames[end + 1].label === f.label) end++;
		text += ` · move ${pb.i - first + 1} of ${end - first + 1}`;
	}
	return text;
}

function planningPanel(): string {
	const pend = pending();
	if (planner === null) nextPlanner();
	let html = `<div class="tabs">`;
	for (const pid of game.turnOrder) {
		const p = game.players[pid];
		const done = !pend.includes(pid);
		html += `<button class="tab ${pid === planner ? "on" : ""} ${done ? "done" : ""}" data-act="tab" data-pid="${pid}" ${(online && !online.mine.includes(pid)) || isBot(pid) ? "disabled" : ""} style="--c:${p.colour}">${done ? "✓ " : ""}${esc(p.name)}${online?.seats[pid].computer || isBot(pid) ? ` <span title="Played by the computer">⚙</span>` : ""}</button>`;
	}
	html += `</div>`;
	if (planner === null && !online && !people().length) {
		const everySide = game.players.every((p) => isBot(p.id));
		const head = everySide ? "The computer plays every side" : game.players.length - (game.options?.computers?.length ?? 0) > 1 ? "Everyone is out but the computer players" : "You're out";
		if (finishing) return html + `<div class="panel"><h2>${head}</h2><p>Playing round ${game.round}…</p><button data-act="bots-stop">Stop</button></div>`;
		if (watching) return html + `<div class="panel"><h2>${head}</h2><p>Playing on…</p><button data-act="bots-stop">Stop after this round</button></div>`;
		return html + `<div class="panel"><h2>${head}</h2><p>Watch them fight it out, round after round, or one round at a time, or go straight to the end.</p>
			<div class="bot-buttons"><button class="primary" data-act="bots-watch">Watch them play on</button><button data-act="bots-on">Play the next round</button><button data-act="bots-finish">Skip to the end</button></div></div>`;
	}
	if (planner === null) {
		if (online && game.replay) html += `<button class="link" data-act="pb-watch">Watch the last ${replayName()} again</button>`;
		return html;
	}
	if (handover !== null) return html + handoverPanel();
	const me = game.players[planner];
	const title = inDraft() ? `${esc(me.name)}'s moku` : inSetup() ? `${esc(me.name)}'s starting units` : inKauwela() ? `${esc(me.name)}'s orders` : inConsolidation() ? `${esc(me.name)}'s consolidation` : `${esc(me.name)}'s Makahiki`;
	html += `<div class="panel"><h2 style="color:${me.colour}">${title}</h2>`;
	if (isSubmitted(planner)) {
		html += `<p>Submitted. ${online ? "You" : esc(me.name)} can take these back and change them until the last player submits.</p>`;
		html += inDraft() ? draftList(false) : inSetup() ? setupList(false) : inHiring() ? manaReport(planner) + promotionPanel(planner, false) + placementList(false) : ordersList(false);
		html += `<button data-act="withdraw">Withdraw and edit</button>`;
		html += `<p class="hint">Still to submit: ${pend.map((p) => esc(game.players[p].name)).join(", ")}</p></div>`;
		return html;
	}
	if (inDraft()) return html + draftPanel(pend) + `</div>`;
	if (inSetup()) return html + setupPanel(pend) + `</div>`;
	if (inHiring()) return html + hiringPanel(pend) + `</div>`;
	if (inConsolidation()) {
		html += `<p class="hint">Consolidation, the end of the Kauwela: move units one moku into your own moku or an empty one (taking it), and either give each waʻa one action or sail it one sea zone, to shore up your position before the Makahiki counts mana and income. Moku held by other players' units are off limits; players move in turn order, so an empty moku goes to whoever is first.</p>`;
	}
	if (game.replay) html += `<button class="link" data-act="pb-watch">Watch the last ${replayName()} again</button>`;
	html += duelReviewPanel();
	html += `<p class="hint">Click one of your moku or waʻa on the map to give it orders. Scroll to zoom, drag to pan.</p>`;
	html += ordersList(true);
	if (inKauwela()) html += standingPanel();
	const errors = planErrors();
	if (errors.length) html += `<div class="errors">${errors.map((e) => `<p>${esc(e)}</p>`).join("")}</div>`;
	if (alertBox) {
		html += `<div class="errors"><p>${esc(alertBox)}</p></div>`;
		alertBox = null;
	}
	const any = draft().land.length > 0 || Object.keys(draft().waa).length > 0;
	html += `<button class="primary ${any ? "" : "quiet"}" data-act="review" ${errors.length || mode.kind !== "idle" ? "disabled" : ""}>${any ? "Review and submit…" : "Submit with no orders…"}</button>`;
	html += `<p class="hint">Still to submit: ${pend.map((p) => esc(game.players[p].name)).join(", ")}</p></div>`;
	return html;
}

const INVADED_LABEL: Record<InvadedResponse, string> = { "free-attack": "Free attack as they land (−1 mana if your aliʻi takes it)", hold: "Hold and fight", retreat: "Withdraw before they land (no battle)" };
const NAVAL_LABEL: Record<NavalStance, string> = { engage: "Engage", avoid: "Avoid battle", "if-stronger": "Engage only if stronger" };

function select(act: string, attrs: string, options: [string, string][], current: string): string {
	return `<select data-change="${act}" ${attrs}>${options.map(([v, l]) => `<option value="${v}" ${v === current ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
}

// What this moku's defenders do if enemies land, overriding the standing orders
function mokuDefencePanel(mokuId: RegionId): string {
	const o = draft().moku?.[mokuId] ?? {};
	const def = standing().invaded;
	const opts: [string, string][] = [["", `Standing order (${INVADED_LABEL[def].toLowerCase()})`], ...Object.entries(INVADED_LABEL)];
	const now = o.invaded ? INVADED_LABEL[o.invaded].split(" (")[0].toLowerCase() : "standing order";
	let html = `<details class="ow-more" data-more="defence" ${defenceOpen ? "open" : ""}><summary>If enemies land here: ${now}</summary>${select("set-moku", `data-moku="${mokuId}" data-field="invaded"`, opts, o.invaded ?? "")}`;
	const neighbours = landNeighbours(mokuId);
	const rOpts: [string, string][] = [["", "Best available"], ...neighbours.map((n) => [n, moku(n).name] as [string, string])];
	if (moku(mokuId).beaches.length) rOpts.push(["sea", "Their waʻa, out to sea"]);
	html += `<p class="hint">If they withdraw (ahead of a landing, or after honouring a lost single combat), they go to:</p>${select("set-moku", `data-moku="${mokuId}" data-field="retreatTo"`, rOpts, o.retreatTo ?? "")}</details>`;
	return html;
}

const CHALLENGE_LABEL: Record<DuelChallenge, string> = {
	never: "Never",
	champion: "Yes, with our best champion (never the aliʻi)",
	alii: "Yes: our aliʻi if theirs is there, otherwise our best champion",
};

// Champions' single combat: possible in battles of 20 or more units (8 or more on the weaker side)
function duelSettings(s: StandingOrders): string {
	return `<p class="label">Single combat (battles of 20+ units, 8+ on the weaker side):</p>
		<label>Challenge before battle ${select("set-standing", `data-field="challenge"`, Object.entries(CHALLENGE_LABEL), s.challenge ?? "never")}</label>
		<label>If challenged by a champion ${select("set-standing", `data-field="acceptChallenge"`, [["yes", "Accept"], ["no", "Decline (−1 mana if we're stronger)"]], s.acceptChallenge === false ? "no" : "yes")}</label>
		<p class="hint">A challenge from their aliʻi to ours is always accepted. Honouring a lost duel means withdrawing (defending) or calling off the attack (attacking).</p>
		<label>If our champion loses ${select("set-standing", `data-field="honourDuel"`, [["yes", "Honour it"], ["no", "Fight on (−1 mana defending, −2 attacking)"]], s.honourDuel === false ? "no" : "yes")}</label>`;
}

// From round 2 aliʻi can be attacked: a one-time prompt to look at the single-combat orders
function duelReviewPanel(): string {
	if (!inKauwela() || game.round < 2 || standing().duelReviewed) return "";
	return `<div class="mode review-duel"><p><b>Aliʻi can now be attacked directly</b></p>
		<p class="hint">Before a big battle, either side may challenge the other to single combat between champions. Check how your forces will answer.</p>
		${duelSettings(standing())}
		<button data-act="duel-reviewed">These are right</button></div>`;
}

function standingPanel(): string {
	const s = standing();
	const order = s.casualtyOrder;
	let html = `<details class="standing" ${standingOpen ? "open" : ""}><summary>Standing orders</summary>
		<p class="hint">How your forces behave in battle. Kept from round to round; individual moku and waʻa can override them.</p>
		<label>When enemies land in your moku ${select("set-standing", `data-field="invaded"`, Object.entries(INVADED_LABEL), s.invaded)}</label>
		<p class="hint">Once a battle begins there is no retreat: on land it is fought to the end; at sea, for up to three rounds.</p>
		<label>At sea ${select("set-standing", `data-field="navalStance"`, Object.entries(NAVAL_LABEL), s.navalStance)}</label>
		${duelSettings(s)}
		<p class="label">Casualties, first to fall at the top:</p><ol class="casualties">`;
	order.forEach((t, i) => {
		html += `<li>${UNIT_STATS[t].name}<span><button class="x" data-act="casualty-move" data-i="${i}" data-delta="-1" ${i === 0 ? "disabled" : ""}>▲</button><button class="x" data-act="casualty-move" data-i="${i}" data-delta="1" ${i === order.length - 1 ? "disabled" : ""}>▼</button></span></li>`;
	});
	return html + `</ol></details>`;
}

// An empty waʻa beaches only if no enemy units are there when its turn comes. Within a step
// waʻa act before land moves, so a march has to clear the shore by the end of the step before.
function emptyBeachNote(waaId: string, actions: WaaAction[], i: number): string {
	const step = waaSteps(game.waa[waaId].position, actions.slice(0, i + 1)).steps.length;
	return step > 1
		? `Enemy-held now: an empty waʻa will beach here only if the shore is clear by the end of step ${step - 1}.`
		: "Enemy-held now: an empty waʻa will beach here only if the shore is clear when it arrives.";
}

const removeButton = (editable: boolean) => (act: string, extra: string, title: string) => (editable ? ` <button class="x" data-act="${act}" ${extra} title="${title}">✕</button>` : "");

// New orders light up and fade in the lists. Each draw rebuilds the lists, so when an order
// was first seen is remembered, and the fade picks up where it had got to.
const FADE_MS = 2600;
let orderSeen = new Map<string, number>();
let orderNow = new Set<string>(); // orders listed in this draw
let orderContext = "";

function fresh(key: string): string {
	orderNow.add(key);
	const first = orderSeen.get(key);
	if (first === undefined) orderSeen.set(key, performance.now());
	const age = first === undefined ? 0 : performance.now() - first;
	return age < FADE_MS ? ` class="fresh" style="animation-delay:-${Math.round(age)}ms"` : "";
}

// Whatever was already there when a player or a turn comes up isn't new
function settleOrders(): void {
	const context = [planner, game.round, game.phase.name, inHiring(), online?.id ?? seed, playback !== null, handover, confirming].join();
	if (context !== orderContext) for (const k of orderNow) orderSeen.set(k, -FADE_MS);
	for (const k of [...orderSeen.keys()]) if (!orderNow.has(k)) orderSeen.delete(k);
	orderNow = new Set();
	if (context === orderContext) return;
	orderContext = context;
	for (const e of document.querySelectorAll<HTMLElement>(".fresh")) e.classList.remove("fresh");
}

function landOrder(m: LandMove, i: number, editable: boolean): string {
	const est = inKauwela() ? m.path.map((t) => estimateText(m.units.map((id) => game.units[id]).filter(Boolean), t, false)).join("") : "";
	return `<li data-route="land:${i}"${fresh(`l:${m.units.join()}:${m.path.join()}`)}>${m.rally ? `<span title="Made by a rally point">⚑</span> ` : ""}${describeLandMove(m)}${removeButton(editable)("rm-land", `data-i="${i}"`, "Remove")}${est}</li>`;
}

function voyageSteps(waaId: WaaId, actions: WaaAction[], editable: boolean): string {
	const x = removeButton(editable);
	return actions.map((a, i) => {
		let est = "";
		// boarding at the beach is part of launching, so the two show as one line
		if (a.type === "embark" && actions.slice(i).find((x) => x.type !== "embark")?.type === "launch") return "";
		if (a.type === "launch") {
			let first = i;
			while (first > 0 && actions[first - 1].type === "embark") first--;
			const units = actions.slice(first, i).flatMap((x) => (x.type === "embark" ? x.units : []));
			if (units.length) return `<li${fresh(`w:${waaId}:${i}:${units.join()}`)}>Launch with ${tally(units.map((id) => game.units[id]))}${x("rm-waa-action", `data-waa="${waaId}" data-i="${first}"`, "Remove this and later steps")}</li>`;
		}
		if (inKauwela() && a.type === "land") {
			const also = landingTogether(waaId, i, a.moku);
			est = (also.names.length ? `<div class="hint">With ${esc(also.names.join(", "))}, landing here in the same step: one force.</div>` : "") + estimateText([...a.units.map((id) => game.units[id]).filter(Boolean), ...also.units], a.moku, true);
			if (editable) est += inlandButton(a.units, a.moku);
		}
		if (inKauwela() && a.type === "beach" && unitsInMoku(game, a.moku).some((u) => u.owner !== planner)) {
			// beaching on an enemy-held shore lands everyone aboard at that point in the plan
			const before = preview({ waa: { [waaId]: actions.slice(0, i) }, land: [] }).state;
			const aboard = unitsOnWaa(before, waaId);
			const also = landingTogether(waaId, i, a.moku);
			est = aboard.length
				? `<div class="hint">Enemy-held: everyone aboard lands and fights${also.names.length ? `, with those from ${esc(also.names.join(", "))}, landing in the same step: one force` : ""}.</div>` + estimateText([...aboard, ...also.units], a.moku, true) + (editable ? inlandButton(aboard.map((u) => u.id), a.moku) : "")
				: landingTogether(waaId, i, a.moku).names.length
					? `<div class="hint">No one aboard: it beaches if those landing with it take the shore.</div>`
					: `<div class="estimate bad">${emptyBeachNote(waaId, actions, i)}</div>`;
		}
		else if (a.type === "beach") {
			// a friendly or empty shore: everyone aboard comes ashore as it beaches
			const before = preview({ waa: { [waaId]: actions.slice(0, i) }, land: [] }).state;
			const aboard = unitsOnWaa(before, waaId);
			if (aboard.length) est = `<div class="hint">Everyone aboard comes ashore${game.owner[a.moku] === planner ? "" : ` and takes ${moku(a.moku).name}`}.</div>` + (editable ? inlandButton(aboard.map((u) => u.id), a.moku) : "");
		}
		if (a.type === "embark" && i === actions.length - 1 && preview({ waa: { [waaId]: actions }, land: [] }).state.waa[waaId]?.position.state === "beached") {
			est = `<div class="estimate bad">This waʻa doesn't launch, so these units will stay ashore.</div>`;
		}
		return `<li${fresh(`w:${waaId}:${i}:${JSON.stringify(a)}`)}>${describeAction(a)}${x("rm-waa-action", `data-waa="${waaId}" data-i="${i}"`, "Remove this and later steps")}${est}</li>`;
	}).join("");
}

function ordersList(editable: boolean): string {
	const items = draft().land.map((m, i) => landOrder(m, i, editable));
	for (const [waaId, actions] of Object.entries(draft().waa)) {
		const name = `Waʻa ${esc(game.waa[waaId]?.name ?? waaId)}`;
		items.push(`<li data-route="waa:${waaId}">${editable ? `<button class="link order-name" data-act="open-waa" data-waa="${waaId}" title="Open its orders">${name}</button>` : name}<ol class="steps">${voyageSteps(waaId, actions, editable)}</ol></li>`);
	}
	if (!items.length) return `<h3>Orders</h3><p class="hint">No orders. Units without orders stay put.</p>`;
	return `<h3>Orders</h3><ul class="orders">${items.join("")}</ul>`;
}

// Units that land can march on, if they have land moves (and attacks, for enemy-held moku)
function inlandButton(unitIds: UnitId[], at: RegionId): string {
	if (planner === null || !inKauwela()) return "";
	if (draft().land.some((m) => m.fromLanding === at)) return "";
	return ` <button class="link" data-act="inland" data-moku="${at}" data-units="${unitIds.join(",")}">March on from here…</button>`;
}

// What the player hasn't given orders to, so they can spot anything forgotten
function idleForces(): string {
	if (planner === null) return "";
	const busy = new Set<UnitId>();
	const busyWaa = new Set<WaaId>();
	draft().land.forEach((m) => m.units.forEach((id) => busy.add(id)));
	for (const [waaId, actions] of Object.entries(draft().waa)) {
		busyWaa.add(waaId);
		for (const a of actions) if (a.type === "embark" || a.type === "land") a.units.forEach((id) => busy.add(id));
	}
	const byMoku = new Map<RegionId, Unit[]>();
	for (const u of Object.values(game.units)) {
		if (u.owner !== planner || busy.has(u.id) || u.location.at !== "moku") continue;
		byMoku.set(u.location.moku, [...(byMoku.get(u.location.moku) ?? []), u]);
	}
	const lines = [...byMoku].map(([m, us]) => `<li>${moku(m).name}: ${tally(us)}</li>`);
	const idleWaa = Object.values(game.waa).filter((w) => w.owner === planner && !busyWaa.has(w.id));
	for (const w of idleWaa) {
		const where = w.position.state === "beached" ? `beached at ${moku(w.position.moku).name}` : `at sea in ${region(w.position.sea).name}`;
		lines.push(`<li>Waʻa ${esc(w.name)}, ${where}</li>`);
	}
	if (!lines.length) return `<p class="hint">Every unit and waʻa has orders.</p>`;
	return `<h3>Staying put (no orders)</h3><ul class="idle">${lines.join("")}</ul>`;
}

function reviewDialog(): string {
	if (planner === null) return "";
	const me = game.players[planner];
	const what = inDraft() ? "ranked moku" : inSetup() ? "starting units" : inKauwela() ? "Kauwela orders" : inConsolidation() ? "Makahiki consolidation" : "hiring and placement";
	return `<div class="dialog" role="dialog" aria-modal="true">
		<h2>Submit ${esc(me.name)}'s ${what}?</h2>
		<p class="hint">Check everything is here. You can withdraw and edit later only while other players are still planning.</p>
		${inDraft() ? draftList(false) : inSetup() ? setupList(false) : inHiring() ? promotionPanel(planner, false) + placementList(false) : ordersList(false) + idleForces()}
		<div class="dialog-buttons">
			<button data-act="review-cancel">Keep editing</button>
			<button class="primary" data-act="review-submit">Submit</button>
		</div>
	</div>`;
}

// ---------- Makahiki: mana report, hiring and placement ----------

function replayName(): string {
	const t = game.replay?.title ?? "";
	return t.startsWith("Kauwela") ? "Kauwela" : t.startsWith("Consolidation") ? "consolidation and mana" : "Makahiki placement";
}

// A player without an aliʻi: choose who takes command at the end of the Makahiki, or wait a round
function promotionPanel(pid: PlayerId, editable: boolean): string {
	const promo = promotionFor(game, pid);
	if (!promo) return "";
	const want = planner === pid ? hDraft().promote : undefined;
	if (!editable) {
		const what = want === "wait" ? "Waiting a round: the new aliʻi needs more training." : want ? `New aliʻi: your ${esc(describeCandidate(game, game.units[want]))}.` : "No new aliʻi chosen.";
		return `<div class="mode"><p><b>A new aliʻi</b></p><p>${what}</p></div>`;
	}
	const opts: [string, string][] = [["", "— choose —"], ...promo.units.map((id) => [id, describeCandidate(game, game.units[id])] as [string, string])];
	if (promo.canDefer) opts.push(["wait", "Not yet: wait a round (the new aliʻi needs more training)"]);
	const hint = promo.canDefer
		? "Any of these can take command, wherever they are. They take over at the end of the Makahiki, and your mana starts again at 0 with them. You may wait one round if there's nowhere safe yet."
		: "You waited last round, so you must choose now. They take over at the end of the Makahiki, and your mana starts again at 0 with them.";
	return `<div class="mode"><p><b>Choose your new aliʻi</b></p><p class="hint">${hint}</p>${select("set-promote", "", opts, want ?? "")}</div>`;
}

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");
const waaName = (t: WaaType) => WAA_STATS[t].name;
const typeName = (t: UnitType | WaaType) => (t === "waa" || t === "peleleu" ? waaName(t) : UNIT_STATS[t].name);

function manaReport(pid: PlayerId): string {
	const r = game.makahiki?.round === game.round ? game.makahiki.reports[pid] : undefined;
	if (!r) return "";
	let html = `<div class="mana-report"><p class="mana-head">Mana ${r.before} → ${r.before + r.change} <span class="${r.change < 0 ? "down" : r.change > 0 ? "up" : ""}">(${signed(r.change)})</span>${r.newAlii && r.promotion ? ` <span class="stat">· 0 with the new aliʻi</span>` : ""}</p>`;
	if (r.lines.length) html += `<ul class="mana-lines">${r.lines.map((l) => `<li><span>${esc(l.label)}</span><span class="${l.change < 0 ? "down" : "up"}">${signed(l.change)}</span></li>`).join("")}</ul>`;
	else html += `<p class="hint">Nothing changed your mana this round.</p>`;
	if (r.effects.length) html += `<ul class="mana-effects">${r.effects.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>`;
	const i = r.income;
	const parts = [`${i.moku} from moku`];
	if (i.level) parts.push(`+${i.level} for mana level`);
	if (i.drop) parts.push(`−${i.drop} for the drop in mana`);
	html += `<p class="income">Puaʻa: ${parts.join(" ")} = <b>${i.total}</b></p>`;
	if (r.ateThePig) html += `<p class="pig">🐖 A single puaʻa, and nothing costs one. ${esc(game.players[pid].name)}'s aliʻi eats the pig.</p>`;
	return html + `</div>`;
}

function hiringPanel(pend: PlayerId[]): string {
	const pid = planner!;
	const me = game.players[pid];
	let html = manaReport(pid) + promotionPanel(pid, true);
	const d = hDraft();
	const owned = mokuOwnedBy(game, pid);
	if (!owned.length) {
		html += `<p>${esc(me.name)} holds no moku, so has nowhere to raise new forces this Makahiki.</p>`;
		if (promotionFor(game, pid)) {
			const errors = validateHiring(game, pid, d);
			if (errors.length) html += `<div class="errors">${errors.map((e) => `<p>${esc(e)}</p>`).join("")}</div>`;
			html += `<button class="primary" data-act="review" ${errors.length ? "disabled" : ""}>Review and submit…</button>`;
		}
		return html;
	}
	// hiring
	if (canHire(game, pid)) {
		const left = me.puaa - hireCost(d.hire);
		html += `<h3>Hire <span class="puaa ${left ? "" : "spent"}">${left} of ${me.puaa} puaʻa left</span></h3><div class="picker">`;
		for (const t of [...HIREABLE_UNITS, "waa", "peleleu"] as (UnitType | WaaType)[]) {
			const n = d.hire[t] ?? 0;
			const c = costOf(t);
			html += `<div class="pick-row hire-row"><span>${typeName(t)} <span class="stat">${c}</span></span>
				<button data-act="hire" data-type="${t}" data-delta="-1" ${n === 0 ? "disabled" : ""}>−</button>
				<span class="n">${n}</span>
				<button data-act="hire" data-type="${t}" data-delta="1" ${c > left ? "disabled" : ""}>+</button></div>`;
		}
		html += `</div>`;
		if (left === 1) html += `<p class="hint">One puaʻa left over: swap a pololū for a pīkoi to spend it exactly.</p>`;
	} else if (me.puaa === 0) html += `<p class="hint">No puaʻa to spend this Makahiki.</p>`;
	// placing
	const g = grantFor(game, pid);
	if (g.units.length || g.waa.length || g.trainingGround) {
		const gifts = [...g.units.map((t) => UNIT_STATS[t].name), ...g.waa.map(waaName), ...(g.trainingGround ? ["a lua training ground"] : [])];
		html += `<p class="gift">From your mana: ${gifts.join(", ")}</p>`;
	}
	html += placeModePanel();
	html += placementList(true);
	const errors = validateHiring(game, pid, d);
	if (errors.length) html += `<div class="errors">${errors.map((e) => `<p>${esc(e)}</p>`).join("")}</div>`;
	if (alertBox) {
		html += `<div class="errors"><p>${esc(alertBox)}</p></div>`;
		alertBox = null;
	}
	html += `<button class="primary" data-act="review" ${errors.length || mode.kind !== "idle" ? "disabled" : ""}>Review and submit…</button>`;
	html += `<p class="hint">Still to submit: ${pend.map((p) => esc(game.players[p].name)).join(", ")}</p>`;
	return html;
}

function placeModePanel(): string {
	const left = unplaced();
	const counts = new Map<string, number>();
	for (const t of left.units) counts.set(`unit:${t}`, (counts.get(`unit:${t}`) ?? 0) + 1);
	for (const t of left.waa) counts.set(`waa:${t}`, (counts.get(`waa:${t}`) ?? 0) + 1);
	if (mode.kind === "place" && (mode.what === "unit" || mode.what === "waa" || mode.what === "ground")) {
		const what = mode.what === "ground" ? "the lua training ground" : typeName(mode.type);
		let where = "one of your moku (highlighted)";
		if (mode.what === "waa") {
			where = mode.moku
				? `the sea zone of the beach you want at ${moku(mode.moku).name} (${moku(mode.moku).beaches.map((b) => region(b.sea).name).join(" or ")}), or another coastal moku`
				: "one of your coastal moku. If it has more than one beach, you'll then click the sea zone of the beach you want";
		}
		const n = mode.what === "ground" ? 1 : counts.get(`${mode.what}:${mode.type}`) ?? 0;
		const spread = mode.what === "unit" ? " New units go one to a moku before any moku gets a second." : "";
		return `<div class="mode"><p><b>Placing ${what}${n > 1 ? ` (${n} to go)` : ""}</b></p><p class="hint">Click ${where}.${spread}</p><button data-act="cancel">Done</button></div>`;
	}
	if (!counts.size && !left.ground) return "";
	let html = `<h3>To place</h3><div class="buttons">`;
	for (const [key, n] of counts) {
		const [what, type] = key.split(":");
		html += `<button data-act="place" data-what="${what}" data-type="${type}">${typeName(type as UnitType)}${n > 1 ? ` ×${n}` : ""}</button>`;
	}
	if (left.ground) html += `<button data-act="place" data-what="ground">Lua training ground</button>`;
	html += `</div>`;
	if (counts.size) html += `<button class="link" data-act="place-rest">Place the rest for me (spread out)</button>`;
	return html;
}

function placementList(editable: boolean): string {
	if (planner === null) return "";
	const d = hDraft();
	const items: string[] = [];
	const x = (what: string, i: number) => (editable ? ` <button class="x" data-act="rm-place" data-what="${what}" data-i="${i}" title="Remove">✕</button>` : "");
	const hired = Object.entries(d.hire).filter(([, n]) => n).map(([t, n]) => `${typeName(t as UnitType)}${n! > 1 ? ` ×${n}` : ""}`);
	// group unit placements by moku for reading; removal needs each one's index
	const byMoku = new Map<RegionId, { type: UnitType; i: number }[]>();
	d.units.forEach((u, i) => byMoku.set(u.moku, [...(byMoku.get(u.moku) ?? []), { type: u.type, i }]));
	for (const [m, list] of byMoku) {
		items.push(`<li>${moku(m).name}: ${list.map((u) => `${UNIT_STATS[u.type].name}${x("unit", u.i)}`).join(", ")}</li>`);
	}
	d.waa.forEach((w, i) => {
		const beaches = moku(w.moku).beaches;
		const where = beaches.length > 1 && editable
			? select("set-waa-beach", `data-i="${i}"`, beaches.map((b) => [b.sea, `beach on ${region(b.sea).name}`]), w.sea)
			: `beach on ${region(w.sea).name}`;
		items.push(`<li>${waaName(w.type)} at ${moku(w.moku).name}, ${where}${x("waa", i)}</li>`);
	});
	if (d.trainingGround) items.push(`<li>Lua training ground in ${moku(d.trainingGround).name}${x("ground", 0)}</li>`);
	let html = hired.length ? `<p>Hiring: ${hired.join(", ")} (${hireCost(d.hire)} puaʻa)</p>` : "";
	html += items.length ? `<h3>Placed</h3><ul class="orders">${items.join("")}</ul>` : editable ? "" : `<p class="hint">Nothing to place.</p>`;
	return html;
}

function gameOverPanel(): string {
	if (game.phase.name !== "over") return "";
	const w = game.phase.winner;
	let html = `<div class="panel over">`;
	html += w === null ? `<h2>The game ends with no one left.</h2>` : `<h2 style="color:${game.players[w].colour}">🏆 ${esc(game.players[w].name)} wins</h2>`;
	const standings = game.players.slice().sort((a, b) => mokuOwnedBy(game, b.id).length - mokuOwnedBy(game, a.id).length);
	html += `<ol>${standings.map((p) => `<li>${esc(p.name)} <span class="stat">${mokuOwnedBy(game, p.id).length} moku · mana ${p.mana}${p.eliminated ? " · out" : ""}</span></li>`).join("")}</ol>`;
	html += `<button class="primary" data-act="rc-open">Watch the whole game</button>`;
	if (game.replay) html += `<button class="link" data-act="pb-watch">Watch the last Makahiki again</button>`;
	return html + `<p><button data-act="new-game">New game</button></p></div>`;
}

// ---------- setup: hand-over screen, ranking moku, starting units, new game ----------

function handoverPanel(): string {
	const pid = handover!;
	const p = game.players[pid];
	const what = inDraft() ? "rank the moku they want" : inSetup() ? "place their starting units"
		: inKauwela() ? "give their Kauwela orders" : inConsolidation() ? "make their consolidation moves" : "hire and place new units";
	const done = isSubmitted(pid);
	const lead = done
		? `${esc(p.name)} has submitted. Their orders can be looked at, or withdrawn and changed, only by ${esc(p.name)}.`
		: `It's ${esc(p.name)}'s turn to ${what}. Everyone else, look away: each player's orders stay hidden until all are in.`;
	return `<div class="panel handover"><h2 style="color:${p.colour}">Pass to ${esc(p.name)}</h2>
		<p>${lead}</p>
		<button class="primary" data-act="handover-ok">I'm ${esc(p.name)}: show my ${done ? "submitted orders" : "orders"}</button></div>`;
}

function snakeText(): string {
	const names = game.turnOrder.map((p) => esc(game.players[p].name));
	return `${names.join(", ")}, then back: ${names.slice().reverse().join(", ")}, and so on`;
}

function draftPanel(pend: PlayerId[]): string {
	const list = dDraft();
	const min = draftMinimum(game);
	let html = `<p class="hint">Click the moku you want on the map, best first; click one again to take it off the list. You'll get ${draftShare(game)} moku; rank at least ${min}. Niʻihau and Kahoʻolawe always start empty.</p>
		<p class="hint">Moku are dealt in snake order (${snakeText()}). On each turn you take the highest moku on your list that is still free. If your list runs out, you get the free moku bordering most of yours.</p>`;
	html += `<p><b>${list.length} ranked</b>${list.length < min ? ` <span class="stat">· ${min - list.length} more needed</span>` : ""}</p>`;
	html += draftList(true);
	if (list.length) html += `<button class="link" data-act="rank-clear">Clear the list</button>`;
	const error = list.length >= min ? validateDraft(game, planner!, list) : null;
	if (error) html += `<div class="errors"><p>${esc(error)}</p></div>`;
	if (alertBox) {
		html += `<div class="errors"><p>${esc(alertBox)}</p></div>`;
		alertBox = null;
	}
	html += `<button class="primary" data-act="review" ${list.length < min || error ? "disabled" : ""}>Review and submit…</button>`;
	html += `<p class="hint">Still to submit: ${pend.map((p) => esc(game.players[p].name)).join(", ")}</p>`;
	return html;
}

function draftList(editable: boolean): string {
	const list = planner !== null && game.phase.name === "draft" && isSubmitted(planner) ? game.phase.submitted[planner] ?? [] : dDraft();
	if (!list.length) return editable ? "" : `<p class="hint">No moku ranked.</p>`;
	const items = list.map((m, i) => {
		const btns = editable
			? ` <span class="rank-btns"><button class="x" data-act="rank-move" data-i="${i}" data-delta="-1" ${i === 0 ? "disabled" : ""} title="Up">▲</button><button class="x" data-act="rank-move" data-i="${i}" data-delta="1" ${i === list.length - 1 ? "disabled" : ""} title="Down">▼</button><button class="x" data-act="rank-rm" data-i="${i}" title="Remove">✕</button></span>`
			: "";
		return `<li>${moku(m).name} <span class="stat">${moku(m).island}</span>${btns}</li>`;
	});
	return `<ol class="ranked">${items.join("")}</ol>`;
}

function setupPanel(pend: PlayerId[]): string {
	const pid = planner!;
	const d = sDraft();
	let html = "";
	const mine = game.draft?.picks.filter((p) => p.player === pid);
	if (mine?.length) {
		html += `<p class="hint">Your moku: ${mine.map((p) => `${moku(p.moku).name} (${p.choice ? `choice ${p.choice}` : "by neighbours"})`).join(", ")}.</p>`;
	}
	html += `<p class="hint">Each of your moku has a pololū. Place 4 more pololū and 2 pīkoi in your moku, no more than ${SETUP_MAX_EXTRA_PER_MOKU} of these in any one moku. Then place your aliʻi with its escort (a maʻa and a koa) and its waʻa, in any of your moku.</p>`;
	if (mode.kind === "place" && (mode.what === "setup" || mode.what === "alii")) {
		const left = setupUnplaced();
		const what = mode.what === "setup" ? UNIT_STATS[mode.type].name : "your aliʻi, escort and waʻa";
		const n = mode.what === "setup" ? left.filter((t) => t === (mode as { type: UnitType }).type).length : 1;
		const where = mode.what === "setup"
			? `one of your moku (highlighted): no more than ${SETUP_MAX_EXTRA_PER_MOKU} extra units in any one`
			: mode.moku
				? `the sea zone of the beach for its waʻa at ${moku(mode.moku).name} (${moku(mode.moku).beaches.map((b) => region(b.sea).name).join(" or ")}), or another of your moku`
				: "one of your moku. If it has more than one beach, you'll then click the sea zone of the beach for its waʻa";
		html += `<div class="mode"><p><b>Placing ${what}${n > 1 ? ` (${n} to go)` : ""}</b></p><p class="hint">Click ${where}.</p><button data-act="cancel">Done</button></div>`;
	} else {
		const left = setupUnplaced();
		const counts = new Map<UnitType, number>();
		for (const t of left) counts.set(t, (counts.get(t) ?? 0) + 1);
		if (counts.size || !d.aliiMoku) {
			html += `<h3>To place</h3><div class="buttons">`;
			for (const [t, n] of counts) html += `<button data-act="setup-place" data-type="${t}">${UNIT_STATS[t].name}${n > 1 ? ` ×${n}` : ""}</button>`;
			if (!d.aliiMoku) html += `<button data-act="setup-alii">Aliʻi, escort and waʻa</button>`;
			html += `</div><button class="link" data-act="setup-rest">Place the rest for me (spread out)</button>`;
		}
	}
	html += setupList(true);
	const errors = setupErrors();
	const blocking = errors.filter((e) => !e.startsWith("Still to place"));
	if (blocking.length) html += `<div class="errors">${blocking.map((e) => `<p>${esc(e)}</p>`).join("")}</div>`;
	if (alertBox) {
		html += `<div class="errors"><p>${esc(alertBox)}</p></div>`;
		alertBox = null;
	}
	html += `<button class="primary" data-act="review" ${errors.length || mode.kind !== "idle" ? "disabled" : ""}>Review and submit…</button>`;
	html += `<p class="hint">Still to submit: ${pend.map((p) => esc(game.players[p].name)).join(", ")}</p>`;
	return html;
}

function setupList(editable: boolean): string {
	if (planner === null) return "";
	const submitted = game.phase.name === "setup" ? game.phase.submitted[planner] : undefined;
	const d: SetupDraft = submitted ?? sDraft();
	const x = (act: string, i?: number) => (editable ? ` <button class="x" data-act="${act}" ${i !== undefined ? `data-i="${i}"` : ""} title="Remove">✕</button>` : "");
	const items: string[] = [];
	const byMoku = new Map<RegionId, { type: UnitType; i: number }[]>();
	d.placements.forEach((u, i) => byMoku.set(u.moku, [...(byMoku.get(u.moku) ?? []), { type: u.type, i }]));
	for (const [m, list] of byMoku) items.push(`<li>${moku(m).name}: ${list.map((u) => `${UNIT_STATS[u.type].name}${x("setup-rm", u.i)}`).join(", ")}</li>`);
	if (d.aliiMoku) {
		const beaches = moku(d.aliiMoku).beaches;
		const where = beaches.length > 1 && editable
			? select("set-alii-beach", "", beaches.map((b) => [b.sea, `waʻa on the beach on ${region(b.sea).name}`]), d.aliiBeach ?? beaches[0].sea)
			: `waʻa on the beach on ${region(d.aliiBeach ?? beaches[0].sea).name}`;
		items.push(`<li>Aliʻi, ${countList(ALII_ESCORT)} at ${moku(d.aliiMoku).name}, ${where}${x("setup-rm-alii")}</li>`);
	}
	return items.length ? `<h3>Placed</h3><ul class="orders">${items.join("")}</ul>` : editable ? "" : `<p class="hint">Nothing placed.</p>`;
}

// Read the new-game screen's fields into ngForm (before a redraw replaces them)
function readNewGameForm(): void {
	const root = document.getElementById("modal")!;
	const val = (sel: string) => root.querySelector<HTMLInputElement | HTMLSelectElement>(sel)?.value;
	root.querySelectorAll<HTMLInputElement>(".ng-name").forEach((el) => (ngForm.names[Number(el.dataset.i)] = el.value));
	root.querySelectorAll<HTMLSelectElement>(".ng-colour").forEach((el) => (ngForm.colours[Number(el.dataset.i)] = el.value));
	ngForm.deal = (root.querySelector<HTMLInputElement>("input[name=ng-deal]:checked")?.value ?? ngForm.deal) as GameOptions["deal"];
	ngForm.placement = (root.querySelector<HTMLInputElement>("input[name=ng-place]:checked")?.value ?? ngForm.placement) as GameOptions["placement"];
	const priv = root.querySelector<HTMLInputElement>("#ng-privacy");
	if (priv) ngForm.privacy = priv.checked;
	const planet = root.querySelector<HTMLInputElement>("#ng-planet");
	if (planet) ngForm.planet = planet.checked;
	ngForm.seed = val("#ng-seed") ?? ngForm.seed;
	root.querySelectorAll<HTMLSelectElement>(".ng-kind").forEach((el) => (ngForm.kinds[Number(el.dataset.i)] = el.value as "me" | "invite" | "computer"));
	root.querySelectorAll<HTMLInputElement>(".ng-email").forEach((el) => (ngForm.emails[Number(el.dataset.i)] = el.value));
	ngForm.title = val("#ng-title") ?? ngForm.title;
	ngForm.remind = val("#ng-remind") ?? ngForm.remind;
	ngForm.takeover = val("#ng-takeover") ?? ngForm.takeover;
	ngForm.standIn = val("#ng-standin") ?? ngForm.standIn;
}

// The settings to start a game with, or what's wrong with them
function newGameSettings(): NewGameSettings | string {
	const n = ngForm.count;
	const names = ngForm.names.slice(0, n).map((s) => s.trim());
	const colours = ngForm.colours.slice(0, n);
	if (names.some((s) => !s)) return "Every player needs a name.";
	if (new Set(names.map((s) => s.toLowerCase())).size < n) return "Two players have the same name.";
	if (new Set(colours).size < n) return "Two players have the same colour.";
	const computers = ngForm.online ? [] : ngForm.kinds.slice(0, n).flatMap((k, i) => (k === "computer" ? [i] : []));
	const seedText = ngForm.seed.trim();
	if (seedText && !/^\d+$/.test(seedText)) return "The seed must be a whole number (or left blank).";
	return {
		names,
		colours,
		options: { deal: ngForm.deal, placement: ngForm.placement, hotseatPrivacy: ngForm.privacy, ...(ngForm.planet ? { planet: true } : {}), ...(computers.length ? { computers } : {}) },
		seed: seedText ? Number(seedText) : null,
	};
}

// Computer players go by the names of aliʻi of the time, unless they've been given another
const ALII_NAMES = ["Kamehameha", "Kahekili", "Kalaniʻōpuʻu", "Kāʻeokūlani", "Peleʻioholani", "Kalanikūpule", "Kaumualiʻi"];
function nameComputers(): void {
	ngForm.names.forEach((n, i) => {
		const computer = ngForm.kinds[i] === "computer";
		if (computer && NAMES.includes(n)) ngForm.names[i] = ALII_NAMES.find((a) => !ngForm.names.includes(a)) ?? n;
		if (!computer && ALII_NAMES.includes(n)) ngForm.names[i] = NAMES[i] ?? n;
	});
}

function newGameDialog(): string {
	const f = ngForm;
	const count = select("ng-count", `id="ng-count"`, [2, 3, 4, 5, 6, 7].map((n) => [String(n), `${n} players`]), String(f.count));
	let rows = "";
	for (let i = 0; i < f.count; i++) {
		const colours = PLAYER_COLOURS.map((c) => `<option value="${c}" ${c === f.colours[i] ? "selected" : ""}>${COLOUR_NAMES[c] ?? c}</option>`).join("");
		rows += `<div class="ng-row"><span class="swatch" style="background:${f.colours[i]}"></span>
			<input class="ng-name" data-i="${i}" value="${esc(f.names[i] ?? "")}" maxlength="20" aria-label="Player ${i + 1} name" />
			<select class="ng-colour" data-i="${i}" data-change="ng-colour" aria-label="Player ${i + 1} colour">${colours}</select></div>`;
		if (f.online) {
			const kinds = select("ng-kind", `class="ng-kind" data-i="${i}" aria-label="Who plays ${esc(f.names[i] ?? "")}"`, [["me", "Me"], ["invite", "Someone I invite"], ["computer", "The computer"]], f.kinds[i]);
			rows += `<div class="ng-row ng-who">${kinds}${f.kinds[i] === "invite" ? `<input class="ng-email" data-i="${i}" type="email" value="${esc(f.emails[i])}" placeholder="email address (optional)" aria-label="${esc(f.names[i] ?? "")}'s email address" />` : ""}</div>`;
		} else {
			const who = select("ng-kind", `class="ng-kind" data-i="${i}" aria-label="Who plays ${esc(f.names[i] ?? "")}"`, [[i ? "invite" : "me", "A person"], ["computer", "The computer"]], f.kinds[i] === "computer" ? "computer" : i ? "invite" : "me");
			rows = rows.replace(/<\/div>$/, `${who}</div>`); // beside the name and colour
		}
	}
	const radio = (name: string, value: string, current: string, label: string, hint: string) =>
		`<label class="ng-choice"><input type="radio" name="${name}" value="${value}" ${value === current ? "checked" : ""} /> <span><b>${label}</b><br /><span class="hint">${hint}</span></span></label>`;
	return `<div class="dialog newgame" role="dialog" aria-modal="true">
		<h2>New game</h2>
		${cloud ? `<div class="pb-mode">${([["here", "On this computer"], ["online", "Online"]] as const).map(([v, label]) => `<button class="mode ${(v === "online") === f.online ? "on" : ""}" data-act="ng-where" data-value="${v}">${label}</button>`).join("")}</div>
		<p class="hint">${f.online ? "Everyone plays from their own computer, when it suits them, and gets an email when it's their turn." : "Everyone takes turns at this computer, against each other or the computer players."}</p>` : ""}
		${f.online ? `<h3>Name of the game</h3><input id="ng-title" value="${esc(f.title)}" maxlength="60" placeholder="Aliʻi Ai Moku" aria-label="Name of the game" />` : ""}
		<h3>Players</h3>
		${count}
		<div class="ng-players">${rows}</div>
		<p class="hint">Turn order for the first round, and the order of a ranked deal, are set by dice.</p>
		<h3>Moku</h3>
		${radio("ng-deal", "random", f.deal, "Dealt at random", "Each player gets an equal share.")}
		${radio("ng-deal", "ranked", f.deal, "Chosen from ranked lists", "Each player ranks the moku they want; they're dealt in snake order.")}
		<h3>Starting units</h3>
		${radio("ng-place", "players", f.placement, "Placed by each player", "4 more pololū and 2 pīkoi (no more than 2 in a moku), then the aliʻi with its escort and waʻa.")}
		${radio("ng-place", "random", f.placement, "Placed at random", "Quick start: straight into the first Kauwela.")}
		<h3>The map</h3>
		<label class="ng-choice"><input type="checkbox" id="ng-planet" ${f.planet ? "checked" : ""} /> <span><b>Planet Hawaiʻi</b><br /><span class="hint">The sea wraps round the world. Kaʻapuni Honua Channel, in the north-west and south-east corners of the board, joins K1 and N1 at one end of the chain to H2 and H3 at the other, so the islands at the ends are no longer safe corners.</span></span></label>
		${f.online ? `<h3>If someone goes quiet</h3>
		<div class="ng-quiet"><label>Send a reminder after ${select("", `id="ng-remind"`, [["1", "1 day"], ["2", "2 days"], ["3", "3 days"], ["5", "5 days"], ["", "never"]], f.remind)}</label>
		<label>Let the computer play for them after ${select("", `id="ng-takeover"`, [["3", "3 days"], ["5", "5 days"], ["7", "7 days"], ["14", "14 days"], ["", "never: the host decides"]], f.takeover)}</label>
		<label>When it stands in for someone, it plays ${select("", `id="ng-standin"`, [["careful", "carefully: holds and defends"], ["bold", "to win: attacks"]], f.standIn)}</label></div>
		<p class="hint">They can take their seat back at any time, and you can change how the computer plays during the game. Seats you set to "The computer" are played to win.</p>` : `
		${f.kinds.slice(0, f.count).filter((k) => k !== "computer").length < 2 ? "" : `<h3>Playing on one computer</h3>
		<label class="ng-choice"><input type="checkbox" id="ng-privacy" ${f.privacy ? "checked" : ""} /> <span>Keep each player's orders secret<br /><span class="hint">A "pass to [name]" screen comes between players, in setup and every round. Turn it off to play every side yourself.</span></span></label>`}
		<h3>Seed</h3>
		<input id="ng-seed" value="${esc(f.seed)}" placeholder="random" inputmode="numeric" aria-label="Seed" />
		<p class="hint">The same seed and choices give the same dice. Leave blank for a random game.</p>
		${(realGame && game.phase.name !== "over") || storedSave() ? `<p class="hint">Starting a new game replaces the one in progress. To keep that one, cancel, go back to it, and use "save to file" first.</p>` : ""}
		`}
		${f.error ? `<div class="errors"><p>${esc(f.error)}</p></div>` : ""}
		<div class="dialog-buttons">
			${f.online ? `<button data-act="og-list">My games</button>` : `<button data-act="load-file">Load a saved game…</button>`}
			<button data-act="ng-cancel">Cancel</button>
			${f.online ? `<button class="primary" data-act="og-create" ${onlineBusy ? "disabled" : ""}>${onlineBusy ? "Creating…" : "Create the game"}</button>` : `<button class="primary" data-act="ng-start">Start the game</button>`}
		</div>
	</div>`;
}

function mokuInfo(id: RegionId): string {
	const r = region(id);
	if (r.kind !== "moku") return `<h2>${r.name}</h2><p>${r.channel ? "Channel (no naval combat)" : "Coastal waters"}</p>`;
	const owner = game.owner[r.id];
	let html = `<h2>${r.name.includes(",") ? r.name : `${r.name}, ${r.island}`}</h2>`;
	html += `<p>Income ${r.income} · ${owner === null ? "unclaimed" : "held by " + esc(game.players[owner].name)}</p>`;
	const units = unitsInMoku(game, r.id);
	if (!units.length) return html + `<p>No units</p>`;
	const byOwner = new Map<PlayerId, Unit[]>();
	for (const u of units) byOwner.set(u.owner, [...(byOwner.get(u.owner) ?? []), u]);
	for (const [pid, us] of byOwner) {
		html += `<p>${tally(us)}${pid === owner ? "" : ` (${esc(game.players[pid].name)})`}</p>`;
	}
	return html;
}

// ---------- wiring ----------

function onClick(e: Event): void {
	const b = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
	if (!b || (b as HTMLButtonElement).disabled) return;
	handleAction(b.dataset.act!, b.dataset);
}
// small unit pictures for buttons
const iconStyles = document.createElement("style");
iconStyles.textContent = [...UNIT_ORDER, "waa"].map((n) => `.ic-${n} { --i: url("${iconUrl(n)}"); }`).join("\n");
document.head.append(iconStyles);

for (const id of ["side", "orders"]) {
	const box = document.getElementById(id)!;
	box.addEventListener("click", onClick);
	// remember which folded sections are open across redraws
	box.addEventListener("toggle", (e) => {
		const el = e.target as HTMLDetailsElement;
		if (el.classList?.contains("standing")) standingOpen = el.open;
		if (el.dataset?.more === "defence") defenceOpen = el.open;
		if (el.dataset?.more === "stance") stanceOpen = el.open;
		if (el.dataset?.more === "bots") showBots = el.open;
	}, true);
	box.addEventListener("change", (e) => {
		const el = e.target as HTMLSelectElement;
		if (!el.dataset.change) return;
		handleAction(el.dataset.change, { ...el.dataset, value: el.value });
	});
	// pointing at an order picks out its route on the map
	const point = (key: string | null) => {
		const svg = document.querySelector("#board svg");
		svg?.classList.toggle("pointing", key !== null);
		svg?.querySelectorAll<SVGElement>("[data-route]").forEach((p) => p.classList.toggle("hot", p.dataset.route === key));
	};
	box.addEventListener("mouseover", (e) => point((e.target as HTMLElement).closest<HTMLElement>("[data-route]")?.dataset.route ?? null));
	box.addEventListener("mouseleave", () => point(null));
}
document.getElementById("modal")!.addEventListener("click", onClick);
document.getElementById("modal")!.addEventListener("toggle", (e) => {
	const el = e.target as HTMLDetailsElement;
	if (el.dataset?.more === "finished") showFinished = el.open;
}, true);
document.getElementById("menu")!.addEventListener("click", onClick);
document.getElementById("units-ref")!.addEventListener("click", onClick);
document.getElementById("command")!.addEventListener("click", onClick);
document.getElementById("modal")!.addEventListener("input", (e) => {
	const el = e.target as HTMLInputElement;
	if (el.id === "si-email") signIn.email = el.value;
	if (el.id === "si-code") signIn.code = el.value;
});
document.getElementById("modal")!.addEventListener("keydown", (e) => {
	const el = e.target as HTMLElement;
	if (e.key !== "Enter") return;
	if (el.id === "si-email") void sendSignIn();
	if (el.id === "si-code") void verifySignIn();
});
document.getElementById("modal")!.addEventListener("change", (e) => {
	const el = e.target as HTMLSelectElement;
	if (!el.dataset.change) return; // names, seed and choices are read when the game starts
	handleAction(el.dataset.change, { ...el.dataset, value: el.value });
});
document.addEventListener("keydown", (e) => {
	// Enter: a march stops where it's got to
	if (e.key === "Enter" && mode.kind === "path" && mode.path.length && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLButtonElement)) {
		finishPath();
		return draw();
	}
	if (e.key === "Escape") {
		if (moving) {
			moving = null;
			return draw();
		}
		if (menuOpen) {
			// close the dialog over the menu, or the menu itself if there's a game to go back to
			if (newGameOpen || infoDialog || signInOpen || onlineDialog || joining) {
				newGameOpen = signInOpen = false;
				infoDialog = onlineDialog = joining = null;
			} else if (quickStartDone() && !signInRequired()) handleAction("menu-continue", {});
			return draw();
		}
		if (recap) return handleAction("rc-close", {});
		if (confirming) confirming = false;
		else if (newGameOpen && quickStartDone()) newGameOpen = false;
		else if (infoDialog) infoDialog = null;
		else if (canPlan() && mode.kind === "idle") resetSelection(); // close the orders window; orders are kept
		if (mode.kind === "path" && mode.waa) selectedWaa = mode.waa;
		mode = { kind: "idle" };
		picks = {};
		draw();
	}
});

// The new-game screen can be closed once a real game has been started
function quickStartDone(): boolean {
	return quickStart || realGame || online !== null;
}

// Pick up where the last game left off (not for quick-start links)
if (!quickStart) {
	let stored: string | null = null;
	try {
		stored = localStorage.getItem(SAVE_KEY);
	} catch {
		stored = null; // storage blocked: start afresh
	}
	const save = stored ? parseSave(stored) : null;
	if (save && typeof save !== "string") {
		if (save.game.phase.name === "over") fileFinished(save); // finished: it's under "My games"
		else applySave(save); // the menu offers to continue it
	}
}

nextPlanner();
noteLink();
draw();
if (cloud) {
	cloud.onChange(() => {
		void refreshAdmin();
		void followLink();
	});
	void cloud.ready().then(() => {
		void followLink();
		void countVisit();
		void refreshAdmin();
	});
}

// For automated browser tests and debugging in the console
(window as unknown as { aam: object }).aam = {
	get game() { return game; },
	get planner() { return planner; },
	get playback() { return playback; },
	// load a saved game state (testing)
	load(s: GameState) { endPlayback(); game = upgradeState(s); kDrafts = {}; cDrafts = {}; hDrafts = {}; planner = pending().find((p) => !isBot(p)) ?? null; resetSelection(); draw(); },
	setDraft(pid: PlayerId, o: KauwelaOrders) { (inKauwela() ? kDrafts : cDrafts)[pid] = o; planner = pid; draw(); },
	setHiring(pid: PlayerId, o: HiringOrder) { hDrafts[pid] = o; planner = pid; draw(); },
	get draft() { return draft(); },
	get picks() { return picks; },
	look(v: ViewBox) { Object.assign(view, v); draw(); }, // for the pictures in the rules
	setRanking(pid: PlayerId, list: RegionId[]) { dDrafts[pid] = list.slice(); planner = pid; handover = null; draw(); },
};
