import { readChatSoundFile } from "../chat-sound-file";
import { asDestinations } from "../ipc-args";
import type { WindowIpc } from "./types";
import { guard, handled } from "./guard";

/** Live chat, chat alert sounds, and chat overlay presets. */
export function registerChatIpc(deps: WindowIpc): void {
  const { ipc, dialog, runtime } = deps;
  const on = handled(ipc);
  ipc.handle("app:send-chat", (_event, text: unknown, destinations: unknown) =>
    guard(() => {
      if (typeof text !== "string") throw new Error("Message must be text.");
      return runtime.sendChat(text, asDestinations(destinations));
    }),
  );
  on("app:moderate", (command) => runtime.moderate(command));
  ipc.handle("app:mentions", (_event, query: unknown) => guard(() => runtime.mentions(typeof query === "string" ? query : "")));
  on("app:chat-overlay-save", (preset) => runtime.saveChatPreset(preset));
  ipc.handle("app:chat-overlay-create", (_event, name: unknown, basedOnId: unknown) =>
    guard(() => {
      if (typeof name !== "string" || typeof basedOnId !== "string") throw new Error("Name the new preset first.");
      return runtime.createChatPreset(name, basedOnId);
    }),
  );
  ipc.handle("app:chat-overlay-delete", (_event, id: unknown) =>
    guard(() => {
      if (typeof id !== "string") throw new Error("Missing preset.");
      return runtime.deleteChatPreset(id);
    }),
  );
  ipc.handle("app:chat-sound-pick", () =>
    guard(async () => {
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
    }),
  );
  ipc.handle("app:chat-sound-read", (_event, filePath: unknown) =>
    guard(async () => {
      if (typeof filePath !== "string") throw new Error("Choose a local audio file.");
      return (await readChatSoundFile(filePath, runtime.host.media)).bytes;
    }),
  );
}
