import { readChatSoundFile } from "../chat-sound-file";
import { asDestinations } from "../ipc-args";
import type { WindowIpc } from "./types";
import { handled } from "./guard";

/** Live chat, chat alert sounds, and chat overlay presets. */
export function registerChatIpc(deps: WindowIpc): void {
  const { ipc, dialog, runtime } = deps;
  const on = handled(ipc);
  on("app:send-chat", (text, destinations) => {
    if (typeof text !== "string") throw new Error("Message must be text.");
    return runtime.sendChat(text, asDestinations(destinations));
  });
  on("app:moderate", (command) => runtime.moderate(command));
  on("app:pin-twitch-message", (messageId, durationSeconds) =>
    runtime.pinTwitchMessage(messageId, durationSeconds ?? null),
  );
  on("app:unpin-twitch-message", (messageId) => runtime.unpinTwitchMessage(messageId));
  on("app:refresh-twitch-pin", () => runtime.refreshTwitchPin());
  on("app:refresh-unban-requests", () => runtime.refreshUnbanRequests());
  on("app:resolve-unban-request", (requestId, decision, resolutionText) =>
    runtime.resolveUnbanRequest(requestId, decision, resolutionText),
  );
  on("app:refresh-chat-settings", () => runtime.refreshChatSettings());
  on("app:update-chat-settings", (patch) => runtime.updateChatSettings(patch));
  on("app:set-shield-mode", (active) => runtime.setShieldMode(active));
  on("app:refresh-blocked-terms", () => runtime.refreshBlockedTerms());
  on("app:add-blocked-term", (text) => runtime.addBlockedTerm(text));
  on("app:remove-blocked-term", (termId) => runtime.removeBlockedTerm(termId));
  on("app:mentions", (query) => runtime.mentions(typeof query === "string" ? query : ""));
  on("app:chat-overlay-save", (preset) => runtime.saveChatPreset(preset));
  on("app:chat-overlay-create", (name, basedOnId) => {
    if (typeof name !== "string" || typeof basedOnId !== "string") throw new Error("Name the new preset first.");
    return runtime.createChatPreset(name, basedOnId);
  });
  on("app:chat-overlay-delete", (id) => {
    if (typeof id !== "string") throw new Error("Missing preset.");
    return runtime.deleteChatPreset(id);
  });
  on("app:chat-sound-pick", async () => {
    const result = await dialog.showOpenDialog({
      title: "Choose a chat alert sound",
      properties: ["openFile"],
      filters: [{ name: "Audio", extensions: ["wav", "mp3", "ogg", "flac", "m4a", "aac"] }],
    });
    if (result.canceled) return null;
    const file = result.filePaths[0];
    if (!file) return null;
    await readChatSoundFile(file, runtime.host.media);
    return file;
  });
  on("app:chat-sound-read", async (filePath) => {
    if (typeof filePath !== "string") throw new Error("Choose a local audio file.");
    return (await readChatSoundFile(filePath, runtime.host.media)).bytes;
  });
}
