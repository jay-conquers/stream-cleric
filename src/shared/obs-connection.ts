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

export interface ObsConnectionFile {
  host: string;
  port: number;
  password: string;
  connect: boolean;
  allowRemote: boolean;
}

export const OBS_DEFAULT_HOST = "127.0.0.1";
export const OBS_DEFAULT_PORT = 4455;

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
