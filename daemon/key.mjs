// The key held to dictate: keys.json's binding to baa-space in terminals, found by the mod it opens
// and not by the key, so nearly any key can have it. Only functions over keys.json's contents: baad.mjs
// reads and writes the file.

export const DEFAULT_KEY = "space";
const MOD = "baa-space";

/** Spelled as in keys.json, in the order Herdr spells a chord. */
const MODIFIERS = ["ctrl", "alt", "shift", "cmd", "fn"];
const ALIASES = { control: "ctrl", super: "cmd", win: "cmd", platform: "cmd", function: "fn" };
/** The modifiers that dictate held alone (hold.mjs watches them), with their CGEventFlags bit. */
export const FLAGS = { ctrl: 0x40000, alt: 0x80000, shift: 0x20000, fn: 0x800000 };

const NAMES = { ctrl: "Control", alt: "Option", cmd: "Command", up: "↑", down: "↓", left: "←", right: "→", pageup: "Page Up", pagedown: "Page Down" };
/** Held to repeat: as the dictation key they'd stop doing so. */
const REPEATS = new Set(["backspace", "delete", "up", "down", "left", "right"]);

/** `{mods, key}` of a keys.json chord ("ctrl-alt-space"), or null. A modifier alone ("alt") is the key. */
export function parse(chord) {
  let rest = String(chord ?? "").trim();
  const mods = new Set();
  for (;;) {
    const m = /^([a-z]+)-(?=.)/i.exec(rest);
    const name = m && (ALIASES[m[1].toLowerCase()] ?? m[1].toLowerCase());
    if (!MODIFIERS.includes(name)) break;
    mods.add(name);
    rest = rest.slice(m[0].length);
  }
  if (!rest || /\s/.test(rest)) return null;
  if (/^[A-Z]$/.test(rest)) mods.add("shift");
  const key = ALIASES[rest.toLowerCase()] ?? rest.toLowerCase();
  if (MODIFIERS.includes(key) && mods.size) return null;
  return { mods: MODIFIERS.filter((m) => mods.has(m)), key };
}

/** One spelling per chord, whatever the order or the names it was written with. */
export function normalize(chord) {
  const k = parse(chord);
  return k && [...k.mods, k.key].join("-");
}

/** `chord` when it's one modifier alone ("alt"), else null. */
export function modifier(chord) {
  const k = parse(chord);
  return k && k.key in FLAGS ? k.key : null;
}

/** "alt-space" as a person reads it: "Option + Space". */
export function label(chord) {
  const k = parse(chord);
  if (!k) return String(chord);
  return [...k.mods, k.key].map((p) => NAMES[p] ?? p[0].toUpperCase() + p.slice(1)).join(" + ");
}

const ours = (b) => (b?.command === "mod.open" && b?.args?.name === MOD) || b === `mod.open:${MOD}`;

/** The key bound to dictation in terminals, or null. */
export function bound(keys) {
  return Object.entries(keys?.terminal ?? {}).find(([, b]) => ours(b))?.[0] ?? null;
}

/** Why `chord` can't be the dictation key, or null when it can. */
export function refusal(chord, keys = {}) {
  const k = parse(chord);
  if (!k) return "Herdr can't bind that key";
  const name = label(chord);
  if (k.key === "escape") return "Escape cancels a dictation: pick another key";
  if (k.key === "enter") return "Enter sends: pick another key";
  // While Command is down, macOS doesn't tell an app that another key is released.
  if (k.key === "cmd" || k.mods.includes("cmd")) return "Command can't be held to dictate: macOS doesn't report the release";
  if (REPEATS.has(k.key)) return `${name} repeats while it's held: pick another key`;
  if ([...k.key].length === 1 && !k.mods.includes("ctrl")) return `${name} types a character: pick another key, or add Control`;
  for (const [section, bindings] of Object.entries(keys)) {
    if (section.startsWith("mod:")) continue;
    for (const [other, action] of Object.entries(bindings ?? {})) {
      if (normalize(other) !== normalize(chord) || ours(action) || action === "terminal") continue;
      return `${name} is already bound to ${JSON.stringify(action)} in keys.json (${section})`;
    }
  }
  return null;
}

/** `keys` with dictation on `chord` and no other key, or off with null. Throws when `chord` can't have it. */
export function bind(keys, chord) {
  const why = chord === null ? null : refusal(chord, keys);
  if (why) throw new Error(why);
  const terminal = Object.fromEntries(Object.entries(keys.terminal ?? {}).filter(([, b]) => !ours(b)));
  if (chord !== null) terminal[normalize(chord)] = { command: "mod.open", args: { name: MOD } };
  return { ...keys, terminal };
}
