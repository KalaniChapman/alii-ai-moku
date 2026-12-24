// The battle box: plays a recorded battle back phase by phase, over the map.
// Each side's units are shown as tiles; in each phase the units that roll show their die,
// hits light up, and then the casualties are struck out. A running log underneath lists
// every roll, like the old Shogun calculator, but grouped by phase and side.
// A champions' single combat, if there was one, plays first: the two champions with their
// hit points, round by round, then what the armies did about it.
// Pure view: it only reads the BattleReport the engine recorded; it changes nothing.

import { MOKU, region } from "../engine/board";
import { UNIT_STATS } from "../engine/rules";
import type { BattlePhase, BattleReport, DieRoll, DuelReport, DuelRoll, Player, UnitId } from "../engine/types";

type Step = { k: "duel"; i: number } | { k: "duel-end" } | { k: "phase"; p: BattlePhase };
import { iconFor } from "./boardView";

function esc(s: string): string {
	return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

// Icon images: same files as the board's. (Written as a template so the single-file
// preview build can swap in the inlined images.)
export function iconUrl(icon: string): string {
	return `units/${icon}.png`;
}

export interface BattleBoxOptions {
	players: Player[];
	phaseMs: () => number; // time per phase at the current replay speed
	autoClose: () => boolean; // close by itself when done (the replay is playing), or wait for "Continue"
	startPaused?: boolean;
}

export class BattleBox {
	readonly done: Promise<void>;
	private resolveDone!: () => void;
	private root: HTMLElement;
	private next = 0; // index of the next phase to show
	private timer: number | null = null;
	private pendingLosses: { timer: number; run: () => void } | null = null; // a phase's casualties, shown a beat after its dice
	private playing: boolean;
	private finished = false;
	private closed = false;
	private dead = new Set<UnitId>();
	private tiles = new Map<UnitId, HTMLElement>();
	private steps: Step[];

	constructor(private host: HTMLElement, private r: BattleReport, private opts: BattleBoxOptions) {
		this.done = new Promise((res) => (this.resolveDone = res));
		this.playing = !opts.startPaused;
		this.steps = [
			...(r.duel ? [...r.duel.rounds.map((_, i) => ({ k: "duel" as const, i })), { k: "duel-end" as const }] : []),
			...r.phases.map((p) => ({ k: "phase" as const, p })),
		];
		this.root = document.createElement("div");
		this.root.className = "bt";
		this.root.innerHTML = this.skeleton();
		host.replaceChildren(this.root);
		host.classList.add("open");
		for (const tile of this.root.querySelectorAll<HTMLElement>(".bt-tile, .bt-champ")) {
			if (tile.classList.contains("bt-tile")) this.tiles.set(tile.dataset.id!, tile);
			const icon = tile.querySelector<HTMLElement>(".bt-icon")!;
			const url = iconUrl(tile.dataset.icon!);
			icon.style.maskImage = `url("${url}")`;
			icon.style.webkitMaskImage = `url("${url}")`;
		}
		this.root.addEventListener("click", (e) => {
			const act = (e.target as HTMLElement).closest<HTMLElement>("[data-bt]")?.dataset.bt;
			if (act === "play") this.playing ? this.pause() : this.play();
			else if (act === "next") {
				this.pause();
				this.showNext();
			} else if (act === "skip") this.skip();
			else if (act === "close") this.close();
		});
		this.updateControls();
		this.schedule(Math.min(700, this.opts.phaseMs() / 2));
	}

	play(): void {
		if (this.finished) return;
		this.playing = true;
		this.updateControls();
		this.schedule(0);
	}

	pause(): void {
		this.playing = false;
		this.clear();
		this.updateControls();
	}

	// Jump to the end: apply every remaining phase at once
	skip(): void {
		this.clear();
		this.flushLosses();
		while (this.next < this.steps.length) this.applyStep(this.steps[this.next++], false);
		this.finish();
	}

	close(): void {
		if (this.closed) return;
		this.flushLosses();
		this.closed = true;
		this.clear();
		this.host.classList.remove("open");
		this.host.replaceChildren();
		this.resolveDone();
	}

	// ---- internals ----

	private name(pid: number): string {
		return this.opts.players[pid].name;
	}

	private colour(pid: number): string {
		return this.opts.players[pid].colour;
	}

	private clear(): void {
		if (this.timer !== null) clearTimeout(this.timer);
		this.timer = null;
	}

	// Show the last phase's casualties now, if they're still waiting
	private flushLosses(): void {
		const p = this.pendingLosses;
		if (!p) return;
		this.pendingLosses = null;
		clearTimeout(p.timer);
		p.run();
	}

	private schedule(ms: number): void {
		this.clear();
		if (!this.playing || this.finished) return;
		this.timer = window.setTimeout(() => this.showNext(), ms);
	}

	private skeleton(): string {
		const r = this.r;
		const where = region(r.where).name;
		const title = r.kind === "naval" ? `Battle at sea in ${where}` : `Battle for ${where}`;
		// where they came from: the moku, or for a landing the sea zone if there's more than one it could be
		const from = r.from === undefined ? "" : region(r.from).name;
		const landing = new Set(MOKU.find((m) => m.id === r.where)?.beaches.map((b) => b.sea)).size > 1 && from ? from : "the sea";
		const how =
			r.kind === "naval"
				? `${esc(this.name(r.attacker))}'s waʻa engage ${esc(this.name(r.defender))}'s`
				: r.invasion
					? `${esc(this.name(r.attacker))} lands from ${esc(landing)} against ${esc(this.name(r.defender))}`
					: `${esc(this.name(r.attacker))} attacks ${esc(this.name(r.defender))}${from ? ` from ${esc(from)}` : ""}`;
		const sideHtml = (pid: number, units: BattleReport["attackers"], role: string, tag: "a" | "d") => `
			<div class="bt-side" style="--c:${this.colour(pid)}">
				<div class="bt-side-head"><b>${esc(this.name(pid))}</b> <span class="bt-role">${role}</span> <span class="bt-count" data-count="${tag}">${units.length}</span></div>
				<div class="bt-tiles">${units
					.map((u) => `<div class="bt-tile${this.r.duel && (u.id === this.r.duel.a.id || u.id === this.r.duel.d.id) ? " champion" : ""}" data-id="${u.id}" data-icon="${iconFor(u.type)}" title="${esc(UNIT_STATS[u.type].name)}"><div class="bt-icon"></div><span class="bt-name">${esc(UNIT_STATS[u.type].name)}</span><span class="bt-die"></span></div>`)
					.join("")}</div>
			</div>`;
		return `
			<div class="bt-head"><h3>${esc(title)}</h3><p>${how}</p></div>
			${this.duelHtml()}
			<div class="bt-sides">
				${sideHtml(r.attacker, r.attackers, "attacking", "a")}
				${sideHtml(r.defender, r.defenders, "defending", "d")}
			</div>
			<p class="bt-phase">${r.kind === "naval" ? "The fleets close" : r.duel ? "The champions step forward" : "The armies face each other"}</p>
			<div class="bt-log"></div>
			<div class="bt-result"></div>
			<div class="bt-ctrl">
				<button data-bt="play"></button>
				<button data-bt="next" title="Next phase or round">Next ▶</button>
				<button data-bt="skip">Skip to result</button>
				<button data-bt="close" class="primary bt-continue" hidden>Continue</button>
			</div>`;
	}

	private updateControls(): void {
		const play = this.root.querySelector<HTMLButtonElement>('[data-bt="play"]')!;
		play.textContent = this.playing ? "Pause" : "Play";
		play.disabled = this.finished;
		(this.root.querySelector('[data-bt="next"]') as HTMLButtonElement).disabled = this.finished;
		(this.root.querySelector('[data-bt="skip"]') as HTMLButtonElement).disabled = this.finished;
		(this.root.querySelector('[data-bt="close"]') as HTMLButtonElement).hidden = !this.finished;
	}

	private showNext(): void {
		if (this.closed || this.finished) return;
		if (this.next >= this.steps.length) {
			this.finish();
			return;
		}
		this.applyStep(this.steps[this.next++], true);
		this.schedule(this.opts.phaseMs());
	}

	private applyStep(st: Step, animate: boolean): void {
		if (st.k === "phase") this.applyPhase(st.p, animate);
		else if (st.k === "duel") this.applyDuelRound(st.i);
		else this.endDuel();
	}

	// ---- single combat ----

	private champName(side: "a" | "d"): string {
		const d = this.r.duel!;
		return `${this.name(side === "a" ? this.r.attacker : this.r.defender)}'s ${UNIT_STATS[d[side].type].name}`;
	}

	private duelHtml(): string {
		const r = this.r;
		const d = r.duel;
		if (!d) return r.declined ? `<p class="bt-note">${esc(this.name(r.declined === "a" ? r.defender : r.attacker))} challenged to single combat; ${esc(this.name(r.declined === "a" ? r.attacker : r.defender))} declined.</p>` : "";
		const card = (side: "a" | "d") => {
			const c = d[side];
			const pid = side === "a" ? r.attacker : r.defender;
			return `<div class="bt-champ" data-side="${side}" data-icon="${iconFor(c.type)}" style="--c:${this.colour(pid)}">
				<div class="bt-icon"></div>
				<div class="bt-champ-body"><b>${esc(this.name(pid))}</b><span>${esc(UNIT_STATS[c.type].name)}</span>
					<div class="bt-hp"><div class="bt-hp-bar" data-hp="${side}" style="width:100%"></div></div>
					<span class="bt-hp-text" data-hptext="${side}">${c.hp} / ${c.hp}</span></div>
				<span class="bt-die"></span></div>`;
		};
		const challenger = d.challenger === "a" ? r.attacker : r.defender;
		const what = d.kind === "alii" ? "challenges the enemy aliʻi to single combat; it must be accepted" : "challenges to single combat";
		return `<div class="bt-duel"><p class="bt-note">${esc(this.name(challenger))} ${what}.</p><div class="bt-champs">${card("a")}<span class="bt-vs">vs</span>${card("d")}</div></div>`;
	}

	private duelChip(x: DuelRoll, d: DuelReport): string {
		const type = d[x.side].type;
		const name = UNIT_STATS[type].name;
		const label = x.kind === "trip" ? (x.hit ? " trips" : " (trip)") : x.kind === "missile" ? " (missile)" : "";
		const dmg = x.hit && x.damage ? ` → ${["", "minor", "moderate", "severe", "mortal", "critical"][x.damage]} (${x.damage})` : "";
		const title = `${name}: rolled ${x.roll}, needs ${x.need}+${x.severity ? `; severity roll ${x.severity}` : ""}`;
		return `<span class="bt-chip ${x.hit ? "hit" : ""}" title="${esc(title)}">${esc(name)}${esc(label)} <b>${x.roll}</b>${esc(dmg)}</span>`;
	}

	private applyDuelRound(i: number): void {
		const d = this.r.duel!;
		const round = d.rounds[i];
		this.root.querySelector(".bt-phase")!.textContent = `Single combat · Round ${round.round}`;
		for (const side of ["a", "d"] as const) {
			const card = this.root.querySelector<HTMLElement>(`.bt-champ[data-side="${side}"]`)!;
			const rolls = round.rolls.filter((x) => x.side === side && x.kind !== "trip");
			const main = rolls[rolls.length - 1];
			card.classList.remove("rolled", "hit", "miss", "tripped");
			card.querySelector(".bt-die")!.textContent = main ? String(main.roll) : "";
			if (main) card.classList.add("rolled", rolls.some((x) => x.hit) ? "hit" : "miss");
			if (round.tripped?.includes(side)) card.classList.add("tripped");
			const hp = side === "a" ? round.hpA : round.hpD;
			const max = d[side].hp;
			card.querySelector<HTMLElement>(`[data-hp="${side}"]`)!.style.width = `${(100 * hp) / max}%`;
			card.querySelector(`[data-hptext="${side}"]`)!.textContent = `${hp} / ${max}`;
			if (hp <= 0) card.classList.add("dead");
		}
		const log = this.root.querySelector(".bt-log")!;
		const block = document.createElement("div");
		block.className = "bt-entry";
		let html = `<div class="bt-entry-head">Single combat · Round ${round.round}</div>`;
		for (const side of ["a", "d"] as const) {
			const rolls = round.rolls.filter((x) => x.side === side);
			const pid = side === "a" ? this.r.attacker : this.r.defender;
			html += `<div class="bt-rolls"><b style="color:${this.colour(pid)}">${esc(this.name(pid))}</b> ${rolls.length ? rolls.map((x) => this.duelChip(x, d)).join(" ") : `<span class="bt-total">tripped: no blow</span>`}</div>`;
		}
		html += `<div class="bt-losses">Hit points: ${esc(this.champName("a"))} ${round.hpA}, ${esc(this.champName("d"))} ${round.hpD}</div>`;
		block.innerHTML = html;
		log.appendChild(block);
		log.scrollTop = log.scrollHeight;
	}

	private endDuel(): void {
		const d = this.r.duel!;
		const fallen: UnitId[] = [];
		if (d.winner === "a" || d.winner === "both-died") fallen.push(d.d.id);
		if (d.winner === "d" || d.winner === "both-died") fallen.push(d.a.id);
		for (const id of fallen) {
			this.dead.add(id);
			this.tiles.get(id)?.classList.add("dead");
		}
		this.updateCounts();
		const head = d.winner === "both-died" ? "Both champions fall" : d.winner === "none" ? "Neither champion falls" : `${this.champName(d.winner)} wins the single combat`;
		this.root.querySelector(".bt-phase")!.textContent = head;
		const log = this.root.querySelector(".bt-log")!;
		log.insertAdjacentHTML("beforeend", `<div class="bt-entry"><div class="bt-entry-head">${esc(head)}</div>${d.aftermath ? `<div class="bt-losses"><i>${esc(d.aftermath)}</i></div>` : ""}</div>`);
		log.scrollTop = log.scrollHeight;
	}

	private phaseTitle(p: BattlePhase): string {
		if (p.name === "Naval") return `Round ${p.round}`;
		return p.round === 0 ? `Free attack on the landing · ${p.name}` : `Round ${p.round} · ${p.name}`;
	}

	// Show one phase: dice first, then (after a beat, when animated) the casualties
	private applyPhase(p: BattlePhase, animate: boolean): void {
		this.flushLosses();
		const prev = this.r.phases[this.r.phases.indexOf(p) - 1];
		if (!prev && this.r.duel) this.root.querySelector(".bt-duel")?.classList.add("over");
		if (!prev || prev.round !== p.round) for (const t of this.tiles.values()) t.classList.remove("tripped");
		for (const t of this.tiles.values()) {
			t.classList.remove("rolled", "hit", "miss", "idle");
			t.querySelector(".bt-die")!.textContent = "";
		}
		this.root.querySelector(".bt-phase")!.textContent = this.phaseTitle(p);

		const rolled = new Set<UnitId>();
		for (const d of p.rolls) {
			const t = this.tiles.get(d.unit);
			if (!t) continue;
			rolled.add(d.unit);
			t.classList.add("rolled", d.hit ? "hit" : "miss");
			t.querySelector(".bt-die")!.textContent = String(d.roll);
		}
		for (const [id, t] of this.tiles) if (!rolled.has(id) && !this.dead.has(id)) t.classList.add("idle");

		const log = this.root.querySelector(".bt-log")!;
		const block = document.createElement("div");
		block.className = "bt-entry";
		block.innerHTML = `<div class="bt-entry-head">${esc(this.phaseTitle(p))}</div>` + this.rollLines(p);
		log.appendChild(block);
		log.scrollTop = log.scrollHeight;

		const losses = () => {
			if (this.closed) return;
			for (const id of p.tripped ?? []) this.tiles.get(id)?.classList.add("tripped");
			for (const id of [...p.aDead, ...p.dDead]) {
				this.dead.add(id);
				const t = this.tiles.get(id);
				t?.classList.add("dead");
				t?.classList.remove("tripped", "idle");
			}
			const lines: string[] = [];
			if (p.tripped?.length) lines.push(`Tripped: ${this.unitList(p.tripped)} (no blow this round)`);
			if (p.aDead.length) lines.push(`<b style="color:${this.colour(this.r.attacker)}">${esc(this.name(this.r.attacker))}</b> loses ${this.unitList(p.aDead)}`);
			if (p.dDead.length) lines.push(`<b style="color:${this.colour(this.r.defender)}">${esc(this.name(this.r.defender))}</b> loses ${this.unitList(p.dDead)}`);
			if (!p.aDead.length && !p.dDead.length && p.rolls.length) lines.push("No losses");
			for (const n of p.notes ?? []) lines.push(`<i>${esc(n)}</i>`);
			if (lines.length) block.insertAdjacentHTML("beforeend", `<div class="bt-losses">${lines.join("<br>")}</div>`);
			this.updateCounts();
			log.scrollTop = log.scrollHeight;
		};
		if (animate) {
			const run = () => {
				this.pendingLosses = null;
				losses();
			};
			this.pendingLosses = { timer: window.setTimeout(run, Math.round(this.opts.phaseMs() * 0.45)), run };
		} else losses();
	}

	// "Pat: Ihe 9 ✓ · Maʻa 4 · Pīkoi 8 trips → 1 hit"
	private rollLines(p: BattlePhase): string {
		let html = "";
		for (const [tag, pid] of [["a", this.r.attacker], ["d", this.r.defender]] as const) {
			const rolls = p.rolls.filter((d) => d.side === tag);
			if (!rolls.length) continue;
			const hits = rolls.filter((d) => d.hit && d.does !== "trip").length;
			const trips = rolls.filter((d) => d.hit && d.does === "trip").length;
			const chips = rolls.map((d) => this.chip(d)).join(" ");
			const total = [hits ? `${hits} hit${hits > 1 ? "s" : ""}` : "no hits", trips ? `${trips} trip${trips > 1 ? "s" : ""}` : ""].filter(Boolean).join(", ");
			html += `<div class="bt-rolls"><b style="color:${this.colour(pid)}">${esc(this.name(pid))}</b> ${chips} <span class="bt-total">→ ${total}</span></div>`;
		}
		return html;
	}

	private chip(d: DieRoll): string {
		const name = UNIT_STATS[d.type].name;
		const need = `hits on ${d.need}+ (d12)`;
		const what = d.does === "trip" ? (d.hit ? " trips" : "") : d.does === "finish" ? (d.hit ? " finishes" : " (finish)") : "";
		const target = d.target && d.hit ? ` ${UNIT_STATS[this.typeOf(d.target)].name}` : "";
		const title = `${name}: rolled ${d.roll}, ${need}${d.does === "trip" ? "; a hit trips an enemy" : d.does === "finish" ? "; a hit kills the tripped enemy" : ""}`;
		return `<span class="bt-chip ${d.hit ? "hit" : ""}" title="${esc(title)}">${esc(name)} <b>${d.roll}</b>${esc(what + target)}</span>`;
	}

	private typeOf(id: UnitId) {
		return (this.r.attackers.find((u) => u.id === id) ?? this.r.defenders.find((u) => u.id === id))!.type;
	}

	private unitList(ids: UnitId[]): string {
		const counts = new Map<string, number>();
		for (const id of ids) {
			const n = UNIT_STATS[this.typeOf(id)].name;
			counts.set(n, (counts.get(n) ?? 0) + 1);
		}
		return [...counts].map(([n, k]) => esc(n) + (k > 1 ? ` ×${k}` : "")).join(", ");
	}

	private updateCounts(): void {
		for (const [tag, units] of [["a", this.r.attackers], ["d", this.r.defenders]] as const) {
			const left = units.filter((u) => !this.dead.has(u.id)).length;
			this.root.querySelector(`[data-count="${tag}"]`)!.textContent = left === units.length ? `${left}` : `${left} of ${units.length} left`;
		}
	}

	private outcomeText(): string {
		const r = this.r;
		const A = esc(this.name(r.attacker));
		const D = esc(this.name(r.defender));
		const where = esc(region(r.where).name);
		if (r.kind === "naval") {
			return {
				attacker: `${A} wins at sea`,
				defender: `${D} wins at sea`,
				"attacker-withdrew": `${A}'s waʻa flee`,
				"defender-withdrew": `${D}'s waʻa flee`,
				"both-destroyed": "Both fleets are wiped out",
				undecided: "After three rounds, the fleets draw apart",
				"duel-drawn": "",
			}[r.outcome];
		}
		return {
			attacker: `${A} wins the battle for ${where}`,
			defender: `${D} holds ${where}`,
			"attacker-withdrew": `${A} breaks off and gets away`,
			"defender-withdrew": `${D} retreats from ${where}`,
			"both-destroyed": "Both sides are wiped out",
			undecided: "The battle is inconclusive",
			"duel-drawn": esc(r.duel?.aftermath ?? "The single combat ends the fight"),
		}[r.outcome];
	}

	private finish(): void {
		if (this.finished) return;
		this.flushLosses();
		this.finished = true;
		this.clear();
		for (const t of this.tiles.values()) {
			t.classList.remove("rolled", "hit", "miss", "idle", "tripped");
			t.querySelector(".bt-die")!.textContent = "";
		}
		const winner = { attacker: this.r.attacker, "defender-withdrew": this.r.attacker, defender: this.r.defender, "attacker-withdrew": this.r.defender } as Record<string, number | undefined>;
		const w = winner[this.r.outcome];
		const res = this.root.querySelector<HTMLElement>(".bt-result")!;
		res.innerHTML = this.outcomeText();
		if (w !== undefined) res.style.setProperty("--c", this.colour(w));
		res.classList.add("show");
		this.root.querySelector(".bt-phase")!.textContent = "Result";
		this.updateControls();
		if (this.opts.autoClose()) window.setTimeout(() => this.close(), Math.round(this.opts.phaseMs() * 1.3));
	}
}

// Bounding box of a region's outline. The outlines are SVG paths using M, L, H, V and Z,
// absolute (upper case) or relative (lower case), as Inkscape writes them; a bare list of
// coordinates after M/L continues as further L commands.
export function regionBox(id: string): { x: number; y: number; w: number; h: number } {
	// a region drawn in two parts (Kaʻapuni Honua Channel, in two corners): the first part
	const first = region(id).path.split(/(?=M)/).find((part) => part.trim()) ?? "";
	const tokens = first.match(/[MmLlHhVvZz]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
	let x = 0, y = 0, startX = 0, startY = 0;
	let cmd = "M";
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	const visit = () => {
		x0 = Math.min(x0, x);
		x1 = Math.max(x1, x);
		y0 = Math.min(y0, y);
		y1 = Math.max(y1, y);
	};
	let i = 0;
	while (i < tokens.length) {
		const t = tokens[i];
		if (/[A-Za-z]/.test(t)) {
			cmd = t;
			i++;
			if (cmd === "Z" || cmd === "z") {
				x = startX;
				y = startY;
			}
			continue;
		}
		const rel = cmd === cmd.toLowerCase();
		const c = cmd.toUpperCase();
		if (c === "H") {
			x = (rel ? x : 0) + Number(t);
			i++;
		} else if (c === "V") {
			y = (rel ? y : 0) + Number(t);
			i++;
		} else {
			const nx = Number(t);
			const ny = Number(tokens[i + 1]);
			x = (rel ? x : 0) + nx;
			y = (rel ? y : 0) + ny;
			i += 2;
			if (c === "M") {
				startX = x;
				startY = y;
				cmd = rel ? "l" : "L"; // further pairs after a move are lines
			}
		}
		visit();
	}
	return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
