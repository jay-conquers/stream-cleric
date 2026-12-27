import path from "node:path";
import { BotService, type BotSnapshot, type ChannelTokenBridge } from "./service.ts";
import { startHttp } from "./http.ts";
import type { ConfigGuard } from "../../../src/shared/config-guard.ts";
import { flushDurableWrites } from "../../../src/shared/durable-write.ts";
import { BotStore } from "./store.ts";

export type { BotSnapshot, BotLoginPrompt, PlatformSection } from "./service.ts";
export type { BotCommand, BotTimer, BotFilters, FilterWord, ModLogEntry, BotAccountMode } from "./model.ts";
export type { BotChangeArea, BotChangeEntry, BotChangeOp, BotChangeVia } from "./model.ts";
export { decideChat, expandTemplate, levelAllows, dueTimers, portalBase, validateBotServerUrl, defaultFilters, normalizeRegulars } from "./model.ts";
export { importStreamElements, channelIdFromJwt } from "./se.ts";
export { previewImport, previewTwitchRewards } from "./import-preview.ts";
export { IMPORT_BODY_LIMIT, ImportTooLargeError, assertImportSize, importPayloadBytes } from "./import-limits.ts";
export { parseChatFrame, chatSubscription } from "./twitch.ts";
export { BotStore };
export type { YoutubeBotTokens } from "./store.ts";

export interface BotHandle {
  service: BotService;
  port: number;
  snapshot: () => BotSnapshot;
  close: () => Promise<void>;
}

export async function startBot(options: {
  dir: string;
  host?: string;
  port?: number;
  clientId: () => string;
  fetchImpl?: typeof fetch;
  log?: (level: "info" | "error", message: string, extra?: Record<string, string>) => void;
  bridge?: ChannelTokenBridge;
  onAccountsChanged?: () => void;
  /** Desk listener. Fired after a turn that changed the snapshot the bot page shows. */
  onSnapshot?: () => void;
  youtubeReader?: "external" | "own";
  /** Do not slide to the next port. A public URL has to stay on the port the proxy expects. */
  strictPort?: boolean;
  /** Desk selection. Omit it and a bot with no saved list connects Twitch and YouTube, not Kick. */
  enabledPlatforms?: readonly string[];
  /** File notices for this desk. Omitted callers keep the process default. */
  files?: ConfigGuard;
}): Promise<BotHandle> {
  const store = new BotStore(options.dir, options.files);
  const file = store.loadConfig();
  const host = options.host || file.bindHost || "127.0.0.1";
  const preferred = options.port || file.portalPort;
  const service = new BotService(store, {
    clientId: options.clientId,
    fetchImpl: options.fetchImpl,
    log: options.log ?? (() => {}),
    onAccountsChanged: options.onAccountsChanged,
    onSnapshot: options.onSnapshot,
    youtubeReader: options.youtubeReader,
  });
  if (options.bridge) service.setChannelTokenBridge(options.bridge);
  if (options.enabledPlatforms) await service.rememberEnabledPlatforms(options.enabledPlatforms);
  let httpServer: Awaited<ReturnType<typeof startHttp>> | null = null;
  let lastError: unknown;
  const attempts = options.strictPort ? 1 : 10;
  for (let offset = 0; offset < attempts; offset += 1) {
    try {
      httpServer = await startHttp(service, {
        host,
        port: preferred + offset,
        clientId: options.clientId,
        fetchImpl: options.fetchImpl,
        sessionFile: path.join(options.dir, "portal-sessions.json"),
        logError: (message) => (options.log ?? (() => {}))("error", message),
      });
      break;
    } catch (err) {
      lastError = err;
      if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") throw err;
    }
  }
  if (!httpServer) throw lastError instanceof Error ? lastError : new Error("Could not bind the bot portal.");
  await service.openPlatforms();
  return {
    service,
    port: httpServer.port,
    snapshot: () => service.snapshot(httpServer.port),
    close: async () => {
      await httpServer.close();
      await flushDurableWrites();
    },
  };
}
