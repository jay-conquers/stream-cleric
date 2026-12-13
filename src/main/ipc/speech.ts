import type { WindowIpc } from "./types";
import { handled } from "./guard";

/** Speech playback, the voice library, and the card image. */
export function registerSpeechIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const on = handled(ipc);
  on("app:tts-card-image", async () => {
    const image = await runtime.ttsCardImage();
    if (!image) return null;
    return { mime: image.mime, bytes: image.bytes };
  });
  on("app:tts-state", () => runtime.ttsPanel());
  on("app:tts-command", (command, id) => {
    if (typeof command !== "string") throw new Error("Missing TTS control.");
    return runtime.ttsCommand(command, typeof id === "string" ? id : undefined);
  });
  on("app:tts-inject", (payload) => runtime.ttsInject(payload));
  on("app:tts-library", (op, id) => {
    if (typeof op !== "string") throw new Error("Missing speech setup.");
    return runtime.ttsLibrary(op, typeof id === "string" ? id : "");
  });
  on("app:tts-settings", (patch) => runtime.saveTtsSettings(patch));
}
