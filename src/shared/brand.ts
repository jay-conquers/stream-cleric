/**
 * Product branding for Stream Cleric.
 *
 * `readBrandEnv` reads `STREAMCLERIC_<suffix>`. An empty value is unset.
 * Overlay and portal ports stay fixed so existing OBS sources keep working.
 */
export const brand = {
  displayName: "Stream Cleric",
  slug: "stream-cleric",
  /** Preload global. A valid identifier, separate from the hyphenated slug. */
  bridgeGlobal: "streamCleric",
  productName: "Stream Cleric",
  /** Windows taskbar id. The same value is `appId` in electron-builder.yml. */
  appId: "app.streamcleric.desktop",
  /** Linux XDG config directory: `~/.config/stream-cleric`. */
  configDirName: "stream-cleric",
  /**
   * Electron userData. On Windows and macOS this is also the config directory
   * (`%APPDATA%\Stream Cleric`, `~/Library/Application Support/Stream Cleric`).
   * On Linux it stays `~/.config/Stream Cleric`, separate from the XDG config dir.
   */
  dataDirName: "Stream Cleric",
  /** `STREAMCLERIC_<suffix>`. */
  envPrefix: "STREAMCLERIC",
  flyAppName: "stream-cleric",
  flyAppFallback: "streamcleric",
  flyVolume: "stream_cleric_bot_data",
  /** Identifies this app. YouTube page fetches keep a browser user agent separately. */
  userAgent: "StreamCleric",
  desktopFile: "stream-cleric.desktop",
  executableName: "stream-cleric",
  wmClass: "stream-cleric",
  /** Loads the window. Also the scheme registered with the OS. */
  protocol: "stream-cleric",
  logFile: "stream-cleric.log",
  exportFile: "stream-cleric-bot-config.json",
  soundFolderName: "StreamCleric-Assets",
  packageName: "stream-cleric",
  botPackageName: "@stream-cleric/bot",
  relayPackageName: "@stream-cleric/relay",
  healthService: "stream-cleric",
  botHealthService: "stream-cleric-bot",
  portalCookie: "stream_cleric_portal",
  /** HMAC header on a chat-hook body. */
  signatureHeader: "x-stream-cleric-signature",
  dockerBotImage: "stream-cleric-bot",
  dockerRelayImage: "stream-cleric-relay",
  overlayPort: 4777,
  portalPort: 4788,
} as const;

/** Read `STREAMCLERIC_<suffix>`. An empty value is treated as unset. */
export function readBrandEnv(suffix: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const current = env[`${brand.envPrefix}_${suffix}`];
  if (current !== undefined && current !== "") return current;
  return undefined;
}

/** True when the brand env var is the string `1`. */
export function readBrandEnvFlag(suffix: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return readBrandEnv(suffix, env) === "1";
}
