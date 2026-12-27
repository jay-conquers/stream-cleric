import fs from "node:fs";
import path from "node:path";
import { readBrandEnv } from "../../src/shared/brand.ts";
import { configDir } from "../../src/shared/paths.ts";
import { TOKEN_UPLOAD_WARNING, assertRemoteOrigin, tokenModeWarning } from "./token-upload.ts";
import { isSecretEnvelope, sealedUploadMessage } from "../../src/shared/secret-vault.ts";

const args = process.argv.slice(2);
const dirFlag = args.indexOf("--dir");
const urlFlag = args.indexOf("--url");
const withTokens = args.includes("--with-tokens");
const withSe = args.includes("--with-se");
const dir = dirFlag >= 0 ? args[dirFlag + 1] : configDir();
const rawOrigin = urlFlag >= 0 ? args[urlFlag + 1] : "";
const token = readBrandEnv("BOT_API_KEY") || "";

if (!rawOrigin || !token) {
  console.error("Usage: STREAMCLERIC_BOT_API_KEY=... node deploy/fly/push-config.mjs --url https://stream-cleric.fly.dev [--dir <config dir>] [--with-tokens] [--with-se]");
  process.exit(1);
}

let origin;
try {
  origin = assertRemoteOrigin(rawOrigin);
} catch (err) {
  console.error(err instanceof Error ? err.message : "The upload URL is not valid.");
  process.exit(1);
}

const config = readUpload(path.join(dir, "bot.json"));
await post("/api/import/config", {
  channelLogin: config.channelLogin,
  broadcasterId: config.broadcasterId,
  commands: config.commands,
  timers: config.timers,
  filters: config.filters,
});
console.log("uploaded commands, timers, and filters");

if (withSe) {
  // Older builds wrote the one-time StreamElements JWT to bot-secrets.json.
  // The app no longer keeps it, and the one-time flow is the only supported
  // path (#820), so this flag fails instead of reading a credential that
  // should not be on disk.
  throw new Error("--with-se no longer reads a StreamElements JWT from bot-secrets.json. Use the bot's preview/confirm import flow with a one-time token instead.");
}

if (withTokens) {
  console.warn(TOKEN_UPLOAD_WARNING);
  const tokenPath = path.join(dir, "bot-tokens.json");
  let mode = null;
  try {
    mode = fs.statSync(tokenPath).mode & 0o777;
  } catch {
    mode = null;
  }
  const modeWarning = tokenModeWarning(mode);
  if (modeWarning) console.warn(modeWarning);
  const tokens = readUpload(tokenPath);
  await post("/api/import/tokens", tokens);
  console.log("uploaded the bot Twitch session");
}

function readUpload(file) {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (isSecretEnvelope(parsed)) {
    console.error(sealedUploadMessage(path.basename(file)));
    process.exit(1);
  }
  return parsed;
}

async function post(pathname, body) {
  const response = await fetch(`${origin}${pathname}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    console.error(`${pathname} returned HTTP ${response.status}`);
    process.exit(1);
  }
}
