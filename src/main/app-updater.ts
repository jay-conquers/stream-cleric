/**
 * Desktop update checks for the Linux AppImage and the Windows NSIS install.
 * The feed is the pinned GitHub provider. Fixture tests pass YAML text.
 * A packaged AppImage or NSIS install can ask electron-updater to check, and
 * that call does not download. macOS does not construct electron-updater.
 * Linux restart uses the copy in this file, not AppImageUpdater.doInstall.
 * Quit does not install.
 */

import { spawn } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CancellationToken } from "electron-updater/node_modules/builder-util-runtime";
import { load as loadYaml } from "js-yaml";
import {
  PREVIOUS_APPIMAGE_NAME,
  previousReleasePage,
  finishQuit,
  newerAppRelease,
  pinnedUpdateFeed,
  quietStream,
  updateActionProblem,
  updateChannelFile,
  updateFeedProblem,
  updateMode,
  type StreamLiveFlags,
  type UpdateFeed,
  type UpdateMode,
} from "../shared/app-update";
import { validSemver } from "../shared/widget-package";
import { jsonObject } from "../shared/record";
import { readJson, writePrivateJson } from "../shared/private-file";
import { redactError } from "../shared/redact";

export interface ParsedUpdateFile {
  url: string;
  sha512: string;
  size: number;
}

export interface ParsedUpdateManifest {
  version: string;
  file: ParsedUpdateFile;
  channelFile: "latest.yml" | "latest-linux.yml";
}

export interface UpdaterApp {
  readonly version: string;
  readonly name: string;
  readonly isPackaged: boolean;
  readonly appUpdateConfigPath: string;
  readonly userDataPath: string;
  readonly baseCachePath: string;
  whenReady(): Promise<void>;
  relaunch(): void;
  quit(): void;
  onQuit(handler: (exitCode: number) => void): void;
}

export interface DesktopUpdaterHandle {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowDowngrade: boolean;
  allowPrerelease: boolean;
  readonly channel: string | null;
  requestHeaders: unknown;
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}

export interface UpdateDownload {
  bytes: Buffer;
  file: string;
  sha512: string;
  size: number;
}

export interface UpdateTransport {
  check(): Promise<{ version: string; sha512: string; size: number } | null>;
  /** `onFile` reports the downloaded file's path as soon as the transport knows it, so the caller can discard exactly that file after a failure. */
  download(cancel: (stop: () => void) => void, onFile?: (file: string) => void): Promise<UpdateDownload>;
  discard(file: string | null): void;
  install(download: UpdateDownload, live: StreamLiveFlags): Promise<void>;
}

export type OpenDesktopUpdater = (kind: "appimage" | "nsis", app: UpdaterApp, feed: UpdateFeed) => Promise<DesktopUpdaterHandle> | DesktopUpdaterHandle;

export type UpdaterLog = (level: "info" | "warn" | "error", message: string, extra?: Record<string, unknown>) => void;

export interface ConfiguredUpdate {
  mode: UpdateMode;
  feed: UpdateFeed;
  updater: DesktopUpdaterHandle | null;
  onQuit(): ReturnType<typeof finishQuit>;
}

export interface UpdateFiles {
  exists(file: string): boolean;
  copy(from: string, to: string): void;
  remove(file: string): void;
  rename(from: string, to: string): void;
  write(file: string, data: Buffer, mode: number): void;
  chmod(file: string, mode: number): void;
}

const INCOMING_SUFFIX = ".incoming";
const BAK_SUFFIX = ".bak";

export function nodeUpdateFiles(): UpdateFiles {
  return {
    exists: (file) => fs.existsSync(file),
    copy: (from, to) => fs.copyFileSync(from, to),
    remove: (file) => fs.rmSync(file, { force: true }),
    rename: (from, to) => fs.renameSync(from, to),
    write: (file, data, mode) => fs.writeFileSync(file, data, { mode }),
    chmod: (file, mode) => fs.chmodSync(file, mode),
  };
}

export function parseUpdateManifest(yaml: string, platform: string): { ok: true; manifest: ParsedUpdateManifest } | { ok: false; reason: string } {
  const channelFile = updateChannelFile(platform);
  if (!channelFile) return { ok: false, reason: "macOS does not read an update manifest." };
  let loaded: unknown;
  try {
    loaded = loadYaml(yaml);
  } catch {
    return { ok: false, reason: "That update manifest could not be read." };
  }
  const row = jsonObject(loaded);
  if (!row || typeof row.version !== "string") return { ok: false, reason: "That update manifest has no version." };
  const extension = platform === "linux" ? ".AppImage" : ".exe";
  const file = manifestFile(row, extension);
  if (!file) return { ok: false, reason: `That update manifest has no ${extension} file with a SHA-512 and a size.` };
  return { ok: true, manifest: { version: row.version, file, channelFile } };
}

export function verifyUpdateBytes(bytes: Buffer, file: ParsedUpdateFile): string | null {
  if (!Number.isSafeInteger(file.size) || file.size !== bytes.length) return "That download does not match the published size.";
  const expected = decodeSha512(file.sha512);
  if (!expected) return "That update manifest has no SHA-512.";
  const actual = createHash("sha512").update(bytes).digest();
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return "That download does not match the published SHA-512.";
  return null;
}

export async function readLocalUpdateManifest(input: {
  currentVersion: string;
  platform: string;
  packaged: boolean;
  appImage: string | null;
  live?: StreamLiveFlags;
  readFixture: () => Promise<string> | string;
}): Promise<{ ok: true; manifest: ParsedUpdateManifest; requested: true } | { ok: false; reason: string; requested: boolean }> {
  const mode = updateMode({ packaged: input.packaged, platform: input.platform, appImage: input.appImage });
  const problem = updateActionProblem({ action: "check", userRequested: false, mode, live: input.live ?? quietStream() });
  if (problem) return { ok: false, reason: problem, requested: false };
  const yaml = await input.readFixture();
  const parsed = parseUpdateManifest(yaml, input.platform);
  if (!parsed.ok) return { ok: false, reason: parsed.reason, requested: true };
  const versionProblem = releaseVersionProblem(input.currentVersion, parsed.manifest.version);
  if (versionProblem) return { ok: false, reason: versionProblem, requested: true };
  return { ok: true, manifest: parsed.manifest, requested: true };
}

const PREVIOUS_RELEASE_FILE = "previous-release.json";

/**
 * The version written before a Windows restart. A missing file, a URL, or a
 * version that is not MAJOR.MINOR.PATCH is ignored. This file is not a feed.
 */
export function readPreviousReleaseVersion(dir: string): string | null {
  const value = readJson(path.join(dir, PREVIOUS_RELEASE_FILE));
  const record = jsonObject(value);
  const version = record && typeof record.version === "string" ? record.version : "";
  return previousReleasePage(version) ? version : null;
}

/** Remember the running version. The app does not download that release. */
export function rememberPreviousRelease(dir: string, version: string): Promise<void> {
  if (!previousReleasePage(version)) return Promise.resolve();
  return writePrivateJson(path.join(dir, PREVIOUS_RELEASE_FILE), { version });
}

/**
 * Copies the running AppImage to `StreamCleric.AppImage.previous`, replacing
 * the one previous file. A failed copy leaves the current file and any
 * existing previous file where they are.
 */
export function keepOnePreviousAppImage(appImagePath: string, files: UpdateFiles = nodeUpdateFiles()): { ok: true; previous: string } | { ok: false; reason: string } {
  const pathProblem = appImagePathProblem(appImagePath);
  if (pathProblem) return { ok: false, reason: pathProblem };
  if (!files.exists(appImagePath)) return { ok: false, reason: "The running AppImage is not there to copy." };
  const dir = path.dirname(appImagePath);
  const previous = path.join(dir, PREVIOUS_APPIMAGE_NAME);
  const incoming = `${previous}${INCOMING_SUFFIX}`;
  const bak = `${previous}${BAK_SUFFIX}`;
  try {
    if (files.exists(bak)) {
      if (files.exists(previous)) files.remove(bak);
      else files.rename(bak, previous);
    }
    files.copy(appImagePath, incoming);
  } catch {
    try {
      files.remove(incoming);
    } catch {
      // The copy already failed. Removing a partial incoming file is best effort.
    }
    return { ok: false, reason: "The previous AppImage could not be written. Restart was refused." };
  }
  try {
    if (files.exists(previous)) files.rename(previous, bak);
    files.rename(incoming, previous);
    if (files.exists(bak)) files.remove(bak);
  } catch {
    try {
      if (!files.exists(previous) && files.exists(bak)) files.rename(bak, previous);
      files.remove(incoming);
    } catch {
      // Leave the recovered previous file. The current AppImage was not replaced.
    }
    return { ok: false, reason: "The previous AppImage could not be written. Restart was refused." };
  }
  return { ok: true, previous };
}

/** Verifies a download and, on Linux only, replaces the running AppImage. */
export function applyDownloadedUpdate(input: {
  currentVersion: string;
  platform: string;
  packaged: boolean;
  appImagePath: string | null;
  manifestYaml: string;
  download: Buffer;
  userRequested: boolean;
  live?: StreamLiveFlags;
  files?: UpdateFiles;
}): { ok: true; installed: boolean; version: string; previous: string | null } | { ok: false; installed: false; reason: string } {
  const live = input.live ?? quietStream();
  const mode = updateMode({ packaged: input.packaged, platform: input.platform, appImage: input.appImagePath });
  const problem = updateActionProblem({ action: "restart", userRequested: input.userRequested, mode, live });
  if (problem) return { ok: false, installed: false, reason: problem };
  const parsed = parseUpdateManifest(input.manifestYaml, input.platform);
  if (!parsed.ok) return { ok: false, installed: false, reason: parsed.reason };
  const versionProblem = releaseVersionProblem(input.currentVersion, parsed.manifest.version);
  if (versionProblem) return { ok: false, installed: false, reason: versionProblem };
  const hashProblem = verifyUpdateBytes(input.download, parsed.manifest.file);
  if (hashProblem) return { ok: false, installed: false, reason: hashProblem };
  if (mode.kind === "nsis") {
    return { ok: true, installed: false, version: parsed.manifest.version, previous: null };
  }
  const files = input.files ?? nodeUpdateFiles();
  const appImagePath = input.appImagePath;
  if (!appImagePath) return { ok: false, installed: false, reason: "APPIMAGE is unset, so this process cannot replace the AppImage." };
  const kept = keepOnePreviousAppImage(appImagePath, files);
  if (!kept.ok) return { ok: false, installed: false, reason: kept.reason };
  const incoming = `${appImagePath}${INCOMING_SUFFIX}`;
  try {
    files.write(incoming, input.download, 0o755);
    replaceFile(files, incoming, appImagePath);
  } catch {
    try {
      files.remove(incoming);
      if (!files.exists(appImagePath)) files.copy(kept.previous, appImagePath);
    } catch {
      // The previous file is the copy to run by hand when the replace does not finish.
    }
    return { ok: false, installed: false, reason: "The new AppImage could not replace the running file." };
  }
  return { ok: true, installed: true, version: parsed.manifest.version, previous: kept.previous };
}

/**
 * The paths a packaged app hands electron-updater. electron-builder writes
 * app-update.yml into the app's resources directory, so the config path is
 * built from resourcesPath, never from the working directory. A desktop
 * launch makes the working directory the user's home folder, and a config
 * path under it fails every check with ENOENT. The cache sits under the
 * app's own userData directory for the same reason.
 */
export function packagedUpdaterPaths(input: { resourcesPath: string; userData: string }): {
  userData: string;
  cache: string;
  updateConfig: string;
} {
  return {
    userData: input.userData,
    cache: path.join(input.userData, "updater-cache"),
    updateConfig: path.join(input.resourcesPath, "app-update.yml"),
  };
}

export async function configureDesktopUpdater(input: {
  version: string;
  packaged: boolean;
  platform: string;
  appImage: string | null;
  paths?: { userData: string; cache: string; updateConfig: string };
  open?: OpenDesktopUpdater;
  onQuitRegistered?: (handler: (exitCode: number) => void) => void;
  relaunch?: () => void;
  quit?: () => void;
  /** App log. electron-updater's own logger is otherwise discarded. */
  log?: UpdaterLog;
}): Promise<ConfiguredUpdate> {
  const feed = pinnedUpdateFeed();
  const feedProblem = updateFeedProblem(feed);
  if (feedProblem) throw new Error(feedProblem);
  const mode = updateMode({ packaged: input.packaged, platform: input.platform, appImage: input.appImage });
  if (mode.kind !== "appimage" && mode.kind !== "nsis") {
    return { mode, feed, updater: null, onQuit: finishQuit };
  }
  // No working-directory fallback. Callers pass packagedUpdaterPaths, and a
  // missing paths object is a wiring error, not a reason to guess.
  if (!input.paths) throw new Error("The updater was not given its packaged paths.");
  const paths = input.paths;
  const app: UpdaterApp = {
    version: input.version,
    name: "Stream Cleric",
    isPackaged: input.packaged,
    appUpdateConfigPath: paths.updateConfig,
    userDataPath: paths.userData,
    baseCachePath: paths.cache,
    whenReady: async () => {},
    relaunch() {
      input.relaunch?.();
    },
    quit() {
      input.quit?.();
    },
    onQuit(handler) {
      input.onQuitRegistered?.(handler);
    },
  };
  const updater = await (input.open ?? openElectronUpdater)(mode.kind, app, feed);
  // electron-updater 6 (electron-builder 26) has no autoInstallEvent. false is that version's manual install.
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;
  const withEvent = updater as DesktopUpdaterHandle & { autoInstallEvent?: string };
  if ("autoInstallEvent" in updater) withEvent.autoInstallEvent = "manual";
  if (updater.channel != null) updater.allowDowngrade = false;
  bindUpdaterLog(updater, input.log);
  return {
    mode,
    feed,
    updater,
    onQuit: finishQuit,
  };
}

/**
 * The packaged Linux and Windows check. Tests pass a fake updater.
 * Linux install copies one previous AppImage, then starts the APPIMAGE path.
 * It does not call AppImageUpdater.doInstall, which deletes the running file
 * without keeping StreamCleric.AppImage.previous.
 */
export function updateTransport(input: {
  kind: "appimage" | "nsis";
  version: string;
  updater: DesktopUpdaterHandle;
  appImage: string | null;
  quit: () => void;
  spawnApp?: (file: string) => void;
  /** Writes the running version before Windows quits into the installer. It does not download that release. */
  rememberPrevious?: (version: string) => Promise<void> | void;
  /** App log. A replacement AppImage that fails to start is written here. */
  log?: UpdaterLog;
}): UpdateTransport {
  let offer: { version: string; sha512: string; size: number } | null = null;
  return {
    async check() {
      const result = (await input.updater.checkForUpdates()) as {
        isUpdateAvailable?: boolean;
        updateInfo?: { version?: string; files?: Array<{ sha512?: string; size?: number }> };
      } | null;
      // A missing APPIMAGE makes AppImageUpdater return null and log nothing the app can see.
      if (result == null) {
        throw new Error(
          input.kind === "appimage"
            ? "The update check did not run because the AppImage path was not available."
            : "The update check did not run.",
        );
      }
      if (!result.isUpdateAvailable) return null;
      const version = result.updateInfo?.version;
      const file = result.updateInfo?.files?.[0];
      const size = file?.size;
      if (!version || !file?.sha512 || size === undefined || !Number.isSafeInteger(size)) {
        throw new Error("That update manifest has no SHA-512.");
      }
      if (!newerAppRelease(input.version, version)) return null;
      offer = { version, sha512: file.sha512, size };
      return offer;
    },
    async download(cancel, onFile) {
      const token = new CancellationToken();
      cancel(() => token.cancel());
      const paths = await downloadWith(input.updater, token);
      const file = paths.find((item) => item.length > 0);
      if (!file || !offer) throw new Error("The download did not finish.");
      onFile?.(file);
      // The size is judged from the stat, so a wrong-sized download is
      // refused before its bytes are read into memory.
      const stat = await fs.promises.stat(file);
      if (stat.size !== offer.size) throw new Error("That download does not match the published size.");
      return { bytes: await fs.promises.readFile(file), file, sha512: offer.sha512, size: offer.size };
    },
    discard(file) {
      // Only the file the caller names. Guessing at the last download here
      // could delete a file a newer flow is relying on.
      if (!file) return;
      fs.rmSync(file, { force: true });
    },
    async install(download, live) {
      const problem = verifyUpdateBytes(download.bytes, { url: "update", sha512: download.sha512, size: download.size });
      if (problem) throw new Error(problem);
      if (input.kind === "nsis") {
        await input.rememberPrevious?.(input.version);
        input.updater.quitAndInstall(false, true);
        return;
      }
      const version = offer?.version;
      if (!version || !input.appImage) throw new Error("APPIMAGE is unset, so this process cannot replace the AppImage.");
      const name = `StreamCleric-${version}.AppImage`;
      const applied = applyDownloadedUpdate({
        currentVersion: input.version,
        platform: "linux",
        packaged: true,
        appImagePath: input.appImage,
        manifestYaml: manifestYaml(version, name, download),
        download: download.bytes,
        userRequested: true,
        live,
      });
      if (!applied.ok) throw new Error(applied.reason);
      if (download.file !== input.appImage) fs.rmSync(download.file, { force: true });
      (input.spawnApp ?? ((file: string) => spawnAppImage(file, input.log)))(input.appImage);
      input.quit();
    },
  };
}

function manifestYaml(version: string, name: string, download: UpdateDownload): string {
  return [
    `version: ${version}`,
    "files:",
    `  - url: ${name}`,
    `    sha512: ${download.sha512}`,
    `    size: ${download.size}`,
  ].join("\n");
}

function downloadWith(updater: DesktopUpdaterHandle, token: CancellationToken): Promise<string[]> {
  const download = (updater as { downloadUpdate?: (cancellationToken?: CancellationToken) => Promise<string[]> }).downloadUpdate;
  if (!download) return Promise.reject(new Error("The download did not finish."));
  return download.call(updater, token);
}

function spawnAppImage(file: string, log?: UpdaterLog): void {
  const child = spawn(file, [], { detached: true, stdio: "ignore" });
  // Without a listener, a failed start throws as an uncaught exception after
  // the file swap. Logged, it is a report the streamer can act on.
  child.on("error", (err) => {
    log?.("error", "updater error", { message: redactError(err) });
  });
  child.unref();
}

/**
 * Writes checking, available, not-available, download progress, downloaded, and error.
 * Also forwards electron-updater's logger, which is where a missing APPIMAGE is reported.
 */
function bindUpdaterLog(updater: DesktopUpdaterHandle, log: UpdaterLog | undefined): void {
  if (!log) return;
  const target = updater as DesktopUpdaterHandle & {
    on?: (event: string, listener: (...args: unknown[]) => void) => void;
    logger?: { info(message?: unknown): void; warn(message?: unknown): void; error(message?: unknown): void } | null;
  };
  if ("logger" in updater) target.logger = updaterLogger(log);
  if (typeof target.on !== "function") return;
  target.on("checking-for-update", () => log("info", "updater checking"));
  target.on("update-available", (info) => log("info", "updater available", versionExtra(info)));
  target.on("update-not-available", (info) => log("info", "updater not-available", versionExtra(info)));
  target.on("download-progress", (progress) => log("info", "updater download progress", percentExtra(progress)));
  target.on("update-downloaded", (info) => log("info", "updater downloaded", versionExtra(info)));
  target.on("error", (err) => log("error", "updater error", { message: redactError(err) }));
}

function updaterLogger(log: UpdaterLog): { info(message?: unknown): void; warn(message?: unknown): void; error(message?: unknown): void } {
  const write = (level: "info" | "warn" | "error", message?: unknown) => {
    const text = typeof message === "string" ? message : message == null ? "" : String(message);
    if (!text) return;
    log(level, `updater ${text}`);
  };
  return {
    info: (message) => write("info", message),
    warn: (message) => write("warn", message),
    error: (message) => write("error", message),
  };
}

function versionExtra(info: unknown): Record<string, unknown> | undefined {
  const row = jsonObject(info);
  return row && typeof row.version === "string" ? { version: row.version } : undefined;
}

function percentExtra(progress: unknown): Record<string, unknown> | undefined {
  const row = jsonObject(progress);
  return row && typeof row.percent === "number" ? { percent: row.percent } : undefined;
}

async function openElectronUpdater(kind: "appimage" | "nsis", app: UpdaterApp, feed: UpdateFeed): Promise<DesktopUpdaterHandle> {
  const [{ AppImageUpdater, NoOpLogger, NsisUpdater }, http] = await Promise.all([
    import("electron-updater"),
    import("electron-updater/out/electronHttpExecutor"),
  ]);
  // Passing an app adapter makes electron-updater skip ElectronHttpExecutor and
  // store null. setFeedURL copies that null onto GitHubProvider, and the next
  // check throws "Cannot read properties of null (reading 'request')".
  // The feed is applied after the executor exists, so the provider keeps it.
  const updater = kind === "appimage" ? new AppImageUpdater(null, app) : new NsisUpdater(null, app);
  const hosted = updater as unknown as DesktopUpdaterHandle & {
    httpExecutor: InstanceType<typeof http.ElectronHttpExecutor> | null;
    setFeedURL: (options: UpdateFeed) => void;
    emit: (event: "login", authInfo: unknown, callback: (username: string, password: string) => void) => boolean;
  };
  hosted.httpExecutor = new http.ElectronHttpExecutor((authInfo, callback) => {
    hosted.emit("login", authInfo, callback);
  });
  hosted.setFeedURL(feed);
  updater.logger = new NoOpLogger();
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;
  return updater;
}

function releaseVersionProblem(current: string, candidate: string): string | null {
  if (!validSemver(candidate)) return "That release version is not MAJOR.MINOR.PATCH.";
  if (!newerAppRelease(current, candidate)) return "That release is not newer than this build.";
  return null;
}

function manifestFile(row: Record<string, unknown>, extension: string): ParsedUpdateFile | null {
  const listed = Array.isArray(row.files) ? row.files : [];
  const matches: ParsedUpdateFile[] = [];
  for (const item of listed) {
    const parsed = oneFile(item, extension);
    if (parsed) matches.push(parsed);
  }
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) return null;
  const legacy = oneFile({ url: row.path, sha512: row.sha512, size: row.size }, extension);
  return legacy;
}

function oneFile(value: unknown, extension: string): ParsedUpdateFile | null {
  const row = jsonObject(value);
  if (!row || typeof row.url !== "string" || typeof row.sha512 !== "string") return null;
  if (!installerName(row.url, extension)) return null;
  if (typeof row.size !== "number" || !Number.isSafeInteger(row.size) || row.size < 1) return null;
  if (!decodeSha512(row.sha512)) return null;
  return { url: row.url, sha512: row.sha512, size: row.size };
}

function installerName(name: string, extension: string): boolean {
  if (name !== path.posix.basename(name) || name !== path.win32.basename(name)) return false;
  if (name.includes("..") || name.startsWith(".")) return false;
  return name.endsWith(extension);
}

function decodeSha512(value: string): Buffer | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) return null;
  const decoded = Buffer.from(value, "base64");
  if (decoded.length !== 64) return null;
  if (decoded.toString("base64") !== value) return null;
  return decoded;
}

function appImagePathProblem(file: string): string | null {
  if (!path.isAbsolute(file) || file.includes("\0")) return "APPIMAGE is not an absolute path.";
  if (path.basename(file) === PREVIOUS_APPIMAGE_NAME || file.endsWith(INCOMING_SUFFIX) || file.endsWith(BAK_SUFFIX)) {
    return "That path is not the running AppImage.";
  }
  return null;
}

function replaceFile(files: UpdateFiles, from: string, to: string): void {
  try {
    files.rename(from, to);
  } catch {
    files.remove(to);
    files.rename(from, to);
  }
  files.chmod(to, 0o755);
}
