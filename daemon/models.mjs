// What herdr-baa downloads on request: whisper.cpp models for dictation and Piper voices for reading,
// from Hugging Face at pinned revisions, each file checked (size, and SHA-256 or Piper's MD5) before
// it takes its place. One download per file at a time; progress for the panel.
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const WHISPER_REV = "5359861c739e955e79d9a303bcbc70fb988958b1";
const PIPER_REV = "496a42ec36e99a5b544de784a102fbbb35b9967d";
const WHISPER_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/${WHISPER_REV}`;
const PIPER_URL = `https://huggingface.co/rhasspy/piper-voices/resolve/${PIPER_REV}`;
const CATALOG_TTL_MS = 7 * 24 * 3600_000;

/** Dictation models, best first; `recommended` is the installer's default. */
export const WHISPER = [
  { id: "large-v3-turbo-q5_0", name: "Large v3 Turbo", detail: "Best for most: accurate, fast on Apple silicon", recommended: true,
    file: "ggml-large-v3-turbo-q5_0.bin", size: 574041195, sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2" },
  { id: "large-v3-turbo-q8_0", name: "Large v3 Turbo (q8)", detail: "A little more accurate, heavier",
    file: "ggml-large-v3-turbo-q8_0.bin", size: 874188075, sha256: "317eb69c11673c9de1e1f0d459b253999804ec71ac4c23c17ecf5fbe24e259a1" },
  { id: "small-q5_1", name: "Small", detail: "Lighter, for older Macs; more mistakes",
    file: "ggml-small-q5_1.bin", size: 190085487, sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb" },
  { id: "base-q5_1", name: "Base", detail: "Smallest and fastest; many mistakes",
    file: "ggml-base-q5_1.bin", size: 59707625, sha256: "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898" },
];

/** The voice offered first in a language, when it has one we like. */
const PREFERRED = { fr: "fr_FR-siwis-medium", en: "en_US-ryan-medium", de: "de_DE-thorsten-medium", es: "es_ES-davefx-medium", it: "it_IT-paola-medium" };

export class Models {
  /** `whisperDir`, `voicesDir`: where the files go; `cache`: where the voices' catalog is kept. */
  constructor({ whisperDir, voicesDir, cache, log }) {
    Object.assign(this, { whisperDir, voicesDir, cache, log });
    this.jobs = new Map(); // "whisper:<id>" | "voice:<id>" → {done, total, error}
  }

  /** Installed whisper models: the catalog's, then any other ggml-*.bin. */
  whisper(chosen) {
    const files = safeList(this.whisperDir).filter((f) => /^ggml-.*\.bin$/.test(f));
    const known = WHISPER.map((m) => ({ ...m, size: m.size, installed: files.includes(m.file), path: join(this.whisperDir, m.file) }));
    const other = files.filter((f) => !WHISPER.some((m) => m.file === f))
      .map((f) => ({ id: f, name: f.replace(/^ggml-|\.bin$/g, ""), detail: "Installed by hand", file: f, size: fileSize(join(this.whisperDir, f)), installed: true, path: join(this.whisperDir, f) }));
    return [...known, ...other].map((m) => ({ ...m, chosen: m.path === chosen, job: this.jobs.get(`whisper:${m.id}`) ?? null }));
  }

  /** The model dictation uses when settings name none: the first installed, best first. */
  defaultWhisper() {
    return this.whisper(null).find((m) => m.installed)?.path ?? "";
  }

  /** Piper's voices for `langs` (families such as "fr"), the preferred one first in each. */
  async voices(langs) {
    const all = await this.catalog();
    const want = new Set(langs);
    return Object.values(all)
      .filter((v) => want.has(v.language.family))
      .map((v) => ({ id: v.key, lang: v.language.family, language: v.language.name_native, region: v.language.country_english, name: v.name, quality: v.quality,
        size: Object.entries(v.files).filter(([f]) => f.endsWith(".onnx")).reduce((n, [, f]) => n + f.size_bytes, 0),
        installed: existsSync(join(this.voicesDir, `${v.key}.onnx.json`)), job: this.jobs.get(`voice:${v.key}`) ?? null }))
      .sort((a, b) => a.lang.localeCompare(b.lang) || (PREFERRED[b.lang] === b.id) - (PREFERRED[a.lang] === a.id) || rank(a.quality) - rank(b.quality) || a.id.localeCompare(b.id));
  }

  /** The voice the installer offers for `lang`. */
  async preferredVoice(lang) {
    return (await this.voices([lang])).find((v) => v.lang === lang)?.id ?? null;
  }

  async catalog() {
    try {
      if (Date.now() - statSync(this.cache).mtimeMs < CATALOG_TTL_MS) return JSON.parse(readFileSync(this.cache, "utf8"));
    } catch {}
    const r = await fetch(`${PIPER_URL}/voices.json`, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`Piper's voice list: Hugging Face answered ${r.status}`);
    const text = await r.text();
    JSON.parse(text);
    mkdirSync(join(this.cache, ".."), { recursive: true });
    writeFileSync(`${this.cache}.tmp`, text);
    renameSync(`${this.cache}.tmp`, this.cache);
    return JSON.parse(text);
  }

  /** Starts downloading `key` ("whisper:<id>" or "voice:<id>"); resolves when it's in place. */
  download(key) {
    if (this.jobs.get(key) && !this.jobs.get(key).error) return this.jobs.get(key).promise;
    const job = { done: 0, total: 0, error: null };
    job.promise = this.fetchAll(key, job).then(
      () => (this.jobs.delete(key), this.log(`downloaded ${key}`)),
      (e) => {
        job.error = String(e?.message ?? e);
        this.log(`download ${key}: ${job.error}`);
        throw e;
      },
    );
    job.promise.catch(() => {});
    this.jobs.set(key, job);
    return job.promise;
  }

  async fetchAll(key, job) {
    const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    let files;
    if (kind === "whisper") {
      const m = WHISPER.find((x) => x.id === id);
      if (!m) throw new Error(`No model ${id}`);
      files = [{ url: `${WHISPER_URL}/${m.file}`, to: join(this.whisperDir, m.file), size: m.size, sha256: m.sha256 }];
    } else if (kind === "voice") {
      const v = (await this.catalog())[id];
      if (!v) throw new Error(`No voice ${id}`);
      // The .onnx.json last: a voice counts as installed once its config is there.
      files = Object.entries(v.files).filter(([f]) => /\.onnx(\.json)?$/.test(f)).sort(([a], [b]) => a.length - b.length)
        .map(([f, d]) => ({ url: `${PIPER_URL}/${f}`, to: join(this.voicesDir, f.split("/").pop()), size: d.size_bytes, md5: d.md5_digest }));
    } else throw new Error(`Nothing to download for ${key}`);
    job.total = files.reduce((n, f) => n + f.size, 0);
    for (const f of files) await fetchFile(f, job);
  }

  progress() {
    return Object.fromEntries([...this.jobs].map(([k, j]) => [k, { done: j.done, total: j.total, error: j.error }]));
  }
}

async function fetchFile(f, job) {
  mkdirSync(join(f.to, ".."), { recursive: true });
  const tmp = `${f.to}.part`;
  const start = job.done;
  const r = await fetch(f.url, { redirect: "follow" });
  if (!r.ok || !r.body) throw new Error(`${f.url.split("/").pop()}: Hugging Face answered ${r.status}`);
  const hash = createHash(f.sha256 ? "sha256" : "md5");
  const counted = Readable.fromWeb(r.body).on("data", (b) => {
    hash.update(b);
    job.done += b.length;
  });
  try {
    await pipeline(counted, createWriteStream(tmp));
    const got = statSync(tmp).size;
    if (got !== f.size) throw new Error(`${f.to.split("/").pop()}: ${got} bytes, ${f.size} expected`);
    if (hash.digest("hex") !== (f.sha256 ?? f.md5)) throw new Error(`${f.to.split("/").pop()} doesn't match its checksum: not installed`);
    renameSync(tmp, f.to);
  } catch (e) {
    rmSync(tmp, { force: true });
    job.done = start;
    throw e;
  }
}

const rank = (q) => ["medium", "high", "low", "x_low"].indexOf(q);

function safeList(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function fileSize(p) {
  try {
    return statSync(p).size;
  } catch {
    return 0;
  }
}
