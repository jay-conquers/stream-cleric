import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { brand } from "./brand.ts";

/**
 * Platform paths for the desktop app and the headless bot.
 *
 * Linux:
 * - config, tokens, and bot files: `$XDG_CONFIG_HOME/stream-cleric` or `~/.config/stream-cleric`
 * - Electron window data: `$XDG_CONFIG_HOME/Stream Cleric` or `~/.config/Stream Cleric`
 * - default alert media: `~/Streaming/StreamCleric-Assets/Sounds`
 *
 * Windows and macOS use one folder, because those file systems treat names
 * that differ only by case as the same directory:
 * `%APPDATA%\Stream Cleric` and `~/Library/Application Support/Stream Cleric`.
 * Default alert media is `StreamCleric-Assets/Sounds` inside Music
 * (Documents if Music is missing).
 *
 * `legacyConfigDir`, `legacyElectronUserDataDir`, and `legacyDefaultAssetFolder`
 * are the previous locations. Startup copies them when the new folder is absent.
 *
 * A saved asset folder (redeems.json `soundFolder`) is never passed through
 * these helpers. Callers only use `defaultAssetFolder` when the file has none.
 */
export interface PathHost {
  platform: NodeJS.Platform;
  homedir: string;
  env: NodeJS.ProcessEnv;
  /** `app.getPath("appData")` from the desktop app. Ignored on Linux. */
  appData?: string;
  /** `app.getPath("documents")`. */
  documents?: string;
  /** `app.getPath("music")`. */
  music?: string;
}

let activeHost: PathHost | null = null;

/** Desktop startup calls this after `app.whenReady()` so later reads see Electron's paths. */
export function usePathHost(host: PathHost | null): void {
  activeHost = host;
}

export function currentPathHost(): PathHost {
  if (activeHost) return activeHost;
  return {
    platform: process.platform,
    homedir: os.homedir(),
    env: process.env,
  };
}

export function configHome(host: PathHost = currentPathHost()): string {
  if (host.platform === "win32") {
    if (host.appData) return host.appData;
    return host.env.APPDATA || path.join(host.homedir, "AppData", "Roaming");
  }
  if (host.platform === "darwin") {
    if (host.appData) return host.appData;
    return path.join(host.homedir, "Library", "Application Support");
  }
  return host.env.XDG_CONFIG_HOME || path.join(host.homedir, ".config");
}

function appDataDirName(host: PathHost, names: { config: string; data: string }): string {
  return host.platform === "win32" || host.platform === "darwin" ? names.data : names.config;
}

/** Folder that holds settings, tokens, redeems, and the bot files. */
export function configDir(host: PathHost = currentPathHost()): string {
  return path.join(configHome(host), appDataDirName(host, { config: brand.configDirName, data: brand.dataDirName }));
}

/** Electron `userData`. On Linux this is `~/.config/Stream Cleric`, separate from `~/.config/stream-cleric`. */
export function electronUserDataDir(host: PathHost = currentPathHost()): string {
  if (host.platform === "win32" || host.platform === "darwin") return configDir(host);
  return path.join(configHome(host), brand.dataDirName);
}

/**
 * Default folder for alert sounds and videos when redeems.json has no `soundFolder`.
 * Linux is `~/Streaming/StreamCleric-Assets/Sounds`. Other platforms use Music, then Documents.
 */
export function defaultAssetFolder(host: PathHost = currentPathHost()): string {
  return assetFolder(host, brand.soundFolderName);
}

/** Previous Linux config directory, or the previous single folder on Windows and macOS. */
export function legacyConfigDir(host: PathHost = currentPathHost()): string {
  return path.join(configHome(host), appDataDirName(host, { config: brand.legacy.configDirName, data: brand.legacy.dataDirName }));
}

/** Previous Electron `userData`. On Windows and macOS this is the same folder as `legacyConfigDir`. */
export function legacyElectronUserDataDir(host: PathHost = currentPathHost()): string {
  if (host.platform === "win32" || host.platform === "darwin") return legacyConfigDir(host);
  return path.join(configHome(host), brand.legacy.dataDirName);
}

/** Previous default alert-media folder. A `soundFolder` saved in redeems.json is not rewritten to this. */
export function legacyDefaultAssetFolder(host: PathHost = currentPathHost()): string {
  return assetFolder(host, brand.legacy.soundFolderName);
}

function assetFolder(host: PathHost, name: string): string {
  const tail = [name, "Sounds"];
  if (host.platform !== "win32" && host.platform !== "darwin") {
    return path.join(host.homedir, "Streaming", ...tail);
  }
  const base = host.music || host.documents || path.join(host.homedir, "Music");
  return path.join(base, ...tail);
}

/** `file:` URL for a filesystem path. Handles Windows drive letters and spaces. */
export function fileUrl(filePath: string): string {
  return pathToFileURL(filePath).href;
}
