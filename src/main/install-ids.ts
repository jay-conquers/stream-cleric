import { createHmac, randomBytes } from "node:crypto";

/**
 * The per-install secret behind media and source ids.
 *
 * A media id used to be the first 16 hex of the SHA-256 of the absolute path,
 * so an agent that could guess a directory template (a default OBS folder, the
 * OS username) could confirm it locally with no server round-trip. The id is
 * now an HMAC of the path under a secret generated once per install and kept
 * in the private `mcp.json` beside the token records. It still sorts a path
 * into one stable id within an install, so reads can hand an id back to a
 * later call, and the desk can still resolve it. Without the secret the id
 * confirms nothing.
 *
 * The active secret is set by `McpStore` as it loads. Tests and tools that
 * call the derivation directly get a process-local secret until then, which
 * keeps one process's ids consistent but is not an install's.
 */
let activeSecret = randomBytes(32).toString("hex");

/** Use the secret an install loaded or generated. A malformed value is ignored. */
export function useInstallSecret(secret: string): void {
  if (/^[0-9a-f]{64}$/i.test(secret)) activeSecret = secret;
}

/** The secret the next id derives from. Never a tool result, log field, or Settings value. */
export function installSecretForIds(): string {
  return activeSecret;
}

/** A 16-hex id for one exact stored path, derived from the per-install secret. */
function idForPath(value: string): string {
  return createHmac("sha256", activeSecret).update(value, "utf8").digest("hex").slice(0, 16);
}

/** The media id a saved path is known by. It reveals nothing about the path without the install secret. */
export function mediaIdForPath(filePath: string): string {
  return idForPath(filePath);
}

/** A source's id: derived from its saved path and never the path itself. */
export function sourceIdForPath(sourcePath: string): string {
  return idForPath(sourcePath);
}
