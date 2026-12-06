import path from "node:path";
import { validateBotServerUrl } from "../../packages/bot/src/model.ts";
import { defaultConfigGuard, type ConfigGuard } from "../shared/config-guard";
import { writePrivateJson } from "../shared/private-file";
import { asRecord } from "../shared/record";

export interface BotLink {
  mode: "embedded" | "server";
  serverUrl: string;
  adminToken: string;
}

export interface BotLinkView {
  mode: "embedded" | "server";
  serverUrl: string;
  tokenSet: boolean;
}

export function botLinkFile(dir: string): string {
  return path.join(dir, "bot-link.json");
}

export function loadBotLink(dir: string, files: ConfigGuard = defaultConfigGuard): BotLink {
  const read = files.readUserJson(botLinkFile(dir), { using: "the bot on this computer" });
  const row = read.kind === "ok" ? asRecord(read.value) : null;
  const mode = row?.mode === "server" ? "server" : "embedded";
  return {
    mode,
    serverUrl: typeof row?.serverUrl === "string" ? row.serverUrl : "",
    adminToken: typeof row?.adminToken === "string" ? row.adminToken : "",
  };
}

export function saveBotLink(
  dir: string,
  patch: { mode: "embedded" | "server"; serverUrl: string; adminToken?: string },
  files: ConfigGuard = defaultConfigGuard,
): Promise<BotLink> {
  const current = loadBotLink(dir, files);
  const serverUrl = patch.mode === "server" ? validateBotServerUrl(patch.serverUrl) : patch.serverUrl.trim();
  const adminToken = patch.adminToken && patch.adminToken.trim().length > 0 ? patch.adminToken.trim() : current.adminToken;
  if (patch.mode === "server" && adminToken.length < 16) throw new Error("The admin token needs at least 16 characters.");
  const next: BotLink = { mode: patch.mode, serverUrl, adminToken };
  const file = botLinkFile(dir);
  files.assertCanReplace(file);
  return writePrivateJson(file, next).then(() => {
    files.markReplaced(file);
    return next;
  });
}

export function botLinkView(link: BotLink): BotLinkView {
  return { mode: link.mode, serverUrl: link.serverUrl, tokenSet: link.adminToken.length >= 16 };
}

