import { normalizeCharacterPitch, normalizeCharacterVoiceId } from "../../shared/character-voice";
import type { WindowIpc } from "./types";
import { handled } from "./guard";

const OPS = ["list", "rescan", "open-folder", "import", "install", "repair", "cancel-install", "remove-runtime", "use-base-models", "preview"] as const;

type CharacterVoiceOp = (typeof OPS)[number];

/** List, rescan, open, and import character voice files, and install the local engine. */
export function registerCharacterVoiceIpc(deps: WindowIpc): void {
  const { ipc, dialog, shell, runtime } = deps;
  const on = handled(ipc);
  on("app:character-voice", async (op, payload) => {
    if (!isOp(op)) throw new Error("That character voice action is not available.");
    if (op === "preview") return runtime.previewCharacterVoice(previewRequest(payload));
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

/** Hear it sends a voice id and a pitch. It does not send a file path. */
function previewRequest(payload: unknown): { voiceId: string; pitch: number; text: string } {
  const row = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  if (row.voiceId != null && typeof row.voiceId !== "string") throw new Error("That character voice is not available.");
  if (row.pitch != null && (typeof row.pitch !== "number" || !Number.isFinite(row.pitch))) throw new Error("That pitch is not available.");
  if (row.text != null && typeof row.text !== "string") throw new Error("That sample is not available.");
  const raw = typeof row.voiceId === "string" ? row.voiceId.trim().replace(/\\/g, "/").replace(/^\/+/, "") : "";
  const voiceId = normalizeCharacterVoiceId(raw);
  if (raw !== voiceId) throw new Error("That character voice is not available.");
  const text = typeof row.text === "string" ? row.text : "";
  if (text.length > 500) throw new Error("That sample is too long.");
  return { voiceId, pitch: normalizeCharacterPitch(row.pitch), text };
}
