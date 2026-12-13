import { asRecord } from "../../shared/record";
import type { SoundTimerInput } from "../../shared/sound-timers";
import type { WindowIpc } from "./types";
import { handled } from "./guard";

/** Sound timers and the alert volume. */
export function registerSoundIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const on = handled(ipc);
  on("app:sound-timers-state", () => runtime.soundTimersState());
  on("app:sound-timers-save", (input) => runtime.saveSoundTimer(asSoundTimerInput(input)));
  on("app:sound-timers-delete", (id) => {
    if (typeof id !== "string") throw new Error("Missing timer.");
    return runtime.deleteSoundTimer(id);
  });
  on("app:sound-timers-audio", (patch) => runtime.saveSoundTimerAudio(asSoundTimerAudio(patch)));
  on("app:alert-volume", (volume) => runtime.saveAlertVolume(volume));
  on("app:shoutout-clips", () => runtime.shoutoutClipState());
  on("app:shoutout-clips-save", (patch) => runtime.saveShoutoutClips(patch));
  on("app:shoutout-clips-test", (login) => {
    if (typeof login !== "string") throw new Error("Enter a channel name.");
    return runtime.testShoutoutClip(login);
  });
  on("app:shoutout-volume", (volume) => runtime.saveShoutoutVolume(volume));
  on("app:sound-timers-test", (id) => {
    if (typeof id !== "string") throw new Error("Missing timer.");
    return runtime.testSoundTimer(id);
  });
}

function asSoundTimerInput(value: unknown): SoundTimerInput {
  const row = asRecord(value);
  if (!row) throw new Error("That timer is incomplete.");
  return {
    id: typeof row.id === "string" ? row.id : undefined,
    name: typeof row.name === "string" ? row.name : undefined,
    enabled: typeof row.enabled === "boolean" ? row.enabled : undefined,
    filePaths: Array.isArray(row.filePaths) ? row.filePaths : undefined,
    delayMinutes: row.delayMinutes,
    minMinutes: row.minMinutes,
    maxMinutes: row.maxMinutes,
  };
}

function asSoundTimerAudio(value: unknown): { volume?: number } {
  const row = asRecord(value);
  if (!row) throw new Error("Sound timer audio is incomplete.");
  return { volume: typeof row.volume === "number" ? row.volume : undefined };
}
