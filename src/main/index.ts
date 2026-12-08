import { app, BrowserWindow, Menu, dialog, globalShortcut, ipcMain, nativeTheme, net, protocol, safeStorage, session, shell } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { brand, readBrandEnv } from "../shared/brand";
import { migrateLegacyHome } from "../shared/migrate-home";
import { configDir, currentPathHost, electronUserDataDir, fileUrl, usePathHost, type PathHost } from "../shared/paths";
import { assertAllowedExternal } from "./browser";
import { flushDurableWrites } from "../shared/durable-write";
import { bindQuitFlush } from "./quit-saves";
import { Runtime } from "./runtime";
import { redactError } from "../shared/redact";
import { readChatSoundFile } from "./chat-sound-file";
import { grantRendererPermission } from "./session-permissions";
import { asDestinations, asSettingsPatch } from "./ipc-args";
import { normalizePlacement, type RedeemMapping } from "../shared/redeems";
import type { PlatformStreamDraft, StreamEditRequest } from "../shared/stream-edit";
import type { StreamUpdate } from "../shared/types";
import { asRecord } from "../shared/record";
import type { LayoutWidget, WidgetTransform } from "../shared/overlay-layout";
import { isPreviewTestKind } from "../shared/overlay-preview";
import type { SoundTimerInput } from "../shared/sound-timers";
import type { Appearance } from "../shared/appearance";
import { applyDesktopShell } from "./desktop-shell";
import { themeSourceFor, windowBackground } from "./appearance";
import { PAGE_CSP } from "./page-csp";
import { updateAutoOn, updateMode } from "../shared/app-update";
import { configureDesktopUpdater, readPreviousReleaseVersion, rememberPreviousRelease, updateTransport } from "./app-updater";
import { nodeAppImageLookup, pinAppImage } from "./app-image-path";
import { createUpdateSession } from "./update-session";
import { installSecretCipher, migrateSecretDirectory, osKeyStoreAvailable, type SecretCipher } from "../shared/secret-vault";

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
let legacyHomeReady = true;
try {
  // Copy the previous folders before Electron creates the new userData directory.
  migrateLegacyHome(earlyHost);
} catch (err) {
  legacyHomeReady = false;
  console.error(err instanceof Error ? err.message : "Could not copy an existing folder into the new location. The previous folder was left as it was.");
}

let win: BrowserWindow | null = null;
let updates: ReturnType<typeof createUpdateSession> | null = null;

if (!legacyHomeReady) {
  // Leave the new folder uncreated so the next launch can copy again.
  app.exit(1);
} else {
  app.setName(brand.displayName);
  app.setPath("userData", electronUserDataDir(earlyHost));
  if (!app.requestSingleInstanceLock()) app.quit();
  else void boot();
}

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
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          "Content-Security-Policy": [PAGE_CSP],
        },
      });
    });
  }
  const host = electronPathHost();
  usePathHost(host);
  try {
    migrateLegacyHome(host);
  } catch (err) {
    console.error(err instanceof Error ? err.message : "Could not copy an existing folder into the new location. The previous folder was left as it was.");
    app.exit(1);
    return;
  }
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
    openExternal: async (url) => {
      await shell.openExternal(assertAllowedExternal(url));
    },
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
  createWindow(runtime);
  registerIpc(runtime);
  wireChatShortcuts(runtime);
  bindQuitFlush(app, async () => {
    try {
      await runtime.stop();
    } catch (err) {
      runtime.log.error("shutdown failed", { message: redactError(err) });
    }
    try {
      await flushDurableWrites();
    } catch (err) {
      runtime.log.error("could not finish saving", { message: redactError(err) });
    }
    await runtime.log.flush();
  });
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
    setAuto: (on) => runtime.settings.update({ updateCheck: on }),
    previousRelease: () => readPreviousReleaseVersion(path.dirname(runtime.settings.file)),
    onChange: (screen) => runtime.broadcast({ type: "app-update", screen }),
    log,
  });
  updates = session;
  if (mode.kind !== "appimage" && mode.kind !== "nsis") return;
  const kind = mode.kind;
  const pending = configureDesktopUpdater({
    version,
    packaged: true,
    platform: process.platform,
    appImage,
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

  function openMcpConfirm(prompt: { sentence: string; signal: AbortSignal }): Promise<"allow" | "deny"> {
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
        if (!dialog.isDestroyed()) dialog.show();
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

function createWindow(runtime: Runtime): void {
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
  win.webContents.on("render-process-gone", () => {
    if (win && !win.isDestroyed()) void win.loadURL(`${brand.protocol}://app/index.html`);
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
  const on = (channel: string, fn: (...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, (_event, ...args) => guard(() => fn(...args)));
  };
  ipcMain.handle("app:snapshot", () => runtime.snapshot());
  ipcMain.handle("app:send-chat", (_event, text: unknown, destinations: unknown) =>
    guard(() => {
      if (typeof text !== "string") throw new Error("Message must be text.");
      return runtime.sendChat(text, asDestinations(destinations));
    }),
  );
  on("app:moderate", (command) => runtime.moderate(command));
  ipcMain.handle("app:mentions", (_event, query: unknown) => guard(() => runtime.mentions(typeof query === "string" ? query : "")));
  ipcMain.handle("app:search-categories", (_event, query: unknown, platform: unknown) =>
    guard(() => {
      if (typeof query !== "string") return [];
      return runtime.searchCategories(query, platform === "kick" ? "kick" : "twitch");
    }),
  );
  ipcMain.handle("app:update-stream", (_event, update: unknown) =>
    guard(() => runtime.updateStream(asStreamUpdate(update))),
  );
  ipcMain.handle("app:update-streams", (_event, request: unknown) =>
    guard(() => runtime.updateStreams(asStreamEditRequest(request))),
  );
  on("app:kick-stream", () => runtime.kickStream());
  ipcMain.handle("app:update-settings", (_event, patch: unknown) =>
    guard(() => runtime.updateSettings(asSettingsPatch(patch))),
  );
  ipcMain.on("app:flush-settings", (event, patch: unknown) => {
    try {
      const pending = runtime.updateSettings(asSettingsPatch(patch));
      void pending.catch(() => undefined);
      event.returnValue = null;
    } catch (err) {
      event.returnValue = err instanceof Error ? err.message : "Could not save settings.";
    }
  });
  ipcMain.handle("app:update-screen", () => guard(() => requireUpdates().screen()));
  ipcMain.handle("app:update-check", () => guard(() => requireUpdates().check()));
  ipcMain.handle("app:update-download", () => guard(() => requireUpdates().download()));
  ipcMain.handle("app:update-restart", () => guard(() => requireUpdates().restart()));
  ipcMain.handle("app:update-auto", (_event, on: unknown) => guard(() => requireUpdates().setAutoCheck(on === true)));
  on("app:login", () => runtime.startLogin());
  ipcMain.handle("app:allow-optional-count", (_event, which: unknown) =>
    guard(async () => {
      if (which !== "twitch" && which !== "youtube") throw new Error("That count cannot be allowed.");
      return runtime.allowOptionalCount(which);
    }),
  );
  on("app:cancel-login", () => runtime.cancelLogin());
  on("app:logout", () => runtime.logout());
  ipcMain.handle("app:open-external", (_event, url: unknown) =>
    guard(async () => {
      if (typeof url !== "string") throw new Error("That link cannot be opened.");
      await shell.openExternal(assertAllowedExternal(url));
    }),
  );
  ipcMain.handle("app:always-on-top", (_event, value: unknown) =>
    guard(async () => runtime.setAlwaysOnTop(Boolean(value))),
  );
  on("app:actions-state", () => runtime.actionsState());
  ipcMain.handle("app:actions-enabled", (_event, enabled: unknown) => guard(() => runtime.actionsSetEnabled(enabled === true)));
  ipcMain.handle("app:actions-save", (_event, rules: unknown) => guard(() => runtime.actionsSave(rules)));
  on("app:actions-panic", () => runtime.actionsPanic());
  ipcMain.handle("app:actions-test", (_event, rule: unknown) => guard(() => runtime.actionsTest(rule)));
  on("app:actions-skip", () => runtime.actionsSkip());
  on("app:actions-clear", () => runtime.actionsClear());
  on("app:redeems-refresh", () => runtime.refreshRedeems());
  on("app:sound-timers-state", () => runtime.soundTimersState());
  ipcMain.handle("app:sound-timers-save", (_event, input: unknown) => guard(() => runtime.saveSoundTimer(asSoundTimerInput(input))));
  ipcMain.handle("app:sound-timers-delete", (_event, id: unknown) =>
    guard(() => {
      if (typeof id !== "string") throw new Error("Missing timer.");
      return runtime.deleteSoundTimer(id);
    }),
  );
  ipcMain.handle("app:sound-timers-audio", (_event, patch: unknown) => guard(() => runtime.saveSoundTimerAudio(asSoundTimerAudio(patch))));
  ipcMain.handle("app:alert-volume", (_event, volume: unknown) => guard(() => runtime.saveAlertVolume(volume)));
  ipcMain.handle("app:tts-card-image", () =>
    guard(async () => {
      const image = await runtime.ttsCardImage();
      if (!image) return null;
      return { mime: image.mime, bytes: image.bytes };
    }),
  );
  ipcMain.handle("app:sound-timers-test", (_event, id: unknown) =>
    guard(() => {
      if (typeof id !== "string") throw new Error("Missing timer.");
      return runtime.testSoundTimer(id);
    }),
  );
  ipcMain.handle("app:redeems-save", (_event, mapping: unknown) =>
    guard(() => runtime.saveRedeem(asMapping(mapping))),
  );
  ipcMain.handle("app:redeems-create", (_event, title: unknown, cost: unknown) =>
    guard(() => {
      if (typeof title !== "string" || typeof cost !== "number") throw new Error("Reward name and cost are required.");
      return runtime.createReward(title, cost);
    }),
  );
  ipcMain.handle("app:redeems-delete", (_event, rewardId: unknown, title: unknown) =>
    guard(() => {
      if (typeof rewardId !== "string" || typeof title !== "string") throw new Error("Missing reward.");
      return runtime.deleteReward(rewardId, title);
    }),
  );
  ipcMain.handle("app:redeems-restore", (_event, rewardId: unknown) =>
    guard(() => {
      if (typeof rewardId !== "string") throw new Error("Missing reward.");
      return runtime.restoreHiddenReward(rewardId);
    }),
  );
  ipcMain.handle("app:redeems-update", (_event, rewardId: unknown, patch: unknown) =>
    guard(() => {
      if (typeof rewardId !== "string") throw new Error("Missing reward.");
      const row = asRecord(patch) ?? {};
      return runtime.updateReward(rewardId, {
        title: typeof row.title === "string" ? row.title : undefined,
        cost: typeof row.cost === "number" ? row.cost : undefined,
        enabled: typeof row.enabled === "boolean" ? row.enabled : undefined,
      });
    }),
  );
  on("app:import-twitch", () => runtime.importTwitchPreview());
  ipcMain.handle("app:import-account", (_event, secret: unknown) =>
    guard(() => {
      if (typeof secret !== "string") throw new Error("Paste a StreamElements JWT or a Nightbot token.");
      return runtime.importAccount(secret);
    }),
  );
  on("app:import-apply", (payload) => runtime.applyImport(payload));
  ipcMain.handle("app:redeems-test", (_event, rewardId: unknown, mapping: unknown) =>
    guard(() => {
      if (typeof rewardId !== "string") throw new Error("Missing reward.");
      return runtime.testRedeem(rewardId, mapping ? asMapping(mapping) : undefined);
    }),
  );
  on("app:redeems-skip", () => runtime.skipAlert());
  on("app:redeems-clear", () => runtime.clearAlerts());
  on("app:chat-overlay-save", (preset) => runtime.saveChatPreset(preset));
  ipcMain.handle("app:chat-overlay-create", (_event, name: unknown, basedOnId: unknown) =>
    guard(() => {
      if (typeof name !== "string" || typeof basedOnId !== "string") throw new Error("Name the new preset first.");
      return runtime.createChatPreset(name, basedOnId);
    }),
  );
  ipcMain.handle("app:chat-overlay-delete", (_event, id: unknown) =>
    guard(() => {
      if (typeof id !== "string") throw new Error("Missing preset.");
      return runtime.deleteChatPreset(id);
    }),
  );
  on("app:overlay-layout-state", () => runtime.overlayLayoutState());
  ipcMain.handle("app:overlay-layout-adopt", (_event, presetId: unknown) =>
    guard(() => {
      if (typeof presetId !== "string" || !presetId.trim()) throw new Error("Pick a chat preset first.");
      return runtime.adoptOverlayLayout(presetId);
    }),
  );
  on("app:overlay-layout-screen", () => runtime.overlayLayoutScreen());
  ipcMain.handle("app:overlay-layout-commit", (_event, widgetId: unknown, transform: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
      return runtime.commitOverlayWidget(widgetId, asWidgetTransform(transform));
    }),
  );
  ipcMain.handle("app:overlay-layout-preview", (_event, widgetId: unknown, transform: unknown, live: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
      runtime.previewOverlayWidget(widgetId, asWidgetTransform(transform), live === true);
    }),
  );
  on("app:overlay-layout-settle", () => {
    runtime.settleOverlayDrag();
  });
  ipcMain.handle("app:overlay-layout-presence", (_event, widgetId: unknown, patch: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
      const row = asRecord(patch) ?? {};
      return runtime.patchOverlayWidget(widgetId, {
        locked: typeof row.locked === "boolean" ? row.locked : undefined,
        hidden: typeof row.hidden === "boolean" ? row.hidden : undefined,
      });
    }),
  );
  ipcMain.handle("app:overlay-layout-stack", (_event, order: unknown) =>
    guard(() => runtime.saveOverlayStack(asStack(order))),
  );
  ipcMain.handle("app:overlay-layout-canvas", (_event, patch: unknown) =>
    guard(() => {
      const row = asRecord(patch) ?? {};
      return runtime.setOverlayCanvas({
        snap: typeof row.snap === "boolean" ? row.snap : undefined,
        guides: typeof row.guides === "boolean" ? row.guides : undefined,
      });
    }),
  );
  ipcMain.handle("app:overlay-layout-duplicate", (_event, widgetId: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
      return runtime.duplicateOverlayWidget(widgetId);
    }),
  );
  ipcMain.handle("app:overlay-layout-add", (_event, type: unknown) =>
    guard(() => {
      if (typeof type !== "string") throw new Error("That widget is not in this library.");
      return runtime.addOverlayWidget(type);
    }),
  );
  ipcMain.handle("app:overlay-layout-remove", (_event, widgetId: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
      return runtime.removeOverlayWidget(widgetId);
    }),
  );
  ipcMain.handle("app:overlay-layout-restore", (_event, widget: unknown) =>
    guard(() => runtime.restoreOverlayWidget(asLayoutWidget(widget))),
  );
  ipcMain.handle("app:overlay-layout-settings", (_event, widgetId: unknown, settings: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
      const row = asRecord(settings);
      if (!row) throw new Error("Those settings could not be saved.");
      return runtime.saveOverlayWidgetSettings(widgetId, row);
    }),
  );
  ipcMain.handle("app:overlay-layout-goal-reset", (_event, widgetId: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not a goal.");
      return runtime.resetOverlayGoal(widgetId);
    }),
  );
  ipcMain.handle("app:overlay-layout-timer", (_event, widgetId: unknown, command: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That timer is not on this layout.");
      if (command !== "start" && command !== "pause" && command !== "reset") throw new Error("That timer command is not available.");
      runtime.commandOverlayTimer(widgetId, command);
    }),
  );
  ipcMain.handle("app:overlay-layout-preview-test", (_event, kind: unknown, onStream: unknown) =>
    guard(() => {
      if (typeof kind !== "string" || !isPreviewTestKind(kind)) throw new Error("That preview is not available.");
      runtime.previewOverlayTest(kind, onStream === true);
    }),
  );
  ipcMain.handle("app:overlay-preview-audio", (_event, on: unknown) =>
    guard(() => {
      runtime.previewOverlayAudio(on === true);
    }),
  );
  ipcMain.handle("app:overlay-widget-button", (_event, widgetId: unknown, fieldId: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
      if (typeof fieldId !== "string") throw new Error("That button is not on this widget.");
      runtime.pressOverlayWidgetButton(widgetId, fieldId);
    }),
  );
  ipcMain.handle("app:overlay-widget-logs", () =>
    guard(() => runtime.overlayWidgetLogs()),
  );
  ipcMain.handle("app:fonts", () => guard(() => runtime.listFonts()));
  ipcMain.handle("app:font-install", () =>
    guard(async () => {
      const result = await dialog.showOpenDialog({
        title: "Add a font",
        properties: ["openFile"],
        filters: [{ name: "Font", extensions: ["ttf", "otf", "woff", "woff2"] }],
      });
      if (result.canceled) return null;
      const file = result.filePaths[0];
      if (!file) return null;
      return runtime.installFont(file);
    }),
  );
  ipcMain.handle("app:overlay-layout-media", (_event, kind: unknown) =>
    guard(async () => {
      if (kind !== "image" && kind !== "video" && kind !== "sound") throw new Error("Choose an image, a video, or a sound.");
      const result = await dialog.showOpenDialog({
        title: kind === "image" ? "Choose an image" : kind === "video" ? "Choose a video" : "Choose a sound",
        properties: ["openFile"],
        filters: kind === "image"
          ? [{ name: "Image", extensions: ["png", "jpg", "jpeg", "gif", "webp"] }]
          : kind === "video"
            ? [{ name: "Video", extensions: ["mp4", "webm"] }]
            : [{ name: "Sound", extensions: ["mp3", "ogg", "wav"] }],
      });
      if (result.canceled) return null;
      const file = result.filePaths[0];
      if (!file) return null;
      const mediaId = await runtime.importOverlayMedia(file, kind);
      return { mediaId };
    }),
  );
  ipcMain.handle("app:overlay-package-file", () =>
    guard(async () => {
      const result = await dialog.showOpenDialog({
        title: "Import a package",
        properties: ["openFile"],
        filters: [{ name: "Stream Cleric package", extensions: ["sc-widget", "sc-layout"] }],
      });
      if (result.canceled) return null;
      const file = result.filePaths[0];
      if (!file) return null;
      const kind = file.toLowerCase().endsWith(".sc-layout") ? "layout" : "widget";
      const bytes = await fs.promises.readFile(file);
      return runtime.inspectOverlayPackageBytes(bytes, kind);
    }),
  );
  ipcMain.handle("app:overlay-package-folder", () =>
    guard(async () => {
      const result = await dialog.showOpenDialog({
        title: "Import a package folder",
        properties: ["openDirectory"],
      });
      if (result.canceled) return null;
      const folder = result.filePaths[0];
      if (!folder) return null;
      return runtime.inspectOverlayPackageDirectory(folder);
    }),
  );
  ipcMain.handle("app:overlay-package-url", (_event, url: unknown, digest: unknown) =>
    guard(() => {
      if (typeof url !== "string" || typeof digest !== "string") throw new Error("Paste an https URL and its sha256.");
      return runtime.inspectOverlayPackageUrl(url, digest);
    }),
  );
  ipcMain.handle("app:overlay-registry-check", () => guard(() => runtime.checkOverlayRegistries()));
  ipcMain.handle("app:overlay-registry-review", (_event, packageId: unknown) =>
    guard(() => {
      if (typeof packageId !== "string" || !packageId) throw new Error("Check for updates before installing one.");
      return runtime.reviewOverlayRegistryPackage(packageId);
    }),
  );
  ipcMain.handle("app:overlay-package-accept", (_event, token: unknown, acknowledged: unknown) =>
    guard(() => {
      if (typeof token !== "string" || !token) throw new Error("That package is no longer waiting.");
      return runtime.acceptOverlayPackage(token, acknowledged === true);
    }),
  );
  ipcMain.handle("app:overlay-package-cancel", (_event, token: unknown) =>
    guard(() => {
      if (typeof token !== "string" || !token) return;
      runtime.cancelOverlayPackage(token);
    }),
  );
  ipcMain.handle("app:overlay-package-add", (_event, packageId: unknown, version: unknown) =>
    guard(() => {
      if (typeof packageId !== "string" || typeof version !== "string") throw new Error("That package is not installed.");
      return runtime.addOverlayPackage(packageId, version);
    }),
  );
  ipcMain.handle("app:overlay-package-export-widget", (_event, widgetId: unknown) =>
    guard(async () => {
      if (typeof widgetId !== "string" || !widgetId) throw new Error("That widget is not a package.");
      const packed = await runtime.exportOverlayWidgetPackage(widgetId);
      const result = await dialog.showSaveDialog({
        title: "Export widget",
        defaultPath: packed.name,
        filters: [{ name: "Widget package", extensions: ["sc-widget"] }],
      });
      if (result.canceled || !result.filePath) return null;
      await fs.promises.writeFile(result.filePath, packed.bytes);
      return { saved: true };
    }),
  );
  ipcMain.handle("app:overlay-package-export-fonts", () =>
    guard(() => runtime.layoutExportFonts()),
  );
  ipcMain.handle("app:overlay-package-export-layout", (_event, includeFonts: unknown) =>
    guard(async () => {
      const packed = await runtime.exportOverlayLayoutPackage(includeFonts === true);
      const result = await dialog.showSaveDialog({
        title: "Export layout",
        defaultPath: packed.name,
        filters: [{ name: "Layout package", extensions: ["sc-layout"] }],
      });
      if (result.canceled || !result.filePath) return null;
      await fs.promises.writeFile(result.filePath, packed.bytes);
      return { saved: true };
    }),
  );
  ipcMain.handle("app:overlay-layout-show", (_event, layoutId: unknown) =>
    guard(() => {
      if (typeof layoutId !== "string" || !layoutId.trim()) throw new Error("That layout is not in this file.");
      return runtime.showOverlayLayout(layoutId);
    }),
  );
  on("app:overlay-layout-copy", () => runtime.copyOverlayLayout());
  ipcMain.handle("app:overlay-layout-scenes", (_event, patch: unknown) =>
    guard(() => runtime.saveOverlayScenes(asScenes(patch))),
  );
  ipcMain.handle("app:overlay-layout-primary", (_event, layoutId: unknown, platform: unknown) =>
    guard(() => {
      if (typeof layoutId !== "string" || !layoutId.trim()) throw new Error("That layout is not in this file.");
      const primary = platform === "youtube" || platform === "kick" ? platform : "twitch";
      return runtime.setOverlayPrimary(layoutId, primary);
    }),
  );
  ipcMain.handle("app:overlay-layout-everywhere", (_event, widgetId: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
      return runtime.useOverlayPositionEverywhere(widgetId);
    }),
  );
  on("app:obs-connection", () => runtime.obsConnection());
  on("app:obs-connection-save", (patch) => runtime.saveObsConnection(asObsPatch(patch)));
  on("app:tts-state", () => runtime.ttsPanel());
  ipcMain.handle("app:tts-command", (_event, command: unknown, id: unknown) =>
    guard(() => {
      if (typeof command !== "string") throw new Error("Missing TTS control.");
      return runtime.ttsCommand(command, typeof id === "string" ? id : undefined);
    }),
  );
  on("app:tts-inject", (payload) => runtime.ttsInject(payload));
  ipcMain.handle("app:tts-library", (_event, op: unknown, id: unknown) =>
    guard(() => {
      if (typeof op !== "string") throw new Error("Missing speech setup.");
      return runtime.ttsLibrary(op, typeof id === "string" ? id : "");
    }),
  );
  on("app:tts-settings", (patch) => runtime.saveTtsSettings(patch));
  on("app:bot-state", () => runtime.botState());
  on("app:bot-login", () => runtime.botLogin());
  on("app:bot-logout", () => runtime.botLogout());
  on("app:bot-command", (command) => runtime.botSaveCommand(command));
  ipcMain.handle("app:bot-command-delete", (_event, id: unknown) =>
    guard(() => {
      if (typeof id !== "string") throw new Error("Missing command.");
      return runtime.botDeleteCommand(id);
    }),
  );
  on("app:bot-timer", (timer) => runtime.botSaveTimer(timer));
  ipcMain.handle("app:bot-timer-delete", (_event, id: unknown) =>
    guard(() => {
      if (typeof id !== "string") throw new Error("Missing timer.");
      return runtime.botDeleteTimer(id);
    }),
  );
  on("app:bot-filters", (filters) => runtime.botSaveFilters(filters));
  on("app:bot-extras", (patch) => runtime.botSaveExtras(patch));
  on("app:bot-hook", (hook) => runtime.botSaveHook(hook));
  ipcMain.handle("app:bot-hook-delete", (_event, id: unknown) =>
    guard(() => {
      if (typeof id !== "string") throw new Error("Missing hook.");
      return runtime.botDeleteHook(id);
    }),
  );
  ipcMain.handle("app:bot-hook-test", (_event, id: unknown) =>
    guard(() => {
      if (typeof id !== "string") throw new Error("Missing hook.");
      return runtime.botTestHook(id);
    }),
  );
  ipcMain.handle("app:bot-import-se", (_event, jwt: unknown) =>
    guard(() => {
      if (jwt !== undefined && jwt !== null && typeof jwt !== "string") throw new Error("Paste the StreamElements JWT.");
      return runtime.botImportSe(typeof jwt === "string" ? jwt : "");
    }),
  );
  on("app:bot-import-json", (payload) => runtime.botImportJson(payload));
  on("app:bot-link", () => runtime.botLink());
  on("app:bot-link-save", (patch) => runtime.saveBotLink(patch));
  on("app:bot-export", () => runtime.botExport());
  on("app:bot-youtube-login", () => runtime.botYoutubeLogin());
  on("app:bot-youtube-logout", () => runtime.botYoutubeLogout());
  on("app:bot-youtube-cancel", () => runtime.botYoutubeCancel());
  on("app:bot-accounts", (patch) => runtime.botSaveAccounts(patch));
  on("app:bot-google-client", (patch) => runtime.botSaveGoogleClient(patch));
  on("app:youtube-desk", () => runtime.youtubeDeskState());
  on("app:youtube-connect", () => runtime.youtubeConnect());
  on("app:youtube-cancel", () => runtime.youtubeCancel());
  on("app:youtube-logout", () => runtime.youtubeLogout());
  on("app:kick-desk", () => runtime.kickDeskState());
  on("app:kick-connect", () => runtime.kickConnect());
  on("app:kick-cancel", () => runtime.kickCancel());
  on("app:kick-logout", () => runtime.kickLogout());
  on("app:kick-client", (patch) => runtime.kickSaveClient(patch));
  on("app:kick-relay", (patch) => runtime.kickSaveRelay(patch));
  on("app:mcp-state", () => runtime.mcpState());
  ipcMain.handle("app:mcp-enabled", (_event, enabled: unknown) => guard(() => runtime.mcpSetEnabled(enabled === true)));
  ipcMain.handle("app:mcp-generate", (_event, label: unknown) =>
    guard(() => {
      if (typeof label !== "string") throw new Error("Type a label for this assistant.");
      return runtime.mcpGenerate(label);
    }),
  );
  ipcMain.handle("app:mcp-revoke", (_event, id: unknown) =>
    guard(() => {
      if (typeof id !== "string" || !id.trim()) throw new Error("That token is already revoked.");
      return runtime.mcpRevoke(id);
    }),
  );
  ipcMain.handle("app:mcp-grants", (_event, id: unknown, patch: unknown) =>
    guard(() => {
      if (typeof id !== "string" || !id.trim()) throw new Error("That token is already revoked.");
      return runtime.mcpSetGrants(id, patch);
    }),
  );
  ipcMain.handle("app:mcp-opt-out", (_event, id: unknown, patch: unknown) =>
    guard(() => {
      if (typeof id !== "string" || !id.trim()) throw new Error("That token is already revoked.");
      return runtime.mcpSetOptOut(id, patch);
    }),
  );
  ipcMain.handle("app:mcp-audit", () => runtime.mcpAudit());
  ipcMain.handle("app:mcp-audit-clear", () => guard(() => runtime.mcpAuditClear()));
  on("app:ask-screen", () => runtime.askScreen());
  on("app:ask-create", () => runtime.askCreate());
  on("app:ask-save", (profile) => runtime.askSave(profile));
  on("app:ask-delete", (id) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("Choose a profile first.");
    return runtime.askDelete(id);
  });
  ipcMain.handle("app:ask-key", (_event, id: unknown, key: unknown) =>
    guard(() => {
      if (typeof id !== "string" || !id.trim()) throw new Error("Choose a profile first.");
      if (typeof key !== "string") throw new Error("Type the API key in the box.");
      return runtime.askSetKey(id, key);
    }),
  );
  ipcMain.handle("app:ask-hook", (_event, id: unknown, secret: unknown) =>
    guard(() => {
      if (typeof id !== "string" || !id.trim()) throw new Error("Choose a profile first.");
      if (typeof secret !== "string") throw new Error("Type the webhook secret in the box.");
      return runtime.askSetHook(id, secret);
    }),
  );
  on("app:ask-test", (id, question) => {
    if (typeof id !== "string" || !id.trim()) throw new Error("Choose a profile first.");
    if (typeof question !== "string") throw new Error("Type a question first.");
    return runtime.askTest(id, question);
  });
  on("app:ask-import-preview", (config, persona) => {
    if (typeof config !== "string") throw new Error("Choose the config file first.");
    return runtime.askImportPreview(config, typeof persona === "string" ? persona : "");
  });
  on("app:ask-import-accept", () => runtime.askImportAccept());
  on("app:ask-import-discard", () => runtime.askImportDiscard());
  ipcMain.handle("app:ask-pick", () =>
    guard(async () => {
      const result = await dialog.showOpenDialog({
        title: "Choose a file",
        properties: ["openFile"],
      });
      if (result.canceled) return null;
      const file = result.filePaths[0];
      if (!file) return null;
      return (await fs.promises.readFile(file, "utf8")).slice(0, 200_000);
    }),
  );
  ipcMain.handle("app:chat-sound-pick", () =>
    guard(async () => {
      const result = await dialog.showOpenDialog({
        title: "Choose a chat alert sound",
        properties: ["openFile"],
        filters: [{ name: "Audio", extensions: ["wav", "mp3", "ogg", "flac", "m4a", "aac"] }],
      });
      if (result.canceled) return null;
      const file = result.filePaths[0];
      if (!file) return null;
      await readChatSoundFile(file, runtime.host.media);
      return file;
    }),
  );
  ipcMain.handle("app:chat-sound-read", (_event, filePath: unknown) =>
    guard(async () => {
      if (typeof filePath !== "string") throw new Error("Choose a local audio file.");
      return (await readChatSoundFile(filePath, runtime.host.media)).bytes;
    }),
  );
  ipcMain.handle("app:pick-media", (_event, kind: unknown) =>
    guard(async () => {
      const clip = kind === "clip";
      const video = kind === "video";
      const image = kind === "image";
      const piper = kind === "piper";
      const voice = kind === "voice";
      const font = kind === "font";
      const result = await dialog.showOpenDialog({
        title: piper ? "Choose the Piper program" : voice ? "Choose a Piper voice" : font ? "Choose a text card font" : clip ? "Choose an alert clip" : image ? "Choose an image" : video ? "Choose a video" : "Choose a sound",
        properties: ["openFile"],
        filters: piper
          ? [{ name: "Piper", extensions: process.platform === "win32" ? ["exe"] : ["*"] }]
          : voice
            ? [{ name: "Piper voice", extensions: ["onnx"] }]
            : font
              ? [{ name: "Font", extensions: ["ttf", "otf", "woff", "woff2"] }]
              : clip
          ? [
              { name: "Alert clip", extensions: ["png", "jpg", "jpeg", "gif", "webp", "mp4", "webm", "mov", "m4v", "mp3", "wav", "ogg", "flac", "m4a", "aac"] },
              { name: "All files", extensions: ["*"] },
            ]
          : image
          ? [
              { name: "Image", extensions: ["png", "jpg", "jpeg", "gif", "webp"] },
              { name: "All files", extensions: ["*"] },
            ]
          : video
            ? [
                { name: "Video", extensions: ["mp4", "webm", "mov", "mkv", "m4v", "gif"] },
                { name: "All files", extensions: ["*"] },
              ]
            : [
                { name: "Audio", extensions: ["mp3", "wav", "ogg", "flac", "m4a"] },
                { name: "All files", extensions: ["*"] },
              ],
      });
      if (result.canceled) return null;
      return result.filePaths[0] ?? null;
    }),
  );
}

function asScenes(value: unknown): { defaultLayoutId?: string; transition?: "cut" | "fade"; fadeMs?: number; map?: { sceneUuid: string; sceneName: string; layoutId: string }[] } {
  const row = asRecord(value) ?? {};
  const transition = row.transition === "fade" ? "fade" : row.transition === "cut" ? "cut" : undefined;
  const fadeMs = typeof row.fadeMs === "number" && Number.isFinite(row.fadeMs) ? row.fadeMs : undefined;
  const defaultLayoutId = typeof row.defaultLayoutId === "string" ? row.defaultLayoutId : undefined;
  if (!Array.isArray(row.map)) return { defaultLayoutId, transition, fadeMs };
  const map = row.map.map((item) => {
    const entry = asRecord(item);
    if (!entry || typeof entry.sceneUuid !== "string" || typeof entry.layoutId !== "string") throw new Error("That scene is not on the list.");
    return {
      sceneUuid: entry.sceneUuid,
      sceneName: typeof entry.sceneName === "string" ? entry.sceneName : "",
      layoutId: entry.layoutId,
    };
  });
  return { defaultLayoutId, transition, fadeMs, map };
}

function asObsPatch(value: unknown): { host?: string; port?: number; password?: string; connect?: boolean; allowRemote?: boolean } {
  const row = asRecord(value) ?? {};
  return {
    host: typeof row.host === "string" ? row.host : undefined,
    port: typeof row.port === "number" && Number.isFinite(row.port) ? row.port : undefined,
    password: typeof row.password === "string" ? row.password : undefined,
    connect: typeof row.connect === "boolean" ? row.connect : undefined,
    allowRemote: typeof row.allowRemote === "boolean" ? row.allowRemote : undefined,
  };
}

function asStack(value: unknown): { id: string; z: number }[] {
  if (!Array.isArray(value)) throw new Error("Missing a layer order.");
  return value.map((item) => {
    const row = asRecord(item);
    if (!row || typeof row.id !== "string" || typeof row.z !== "number" || !Number.isFinite(row.z)) {
      throw new Error("Missing a layer order.");
    }
    return { id: row.id, z: row.z };
  });
}

function asLayoutWidget(value: unknown): LayoutWidget {
  const row = asRecord(value);
  if (!row || typeof row.id !== "string" || typeof row.type !== "string" || typeof row.name !== "string") {
    throw new Error("That widget is not on this layout.");
  }
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    z: typeof row.z === "number" ? row.z : 0,
    locked: row.locked === true,
    hidden: row.hidden === true,
    opacity: typeof row.opacity === "number" ? row.opacity : 1,
    transform: asWidgetTransform(row.transform),
    settings: asRecord(row.settings) ?? {},
    packageId: typeof row.packageId === "string" ? row.packageId : null,
  };
}

function asWidgetTransform(value: unknown): WidgetTransform {
  const row = asRecord(value);
  const num = (key: string): number => {
    const item = row?.[key];
    if (typeof item !== "number" || !Number.isFinite(item)) throw new Error("Missing a position.");
    return item;
  };
  if (!row) throw new Error("Missing a position.");
  return { x: num("x"), y: num("y"), width: num("width"), height: num("height"), rotation: num("rotation") };
}

async function guard<T>(fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw new Error(redactError(err));
  }
}

function asStreamEditRequest(value: unknown): StreamEditRequest {
  const row = asRecord(value);
  if (!row || typeof row.applyAll !== "boolean" || typeof row.title !== "string" || !Array.isArray(row.edits)) {
    throw new Error("Stream info was incomplete.");
  }
  const edits = row.edits.map((item): PlatformStreamDraft => {
    const edit = asRecord(item);
    const platform = edit?.platform;
    if (platform !== "twitch" && platform !== "youtube" && platform !== "kick") throw new Error("Stream info was incomplete.");
    if (!edit || typeof edit.title !== "string") throw new Error("Stream info was incomplete.");
    const tags = edit.tags;
    if (tags !== undefined && (!Array.isArray(tags) || !tags.every((tag) => typeof tag === "string"))) {
      throw new Error("Tags must be text.");
    }
    return {
      platform,
      title: edit.title,
      gameId: typeof edit.gameId === "string" ? edit.gameId : undefined,
      tags: Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === "string") : undefined,
    };
  });
  return { applyAll: row.applyAll, title: row.title, edits };
}

function asStreamUpdate(value: unknown): StreamUpdate {
  const row = asRecord(value);
  if (!row || typeof row.title !== "string" || typeof row.gameId !== "string" || !Array.isArray(row.tags)) {
    throw new Error("Stream info was incomplete.");
  }
  if (!row.tags.every((tag) => typeof tag === "string")) throw new Error("Tags must be text.");
  return { title: row.title, gameId: row.gameId, tags: row.tags };
}

function asSoundTimerInput(value: unknown): SoundTimerInput {
  const row = asRecord(value);
  if (!row) throw new Error("That timer is incomplete.");
  return {
    id: typeof row.id === "string" ? row.id : undefined,
    name: typeof row.name === "string" ? row.name : undefined,
    enabled: typeof row.enabled === "boolean" ? row.enabled : undefined,
    filePaths: Array.isArray(row.filePaths) ? row.filePaths : undefined,
    delayMinutes: row.delayMinutes,
    minMinutes: row.minMinutes,
    maxMinutes: row.maxMinutes,
  };
}

function asSoundTimerAudio(value: unknown): { volume?: number } {
  const row = asRecord(value);
  if (!row) throw new Error("Sound timer audio is incomplete.");
  return { volume: typeof row.volume === "number" ? row.volume : undefined };
}

function asMapping(value: unknown): RedeemMapping {
  const row = asRecord(value);
  if (!row || typeof row.title !== "string") throw new Error("That mapping is incomplete.");
  const action = row.action === "video" || row.action === "sound" || row.action === "tts" || row.action === "none" ? row.action : "none";
  return {
    rewardId: typeof row.rewardId === "string" ? row.rewardId : "",
    title: row.title,
    action,
    filePath: typeof row.filePath === "string" ? row.filePath : "",
    ...(Array.isArray(row.filePaths) ? { filePaths: row.filePaths.filter((item): item is string => typeof item === "string") } : {}),
    volume: typeof row.volume === "number" ? row.volume : 100,
    maxDurationMs: typeof row.maxDurationMs === "number" ? row.maxDurationMs : null,
    enabled: row.enabled !== false,
    placement: normalizePlacement(row.placement),
  };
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
