import { assertAllowedExternal } from "../browser";
import { assertPublicHttpUrl } from "../../shared/chat-link";
import { redactError } from "../../shared/redact";
import { asSettingsPatch } from "../ipc-args";
import type { WindowIpc } from "./types";
import { handled, isDeskSender, NOT_DESK_MESSAGE } from "./guard";

/** Window snapshot, settings, update checks, and the shared file dialog. */
export function registerDeskIpc(deps: WindowIpc): void {
  const { ipc, dialog, shell, runtime, requireUpdates } = deps;
  const on = handled(ipc);
  on("app:snapshot", () => runtime.snapshot());
  // Both of these are saves the window asked for, so the settings history records them as "ui" (#482).
  on("app:update-settings", (patch) => runtime.updateSettings(asSettingsPatch(patch), "ui"));
  ipc.on("app:flush-settings", (event, patch: unknown) => {
    if (!isDeskSender(event)) {
      event.returnValue = NOT_DESK_MESSAGE;
      return;
    }
    try {
      const pending = runtime.updateSettings(asSettingsPatch(patch), "ui");
      // The window cannot wait on this write, but a failure is not silent:
      // it lands in the log the support bundle reads.
      void pending.catch((err: unknown) => {
        runtime.log.error("settings flush at close failed", { message: redactError(err) });
      });
      event.returnValue = null;
    } catch (err) {
      event.returnValue = err instanceof Error ? err.message : "Could not save settings.";
    }
  });
  on("app:update-screen", () => requireUpdates().screen());
  on("app:update-check", () => requireUpdates().check());
  on("app:update-download", () => requireUpdates().download());
  on("app:update-restart", () => requireUpdates().restart());
  on("app:update-auto", (auto) => requireUpdates().setAutoCheck(auto === true));
  on("app:open-external", async (url) => {
    if (typeof url !== "string") throw new Error("That link cannot be opened.");
    await shell.openExternal(assertAllowedExternal(url));
  });
  on("app:open-chat-link", async (url) => {
    if (typeof url !== "string") throw new Error("That link cannot be opened.");
    await shell.openExternal(assertPublicHttpUrl(url));
  });
  on("app:always-on-top", async (value) => runtime.setAlwaysOnTop(Boolean(value)));
  on("app:pick-media", async (kind) => {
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
  });
}
