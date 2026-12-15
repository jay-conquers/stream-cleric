import fs from "node:fs";
import type { WindowIpc } from "./types";
import { handled } from "./guard";

/** Ask profiles, keys, hooks, and the file picker for an import. */
export function registerAskIpc(deps: WindowIpc): void {
  const { ipc, dialog, runtime } = deps;
  const on = handled(ipc);
  on("app:ask-screen", () => runtime.askScreen());
  on("app:ask-create", () => runtime.askCreate());
  on("app:ask-save", (profile) => runtime.askSave(profile));
  on("app:ask-delete", (id) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("Choose a profile first.");
    return runtime.askDelete(id);
  });
  on("app:ask-key", (id, key) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("Choose a profile first.");
    if (typeof key !== "string") throw new Error("Type the API key in the box.");
    return runtime.askSetKey(id, key);
  });
  on("app:ask-hook", (id, secret) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("Choose a profile first.");
    if (typeof secret !== "string") throw new Error("Type the webhook secret in the box.");
    return runtime.askSetHook(id, secret);
  });
  on("app:ask-test", (id, question, personaId) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("Choose a profile first.");
    if (typeof question !== "string") throw new Error("Type a question first.");
    return runtime.askTest(id, question, typeof personaId === "string" ? personaId : "");
  });
  on("app:ask-memory", (id, action, facts) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("Choose a profile first.");
    if (action === "clear") return runtime.askClearMemory(id);
    if (action === "facts") return runtime.askSaveFacts(id, facts);
    throw new Error("Choose clear or facts.");
  });
  on("app:ask-import-preview", (config, persona) => {
    if (typeof config !== "string") throw new Error("Choose the config file first.");
    return runtime.askImportPreview(config, typeof persona === "string" ? persona : "");
  });
  on("app:ask-import-accept", () => runtime.askImportAccept());
  on("app:ask-import-discard", () => runtime.askImportDiscard());
  on("app:ask-pick", async () => {
    const result = await dialog.showOpenDialog({
      title: "Choose a file",
      properties: ["openFile"],
    });
    if (result.canceled) return null;
    const file = result.filePaths[0];
    if (!file) return null;
    // Only the head of the file is ever used, so only the head is read.
    const handle = await fs.promises.open(file, "r");
    try {
      const buffer = Buffer.alloc(200_000);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return buffer.subarray(0, bytesRead).toString("utf8").slice(0, 200_000);
    } finally {
      await handle.close();
    }
  });
}
