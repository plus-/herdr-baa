#!/bin/sh
# Removes herdr-baa (also `install.sh --uninstall`). The dictation key's binding goes first, so terminals
# get their spaces even if the rest fails. By hand: delete the key bound to baa-space ("space") from
# the "terminal" section of ~/.config/herdr-app/keys.json. Whisper models and Piper voices stay: other
# tools may use them.
set -u
app="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
data="$app/data/herdr-baa"
lib="$HOME/.local/share/herdr-baa"
node=$(command -v node || true)
if [ -n "$node" ] && [ -f "$app/keys.json" ]; then
  "$node" -e '
    const fs = require("fs"), f = process.argv[1];
    const keys = JSON.parse(fs.readFileSync(f, "utf8"));
    const mine = Object.entries(keys.terminal ?? {}).filter(([, b]) => b?.args?.name === "baa-space" || b === "mod.open:baa-space");
    if (!mine.length) process.exit(0);
    for (const [key] of mine) delete keys.terminal[key];
    fs.writeFileSync(f + ".tmp", JSON.stringify(keys, null, 2) + "\n");
    fs.renameSync(f + ".tmp", f);
  ' "$app/keys.json" && echo "herdr-baa: dictation key unbound"
fi
if [ -f "$data/daemon.json" ] && [ -n "$node" ]; then
  pid=$("$node" -e 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).pid) } catch {}' "$data/daemon.json")
  [ -n "$pid" ] && kill "$pid" 2>/dev/null
fi
rm -rf "$app/mods/baa-space" "$app/mods/baa-dictation" "$app/mods/baa-panel" "$app/mods/baa-stop" "$app/mods/baa-replay" "$lib" "$data"
echo "herdr-baa: removed (models in ~/.local/share/whisper and voices in ~/.local/share/piper/voices kept)"
