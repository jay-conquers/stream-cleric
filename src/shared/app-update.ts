/**
 * Update policy for the desktop app. This module compares versions and decides
 * whether a check, download, or restart is allowed. It does not read a feed
 * URL from a config file, and it does not import Node.
 */

import { jsonObject } from "./record";
import { compareSemver, validSemver } from "./widget-package";

export const UPDATE_OWNER = "jay-conquers";
export const UPDATE_REPO = "stream-cleric";
export const UPDATE_CHANNEL = "latest";
/** The release page for a manual DMG or a copy that cannot replace itself. */
export const UPDATE_RELEASE_PAGE = "https://github.com/jay-conquers/stream-cleric/releases/latest";
/** The same SmartScreen line the README already uses. */
export const SMARTSCREEN_NOTE = 'Windows SmartScreen can say "Windows protected your PC". Choose More info, then Run anyway.';
/** The same Gatekeeper line the README already uses, shortened to the click path. */
export const GATEKEEPER_NOTE = "macOS Gatekeeper can say Apple cannot verify the developer. Control-click Stream Cleric in Finder, choose Open, then Open again.";
/** The one previous AppImage kept beside the running file. */
export const PREVIOUS_APPIMAGE_NAME = "StreamCleric.AppImage.previous";

/**
 * The GitHub release page for one MAJOR.MINOR.PATCH of this repo.
 * A version that is not that shape has no page. This is not a download URL.
 */
export function previousReleasePage(version: string): string | null {
  if (!validSemver(version)) return null;
  return `https://github.com/${UPDATE_OWNER}/${UPDATE_REPO}/releases/tag/v${version}`;
}

/**
 * The one previous Windows release the dialog can open.
 * A downloaded update names the running version, because that is the install NSIS will replace.
 * After a newer build is running, the remembered version is the one that build replaced.
 * Linux keeps a file instead. The app does not download the exe.
 */
export function windowsPreviousRelease(input: {
  mode: UpdateMode["kind"];
  running: string;
  remembered: string | null;
  phase: UpdatePhase;
  remoteVersion: string | null;
}): { version: string; url: string; note: string } | null {
  if (input.mode !== "nsis") return null;
  const pending = input.remoteVersion != null
    && newerAppRelease(input.running, input.remoteVersion)
    && (input.phase === "available" || input.phase === "downloading" || input.phase === "ready");
  const version = pending
    ? input.running
    : input.remembered && newerAppRelease(input.remembered, input.running)
      ? input.remembered
      : null;
  const url = version ? previousReleasePage(version) : null;
  if (!version || !url) return null;
  return { version, url, note: `The previous release is ${version}. The app does not download it.` };
}

export interface UpdateFeed {
  provider: "github";
  owner: typeof UPDATE_OWNER;
  repo: typeof UPDATE_REPO;
  protocol: "https";
  private: false;
  releaseType: "release";
}

/** The only feed the app will use. A fork changes these constants in source. */
export function pinnedUpdateFeed(): UpdateFeed {
  return {
    provider: "github",
    owner: UPDATE_OWNER,
    repo: UPDATE_REPO,
    protocol: "https",
    private: false,
    releaseType: "release",
  };
}

/** True when `candidate` is a newer MAJOR.MINOR.PATCH than `current`. */
export function newerAppRelease(current: string, candidate: string): boolean {
  if (!validSemver(current) || !validSemver(candidate)) return false;
  return compareSemver(candidate, current) > 0;
}

export function updateChannelFile(platform: string): "latest.yml" | "latest-linux.yml" | null {
  if (platform === "win32") return "latest.yml";
  if (platform === "linux") return "latest-linux.yml";
  return null;
}

export type UpdateMode =
  | { kind: "appimage" }
  | { kind: "nsis" }
  | { kind: "manual-dmg"; reason: string }
  | { kind: "inactive"; reason: string };

export function updateMode(input: { packaged: boolean; platform: string; appImage: string | null }): UpdateMode {
  if (input.platform === "darwin") {
    return { kind: "manual-dmg", reason: "macOS updates stay a manual DMG download until the app is signed." };
  }
  if (input.platform !== "linux" && input.platform !== "win32") {
    return { kind: "inactive", reason: "This platform has no updater." };
  }
  if (!input.packaged) {
    return { kind: "inactive", reason: "An unpackaged app does not check for updates." };
  }
  if (input.platform === "linux" && !input.appImage) {
    return {
      kind: "inactive",
      reason: "This copy could not find its AppImage, so it cannot update itself. Extract-and-run and a dev run do not update in place. Open the release page to download the new version.",
    };
  }
  return input.platform === "linux" ? { kind: "appimage" } : { kind: "nsis" };
}

export interface StreamLiveFlags {
  twitchLive: boolean;
  youtubeLive: boolean;
  kickLive: boolean;
  /** Null when OBS is not connected. Streaming and recording are then unchecked. */
  obs: { streaming: boolean; recording: boolean } | null;
}

export function quietStream(): StreamLiveFlags {
  return { twitchLive: false, youtubeLive: false, kickLive: false, obs: null };
}

/** Why Download and Restart stay disabled, or null when they may run. */
export function updateBlockedReason(flags: StreamLiveFlags): string | null {
  if (flags.twitchLive) return "Twitch is live.";
  if (flags.youtubeLive) return "YouTube is live.";
  if (flags.kickLive) return "Kick is live.";
  if (flags.obs?.streaming) return "OBS is streaming.";
  if (flags.obs?.recording) return "OBS is recording.";
  return null;
}

/**
 * Shown whenever OBS is not connected.
 * A platform that is live still blocks the buttons, so that case does not say a click can restart.
 */
export function obsUncheckedNote(flags: StreamLiveFlags): string | null {
  if (flags.obs) return null;
  if (flags.twitchLive || flags.youtubeLive || flags.kickLive) return "OBS was not checked.";
  return "OBS was not checked. A stream that is live only inside OBS can still be restarted from a click.";
}

export function updateActionProblem(input: {
  action: "check" | "download" | "restart";
  userRequested: boolean;
  mode: UpdateMode;
  live: StreamLiveFlags;
}): string | null {
  if (input.action !== "check" && !input.userRequested) return "That update step waits for a click.";
  if (input.mode.kind !== "appimage" && input.mode.kind !== "nsis") return input.mode.reason;
  return updateBlockedReason(input.live);
}

/** Missing or any value other than false keeps the one startup check on. */
export function updateAutoOn(value: unknown): boolean {
  return value !== false;
}

export function streamLiveFlags(input: {
  twitchLive: boolean;
  youtubeState: string;
  kickLive: boolean;
  obs?: { streaming: boolean; recording: boolean } | null;
}): StreamLiveFlags {
  return {
    twitchLive: input.twitchLive,
    youtubeLive: input.youtubeState === "live",
    kickLive: input.kickLive,
    obs: input.obs ?? null,
  };
}

export type UpdatePhase = "idle" | "checking" | "current" | "available" | "downloading" | "ready" | "installing" | "error";

export interface UpdateScreen {
  version: string;
  mode: UpdateMode["kind"];
  phase: UpdatePhase;
  remoteVersion: string | null;
  message: string;
  autoCheck: boolean;
  canCheck: boolean;
  canDownload: boolean;
  canRestart: boolean;
  showAuto: boolean;
  blocked: string | null;
  obsNote: string | null;
  releaseUrl: string | null;
  /** Windows only. The previous release page. The app does not download that exe. */
  previousRelease: { version: string; url: string; note: string } | null;
  smartScreen: string | null;
  gatekeeper: string | null;
}

/** What Settings shows. Download and Restart stay off until a click is allowed. */
export function presentUpdate(input: {
  version: string;
  mode: UpdateMode;
  phase: UpdatePhase;
  remoteVersion: string | null;
  message: string;
  autoCheck: boolean;
  live: StreamLiveFlags;
  previousRelease?: string | null;
}): UpdateScreen {
  const installable = input.mode.kind === "appimage" || input.mode.kind === "nsis";
  const blocked = installable ? updateBlockedReason(input.live) : null;
  // A downloaded file waits for its restart, and an install is already
  // running: a fresh check would throw the file away, so Check stays off.
  const busy = input.phase === "checking" || input.phase === "downloading" || input.phase === "ready" || input.phase === "installing";
  const message = !installable
    ? modeReason(input.mode)
    : input.message.includes("cancelled")
      ? input.message
      : blocked ?? input.message;
  return {
    version: input.version,
    mode: input.mode.kind,
    phase: input.phase,
    remoteVersion: input.remoteVersion,
    message,
    autoCheck: input.autoCheck,
    canCheck: installable && !blocked && !busy,
    canDownload: installable && !blocked && input.phase === "available",
    canRestart: installable && !blocked && input.phase === "ready",
    showAuto: installable,
    blocked,
    obsNote: installable ? obsUncheckedNote(input.live) : null,
    releaseUrl: installable ? null : UPDATE_RELEASE_PAGE,
    previousRelease: windowsPreviousRelease({
      mode: input.mode.kind,
      running: input.version,
      remembered: input.previousRelease ?? null,
      phase: input.phase,
      remoteVersion: input.remoteVersion,
    }),
    smartScreen: input.mode.kind === "nsis" ? SMARTSCREEN_NOTE : null,
    gatekeeper: input.mode.kind === "manual-dmg" ? GATEKEEPER_NOTE : null,
  };
}

/** Quit never installs. There is no quit path that replaces the app. */
export function finishQuit(): { installed: false; reason: string } {
  return { installed: false, reason: "Quit does not install an update." };
}

/**
 * Rejects any feed that is not the pinned public GitHub provider.
 * The app does not read this from a file the streamer can edit.
 */
export function updateFeedProblem(feed: unknown): string | null {
  const row = jsonObject(feed);
  if (!row) return "The update feed is the GitHub provider for jay-conquers/stream-cleric.";
  if (row.provider !== "github") return "The update feed is the GitHub provider for jay-conquers/stream-cleric.";
  if (row.owner !== UPDATE_OWNER || row.repo !== UPDATE_REPO) return "The update feed is pinned to jay-conquers/stream-cleric.";
  if (row.protocol !== "https") return "The update feed has to be https.";
  if (row.private === true) return "The update feed is a public repository.";
  if (typeof row.token === "string" && row.token.length > 0) return "The update feed does not take a token.";
  if (row.host != null) return "The update feed is pinned to github.com.";
  if (row.channel != null && row.channel !== UPDATE_CHANNEL) return "The update channel is latest.";
  if (row.releaseType != null && row.releaseType !== "release") return "A prerelease is not offered.";
  if (row.url != null) return "The update feed does not take a separate URL.";
  const headers = jsonObject(row.requestHeaders);
  if (headers) {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === "authorization") return "The update feed does not send an Authorization header.";
    }
  }
  return null;
}

/** A manifest or release URL on the pinned repository. Installer CDN redirects are not feed URLs. */
export function updateFeedUrlProblem(url: string): string | null {
  const parsed = parseUrl(url);
  if (!parsed) return "That update feed is not a URL.";
  if (parsed.username || parsed.password) return "That update feed contains a username.";
  if (parsed.protocol !== "https:") return "The update feed has to be https.";
  if (blockedUpdateHost(parsed.hostname)) return "The updater does not contact streamcleric.com.";
  if (parsed.hostname !== "github.com") return "The update feed is pinned to github.com/jay-conquers/stream-cleric.";
  const path = parsed.pathname.replace(/\/+$/, "");
  const prefix = `/${UPDATE_OWNER}/${UPDATE_REPO}/releases`;
  if (path !== prefix && !path.startsWith(`${prefix}/`)) return "The update feed is pinned to github.com/jay-conquers/stream-cleric.";
  const base = path.split("/").pop() ?? "";
  if (base.endsWith(".yml") && base !== "latest.yml" && base !== "latest-linux.yml") return "The update channel is latest.";
  if ([...parsed.searchParams.keys()].some((key) => /token|authorization/i.test(key))) return "The update feed does not take a token.";
  return null;
}

/**
 * An https to http redirect is refused, except a loopback address talking to
 * itself. A public host that redirects at this computer is refused too.
 * The redirect target may be any other https host: GitHub's asset host can change.
 */
export function updateRedirectProblem(fromUrl: string, toUrl: string): string | null {
  const from = parseUrl(fromUrl);
  const to = parseUrl(toUrl);
  if (!from || !to) return "That update URL is not a usable address.";
  if (from.username || from.password || to.username || to.password) return "That update URL contains a username.";
  if (blockedUpdateHost(from.hostname) || blockedUpdateHost(to.hostname)) return "The updater does not contact streamcleric.com.";
  if (!isLoopback(from.hostname) && isLoopback(to.hostname)) return "A redirect to this computer is refused.";
  if (from.protocol === "https:" && to.protocol === "http:") return "An https to http redirect is refused.";
  if (to.protocol === "http:" && !isLoopback(to.hostname)) return "An https to http redirect is refused.";
  if (to.protocol !== "https:" && !(to.protocol === "http:" && isLoopback(from.hostname) && isLoopback(to.hostname))) {
    return "The update feed has to stay on https.";
  }
  return null;
}

function modeReason(mode: UpdateMode): string {
  return "reason" in mode ? mode.reason : "";
}

function blockedUpdateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "streamcleric.com" || host === "www.streamcleric.com" || host === "streamcleric.app" || host === "www.streamcleric.app";
}

function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "localhost" || host === "::1" || host.startsWith("127.");
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}
