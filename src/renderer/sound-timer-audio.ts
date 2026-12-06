import { sniffAudio } from "../shared/chat-alert";
import { sanitizeOutputDeviceId } from "../shared/audio-output";

type SinkElement = HTMLAudioElement & { setSinkId?: (sinkId: string) => Promise<void> };

let current: HTMLAudioElement | null = null;
let releaseCurrent: (() => void) | null = null;
let generation = 0;

/**
 * Plays and stops a Sound Timers clip in this window.
 * The chat chime and speech playback do not call these, and these do not call them.
 */
export async function playSoundTimerClip(input: { audioBase64: string; mime: string; volume: number; deviceId?: string }): Promise<void> {
  const mine = ++generation;
  stopElement();
  const bytes = Uint8Array.from(atob(input.audioBase64), (char) => char.charCodeAt(0));
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  const mime = input.mime || sniffAudio(bytes) || "application/octet-stream";
  const url = URL.createObjectURL(new Blob([copy], { type: mime }));
  const audio = new Audio(url);
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    if (releaseCurrent === release) releaseCurrent = null;
    if (current === audio) current = null;
    URL.revokeObjectURL(url);
  };
  releaseCurrent = release;
  current = audio;
  audio.preload = "auto";
  audio.volume = Math.min(1, Math.max(0, input.volume));
  audio.addEventListener("ended", release, { once: true });
  try {
    await routeElement(audio, sanitizeOutputDeviceId(input.deviceId ?? ""));
    if (mine !== generation) {
      release();
      return;
    }
    await audio.play();
  } catch {
    release();
  }
}

/** Pauses the Sound Timers element in this window. A newer play does not resume it. */
export function stopSoundTimerClip(): void {
  generation += 1;
  stopElement();
}

function stopElement(): void {
  const audio = current;
  const release = releaseCurrent;
  current = null;
  releaseCurrent = null;
  if (audio) {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  }
  release?.();
}

async function routeElement(audio: HTMLAudioElement, deviceId: string): Promise<void> {
  const setSinkId = (audio as SinkElement).setSinkId;
  if (typeof setSinkId !== "function") return;
  try {
    await setSinkId.call(audio, deviceId);
  } catch {
    if (!deviceId) return;
    try {
      await setSinkId.call(audio, "");
    } catch {
      // Playback continues on the default output.
    }
  }
}
