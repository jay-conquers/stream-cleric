import { asRecord } from "../../shared/record";
import type { SoundTimerInput } from "../../shared/sound-timers";
import type { WindowIpc } from "./types";
import { guard, handled } from "./guard";

/** Background sounds and the alert volume. */
export function registerSoundIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const on = handled(ipc);
  on("app:sound-timers-state", () => runtime.soundTimersState());
  ipc.handle("app:sound-timers-save", (_event, input: unknown) => guard(() => runtime.saveSoundTimer(asSoundTimerInput(input))));
  ipc.handle("app:sound-timers-delete", (_event, id: unknown) =>
    guard(() => {
      if (typeof id !== "string") throw new Error("Missing timer.");
      return runtime.deleteSoundTimer(id);
    }),
  );
  ipc.handle("app:sound-timers-audio", (_event, patch: unknown) => guard(() => runtime.saveSoundTimerAudio(asSoundTimerAudio(patch))));
  ipc.handle("app:alert-volume", (_event, volume: unknown) => guard(() => runtime.saveAlertVolume(volume)));
  ipc.handle("app:sound-timers-test", (_event, id: unknown) =>
    guard(() => {
      if (typeof id !== "string") throw new Error("Missing timer.");
      return runtime.testSoundTimer(id);
    }),
  );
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
