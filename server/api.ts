// The online game server's logic, apart from where it runs (see game.ts). Every request
// names an action; the caller is whoever their sign-in says they are. The database can be
// reached only from here, and players are sent only their own view of a game.

import { advanceGame, cleanOrder, pendingPlayers, submitOrder, turnKey, turnName, viewFor, withdrawOrder, type AnyOrder } from "../src/engine/online";
import { newGame } from "../src/engine/setup";
import { upgradeState } from "../src/engine/state";
import { PLAYER_COLOURS } from "../src/engine/rules";
import type { GameState, PlayerId } from "../src/engine/types";

export interface Mail {
	to: string;
	subject: string;
	text: string;
	html: string;
}

export interface Deps {
	rpc<T>(fn: string, args: Record<string, unknown>): Promise<T>;
	user(authorization: string | null): Promise<{ id: string } | null>;
	send(mails: Mail[]): Promise<void>; // sends in the background; must not throw
	site: string; // the website's address, for links
	random(): number; // an unpredictable whole number, 0 to 2^32−1
}

interface Seat {
	seat: number;
	name: string;
	colour: string;
	user_id: string | null;
	bot: boolean;
	email: string | null;
	token: string;
	invites: number;
	notify: boolean;
	bold?: boolean | null; // how the computer plays it: to attack, carefully, or (null) as usual
}

interface Game {
	id: string;
	host: string | null;
	title: string;
	status: "lobby" | "playing" | "over";
	settings: { deal: "random" | "ranked"; placement: "players" | "random"; standIn?: "careful" | "bold"; planet?: boolean };
	state: GameState | null;
	version: number;
	round: number;
	turn: string | null;
	pending: number[];
	replays: number;
	watch_key: string;
	remind_days: number | null;
	takeover_days: number | null;
	turn_at: string | null;
	seats: Seat[];
}

// A problem to show the player, in plain words
export class Problem extends Error {}
const stop = (msg: string): never => {
	throw new Problem(msg);
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const EMAIL = /^[^@\s<>"(),;:]+@[^@\s<>"(),;:]+\.[^@\s<>"(),;:]+$/;
const DAY = 86_400_000;
const MAX_INVITES = 3; // emails per seat
const NO_GAME = "That game doesn't exist, or you're not in it. Check that you're signed in with the right email address.";

const uuid = (x: unknown): string => (typeof x === "string" && UUID.test(x) ? x : stop(NO_GAME));
const line = (x: unknown, max: number): string => (typeof x === "string" ? x.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim().slice(0, max) : "");
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// The computer plays a seat if it has been handed over, or its player's account is gone
const isComputer = (s: Seat) => s.bot || !s.user_id;
// Does the computer play this seat to win, or carefully? As chosen for the seat; or else to
// win if it has no player, and as the game's host decided if it's standing in for someone.
const isBold = (g: Game, s: Seat) => s.bold ?? (s.user_id ? g.settings.standIn === "bold" : true);
const styleOf = (bold: boolean) => (bold ? "It plays to win, and will attack." : "It holds your ground, defends and hires, but never attacks.");

export async function handle(d: Deps, body: Record<string, unknown>, authorization: string | null): Promise<unknown> {
	const action = body.action;
	if (action === "tick") return tick(d);

	// these also work for someone watching with a view-only link, who needn't sign in
	if (action === "view" || action === "status" || action === "replays") {
		const user = await d.user(authorization);
		const id = uuid(body.id);
		if (action === "status") {
			const v = await d.rpc<{ version: number; watch_key: string; users: (string | null)[] } | null>("online_version", { p_id: id });
			if (!v || !(v.watch_key === body.key || (user && v.users.includes(user.id)))) return stop(NO_GAME);
			return { version: v.version };
		}
		const g = await load(d, id);
		const watching = g.watch_key === body.key;
		if (!watching && !(user && (g.host === user.id || g.seats.some((s) => s.user_id === user.id)))) stop(NO_GAME);
		if (action === "replays") {
			const from = Math.max(1, Number.isInteger(body.from) ? (body.from as number) : 1);
			return { replays: await d.rpc("online_replays_from", { p_id: id, p_from: from }) };
		}
		return describe(g, watching ? null : user!.id);
	}

	const me = (await d.user(authorization)) ?? stop("Please sign in again.");
	switch (action) {
		case "list":
			return { games: await d.rpc("online_mine", { p_user: me.id }) };
		case "create":
			return create(d, me.id, body);
		case "import":
			return importGame(d, me.id, body);
		case "peek":
			return peek(d, me.id, body);
		case "join":
			return join(d, me.id, body);
	}

	const g = await load(d, uuid(body.id));
	const host = g.host === me.id;
	if (!host && !g.seats.some((s) => s.user_id === me.id)) stop(NO_GAME);
	switch (action) {
		case "invite": {
			if (!host) stop("Only the host can send invitations.");
			const s = seatOf(g, body.seat);
			if (g.status !== "lobby" || s.user_id || s.bot) stop("That seat isn't waiting for anyone.");
			const email = line(body.email, 200).toLowerCase();
			if (!EMAIL.test(email)) stop("That doesn't look like an email address.");
			if (s.invites >= MAX_INVITES) stop("That seat has had its 3 invitation emails. Copy the link and send it yourself instead.");
			await mayInvite(d, me.id, 1);
			await d.rpc("online_seat", { p_id: g.id, p_seat: s.seat, p_email: email });
			await d.send([invitation(d, g, s, email)]);
			break;
		}
		case "start":
			if (!host) stop("Only the host can start the game.");
			if (g.status !== "lobby") stop("The game has already started.");
			await begin(d, g.id, me.id);
			break;
		case "cancel":
			if (!(await d.rpc<boolean>("online_cancel", { p_id: g.id, p_host: me.id }))) stop("Only the host can cancel a game, and only before it starts.");
			return { cancelled: true };
		case "leave": {
			const done = await updated(d.rpc<"left" | "deleted" | null>("online_leave", { p_id: g.id, p_user: me.id, p_bold: body.bold === true }));
			if (!done) stop(NO_GAME);
			if (done === "left" && g.status === "playing") await change(d, g.id, me.id); // the computer takes its turn
			return { done };
		}
		case "submit":
		case "withdraw": {
			const s = seatOf(g, body.seat);
			if (s.user_id !== me.id) stop("That isn't your seat.");
			if (s.bot) stop("The computer is playing for you. Take your seat back first.");
			await change(d, g.id, me.id, (fresh) => {
				const state = fresh.state ?? stop("The game hasn't started.");
				if (turnKey(state) !== body.turn) stop("The game has moved on since you opened this. Here's where it is now.");
				if (action === "withdraw") return (x) => must(withdrawOrder(x, s.seat));
				if (!pendingPlayers(state).includes(s.seat)) stop("You've already submitted for this turn.");
				const order = must<AnyOrder>(cleanOrder(state, s.seat, body.order));
				return (x) => must(submitOrder(x, s.seat, order));
			});
			break;
		}
		case "computer": {
			const s = seatOf(g, body.seat);
			const on = body.on === true;
			if (g.status !== "playing") stop("The game isn't being played.");
			const bold = typeof body.bold === "boolean" ? body.bold : null;
			if (on && isComputer(s)) {
				// already the computer's: only how it plays can change
				if (bold === null || bold === isBold(g, s)) break;
				if (!(s.user_id === me.id || host)) stop("Only the host can change how the computer plays.");
				await updated(d.rpc("online_bold", { p_id: g.id, p_seat: s.seat, p_bold: bold }));
				break;
			}
			if (on) {
				const late = g.pending.includes(s.seat) && g.turn_at !== null && Date.now() - Date.parse(g.turn_at) > lateDays(g) * DAY;
				if (!(s.user_id === me.id || host || late)) stop(`Only the host can do that until ${s.name} has kept everyone waiting ${lateDays(g)} days.`);
			} else if (s.user_id !== me.id) stop("Only the seat's own player can take it back.");
			const want = on ? bold ?? s.bold ?? null : null; // back with its player, the choice is forgotten
			if (want !== (s.bold ?? null)) await updated(d.rpc("online_bold", { p_id: g.id, p_seat: s.seat, p_bold: want }));
			await d.rpc("online_seat", { p_id: g.id, p_seat: s.seat, p_bot: on });
			if (on && s.user_id && s.user_id !== me.id) await tellTakenOver(d, g, [{ ...s, bold: want }]);
			await change(d, g.id, me.id);
			break;
		}
		case "notify":
			for (const s of g.seats) if (s.user_id === me.id) await d.rpc("online_seat", { p_id: g.id, p_seat: s.seat, p_notify: body.on === true });
			break;
		default:
			stop("Unknown request.");
	}
	return describe(await load(d, g.id), me.id);
}

// Leaving games and choosing how the computer plays came with database script 004. If it
// hasn't been run, say so, rather than that something went wrong.
async function updated<T>(call: Promise<T>): Promise<T> {
	try {
		return await call;
	} catch (e) {
		if (/PGRST202|42883/.test(String(e))) return stop("The game's database needs an update first (script 004). Please tell Kalani.");
		throw e;
	}
}

const lateDays = (g: Game) => g.remind_days ?? g.takeover_days ?? 3;

function must<T>(r: { ok: true; value: T } | { ok: false; error: string }): T {
	return r.ok ? r.value : stop(r.error);
}

async function load(d: Deps, id: string): Promise<Game> {
	const g = (await d.rpc<Game | null>("online_get", { p_id: id })) ?? stop(NO_GAME);
	if (g.state) g.state = upgradeState(g.state); // a game begun under earlier rules
	return g;
}

function seatOf(g: Game, n: unknown): Seat {
	return g.seats.find((s) => s.seat === n) ?? stop("There's no such seat.");
}

// ---------- what is sent to a player (or, with no user, a spectator) ----------

interface SeatView {
	seat: number;
	name: string;
	colour: string;
	mine: boolean;
	computer: boolean;
	bold?: boolean; // when the computer plays it: to win, or carefully
	open: boolean; // before the game starts: no one has taken it yet
	token?: string; // for the host: what goes in the invitation link
	email?: string | null;
	invites?: number;
}

function describe(g: Game, user: string | null) {
	const mine = user ? g.seats.filter((s) => s.user_id === user).map((s) => s.seat) : [];
	const host = user !== null && g.host === user;
	return {
		id: g.id,
		title: g.title,
		status: g.status,
		host,
		settings: g.settings,
		version: g.version,
		turn: g.turn,
		turnAt: g.turn_at,
		pending: g.pending,
		replays: g.replays,
		remindDays: g.remind_days,
		takeoverDays: g.takeover_days,
		lateDays: lateDays(g),
		watchKey: user ? g.watch_key : undefined,
		notify: g.seats.some((s) => mine.includes(s.seat) && s.notify),
		mine: mine.filter((n) => !g.seats[n].bot),
		seats: g.seats.map((s): SeatView => ({
			seat: s.seat,
			name: s.name,
			colour: s.colour,
			mine: mine.includes(s.seat),
			computer: g.status === "lobby" ? s.bot : isComputer(s),
			...(isComputer(s) ? { bold: isBold(g, s) } : {}),
			open: g.status === "lobby" && !s.bot && !s.user_id,
			// the host needs these to invite people
			...(host && g.status === "lobby" && !s.bot && !s.user_id ? { token: s.token, email: s.email, invites: s.invites } : {}),
			// an open seat the computer is keeping warm can still be claimed
			...(host && g.status === "playing" && s.bot && !s.user_id ? { token: s.token } : {}),
		})),
		// a seat the computer has taken over still shows its player their own things
		game: g.state ? viewFor(g.state, mine) : null,
	};
}

export type GameView = ReturnType<typeof describe>;

// ---------- making and joining a game ----------

async function create(d: Deps, me: string, b: Record<string, unknown>) {
	const raw = Array.isArray(b.seats) ? b.seats : [];
	if (raw.length < 2 || raw.length > 7) stop("Aliʻi Ai Moku needs 2 to 7 players.");
	const seats = raw.map((x) => {
		const s = (x ?? {}) as Record<string, unknown>;
		const kind = s.kind === "me" || s.kind === "computer" ? s.kind : "invite";
		const email = kind === "invite" ? line(s.email, 200).toLowerCase() : "";
		if (email && !EMAIL.test(email)) stop(`${email} doesn't look like an email address.`);
		return { name: line(s.name, 20) || stop("Every player needs a name."), colour: PLAYER_COLOURS.includes(s.colour as string) ? (s.colour as string) : stop("Unknown colour."), kind, email: email || null };
	});
	if (new Set(seats.map((s) => s.name.toLowerCase())).size < seats.length) stop("Two players have the same name.");
	if (new Set(seats.map((s) => s.colour)).size < seats.length) stop("Two players have the same colour.");
	if (!seats.some((s) => s.kind === "me")) stop("Take at least one seat yourself.");
	const emailed = seats.filter((s) => s.email).length;
	if (emailed) await mayInvite(d, me, emailed);
	const days = (x: unknown) => (Number.isInteger(x) && (x as number) >= 1 && (x as number) <= 60 ? (x as number) : null);
	const id = await d.rpc<string>("online_create", {
		p_host: me,
		p_title: line(b.title, 60) || "Aliʻi Ai Moku",
		p_settings: { deal: b.deal === "ranked" ? "ranked" : "random", placement: b.placement === "random" ? "random" : "players", standIn: b.standIn === "bold" ? "bold" : "careful", ...(b.planet === true ? { planet: true } : {}) },
		p_remind: days(b.remindDays),
		p_takeover: days(b.takeoverDays),
		p_seats: seats,
	});
	let g = await load(d, id);
	const invited = g.seats.filter((s) => s.email && !s.user_id && !s.bot);
	for (const s of invited) await d.rpc("online_seat", { p_id: id, p_seat: s.seat, p_email: s.email });
	await d.send(invited.map((s) => invitation(d, g, s, s.email!)));
	if (g.seats.every((s) => s.bot || s.user_id)) await begin(d, id, me); // no one to wait for
	g = await load(d, id);
	return describe(g, me);
}

async function mayInvite(d: Deps, host: string, n: number): Promise<void> {
	if (!(await d.rpc<boolean>("online_may_invite", { p_host: host, p_n: n }))) stop("You've sent 30 invitation emails today, which is the limit. Copy the links and send them yourself instead.");
}

interface Invite {
	game: string;
	title: string;
	status: string;
	name: string;
	user_id: string | null;
	players: string[];
}

async function findInvite(d: Deps, b: Record<string, unknown>): Promise<Invite> {
	const gone = "That invitation doesn't work any more. Ask whoever sent it for a new one.";
	if (typeof b.token !== "string" || !UUID.test(b.token)) return stop(gone);
	return (await d.rpc<Invite | null>("online_by_token", { p_token: b.token })) ?? stop(gone);
}

async function peek(d: Deps, me: string, b: Record<string, unknown>) {
	const i = await findInvite(d, b);
	if (i.user_id === me) return { joined: i.game };
	if (i.user_id) stop("Someone has already taken that seat.");
	if (i.status === "over") stop("That game is over.");
	return { title: i.title, name: i.name, players: i.players, started: i.status === "playing" };
}

async function join(d: Deps, me: string, b: Record<string, unknown>) {
	const i = await findInvite(d, b);
	if (i.user_id !== me) {
		// once play has begun the name stays, as the game's history uses it
		const name = i.status === "lobby" ? line(b.name, 20) || i.name : i.name;
		if (i.players.some((n) => n !== i.name && n.toLowerCase() === name.toLowerCase())) stop("Another player has that name. Choose a different one.");
		if (!(await d.rpc<boolean>("online_claim", { p_token: b.token, p_user: me, p_name: name }))) stop("Someone has already taken that seat.");
		const g = await load(d, i.game);
		if (g.status === "lobby" && g.seats.every((s) => s.bot || s.user_id)) await begin(d, g.id, me); // the last one in
		else if (g.status === "playing") await change(d, g.id, me);
	}
	return describe(await load(d, i.game), me);
}

// Deal and start. Seats no one has taken are played by the computer until someone does.
// A game begun on one computer, moved online part-way through. Its players keep their names
// and colours; each seat is the host's, someone invited (the computer plays it until they
// arrive), or the computer's.
async function importGame(d: Deps, me: string, b: Record<string, unknown>) {
	let state: GameState;
	try {
		state = upgradeState(structuredClone(b.state) as GameState);
		if (!Array.isArray(state.players) || !state.units || !state.waa || !state.owner || !state.phase) throw new Error("not a game");
		pendingPlayers(state);
		viewFor(state, [0]);
	} catch {
		return stop("That game couldn't be read.");
	}
	if (state.phase.name === "over") stop("That game is over.");
	const raw = Array.isArray(b.seats) ? b.seats : [];
	if (state.players.length < 2 || state.players.length > 7 || raw.length !== state.players.length) stop("Every player needs a seat.");
	const seats = state.players.map((p, i) => {
		const s = (raw[i] ?? {}) as Record<string, unknown>;
		const kind = s.kind === "me" || s.kind === "computer" ? s.kind : "invite";
		const email = kind === "invite" ? line(s.email, 200).toLowerCase() : "";
		if (email && !EMAIL.test(email)) stop(`${email} doesn't look like an email address.`);
		const name = line(p.name, 20) || stop("Every player needs a name.");
		const colour = typeof p.colour === "string" && /^#[0-9a-f]{6}$/i.test(p.colour) ? p.colour : PLAYER_COLOURS[i];
		return { name, colour, kind, email: email || null };
	});
	if (new Set(seats.map((s) => s.name.toLowerCase())).size < seats.length) stop("Two players have the same name.");
	if (!seats.some((s) => s.kind === "me")) stop("Take at least one seat yourself.");
	const emailed = seats.filter((s) => s.email).length;
	if (emailed) await mayInvite(d, me, emailed);
	// online, everyone sees only their own side, and the computer seats are the server's to play
	state.options = { deal: state.options?.deal ?? "random", placement: state.options?.placement ?? "players", hotseatPrivacy: false, ...(state.options?.planet === true ? { planet: true } : {}) };
	state.replay = undefined;
	const days = (x: unknown) => (Number.isInteger(x) && (x as number) >= 1 && (x as number) <= 60 ? (x as number) : null);
	const id = await d.rpc<string>("online_create", {
		p_host: me,
		p_title: line(b.title, 60) || "Aliʻi Ai Moku",
		p_settings: { deal: state.options?.deal === "ranked" ? "ranked" : "random", placement: state.options?.placement === "random" ? "random" : "players", standIn: b.standIn === "bold" ? "bold" : "careful", ...(state.options?.planet === true ? { planet: true } : {}) },
		p_remind: days(b.remindDays),
		p_takeover: days(b.takeoverDays),
		p_seats: seats,
	});
	let g = await load(d, id);
	for (const s of g.seats) if (!s.user_id && !s.bot) await d.rpc("online_seat", { p_id: id, p_seat: s.seat, p_bot: true }); // until they arrive
	g = await load(d, id);
	if (!(await save(d, g, state, me))) stop("The game is busy. Please try again.");
	g = await load(d, id);
	const invited = g.seats.filter((s) => s.email && !s.user_id);
	for (const s of invited) await d.rpc("online_seat", { p_id: id, p_seat: s.seat, p_email: s.email });
	await d.send(invited.map((s) => invitation(d, g, s, s.email!)));
	return describe(await load(d, id), me);
}

async function begin(d: Deps, id: string, actor: string): Promise<void> {
	let g = await load(d, id);
	for (const s of g.seats) if (!s.user_id && !s.bot) await d.rpc("online_seat", { p_id: id, p_seat: s.seat, p_bot: true });
	for (let tries = 0; tries < 5; tries++) {
		g = await load(d, id);
		if (g.status !== "lobby") return; // someone else started it
		const dealt = newGame(g.seats.map((s) => s.name), d.random(), { deal: g.settings.deal, placement: g.settings.placement, hotseatPrivacy: false, ...(g.settings.planet === true ? { planet: true } : {}) });
		dealt.players.forEach((p, i) => (p.colour = g.seats[i].colour));
		if (await save(d, g, dealt, actor)) return;
	}
	stop("The game is busy. Please try again.");
}

// ---------- playing ----------

// Apply a change to a game, then take any computer turns that follow. If someone else's
// orders arrived in the meantime, start again from the newer game.
async function change(d: Deps, id: string, actor: string | null, plan?: (g: Game) => (s: GameState) => GameState): Promise<void> {
	for (let tries = 0; tries < 6; tries++) {
		const g = await load(d, id);
		if (!g.state || g.status !== "playing") {
			if (plan) stop("The game is over.");
			return;
		}
		if (await save(d, g, g.state, actor, plan?.(g))) return;
	}
	stop("The game is busy. Please try again.");
}

async function save(d: Deps, g: Game, from: GameState, actor: string | null, first?: (s: GameState) => GameState): Promise<boolean> {
	const bots = new Set(g.seats.filter(isComputer).map((s) => s.seat));
	const bold = new Set(g.seats.filter((s) => isBold(g, s)).map((s) => s.seat));
	const { state, replays } = advanceGame(from, (p: PlayerId) => bots.has(p), d.random, first, (p: PlayerId) => bold.has(p));
	const over = state.phase.name === "over";
	const turn = turnKey(state);
	const pending = pendingPlayers(state);
	const ok = await d.rpc<boolean>("online_save", {
		p_id: g.id, p_version: g.version, p_state: state, p_status: over ? "over" : "playing",
		p_round: state.round, p_turn: turn, p_pending: pending, p_replays: replays,
	});
	if (ok && turn !== g.turn) await announce(d, g, state, pending, actor);
	return ok;
}

// ---------- emails ----------

// Tell whoever is now being waited on that it's their turn (except the person whose own
// click brought it round: they're looking at it), or tell everyone the game is over.
async function announce(d: Deps, g: Game, state: GameState, pending: number[], actor: string | null): Promise<void> {
	if (state.phase.name === "over") {
		const w = state.phase.winner;
		const result = w === null ? "No one is left, so the game ends without a winner." : `${state.players[w].name} has won.`;
		await mailPlayers(d, g, g.seats.filter((s) => s.user_id !== actor), () => ({ subject: `${g.title}: the game is over`, lines: [result, "You can still watch how it ended."], button: "See the final board" }));
		return;
	}
	const what = turnName(state);
	await mailPlayers(d, g, g.seats.filter((s) => pending.includes(s.seat) && !isComputer(s) && s.user_id !== actor), (names) => ({
		subject: `${g.title}: your turn (${what})`,
		lines: [`It's ${names}'s turn in ${g.title}.`, `${what}.`],
		button: "Take your turn",
	}));
}

async function tellTakenOver(d: Deps, g: Game, seats: Seat[]): Promise<void> {
	await mailPlayers(d, g, seats, (names) => ({
		subject: `${g.title}: the computer is playing for you`,
		lines: [
			`The others were waiting on ${names}, so the computer has taken over for now. ${styleOf(isBold(g, seats[0]))}`,
			"You can take your seat back whenever you like: open the game and choose \"take my seat back\".",
		],
		button: "Open the game",
	}));
}

// One email per person, even if they hold several of the seats
async function mailPlayers(d: Deps, g: Game, seats: Seat[], write: (names: string) => { subject: string; lines: string[]; button: string }): Promise<void> {
	const by = new Map<string, string[]>();
	for (const s of seats) if (s.user_id && s.notify) by.set(s.user_id, [...(by.get(s.user_id) ?? []), s.name]);
	if (!by.size) return;
	const emails = await d.rpc<Record<string, string>>("online_emails", { p_users: [...by.keys()] });
	const mails: Mail[] = [];
	for (const [u, names] of by) {
		if (!emails[u]) continue;
		const m = write(names.join(" and "));
		mails.push(compose(emails[u], m.subject, m.lines, m.button, `${d.site}?game=${g.id}`, "You're getting this because you're playing Aliʻi Ai Moku. To stop these emails, open the game and untick \"email me when it's my turn\"."));
	}
	await d.send(mails);
}

function invitation(d: Deps, g: Game, s: Seat, to: string): Mail {
	const host = g.seats.find((x) => x.user_id === g.host)?.name ?? "A friend";
	return compose(to, `${host} invites you to play Aliʻi Ai Moku`, [
		`${host} has saved you a seat (as ${s.name}) in "${g.title}", a game of Aliʻi Ai Moku: a strategy game set in old Hawaiʻi, played in your web browser.`,
		"There's nothing to install. You'll be asked to sign in with your email address, and we'll email you when it's your turn. A laptop or desktop computer works best.",
	], "Join the game", `${d.site}?join=${s.token}`, "If you don't know who this is from, you can ignore it. You won't be emailed again unless the host sends another invitation.");
}

function compose(to: string, subject: string, lines: string[], button: string, link: string, small: string): Mail {
	return {
		to,
		subject,
		text: [...lines, "", `${button}: ${link}`, "", small].join("\n"),
		html: `<div style="font-family:sans-serif;font-size:16px;line-height:1.5;color:#222;max-width:520px">${lines.map((l) => `<p>${esc(l)}</p>`).join("")}<p><a href="${esc(link)}" style="display:inline-block;background:#2f7d4f;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">${esc(button)}</a></p><p style="font-size:13px;color:#666">${esc(small)}</p></div>`,
	};
}

// ---------- the hourly check: reminders, and the computer stepping in ----------

async function tick(d: Deps) {
	const due = await d.rpc<{ id: string; takeover: boolean | null; remind: boolean | null }[]>("online_due", {});
	for (const x of due) {
		try {
			const g = await load(d, x.id);
			const waiting = g.seats.filter((s) => g.pending.includes(s.seat) && !isComputer(s));
			if (x.takeover && waiting.length) {
				for (const s of waiting) await d.rpc("online_seat", { p_id: g.id, p_seat: s.seat, p_bot: true });
				await tellTakenOver(d, g, waiting);
				await change(d, g.id, null);
			} else if (x.remind && waiting.length && g.turn && (await d.rpc<boolean>("online_reminded", { p_id: g.id, p_turn: g.turn }))) {
				const step = g.takeover_days ? [`If there's no word ${g.takeover_days} days after the turn began, the computer will play for you until you're back.`] : [];
				await mailPlayers(d, g, waiting, (names) => ({
					subject: `${g.title}: still waiting for you`,
					lines: [`The others are waiting on ${names} in ${g.title}. ${turnName(g.state!)}.`, ...step],
					button: "Take your turn",
				}));
			} else await change(d, g.id, null); // a player's account is gone: the computer carries on
		} catch (e) {
			console.error("tick", x.id, e);
		}
	}
	return { checked: due.length };
}
