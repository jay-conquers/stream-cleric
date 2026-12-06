import { brand, readBrandEnv } from "../../../src/shared/brand.ts";
import { migrateLegacyHome } from "../../../src/shared/migrate-home.ts";
import { configDir, currentPathHost } from "../../../src/shared/paths.ts";
import { startBot } from "./index.ts";
import { parsePublicBaseUrl, readConfiguredPublicBase } from "./public-url.ts";

async function main(): Promise<void> {
  const explicitDir = readBrandEnv("BOT_DIR");
  if (!explicitDir) {
    try {
      migrateLegacyHome(currentPathHost());
    } catch (err) {
      console.error(err instanceof Error ? err.message : "Could not copy an existing folder into the new location. The previous folder was left as it was.");
      process.exit(1);
    }
  }
  const dir = explicitDir || configDir();
  const host = readBrandEnv("BOT_BIND") === "0.0.0.0" ? "0.0.0.0" : "127.0.0.1";
  const explicitPort = readBrandEnv("BOT_PORT");
  const rawPublic = process.env.PUBLIC_BASE_URL || readBrandEnv("PUBLIC_BASE_URL") || readBrandEnv("BOT_PUBLIC_URL") || "";
  const publicUrl = readConfiguredPublicBase();
  if (rawPublic.trim() && !parsePublicBaseUrl(rawPublic)) {
    console.log("The public URL was ignored. Use https://bot.example.com or http://localhost.");
  }
  const port = Number(explicitPort || brand.portalPort);
  const bot = await startBot({
    dir,
    host,
    port,
    strictPort: Boolean(explicitPort || publicUrl),
    clientId: () => readBrandEnv("BOT_CLIENT_ID") || process.env.TWITCH_CLIENT_ID || "",
    log: (level, message) => {
      console.log(`${new Date().toISOString()} ${level} ${message}`);
    },
  });
  await bot.service.setIdentity({
    channelLogin: readBrandEnv("BOT_CHANNEL") || undefined,
    broadcasterId: readBrandEnv("BOT_BROADCASTER_ID") || undefined,
    youtubeChannelId: readBrandEnv("BOT_YOUTUBE_CHANNEL") || undefined,
    publicUrl: publicUrl || undefined,
  });
  const snap = bot.snapshot();
  console.log(`${brand.slug} bot portal ${snap.portalUrl}`);
  console.log(`Twitch redirect ${snap.redirectUri}`);
  console.log(`YouTube redirect ${snap.youtubeRedirectUri}`);
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    void bot.close().then(
      () => process.exit(0),
      (err: unknown) => {
        console.error(err instanceof Error ? err.message : "Could not finish saving.");
        process.exit(0);
      },
    );
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  if (process.platform === "win32") process.on("SIGBREAK", shutdown);
}

void main();
