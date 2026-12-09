import path from "node:path";
import { defaultConfigGuard, type ConfigGuard } from "../shared/config-guard";
import { writePrivateJson } from "../shared/private-file";
import { jsonObject } from "../shared/record";
import { clampAlertVolume, normalizeOverlayAudio, type OverlayAudioFile } from "../shared/overlay-audio";

const NEWER = "Overlay audio was saved by a newer Stream Cleric. It was left unchanged.";

export function overlayAudioFile(dir: string): string {
  return path.join(dir, "overlay-audio.json");
}

export function readOverlayAudio(dir: string, guard: ConfigGuard = defaultConfigGuard): OverlayAudioFile {
  const read = guard.readUserJson(overlayAudioFile(dir), { using: "full alert volume" });
  if (read.kind !== "ok") return normalizeOverlayAudio(null);
  if (newer(read.value)) return normalizeOverlayAudio(null);
  return normalizeOverlayAudio(read.value);
}

/**
 * Alert-slider state for one desk. The alerts page multiplies redeem and action
 * audio by this. Sound Timers and speech do not read it.
 */
export class OverlayAudio {
  private config: OverlayAudioFile;

  constructor(
    private readonly dir: string,
    private readonly emit: (event: unknown) => void,
    private readonly guard: ConfigGuard = defaultConfigGuard,
  ) {
    this.config = readOverlayAudio(dir, guard);
  }

  volume(): number {
    return this.config.alerts;
  }

  save(value: unknown): Promise<number> {
    const file = overlayAudioFile(this.dir);
    const current = this.guard.readUserJson(file, { using: "full alert volume" });
    if (current.kind === "blocked" || current.kind === "corrupt") throw new Error(current.notice);
    if (current.kind === "ok" && newer(current.value)) throw new Error(NEWER);
    const alerts = clampAlertVolume(value, this.config.alerts);
    return this.write({ ...this.stored(current), alerts });
  }

  saveShoutouts(value: unknown): Promise<number> {
    const file = overlayAudioFile(this.dir);
    const current = this.guard.readUserJson(file, { using: "full alert volume" });
    if (current.kind === "blocked" || current.kind === "corrupt") throw new Error(current.notice);
    if (current.kind === "ok" && newer(current.value)) throw new Error(NEWER);
    const shoutouts = clampAlertVolume(value, this.config.shoutouts);
    return this.write({ ...this.stored(current), shoutouts }).then(() => shoutouts);
  }

  shoutouts(): number {
    return this.config.shoutouts;
  }

  broadcast(): void {
    this.emit({ type: "overlay-audio", alerts: this.config.alerts, shoutouts: this.config.shoutouts });
  }

  private stored(current: { kind: string; value?: unknown }): OverlayAudioFile {
    if (current.kind === "ok" && !newer(current.value)) return normalizeOverlayAudio(current.value);
    return this.config;
  }

  private write(next: OverlayAudioFile): Promise<number> {
    const file = overlayAudioFile(this.dir);
    const previous = this.config;
    this.config = next;
    return writePrivateJson(file, this.config).then(
      () => {
        this.guard.markReplaced(file);
        this.broadcast();
        return this.config.alerts;
      },
      (err: unknown) => {
        if (this.config === next) this.config = previous;
        return Promise.reject(err);
      },
    );
  }
}

function newer(raw: unknown): boolean {
  const row = jsonObject(raw);
  if (!row || !("version" in row)) return false;
  return typeof row.version !== "number" || !Number.isInteger(row.version) || row.version > 1;
}
