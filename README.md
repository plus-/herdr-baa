# herdr-baa

Voice for every coding agent in [Herdr](https://herdr.dev): hold Space (or the key you pick) in an
agent's terminal to dictate, and have its answers read aloud as they come. It works with any CLI agent for dictation
(Claude Code, Pi, Codex…) and reads Claude Code and Pi answers. Everything runs on your
Mac: whisper.cpp for dictation, Piper for the voice.

![herdr-baa](preview.png)

## What it does

- **Hold Space to dictate.** In an agent's terminal, hold Space and speak: the words appear in the
  agent's input as you speak, and the agent's cursor grows and shrinks with your voice. Release to
  get the final text, or have it sent at once (`Send when Space is released`). A short press still
  types a space; Escape cancels. Whisper is given the project's words, so names come out right.
- **Or keep the input still.** `Voice: settings` → `Show the dictation in a float`: a small window shows the
  recording, its time, your voice and the last words, then `Transcribing…`; the input gets only the final
  text.
- **Or hold another key.** `Voice: settings` → `Change`, then press it: a function key, a chord
  (Control + Space), or Option, Control, Shift or Fn alone. Not Command (macOS doesn't report the release),
  Escape, Enter, a key that types a character or repeats, or one already bound in `keys.json`.
- **Answer a question by voice.** When the agent waits on a question with choices, hold Space and say
  one: its number ("deux", "option 2", "the second") or its label ("Vert"). Its key is pressed for you;
  anything else is dropped, with a notice. Nothing is typed into the question while you speak.
- **Read answers aloud.** For every agent, or only the ones you switch on: each answer is read as the
  agent writes it, rewritten for the ear first (code, tables and commands are summed up, not read).
  Sending a message stops the reading; dictating silences it until the next answer. When the agent
  waits for you, it says so: its question and the choices, or the permission it needs; answering
  stops it. Two agents never talk over each other: the second waits its turn and its name is said first.
- **Stop, or hear it again.** `Voice: stop reading` and `Voice: read the last answer again`, in the
  palette or on a key (below).
- **One place for it all.** `Voice: settings` in the command palette (⌘⇧P): dictation on or off,
  reading every agent or the ones you pick, the dictation model, the reading voice for each language,
  and what's missing, with its fix (also `~/.local/share/herdr-baa/baad --doctor`).

## Install

macOS, with [Herdr](https://herdr.dev) installed and started once:

```sh
curl -fsSL https://raw.githubusercontent.com/plus-/herdr-baa/main/install.sh | sh
```

No clone. It downloads the latest release, checks its SHA-256, and installs it in
`~/.local/share/herdr-baa`. Before anything else, it asks:

- to install what's missing with [Homebrew](https://brew.sh): `sox` and `whisper-cpp` for dictation,
  `node` (20 or newer) for the helper;
- to install [Piper](https://github.com/OHF-Voice/piper1-gpl) for reading aloud (`uv tool install piper-tts`);
- to download the dictation model (Large v3 Turbo, 574 MB) and a reading voice for your language
  and English (about 60 MB each), from Hugging Face, each file checked against its checksum.

Then it copies the mods into Herdr, checks the microphone (macOS asks for access the first time) and
binds Space in terminals (or the key you had picked). Every model and voice can also be picked later in
`Voice: settings`.

`--yes` answers yes to everything, `--no-models` skips the downloads, `--version 0.1.0` picks a
release. The rewrite for the ear uses the [Claude Code](https://claude.com/claude-code) CLI
(`claude -p`, Haiku); without it, answers are read as plain text.

From a clone, for development: `./install.sh` installs the clone.

## Update

`Voice: settings` shows when a new release is out: **Update** installs it. Or run the install line
again. The version before stays in `~/.local/share/herdr-baa`, and comes back if the new one fails to
install. Settings, models and voices are kept.

## Remove

```sh
curl -fsSL https://raw.githubusercontent.com/plus-/herdr-baa/main/install.sh | sh -s -- --uninstall
```

Models (`~/.local/share/whisper`) and voices (`~/.local/share/piper/voices`) stay. If Space ever stops
typing in terminals, turn dictation off in `Voice: settings`, or delete `"space"` (or your key) from
the `"terminal"` section of `~/.config/herdr-app/keys.json`.

## Settings

`~/.config/herdr-app/data/herdr-baa/settings.json`, all optional:

```json
{
  "dictation": { "model": "~/.local/share/whisper/ggml-large-v3-turbo-q5_0.bin", "language": "auto", "live": true, "float": false, "send": false, "vocabulary": ["Okarito", "SOS"] },
  "speech": { "auto": "picked", "rewrite": true, "model": "haiku", "lengthScale": 1.0, "engine": "piper" },
  "updates": { "check": true }
}
```

- `dictation.language`: `auto`, or a code such as `fr`. `live`: words appear as you speak (needs `whisper-server`).
  `float`: a small window shows the dictation, and the input gets only the final text (also in `Voice: settings`).
  `send`: releasing the key submits the dictated text, no Enter needed (also in `Voice: settings`).
  `vocabulary`: words whisper should know, on top of the ones it gets on its own: the project's name,
  branch and recent files, and the names and identifiers of the agent's conversation.
- `dictation.model`: the model's path; `Voice: settings` sets it. `answer`: a dictation naming one
  of a waiting question's choices presses its key (`false`: always typed).
- `speech.auto`: `all` reads every agent (switch one off in `Voice: settings`), `picked` only the
  ones switched on.
- `speech.rewrite`: rewrite answers for the ear with `claude -p`. `model`: the model it uses.
  `lengthScale`: Piper's speed (above 1 is slower). `engine`: `say` uses macOS's voices instead of Piper.
- `updates.check`: ask GitHub once a day whether a new release is out (`false`: never).

The dictation key is the one bound to `baa-space` in the `"terminal"` section of
`~/.config/herdr-app/keys.json`: `"f5": { "command": "mod.open", "args": { "name": "baa-space" } }`, or
`"alt"` for Option. After an edit by hand, the first press may still act as the key before.

Keys: to stop or replay from anywhere, bind them in `~/.config/herdr-app/keys.json`, for example
`"global": { "ctrl-alt-s": { "command": "mod.open", "args": { "name": "baa-stop" } }, "ctrl-alt-r": { "command": "mod.open", "args": { "name": "baa-replay" } } }`.

## How it works

- `baa-space` gets the dictation key in terminals and holds the keyboard for a moment: a short press
  passes the key (and those typed meanwhile) on, a hold in an agent's terminal starts a dictation.
- Herdr runs a binding on a modifier alone (Option…) only once it's released. So while one is your
  dictation key, `baad` keeps running and watches it with macOS's own `osascript`: which modifiers are
  down and how long ago the last key or click was, never which key. That takes no permission. Pressing
  another key meanwhile cancels, so Option still types its characters. After a restart of the Mac, the
  first press starts the helper.
- `baa-dictation` records through the helper and edits the agent's input with backspaces and pastes
  (through the clipboard, given back at the end). A dictation lasts up to 10 minutes: past that, a
  notification says so and only the first 10 minutes are inserted.
- `baa-panel` is `Voice: settings`; `baa-stop` and `baa-replay` are its two palette actions.
- `baad` (Node, on 127.0.0.1 with a token) records with sox, transcribes with whisper.cpp, follows the
  agents' session files (`~/.claude`, `~/.pi`) to read their answers, and speaks with Piper. It also
  downloads models and voices, and runs the update.
- Releases: a tag `vX.Y.Z` matching `VERSION` makes GitHub Actions publish `herdr-baa-X.Y.Z.tar.gz` and
  `SHA256SUMS` (`scripts/pack.sh`); `install.sh` installs one with `scripts/setup.sh`.

Privacy: audio and transcription stay on your Mac. With the rewrite on, each answer's text goes to
Claude through your own `claude` CLI, as your agent's answers already do. The helper goes online for three
things only: the models and voices you download (Hugging Face), the list of Piper voices (once a
week), and the update check (GitHub, once a day; nothing is sent but the request).

## License

MIT.
