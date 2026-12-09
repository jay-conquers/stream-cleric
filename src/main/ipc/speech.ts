import type { WindowIpc } from "./types";
import { guard, handled } from "./guard";

/** Speech playback, the voice library, and the card image. */
export function registerSpeechIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const on = handled(ipc);
  ipc.handle("app:tts-card-image", () =>
    guard(async () => {
      const image = await runtime.ttsCardImage();
      if (!image) return null;
      return { mime: image.mime, bytes: image.bytes };
    }),
  );
  on("app:tts-state", () => runtime.ttsPanel());
  ipc.handle("app:tts-command", (_event, command: unknown, id: unknown) =>
    guard(() => {
      if (typeof command !== "string") throw new Error("Missing TTS control.");
      return runtime.ttsCommand(command, typeof id === "string" ? id : undefined);
    }),
  );
  on("app:tts-inject", (payload) => runtime.ttsInject(payload));
  ipc.handle("app:tts-library", (_event, op: unknown, id: unknown) =>
    guard(() => {
      if (typeof op !== "string") throw new Error("Missing speech setup.");
      return runtime.ttsLibrary(op, typeof id === "string" ? id : "");
    }),
  );
  on("app:tts-settings", (patch) => runtime.saveTtsSettings(patch));
}
