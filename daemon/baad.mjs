#!/usr/bin/env node
// herdr-baa's helper, over HTTP on 127.0.0.1 (a token in daemon.json): records the microphone with
// sox's `rec` and transcribes it with whisper.cpp for the baa-dictation mod (one recording at a time),
// and reads agents' answers aloud as they're written, in the terminals auto-read is on in (auto.mjs,
// speech.mjs, sessions.mjs), for the baa-panel mod.
// It also downloads dictation models and reading voices (models.mjs) and updates herdr-baa (update.mjs).
// `--selftest`: records one second and prints how loud it was (the installer's microphone check).
// `--download <whisper:id|voice:id>`, `--voice-for <lang>`: the installer's downloads.
// `--doctor`: what doesn't work, and how to fix it (also GET /checks, in the panel).
// `--bind-key`: the installer's binding of the dictation key in keys.json, when there's none.
// `--watches-key`: succeeds when that key is a modifier alone, which only works while this runs.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, watchFile, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as netServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { answerOf, promptFor } from "./answer.mjs";
import { AutoReader } from "./auto.mjs";
import { HoldWatch } from "./hold.mjs";
import { bind, bound, DEFAULT_KEY, label, modifier, normalize, refusal } from "./key.mjs";
import { Models, WHISPER } from "./models.mjs";
import { fromScreen } from "./screen.mjs";
import { chosenVoices, guessLang, listVoices, Speech } from "./speech.mjs";
import { Updates } from "./update.mjs";
import { vocabulary } from "./vocab.mjs";

const HOME = homedir();
const APP = process.env.HERDR_APP_HOME || join(HOME, ".config/herdr-app");
const DATA = join(APP, "data/herdr-baa");
const STATE = join(DATA, "daemon.json");
const SETTINGS = join(DATA, "settings.json");
const KEYS = join(APP, "keys.json");
const LOG = join(DATA, "baad.log");
/** The voice chosen per language, from the voice-voices mod. */
const VOICES = join(DATA, "voices.json");
const AUTO = join(DATA, "auto.json");
const WHISPER_DIR = join(HOME, ".local/share/whisper");
const VERSION = 1;

const MAX_RECORD_SECONDS = 600;
/** Past one whisper window, a longer text context makes whisper loop and drop sentences (64 tokens did). */
const LONG_SECONDS = 28;
const LONG_CONTEXT = 32;
const TRANSCRIBE_TIMEOUT_MS = 120_000;
const STOP_GRACE_MS = 3_000;
const EMPTY_WAV_BYTES = 44;
const PARTIAL_EVERY_MS = 400;
const PARTIAL_MIN_BYTES = EMPTY_WAV_BYTES + 32_000;
const SERVER_READY_MS = 30_000;
const SERVER_IDLE_MS = 5 * 60_000;
const DAEMON_IDLE_MS = 30 * 60_000;
const KEYS_EVERY_MS = 2_000;
const RATE = 16_000;
/** The mic's bands: center frequencies (Hz) of the equalizer, read on the last 64 ms. */
const BANDS = [180, 320, 550, 900, 1500, 2400, 3800];
const BAND_SAMPLES = 1024;
const FLOOR_DB = -62;
const CEIL_DB = -22;

const expand = (p) => (typeof p === "string" && p.startsWith("~/") ? join(HOME, p.slice(2)) : p);
const log = (line) => {
  try {
    appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`);
  } catch {}
};

function settings() {
  let s = {};
  try {
    s = JSON.parse(readFileSync(SETTINGS, "utf8"));
  } catch {}
  const d = s.dictation ?? {};
  return {
    updates: s.updates?.check !== false,
    rec: expand(d.rec ?? "rec"),
    whisper: expand(d.whisper ?? "whisper-cli"),
    server: d.live === false ? null : expand(d.server ?? "whisper-server"),
    model: expand(d.model ?? "") || models.defaultWhisper(),
    language: d.language ?? "auto",
    vocabulary: d.vocabulary ?? [],
    answer: d.answer !== false,
  };
}

/** The first of `paths` that exists, else the last (a bare name, for PATH). */
const found = (...paths) => paths.find((p) => p && existsSync(p)) ?? paths[paths.length - 1];

function speechSettings() {
  let s = {};
  try {
    s = JSON.parse(readFileSync(SETTINGS, "utf8"));
  } catch {}
  const r = s.speech ?? {};
  return {
    engine: r.engine === "say" ? "say" : "piper",
    auto: r.auto === "all" ? "all" : "picked",
    piper: expand(r.piper ?? found(join(HOME, ".local/bin/piper"), "piper")),
    voicesDir: expand(r.voicesDir ?? join(HOME, ".local/share/piper/voices")),
    voices: { ...(r.voices && typeof r.voices === "object" ? r.voices : {}), ...chosenFile() },
    lengthScale: typeof r.lengthScale === "number" ? r.lengthScale : null,
    voice: r.voice ?? null,
    rate: typeof r.rate === "number" ? r.rate : null,
    rewrite: r.rewrite !== false,
    model: r.model ?? "haiku",
    claude: expand(r.claude ?? found(join(HOME, ".local/bin/claude"), "/opt/homebrew/bin/claude", "claude")),
    player: r.player ?? "afplay",
    say: r.say ?? "say",
  };
}

function chosenFile() {
  try {
    const v = JSON.parse(readFileSync(VOICES, "utf8"));
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/** What a voice says when it's chosen, by language. */
const SAMPLES = {
  fr: "Bonjour, c'est la voix que tu as choisie pour lire les réponses en français.",
  en: "Hello, this is the voice you picked to read answers in English.",
};

function voices() {
  const s = speechSettings();
  const all = s.engine === "piper" ? listVoices(s.voicesDir) : [];
  return { engine: s.engine, voices: all, chosen: chosenVoices(all, s.voices) };
}

/** `id` reads its language from now on; it says so in its own voice. */
function choose(id) {
  const v = listVoices(speechSettings().voicesDir).find((x) => x.id === id);
  if (!v) throw new Error(`No voice ${id}`);
  const tmp = `${VOICES}.${process.pid}`;
  writeFileSync(tmp, JSON.stringify({ ...chosenFile(), [v.lang]: v.id }, null, 2) + "\n");
  renameSync(tmp, VOICES);
  speech.speak(SAMPLES[v.lang] ?? SAMPLES.en, { ...speechSettings(), rewrite: false }, v.id);
  return voices();
}

const speech = new Speech(join(DATA, "speech"), (line) => log(line));
const models = new Models({ whisperDir: WHISPER_DIR, voicesDir: speechSettings().voicesDir, cache: join(DATA, "piper-voices.json"), log });
const updates = new Updates({ installed: join(DATA, "install.json"), cache: join(DATA, "update.json"), logFile: join(DATA, "update.log"), enabled: () => settings().updates, log });

/** `path` is the dictation model from now on; the warm server reloads with it. */
function useModel(id) {
  const m = models.whisper(null).find((x) => x.id === id && x.installed);
  if (!m) throw new Error(`Model ${id} isn't installed`);
  let s = {};
  try {
    s = JSON.parse(readFileSync(SETTINGS, "utf8"));
  } catch {}
  (s.dictation ??= {}).model = m.path;
  writeFileSync(`${SETTINGS}.${process.pid}`, JSON.stringify(s, null, 2) + "\n");
  renameSync(`${SETTINGS}.${process.pid}`, SETTINGS);
  server?.close();
  return dictationModels();
}

function dictationModels() {
  return { models: models.whisper(settings().model), downloads: models.progress() };
}

/** The voices offered: English, the system's language and every language already installed. */
async function voiceChoices() {
  const s = speechSettings();
  const langs = new Set(["en", systemLang(), ...listVoices(s.voicesDir).map((v) => v.lang)]);
  return { voices: await models.voices([...langs]), downloads: models.progress() };
}

function systemLang() {
  return String(process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale || "en").slice(0, 2).toLowerCase();
}

/** Downloads `key`; once a first model or voice is in, it's the one used. */
function download(key) {
  void models.download(key).then(() => {
    if (key.startsWith("whisper:") && !readSettings().dictation?.model) useModel(key.slice(8));
  }, () => {});
  return { downloads: models.progress() };
}

function readSettings() {
  try {
    return JSON.parse(readFileSync(SETTINGS, "utf8"));
  } catch {
    return {};
  }
}
const HC = found(join(HOME, ".local/bin/hc"), "hc");
const HERDR_APP = found(join(HOME, ".local/bin/herdr-app"), "/Applications/Herdr.app/Contents/MacOS/Herdr", join(HOME, "Applications/Herdr.app/Contents/MacOS/Herdr"), "herdr-app");

// --- the dictation key ------------------------------------------------------------------------

function readKeys() {
  return existsSync(KEYS) ? JSON.parse(readFileSync(KEYS, "utf8")) : {};
}

/** The key dictation is on, or was on last. */
function keyState() {
  const on = bound(readKeys());
  const key = on ?? readSettings().dictation?.key ?? DEFAULT_KEY;
  return { on: Boolean(on), key, label: label(key), modifier: Boolean(modifier(key)), phase: hold.phase };
}

/** Puts dictation on `key` in keys.json (the last one without it, off with null), and remembers it. */
function setKey(key) {
  const keys = readKeys();
  const chosen = normalize(key ?? keyState().key) ?? DEFAULT_KEY;
  if (typeof key === "string" && refusal(key, keys)) throw new Error(refusal(key, keys));
  const next = bind(keys, key === null ? null : chosen);
  const s = readSettings();
  if (chosen !== (s.dictation?.key ?? DEFAULT_KEY)) {
    mkdirSync(DATA, { recursive: true, mode: 0o700 });
    (s.dictation ??= {}).key = chosen;
    writeFileSync(`${SETTINGS}.${process.pid}`, JSON.stringify(s, null, 2) + "\n");
    renameSync(`${SETTINGS}.${process.pid}`, SETTINGS);
  }
  writeFileSync(`${KEYS}.${process.pid}`, JSON.stringify(next, null, 2) + "\n");
  renameSync(`${KEYS}.${process.pid}`, KEYS);
  return keyState();
}

/** Watches the dictation key when it's a modifier alone. */
function watchKey() {
  try {
    hold.watch(modifier(bound(readKeys())));
  } catch (e) {
    log(`keys.json: ${e.message}`);
  }
}

/** Opens baa-space as its binding would, unless something else has the keyboard (or it's still open: that would close it). */
async function openSpace() {
  const app = (args) => new Promise((resolve) => execFile(HERDR_APP, args, { timeout: 5000 }, (err, out) => (err && log(`herdr-app ${args.join(" ")}: ${err.message}`), resolve(err ? null : out))));
  const status = await app(["status"]);
  if (!status || hold.phase !== "down") return;
  const busy = (JSON.parse(status).overlays ?? []).find((o) => /^(baa-|frame-|layout$|picker$|prompt$|confirm$|menu$|new-menu$|machine-add$|help$)/.test(o ?? ""));
  if (busy) return log(`hold: ${busy} is open, no dictation`);
  await app(["do", "mod.open", "--name", "baa-space"]);
}
const hold = new HoldWatch({ onDown: () => void openSpace().catch((e) => log(`hold: ${e.message}`)), log });

/** Reading every agent's answers (`all`), or only the terminals picked. */
function readAll(all) {
  const s = readSettings();
  (s.speech ??= {}).auto = all ? "all" : "picked";
  writeFileSync(`${SETTINGS}.${process.pid}`, JSON.stringify(s, null, 2) + "\n");
  renameSync(`${SETTINGS}.${process.pid}`, SETTINGS);
  auto.setAll(all);
  return { all };
}

function hcRun(args) {
  return new Promise((resolve) => execFile(HC, args, { timeout: 5000 }, (err, out) => resolve(err ? null : out)));
}

/** The question terminal `address` waits on, when its agent waits for one (screen.mjs). */
async function question(address) {
  if (!address) return null;
  const t = await hcRun(["get", address, "--json"]).then((o) => (o ? JSON.parse(o) : null), () => null);
  if (t?.status?.state !== "blocked") return null;
  const seen = fromScreen((await hcRun(["read", address])) ?? "");
  return seen?.choices?.length ? seen : null;
}

/** What herdr-baa needs, each {name, ok, detail, fix}. */
async function checks() {
  const s = settings();
  const r = speechSettings();
  const runs = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 5000 }, (err) => resolve(!err || err.code !== "ENOENT")));
  const out = [];
  const add = (name, ok, detail, fix) => out.push({ name, ok: Boolean(ok), detail, ...(ok ? {} : { fix }) });
  add("Recorder", await runs(s.rec, ["--version"]), s.rec, "brew install sox");
  add("Transcriber", await runs(s.whisper, ["--help"]), s.whisper, "brew install whisper-cpp");
  add("Dictation model", s.model && existsSync(s.model), s.model || "none", "Download one in Voice: settings");
  if (r.engine === "piper") {
    add("Piper", await runs(r.piper, ["--help"]), r.piper, "uv tool install piper-tts");
    add("Reading voice", listVoices(r.voicesDir).length > 0, r.voicesDir, "Download one in Voice: settings");
  }
  if (r.rewrite) add("Claude Code (rewrites answers for the ear)", await runs(r.claude, ["--version"]), r.claude, "Install Claude Code, or set speech.rewrite to false");
  add("herdr-core (hc)", await runs(HC, ["--version"]), HC, "Install herdr-core");
  try {
    const key = keyState();
    add("Dictation key", key.on, key.on ? key.label : "not bound", "Turn it on in Voice: settings");
  } catch (e) {
    add("Dictation key", false, e.message, "Fix keys.json");
  }
  const last = speech.peek();
  if (last.error) add("Last reading", false, last.error, "See baad.log");
  return out;
}
const auto = new AutoReader({ speech, settings: speechSettings, log, file: AUTO, hc: HC });

// --- recording ------------------------------------------------------------------------------

let current = null; // {proc, dir, wav, exited, stderr, partial, timer}
let server = null;

/** `terminal`: where the words go, for the vocabulary whisper is given. */
function startRecording(terminal) {
  const s = settings();
  cancelRecording();
  mkdirSync(DATA, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(DATA, "rec-"));
  const wav = join(dir, "in.wav");
  const proc = spawn(s.rec, ["-q", "-c", "1", "-r", String(RATE), "-b", "16", wav, "--buffer", "1024", "trim", "0", String(MAX_RECORD_SECONDS)], { stdio: ["ignore", "ignore", "pipe"] });
  const stderr = [];
  proc.stderr.on("data", (b) => stderr.push(b.toString("utf8")));
  const exited = new Promise((resolve) => proc.once("close", resolve));
  const rec = { proc, dir, wav, exited, stderr, partial: "", vocab: "" };
  current = rec;
  void vocabulary(HC, terminal, s.vocabulary).then((v) => (rec.question ? null : (rec.vocab = v)));
  return new Promise((resolve, reject) => {
    proc.once("spawn", () => {
      if (s.server) {
        server ??= new WhisperServer(s);
        server.touch();
        follow(rec, server);
      }
      resolve({ live: Boolean(s.server) });
    });
    proc.once("error", (e) => {
      drop(rec);
      reject(new Error(e.code === "ENOENT" ? `Dictation needs sox's rec (${s.rec} not found)` : `rec: ${e.message}`));
    });
  });
}

function follow(rec, srv) {
  let heard = 0;
  const tick = async () => {
    const n = size(rec.wav);
    if (srv.ready && n >= PARTIAL_MIN_BYTES && n > heard) {
      heard = n;
      try {
        const text = clean(await srv.transcribe(sofar(rec.wav), rec.vocab));
        if (current === rec) rec.partial = text;
      } catch {}
    }
    if (current === rec) rec.timer = setTimeout(tick, PARTIAL_EVERY_MS);
  };
  rec.timer = setTimeout(tick, PARTIAL_EVERY_MS);
}

async function stopRecording() {
  const rec = current;
  if (!rec) throw new Error("Not recording");
  current = null;
  const s = settings();
  try {
    await ended(rec);
    if (size(rec.wav) <= EMPTY_WAV_BYTES) throw new Error(`Nothing was recorded${lastLine(rec.stderr.join("")) ? ` (${lastLine(rec.stderr.join(""))})` : ""}`);
    const srv = server?.ready ? server : null;
    const out = srv ? await srv.transcribe(readFileSync(rec.wav), rec.vocab).catch(() => transcribe(s, rec.wav, rec.vocab)) : await transcribe(s, rec.wav, rec.vocab);
    srv?.touch();
    return clean(out);
  } finally {
    rmSync(rec.dir, { recursive: true, force: true });
  }
}

function cancelRecording() {
  const rec = current;
  current = null;
  if (rec) drop(rec);
}

function drop(rec) {
  clearTimeout(rec.timer);
  if (rec.proc.exitCode === null && rec.proc.signalCode === null) rec.proc.kill("SIGTERM");
  rmSync(rec.dir, { recursive: true, force: true });
  if (current === rec) current = null;
}

/** SIGINT lets sox write the WAV header; SIGTERM if it hasn't exited after a grace. */
async function ended(rec) {
  clearTimeout(rec.timer);
  if (rec.proc.exitCode !== null || rec.proc.signalCode !== null) return rec.exited;
  rec.proc.kill("SIGINT");
  const late = setTimeout(() => rec.proc.kill("SIGTERM"), STOP_GRACE_MS);
  await rec.exited;
  clearTimeout(late);
}

function transcribe(s, wav, vocab) {
  const args = ["-m", s.model, "-f", wav, "-l", s.language, "-nt", "-np"];
  if (vocab) args.push("--prompt", vocab, "--carry-initial-prompt");
  if (long(size(wav))) args.push("-mc", String(LONG_CONTEXT));
  return new Promise((resolve, reject) => {
    execFile(s.whisper, args, { timeout: TRANSCRIBE_TIMEOUT_MS, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      if (err.code === "ENOENT") return reject(new Error(`Dictation needs whisper.cpp's whisper-cli (${s.whisper} not found)`));
      if (err.killed) return reject(new Error(`The transcription took over ${TRANSCRIBE_TIMEOUT_MS / 1000} s`));
      reject(new Error(lastLine(stderr) || err.message));
    });
  });
}

/** whisper.cpp's server: the model stays loaded between dictations, and transcribes the recording so far. */
class WhisperServer {
  constructor(s) {
    this.ready = false;
    this.language = s.language;
    this.url = freePort().then((port) => {
      const proc = (this.proc = spawn(s.server, ["-m", s.model, "-l", s.language, "--host", "127.0.0.1", "--port", String(port)], { stdio: "ignore" }));
      proc.once("error", () => this.close());
      proc.once("close", () => {
        this.ready = false;
        if (server === this) server = null;
      });
      return waitReady(`http://127.0.0.1:${port}`, proc).then((url) => ((this.ready = true), url));
    });
    this.url.catch(() => this.close());
  }

  touch() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.close(), SERVER_IDLE_MS);
  }

  async transcribe(wav, vocab) {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "in.wav");
    form.append("response_format", "text");
    form.append("language", this.language);
    if (vocab) form.append("prompt", vocab), form.append("carry_initial_prompt", "true");
    if (long(wav.length)) form.append("max_context", String(LONG_CONTEXT));
    const res = await fetch(`${await this.url}/inference`, { method: "POST", body: form, signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`whisper-server answered ${res.status}`);
    return res.text();
  }

  close() {
    clearTimeout(this.idle);
    this.ready = false;
    if (server === this) server = null;
    if (this.proc && this.proc.exitCode === null && this.proc.signalCode === null) this.proc.kill("SIGTERM");
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = netServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitReady(url, proc) {
  const end = Date.now() + SERVER_READY_MS;
  while (Date.now() < end && proc.exitCode === null && proc.signalCode === null) {
    if (await fetch(url, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false)) return url;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("whisper-server didn't start");
}

const long = (bytes) => bytes - EMPTY_WAV_BYTES > LONG_SECONDS * RATE * 2;

/** The WAV `rec` is still writing, its sizes set to what it holds now (sox fills them in at the end). */
function sofar(wav) {
  const b = readFileSync(wav);
  const data = b.length - EMPTY_WAV_BYTES;
  if (b.toString("ascii", 36, 40) !== "data" || data <= 0) return b;
  const even = data - (data % 2);
  const out = b.subarray(0, EMPTY_WAV_BYTES + even);
  out.writeUInt32LE(36 + even, 4);
  out.writeUInt32LE(even, 40);
  return out;
}

/** The last samples of the recording, as numbers from -1 to 1. */
function tail(wav, count) {
  let fd;
  try {
    fd = openSync(wav, "r");
    const n = statSync(wav).size - EMPTY_WAV_BYTES;
    const len = Math.min(count * 2, n - (n % 2));
    if (len <= 0) return null;
    const b = Buffer.alloc(len);
    readSync(fd, b, 0, len, EMPTY_WAV_BYTES + n - (n % 2) - len);
    const out = new Float32Array(len / 2);
    for (let i = 0; i < out.length; i++) out[i] = b.readInt16LE(i * 2) / 32768;
    return out;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const norm = (db) => Math.max(0, Math.min(1, (db - FLOOR_DB) / (CEIL_DB - FLOOR_DB)));

/** How loud the mic is now (0 to 1) and in each band (Goertzel), for the equalizer. */
function meter(samples) {
  if (!samples) return { level: 0, bands: BANDS.map(() => 0) };
  let sum = 0;
  for (const v of samples) sum += v * v;
  const level = norm(20 * Math.log10(Math.sqrt(sum / samples.length) || 1e-9));
  const bands = BANDS.map((f) => {
    const c = 2 * Math.cos((2 * Math.PI * f) / RATE);
    let s1 = 0, s2 = 0;
    for (const v of samples) {
      const s0 = v + c * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    const power = s1 * s1 + s2 * s2 - c * s1 * s2;
    const amp = (2 * Math.sqrt(Math.max(power, 0))) / samples.length;
    return Math.round(norm(20 * Math.log10(amp || 1e-9)) * 100) / 100;
  });
  return { level: Math.round(level * 100) / 100, bands };
}

function size(path) {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

const lastLine = (s) => s.trim().split("\n").pop()?.trim().slice(0, 200) ?? "";

/** whisper.cpp's markers for silence and noise, and what it makes up on a near-silent clip. */
/** Sounds whisper describes rather than words: [Music], (applause), *sigh*, ♪. */
const MARKERS = /\[[^\]]{0,40}\]|\([^)]{0,40}\)|\*[^*]{1,40}\*|[♪♫]+/g;
const MADE_UP = /^(you\.?|merci\.?|sous-titr.*|thank you\.?|thanks for watching.*|\.+)$/i;

function clean(out) {
  const text = out.replace(MARKERS, "").replace(/\s+/g, " ").trim();
  return MADE_UP.test(text) ? "" : text;
}

// --- the HTTP side ----------------------------------------------------------------------------

async function selftest() {
  await startRecording();
  let loudest = 0;
  const end = Date.now() + 1200;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 100));
    loudest = Math.max(loudest, meter(tail(current.wav, BAND_SAMPLES)).level);
  }
  const bytes = size(current.wav);
  cancelRecording();
  server?.close();
  console.log(JSON.stringify({ bytes, loudest }));
}

async function alive() {
  try {
    const st = JSON.parse(readFileSync(STATE, "utf8"));
    const r = await fetch(`http://127.0.0.1:${st.port}/health`, { headers: { "x-token": st.token }, signal: AbortSignal.timeout(500) });
    return r.ok;
  } catch {
    return false;
  }
}

async function serve() {
  if (await alive()) return log("another baad already answers: exiting");
  mkdirSync(DATA, { recursive: true, mode: 0o700 });
  const token = randomBytes(24).toString("hex");
  let idle;
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => shutdown("idle"), DAEMON_IDLE_MS);
  };
  const routes = {
    "GET /health": async () => ({ ok: true, version: VERSION, pid: process.pid }),
    "POST /dictation/start": async (body) => {
      const s = settings();
      if (!s.model || !existsSync(s.model)) throw new Error("No dictation model yet: download one in Voice: settings");
      speech.silence();
      const started = await startRecording(body?.terminal);
      const seen = s.answer ? await question(body?.terminal) : null;
      log(`dictation: ${body?.terminal} ${seen ? `waits on "${seen.question}": ${seen.choices.join(", ")}` : "no question"}`);
      // A one-word answer is easy to mishear: whisper is told the words to expect.
      if (current && seen) Object.assign(current, { question: seen, vocab: promptFor(seen, guessLang(seen.question)) });
      return { ...started, question: Boolean(seen) };
    },
    "GET /key": async () => keyState(),
    "POST /key": async (body) => {
      const state = setKey(body?.key);
      watchKey();
      return state;
    },
    "GET /dictation/peek": async () => ({ hold: hold.phase, ...meter(current ? tail(current.wav, BAND_SAMPLES) : null), text: current?.partial ?? "", recording: Boolean(current), full: current ? current.proc.exitCode !== null || current.proc.signalCode !== null : false }),
    "POST /dictation/stop": async () => {
      const seen = current?.question;
      const text = await stopRecording();
      const answer = answerOf(text, seen);
      if (seen) log(`dictation: heard "${text}"${answer ? `, pressed ${answer}` : ", typed"}`);
      return answer ? { text, answer } : { text };
    },
    "POST /dictation/cancel": async () => (cancelRecording(), {}),
    "POST /speech/auto": async (body) => ({ on: auto.toggle(body?.terminal) }),
    "POST /speech/state": async (body) => ({ on: auto.on.has(String(body?.address ?? "")), all: auto.all, terminals: auto.states() }),
    "POST /speech/all": async (body) => readAll(body?.all === true),
    "GET /speech/peek": async () => speech.peek(),
    "POST /speech/stop": async () => (speech.silence(), {}),
    "POST /speech/replay": async (body) => (auto.replay(body?.address ? String(body.address) : null), {}),
    "GET /checks": async () => ({ checks: await checks() }),
    "GET /speech/voices": async () => voices(),
    "POST /speech/voice": async (body) => choose(String(body?.id ?? "")),
    "GET /models": async () => dictationModels(),
    "POST /models/use": async (body) => useModel(String(body?.id ?? "")),
    "POST /download": async (body) => download(String(body?.key ?? "")),
    "GET /downloads": async () => ({ downloads: models.progress() }),
    "GET /speech/available": async () => voiceChoices(),
    "GET /update": async () => updates.state(),
    "POST /update/check": async () => updates.state(true),
    "POST /update/run": async () => (updates.run(), updates.state()),
    "POST /log": async (body) => (log(`mod: ${String(body?.line ?? "").slice(0, 500)}`), {}),
  };
  const http = createServer(async (req, res) => {
    const reply = (status, obj) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    if (req.headers["x-token"] !== token) return reply(403, { error: "bad token" });
    const route = routes[`${req.method} ${req.url}`];
    if (!route) return reply(404, { error: "no such route" });
    touch();
    let raw = "";
    for await (const chunk of req) raw += chunk;
    try {
      reply(200, await route(raw ? JSON.parse(raw) : null));
    } catch (e) {
      reply(500, { error: String(e?.message ?? e) });
    }
  });
  http.listen(0, "127.0.0.1", () => {
    const tmp = `${STATE}.${process.pid}`;
    writeFileSync(tmp, JSON.stringify({ port: http.address().port, token, pid: process.pid, version: VERSION }), { mode: 0o600 });
    renameSync(tmp, STATE);
    log(`listening on ${http.address().port} (pid ${process.pid})`);
    touch();
    auto.start();
    watchKey();
    watchFile(KEYS, { interval: KEYS_EVERY_MS }, watchKey);
    setInterval(() => (auto.active || hold.key) && touch(), 60_000).unref();
    const s = settings();
    if (s.server && s.model && existsSync(s.model)) (server ??= new WhisperServer(s)).touch();
  });
  const shutdown = (why) => {
    log(`exiting: ${why}`);
    cancelRecording();
    hold.stop();
    speech.stop();
    server?.close();
    try {
      if (JSON.parse(readFileSync(STATE, "utf8")).pid === process.pid) rmSync(STATE, { force: true });
    } catch {}
    process.exit(0);
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

/** The installer's download: progress on stderr, a failure as the exit code. */
async function cliDownload(key) {
  const job = models.download(key);
  const tick = setInterval(() => {
    const p = models.progress()[key];
    if (p?.total) process.stderr.write(`\r  ${key.split(":")[1]}: ${Math.floor((100 * p.done) / p.total)}% of ${Math.round(p.total / 1e6)} MB `);
  }, 500);
  try {
    await job;
    process.stderr.write("\n");
  } finally {
    clearInterval(tick);
  }
}

const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] ?? "" : null);
const fail = (e) => (console.error(String(e?.message ?? e)), process.exit(1));
if (process.argv.includes("--selftest")) selftest().catch(fail);
else if (arg("--download") !== null) cliDownload(arg("--download")).catch(fail);
else if (arg("--voice-for") !== null) models.preferredVoice(arg("--voice-for")).then((v) => console.log(v ?? ""), fail);
else if (process.argv.includes("--doctor")) checks().then((all) => {
  for (const c of all) console.log(`${c.ok ? "ok  " : "FIX "} ${c.name}: ${c.ok ? c.detail : `${c.detail} → ${c.fix}`}`);
  process.exit(all.every((c) => c.ok) ? 0 : 1);
}, fail);
else if (process.argv.includes("--bind-key")) {
  try {
    console.log((bound(readKeys()) ? keyState() : setKey()).label);
  } catch (e) {
    fail(e);
  }
} else if (process.argv.includes("--watches-key")) process.exit(modifier(bound(readKeys())) ? 0 : 1);
else if (process.argv.includes("--recommended-model")) console.log(WHISPER.find((m) => m.recommended).id);
else serve();
