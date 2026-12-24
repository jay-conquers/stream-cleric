/**
 * Settings update actions. A check does not download. A download does not
 * restart. Quit does not install. This file does not import electron-updater
 * and it does not choose a feed URL.
 */

import { verifyUpdateBytes, type UpdateDownload, type UpdateTransport, type UpdaterLog } from "./app-updater";
import { redactError } from "../shared/redact";
import type { SettingsChangeSource } from "./settings-history";
import {
  finishQuit,
  presentUpdate,
  updateBlockedReason,
  type StreamLiveFlags,
  type UpdateMode,
  type UpdatePhase,
  type UpdateScreen,
} from "../shared/app-update";

const IDLE = "Check for updates looks at the GitHub release. Nothing downloads until Download is clicked.";

export function createUpdateSession(input: {
  version: string;
  mode: UpdateMode;
  live: () => StreamLiveFlags;
  auto: () => boolean;
  setAuto: (on: boolean, source?: SettingsChangeSource) => Promise<unknown> | unknown;
  /** The version the last Windows update replaced. Null until that file exists. */
  previousRelease?: () => string | null;
  onChange?: (screen: UpdateScreen) => void;
  /** App log. A check, a result, and an error are written here as well as shown. */
  log?: UpdaterLog;
}): {
  screen(): UpdateScreen;
  arm(ready: Promise<void>): void;
  use(transport: UpdateTransport | null): void;
  startup(): Promise<UpdateScreen>;
  check(): Promise<UpdateScreen>;
  download(): Promise<UpdateScreen>;
  restart(): Promise<UpdateScreen>;
  setAutoCheck(on: boolean, source?: SettingsChangeSource): Promise<UpdateScreen>;
  noteLive(): void;
  quit(): ReturnType<typeof finishQuit>;
} {
  let transport: UpdateTransport | null = null;
  let ready: Promise<void> = Promise.resolve();
  let started = false;
  let phase: UpdatePhase = "idle";
  let remoteVersion: string | null = null;
  let message = installable(input.mode) ? IDLE : "";
  let offer: { sha512: string; size: number } | null = null;
  let download: UpdateDownload | null = null;
  /**
   * The file the current download wrote, or is still writing. The session
   * tracks it itself and discards exactly it — never a null the transport
   * would have to guess at from its own bookkeeping.
   */
  let flightFile: string | null = null;
  let stopDownload: (() => void) | null = null;
  let published = "";
  let flight: Promise<UpdateScreen> | null = null;

  function installableMode(): boolean {
    return installable(input.mode);
  }

  function view(): UpdateScreen {
    return presentUpdate({
      version: input.version,
      mode: input.mode,
      phase,
      remoteVersion,
      message,
      autoCheck: input.auto(),
      live: input.live(),
      previousRelease: input.previousRelease?.() ?? null,
    });
  }

  function publish(): void {
    const next = JSON.stringify(view());
    if (next === published) return;
    published = next;
    input.onChange?.(view());
  }

  function refuse(text: string, next: UpdatePhase = phase): UpdateScreen {
    phase = next;
    message = text;
    publish();
    return view();
  }

  function note(level: "info" | "warn" | "error", text: string, extra?: Record<string, unknown>): void {
    input.log?.(level, text, extra);
  }

  function failureText(err: unknown, fallback: string): { shown: string; raw: string } {
    const raw = redactError(err).trim();
    return { shown: plainUpdateFailure(raw, fallback), raw: raw || fallback };
  }

  function look(): Promise<UpdateScreen> {
    if (phase === "downloading" || phase === "installing") return Promise.resolve(view());
    // A finished download waits for its restart. Checking now would discard
    // the file — and during an install that file is the one being installed.
    if (phase === "ready" && download) return Promise.resolve(view());
    if (flight) return flight;
    flight = run().finally(() => {
      flight = null;
    });
    return flight;
  }

  async function run(): Promise<UpdateScreen> {
    const blocked = updateBlockedReason(input.live());
    if (!installableMode()) return refuse(input.mode.kind === "manual-dmg" || input.mode.kind === "inactive" ? input.mode.reason : "This platform has no updater.");
    if (blocked) return refuse(blocked);
    if (!transport) {
      const text = "The update check is not available.";
      note("error", "updater error", { message: text });
      return refuse(text, "error");
    }
    if (flightFile) {
      transport.discard(flightFile);
      flightFile = null;
      download = null;
    }
    phase = "checking";
    message = "Checking…";
    note("info", "updater checking");
    publish();
    try {
      const found = await transport.check();
      const blockedNow = updateBlockedReason(input.live());
      if (blockedNow) return refuse(blockedNow, "idle");
      if (!found) {
        remoteVersion = null;
        offer = null;
        note("info", "updater not-available");
        return refuse("Up to date.", "current");
      }
      remoteVersion = found.version;
      offer = { sha512: found.sha512, size: found.size };
      phase = "available";
      message = `Update available. ${found.version} is ready to download. Download waits for a click.`;
      note("info", "updater available", { version: found.version });
      publish();
      return view();
    } catch (err) {
      const text = failureText(err, "The update check did not finish.");
      note("error", "updater error", { message: text.raw });
      return refuse(text.shown, "error");
    }
  }

  return {
    screen: view,
    arm(pending) {
      ready = pending;
    },
    use(next) {
      transport = next;
    },
    async startup() {
      if (started) return view();
      started = true;
      await ready;
      if (!input.auto()) return view();
      if (!installableMode() || updateBlockedReason(input.live())) {
        const blocked = updateBlockedReason(input.live());
        if (blocked) message = blocked;
        publish();
        return view();
      }
      return look();
    },
    check() {
      return look();
    },
    async download() {
      const blocked = updateBlockedReason(input.live());
      if (!installableMode()) return refuse(input.mode.kind === "inactive" || input.mode.kind === "manual-dmg" ? input.mode.reason : "This platform has no updater.");
      if (blocked) return refuse(blocked);
      if (phase === "downloading" || phase === "ready") return view();
      if (phase !== "available" || !offer || !transport) return refuse("Download waits until a newer release has been found.");
      const current = transport;
      const expected = offer;
      phase = "downloading";
      message = "Downloading…";
      publish();
      try {
        const got = await current.download(
          (stop) => {
            stopDownload = stop;
          },
          (file) => {
            flightFile = file;
          },
        );
        stopDownload = null;
        flightFile = got.file;
        if (updateBlockedReason(input.live())) {
          current.discard(got.file);
          flightFile = null;
          download = null;
          return refuse(`${updateBlockedReason(input.live())} The download was cancelled.`, "available");
        }
        const problem = verifyUpdateBytes(got.bytes, { url: "update", sha512: expected.sha512, size: expected.size });
        if (problem || got.sha512 !== expected.sha512 || got.size !== expected.size) {
          current.discard(got.file);
          flightFile = null;
          download = null;
          const text = problem ?? "That download does not match the published file.";
          note("error", "updater error", { message: text });
          return refuse(plainUpdateFailure(text, "The download did not finish."), "error");
        }
        download = got;
        phase = "ready";
        message = "Ready, restart to update.";
        note("info", "updater downloaded", remoteVersion ? { version: remoteVersion } : undefined);
        publish();
        return view();
      } catch (err) {
        stopDownload = null;
        const live = updateBlockedReason(input.live());
        if (live) return refuse(`${live} The download was cancelled.`, "available");
        const text = failureText(err, "The download did not finish.");
        note("error", "updater error", { message: text.raw });
        current.discard(flightFile);
        flightFile = null;
        download = null;
        return refuse(text.shown, "available");
      }
    },
    async restart() {
      const blocked = updateBlockedReason(input.live());
      if (!installableMode()) return refuse(input.mode.kind === "inactive" || input.mode.kind === "manual-dmg" ? input.mode.reason : "This platform has no updater.");
      if (blocked) return refuse(blocked);
      if (phase !== "ready" || !download || !transport) {
        const text = "Restart waits until the download has been checked.";
        note("error", "updater error", { message: text });
        return refuse(text);
      }
      const file = download;
      // From here the downloaded file is being installed. The phase says so
      // until the install settles, so a check in this window cannot discard
      // the file out from under it.
      phase = "installing";
      message = "Restarting to update.";
      publish();
      try {
        await transport.install(file, input.live());
        return view();
      } catch (err) {
        const text = failureText(err, "The update was not installed. This copy is unchanged.");
        note("error", "updater error", { message: text.raw });
        return refuse(text.shown, "ready");
      }
    },
    async setAutoCheck(on, source) {
      await input.setAuto(on, source);
      publish();
      return view();
    },
    noteLive() {
      const blocked = updateBlockedReason(input.live());
      if (phase === "downloading" && blocked) {
        stopDownload?.();
        stopDownload = null;
        transport?.discard(flightFile);
        flightFile = null;
        download = null;
        phase = "available";
        message = `${blocked} The download was cancelled.`;
      }
      publish();
    },
    quit() {
      return finishQuit();
    },
  };
}

function installable(mode: UpdateMode): boolean {
  return mode.kind === "appimage" || mode.kind === "nsis";
}

/**
 * A programmer exception is not a status line. Known sentences, including
 * electron-updater's "APPIMAGE env is not defined", stay as written.
 */
export function plainUpdateFailure(message: string, fallback: string): string {
  const text = message.trim();
  if (!text) return fallback;
  if (isRawJavaScriptError(text)) return fallback;
  return text;
}

function isRawJavaScriptError(text: string): boolean {
  if (/^(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError):/.test(text)) return true;
  if (/Cannot read propert(?:y|ies) of /.test(text)) return true;
  if (/\bis not a function\b/.test(text)) return true;
  if (/\bundefined is not\b/.test(text)) return true;
  return text.includes("\n    at ");
}
