// baa-dictation: an invisible overlay that runs one dictation. baa-space opens it when Space is held
// in an agent's terminal and says, in shared("herdr-baa.hold"), when Space is released (or Escape
// cancels). It records through baad (the helper on 127.0.0.1) and writes the words heard so far into
// the agent's input as they come, then the final text at the release, and Enter with settings.json's
// dictation.send. When the agent waits on a question, nothing is typed while Space is held, and a
// dictation that names one of the choices ("deux", "Vert") presses its number instead; any other is dropped.
// The agent's own cursor shows the voice: it sits on a block character it draws inverted, so the
// cursor grows with the voice and shrinks in silence, and breathes while the last words are transcribed.
// The input is edited with backspaces and pastes (through the clipboard, given back at the end);
// baa-space holds the keyboard until "done", so no typed key lands in the middle.

import { View, div } from "gpui-kit";
import { appHome, checking, closeOverlay, exec, focused, home, notify, props, readTextFile, run, setShared, shared } from "herdr";

const HOLD = "herdr-baa.hold";
const PEEK_MS = 70;
/** A level falls by this much each peek: the bar drops smoothly between words. */
const FALL = 0.6;
/** Under the cursor, from silence to a loud voice: the cursor shows what the block leaves dark. */
const CURSOR = ["▆", "▅", "▄", "▃", "▂", "▁", " "];
const BREATH = [0, 1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1];
const START_WAIT_MS = 4000;
/** Longer pastes may be folded into a "[Pasted text]" token by some agents. */
const PASTE_CHUNK = 200;
const DATA = () => `${appHome()}/data/herdr-baa`;
const BAAD = () => `${home()}/.local/share/herdr-baa/baad`;

export default class VoiceDictation extends View {
  init(_props, cx) {
    if (checking()) return;
    const h = shared(HOLD);
    this.hold = h && h.phase === "down" ? h : null;
    this.shown = []; // the characters this dictation put in the input, in order
    this.under = false; // the cursor is on the last of them, not after it
    if (!this.hold) return this.close();
    cx.spawn(async (cx) => this.run(cx));
  }

  async run(cx) {
    let failure = null;
    try {
      this.clipboard = await exec("sh", ["-c", "LC_ALL=en_US.UTF-8 pbpaste"]).then((r) => r.stdout ?? "", () => null);
      this.baad = await connect(cx);
      const send = await sendOnRelease();
      const started = await this.call("POST", "/dictation/start", { terminal: this.hold.target });
      // Keys typed into a question's dialog would pick or edit its choices.
      const quiet = started.question === true;
      let text = "";
      let level = 0;
      while (!this.released()) {
        const p = await this.call("GET", "/dictation/peek");
        if (p.text) text = p.text;
        if (p.full && !this.full) {
          this.full = true;
          notify({ title: "Dictation stopped at 10 minutes", body: "Only the first 10 minutes are kept: release Space to insert them." });
        }
        level = Math.max(Number(p.level) || 0, level * FALL);
        if (!quiet) await this.show(words(text), CURSOR[Math.min(CURSOR.length - 1, Math.round(level * (CURSOR.length - 1)))]);
        await cx.sleep(PEEK_MS);
      }
      if (this.released() === "cancel") {
        await this.call("POST", "/dictation/cancel").catch(() => {});
        await this.show("");
      } else {
        let done = null;
        this.call("POST", "/dictation/stop").then((r) => (done = { r }), (e) => (done = { e }));
        for (let i = 0; !done; i++) {
          if (!quiet) await this.show(words(text), CURSOR[BREATH[i % BREATH.length]]);
          await cx.sleep(100);
        }
        if (done.e) throw done.e;
        const said = this.released() === "cancel" ? "" : clean(done.r.text);
        if (said && done.r.answer) {
          run("terminal.send_key", { keys: String(done.r.answer), terminal: this.hold.target });
        } else if (quiet) {
          // Typed into the question, it would be sent as its answer.
          if (said) notify({ title: "Not one of the choices", body: `Heard « ${said} »: say its number or its name.` });
        } else {
          await this.show(said && !send ? `${said} ` : said);
          if (said && send) run("terminal.send_key", { keys: "enter", terminal: this.hold.target });
        }
      }
    } catch (e) {
      failure = e;
      if (this.baad) this.call("POST", "/dictation/cancel").catch(() => {});
      await this.show("").catch(() => {});
    }
    if (this.clipboard !== null && this.clipboard !== undefined) await copy(this.clipboard).catch(() => {});
    setShared(HOLD, { ...this.hold, phase: "done" });
    if (failure) notify({ title: "Dictation failed", body: String(failure?.message ?? failure).replace(/^Error: /, ""), level: "error" });
    this.close();
  }

  /** Makes the dictation's part of the input read `text` then `mark`, the cursor on `mark`: backspaces
   *  to where they differ, then a paste. */
  async show(text, mark = "") {
    const want = Array.from(text.normalize("NFC") + mark);
    const have = this.shown;
    if (Boolean(mark) === this.under && want.length === have.length && want.every((c, i) => c === have[i])) return;
    if (want.length && focused()?.terminal !== this.hold.target) throw new Error("The terminal lost the focus: dictation stopped");
    const key = (keys) => run("terminal.send_key", { keys, terminal: this.hold.target });
    if (this.under) key("right");
    this.under = false;
    let same = 0;
    while (same < have.length && same < want.length && have[same] === want[same]) same++;
    for (let i = have.length; i > same; i--) key("backspace");
    this.shown = have.slice(0, same);
    for (let i = same; i < want.length; i += PASTE_CHUNK) {
      const piece = want.slice(i, i + PASTE_CHUNK);
      await copy(piece.join(""));
      run("terminal.paste", {});
      this.shown = this.shown.concat(piece);
    }
    if (mark) key("left");
    this.under = Boolean(mark);
  }

  /** "up" or "cancel" once baa-space saw the end of this hold, else null. */
  released() {
    const h = shared(HOLD);
    return h?.id === this.hold.id && (h.phase === "up" || h.phase === "cancel") ? h.phase : null;
  }

  call(method, path, body) {
    const v = this.baad;
    return fetch(`http://127.0.0.1:${v.port}${path}`, {
      method,
      headers: { "x-token": v.token, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    }).then(async (r) => {
      const out = await r.json();
      if (!r.ok) throw new Error(out?.error ?? `baad answered ${r.status}`);
      return out;
    });
  }

  close() {
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  render() {
    return div();
  }
}

function clean(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

function words(text) {
  const t = clean(text);
  return t ? `${t} ` : "";
}

async function sendOnRelease() {
  try {
    return JSON.parse((await readTextFile(`${DATA()}/settings.json`)) ?? "{}").dictation?.send === true;
  } catch {
    return false;
  }
}

function copy(text) {
  return exec("sh", ["-c", 'printf %s "$1" | LC_ALL=en_US.UTF-8 pbcopy', "sh", text]);
}

/** baad's port and token, starting it when it doesn't answer. */
async function connect(cx) {
  const read = async () => {
    try {
      const st = JSON.parse((await readTextFile(`${DATA()}/daemon.json`)) ?? "null");
      if (!st) return null;
      const r = await fetch(`http://127.0.0.1:${st.port}/health`, { headers: { "x-token": st.token } });
      return r.ok ? st : null;
    } catch {
      return null;
    }
  };
  const up = await read();
  if (up) return up;
  // Only the helper goes to the background, with no tie to exec's pipes: exec returns at once.
  await exec("sh", ["-c", 'mkdir -p "$2"; nohup "$1" >>"$2/baad.out" 2>&1 </dev/null &', "sh", BAAD(), DATA()]);
  const end = Date.now() + START_WAIT_MS;
  while (Date.now() < end) {
    const st = await read();
    if (st) return st;
    await cx.sleep(100);
  }
  throw new Error("The voice helper didn't start: run install.sh again");
}
