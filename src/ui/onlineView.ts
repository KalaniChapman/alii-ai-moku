// The online game's screens, as HTML: my games, the waiting room, joining, and the panel
// beside the board. They only draw what they're given; main.ts does the rest.

import type { GameView } from "../../server/api";

export type { GameView };

export interface GameRow {
	id: string;
	title: string;
	status: "lobby" | "playing" | "over";
	round: number;
	turn: string | null;
	pending: number[];
	updated_at: string;
	hosting: boolean;
	seats: { seat: number; name: string; mine: boolean; bot: boolean; person?: boolean }[]; // person: not just the computer
}

// A game kept in this browser
export interface LocalRow {
	id: string; // "here": the one in progress
	text: string;
	finished: boolean;
}

export interface JoinInfo {
	token: string;
	title?: string;
	name?: string;
	players?: string[];
	started?: boolean;
	error?: string;
}

export function esc(s: string): string {
	return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const problem = (e: string | null | undefined) => (e ? `<div class="errors"><p>${esc(e)}</p></div>` : "");
const listOf = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
const off = (busy: boolean) => (busy ? "disabled" : "");

export function ago(iso: string | null, now = Date.now()): string {
	if (!iso) return "";
	const h = Math.floor((now - Date.parse(iso)) / 3_600_000);
	if (h < 1) return "less than an hour";
	if (h < 48) return `${h} hour${h === 1 ? "" : "s"}`;
	return `${Math.floor(h / 24)} days`;
}

function turnText(turn: string | null): string {
	const [round, phase] = (turn ?? "").split(":");
	const name = ({ draft: "ranking moku", setup: "placing starting units", kauwela: "Kauwela orders", consolidation: "consolidation", hiring: "hiring and placement" } as Record<string, string>)[phase] ?? "";
	return phase === "draft" || phase === "setup" ? `Setup · ${name}` : `Round ${round} · ${name}`;
}

// ---------- my games ----------

// `confirm`: "del-<id>" for the game being asked about. `signedIn` is null in a copy of the
// game with no website behind it.
export function gamesDialog(o: { games: GameRow[] | null; local: LocalRow[]; error: string | null; busy: boolean; confirm: string | null; signedIn: boolean | null; showFinished: boolean }): string {
	const { busy } = o;
	const no = `<button data-act="og-confirm" data-what="">Keep it</button>`;
	const remove = (id: string, label: string, ask: string, buttons: string) =>
		o.confirm === `del-${id}`
			? { button: "", ask: `<div class="og-ask"><p>${ask}</p><div class="buttons">${buttons}${no}</div></div>` }
			: { button: `<button class="link og-del" data-act="og-confirm" data-what="del-${id}" ${off(busy)}>${label}</button>`, ask: "" };
	const row = (mine: boolean, title: string, text: string, open: string, r: { button: string; ask: string }) =>
		`<div class="og-row ${mine ? "mine" : ""}"><div>${title}<br /><span class="hint">${text}</span></div><div class="og-buttons">${open}${r.button}</div>${r.ask}</div>`;

	const localRow = (g: LocalRow) => row(false, `<b>${g.finished ? "Game on this computer" : "The game on this computer"}</b>`, esc(g.text),
		`<button data-act="local-open" data-id="${esc(g.id)}">Open</button>`,
		remove(g.id, "Delete…", "Delete this game from this computer? This can't be undone.", `<button class="danger" data-act="local-del" data-id="${esc(g.id)}">Yes, delete it</button>`));

	const onlineRow = (g: GameRow) => {
		const waitingOnMe = g.status === "playing" && g.seats.some((s) => s.mine && !s.bot && g.pending.includes(s.seat));
		const waiting = g.seats.filter((s) => g.pending.includes(s.seat) && !s.mine).map((s) => s.name);
		const state = g.status === "lobby" ? "Waiting for players to join"
			: g.status === "over" ? "Finished"
			: `${turnText(g.turn)}${waitingOnMe ? "" : waiting.length ? ` · waiting for ${esc(listOf(waiting))}` : ""}`;
		const others = g.seats.filter((s) => !s.mine && (s.person ?? !s.bot)).map((s) => s.name);
		const go = (label: string, bold: boolean, danger = false) => `<button class="${danger ? "danger" : ""}" data-act="og-delete" data-id="${g.id}" data-bold="${bold ? 1 : ""}" ${off(busy)}>${label}</button>`;
		const r = !others.length || (g.status === "lobby" && g.hosting)
			? remove(g.id, "Delete…", others.length ? `Cancel this game? ${esc(listOf(others))} won't be able to play it.` : "Delete this game? No one else is playing in it. This can't be undone.", go("Yes, delete it", false, true))
			: g.status === "over" ? remove(g.id, "Remove…", `Take this game off your list? ${esc(listOf(others))} will still have it.`, go("Yes, remove it", false))
			: g.status === "lobby" ? remove(g.id, "Leave…", "Give up your seat? The host can invite someone else.", go("Yes, leave", false, true))
			: remove(g.id, "Leave…", `Leave this game for good? ${esc(listOf(others))} will play on, and the computer will take your place. How should it play?`, go("Carefully: hold and defend", false) + go("To win: attack", true));
		return row(waitingOnMe, `<b>${esc(g.title)}</b>${waitingOnMe ? ` <span class="og-turn">your turn</span>` : ""}`, `${state}<br />${esc(g.seats.map((s) => s.name).join(", "))}`, `<button data-act="og-open" data-id="${g.id}" ${off(busy)}>Open</button>`, r);
	};

	const games = o.games ?? [];
	const now = [...o.local.filter((g) => !g.finished).map(localRow), ...games.filter((g) => g.status !== "over").map(onlineRow)];
	const done = [...games.filter((g) => g.status === "over").map(onlineRow), ...o.local.filter((g) => g.finished).map(localRow)];
	const loading = o.signedIn && !o.games && !o.error;
	let body = `<h3>In progress</h3>${now.join("")}${loading ? `<p class="hint">Loading your online games…</p>` : now.length ? "" : `<p class="hint">None. Start one, or open the link in an invitation.</p>`}`;
	if (done.length) body += `<details class="og-done" data-more="finished" ${o.showFinished ? "open" : ""}><summary>Finished games (${done.length})</summary>${done.join("")}</details>`;
	return `<div class="dialog games" role="dialog" aria-modal="true"><h2>My games</h2>${problem(o.error)}${body}
		<div class="dialog-buttons"><button data-act="og-close">Close</button>${o.signedIn ? `<button data-act="og-list" ${off(busy)}>Refresh</button>` : ""}<button class="primary" data-act="new-game">New game…</button></div></div>`;
}

// ---------- the waiting room ----------

export function lobbyDialog(g: GameView, site: string, error: string | null, info: string | null, busy: boolean, confirm: string | null): string {
	const open = g.seats.filter((s) => s.open);
	const rows = g.seats.map((s) => {
		const state = s.computer ? "Computer" : s.mine ? "You" : s.open ? "Not here yet" : "Joined ✓";
		let html = `<div class="lb-seat"><p><span class="swatch" style="background:${esc(s.colour)}"></span><b>${esc(s.name)}</b> <span class="stat">· ${state}</span></p>`;
		if (s.token) {
			html += `<div class="lb-invite"><button data-act="og-copy" data-what="Invitation link" data-text="${esc(`${site}?join=${s.token}`)}">Copy ${esc(s.name)}'s link</button>
				<input class="lb-email" data-seat="${s.seat}" type="email" value="${esc(s.email ?? "")}" placeholder="their email address" aria-label="${esc(s.name)}'s email address" />
				<button data-act="og-invite" data-seat="${s.seat}" ${off(busy)}>${s.invites ? "Email again" : "Email it"}</button></div>`;
			if (s.invites && s.email) html += `<p class="hint">Invitation emailed to ${esc(s.email)}.</p>`;
		}
		return html + `</div>`;
	}).join("");
	let buttons = `<button data-act="og-list">My games</button><button data-act="og-leave">Close</button>`;
	if (g.host) {
		buttons += confirm === "cancel"
			? `<button class="danger" data-act="og-cancel" ${off(busy)}>Yes, cancel the game</button>`
			: `<button data-act="og-confirm" data-what="cancel">Cancel this game…</button>`;
		buttons += `<button class="primary" data-act="og-start" ${off(busy)}>Start now</button>`;
	}
	return `<div class="dialog lobby" role="dialog" aria-modal="true"><h2>${esc(g.title)}</h2>
		<p>${open.length ? `Waiting for ${esc(listOf(open.map((s) => s.name)))} to join. The game starts by itself when everyone is in.` : "Everyone is in."}</p>
		${rows}
		${g.host && open.length ? `<p class="hint">Each link is for one person: whoever opens it first gets that seat. If you start now, the computer plays the empty seats until their players arrive.</p>` : ""}
		${g.host ? "" : `<p class="hint">You can close this page. We'll email you when it's your turn.</p>`}
		${info ? `<div class="notice"><p>${esc(info)}</p></div>` : ""}${problem(error)}
		<div class="dialog-buttons">${buttons}</div></div>`;
}

export function joinDialog(j: JoinInfo, busy: boolean): string {
	if (!j.title) {
		return `<div class="dialog" role="dialog" aria-modal="true"><h2>Invitation</h2>${j.error ? problem(j.error) : `<p class="hint">Opening your invitation…</p>`}
			${j.error ? `<div class="dialog-buttons"><button class="primary" data-act="og-list">My games</button></div>` : ""}</div>`;
	}
	return `<div class="dialog join" role="dialog" aria-modal="true"><h2>Join "${esc(j.title)}"?</h2>
		<p>The players: ${esc(listOf(j.players ?? []))}.</p>
		${j.started
			? `<p>The game has begun, and the computer has been playing ${esc(j.name!)}. You'll take over from where things stand.</p>`
			: `<label>Your name in the game<input id="jn-name" value="${esc(j.name!)}" maxlength="20" /></label>`}
		<p class="hint">We'll email you when it's your turn. You can turn that off in the game.</p>
		${problem(j.error)}
		<div class="dialog-buttons"><button data-act="og-close">Not now</button><button class="primary" data-act="og-join" ${off(busy)}>${busy ? "Joining…" : "Join the game"}</button></div></div>`;
}

// ---------- the panel beside the board ----------

export function onlinePanel(g: GameView, o: { watching: boolean; site: string; error: string | null; info: string | null; busy: boolean; confirm: string | null; hasLocal: boolean; showBots: boolean }): string {
	let html = `<div class="panel online"><h2>${esc(g.title)}</h2>`;
	if (o.watching) html += `<p>You're watching. Each player's orders stay hidden until everyone's are in.</p>`;
	if (g.status === "playing") {
		const late = Date.now() - Date.parse(g.turnAt ?? "") > g.lateDays * 86_400_000;
		const waiting = g.seats.filter((s) => g.pending.includes(s.seat) && !s.computer);
		const others = waiting.filter((s) => !s.mine);
		if (waiting.some((s) => s.mine)) html += `<p class="og-turn">It's your turn.</p>`;
		if (others.length) html += `<p>${waiting.length > others.length ? "Also waiting" : "Waiting"} for ${esc(listOf(others.map((s) => s.name)))} <span class="stat">(${ago(g.turnAt)})</span></p>`;
		else if (!waiting.length) html += `<p>Only computer players are left to move, so the game is resting until someone takes a seat back.</p>`;
		const pick = (seat: number, on: string) => `<button data-act="og-computer" data-seat="${seat}" data-on="1" data-bold="" ${off(o.busy)}>Carefully${on}</button> <button data-act="og-computer" data-seat="${seat}" data-on="1" data-bold="1" ${off(o.busy)}>To win${on}</button>`;
		const handOver = (seat: number, label: string, after: string) => o.confirm === `seat-${seat}`
			? `<p class="hint">How should it play? Carefully: it holds ground, defends and hires, but never attacks. To win: it attacks. ${after}</p><div class="buttons">${pick(seat, "")}<button class="link" data-act="og-confirm" data-what="">Cancel</button></div>`
			: `<p><button class="link" data-act="og-confirm" data-what="seat-${seat}">${label}</button></p>`;
		if (!o.watching && (g.host || late)) for (const s of others) html += handOver(s.seat, `Let the computer play for ${esc(s.name)}…`, `${esc(s.name)} can take the seat back at any time.`);
		for (const s of g.seats.filter((x) => x.mine)) {
			if (s.computer) html += `<p>The computer is playing ${esc(s.name)} for you.</p><button data-act="og-computer" data-seat="${s.seat}" ${off(o.busy)}>Take my seat back</button>`;
			else html += handOver(s.seat, g.mine.length > 1 ? `Let the computer play ${esc(s.name)}…` : "Let the computer play for me…", "You can take your seat back at any time.");
		}
		// how each computer player plays, and changing it
		const bots = g.seats.filter((s) => s.computer);
		if (bots.length && !o.watching) {
			html += `<details class="og-bots" data-more="bots" ${o.showBots ? "open" : ""}><summary>Computer players (${bots.length})</summary>${bots.map((s) => `<p>${esc(s.name)} plays ${s.bold ? "to win" : "carefully"}${g.host || s.mine ? ` · <button class="link" data-act="og-computer" data-seat="${s.seat}" data-on="1" data-bold="${s.bold ? "" : 1}" ${off(o.busy)}>${s.bold ? "make it careful" : "let it attack"}</button>` : ""}</p>`).join("")}</details>`;
		}
		for (const s of g.seats.filter((x) => x.token)) html += `<p><button class="link" data-act="og-copy" data-what="Invitation link" data-text="${esc(`${o.site}?join=${s.token}`)}">Copy ${esc(s.name)}'s invitation</button> <span class="stat">(the computer is keeping the seat)</span></p>`;
	}
	if (!o.watching && g.seats.some((s) => s.mine)) html += `<label class="og-notify"><input type="checkbox" data-act="og-notify" ${g.notify ? "checked" : ""} /> Email me when it's my turn</label>`;
	if (o.info) html += `<div class="notice"><p>${esc(o.info)}</p></div>`;
	html += problem(o.error);
	const links: string[] = [];
	if (!o.watching) links.push(`<button class="link" data-act="og-list">my games</button>`);
	if (g.watchKey) links.push(`<button class="link" data-act="og-copy" data-what="View-only link" data-text="${esc(`${o.site}?game=${g.id}&key=${g.watchKey}`)}">copy a view-only link</button>`);
	links.push(`<button class="link" data-act="og-leave">${o.hasLocal ? "back to the game on this computer" : "leave this screen"}</button>`);
	return html + `<p class="seed">${links.join(" · ")}</p></div>`;
}
