// baa-space: keys.json binds the dictation key (Space, unless another was picked) in terminals to this
// overlay (an invisible window: a dialog would dim the whole window on every space). It takes the
// keyboard at once; a short press gives the terminal its key and then the keys typed meanwhile, in
// order, and a hold in an agent's terminal is dictation: baa-dictation writes it into the agent's
// input until the key is released, and this keeps the keyboard until the final text is in, so keys
// typed meanwhile come after it.
// A modifier alone (Option…) is different: Herdr opens this when it's tapped, which does nothing, and
// baad when it's held (hold.mjs). Another key pressed meanwhile cancels: it was a shortcut, or an "@".
// Kept small on purpose: if this mod breaks, no terminal gets a space (see README).

import { View, div } from "gpui-kit";
import { agents, appHome, checking, closeOverlay, commands, exec, focused, home, notify, openOverlay, props, readTextFile, run, setShared, settings, shared } from "herdr";

const HOLD_MS = 300;
/** A hold whose repeats stopped this long ago ended, even without its key-up. */
const LOST_UP_MS = 400;
/** Keys typed after the release wait at most this long for the dictation's text. */
const FINISH_WAIT_MS = 30000;
const HOLD = "herdr-baa.hold";
/** The dictation key, kept from the last time: a space can't wait for keys.json to be read. */
const KEY = "herdr-baa.key";
/** settings.json's dictation.float: where the dictation shows itself, and how far from the window's bottom. */
const FLOAT = { width: 480, height: 40 };
const FLOAT_BOTTOM = 120;
const MODIFIERS = { ctrl: "control", control: "control", alt: "alt", shift: "shift", fn: "function", function: "function" };
const PRINTABLE_ASCII = /^[\x20-\x7e]$/;

export default class VoiceSpace extends View {
  init(_props, cx) {
    if (checking()) return;
    this.state = "pending"; // pending | hold | finishing | passing | done
    this.out = []; // what the terminal gets, in order: a key's name or a key event
    this.key = shared(KEY) ?? "space";
    this.base = this.key.match(/[^-]+$|-$/)[0]; // "space" of "alt-space"
    this.modifier = MODIFIERS[this.key.toLowerCase()];
    this.target = focused()?.terminal ?? null;
    const t = this.target;
    this.agent = Boolean(t) && agents().some((a) => a.address === t || a.address.endsWith(`/${t}`));
    this.handle = cx.focus_handle();
    this.viewport = window.viewport_size();
    cx.spawn(async (cx) => {
      await this.readFiles().catch(() => {});
      if (this.modifier) await this.modifierHeld(cx);
    });
    if (this.modifier) return;
    // No dictation outside agents: the key goes at once and the terminal keeps the focus, so its cursor doesn't blink.
    if (!this.agent) {
      this.state = "done";
      run("terminal.send_key", { keys: this.short(), terminal: t });
      return closeOverlay(props()?.overlay);
    }
    this.handle.focus();
    cx.timer.after(HOLD_MS, (cx) => {
      if (this.state === "pending") this.held(cx);
    });
    this.follow(cx);
  }

  follow(cx) {
    cx.timer.every(100, (cx) => {
      if (this.state === "hold" && !this.modifier && Date.now() - this.last > LOST_UP_MS) this.release("up");
      if (this.state === "hold" && this.modifier && shared(HOLD)?.phase !== "down") this.finish(); // baa-dictation saw the end first
      if (this.state === "finishing" && (this.written() || Date.now() > this.until)) this.flush(cx);
    });
  }

  /** settings.json's dictation.float, and the key bound in keys.json now: edited by hand, it's another
   *  one than the last time, for the next press. */
  async readFiles() {
    this.float = await readTextFile(`${appHome()}/data/herdr-baa/settings.json`).then((s) => JSON.parse(s ?? "{}").dictation?.float === true).catch(() => false);
    const terminal = JSON.parse((await readTextFile(`${appHome()}/keys.json`)) ?? "{}").terminal ?? {};
    this.bindings = terminal;
    const key = Object.keys(terminal).find((k) => terminal[k]?.args?.name === "baa-space" || terminal[k] === "mod.open:baa-space");
    if (key && key !== shared(KEY)) setShared(KEY, key);
  }

  /** Dictates if baad says the modifier is held; it was only tapped otherwise. */
  async modifierHeld(cx) {
    const phase = await holdPhase();
    if (phase === null) notify({ title: "Dictation is starting", body: "Hold the key again to dictate." });
    if (phase !== "down" || !this.agent) {
      this.state = "done";
      return closeOverlay(props()?.overlay);
    }
    this.handle.focus();
    this.follow(cx);
    this.held(cx);
  }

  /** What a short press types: macOS makes Option + Space a space. */
  short() {
    return this.key === "alt-space" ? "space" : this.key;
  }

  held(cx) {
    if (!this.agent) return this.pass(cx);
    this.state = "hold";
    this.last = Date.now() + 600; // the first repeat comes after the OS's delay
    this.id = `${Date.now()}`;
    setShared(HOLD, { id: this.id, target: this.target, modifier: Boolean(this.modifier), phase: "down" });
    if (!this.float) return void openOverlay({ mod: "baa-dictation", kind: "window", frame: "none", width: 1, height: 1 });
    const { width, height } = this.viewport;
    const zoom = settings().zoom ?? 1;
    const at = { x: (width - FLOAT.width * zoom) / 2, y: height - (FLOAT.height + FLOAT_BOTTOM) * zoom };
    openOverlay({ mod: "baa-dictation", props: { float: true }, kind: "window", at, ...FLOAT });
  }

  // The key, then every one typed until the terminal has them all; this keeps the keyboard
  // meanwhile, so a key typed during a paste waits its turn.
  pass(cx) {
    this.out.unshift(this.short());
    this.flush(cx);
  }

  flush(cx) {
    this.state = "passing";
    cx.spawn(async () => {
      try {
        while (this.out.length) {
          const next = this.out.shift();
          const text = typed(next);
          if (text === null) {
            const action = this.modifier && this.bindings?.[next.keystroke];
            if (!action || !runBinding(action)) run("terminal.send_key", { keys: named(next), terminal: this.target });
            continue;
          }
          let all = text;
          while (this.out.length && typed(this.out[0]) !== null) all += typed(this.out.shift());
          await paste(all);
        }
      } finally {
        this.leave();
      }
    });
  }

  release(phase) {
    if (this.state !== "hold" && this.state !== "finishing") return;
    if (!this.written()) setShared(HOLD, { ...shared(HOLD), phase });
    this.finish();
  }

  finish() {
    this.state = "finishing";
    this.until = Date.now() + FINISH_WAIT_MS;
  }

  /** baa-dictation put its final text in (or nothing). */
  written() {
    const h = shared(HOLD);
    return h?.id === this.id && h.phase === "done";
  }

  leave() {
    this.state = "done";
    if (this.target) run("pane.focus", { terminal: this.target });
    closeOverlay(props()?.overlay);
  }

  down(e, cx) {
    cx.stop_propagation();
    const key = e.key === "space" ? "space" : e;
    if (this.state === "pending") {
      if (e.key === this.base) return this.held(cx);
      this.out.push(key);
      return this.pass(cx);
    }
    if (this.state === "passing") return void this.out.push(key);
    if (this.state === "finishing") {
      if (e.key === "escape" && !this.out.length) return this.release("cancel");
      return void this.out.push(key);
    }
    if (this.state === "hold") {
      if (e.key === this.base) this.last = Date.now();
      else if (e.key === "escape") this.release("cancel");
      else if (this.modifier) {
        this.release("cancel");
        this.out.push(key);
      }
    }
  }

  modifiers(e) {
    if (this.state !== "hold" || !this.modifier) return;
    if (!e.modifiers[this.modifier]) this.release("up");
    else if (Object.values(e.modifiers).filter(Boolean).length > 1) this.release("cancel");
  }

  up(e, cx) {
    if (e.key !== this.base) return;
    if (this.state === "pending") this.pass(cx);
    else if (this.state === "hold") this.release("up");
  }

  render() {
    if (!this.handle) return div();
    return div().id("baa-space").size_full().track_focus(this.handle)
      .on_key_down((e, cx) => this.down(e, cx))
      .on_key_up((e, cx) => this.up(e, cx))
      .on_modifiers_changed((e) => this.modifiers(e));
  }
}

/** A key's name for terminal.send_key: the character Option made ("@" of a German Option + L), else the chord. */
function named(e) {
  if (typeof e === "string") return e;
  const m = e.modifiers ?? {};
  const made = m.alt && !m.control && !m.platform && e.key.length === 1 && PRINTABLE_ASCII.test(e.key_char ?? "");
  return made && e.key_char.toLowerCase() !== e.key ? e.key_char : e.keystroke;
}

/** Does what keys.json binds to a key in terminals, as this has the keyboard; false when the terminal gets the key. */
function runBinding(action) {
  if (typeof action === "object") return run(action.command, action.args ?? {}), true;
  const [, name, value] = /^([^:]*):?([^]*)$/.exec(action);
  if (name === "send") {
    // Herdr's own: a control character, or Escape then a letter (Option + ← is "\u001bb").
    const [, esc, c] = /^(\x1b?)([^])$/.exec(value) ?? [];
    if (c === undefined) return false;
    const key = c < " " ? `ctrl-${String.fromCharCode(c.charCodeAt(0) + 96)}` : c;
    return run("terminal.send_key", { keys: esc ? `alt-${key}` : key }), true;
  }
  const arg = commands().find((c) => c.name === name)?.args[0]?.name;
  if (name === "terminal" || (value && !arg)) return false;
  return run(name, value ? { [arg]: value } : {}), true;
}

/** Where baad's watch on the modifier is ("down", "up", "cancel"), or null when it had to be started. */
async function holdPhase() {
  const data = `${appHome()}/data/herdr-baa`;
  try {
    const st = JSON.parse(await readTextFile(`${data}/daemon.json`));
    const r = await fetch(`http://127.0.0.1:${st.port}/key`, { headers: { "x-token": st.token } });
    if (r.ok) return (await r.json()).phase ?? "up";
  } catch {}
  const baad = `${home()}/.local/share/herdr-baa/baad`;
  await exec("sh", ["-c", 'mkdir -p "$2"; nohup "$1" >>"$2/baad.out" 2>&1 </dev/null &', "sh", baad, data]);
  return null;
}

/** The text of a key Herdr can't send by name (é, ç, €…), else null. */
function typed(e) {
  if (typeof e === "string" || !e.key_char || PRINTABLE_ASCII.test(e.key_char)) return null;
  const m = e.modifiers ?? {};
  return m.control || m.platform ? null : e.key_char;
}

/** Into the focused terminal, through the clipboard, whose text comes back after. */
async function paste(text) {
  const copy = (t) => exec("sh", ["-c", 'printf %s "$1" | LC_ALL=en_US.UTF-8 pbcopy', "sh", t]);
  try {
    const old = await exec("sh", ["-c", "LC_ALL=en_US.UTF-8 pbpaste"]);
    await copy(text);
    run("terminal.paste", {});
    if (old.stdout) await copy(old.stdout);
  } catch {}
}
