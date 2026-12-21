// The "game" Edge Function on Supabase: receives requests, works out who sent them, and
// passes them to api.ts. Built into supabase/functions/game/index.js by `npm run build:server`.
//
// Settings (Supabase → Edge Functions → Secrets):
//   GMAIL_USER          the game's Gmail address
//   GMAIL_APP_PASSWORD  its app password (the one already used for sign-in emails)
// Without them the game works, but no turn emails are sent.

import { handle, Problem, type Deps, type Mail } from "./api";
import { sendMails } from "./smtp";

declare const Deno: { env: { get(k: string): string | undefined }; serve(opts: { port?: number } | ((r: Request) => Promise<Response>), h?: (r: Request) => Promise<Response>): void };
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const env = (k: string) => Deno.env.get(k);
const URL_ = env("SUPABASE_URL")!;

// New projects hold their keys as a list by name; older ones have a single service key
function key(list: string, legacy: string): string {
	try {
		const k = JSON.parse(env(list) ?? "{}") as Record<string, string>;
		const v = k.default ?? Object.values(k)[0];
		if (v) return v;
	} catch {
		// fall through to the older kind
	}
	return env(legacy) ?? "";
}
const SECRET = key("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY");
const PUBLIC = key("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY");
// the new keys go in `apikey` only; the older kind is also a bearer token
const secretHeaders: Record<string, string> = { apikey: SECRET, ...(SECRET.startsWith("sb_") ? {} : { Authorization: `Bearer ${SECRET}` }) };

async function sendAll(mails: Mail[]): Promise<void> {
	const user = env("GMAIL_USER");
	const pass = env("GMAIL_APP_PASSWORD")?.replace(/\s/g, "");
	if (!user || !pass) {
		console.warn(`${mails.length} email(s) not sent: GMAIL_USER and GMAIL_APP_PASSWORD aren't set`);
		return;
	}
	await sendMails({ host: env("SMTP_HOST") ?? "smtp.gmail.com", port: Number(env("SMTP_PORT") ?? 465), user, pass }, mails);
}

const deps: Deps = {
	async rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
		const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, { method: "POST", headers: { ...secretHeaders, "Content-Type": "application/json" }, body: JSON.stringify(args) });
		const text = await r.text();
		if (!r.ok) {
			const e = (() => {
				try {
					return JSON.parse(text) as { code?: string; message?: string };
				} catch {
					return {};
				}
			})();
			if (e.code === "P0001" && e.message) throw new Problem(e.message); // raised by our own functions, in plain words
			throw new Error(`${fn}: ${r.status} ${text.slice(0, 300)}`);
		}
		return (text ? JSON.parse(text) : null) as T;
	},
	async user(authorization) {
		if (!authorization?.startsWith("Bearer ") || authorization.startsWith("Bearer sb_")) return null;
		const r = await fetch(`${URL_}/auth/v1/user`, { headers: { apikey: PUBLIC, Authorization: authorization } });
		if (!r.ok) {
			await r.body?.cancel();
			return null;
		}
		const u = (await r.json()) as { id?: string };
		return u.id ? { id: u.id } : null;
	},
	async send(mails) {
		if (!mails.length) return;
		const p = sendAll(mails).catch((e) => console.error("Emails not sent:", e instanceof Error ? e.message : e));
		if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(p); // after the reply, so no one waits for it
		else await p;
	},
	site: env("SITE_URL") ?? "https://kalanichapman.github.io/alii-ai-moku/",
	random: () => crypto.getRandomValues(new Uint32Array(1))[0],
};

const CORS = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
	"Access-Control-Allow-Methods": "POST, OPTIONS",
};

async function serve(req: Request): Promise<Response> {
	if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
	const reply = (x: unknown) => new Response(JSON.stringify(x), { headers: { ...CORS, "Content-Type": "application/json" } });
	try {
		const text = await req.text();
		// a game being moved online carries the whole game; anything else is small
		if (text.length > (text.startsWith('{"action":"import"') ? 3_000_000 : 200_000)) return reply({ error: "That's too much to send at once." });
		const body = JSON.parse(text) as Record<string, unknown>;
		return reply(await handle(deps, body && typeof body === "object" ? body : {}, req.headers.get("Authorization")));
	} catch (e) {
		if (e instanceof Problem) return reply({ error: e.message });
		console.error(e);
		return reply({ error: "Something went wrong on the game server. Please try again in a minute." });
	}
}

const port = env("PORT");
if (port) Deno.serve({ port: Number(port) }, serve);
else Deno.serve(serve);
