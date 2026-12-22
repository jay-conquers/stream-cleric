/**
 * Pinned transcription runtime for the whisper helper.
 *
 * The helper installs faster-whisper (which wraps CTranslate2) into the app
 * data dir and downloads the model weights on first transcription, exactly
 * like the RVC helper installs its engine. Both versions are pinned so the
 * word-level segment shape and the model layout stay stable across installs.
 * The model weights themselves are not versioned here: faster-whisper pulls
 * them from Hugging Face into the `--download-root` folder the client names.
 */

export const FASTER_WHISPER_VERSION = "1.1.1";
export const CTRANSLATE2_VERSION = "4.5.0";

export type WhisperModelName = "small" | "base";

export const WHISPER_MODEL_NAMES: readonly WhisperModelName[] = ["small", "base"];

export function isWhisperModel(value: unknown): value is WhisperModelName {
  return value === "small" || value === "base";
}
