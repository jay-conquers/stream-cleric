import path from "node:path";
import { defaultConfigGuard, type ConfigGuard } from "../../shared/config-guard";
import {
  defaultObsConnection,
  obsHostAllowed,
  type ObsConnectionFile,
} from "../../shared/obs-connection";
import { jsonObject } from "../../shared/record";
import { writePrivateJson } from "../../shared/private-file";

const USING = "the OBS WebSocket password (obs-websocket.json)";

export function obsConnectionPath(dir: string): string {
  return path.join(dir, "obs-websocket.json");
}

export function loadObsConnection(dir: string, guard: ConfigGuard = defaultConfigGuard): ObsConnectionFile {
  const file = obsConnectionPath(dir);
  const read = guard.readUserJson(file, { using: USING });
  if (read.kind !== "ok") return defaultObsConnection();
  return parseObsConnection(read.value);
}

export function parseObsConnection(value: unknown): ObsConnectionFile {
  const row = jsonObject(value) ?? {};
  const fallback = defaultObsConnection();
  const host = typeof row.host === "string" && row.host.trim() ? row.host.trim() : fallback.host;
  const port = typeof row.port === "number" && Number.isInteger(row.port) && row.port >= 1 && row.port <= 65535 ? row.port : fallback.port;
  return {
    host,
    port,
    password: typeof row.password === "string" ? row.password : "",
    connect: row.connect === true,
    allowRemote: row.allowRemote === true,
  };
}

export interface ObsConnectionPatch {
  host?: string;
  port?: number;
  password?: string;
  connect?: boolean;
  allowRemote?: boolean;
}

/** An empty password keeps the saved one. A non-local host is refused until allowRemote is set. */
export async function saveObsConnection(
  dir: string,
  patch: ObsConnectionPatch,
  guard: ConfigGuard = defaultConfigGuard,
): Promise<ObsConnectionFile> {
  const previous = loadObsConnection(dir, guard);
  const host = typeof patch.host === "string" && patch.host.trim() ? patch.host.trim() : previous.host;
  const port = typeof patch.port === "number" && Number.isInteger(patch.port) ? patch.port : previous.port;
  const allowRemote = typeof patch.allowRemote === "boolean" ? patch.allowRemote : previous.allowRemote;
  const connect = typeof patch.connect === "boolean" ? patch.connect : previous.connect;
  const password = typeof patch.password === "string" && patch.password.length > 0 ? patch.password : previous.password;
  if (port < 1 || port > 65535) throw new Error("The OBS WebSocket port has to be from 1 to 65535.");
  if (!obsHostAllowed(host, allowRemote)) {
    throw new Error("Check Allow a host that is not this computer before using that host.");
  }
  const next: ObsConnectionFile = { host, port, password, connect, allowRemote };
  const file = obsConnectionPath(dir);
  guard.assertCanReplace(file);
  const current = guard.readUserJson(file, { using: USING });
  if (current.kind === "blocked") throw new Error(current.notice);
  await writePrivateJson(file, next);
  guard.markReplaced(file);
  return next;
}
