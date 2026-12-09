/**
 * Plain-language copy for a speech line that could not be spoken.
 * The log keeps the engine sentence. The Speech page shows this instead.
 */

const VOICE_SETUP = /piper|espeak|voice|speaker|system voice|did not write audio|speech failed|speech could not play/i;

export function isSpeechFailure(error: string): boolean {
  return VOICE_SETUP.test(error.trim());
}

/** Empty when there is nothing useful to say. */
export function explainSpeechFailure(error: string): string {
  const text = error.trim();
  if (!text || text === "failed") return "";
  if (/no piper voice is ready/i.test(text)) {
    return "This test did not play. No voice is ready yet. Choose a voice or download one on this page, then queue the test again.";
  }
  if (/no speaker named/i.test(text)) {
    return "This test did not play. That voice does not include the speaker you picked. Choose another speaker, then try again.";
  }
  if (/system voice/i.test(text)) {
    return "This test did not play. The system voice is not available on this computer. Choose Piper and download a voice, then try again.";
  }
  if (/did not write audio|speech failed|speech could not play/i.test(text)) {
    return `This test did not play. ${text} Check the voice on this page, then try again.`;
  }
  if (isSpeechFailure(text)) return `This test did not play. ${text}`;
  return "";
}

export function speechTestFailure(input: {
  error?: string;
  recent?: readonly { result: string; reason: string }[];
}): string {
  const latest = [...(input.recent ?? [])].reverse().find((item) => item.result === "failed");
  const fromRecent = latest && latest.reason !== "failed" ? latest.reason : "";
  return explainSpeechFailure(fromRecent || input.error || "");
}
