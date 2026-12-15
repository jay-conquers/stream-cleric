import type { WindowIpc } from "./types";
import { handled } from "./guard";

const OPS = ["list", "rescan", "open-folder", "import", "install", "repair", "cancel-install", "remove-runtime", "use-base-models"] as const;

type CharacterVoiceOp = (typeof OPS)[number];

/** List, rescan, open, and import character voice files, and install the local engine. */
export function registerCharacterVoiceIpc(deps: WindowIpc): void {
  const { ipc, dialog, shell, runtime } = deps;
  const on = handled(ipc);
  on("app:character-voice", async (op) => {
    if (!isOp(op)) throw new Error("That character voice action is not available.");
    if (op === "install" || op === "repair") return runtime.installCharacterVoices(op === "repair" ? "repair" : "download");
    if (op === "cancel-install") return runtime.cancelCharacterVoiceInstall();
    if (op === "remove-runtime") return runtime.removeCharacterVoiceRuntime();
    if (op === "use-base-models") {
      const prepared = await runtime.installCharacterVoices("skip");
      if (!prepared.characters?.runtime.installed) return prepared;
      const picked = await dialog.showOpenDialog({
        title: "Folder with the base models",
        properties: ["openDirectory"],
      });
      if (picked.canceled || picked.filePaths.length === 0) return runtime.characterVoices("list");
      return runtime.acceptCharacterBaseModels(picked.filePaths[0] ?? "");
    }
    if (op === "import") {
      const picked = await dialog.showOpenDialog({
        title: "Add character voice files",
        properties: ["openFile", "multiSelections"],
        filters: [{ name: "Character voice", extensions: ["pth", "index", "zip"] }],
      });
      if (picked.canceled || picked.filePaths.length === 0) return runtime.characterVoices("list");
      return runtime.importCharacterVoices(picked.filePaths);
    }
    if (op === "open-folder") {
      const panel = await runtime.characterVoices("open-folder");
      const problem = await shell.openPath(panel.characters.folder);
      if (problem) throw new Error("The voices folder could not be opened.");
      return panel;
    }
    return runtime.characterVoices(op);
  });
}

function isOp(value: unknown): value is CharacterVoiceOp {
  return typeof value === "string" && (OPS as readonly string[]).includes(value);
}
