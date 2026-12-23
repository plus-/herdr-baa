// The dictation key's rules: node --test test/*.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { bind, bound, label, modifier, normalize, refusal } from "../daemon/key.mjs";

const OURS = { command: "mod.open", args: { name: "baa-space" } };

test("a chord has one spelling", () => {
  assert.equal(normalize("Shift-Ctrl-F5"), "ctrl-shift-f5");
  assert.equal(normalize("control"), "ctrl");
  assert.equal(normalize("function"), "fn");
  assert.equal(normalize("ctrl--"), "ctrl--");
  assert.equal(normalize("ctrl-b c"), null);
  assert.equal(normalize("ctrl-alt"), null);
  assert.equal(label("alt-space"), "Option + Space");
});

test("only a modifier alone is watched", () => {
  assert.equal(modifier("alt"), "alt");
  assert.equal(modifier("control"), "ctrl");
  for (const key of ["alt-space", "space", "cmd", null]) assert.equal(modifier(key), null);
});

test("most keys can dictate", () => {
  for (const key of ["space", "alt", "ctrl", "shift", "fn", "f5", "alt-space", "ctrl-space", "ctrl-g", "tab"]) assert.equal(refusal(key), null, key);
  for (const key of ["escape", "enter", "a", "alt-l", "shift-1", "cmd", "cmd-d", "left", "backspace", ""]) assert.ok(refusal(key), key);
});

test("a key bound to something else is refused, whatever its spelling", () => {
  assert.match(refusal("ctrl-shift-tab", { global: { "shift-ctrl-tab": "tab.prev" } }), /already bound to "tab.prev"/);
  assert.equal(refusal("f5", { "mod:editor": { f5: "editor.run" }, terminal: { f5: "terminal" } }), null);
});

test("the key moves, and the other bindings stay", () => {
  const keys = { global: { "cmd-t": "tab.new" }, terminal: { space: OURS, "alt-left": "send:\u001bb" } };
  const next = bind(keys, "alt");
  assert.equal(bound(next), "alt");
  assert.deepEqual(next, { global: keys.global, terminal: { "alt-left": "send:\u001bb", alt: OURS } });
  assert.equal(bound(bind(next, null)), null);
  assert.equal(bound(bind({}, "space")), "space");
  assert.throws(() => bind({ terminal: { space: "terminal.copy" } }, "space"), /already bound/);
  assert.equal(bound({ terminal: { space: "mod.open:baa-space" } }), "space");
});
