// Sends email through Gmail (or any server that takes SMTP over TLS on port 465, which
// Supabase allows; it blocks 25 and 587). Small enough not to need a package.

import type { Mail } from "./api";

interface Conn {
	read(b: Uint8Array): Promise<number | null>;
	write(b: Uint8Array): Promise<number>;
	close(): void;
}
declare const Deno: { connectTls(o: { hostname: string; port: number }): Promise<Conn> };

export interface Account {
	host: string;
	port: number;
	user: string;
	pass: string;
}

const enc = new TextEncoder();

export function base64(s: string): string {
	let bin = "";
	for (const b of enc.encode(s)) bin += String.fromCharCode(b);
	return btoa(bin);
}
const wrapped = (s: string) => base64(s).replace(/.{76}/g, "$&\r\n");

// A header that may hold ʻokina and kahakō: split on whole characters into short encoded pieces
export function header(s: string): string {
	if (/^[\x20-\x7e]*$/.test(s)) return s;
	const out: string[] = [];
	let part = "";
	for (const ch of s) {
		if (enc.encode(part + ch).length > 42) {
			out.push(part);
			part = "";
		}
		part += ch;
	}
	out.push(part);
	return out.map((x) => `=?UTF-8?B?${base64(x)}?=`).join("\r\n ");
}

export function message(m: Mail, from: string, id: string, date: Date): string {
	const b = `=_${id}`;
	const part = (type: string, body: string) => `--${b}\r\nContent-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrapped(body)}\r\n`;
	return [
		`From: ${header("Aliʻi Ai Moku")} <${from}>`,
		`To: <${m.to}>`,
		`Subject: ${header(m.subject)}`,
		`Date: ${date.toUTCString().replace("GMT", "+0000")}`,
		`Message-ID: <${id}@${from.split("@")[1]}>`,
		"MIME-Version: 1.0",
		`Content-Type: multipart/alternative; boundary="${b}"`,
		"",
		part("text/plain", m.text) + part("text/html", m.html) + `--${b}--`,
	].join("\r\n");
}

const plain = /^[^\s<>\r\n]+@[^\s<>\r\n]+$/; // nothing that could end the line and start another command

export async function sendMails(a: Account, mails: Mail[]): Promise<void> {
	const conn = await Deno.connectTls({ hostname: a.host, port: a.port });
	const timer = setTimeout(() => conn.close(), 60_000);
	const dec = new TextDecoder();
	let buf = "";
	const reply = async (): Promise<string> => {
		const chunk = new Uint8Array(4096);
		for (;;) {
			const end = /^\d{3}(?: .*)?\r\n/m.exec(buf); // the last line of a reply has a space after its code
			if (end) {
				const text = buf.slice(0, end.index + end[0].length);
				buf = buf.slice(text.length);
				return text;
			}
			const n = await conn.read(chunk);
			if (n === null) throw new Error("the mail server hung up");
			buf += dec.decode(chunk.subarray(0, n), { stream: true });
		}
	};
	const put = async (s: string) => {
		const bytes = enc.encode(s + "\r\n");
		for (let i = 0; i < bytes.length; ) i += await conn.write(bytes.subarray(i));
	};
	const say = async (cmd: string, want: string, label = cmd): Promise<void> => {
		await put(cmd);
		const r = await reply();
		if (!r.startsWith(want)) throw new Error(`${label}: ${r.trim()}`);
	};
	try {
		const hello = await reply();
		if (!hello.startsWith("220")) throw new Error(hello.trim());
		await say("EHLO alii-ai-moku", "250");
		await say("AUTH LOGIN", "334");
		await say(base64(a.user), "334", "user name");
		await say(base64(a.pass), "235", "password");
		for (const m of mails) {
			if (!plain.test(m.to)) continue;
			try {
				await say(`MAIL FROM:<${a.user}>`, "250");
				await say(`RCPT TO:<${m.to}>`, "25", "recipient");
				await say("DATA", "354");
				// base64 lines never start with a dot, so nothing needs escaping
				await say(message(m, a.user, crypto.randomUUID(), new Date()) + "\r\n.", "250", "message");
			} catch (e) {
				// one refused address shouldn't stop the others (no addresses in the log)
				console.error("An email couldn't be sent:", e instanceof Error ? e.message.replace(/\S+@\S+/g, "…") : e);
				await say("RSET", "250");
			}
		}
		await say("QUIT", "221");
	} finally {
		clearTimeout(timer);
		try {
			conn.close();
		} catch {
			// already closed
		}
	}
}
