# herdr-baa

Voice for coding agents in Herdr's terminals. Hold Space (or another key) in an agent's terminal and
speak: your words appear in the agent's own input as you speak, and the agent's cursor grows and
shrinks with your voice; release and the final text stays there, not sent. Turn reading on in a terminal and each answer the
agent writes is read aloud as it comes, in a natural voice. One palette command, `Voice: settings`,
holds it all.

![herdr-baa](preview.png)

## Install it (for agents)

Don't copy `mods/` alone: herdr-baa needs its helper, sox, whisper.cpp, Piper and a model, which
the installer sets up. It can't ask its questions through an agent's tool, so ask first: tell the
person it installs what's missing with Homebrew (sox, whisper-cpp, node) and Piper with uv, runs a
local helper, and downloads a 574 MB dictation model and two reading voices from Hugging Face. With
their OK:

```sh
curl -fsSL https://raw.githubusercontent.com/plus-/herdr-baa/main/install.sh | sh -s -- --yes
```

Without it, `--no-models` installs no model or voice (they pick them in `Voice: settings`), and
without `--yes` nothing missing gets installed: the installer stops and says what to install.

It updates the same way, or from `Voice: settings` (Update).

## What you see

- **Nothing new on screen while you work.** The mods have no pane of their own (`"place": "none"`).
- **Dictating**, in the agent's input line: the words heard so far, then the agent's cursor, standing
  on a block character (`▆ ▅ ▄ ▃ ▂ ▁` or a space). The cursor draws it inverted, so it reads as a
  cursor shortened from the bottom: a thin band at the top in silence, a full block on a loud voice.
- **Dictating with `dictation.float` on**, nothing in the input but the final text, and a 480×40 window in
  the theme's `popover` color, centered 120px above the window's bottom: a `blocked` dot, `Recording 0:12`,
  seven `accent` bars for the voice, then the end of the words heard, on one line (12px muted). After the
  release, three dots lit in turn and `Transcribing…`, until the text is in.
- **Voice: settings**, a 440×720 dialog in the theme's `popover` color, 16px padding, 13px text:
  - a title row: `Voice settings`, and `Esc` (muted, clickable) on the right;
  - two setting rows, each with a medium title, an 11px muted detail line, `ON` (accent) or `OFF`
    (muted) in words, and a 40×22 switch (accent track when on, `input` when off, an 18px round knob
    in `popover` with a small shadow, right when on): `Hold Space to dictate` ("In every agent's
    terminal; a short press types a space"), and `Read answers aloud here` (the focused terminal's
    title and address, e.g. `Claude Code · t6b`); under the first, `Key: Space` (12px muted) and a
    `Change` button: the next key pressed becomes the dictation key, a refusal says why in the
    `blocked` color, and both titles name the key; `Show the dictation in a float` ("The terminal gets only
    the final text"); a 1px `input` line under them;
  - a muted line, then the Piper voices grouped by language (the language's native name, 11px muted),
    one 6px-rounded row each: a `✓` in the accent color for the chosen one, the voice's name, its
    quality on the right (11px muted); the chosen row and hovered rows on an `input` background.
    Above the voices, the dictation models (name, a muted detail line, the size or `Download · <size>`
    in the accent color, a percentage while it downloads). Under each language, `More <language>
    voices (n)` opens the voices to download. Models and voices scroll; a muted line at the bottom
    gives the version and whether it's up to date, and an `Update` banner sits under the title when
    a release is out.

## How it behaves

- **Space in a terminal** opens `baa-space` (an invisible 1×1 window overlay, which takes the
  keyboard: a dialog would dim the window on every space).
  - Released within 300ms: the terminal gets its space, then every key typed meanwhile, in order.
  - Held 300ms in an agent's terminal (one listed by `agents()`): a dictation. In any other terminal,
    a long press is just a space.
  - Key repeats keep the hold alive; no repeat for 400ms counts as released (a lost key-up).
  - Escape during the dictation cancels it: what it wrote is erased.
  - After the release it keeps the keyboard until the final text is in (at most 30s), queueing keys,
    then sends them.
- **Another dictation key** works as Space does: a short press gives the terminal that key. A modifier
  alone (Option, Control, Shift, Fn) does nothing on a short press; held 300ms alone, with Herdr in
  front and no dialog open, it dictates. Another key or modifier pressed meanwhile cancels and does
  what it does: `⌥L` types `@` on a German keyboard, `⌥←` runs its binding.
- **A dictation** (`baa-dictation`, an invisible window overlay): starts the helper if needed,
  records, polls the partial transcript every 70ms and rewrites the dictation's part of the input:
  backspaces to where the old and new text differ, then a paste of the rest, the cursor-level block
  last with the cursor moved left onto it. At the release: the cursor breathes (the blocks back and
  forth) while the last words are transcribed, then the final text plus one space, cursor after it.
  With `dictation.float`, only that final paste happens.
  Silence or a made-up transcript (`you`, `[Music]`, `*sigh*`…) inserts nothing. An error erases what
  was written and shows a toast. The clipboard is read once at the start and given back at the end.
- **Reading aloud**, on in a terminal: the helper follows that agent's session file; each new answer
  block is rewritten for the ear by `claude -p` (Haiku) in one session per turn, synthesized sentence
  by sentence with Piper in the voice chosen for the answer's language, and played. The person's next
  message stops it; a dictation silences it until the agent's next turn; the end of the turn (the
  terminal's status leaves `working`) lets it finish. It stays on across restarts.
- **Voice: settings**: the switches act at once. A click on a voice saves it for its language and the
  voice says a sample sentence; on a model, dictation uses it from the next one. A click on one to
  download starts it; the first model downloaded becomes the one used. Update runs the installer and
  says when the new version is in.

## Built from

- `mods/baa-space` (`mod.json` overlay `kind: "window"`, `frame: "none"`, 1×1): `cx.focus_handle()`,
  `on_key_down`/`on_key_up`, `focused()`, `agents()`, `openOverlay({ mod: "baa-dictation", kind:
  "window", frame: "none", width: 1, height: 1 })`, `setShared`/`shared("herdr-baa.hold")` (`{ id,
  target, modifier, phase: down | up | cancel | done }`), `on_modifiers_changed` for a modifier's release,
  `terminal.send_key` (ASCII keys by name),
  `terminal.paste` for other characters, `pane.focus`, `closeOverlay`.
- `mods/baa-dictation`: `fetch` to the helper, `exec("sh", …pbcopy/pbpaste with LC_ALL=en_US.UTF-8)`,
  `terminal.paste {}`, `terminal.send_key` (`backspace`, `left`, `right`), `notify`. When
  `/dictation/start` says the agent waits on a question, nothing is typed while Space is held, and
  `/dictation/stop`'s `answer` (a choice named by number or label, `answer.mjs`) is pressed as a key.
- `mods/baa-stop`, `mods/baa-replay` (like baa-space, 1×1 windows with a palette entry each): one
  `POST /speech/stop` or `/speech/replay`, then `closeOverlay`.
- `mods/baa-panel` (`kind: "dialog"`, palette entry `Voice: settings`): `hc(["get", t, "--json"])`,
  `GET`/`POST /key` (the binding `terminal.<key>` → `mod.open {name: "baa-space"}` in
  `keys.json`), `on_key_down`/`on_modifiers_changed` to pick a key, `theme()`,
  `h_flex`/`v_flex` from `gpui-base`; `agents()` for the
  list of agents read aloud; `GET /checks` for what's missing (also `baad --doctor`, run by the installer).
- `daemon/baad.mjs`, a Node HTTP server on 127.0.0.1 (port and token in
  `data/herdr-baa/daemon.json`, mode 0600), started by the mods with
  `nohup ~/.local/share/herdr-baa/baad &`, exiting after 30 idle minutes unless reading is on:
  `rec` (sox, 16 kHz mono) → `whisper-server` kept warm (partials every 400ms) or `whisper-cli`, with
  `vocab.mjs`'s prompt (repo, branch, recent files, the conversation's names, `dictation.vocabulary`);
  `speech.mjs` (rewrite, Piper, `afplay`), `sessions.mjs` (Claude Code: `~/.claude/sessions/<pid>.json`
  → `~/.claude/projects/*/<sessionId>.jsonl`; Pi: the latest `~/.pi/agent/sessions/--<cwd>--/*.jsonl`;
  any other agent: its `--session <file>.jsonl` argument), `auto.mjs` (polls the files every 400ms, `hc get` every 1s,
  and with `speech.auto: "all"` follows every agent `hc ls --json` lists; one reading per agent at a time:
  another agent's waits, then starts with its name, or takes over once the current one is quiet 1.5 s;
  status `blocked` → the question and its choices, or the permission, read as written in the
  question's language and voice; Claude Code writes the question to its session only once
  answered, so `screen.mjs` reads it off the screen with `hc read`: the dialog under the last ───
  rule, its question and numbered choices, or "Do you want to proceed?" and the tool it's for; leaving
  `blocked` stops what's still being said).
- `key.mjs`: the dictation key's binding in `keys.json`, found by the mod it opens, and the keys it
  refuses; `hold.mjs`: a modifier held alone, watched by an `osascript` child (`CGEventSourceFlagsState`
  and `CGEventSourceSecondsSinceLastEventType` every 40ms), then `herdr-app do mod.open --name baa-space`.
- `models.mjs`: whisper.cpp models and Piper voices downloaded from Hugging Face at pinned revisions,
  each file checked (size, SHA-256 or Piper's MD5) before it takes its place; `update.mjs`: GitHub's
  latest release, asked once a day, and the update (the install line, run detached).
- `install.sh`: a release (`herdr-baa-<v>.tar.gz` + `SHA256SUMS`, checked) unpacked to
  `~/.local/share/herdr-baa/<v>`, `current` pointing at it, the version before kept and restored if
  the install fails; in a clone, the clone. `scripts/setup.sh` does the install; `uninstall.sh`;
  `keys.json` holds the default binding, Space.

## Watch out

- A `keys.json` binding on a modifier alone (`"alt"`) runs when it's released, never while it's held.
- `mod.open` on an open mod closes it, and takes no props: `baa-space` asks `GET /key` whether the
  modifier is held or was tapped.
- macOS sends no key-up while Command is down: no Command in the dictation key.
- `exec` waits for stdout to close: a helper started as `sh -c 'a && nohup x &'` holds the pipe and
  blocks 30s. Start it as `nohup "$1" >>log 2>&1 </dev/null &` alone.
- `pbcopy`/`pbpaste` need `LC_ALL=en_US.UTF-8`, or accents come out as MacRoman (`ç` → `√ß`).
- `terminal.send_key` refuses `é`, `à`, `ç`…: paste them, and keep the overlay focused until the paste
  is done or later keys overtake it.
- An overlay without `kind: "window"` dims the whole window: visible on every space.
- A rejected `keys.json` binding eats the key; every write to `keys.json` rebuilds the keymap and can
  drop bindings other mods added at runtime.
- `herdr-app check` runs `init`: return early when `checking()`.
- The terminal cursor can't be hidden or colored: the level lives under it as an inverted block.
  Upper-block characters (U+1FB82…) would grow it from the bottom but zsh prints them as `<0001fb86>`.
- Herdr gives no pixel position for a terminal's cursor: nothing can be drawn beside it.
- Claude Code writes an answer's text block to its session file once the block is complete: the
  reading starts at each block's end, not word by word. Pastes over ~200 characters are split (some
  agents fold long pastes into a token).
- Keys typed into Claude Code's question dialog move or pick its choices: a dictation into a waiting
  question types nothing until it's over. macOS only (pbcopy, afplay).

## Done when

- A short Space press in any terminal types one space; `a b` typed fast arrives as `a b`; `été` typed
  right after a space arrives in order.
- Holding Space in Claude Code or Pi and saying a sentence shows the words in the input while speaking,
  the cursor's height changing with the voice, and leaves the sentence plus a space, unsent, after
  the release; the clipboard holds what it held before.
- Escape during a dictation leaves the input as it was.
- With the float on, the input doesn't change while speaking or transcribing, `Transcribing…` shows until
  the whole text arrives at once, and Escape or an error closes the float with nothing typed. Typing still
  goes to `baa-space`: the float never takes the keyboard, not even clicked.
- With F5 or Control + Space picked, holding it dictates, a short press reaches the terminal, and Space
  types spaces again, without the cursor's blink.
- With Option picked, holding either Option key dictates and a short press does nothing; `⌥` + a letter
  types its character, before and after the 300ms. Holding it over a dialog or another app does nothing.
- An update keeps the picked key; removing herdr-baa unbinds it.
- With reading on in a Claude Code terminal, asking a question gets the answer read aloud within a few
  seconds of its first text block; sending a new message stops it.
- `Voice: settings` shows ON/OFF for both settings, the switches change them (`keys.json` gains or
  loses the dictation key), and clicking a voice plays its sample and moves the `✓`.
