import { channelIdFromJwt, previewImport, previewTwitchRewards } from "../../packages/bot/src/index.ts";
import type { ImportPreview, TwitchRewardDraft } from "../shared/import-preview.ts";

export { previewImport };
import { redact } from "../shared/redact.ts";
import { jsonObject } from "../shared/record.ts";

const SE_COMMANDS = "https://api.streamelements.com/kappa/v2/bot/commands/";
const SE_TIMERS = "https://api.streamelements.com/kappa/v2/bot/timers/";
const SE_ME = "https://api.streamelements.com/kappa/v2/channels/me";
const NIGHTBOT_COMMANDS = "https://api.nightbot.tv/1/commands";
const NIGHTBOT_TIMERS = "https://api.nightbot.tv/1/timers";

export type AccountCredential = "jwt" | "token" | "no";

/** A StreamElements JWT has three segments. A Nightbot token is one opaque string. */
export function credentialKind(value: string): AccountCredential {
  const text = value.trim();
  if (!text || text.length > 4000 || /\s/.test(text)) return "no";
  const parts = text.split(".");
  if (parts.length === 3 && parts.every((part) => part.length > 0 && /^[A-Za-z0-9_-]+$/.test(part))) return "jwt";
  if (text.length >= 20 && /^[A-Za-z0-9._~+/-]+=*$/.test(text)) return "token";
  return "no";
}

/**
 * Read commands and timers once. The token is not returned and the caller must not store it.
 * Response bodies are not copied into errors.
 */
export async function fetchAccountImport(secret: string, fetchImpl: typeof fetch = fetch): Promise<ImportPreview> {
  const kind = credentialKind(secret);
  const token = secret.trim();
  if (kind === "jwt") return stripSecret(await fetchStreamElements(token, fetchImpl), token);
  if (kind === "token") return stripSecret(await fetchNightbot(token, fetchImpl), token);
  throw new Error("Paste a StreamElements JWT or a Nightbot token. It is not saved.");
}

export async function previewTwitchLogin(
  auth: { loggedIn: boolean; userId: string | null; missingScopes: readonly string[] },
  list: (userId: string) => Promise<readonly TwitchRewardDraft[]>,
): Promise<ImportPreview> {
  if (!auth.loggedIn || !auth.userId) {
    return {
      source: "none",
      commands: [],
      timers: [],
      effects: [],
      twitchRewards: [],
      skipped: [],
      notes: ["Log in with Twitch to read channel point rewards."],
      needsReconnect: false,
    };
  }
  const missingRead = auth.missingScopes.includes("channel:read:redemptions");
  const missingManage = auth.missingScopes.includes("channel:manage:redemptions");
  if (missingRead && missingManage) {
    return {
      source: "none",
      commands: [],
      timers: [],
      effects: [],
      twitchRewards: [],
      skipped: [],
      notes: ["Reconnect Twitch to read channel point rewards. Chat and moderation keep working until you do."],
      needsReconnect: true,
    };
  }
  try {
    const rewards = await list(auth.userId);
    const preview = previewTwitchRewards(rewards);
    if (missingRead) {
      preview.notes.push("This login can list rewards, but channel:read:redemptions is missing, so redeems are not heard until you reconnect Twitch.");
    }
    return preview;
  } catch (err) {
    const message = redact(err instanceof Error ? err.message : "Twitch did not return channel point rewards.");
    if (/403|partner|affiliate/i.test(message)) {
      return {
        source: "none",
        commands: [],
        timers: [],
        effects: [],
        twitchRewards: [],
        skipped: [],
        notes: ["Twitch only lists channel point rewards for affiliate and partner channels. The login was left as it is."],
        needsReconnect: false,
      };
    }
    return {
      source: "none",
      commands: [],
      timers: [],
      effects: [],
      twitchRewards: [],
      skipped: [],
      notes: [message.slice(0, 240) || "Twitch did not return channel point rewards. The login was left as it is."],
      needsReconnect: false,
    };
  }
}

async function fetchStreamElements(jwt: string, fetchImpl: typeof fetch): Promise<ImportPreview> {
  let channel = channelIdFromJwt(jwt);
  if (!channel) {
    const me = await readJson(SE_ME, jwt, fetchImpl);
    if (!me.ok) throw new Error("StreamElements rejected that JWT. It was not saved.");
    const id = jsonObject(me.body)?._id;
    channel = typeof id === "string" && /^[a-f0-9]{24}$/i.test(id) ? id : "";
  }
  if (!channel) throw new Error("StreamElements did not say which channel this JWT belongs to. It was not saved.");
  const commands = await readJson(`${SE_COMMANDS}${channel}`, jwt, fetchImpl);
  if (!commands.ok) throw new Error("StreamElements did not return commands. The JWT was not saved.");
  const timers = await readJson(`${SE_TIMERS}${channel}`, jwt, fetchImpl);
  const preview = previewAccount(commands.body, timers.ok ? timers.body : []);
  if (preview.source === "none") preview.source = "streamelements";
  if (!timers.ok) preview.notes.push("StreamElements did not return timers. Commands can still be saved.");
  preview.notes.push("The StreamElements JWT was not saved.");
  return preview;
}

async function fetchNightbot(token: string, fetchImpl: typeof fetch): Promise<ImportPreview> {
  const commands = await readJson(NIGHTBOT_COMMANDS, token, fetchImpl);
  if (commands.status === 401 || commands.status === 403) {
    throw new Error("Nightbot rejected that token. It was not saved. The token needs the commands scope.");
  }
  if (!commands.ok) throw new Error("Nightbot did not return commands. The token was not saved.");
  const timers = await readJson(NIGHTBOT_TIMERS, token, fetchImpl);
  const preview = previewAccount(commands.body, timers.ok ? timers.body : []);
  if (preview.source === "none") preview.source = "nightbot";
  if (timers.status === 401 || timers.status === 403) {
    preview.notes.push("Nightbot did not return timers. The token may be missing the timers scope. Commands can still be saved.");
  } else if (!timers.ok) {
    preview.notes.push("Nightbot did not return timers. Commands can still be saved.");
  }
  preview.notes.push("The Nightbot token was not saved.");
  return preview;
}

async function readJson(url: string, secret: string, fetchImpl: typeof fetch): Promise<{ ok: boolean; status: number; body: unknown }> {
  if (!url.startsWith("https://api.streamelements.com/") && !url.startsWith("https://api.nightbot.tv/")) {
    throw new Error("That address is not an import source.");
  }
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      redirect: "manual",
      headers: { Authorization: `Bearer ${secret}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("The account could not be reached. Nothing was saved.");
  }
  if (response.status >= 300 && response.status < 400) throw new Error("The account sent a redirect. Nothing was saved.");
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = null;
    }
  }
  return { ok: response.ok, status: response.status, body };
}

function previewAccount(commandsBody: unknown, timersBody: unknown): ImportPreview {
  const commands = listBody(commandsBody, "commands");
  const docs = jsonObject(commandsBody);
  const fromDocs = docs && Array.isArray(docs.docs) ? docs.docs : [];
  return previewImport({ commands: commands.length > 0 ? commands : fromDocs, timers: listBody(timersBody, "timers") });
}

function listBody(body: unknown, key: "commands" | "timers"): unknown[] {
  if (Array.isArray(body)) return body;
  const row = jsonObject(body);
  if (row && Array.isArray(row[key])) return row[key];
  return [];
}

function stripSecret(preview: ImportPreview, secret: string): ImportPreview {
  const hide = (value: string): string => (secret ? value.split(secret).join("[redacted]") : value);
  return {
    ...preview,
    commands: preview.commands
      .filter((command) => !command.response.includes(secret) && !command.name.includes(secret))
      .map((command) => ({ ...command, response: hide(command.response) })),
    timers: preview.timers
      .filter((timer) => !timer.message.includes(secret) && !timer.messages.some((line) => line.includes(secret)))
      .map((timer) => ({ ...timer, message: hide(timer.message), messages: timer.messages.map(hide) })),
    skipped: preview.skipped.map(hide),
    notes: preview.notes.map(hide),
  };
}
