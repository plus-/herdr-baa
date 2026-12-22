// Auto-read: for each terminal it's on in, follows the agent's session file and feeds each answer to
// the reading as it's written; the person's next message stops it, the end of the agent's turn (its
// status no longer "working") ends it, and an agent that waits for the person ("blocked") says what
// for, until they answer. It's on in the terminals picked (auto.json's terminals), or with settings'
// speech.auto "all" in every agent's terminal but those turned off (auto.json's off).
import { execFile } from "node:child_process";
import { closeSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { fromScreen } from "./screen.mjs";
import { entryOf, sessionOf } from "./sessions.mjs";
import { guessLang } from "./speech.mjs";

const READ_EVERY_MS = 400;
const STATUS_EVERY_MS = 1000;
/** In "all", a terminal whose agent can't be read yet is looked at again after this long. */
const RETRY_MS = 30_000;

export class AutoReader {
  constructor({ speech, settings, log, file, hc }) {
    Object.assign(this, { speech, settings, log, file, hc });
    this.on = new Map(); // address → {kind, file, offset, rest, working, name, turn}
    this.off = new Set(); // in "all": the terminals turned off
    this.last = null; // the last agent that said something
    this.tried = new Map(); // in "all": address → when it was found not readable
  }

  start() {
    let saved = {};
    try {
      saved = JSON.parse(readFileSync(this.file, "utf8"));
    } catch {}
    for (const address of saved.terminals ?? []) this.on.set(address, watch(false));
    for (const address of saved.off ?? []) this.off.add(address);
    setInterval(() => this.read(), READ_EVERY_MS).unref();
    setInterval(() => void this.status(), STATUS_EVERY_MS).unref();
    void this.status();
  }

  get active() {
    return this.on.size > 0 || this.all;
  }

  get all() {
    return this.settings().auto === "all";
  }

  /** Turns it on or off in terminal `t` (`hc get --json`). Returns whether it's on now. */
  toggle(t) {
    const address = t?.address;
    if (!address) throw new Error("No terminal to read");
    if (this.on.has(address)) {
      this.on.delete(address);
      if (this.all) this.off.add(address);
      this.save();
      this.speech.interrupt(address);
      return false;
    }
    const w = watch(t.status?.state === "working");
    const err = this.follow(w, t);
    if (err) throw new Error(err);
    this.off.delete(address);
    this.on.set(address, w);
    this.save();
    return true;
  }

  /** Whether it's on, per terminal address. */
  states() {
    return Object.fromEntries([...this.on.keys()].map((a) => [a, true]));
  }

  /** Reads agent `address`'s last answer again (else the last agent's), whole. */
  replay(address) {
    const w = this.on.get(address || this.last) ?? this.on.get(this.last);
    const text = w ? [...w.turn.values()].join("\n\n") : "";
    if (!text.trim()) throw new Error("No answer to read again yet");
    this.speech.speak(text, this.settings());
  }

  /** In "all": every agent's terminal not turned off is followed. */
  async everyAgent() {
    if (!this.all) return;
    const ls = await new Promise((resolve) => execFile(this.hc, ["ls", "--json"], { timeout: 5000 }, (err, out) => {
      try {
        resolve(err ? null : JSON.parse(out));
      } catch {
        resolve(null);
      }
    }));
    for (const t of ls?.terminals ?? []) {
      if (t.state !== "live" || this.on.has(t.address) || this.off.has(t.address) || !t.status) continue;
      if (Date.now() - (this.tried.get(t.address) ?? 0) < RETRY_MS) continue;
      const got = await this.get(t.address);
      const w = watch(got?.status?.state === "working");
      if (got && !this.follow(w, got) && w.file) this.on.set(t.address, w);
      else this.tried.set(t.address, Date.now());
    }
  }

  /** `all`: every agent is read, else only the terminals picked (none at first). */
  setAll(all) {
    this.off.clear();
    this.tried.clear();
    if (!all) {
      for (const address of this.on.keys()) this.speech.interrupt(address);
      this.on.clear();
    }
    this.save(all);
  }

  /** Points `w` at the session `t` writes now; what's already in it isn't read. */
  follow(w, t) {
    const s = sessionOf(t);
    if (!s.kind) return s.error;
    if (s.file !== w.file) Object.assign(w, { kind: s.kind, file: s.file, offset: s.file ? size(s.file) : 0, rest: "" });
    return null;
  }

  read() {
    const named = this.on.size > 1;
    for (const [address, w] of this.on) {
      if (!w.file) continue;
      let lines;
      try {
        lines = this.newLines(w);
      } catch {
        continue;
      }
      for (const line of lines) {
        let d;
        try {
          d = JSON.parse(line);
        } catch {
          continue;
        }
        const e = entryOf(w.kind, d);
        if (!e) continue;
        if (e.user) {
          w.turn = new Map();
          this.speech.interrupt(address);
          this.speech.prewarm(address, this.settings());
          continue;
        }
        w.tools = e.tools;
        if (!e.text) continue;
        w.said = e.text;
        w.turn.set(String(e.id), e.text);
        this.last = address;
        this.speech.feed(address, named ? w.name : null, String(e.id), e.text, false, this.settings());
      }
    }
  }

  newLines(w) {
    const end = size(w.file);
    if (end < w.offset) w.offset = end; // rewritten
    if (end === w.offset) return [];
    const fd = openSync(w.file, "r");
    try {
      const buf = Buffer.alloc(end - w.offset);
      readSync(fd, buf, 0, buf.length, w.offset);
      w.offset = end;
      const all = (w.rest + buf.toString("utf8")).split("\n");
      w.rest = all.pop() ?? "";
      return all.filter(Boolean);
    } finally {
      closeSync(fd);
    }
  }

  async status() {
    // A pass can outlast the interval: two at once would announce a question twice.
    if (this.looking) return;
    this.looking = true;
    try {
      await this.look();
    } finally {
      this.looking = false;
    }
  }

  async look() {
    await this.everyAgent();
    for (const [address, w] of this.on) {
      const t = await this.get(address);
      if (!t || t.state !== "live") {
        this.on.delete(address);
        this.off.delete(address);
        this.save();
        this.log(`auto-read: ${address} is gone`);
        continue;
      }
      this.follow(w, t);
      w.name = nameOf(t);
      const state = t.status?.state;
      const working = state === "working";
      // Only a change seen here: right after a start the question isn't read yet.
      if (state === "blocked" && w.state && w.state !== "blocked") {
        this.read();
        const seen = fromScreen(await this.screen(address));
        if (!seen) this.log(`auto-read: ${address} waits, nothing read on its screen`);
        const { text, lang } = waitingFor(w.tools ?? [], w.said ?? "", seen);
        this.log(`auto-read: ${address} waits (${lang}): ${text}`);
        this.speech.announce(address, this.on.size > 1 ? w.name : null, text, this.settings(), lang);
      }
      // Answered: what it was still saying about it is no use.
      if (w.state === "blocked" && state !== "blocked") this.speech.interrupt(address);
      if (w.working && !working) {
        this.read();
        this.speech.turnEnd(address);
      }
      w.working = working;
      w.state = state;
    }
  }

  get(address) {
    return new Promise((resolve) => {
      execFile(this.hc, ["get", address, "--json"], { timeout: 5000 }, (err, out) => {
        if (err) return resolve(null);
        try {
          resolve(JSON.parse(out));
        } catch {
          resolve(null);
        }
      });
    });
  }

  screen(address) {
    return new Promise((resolve) => execFile(this.hc, ["read", address], { timeout: 5000 }, (err, out) => resolve(err ? "" : out)));
  }

  save(all = this.all) {
    const tmp = `${this.file}.${process.pid}`;
    writeFileSync(tmp, JSON.stringify(all ? { terminals: [], off: [...this.off] } : { terminals: [...this.on.keys()], off: [] }) + "\n");
    renameSync(tmp, this.file);
  }
}

function watch(working) {
  return { kind: null, file: null, offset: 0, rest: "", working, name: null, turn: new Map() };
}

/** What an agent is called aloud: its terminal's name, else its space's. */
function nameOf(t) {
  return t.name || String(t.labels?.where ?? "").split(" / ")[0] || null;
}

function size(f) {
  try {
    return statSync(f).size;
  } catch {
    return 0;
  }
}

const WAITING = {
  fr: { ask: "J'ai une question.", or: "ou", q: " ?", for: "J'attends ta permission pour", other: "J'attends ta réponse.",
    tools: { Bash: "lancer une commande", Edit: "modifier un fichier", MultiEdit: "modifier un fichier", Write: "écrire un fichier",
      NotebookEdit: "modifier un notebook", WebFetch: "ouvrir une page web", WebSearch: "faire une recherche web", other: "utiliser un outil" } },
  en: { ask: "I have a question.", or: "or", q: "?", for: "I need your permission to", other: "I'm waiting for your answer.",
    tools: { Bash: "run a command", Edit: "edit a file", MultiEdit: "edit a file", Write: "write a file",
      NotebookEdit: "edit a notebook", WebFetch: "open a web page", WebSearch: "search the web", other: "use a tool" } },
};

/** What an agent waiting for the person says: its question and the choices, or the permission it needs,
 *  from its session (`tools`) or else from its screen (`seen`, screen.mjs). */
export function waitingFor(tools, said, seen = null) {
  let ask = tools.find((t) => t.name === "AskUserQuestion");
  if (!ask && seen?.question) ask = { name: "AskUserQuestion", input: { questions: [{ question: seen.question, options: seen.choices.map((label) => ({ label })) }] } };
  if (!ask && seen?.permission) tools = [...tools, { name: seen.permission }];
  const qs = Array.isArray(ask?.input?.questions) ? ask.input.questions : [];
  const lang = guessLang(qs.length ? qs.map((q) => String(q?.question ?? "")).join(" ") : said);
  const w = WAITING[lang] ?? WAITING.en;
  return { text: say(w, ask, qs, tools), lang };
}

function say(w, ask, qs, tools) {
  if (ask) {
    const said = qs.map((q) => {
      const labels = (Array.isArray(q?.options) ? q.options : []).map((o) => String(o?.label ?? "").replace(/\s*\([^)]*\)\s*$/, "")).filter(Boolean);
      const choices = labels.length > 1 ? ` ${labels.slice(0, -1).join(", ")} ${w.or} ${labels.at(-1)}${w.q}` : "";
      return `${String(q?.question ?? "").trim()}${choices}`;
    });
    return [w.ask, ...said].join(" ").replace(/`([^`]*)`/g, "$1").replace(/[#*_]/g, "");
  }
  const tool = tools.at(-1);
  if (!tool) return w.other;
  return `${w.for} ${w.tools[tool.name] ?? w.tools.other}.`;
}
