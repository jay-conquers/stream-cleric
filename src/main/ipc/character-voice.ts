import { ASK_CHARACTER_PLAIN } from "../../shared/ask-ai";
import { normalizeCharacterPitch, normalizeCharacterVoiceId } from "../../shared/character-voice";
import { normalizeCharacterLengthScale } from "../../shared/tts-builtin";
import { CharacterImportConflict } from "../tts/character-voices";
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
      try {
        return await runtime.importCharacterVoices(picked.filePaths);
      } catch (err) {
        if (!(err instanceof CharacterImportConflict)) throw err;
        const answer = await dialog.showMessageBox({
          type: "question",
          buttons: ["Replace", "Keep the existing file"],
          defaultId: 1,
          cancelId: 1,
          message: "Replace the voice file already in the folder?",
          // Keeping the existing file does not undo the rest of the pick:
          // the non-conflicting files were already copied, so say so.
          detail:
            err.added > 0
              ? `${err.conflicts.join("\n")}\n\n${err.added === 1 ? "The other file you picked was" : "The other files you picked were"} already added.`
              : err.conflicts.join("\n"),
        });
        if (answer.response !== 0) return runtime.characterVoices("list");
        const names = new Set(err.conflicts);
        const conflicting = picked.filePaths.filter((file) => names.has(baseName(file)));
        return runtime.importCharacterVoices(conflicting, true);
      }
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

function baseName(file: string): string {
  const parts = file.split(/[/\\]/);
  return parts[parts.length - 1] ?? file;
}

function isOp(value: unknown): value is CharacterVoiceOp {
  return typeof value === "string" && (OPS as readonly string[]).includes(value);
}

/**
 * Hear it sends a voice id, a pitch, and an optional length scale. The voice id is not a file path.
 * An Ask character may also send its speaker name and its own voice file.
 */
function previewRequest(payload: unknown): { voiceId: string; pitch: number; lengthScale: number | null; text: string; voice: string; profileVoice: string; modelPath: string } {
  const row = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  if (row.voiceId != null && typeof row.voiceId !== "string") throw new Error("That character voice is not available.");
  if (row.pitch != null && (typeof row.pitch !== "number" || !Number.isFinite(row.pitch))) throw new Error("That pitch is not available.");
  if (row.lengthScale != null && (typeof row.lengthScale !== "number" || !Number.isFinite(row.lengthScale))) throw new Error("That length scale is not available.");
  if (row.text != null && typeof row.text !== "string") throw new Error("That sample is not available.");
  const raw = typeof row.voiceId === "string" ? row.voiceId.trim().replace(/\\/g, "/").replace(/^\/+/, "") : "";
  const voiceId = raw === ASK_CHARACTER_PLAIN ? "" : normalizeCharacterVoiceId(raw);
  if (raw !== ASK_CHARACTER_PLAIN && raw !== voiceId) throw new Error("That character voice is not available.");
  const text = typeof row.text === "string" ? row.text : "";
  if (text.length > 500) throw new Error("That sample is too long.");
  return {
    voiceId,
    pitch: normalizeCharacterPitch(row.pitch),
    lengthScale: normalizeCharacterLengthScale(row.lengthScale),
    text,
    voice: previewSpeaker(row.voice),
    profileVoice: previewSpeaker(row.profileVoice),
    modelPath: previewModel(row.modelPath),
  };
}

function previewSpeaker(value: unknown): string {
  if (value == null || value === "") return "";
  if (typeof value !== "string") throw new Error("That voice is not available.");
  const text = value.trim();
  if (!text) return "";
  if (text.length > 80 || text.includes("\0") || /[\r\n]/.test(text) || text.includes("/") || text.includes("\\")) {
    throw new Error("That voice is not available.");
  }
  return text;
}

function previewModel(value: unknown): string {
  if (value == null || value === "") return "";
  if (typeof value !== "string") throw new Error("That voice file is not available.");
  const text = value.trim();
  if (!text) return "";
  if (text.length > 300 || text.includes("\0")) throw new Error("That voice file is not available.");
  return text;
}
