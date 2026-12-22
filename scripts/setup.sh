#!/bin/sh
# Installs this herdr-baa tree (a release unpacked by install.sh, or a clone) into the Herdr app:
# its dependencies (asked first), the helper in ~/.local/share/herdr-baa, the mods, a dictation model
# and reading voices (asked first), and the Space binding, last. Run by install.sh: see it for the
# flags. Each step is safe to run again.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
app="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
data="$app/data/herdr-baa"
base="$HOME/.local/share/herdr-baa"
version=$(cat "$root/VERSION")
source=dev yes= update= models=1
while [ $# -gt 0 ]; do
  case $1 in
    --source) source=$2; shift ;;
    --yes|-y) yes=1 ;;
    --update) update=1 ;;
    --no-models) models= ;;
    *) printf 'herdr-baa: unknown option %s\n' "$1" >&2; exit 2 ;;
  esac
  shift
done
say() { printf 'herdr-baa: %s\n' "$*"; }
die() { printf 'herdr-baa: %s\n' "$*" >&2; exit 1; }
tty() { (: </dev/tty) 2>/dev/null; }
# ask "question": yes with --yes, no in an update or without a terminal to ask on, else the answer (Enter is yes).
ask() {
  [ -n "$yes" ] && return 0
  [ -z "$update" ] && tty || return 1
  printf 'herdr-baa: %s [Y/n] ' "$1" >/dev/tty
  read -r a </dev/tty || return 1
  case $a in ""|y|Y|yes|o|O|oui) return 0 ;; *) return 1 ;; esac
}
brew=$(command -v brew || { [ -x /opt/homebrew/bin/brew ] && echo /opt/homebrew/bin/brew; } || { [ -x /usr/local/bin/brew ] && echo /usr/local/bin/brew; } || true)
[ -z "$brew" ] || PATH="$(dirname "$brew"):$PATH"
PATH="$HOME/.local/bin:$PATH"

# --- requirements ------------------------------------------------------------------------------
[ "$(uname)" = Darwin ] || die "macOS only for now (the paste goes through pbcopy)"
[ -d "$app" ] || die "no Herdr app home at $app: install Herdr (https://herdr.dev) and start it once"
herdr_app=$(command -v herdr-app || true)
for c in /Applications/Herdr.app/Contents/MacOS/Herdr "$HOME/Applications/Herdr.app/Contents/MacOS/Herdr"; do
  if [ -z "$herdr_app" ] && [ -x "$c" ]; then herdr_app=$c; fi
done
[ -n "$herdr_app" ] || die "the Herdr app isn't installed (https://herdr.dev)"
need=
command -v node >/dev/null 2>&1 || need="$need node"
command -v rec >/dev/null 2>&1 || need="$need sox"
command -v whisper-cli >/dev/null 2>&1 || need="$need whisper-cpp"
if [ -n "$need" ]; then
  [ -n "$brew" ] || die "needed:$need. Install Homebrew (https://brew.sh), or them, then run this again"
  ask "needed:$need. Install with Homebrew (brew install$need)?" || die "needed:$need: brew install$need, then run this again"
  "$brew" install $need || die "brew install$need failed"
fi
node=$(command -v node) || die "node not found"
"$node" -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)' || die "Node 20 or newer is needed ($("$node" --version))"

if ! command -v piper >/dev/null 2>&1; then
  if command -v uv >/dev/null 2>&1; then cmd="uv tool install piper-tts"
  elif [ -n "$brew" ]; then cmd="brew install uv && uv tool install piper-tts"
  else cmd=""; fi
  if [ -n "$cmd" ] && ask "reading aloud needs Piper. Install it ($cmd)?"; then
    sh -c "$cmd" || say "Piper not installed: reading aloud won't work until it is ($cmd)"
  else
    say "reading aloud needs Piper: ${cmd:-install uv (https://docs.astral.sh/uv), then uv tool install piper-tts}"
  fi
fi
command -v claude >/dev/null 2>&1 || [ -x "$HOME/.local/bin/claude" ] ||
  say "no claude CLI: answers are read as plain text, not rewritten for the ear (https://claude.com/claude-code)"

stop_helper() { # <daemon.json>
  [ -f "$1" ] || return 0
  pid=$("$node" -e 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).pid) } catch {}' "$1")
  [ -n "$pid" ] && kill "$pid" 2>/dev/null && say "stopped the running helper (pid $pid): the next use starts the new one"
  return 0
}

# --- herdr-voice, its earlier name: its helper stopped, its settings and voices kept ------------
old="$app/data/herdr-voice"
if [ -d "$old" ]; then
  [ -f "$app/keys.json" ] && "$node" -e '
    const fs = require("fs"), f = process.argv[1], keys = JSON.parse(fs.readFileSync(f, "utf8"));
    const b = keys.terminal?.space;
    if (!(b?.command === "mod.open" && b?.args?.name === "voice-space")) process.exit(0);
    delete keys.terminal.space;
    fs.writeFileSync(f + ".tmp", JSON.stringify(keys, null, 2) + "\n");
    fs.renameSync(f + ".tmp", f);
  ' "$app/keys.json"
  stop_helper "$old/daemon.json"
  if [ -d "$data" ]; then rm -rf "$old"; else mv "$old" "$data" && rm -f "$data/daemon.json"; fi
  [ -f "$data/keys.before-herdr-voice.json" ] && mv "$data/keys.before-herdr-voice.json" "$data/keys.before-herdr-baa.json"
  rm -rf "$HOME/.local/share/herdr-voice" "$app/mods/voice-space" "$app/mods/voice-dictation" "$app/mods/voice-panel"
  say "herdr-voice is now herdr-baa: its settings, voices and auto-read terminals are kept"
fi
mkdir -p "$data"

# --- the helper: $base/<version> (a release) or $base/dev (a clone), and current pointing at it ---
label=$version; [ "$source" = release ] || label=dev
dest="$base/$label"
mkdir -p "$base"
if [ "$root" != "$dest" ]; then
  rm -rf "$dest.new" && mkdir -p "$dest.new"
  cp -R "$root/daemon" "$root/mods" "$root/scripts" "$root/VERSION" "$root/keys.json" "$root/uninstall.sh" "$dest.new/"
  rm -rf "$dest" && mv "$dest.new" "$dest"
fi
ln -sfn "$label" "$base/current"
rm -f "$base"/*.mjs # the layout before releases
printf '#!/bin/sh\nexec "%s" "%s/current/daemon/baad.mjs" "$@"\n' "$node" "$base" > "$base/baad.new"
chmod +x "$base/baad.new" && mv "$base/baad.new" "$base/baad"
stop_helper "$data/daemon.json"

# --- the mods -----------------------------------------------------------------------------------
# All checked before any is replaced: a mod that doesn't load leaves the installed ones as they were.
mods="baa-space baa-dictation baa-panel baa-stop baa-replay"
mkdir -p "$app/mods"
for m in $mods; do
  rm -rf "$app/mods/$m.new" && cp -R "$root/mods/$m" "$app/mods/$m.new"
  "$herdr_app" check "$app/mods/$m.new" >/dev/null 2>&1 || { "$herdr_app" check "$app/mods/$m.new" || true; rm -rf "$app/mods/"*.new; die "mods/$m doesn't load"; }
done
for m in $mods; do rm -rf "$app/mods/$m" && mv "$app/mods/$m.new" "$app/mods/$m"; done
rm -rf "$app/mods/voice-pill" "$app/mods/voice-read" "$app/mods/voice-voices" "$app/mods/voice-toggle" # earlier versions' mods
say "mods: $(echo $mods | sed "s/ /, /g") (checked)"

# --- a dictation model and reading voices, asked once ---------------------------------------------
[ -z "$update" ] || models= # an update asks nothing
if [ -n "$models" ] && ! ls "$HOME"/.local/share/whisper/ggml-*.bin >/dev/null 2>&1; then
  rec=$("$base/baad" --recommended-model)
  if ask "download the dictation model ($rec, 574 MB, from Hugging Face)?"; then
    "$base/baad" --download "whisper:$rec" || say "the download failed: pick a model in Voice: settings"
  else
    say "no dictation model yet: pick one in Voice: settings (cmd-shift-p)"
  fi
fi
if [ -n "$models" ] && command -v piper >/dev/null 2>&1 && ! ls "$HOME"/.local/share/piper/voices/*.onnx.json >/dev/null 2>&1; then
  lang=$(printf '%s' "${LANG:-en}" | cut -c1-2)
  voices=$("$base/baad" --voice-for en || true)
  [ "$lang" = en ] || voices="$("$base/baad" --voice-for "$lang" || true) $voices"
  voices=$(echo $voices)
  if [ -n "$voices" ] && ask "download reading voices ($voices, about 60 MB each)?"; then
    for v in $voices; do "$base/baad" --download "voice:$v" || say "$v: the download failed"; done
  else
    say "no reading voice yet: pick some in Voice: settings"
  fi
fi

# --- auto-read ----------------------------------------------------------------------------------
# The helper follows the terminals auto-read was on in: it starts again now rather than at the next use.
if [ -s "$data/auto.json" ] && ! grep -q '"terminals":\[\]' "$data/auto.json"; then
  nohup "$base/baad" >>"$data/baad.out" 2>&1 </dev/null &
  say "auto-read: the helper is back, following its terminals"
fi

# --- the microphone (macOS asks for access the first time) ---------------------------------------
if [ -z "$update" ]; then
  if out=$("$base/baad" --selftest 2>&1); then
    case $out in
      *'"loudest":0}'*) say "the microphone records only silence: check System Settings → Privacy & Security → Microphone" ;;
      *) say "microphone: ok" ;;
    esac
  else
    say "microphone check failed: $out"
  fi
fi

# --- Space, last --------------------------------------------------------------------------------
[ -f "$data/keys.before-herdr-baa.json" ] || cp "$app/keys.json" "$data/keys.before-herdr-baa.json" 2>/dev/null || true
"$node" -e '
  const fs = require("fs"), f = process.argv[1];
  const keys = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {};
  const term = (keys.terminal ??= {});
  const ours = (b) => b?.command === "mod.open" && b?.args?.name === "baa-space";
  if (ours(term.space) || process.argv[2]) process.exit(0);
  if (term.space) { console.error("Space is already bound in keys.json: " + JSON.stringify(term.space)); process.exit(2); }
  term.space = { command: "mod.open", args: { name: "baa-space" } };
  fs.writeFileSync(f + ".tmp", JSON.stringify(keys, null, 2) + "\n");
  fs.renameSync(f + ".tmp", f);
' "$app/keys.json" "$update" || say "Space left as it was: turn dictation on in Voice: settings once it's free"

"$node" -e '
  const [f, version, source] = process.argv.slice(1);
  require("fs").writeFileSync(f, JSON.stringify({ version, source, installedAt: new Date().toISOString() }, null, 2) + "\n");
' "$data/install.json" "$version" "$source"
"$base/baad" --doctor | grep '^FIX' | sed 's/^FIX */  to fix: /' || true
say "herdr-baa $version ready: hold Space in an agent's terminal (Claude Code, Pi, Codex…) and speak; release to insert."
say "settings: \"Voice: settings\" in the palette (cmd-shift-p)"
