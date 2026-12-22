// baa-stop: the palette's "Voice: stop reading" (or a key bound to it): the reading stops, and each
// agent read stays quiet until its next turn.

import { View, div } from "gpui-kit";
import { appHome, checking, closeOverlay, notify, props, readTextFile } from "herdr";

export default class VoiceStop extends View {
  init(_props, cx) {
    if (checking()) return;
    cx.spawn(async () => {
      await post("/speech/stop").catch(() => {});
      closeOverlay(props()?.overlay);
    });
  }

  render() {
    return div();
  }
}

async function post(path) {
  const st = JSON.parse((await readTextFile(`${appHome()}/data/herdr-baa/daemon.json`)) ?? "null");
  if (!st) return;
  const r = await fetch(`http://127.0.0.1:${st.port}${path}`, { method: "POST", headers: { "x-token": st.token } });
  if (!r.ok) notify({ title: "Voice", body: (await r.json())?.error ?? `baad answered ${r.status}`, level: "error" });
}
