// Watches a modifier held alone (Option, Control, Shift, Fn). Herdr runs a modifier's keys.json binding
// only once it's released, so nothing there says it's held: a child `osascript` asks macOS for the
// modifiers' state and how long ago the last key or click was (never which key), and says "down", then
// "up", or "cancel" when another key joins in. Reading these takes no permission. It runs only while
// the dictation key is a modifier.
import { spawn } from "node:child_process";
import { FLAGS } from "./key.mjs";

const HERDR = "dev.herdr.app";
const HOLD_SECONDS = 0.3;
const POLL_SECONDS = 0.04;
const RESTART_MS = 5_000;
const RESTART_MAX_MS = 5 * 60_000;

const SCRIPT = String.raw`
ObjC.import("AppKit");
ObjC.import("CoreGraphics");
ObjC.import("unistd");
function run(argv) {
  const [flag, hold, poll, parent] = argv.map(Number);
  const ALL = 0x20000 | 0x40000 | 0x80000 | 0x100000 | 0x800000;
  const [LEFT_DOWN, RIGHT_DOWN, KEY_DOWN, FLAGS_CHANGED, SCROLL] = [1, 3, 10, 12, 22];
  const say = (s) => $.NSFileHandle.fileHandleWithStandardOutput.writeData($(s + "\n").dataUsingEncoding($.NSUTF8StringEncoding));
  const ago = (type) => $.CGEventSourceSecondsSinceLastEventType(0, type);
  const front = () => ObjC.unwrap($.NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier) === argv[4];
  let state = "idle"; // idle | down | over (until the modifier is released)
  while ($.getppid() === parent) {
    // Not delay(): the frontmost app is only up to date when the run loop turns.
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(poll));
    const flags = Number($.CGEventSourceFlagsState(0)) & ALL;
    if (state === "idle") {
      if (flags !== flag) {
        if (flags & flag) state = "over";
        continue;
      }
      const since = ago(FLAGS_CHANGED);
      if ([KEY_DOWN, LEFT_DOWN, RIGHT_DOWN, SCROLL].some((t) => ago(t) <= since)) state = "over";
      else if (since >= hold) {
        state = front() ? "down" : "over";
        if (state === "down") say("down");
      }
    } else if (!(flags & flag)) {
      if (state === "down") say("up");
      state = "idle";
    } else if (state === "down" && (flags !== flag || [KEY_DOWN, LEFT_DOWN, RIGHT_DOWN].some((t) => ago(t) <= ago(FLAGS_CHANGED)))) {
      say("cancel");
      state = "over";
    }
  }
}
`;

export class HoldWatch {
  /** `onDown` runs once the modifier has been held; `phase` is then "down", until "up" or "cancel". */
  constructor({ onDown, log }) {
    Object.assign(this, { onDown, log, key: null, phase: null, proc: null, wait: RESTART_MS });
  }

  /** Watches `key` ("alt"…) from now on, or nothing with null. */
  watch(key) {
    if (key === this.key) return;
    this.stop();
    this.key = key;
    if (key) this.start();
  }

  start() {
    const args = [FLAGS[this.key], HOLD_SECONDS, POLL_SECONDS, process.pid, HERDR].map(String);
    const proc = (this.proc = spawn("osascript", ["-l", "JavaScript", "-e", SCRIPT, ...args], { stdio: ["ignore", "pipe", "pipe"] }));
    const started = Date.now();
    let rest = "";
    let stderr = "";
    proc.stderr.on("data", (b) => (stderr = `${stderr}${b}`.slice(-300)));
    proc.stdout.on("data", (b) => {
      const lines = `${rest}${b}`.split("\n");
      rest = lines.pop();
      if (this.proc !== proc) return;
      for (const line of lines) {
        this.phase = line;
        if (line === "down") this.onDown();
      }
    });
    proc.once("error", (e) => (stderr = e.message));
    proc.once("close", () => {
      if (this.proc !== proc) return;
      this.release();
      if (Date.now() - started > RESTART_MAX_MS) this.wait = RESTART_MS;
      this.log(`the watch on ${this.key} ended, starting it again in ${this.wait / 1000} s: ${stderr.trim()}`);
      this.retry = setTimeout(() => this.start(), this.wait);
      this.wait = Math.min(this.wait * 2, RESTART_MAX_MS);
    });
  }

  release() {
    this.proc = null;
    if (this.phase === "down") this.phase = "up";
  }

  stop() {
    clearTimeout(this.retry);
    const proc = this.proc;
    this.key = null;
    this.wait = RESTART_MS;
    this.release();
    proc?.kill("SIGTERM");
  }
}
