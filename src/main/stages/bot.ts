import path from "node:path";
import { brand } from "../../shared/brand";
import { startBot } from "../../../packages/bot/src/index.ts";
import { loadBotLink } from "../bot-link";
import { youtubeDesk } from "../youtube/desk";
import type { AppContext, StageModule } from "./types";

export async function startEmbeddedBot(ctx: AppContext): Promise<void> {
  if (ctx.host.bot) return;
  let lastSnapshot = "";
  const publishBot = () => {
    const snapshot = ctx.host.bot?.snapshot();
    if (!snapshot) return;
    const json = JSON.stringify(snapshot);
    if (json === lastSnapshot) return;
    lastSnapshot = json;
    ctx.emit({ type: "bot", snapshot });
  };
  const settings = ctx.settings.load();
  const dir = path.dirname(ctx.settings.file);
  const desk = youtubeDesk(dir);
  ctx.host.bot = await startBot({
    dir,
    enabledPlatforms: settings.platforms.enabled,
    clientId: () => ctx.settings.load().twitchClientId,
    bridge: {
      loadTwitch: () => {
        const tokens = ctx.tokens.current;
        return tokens ? { ...tokens } : null;
      },
      saveTwitch: (tokens) => ctx.tokens.save(tokens),
      loadYoutube: () => desk.current(),
      saveYoutube: (tokens) => desk.replace(tokens),
    },
    log: (level, message, extra) => {
      if (level === "error") ctx.log.error(message, extra);
      else ctx.log.info(message, extra);
    },
    onAccountsChanged: () => ctx.youtubeAuthChanged?.(),
    onSnapshot: () => publishBot(),
    youtubeReader: "external",
    files: ctx.host.files,
  });
  await ctx.host.bot.service.setIdentity({
    channelLogin: settings.twitchChannel,
    broadcasterId: ctx.auth.state().userId ?? "",
    youtubeChannelId: settings.youtubeChannelId,
  });
}

export async function stopEmbeddedBot(ctx: AppContext): Promise<void> {
  await ctx.host.bot?.close();
  ctx.host.bot = null;
}

export const botStage: StageModule = {
  id: "bot",
  async start(ctx: AppContext) {
    ctx.host.botContext = ctx;
    const link = loadBotLink(path.dirname(ctx.settings.file), ctx.host.files);
    ctx.host.botAuth?.();
    ctx.host.botAuth = ctx.auth.addListener(() => {
      const handle = ctx.host.bot;
      if (!handle) return;
      const state = ctx.auth.state();
      const userId = state.userId ?? "";
      const configured = ctx.settings.load().twitchChannel;
      const channelLogin = configured || (state.loggedIn ? state.login ?? "" : "");
      const snap = handle.snapshot();
      const patch: { broadcasterId?: string; channelLogin?: string } = {};
      if (userId && userId !== snap.broadcasterId) patch.broadcasterId = userId;
      if (!configured && channelLogin && channelLogin !== snap.channelLogin) patch.channelLogin = channelLogin;
      // setIdentity updates the bot in memory and returns the config write. This listener does not wait for the file.
      if (patch.broadcasterId || patch.channelLogin) void handle.service.setIdentity(patch);
    });
    if (link.mode === "server") {
      ctx.log.info("bot is server-connected", { url: link.serverUrl });
      return;
    }
    await startEmbeddedBot(ctx);
  },
  async stop(ctx: AppContext) {
    ctx.host.botAuth?.();
    ctx.host.botAuth = null;
    await stopEmbeddedBot(ctx);
    ctx.host.botContext = null;
  },
};

export async function useEmbeddedBot(ctx: AppContext): Promise<void> {
  if (!ctx.host.botContext) throw new Error(`${brand.displayName} is still starting.`);
  await startEmbeddedBot(ctx.host.botContext);
}
