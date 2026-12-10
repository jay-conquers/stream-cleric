import { assertAllowedExternal } from "../browser";
import { assertPublicHttpUrl } from "../../shared/chat-link";
import { asSettingsPatch } from "../ipc-args";
import type { WindowIpc } from "./types";
import { guard } from "./guard";

/** Window snapshot, settings, update checks, and the shared file dialog. */
export function registerDeskIpc(deps: WindowIpc): void {
  const { ipc, dialog, shell, runtime, requireUpdates } = deps;
  ipc.handle("app:snapshot", () => runtime.snapshot());
  ipc.handle("app:update-settings", (_event, patch: unknown) =>
    guard(() => runtime.updateSettings(asSettingsPatch(patch))),
  );
  ipc.on("app:flush-settings", (event, patch: unknown) => {
    try {
      const pending = runtime.updateSettings(asSettingsPatch(patch));
      void pending.catch(() => undefined);
      event.returnValue = null;
    } catch (err) {
      event.returnValue = err instanceof Error ? err.message : "Could not save settings.";
    }
  });
  ipc.handle("app:update-screen", () => guard(() => requireUpdates().screen()));
  ipc.handle("app:update-check", () => guard(() => requireUpdates().check()));
  ipc.handle("app:update-download", () => guard(() => requireUpdates().download()));
  ipc.handle("app:update-restart", () => guard(() => requireUpdates().restart()));
  ipc.handle("app:update-auto", (_event, on: unknown) => guard(() => requireUpdates().setAutoCheck(on === true)));
  ipc.handle("app:open-external", (_event, url: unknown) =>
    guard(async () => {
      if (typeof url !== "string") throw new Error("That link cannot be opened.");
      await shell.openExternal(assertAllowedExternal(url));
    }),
  );
  ipc.handle("app:open-chat-link", (_event, url: unknown) =>
    guard(async () => {
      if (typeof url !== "string") throw new Error("That link cannot be opened.");
      await shell.openExternal(assertPublicHttpUrl(url));
    }),
  );
  ipc.handle("app:always-on-top", (_event, value: unknown) =>
    guard(async () => runtime.setAlwaysOnTop(Boolean(value))),
  );
  ipc.handle("app:pick-media", (_event, kind: unknown) =>
    guard(async () => {
      const clip = kind === "clip";
      const video = kind === "video";
      const image = kind === "image";
      const piper = kind === "piper";
      const voice = kind === "voice";
      const font = kind === "font";
      const result = await dialog.showOpenDialog({
        title: piper ? "Choose the Piper program" : voice ? "Choose a Piper voice" : font ? "Choose a text card font" : clip ? "Choose an alert clip" : image ? "Choose an image" : video ? "Choose a video" : "Choose a sound",
        properties: ["openFile"],
        filters: piper
          ? [{ name: "Piper", extensions: process.platform === "win32" ? ["exe"] : ["*"] }]
          : voice
            ? [{ name: "Piper voice", extensions: ["onnx"] }]
            : font
              ? [{ name: "Font", extensions: ["ttf", "otf", "woff", "woff2"] }]
              : clip
          ? [
              { name: "Alert clip", extensions: ["png", "jpg", "jpeg", "gif", "webp", "mp4", "webm", "mov", "m4v", "mp3", "wav", "ogg", "flac", "m4a", "aac"] },
              { name: "All files", extensions: ["*"] },
            ]
          : image
          ? [
              { name: "Image", extensions: ["png", "jpg", "jpeg", "gif", "webp"] },
              { name: "All files", extensions: ["*"] },
            ]
          : video
            ? [
                { name: "Video", extensions: ["mp4", "webm", "mov", "mkv", "m4v", "gif"] },
                { name: "All files", extensions: ["*"] },
              ]
            : [
                { name: "Audio", extensions: ["mp3", "wav", "ogg", "flac", "m4a"] },
                { name: "All files", extensions: ["*"] },
              ],
      });
      if (result.canceled) return null;
      return result.filePaths[0] ?? null;
    }),
  );
}
