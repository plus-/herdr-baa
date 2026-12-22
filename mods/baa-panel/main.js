// baa-panel: the palette's "Voice: settings", all of herdr-baa in one place:
// - dictation: whether holding Space dictates (keys.json's Space binding in terminals, to baa-space),
//   and whether releasing it sends (settings.json's dictation.send);
// - reading: every agent's answers read aloud as they come, or only those of the agents switched on
//   (baad then follows the agent's session), with Stop and Read again;
// - checks: what herdr-baa needs that's missing, with the fix;
// - the dictation model: the installed ones and the ones to download (models.mjs), a click uses or
//   downloads one;
// - the Piper voices, by language: a click on an installed one makes it read its language from now on,
//   and it says so in its own voice (voices.json); the others download on a click;
// - herdr-baa's version, and an Update button when a newer release is out (update.mjs).

import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, appHome, checking, closeOverlay, exec, focused, hc, home, props, readTextFile, theme, writeTextFile } from "herdr";

const START_WAIT_MS = 4000;
const POLL_MS = 500;
const UPDATE_WAIT_MS = 10 * 60_000;
const DATA = () => `${appHome()}/data/herdr-baa`;
const KEYS = () => `${appHome()}/keys.json`;
const SETTINGS = () => `${DATA()}/settings.json`;
const OURS = (b) => b?.command === "mod.open" && b?.args?.name === "baa-space";
const BAAD = () => `${home()}/.local/share/herdr-baa/baad`;

export default class VoicePanel extends View {
  init(_props, cx) {
    this.list = null;
    this.error = null;
    this.terminal = null; // hc get --json of the focused terminal
    this.on = null; // auto-read there
    this.all = false; // every agent is read
    this.reading = {}; // address → read aloud
    this.checks = []; // GET /checks: what fails
    this.why = null; // why it can't be turned on there
    this.dictation = null; // Space bound to baa-space
    this.dictationWhy = null;
    this.send = null; // settings.json's dictation.send
    this.sendWhy = null;
    this.models = null; // GET /models
    this.available = null; // GET /speech/available
    this.downloads = {}; // key → {done, total, error}
    this.more = new Set(); // languages whose voices to download are shown
    this.update = null; // GET /update
    this.updating = null; // what the update says
    this.polling = false;
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        const keys = JSON.parse((await readTextFile(KEYS())) ?? "{}");
        this.dictation = OURS(keys.terminal?.space);
        this.send = JSON.parse((await readTextFile(SETTINGS())) ?? "{}").dictation?.send === true;
        this.baad = await connect(cx);
        const t = focused()?.terminal;
        if (t) {
          const got = await hc(["get", t, "--json"]);
          if (got.code === 0) this.terminal = JSON.parse(got.stdout);
        }
        await this.readState(this.terminal?.address ?? t);
        this.list = await call(this.baad, "GET", "/speech/voices");
        this.models = await call(this.baad, "GET", "/models");
        this.downloads = this.models.downloads;
      } catch (e) {
        this.error = message(e);
      }
      cx.notify();
      if (Object.keys(this.downloads).length) this.poll(cx);
      await this.refreshOthers(cx);
    });
  }

  async readState(address) {
    const st = await call(this.baad, "POST", "/speech/state", { address: address ?? "" });
    Object.assign(this, { on: address ? st.on : null, all: st.all, reading: st.terminals });
  }

  // What needs the network comes after the rest is shown: the voices to download, and the update check.
  async refreshOthers(cx) {
    try {
      this.checks = (await call(this.baad, "GET", "/checks")).checks.filter((c) => !c.ok);
    } catch {}
    cx.notify();
    try {
      this.available = await call(this.baad, "GET", "/speech/available");
    } catch (e) {
      this.available = { error: message(e), voices: [] };
    }
    cx.notify();
    try {
      this.update = await call(this.baad, "GET", "/update");
    } catch {}
    cx.notify();
  }

  download(key, cx) {
    cx.spawn(async (cx) => {
      try {
        this.downloads = (await call(this.baad, "POST", "/download", { key })).downloads;
      } catch (e) {
        this.downloads = { ...this.downloads, [key]: { done: 0, total: 0, error: message(e) } };
      }
      cx.notify();
      this.poll(cx);
    });
  }

  // Follows the downloads until none runs; the lists are read again as each ends.
  poll(cx) {
    if (this.polling) return;
    this.polling = true;
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          await cx.sleep(POLL_MS);
          const before = Object.keys(this.downloads).filter((k) => !this.downloads[k].error);
          this.downloads = (await call(this.baad, "GET", "/downloads")).downloads;
          if (before.some((k) => !this.downloads[k])) {
            this.models = await call(this.baad, "GET", "/models");
            this.list = await call(this.baad, "GET", "/speech/voices");
            this.available = await call(this.baad, "GET", "/speech/available");
          }
          cx.notify();
          if (!Object.values(this.downloads).some((d) => !d.error)) break;
        }
      } catch {}
      this.polling = false;
    });
  }

  useModel(id, cx) {
    cx.spawn(async (cx) => {
      try {
        this.models = await call(this.baad, "POST", "/models/use", { id });
      } catch (e) {
        this.error = message(e);
      }
      cx.notify();
    });
  }

  // The installer replaces the helper and these mods: done when install.json names the new version.
  runUpdate(cx) {
    const want = this.update?.latest;
    this.updating = `Updating to ${want}…`;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await call(this.baad, "POST", "/update/run");
        const end = Date.now() + UPDATE_WAIT_MS;
        while (Date.now() < end) {
          await cx.sleep(1000);
          const now = JSON.parse((await readTextFile(`${DATA()}/install.json`)) ?? "{}");
          if (now.version === want) {
            this.updating = `Updated to ${want}: reopen Voice settings to see what's new`;
            return cx.notify();
          }
        }
        this.updating = `The update didn't finish: see ${DATA()}/update.log`;
      } catch (e) {
        this.updating = `The update failed: ${message(e)}`;
      }
      cx.notify();
    });
  }

  toggle(cx) {
    if (!this.terminal) return;
    this.toggleAgent(this.terminal.address, cx);
  }

  // Reading aloud on or off for one agent's terminal.
  toggleAgent(address, cx) {
    cx.spawn(async (cx) => {
      try {
        const got = await hc(["get", address, "--json"]);
        if (got.code !== 0) throw new Error(`No terminal ${address}`);
        await call(this.baad, "POST", "/speech/auto", { terminal: JSON.parse(got.stdout) });
        await this.readState(this.terminal?.address);
        this.why = null;
      } catch (e) {
        this.why = message(e);
      }
      cx.notify();
    });
  }

  toggleAll(cx) {
    cx.spawn(async (cx) => {
      try {
        await call(this.baad, "POST", "/speech/all", { all: !this.all });
        await cx.sleep(1200); // baad finds the agents on its next look
        await this.readState(this.terminal?.address);
        this.why = null;
      } catch (e) {
        this.why = message(e);
      }
      cx.notify();
    });
  }

  // Stop reading, or read the last answer again.
  act(path, cx) {
    cx.spawn(async (cx) => {
      try {
        await call(this.baad, "POST", path, path === "/speech/replay" ? { address: this.terminal?.address } : undefined);
        this.why = null;
      } catch (e) {
        this.why = message(e);
      }
      cx.notify();
    });
  }

  pick(id, cx) {
    cx.spawn(async (cx) => {
      try {
        this.list = await call(this.baad, "POST", "/speech/voice", { id });
      } catch (e) {
        this.error = message(e);
      }
      cx.notify();
    });
  }

  // Adds or removes keys.json's Space binding in terminals; refuses when Space is bound to something else.
  toggleDictation(cx) {
    cx.spawn(async (cx) => {
      try {
        const before = await readTextFile(KEYS());
        const keys = before ? JSON.parse(before) : {};
        const term = (keys.terminal ??= {});
        const on = OURS(term.space);
        if (!on && term.space) throw new Error(`Space is already bound to ${JSON.stringify(term.space)} in keys.json`);
        if (on) delete term.space;
        else term.space = { command: "mod.open", args: { name: "baa-space" } };
        await writeTextFile(KEYS(), `${JSON.stringify(keys, null, 2)}\n`, before);
        this.dictation = !on;
        this.dictationWhy = null;
      } catch (e) {
        this.dictationWhy = message(e);
      }
      cx.notify();
    });
  }

  toggleSend(cx) {
    cx.spawn(async (cx) => {
      try {
        const before = await readTextFile(SETTINGS());
        const s = before ? JSON.parse(before) : {};
        const send = s.dictation?.send !== true;
        (s.dictation ??= {}).send = send;
        await writeTextFile(SETTINGS(), `${JSON.stringify(s, null, 2)}\n`, before);
        this.send = send;
        this.sendWhy = null;
      } catch (e) {
        this.sendWhy = message(e);
      }
      cx.notify();
    });
  }

  sections(t) {
    const name = this.terminal ? `${this.terminal.title || this.terminal.address} · ${this.terminal.address}` : "No terminal focused";
    return v_flex().gap(14).pb(12).border_b_1().border_color(t.input)
      .child(setting(t, "dictation", "Hold Space to dictate", "In every agent's terminal; a short press types a space",
        this.dictation === true, (cx) => this.toggleDictation(cx), this.dictationWhy))
      .child(setting(t, "send", "Send when Space is released", "The dictated text is submitted, no Enter needed",
        this.send === true, (cx) => this.toggleSend(cx), this.sendWhy))
      .child(setting(t, "all", "Read every agent's answers", "Else only the agents switched on below",
        this.all, (cx) => this.toggleAll(cx), null))
      .child(setting(t, "reading", "Read answers aloud here", name,
        this.on === true, this.terminal ? (cx) => this.toggle(cx) : null, this.why))
      .child(h_flex().gap(8)
        .child(button(t, "stop", "Stop reading", (cx) => this.act("/speech/stop", cx)))
        .child(button(t, "replay", "Read the last answer again", (cx) => this.act("/speech/replay", cx))));
  }

  agentList(t) {
    const rows = agents().map((a) => {
      const address = a.address.split("/").pop();
      const on = this.reading[address] === true;
      return h_flex().id(`a-${address}`).px(10).py(6).gap(8).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.input))
        .on_click((_e, cx) => this.toggleAgent(address, cx))
        .child(div().w(14).text_color(t.accent).child(on ? "✓" : ""))
        .child(v_flex().flex_1().gap(1)
          .child(div().child(`${a.space_name} · ${a.tab_name}`))
          .child(div().text_size(11).text_color(t.muted).child(`${a.app ?? "agent"} · ${a.title}`)))
        .child(div().text_size(11).text_color(on ? t.accent : t.muted).child(on ? "read aloud" : "quiet"));
    });
    return v_flex().gap(2).child(heading("Agents")).children(rows);
  }

  checkList(t) {
    return v_flex().gap(4).px(10).py(8).rounded(6).bg(t.input)
      .child(div().font_medium().text_color(t.blocked).child("Something needs fixing"))
      .children(this.checks.map((c) => div().text_size(12).child(`${c.name}: ${c.fix}`)));
  }

  render() {
    const t = theme();
    let body = v_flex().id("baa-panel").size_full().p(16).gap(12).bg(t.popover).text_color(t.foreground).text_size(13)
      .child(h_flex().justify_between().items_center()
        .child(div().font_medium().text_size(14).child("Voice settings"))
        .child(div().id("close").px(6).rounded(4).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.input))
          .on_click(() => closeOverlay(props()?.overlay)).child("Esc")));
    if (this.error) return body.child(div().text_color(t.blocked).child(this.error));
    if (!this.list || !this.models) return body.child(div().text_color(t.muted).child("Loading…"));
    body = body.when(Boolean(this.update?.available || this.updating), (e) => e.child(this.updateBanner(t)))
      .when(this.checks.length > 0, (e) => e.child(this.checkList(t)))
      .child(this.sections(t));
    return body
      .child(v_flex().id("lists").flex_1().gap(16).overflow_y_scroll()
        .child(this.agentList(t))
        .child(this.modelList(t))
        .child(this.voiceList(t)))
      .child(div().text_size(11).text_color(t.muted).child(versionLine(this.update)));
  }

  updateBanner(t) {
    const u = this.update;
    const row = h_flex().gap(10).items_center().px(10).py(8).rounded(6).bg(t.input)
      .child(div().flex_1().child(this.updating ?? `herdr-baa ${u.latest} is out (you have ${u.version})`));
    if (this.updating) return row;
    return row.child(button(t, "update", "Update", (cx) => this.runUpdate(cx)));
  }

  modelList(t) {
    const rows = this.models.models.map((m) => {
      const key = `whisper:${m.id}`;
      const job = this.downloads[key];
      const right = m.installed ? size(m.size) : job ? progress(job) : `Download · ${size(m.size)}`;
      return h_flex().id(`m-${m.id}`).px(10).py(6).gap(8).items_center().rounded(6).cursor_pointer()
        .when(m.chosen, (e) => e.bg(t.input)).hover((s) => s.bg(t.input))
        .on_click((_e, cx) => (m.installed ? this.useModel(m.id, cx) : !job || job.error ? this.download(key, cx) : null))
        .child(div().w(14).text_color(t.accent).child(m.chosen ? "✓" : ""))
        .child(v_flex().flex_1().gap(1)
          .child(div().child(m.recommended ? `${m.name} (recommended)` : m.name))
          .child(div().text_size(11).text_color(job?.error ? t.blocked : t.muted).child(job?.error ?? m.detail)))
        .child(div().text_size(11).text_color(m.installed ? t.muted : t.accent).child(right));
    });
    const none = !this.models.models.some((m) => m.installed);
    return v_flex().gap(2)
      .child(heading("Dictation model"))
      .when(none, (e) => e.child(div().text_size(12).text_color(t.blocked).pb(4).child("Dictation needs a model: download one.")))
      .children(rows);
  }

  voiceList(t) {
    const { voices, chosen, engine } = this.list;
    const head = heading("Reading voice");
    if (engine !== "piper") return v_flex().gap(4).child(head).child(div().text_color(t.muted).child("Reading uses macOS's say: set speech.voice in settings.json"));
    const extra = (this.available?.voices ?? []).filter((v) => !v.installed);
    const langs = [...new Set([...voices.map((v) => v.lang), ...extra.map((v) => v.lang)])];
    const groups = langs.map((lang) => {
      const mine = voices.filter((v) => v.lang === lang);
      const more = extra.filter((v) => v.lang === lang);
      const open = this.more.has(lang) || !mine.length;
      const label = mine[0]?.language ?? more[0]?.language ?? lang;
      return v_flex().gap(2)
        .child(div().text_size(11).text_color(t.muted).pb(2).child(label))
        .children(mine.map((v) => {
          const on = chosen[lang] === v.id;
          return h_flex().id(`v-${v.id}`).px(10).py(6).gap(8).items_center().rounded(6).cursor_pointer()
            .when(on, (e) => e.bg(t.input)).hover((s) => s.bg(t.input))
            .on_click((_e, cx) => this.pick(v.id, cx))
            .child(div().w(14).text_color(t.accent).child(on ? "✓" : ""))
            .child(div().flex_1().child(v.name))
            .child(div().text_size(11).text_color(t.muted).child(v.quality));
        }))
        .when(Boolean(more.length) && !open, (e) => e.child(div().id(`more-${lang}`).px(10).py(4).text_size(12).text_color(t.accent).cursor_pointer()
          .on_click((_e, cx) => (this.more.add(lang), cx.notify())).child(`More ${label} voices (${more.length})`)))
        .when(open, (e) => e.children(more.map((v) => {
          const key = `voice:${v.id}`;
          const job = this.downloads[key];
          return h_flex().id(`d-${v.id}`).px(10).py(6).gap(8).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.input))
            .on_click((_e, cx) => (!job || job.error ? this.download(key, cx) : null))
            .child(div().w(14))
            .child(div().flex_1().text_color(t.muted).child(`${v.name} · ${v.region}`))
            .child(div().text_size(11).text_color(job?.error ? t.blocked : t.accent).child(job?.error ? "Failed: retry" : job ? progress(job) : `Download · ${size(v.size)}`));
        })));
    });
    return v_flex().gap(4).child(head)
      .child(div().text_size(12).text_color(t.muted).child(voices.length ? "Click one to hear it: it reads its language from now on." : "Reading aloud needs a voice: download one."))
      .when(Boolean(this.available?.error), (e) => e.child(div().text_size(11).text_color(t.blocked).child(`Voices to download: ${this.available.error}`)))
      .children(groups);
  }
}

function heading(text) {
  return div().font_medium().pt(4).pb(2).child(text);
}

function button(t, id, label, onClick) {
  return div().id(id).px(10).py(4).rounded(6).bg(t.accent).text_color(t.popover).font_medium().cursor_pointer()
    .on_click((_e, cx) => onClick(cx)).child(label);
}

const size = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);
const progress = (job) => (job.error ? "Failed: retry" : job.total ? `${Math.floor((100 * job.done) / job.total)}%` : "Starting…");

function versionLine(u) {
  if (!u) return "herdr-baa";
  const v = `herdr-baa ${u.version ?? ""}`.trim();
  if (u.source === "dev") return `${v} · installed from a clone`;
  if (!u.checks) return `${v} · update check off`;
  return u.available ? `${v} · ${u.latest} available` : `${v} · up to date`;
}

async function call(v, method, path, body) {
  const r = await fetch(`http://127.0.0.1:${v.port}${path}`, {
    method,
    headers: { "x-token": v.token, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = await r.json();
  if (!r.ok) throw new Error(out?.error ?? `baad answered ${r.status}`);
  return out;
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

/** A setting's row: its title and what it applies to, ON or OFF in words, and a switch. */
function setting(t, id, title, detail, on, toggle, why) {
  const sw = h_flex().id(`${id}-switch`).w(40).h(22).p(2).rounded(11).cursor_pointer()
    .bg(on ? t.accent : t.input).when(on, (e) => e.justify_end())
    .on_click((_e, cx) => toggle?.(cx))
    .child(div().w(18).h(18).rounded(9).bg(t.popover).shadow_sm());
  const row = h_flex().gap(10).items_center()
    .child(v_flex().flex_1().gap(2)
      .child(div().font_medium().child(title))
      .child(div().text_size(11).text_color(t.muted).child(detail)))
    .child(div().text_size(11).font_medium().text_color(on ? t.accent : t.muted).child(on ? "ON" : "OFF"))
    .when(Boolean(toggle), (e) => e.child(sw));
  return v_flex().gap(4).child(row).when(Boolean(why), (e) => e.child(div().text_size(11).text_color(t.blocked).child(why)));
}

function message(e) {
  return String(e?.message ?? e).replace(/^Error: /, "");
}
