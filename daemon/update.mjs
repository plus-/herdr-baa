// Updates: which herdr-baa is installed (install.json, written by the installer), whether GitHub has a
// newer release (asked at most once a day, nothing sent but the request), and the update itself: the
// installer's one-liner, run detached, since it replaces this helper.
import { spawn } from "node:child_process";
import { openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const REPO = "plus-/herdr-baa";
/** HERDR_BAA_INSTALL_CMD: another installer, for a fork or a test. */
export const INSTALL_CMD = process.env.HERDR_BAA_INSTALL_CMD || `curl -fsSL https://raw.githubusercontent.com/${REPO}/main/install.sh | sh -s --`;
const CHECK_EVERY_MS = 24 * 3600_000;

export class Updates {
  /** `installed`: install.json; `cache`: where the last check is kept; `enabled`: () => boolean. */
  constructor({ installed, cache, logFile, enabled, log }) {
    Object.assign(this, { installed, cache, logFile, enabled, log });
    this.running = false;
  }

  current() {
    try {
      return JSON.parse(readFileSync(this.installed, "utf8"));
    } catch {
      return { version: null, source: "unknown" };
    }
  }

  /** {version, source, latest, available, running}; checks GitHub when the last check is a day old. */
  async state(force = false) {
    const cur = this.current();
    const out = { version: cur.version, source: cur.source, latest: null, available: false, running: this.running, checks: this.enabled() };
    if (cur.source !== "release" || !this.enabled()) return out;
    let last = {};
    try {
      last = JSON.parse(readFileSync(this.cache, "utf8"));
    } catch {}
    if (force || !last.at || Date.now() - last.at > CHECK_EVERY_MS) {
      try {
        last = { at: Date.now(), latest: await latest() };
        writeFileSync(`${this.cache}.tmp`, JSON.stringify(last));
        renameSync(`${this.cache}.tmp`, this.cache);
      } catch (e) {
        this.log(`update check: ${e.message}`);
      }
    }
    out.latest = last.latest ?? null;
    out.available = Boolean(out.latest && newer(out.latest, cur.version));
    return out;
  }

  /** Runs the installer for the latest release; it stops this helper, and the mods start the new one. */
  run() {
    if (this.running) return;
    this.running = true;
    const out = openSync(this.logFile, "a");
    // Herdr's PATH may lack Homebrew's and this node's folders, which the installer needs.
    const PATH = [dirname(process.execPath), join(homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH].join(":");
    // After this request's answer: the installer stops this helper.
    setTimeout(() => {
      const proc = spawn("sh", ["-c", `${INSTALL_CMD} --update`], { detached: true, stdio: ["ignore", out, out], env: { ...process.env, PATH } });
      proc.unref();
      this.log(`update: started (pid ${proc.pid}), see ${this.logFile}`);
    }, 300);
  }
}

async function latest() {
  const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { accept: "application/vnd.github+json", "user-agent": "herdr-baa" },
    signal: AbortSignal.timeout(10_000),
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
  return String((await r.json()).tag_name ?? "").replace(/^v/, "") || null;
}

/** Whether version `a` comes after `b` (x.y.z). */
export function newer(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b ?? "0").split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}
