// baa-replay: the palette's "Voice: read the last answer again" (or a key bound to it): the focused
// agent's last answer, else the last one read, is read again whole.

import { View, div } from "gpui-kit";
import { appHome, checking, closeOverlay, focused, notify, props, readTextFile } from "herdr";

export default class VoiceReplay extends View {
  init(_props, cx) {
    if (checking()) return;
    const address = focused()?.terminal ?? null;
    cx.spawn(async () => {
      try {
        const st = JSON.parse((await readTextFile(`${appHome()}/data/herdr-baa/daemon.json`)) ?? "null");
        if (!st) throw new Error("Nothing was read yet");
        const r = await fetch(`http://127.0.0.1:${st.port}/speech/replay`, {
          method: "POST",
          headers: { "x-token": st.token, "content-type": "application/json" },
          body: JSON.stringify({ address }),
        });
        if (!r.ok) throw new Error((await r.json())?.error ?? `baad answered ${r.status}`);
      } catch (e) {
        notify({ title: "Voice", body: String(e?.message ?? e).replace(/^Error: /, "") });
      }
      closeOverlay(props()?.overlay);
    });
  }

  render() {
    return div();
  }
}
