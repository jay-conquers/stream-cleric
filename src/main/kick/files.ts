import fs from "node:fs";
import path from "node:path";
import { readBrandEnv } from "../../shared/brand";
import { parseKickClient, parseKickRelay, parseKickTokens, type KickClientFile, type KickRelayFile, type KickTokens } from "../../shared/kick/account";
import { defaultConfigGuard, type ConfigGuard } from "../../shared/config-guard";
import { tightenFile, writePrivateJson } from "../../shared/private-file";

function paths(dir: string): { client: string; tokens: string; relay: string } {
  return {
    client: path.join(dir, "kick-client.json"),
    tokens: path.join(dir, "kick-tokens.json"),
    relay: path.join(dir, "kick-relay.json"),
  };
}

export function loadKickClient(dir: string, guard: ConfigGuard = defaultConfigGuard): KickClientFile {
  const file = paths(dir);
  tightenFile(file.client);
  tightenFile(file.tokens);
  tightenFile(file.relay);
  const fromFile = parseKickClient(stored(file.client, "no saved Kick app", guard));
  return {
    clientId: readBrandEnv("KICK_CLIENT_ID")?.trim() || fromFile.clientId,
    clientSecret: readBrandEnv("KICK_CLIENT_SECRET") ?? fromFile.clientSecret,
  };
}

export function saveKickClient(dir: string, client: KickClientFile, guard: ConfigGuard = defaultConfigGuard): Promise<void> {
  const previous = loadKickClient(dir, guard);
  const clientId = client.clientId.trim();
  if (clientId && !/^[A-Za-z0-9_-]{8,80}$/.test(clientId)) throw new Error("That client ID does not look like a Kick client ID.");
  const file = paths(dir).client;
  guard.assertCanReplace(file);
  return writePrivateJson(file, {
    clientId: clientId || previous.clientId,
    clientSecret: client.clientSecret || previous.clientSecret,
  }).then(() => {
    guard.markReplaced(file);
  });
}

export function loadKickTokens(dir: string, guard: ConfigGuard = defaultConfigGuard): KickTokens | null {
  const file = paths(dir).tokens;
  tightenFile(file);
  return parseKickTokens(stored(file, "a signed-out Kick session", guard));
}

export function saveKickTokens(dir: string, tokens: KickTokens, guard: ConfigGuard = defaultConfigGuard): Promise<void> {
  const file = paths(dir).tokens;
  guard.assertCanReplace(file);
  return writePrivateJson(file, tokens).then(() => {
    guard.markReplaced(file);
  });
}

export function clearKickTokens(dir: string, guard: ConfigGuard = defaultConfigGuard): void {
  const file = paths(dir).tokens;
  if (!guard.canDelete(file)) return;
  try {
    fs.rmSync(file);
  } catch {
    // Already gone.
  }
}

export function loadKickRelay(dir: string, guard: ConfigGuard = defaultConfigGuard): KickRelayFile {
  const file = paths(dir).relay;
  tightenFile(file);
  const fromFile = parseKickRelay(stored(file, "no saved relay secret", guard));
  return { secret: readBrandEnv("KICK_RELAY_SECRET") ?? fromFile.secret };
}

export function saveKickRelay(dir: string, secret: string, guard: ConfigGuard = defaultConfigGuard): Promise<void> {
  const previous = loadKickRelay(dir, guard);
  const next = secret.trim();
  if (next && next.length < 16) throw new Error("The relay secret should be at least 16 characters.");
  const file = paths(dir).relay;
  guard.assertCanReplace(file);
  return writePrivateJson(file, { secret: next || previous.secret }).then(() => {
    guard.markReplaced(file);
  });
}

function stored(file: string, using: string, guard: ConfigGuard): unknown {
  const read = guard.readUserJson(file, { using });
  return read.kind === "ok" ? read.value : null;
}
