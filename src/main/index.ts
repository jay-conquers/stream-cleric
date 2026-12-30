import { app, BrowserWindow, Menu, dialog, globalShortcut, ipcMain, nativeTheme, net, powerMonitor, protocol, safeStorage, session, shell } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { brand, readBrandEnv } from "../shared/brand";
import { configDir, currentPathHost, electronUserDataDir, fileUrl, usePathHost, type PathHost } from "../shared/paths";
import { assertAllowedExternal } from "./browser";
import { flushDurableWrites } from "../shared/durable-write";
import { bindQuitFlush } from "./quit-saves";
import { createCloseGuard, type CloseGuard } from "./highlights/close-guard";
import { readActiveJob, readActiveJobs, type ActiveJob } from "./highlights/job-state";
import { highlightsRoot, runsRoot } from "./highlights/job-store";
import { HighlightsRunIndex } from "./highlights/run-index";
import { HIGHLIGHT_STEP_LABELS, type HighlightStepId } from "../shared/highlights";
import { RendererCrashBreaker } from "./renderer-crash-breaker";
import type { McpConfirmPrompt } from "./mcp-server";
import { Runtime } from "./runtime";
import { loadHostedOverlayConfig } from "./overlay-hosted";
import { registerWindowIpc } from "./ipc/register";
import { installDeskSender, isDeskSender } from "./ipc/guard";
import { bindWindowClose, createCloseAsker, createClosePrompt, type CloseAsker, type ClosePrompt } from "./close-prompt";
import { redactError } from "../shared/redact";
import { grantRendererPermission } from "./session-permissions";
import type { Appearance } from "../shared/appearance";
import { applyDesktopShell } from "./desktop-shell";
import { themeSourceFor, windowBackground } from "./appearance";
import { pageCspResponse } from "./page-csp";
import { updateAutoOn, updateMode } from "../shared/app-update";
import { configureDesktopUpdater, packagedUpdaterPaths, readPreviousReleaseVersion, rememberPreviousRelease, updateTransport } from "./app-updater";
import { nodeAppImageLookup, pinAppImage } from "./app-image-path";
import { createUpdateSession } from "./update-session";
import { installSecretCipher, migrateSecretDirectory, osKeyStoreAvailable, secretStorageAvailable, type SecretCipher } from "../shared/secret-vault";
import { createOverlayRenderer, type OverlayPageSession } from "./highlights/thumbnail-overlay";
import { thumbnailOverlayHtml } from "./highlights/thumbnail-overlay-page";
import { OVERLAY_HEIGHT, OVERLAY_WIDTH } from "../shared/thumbnail-overlay-spec";

protocol.registerSchemesAsPrivileged([
  {
    scheme: brand.protocol,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);

// Wayland hints are Linux-only. Other platforms ignore ozone, but they should not inherit them.
if (process.platform === "linux") {
  app.commandLine.appendSwitch("ozone-platform-hint", "auto");
  app.commandLine.appendSwitch("enable-features", "WaylandWindowDecorations");
  app.setDesktopName(brand.desktopFile);
}
app.commandLine.appendSwitch("disable-renderer-backgrounding");

const earlyHost = desktopPathHost();

let win: BrowserWindow | null = null;

/**
 * Open the hidden page that renders thumbnail overlays (#913). This is the one
 * place the feature touches Electron; the page and the draw-op spec are
 * Electron-free so the same page runs in tests.
 */
async function openThumbnailOverlayPage(): Promise<OverlayPageSession> {
  const hidden = new BrowserWindow({
    show: false,
    width: OVERLAY_WIDTH,
    height: OVERLAY_HEIGHT,
    webPreferences: {
      offscreen: true,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  await hidden.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(thumbnailOverlayHtml())}`);
  return {
    execute: (script) => hidden.webContents.executeJavaScript(script, true),
    close: () => {
      if (!hidden.isDestroyed()) hidden.destroy();
    },
  };
}
let updates: ReturnType<typeof createUpdateSession> | null = null;

app.setName(brand.displayName);
app.setPath("userData", electronUserDataDir(earlyHost));
if (!app.requestSingleInstanceLock()) app.quit();
else void boot();

/**
 * The synchronous safeStorage methods are the ones that stay unavailable when
 * Linux has no keyring. The async methods still encrypt through a local key
 * file in that case, which is not the OS store. `basic_text` is that hardcoded
 * fallback, so it is left unused and the private files stay as they are.
 * The Docker bot never reaches this function.
 */
function installDesktopSecretCipher(): void {
  const linuxBackend = linuxStorageBackend();
  let encryptionAvailable = false;
  try {
    encryptionAvailable = safeStorage.isEncryptionAvailable();
  } catch {
    encryptionAvailable = false;
  }
  if (!osKeyStoreAvailable({ encryptionAvailable, platform: process.platform, linuxBackend })) {
    installSecretCipher(null);
    return;
  }
  const desktop: SecretCipher = {
    available(): boolean {
      try {
        return osKeyStoreAvailable({
          encryptionAvailable: safeStorage.isEncryptionAvailable(),
          platform: process.platform,
          linuxBackend: linuxStorageBackend(),
        });
      } catch {
        return false;
      }
    },
    encrypt(plain: string): Uint8Array {
      return safeStorage.encryptString(plain);
    },
    decrypt(blob: Uint8Array): string {
      const buffer = Buffer.isBuffer(blob) ? blob : Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
      return safeStorage.decryptString(buffer);
    },
  };
  installSecretCipher(desktop);
}

function linuxStorageBackend(): string | null {
  if (process.platform !== "linux") return null;
  const storage = safeStorage as { getSelectedStorageBackend?: () => string };
  if (typeof storage.getSelectedStorageBackend !== "function") return null;
  try {
    return storage.getSelectedStorageBackend();
  } catch {
    return null;
  }
}

async function boot(): Promise<void> {
  installDesktopShell();
  app.on("second-instance", () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  await app.whenReady();
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => grantRendererPermission(permission));
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(grantRendererPermission(permission));
  });
  registerAppProtocol();
  if (!readBrandEnv("RENDERER_URL")) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback(pageCspResponse(details.url, details.responseHeaders));
    });
  }
  const host = electronPathHost();
  usePathHost(host);
  installDesktopSecretCipher();
  try {
    const moved = await migrateSecretDirectory(configDir(host));
    if (moved.failed.length > 0) {
      console.error(`Could not protect ${moved.failed.join(", ")}. Those files were left unchanged.`);
    }
  } catch {
    console.error("Could not protect saved secrets. Existing files were left unchanged.");
  }
  const runtime = new Runtime({
    dir: configDir(host),
    version: readVersion(),
    overlayRenderer: createOverlayRenderer(openThumbnailOverlayPage),
    openExternal: async (url) => {
      await shell.openExternal(assertAllowedExternal(url));
    },
    // Fail-closed: a malformed hosted env throws here, before any server starts.
    hostedOverlay: loadHostedOverlayConfig(),
  });
  if (!secretStorageAvailable()) {
    runtime.log.error("no system key store found; logins are stored as private files only");
  }
  // Safety net: a rejected promise nobody caught is logged, not fatal.
  process.on("unhandledRejection", (err) => {
    runtime.log.error("unhandled rejection", { message: redactError(err) });
  });
  runtime.attachSender((event) => {
    if (win && !win.isDestroyed()) win.webContents.send("app:event", event);
  });
  startUpdates(runtime);
  runtime.setHooks({
    alwaysOnTop: (value) => {
      if (win && !win.isDestroyed()) win.setAlwaysOnTop(value, "floating");
    },
    appearance: (value) => applySavedAppearance(value),
    live: () => updates?.noteLive(),
  });
  installMcpConfirm(runtime);
  try {
    await runtime.start();
  } catch (err) {
    runtime.log.error("startup failed", { message: redactError(err) });
  }
  const settingsDir = path.dirname(runtime.settings.file);
  const closeGuard = createCloseGuard({
    // Read-only by construction: the index is built for this one read, and the
    // runs are answered from their manifests and the index, never from the service.
    activeJob: () => readActiveJob(runsRoot(settingsDir), new HighlightsRunIndex({ dir: highlightsRoot(settingsDir) })),
    // #824: every active run, so an older one still going at quit is marked too.
    activeJobs: () => readActiveJobs(runsRoot(settingsDir), new HighlightsRunIndex({ dir: highlightsRoot(settingsDir) })),
    // Same marking the startup watchdog applies to a crash-orphaned run. The
    // service exists by the time a close can arrive: IPC registration built it.
    markInterrupted: () => runtime.highlights().reconcileInterruptedRuns().then(() => undefined),
    ask: (job) => askCloseWithHighlights(job),
  });
  let closePrompt: ClosePrompt;
  closePrompt = createClosePrompt(() => closeGuard.ask(() => confirmWindowClose(win, () => {
    // The renderer answered a timed-out prompt late. Its save already ran,
    // so latch the close as allowed and close for real instead of dropping
    // the answer.
    closePrompt.allow();
    if (win && !win.isDestroyed()) win.close();
  })));
  createWindow(runtime, closePrompt, closeGuard);
  // The OS is going down: there is no one to answer a dialog, so the run is
  // marked and the close is allowed. Registered once, after the guard exists.
  powerMonitor.on("shutdown", () => {
    closeGuard.noteOsShutdown();
    closePrompt.allow();
  });
  registerIpc(runtime);
  wireChatShortcuts(runtime);
  const quitPending = new Set(["runtime shutdown", "final saves", "log flush"]);
  bindQuitFlush(
    app,
    async () => {
      try {
        await runtime.stop();
      } catch (err) {
        runtime.log.error("shutdown failed", { message: redactError(err) });
      } finally {
        quitPending.delete("runtime shutdown");
      }
      try {
        await flushDurableWrites();
      } catch (err) {
        runtime.log.error("could not finish saving", { message: redactError(err) });
      } finally {
        quitPending.delete("final saves");
      }
      try {
        await closeGuard.settleOnQuit();
      } catch (err) {
        // The marking must never block or break the quit.
        runtime.log.error("could not mark the highlights run interrupted", { message: redactError(err) });
      }
      await runtime.log.flush();
      quitPending.delete("log flush");
    },
    {
      onTimeout: () => {
        runtime.log.error("quit waited too long; exiting anyway", { pending: [...quitPending] });
      },
      confirm: () => closePrompt.request(),
    },
  );
  app.on("window-all-closed", () => app.quit());
}

function startUpdates(runtime: Runtime): void {
  const version = readVersion();
  const appImage = runningAppImage(runtime);
  const mode = updateMode({ packaged: app.isPackaged, platform: process.platform, appImage });
  const log = (level: "info" | "warn" | "error", message: string, extra?: Record<string, unknown>) => {
    runtime.log[level](message, extra);
  };
  const session = createUpdateSession({
    version,
    mode,
    live: () => runtime.desktopLiveFlags(),
    auto: () => updateAutoOn(runtime.settings.load().updateCheck),
    setAuto: (on, source) => runtime.settings.update({ updateCheck: on }, { source: source ?? "ui" }),
    previousRelease: () => readPreviousReleaseVersion(path.dirname(runtime.settings.file)),
    onChange: (screen) => runtime.broadcast({ type: "app-update", screen }),
    log,
  });
  updates = session;
  runtime.attachUpdates(session);
  if (mode.kind !== "appimage" && mode.kind !== "nsis") return;
  const kind = mode.kind;
  const pending = configureDesktopUpdater({
    version,
    packaged: true,
    platform: process.platform,
    appImage,
    paths: packagedUpdaterPaths({ resourcesPath: process.resourcesPath, userData: app.getPath("userData") }),
    relaunch: () => app.relaunch(),
    quit: () => app.quit(),
    log,
  })
    .then((configured) => {
      if (!configured.updater) return;
      session.use(updateTransport({
        kind,
        version,
        updater: configured.updater,
        appImage,
        quit: () => app.quit(),
        rememberPrevious: (current) => rememberPreviousRelease(path.dirname(runtime.settings.file), current),
        log,
      }));
    })
    .catch((err: unknown) => {
      runtime.log.error("updater did not start", { message: redactError(err) });
    });
  session.arm(pending);
}

/**
 * AppImageLauncher's binfmt interpreter does not set APPIMAGE. electron-updater
 * refuses the check in that case, and the refusal used to be discarded.
 * The discovered file is written into APPIMAGE before electron-updater is constructed.
 */
function runningAppImage(runtime: Runtime): string | null {
  if (process.platform !== "linux" || !app.isPackaged) return process.env.APPIMAGE ? process.env.APPIMAGE : null;
  try {
    const found = pinAppImage(nodeAppImageLookup());
    if (found) {
      runtime.log.info("updater appimage", { path: found });
      return found;
    }
  } catch (err) {
    runtime.log.error("updater error", { message: redactError(err) });
    return process.env.APPIMAGE ? process.env.APPIMAGE : null;
  }
  runtime.log.error("updater error", { message: "The AppImage file for this copy could not be found." });
  return null;
}

function requireUpdates(): NonNullable<typeof updates> {
  if (!updates) throw new Error("The update check is not available.");
  return updates;
}

function installDesktopShell(): void {
  applyDesktopShell(process.platform, app.name, {
    setAppUserModelId: (id) => {
      app.setAppUserModelId(id);
    },
    setApplicationMenu: (template) => {
      if (!template) {
        Menu.setApplicationMenu(null);
        return;
      }
      Menu.setApplicationMenu(Menu.buildFromTemplate(template));
    },
  });
}

function broadcastTheme(): void {
  if (!win || win.isDestroyed()) return;
  const dark = nativeTheme.shouldUseDarkColors;
  win.setBackgroundColor(windowBackground(dark));
  win.webContents.send("app:theme", dark ? "dark" : "light");
}

function applySavedAppearance(appearance: Appearance): void {
  nativeTheme.themeSource = themeSourceFor(appearance);
  broadcastTheme();
}

let themeChannelReady = false;

function ensureThemeChannel(): void {
  if (themeChannelReady) return;
  themeChannelReady = true;
  ipcMain.on("app:resolved-theme", (event) => {
    event.returnValue = nativeTheme.shouldUseDarkColors ? "dark" : "light";
  });
  nativeTheme.on("updated", () => {
    broadcastTheme();
  });
}

/**
 * One small window in front of the desk. The model does not confirm itself.
 * Closing the window, or the 60 second timer in the handler, does not run the call.
 * The dialogs go one at a time: a call that arrives while one is showing waits,
 * and its 60 seconds begin only when its own window is shown.
 */
function installMcpConfirm(runtime: Runtime): void {
  let dialogWin: BrowserWindow | null = null;
  let sentence = "";
  let chain = Promise.resolve();
  let answerer: ((answer: "allow" | "deny") => void) | null = null;

  ipcMain.handle("app:mcp-confirm-read", (event) => {
    if (!dialogWin || event.sender !== dialogWin.webContents) return "";
    return sentence;
  });
  ipcMain.handle("app:mcp-confirm-answer", (event, answer: unknown) => {
    if (!dialogWin || event.sender !== dialogWin.webContents) return;
    if (answer !== "allow" && answer !== "deny") return;
    answerer?.(answer);
  });

  runtime.setMcpConfirm((prompt) => {
    const run = chain.then(() => openMcpConfirm(prompt));
    chain = run.then(() => undefined, () => undefined);
    return run;
  });

  function openMcpConfirm(prompt: McpConfirmPrompt): Promise<"allow" | "deny"> {
    // A call that timed out while it waited here is never shown.
    if (prompt.signal.aborted) return Promise.resolve("deny");
    return new Promise((resolve) => {
      let settled = false;
      const done = (answer: "allow" | "deny") => {
        if (settled) return;
        settled = true;
        sentence = "";
        resolve(answer);
        if (dialogWin && !dialogWin.isDestroyed()) dialogWin.close();
      };
      sentence = prompt.sentence;
      answerer = done;
      const parent = win && !win.isDestroyed() ? win : undefined;
      const dialog = new BrowserWindow({
        parent,
        modal: parent !== undefined,
        width: 460,
        height: 230,
        useContentSize: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        show: false,
        alwaysOnTop: true,
        autoHideMenuBar: true,
        backgroundColor: windowBackground(nativeTheme.shouldUseDarkColors),
        title: brand.displayName,
        icon: iconPath(),
        webPreferences: {
          preload: path.join(__dirname, "../preload/index.cjs"),
          contextIsolation: true,
          nodeIntegration: false,
          nodeIntegrationInWorker: false,
          nodeIntegrationInSubFrames: false,
          sandbox: true,
          webSecurity: true,
          allowRunningInsecureContent: false,
        },
      });
      dialogWin = dialog;
      dialog.setMenuBarVisibility(false);
      dialog.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      dialog.webContents.on("will-navigate", (event, url) => {
        const devUrl = readBrandEnv("RENDERER_URL");
        if (url.startsWith(`${brand.protocol}://app/`)) return;
        if (devUrl && url.startsWith(devUrl)) return;
        event.preventDefault();
      });
      dialog.once("ready-to-show", () => {
        if (!dialog.isDestroyed()) {
          dialog.show();
          // The window is on screen now, so this call's confirm clock starts here.
          prompt.presented?.();
        }
      });
      dialog.on("closed", () => {
        if (dialogWin === dialog) dialogWin = null;
        if (answerer === done) answerer = null;
        done("deny");
      });
      const onAbort = () => {
        if (!dialog.isDestroyed()) dialog.close();
      };
      if (prompt.signal.aborted) onAbort();
      else prompt.signal.addEventListener("abort", onAbort, { once: true });
      const devUrl = readBrandEnv("RENDERER_URL");
      const url = !app.isPackaged && devUrl
        ? new URL("confirm.html", devUrl.endsWith("/") ? devUrl : `${devUrl}/`).href
        : `${brand.protocol}://app/confirm.html`;
      void dialog.loadURL(url);
    });
  }
}

/** The renderer answers `close` or `stay`. A sender that is not the desk window is ignored. */
function listenForCloseAnswer(onAnswer: (event: { sender: Electron.WebContents }, answer: unknown) => void): () => void {
  const handler = (event: { sender: Electron.WebContents }, answer: unknown) => onAnswer(event, answer);
  ipcMain.on("app:close-answer", handler);
  return () => ipcMain.removeListener("app:close-answer", handler);
}

let closeAsker: CloseAsker | null = null;
let closeAskerTarget: BrowserWindow | null = null;

/**
 * The warning shown while a Highlights run is still going. Closing is never
 * the default: Cancel and Escape keep the app open. The dialog is parented to
 * the desk window when there is one, so it cannot hide behind it on Windows.
 */
async function askCloseWithHighlights(job: ActiveJob): Promise<boolean> {
  const label = HIGHLIGHT_STEP_LABELS[job.step as HighlightStepId] ?? job.step;
  const stage = job.detail ? `${label}: ${job.detail}` : label;
  const options = {
    type: "question" as const,
    message: "Highlights is still running",
    detail: `“${job.sourceName}” — ${stage}. If you close now, the run stops where it is. It will show as interrupted, and you can pick it back up from Highlights next time you open the app.`,
    buttons: ["Keep working", "Close anyway"],
    defaultId: 0,
    cancelId: 0,
  };
  const parent = win && !win.isDestroyed() ? win : null;
  const answer = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  return answer.response === 1;
}

/** Ask the open page before the window goes away. A window that is already gone may close. */
function confirmWindowClose(target: BrowserWindow | null, onLateClose: () => void): Promise<boolean> {
  if (!target || target.isDestroyed()) return Promise.resolve(true);
  if (closeAskerTarget !== target || !closeAsker) {
    // The old window's asker must not outlive its window: its listener
    // stays on the shared channel, and a late "close" answer meant for
    // the new window would fire the old asker's onLateClose.
    closeAsker?.dispose();
    closeAskerTarget = target;
    closeAsker = createCloseAsker({
      send() {
        if (target.isDestroyed()) throw new Error("The window is already closed.");
        target.webContents.send("app:confirm-close");
      },
      listen(onAnswer) {
        return listenForCloseAnswer((event, answer) => onAnswer(answer, isDeskSender(event)));
      },
    }, { onLateClose });
    const asker = closeAsker;
    target.once("closed", () => {
      asker.dispose();
      if (closeAsker === asker) closeAsker = null;
      if (closeAskerTarget === target) closeAskerTarget = null;
    });
  }
  return closeAsker.ask();
}

function createWindow(runtime: Runtime, closePrompt: ClosePrompt, closeGuard: CloseGuard): void {
  const settings = runtime.settings.load();
  applySavedAppearance(settings.appearance);
  ensureThemeChannel();
  const bounds = settings.windowBounds;
  win = new BrowserWindow({
    x: bounds?.x,
    y: bounds?.y,
    width: bounds?.width ?? 1180,
    height: bounds?.height ?? 780,
    minWidth: 760,
    minHeight: 560,
    show: false,
    backgroundColor: windowBackground(nativeTheme.shouldUseDarkColors),
    title: brand.displayName,
    autoHideMenuBar: true,
    icon: iconPath(),
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: false,
    },
  });
  // Desk IPC answers only this window. The confirm dialog keeps its own
  // sender checks on its two channels.
  installDeskSender((event) => win !== null && !win.isDestroyed() && event.sender === win.webContents);
  win.setAlwaysOnTop(settings.alwaysOnTop, "floating");
  win.once("ready-to-show", () => {
    win?.show();
    void updates?.startup();
  });
  win.webContents.on("did-finish-load", () => broadcastTheme());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const blockNavigation = (event: { preventDefault: () => void }, url: string) => {
    const devUrl = readBrandEnv("RENDERER_URL");
    if (url.startsWith(`${brand.protocol}://app/`)) return;
    if (devUrl && url.startsWith(devUrl)) return;
    event.preventDefault();
  };
  win.webContents.on("will-navigate", blockNavigation);
  win.webContents.on("will-redirect", blockNavigation);
  const crashBreaker = new RendererCrashBreaker();
  win.webContents.on("render-process-gone", () => {
    if (!win || win.isDestroyed()) return;
    const wasStopped = crashBreaker.stopped;
    if (crashBreaker.recordCrash()) {
      void win.loadURL(`${brand.protocol}://app/index.html`);
      return;
    }
    if (!wasStopped) {
      runtime.log.error(
        "the app window crashed several times in a row, so it was not reloaded again; restart Stream Cleric to try again",
      );
    }
  });
  win.webContents.on("console-message", (event) => {
    const level = "level" in event ? String(event.level) : "";
    const message = "message" in event ? String(event.message) : "";
    if (level === "warning" || level === "error") runtime.log.error("renderer", { level, message });
  });
  const devUrl = readBrandEnv("RENDERER_URL");
  if (!app.isPackaged && devUrl) void win.loadURL(devUrl);
  else void win.loadURL(`${brand.protocol}://app/index.html`);

  let timer: NodeJS.Timeout | undefined;
  const remember = () => {
    if (!win || win.isDestroyed()) return;
    void runtime.settings.update({ windowBounds: win.getBounds() }).catch((err: unknown) => {
      runtime.log.error("could not save the window position", { message: redactError(err) });
    });
  };
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(remember, 400);
  };
  win.on("resize", schedule);
  win.on("move", schedule);
  bindWindowClose(win, closePrompt);
  // Windows ends a session without a window close, so no dialog can be shown.
  // Mark the run and allow the window to go, exactly as the OS shutdown path does.
  win.on("session-end", () => {
    closeGuard.noteOsShutdown();
    closePrompt.allow();
  });
}

function registerAppProtocol(): void {
  protocol.handle(brand.protocol, (request) => {
    const url = new URL(request.url);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/" || pathname === "") pathname = "/index.html";
    const root = path.normalize(path.join(__dirname, "../renderer"));
    const filePath = path.normalize(path.join(root, pathname));
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
      return new Response("Not found", { status: 404 });
    }
    return net.fetch(fileUrl(filePath));
  });
}

function registerIpc(runtime: Runtime): void {
  registerWindowIpc({ ipc: ipcMain, dialog, shell, runtime, requireUpdates });
}

function readVersion(): string {
  try {
    const raw = fs.readFileSync(path.join(app.getAppPath(), "package.json"), "utf8");
    const version = JSON.parse(raw).version;
    return typeof version === "string" ? version : "0.1.0";
  } catch {
    return "0.1.0";
  }
}

function wireChatShortcuts(runtime: Runtime): void {
  const wayland = process.platform === "linux" && (process.env.XDG_SESSION_TYPE === "wayland" || Boolean(process.env.WAYLAND_DISPLAY));
  const skipAccel = "CommandOrControl+Alt+S";
  const pauseAccel = "CommandOrControl+Alt+P";
  runtime.setShortcutHooks({
    status() {
      if (wayland) {
        return {
          supported: false,
          detail: "Wayland does not deliver these global shortcuts, so they stay off. The same shortcuts work on X11, Windows, and macOS.",
        };
      }
      return {
        supported: true,
        detail: "Ctrl+Alt+S skips the current line. Ctrl+Alt+P pauses or resumes. On macOS that is Command+Option.",
      };
    },
    apply(actions) {
      globalShortcut.unregister(skipAccel);
      globalShortcut.unregister(pauseAccel);
      const skipOk = globalShortcut.register(skipAccel, () => actions.skip());
      const pauseOk = globalShortcut.register(pauseAccel, () => actions.togglePause());
      if (!skipOk || !pauseOk) {
        globalShortcut.unregister(skipAccel);
        globalShortcut.unregister(pauseAccel);
        return { enabled: false, detail: "The system refused Ctrl+Alt+S or Ctrl+Alt+P. Another app may already own them." };
      }
      return { enabled: true, detail: "Ctrl+Alt+S skips. Ctrl+Alt+P pauses or resumes." };
    },
    clear() {
      globalShortcut.unregister(skipAccel);
      globalShortcut.unregister(pauseAccel);
    },
  });
}

function desktopPathHost(): PathHost {
  return {
    platform: process.platform,
    homedir: os.homedir(),
    env: process.env,
  };
}

function electronPathHost(): PathHost {
  const base = currentPathHost();
  const read = (name: "home" | "appData" | "documents" | "music"): string | undefined => {
    try {
      return app.getPath(name);
    } catch {
      return undefined;
    }
  };
  // Linux config and the Streaming asset default stay on os.homedir() and XDG_CONFIG_HOME.
  // Electron's appData is recorded for callers, and is not substituted into those paths.
  if (process.platform === "linux") {
    return {
      ...base,
      appData: read("appData"),
      documents: read("documents"),
      music: read("music"),
    };
  }
  return {
    ...base,
    homedir: read("home") || base.homedir,
    appData: read("appData"),
    documents: read("documents"),
    music: read("music"),
  };
}

function iconPath(): string {
  const candidates = [
    path.join(app.getAppPath(), "build/icons/256x256.png"),
    path.join(process.cwd(), "build/icons/256x256.png"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0] ?? "";
}
