/**
 * OBS WebSocket connection settings the desk is allowed to see.
 * The password stays in obs-websocket.json and is not part of this view.
 */

export interface ObsSceneInfo {
  sceneUuid: string;
  sceneName: string;
}

export interface ObsConnectionPublic {
  host: string;
  port: number;
  connect: boolean;
  allowRemote: boolean;
  hasPassword: boolean;
  connected: boolean;
  studioMode: boolean;
  scenes: ObsSceneInfo[];
  notice: string;
}

/** One GetStreamStatus reply, reduced to the counters stream health needs. */
export interface ObsStreamSample {
  /** When main received the reply (epoch ms). */
  at: number;
  active: boolean;
  reconnecting: boolean;
  /** OBS outputDuration, ms. Null when OBS did not report one. */
  durationMs: number | null;
  /** OBS outputBytes, cumulative for the current output. Null when unreported. */
  bytes: number | null;
  /** OBS outputSkippedFrames — frames the encoder dropped. Null when unreported. */
  skippedFrames: number | null;
  /** OBS outputTotalFrames. Null when unreported. */
  totalFrames: number | null;
}

/** Stream health as the desk shows it: a sample plus the derived bitrate. */
export interface ObsStreamHealth {
  /** When main last computed this (epoch ms), so the panel can tick duration. */
  at: number;
  streaming: boolean;
  reconnecting: boolean;
  durationMs: number | null;
  /** Smoothed encoder bitrate in kbps. Null until two byte samples exist, and while idle. */
  bitrateKbps: number | null;
  skippedFrames: number | null;
  totalFrames: number | null;
}

/**
 * One step of the bitrate read: kilobits per second from the byte delta
 * between two samples (bytes × 8 / ms is numerically kbps), smoothed
 * toward the previous read so the number does not jitter. Null until a
 * second sample exists; a counter that goes backwards (a fresh output)
 * restarts the read instead of showing a nonsense spike.
 */
export function nextObsBitrate(
  prev: { at: number; bytes: number } | null,
  sample: { at: number; bytes: number },
  smoothed: number | null,
): number | null {
  if (!prev) return null;
  const elapsed = sample.at - prev.at;
  if (elapsed <= 0) return smoothed;
  const delta = sample.bytes - prev.bytes;
  if (delta < 0) return null;
  const instant = (delta * 8) / elapsed;
  return smoothed === null ? instant : smoothed + 0.4 * (instant - smoothed);
}

export interface ObsConnectionFile {
  host: string;
  port: number;
  password: string;
  connect: boolean;
  allowRemote: boolean;
}

export const OBS_DEFAULT_HOST = "127.0.0.1";
export const OBS_DEFAULT_PORT = 4455;

/**
 * The port a typed field means, or undefined when it is not an integer from
 * 1 to 65535. This is the same rule the file parser and the save path enforce.
 */
export function parseObsPort(value: string | number): number | undefined {
  const port = typeof value === "number" ? value : Number(value);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined;
}

/** General (bit 0), Scenes (bit 2), and Outputs (bit 6). Meters stay off. */
export const OBS_EVENT_SUBSCRIPTIONS = (1 << 0) | (1 << 2) | (1 << 6);

export const OBS_BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 30000] as const;

export function obsBackoffMs(attempt: number): number {
  const index = Math.max(0, Math.min(OBS_BACKOFF_MS.length - 1, Math.floor(attempt)));
  return OBS_BACKOFF_MS[index] ?? 30000;
}

/** A host other than this computer is refused until the streamer allows it. */
export function obsHostAllowed(host: string, allowRemote: boolean): boolean {
  const trimmed = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (trimmed === "127.0.0.1" || trimmed === "localhost" || trimmed === "::1") return true;
  return allowRemote;
}

export function obsWebSocketUrl(host: string, port: number): string {
  const trimmed = host.trim();
  const named = trimmed.includes(":") && !trimmed.startsWith("[") ? `[${trimmed}]` : trimmed;
  return `ws://${named}:${port}`;
}

export function defaultObsConnection(): ObsConnectionFile {
  return { host: OBS_DEFAULT_HOST, port: OBS_DEFAULT_PORT, password: "", connect: false, allowRemote: false };
}

export function publicObsConnection(
  file: ObsConnectionFile,
  live: { connected: boolean; studioMode: boolean; scenes: readonly ObsSceneInfo[]; notice: string },
): ObsConnectionPublic {
  return {
    host: file.host,
    port: file.port,
    connect: file.connect,
    allowRemote: file.allowRemote,
    hasPassword: file.password.length > 0,
    connected: live.connected,
    studioMode: live.studioMode,
    scenes: live.scenes.map((scene) => ({ sceneUuid: scene.sceneUuid, sceneName: scene.sceneName })),
    notice: live.notice,
  };
}

/** Unpinned sources own audio. With none connected, the oldest pinned source does. Editor previews never do. */
export function audioOwnerIds(clients: readonly { id: string; editor: boolean; pinned: boolean; openedAt: number }[]): string[] {
  const live = clients.filter((client) => !client.editor);
  const unpinned = live.filter((client) => !client.pinned);
  if (unpinned.length > 0) return unpinned.map((client) => client.id);
  const oldest = [...live].sort((a, b) => a.openedAt - b.openedAt || a.id.localeCompare(b.id))[0];
  return oldest ? [oldest.id] : [];
}
