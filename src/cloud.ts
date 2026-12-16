// Accounts and usage records (Supabase). The game itself runs entirely in the browser;
// this module only signs players in, counts visits, and keeps a record of each game:
// when it started, the number of players, the setup choices, rounds played and whether
// it finished. The database's security rules are in supabase/*.sql.
//
// The web key below is the public "publishable" key: it is meant to be in the page.
// What a visitor can do with it is limited by the database's row-level security.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const SUPABASE_URL = "https://wjsynbaevahavdpywjnl.supabase.co";
const SUPABASE_KEY = "sb_publishable_TrX_gszg4Cts31GnykX_tA_czF7-v5U";

export interface GameRecord {
	id: string;
	players: number;
	deal: "random" | "ranked";
	placement: "players" | "random";
	hotseat_privacy: boolean;
	rounds: number; // 0 while still in setup
}

export interface GameProgress {
	rounds: number;
	ended: boolean;
	outcome: "won" | "no-winner" | null;
}

export interface UsageReport {
	users: { email: string; created: string; last_sign_in: string | null; games: number }[];
	games: {
		started_at: string; updated_at: string; ended_at: string | null; players: number; deal: string; placement: string;
		hotseat_privacy: boolean; rounds: number; outcome: string | null; host: string | null;
	}[];
	online?: { created_at: string; updated_at: string; status: string; round: number; host: string | null; players: number; computers: number }[];
	visits: { day: string; visits: number; signed_in: number }[];
}

export interface Cloud {
	email(): string | null; // the signed-in player's email, or null
	ready(): Promise<void>; // resolves once any saved sign-in has been restored
	onChange(listener: () => void): void;
	sendCode(email: string): Promise<string | null>; // an error message, or null when sent
	verifyCode(email: string, code: string): Promise<string | null>;
	signOut(): Promise<void>;
	// the records: an error message, or null when saved
	recordVisit(): Promise<string | null>;
	startGame(record: GameRecord): Promise<string | null>;
	updateGame(id: string, progress: GameProgress): Promise<string | null>;
	isAdmin(): Promise<boolean>;
	server(request: Record<string, unknown>): Promise<unknown>; // ask the online game server; { error } if it can't
	usage(): Promise<UsageReport | string>; // the report, or an error message
	deleteAccount(): Promise<string | null>;
}

// Plain-language versions of the errors players are likely to meet
function friendly(message: string): string {
	const m = message.toLowerCase();
	if (m.includes("rate limit") || m.includes("too many")) return "Too many sign-in emails for now. Please wait a few minutes and try again.";
	if (m.includes("expired") || m.includes("invalid") && m.includes("token")) return "That code is wrong or has expired. Check it, or send a new one.";
	if (m.includes("fetch") || m.includes("network") || m.includes("failed to")) return "Couldn't reach the sign-in service. Check your internet connection and try again.";
	if (m.includes("email") && m.includes("invalid")) return "That doesn't look like an email address.";
	return message;
}

async function askServer(url: string, headers: Record<string, string>, request: Record<string, unknown>): Promise<unknown> {
	try {
		const r = await fetch(url, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(request) });
		if (r.status === 404) return { error: "Online games aren't switched on yet." };
		if (!r.ok) return { error: "The game server had a problem. Please try again in a minute." };
		return await r.json();
	} catch {
		return { error: "Couldn't reach the game server. Check your internet connection and try again." };
	}
}

export function realCloud(): Cloud {
	const sb: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_KEY, {
		auth: { flowType: "implicit", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
	});
	let email: string | null = null;
	const listeners: (() => void)[] = [];
	const ready = sb.auth.getSession().then(({ data }) => {
		email = data.session?.user.email ?? null;
	});
	sb.auth.onAuthStateChange((_event, session) => {
		email = session?.user.email ?? null;
		for (const l of listeners) l();
	});
	return {
		email: () => email,
		ready: () => ready,
		onChange: (l) => void listeners.push(l),
		async sendCode(address) {
			const redirect = location.origin + location.pathname;
			const { error } = await sb.auth.signInWithOtp({ email: address, options: { emailRedirectTo: redirect, shouldCreateUser: true } });
			return error ? friendly(error.message) : null;
		},
		async verifyCode(address, code) {
			const { error } = await sb.auth.verifyOtp({ email: address, token: code, type: "email" });
			return error ? friendly(error.message) : null;
		},
		async signOut() {
			await sb.auth.signOut();
		},
		async recordVisit() {
			const { error } = await sb.from("visits").insert({ signed_in: email !== null });
			if (error) console.warn("Couldn't record the visit:", error.message);
			return error ? error.message : null;
		},
		async startGame(r) {
			const { error } = await sb.from("games").insert(r);
			if (error) console.warn("Couldn't record the game:", error.message);
			return error ? error.message : null;
		},
		async updateGame(id, p) {
			const now = new Date().toISOString();
			const { error } = await sb.from("games")
				.update({ rounds: p.rounds, updated_at: now, ended_at: p.ended ? now : null, outcome: p.outcome })
				.eq("id", id);
			if (error) console.warn("Couldn't update the game record:", error.message);
			return error ? error.message : null;
		},
		async server(request) {
			const { data } = await sb.auth.getSession();
			return askServer(`${SUPABASE_URL}/functions/v1/game`, { apikey: SUPABASE_KEY, ...(data.session ? { Authorization: `Bearer ${data.session.access_token}` } : {}) }, request);
		},
		async isAdmin() {
			const { data, error } = await sb.rpc("is_admin");
			return !error && data === true;
		},
		async usage() {
			const { data, error } = await sb.rpc("usage_report");
			return error ? friendly(error.message) : (data as UsageReport);
		},
		async deleteAccount() {
			const { error } = await sb.rpc("delete_my_account");
			if (error) return friendly(error.message);
			await sb.auth.signOut();
			return null;
		},
	};
}

// A stand-in for testing the screens without Supabase (development copies only, ?fakecloud=1).
// Every address is accepted; the code is always 123456.
export function fakeCloud(): Cloud {
	let email: string | null = sessionStorage.getItem("fakecloud:email");
	const listeners: (() => void)[] = [];
	const games = new Map<string, GameRecord & GameProgress & { host: string; started_at: string }>();
	const visits: { at: string; signed_in: boolean }[] = [];
	const set = (e: string | null) => {
		email = e;
		if (e) sessionStorage.setItem("fakecloud:email", e);
		else sessionStorage.removeItem("fakecloud:email");
		for (const l of listeners) l();
	};
	// ?fakecloud=refuse: every record is refused, until fakeCloudData.refuse is set to false
	const data = { games, visits, refuse: new URLSearchParams(location.search).get("fakecloud") === "refuse" };
	(window as unknown as { fakeCloudData: unknown }).fakeCloudData = data;
	const refuse = () => data.refuse;
	const REFUSED = "permission denied (test)";
	return {
		email: () => email,
		ready: async () => {},
		onChange: (l) => void listeners.push(l),
		sendCode: async (address) => (address.includes("@") ? null : "That doesn't look like an email address."),
		verifyCode: async (address, code) => (code.trim() === "123456" ? (set(address), null) : "That code is wrong or has expired. Check it, or send a new one."),
		signOut: async () => set(null),
		recordVisit: async () => {
			if (refuse()) return REFUSED;
			visits.push({ at: new Date().toISOString(), signed_in: email !== null });
			return null;
		},
		startGame: async (r) => {
			if (refuse()) return REFUSED;
			games.set(r.id, { ...r, ended: false, outcome: null, host: email!, started_at: new Date().toISOString() });
			return null;
		},
		updateGame: async (id, p) => {
			if (refuse()) return REFUSED;
			const g = games.get(id);
			if (g) Object.assign(g, p);
			return null;
		},
		// online games: the real game server, run on this computer
		server: (request) => askServer("http://localhost:8787", email ? { Authorization: `Bearer fake:${email}` } : {}, request),
		isAdmin: async () => email === "admin@example.com",
		usage: async () => ({
			users: email ? [{ email, created: new Date().toISOString(), last_sign_in: new Date().toISOString(), games: games.size }] : [],
			games: [...games.values()].map((g) => ({
				started_at: g.started_at, updated_at: g.started_at, ended_at: g.ended ? new Date().toISOString() : null, players: g.players,
				deal: g.deal, placement: g.placement, hotseat_privacy: g.hotseat_privacy, rounds: g.rounds, outcome: g.outcome, host: g.host,
			})),
			visits: [{ day: new Date().toISOString().slice(0, 10), visits: visits.length, signed_in: visits.filter((v) => v.signed_in).length }],
		}),
		deleteAccount: async () => (set(null), null),
	};
}

// Sign-in applies to the published site and local servers; the single-file copy opened from
// disk (file://) can't receive sign-in links, so it plays without an account or records.
export function makeCloud(): Cloud | null {
	if (!location.protocol.startsWith("http")) return null;
	if (import.meta.env.DEV && new URLSearchParams(location.search).has("fakecloud")) return fakeCloud();
	return realCloud();
}
