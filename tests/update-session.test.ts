import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { updateTransport, type UpdateDownload, type UpdateTransport } from "../src/main/app-updater";
import { SettingsStore } from "../src/main/settings";
import { Runtime } from "../src/main/runtime";
import { createUpdateSession } from "../src/main/update-session";
import { asSettingsPatch } from "../src/main/ipc-args";
import { SettingsView } from "../src/renderer/components/SettingsView";
import {
  UPDATE_RELEASE_PAGE,
  obsUncheckedNote,
  presentUpdate,
  quietStream,
  updateMode,
  type StreamLiveFlags,
  type UpdateScreen,
} from "../src/shared/app-update";
import type { AuthState, ConnectionStatus, Settings } from "../src/shared/types";
import { overlayEndpoint } from "../src/shared/overlay-address";
import { until } from "./helpers/fetch-router";
import { tempDir } from "./helpers/tmp";

const CURRENT = "0.18.0";

describe("update session", () => {
  it("checks once at startup and does not download", async () => {
    const live = quietStream();
    const fake = fakeTransport(offer());
    const session = sessionFor(live, fake.transport);
    expect((await session.startup()).phase).toBe("available");
    expect(fake.calls).toEqual({ check: 1, download: 0, discard: 0, install: 0 });
    await session.startup();
    expect(fake.calls.check).toBe(1);
    expect(session.quit().installed).toBe(false);
    expect(fake.calls.install).toBe(0);
  });

  it("skips the startup check while a platform is live and does not check when it ends", async () => {
    const live = { ...quietStream(), twitchLive: true };
    const fake = fakeTransport(offer());
    const session = sessionFor(live, fake.transport);
    const screen = await session.startup();
    expect(screen.message).toBe("Twitch is live.");
    expect(screen.canCheck).toBe(false);
    expect(fake.calls.check).toBe(0);
    live.twitchLive = false;
    session.noteLive();
    expect(fake.calls.check).toBe(0);
    expect((await session.check()).phase).toBe("available");
    expect(fake.calls.download).toBe(0);
  });

  it("keeps the unchecked note while a platform is live and does not check when that platform ends", async () => {
    const live = { ...quietStream(), youtubeLive: true };
    const fake = fakeTransport(offer());
    const session = sessionFor(live, fake.transport);
    const screen = await session.startup();
    expect(screen.message).toBe("YouTube is live.");
    expect(screen.obsNote).toBe("OBS was not checked.");
    expect(screen.canCheck).toBe(false);
    expect(screen.canDownload).toBe(false);
    expect(screen.canRestart).toBe(false);
    expect(fake.calls.check).toBe(0);
    live.youtubeLive = false;
    session.noteLive();
    expect(session.screen().obsNote).toMatch(/can still be restarted/);
    expect(session.screen().canCheck).toBe(true);
    expect(fake.calls.check).toBe(0);
  });

  it("treats a connected OBS stream or recording as live for the check, the buttons, and a download", async () => {
    for (const obs of [
      { streaming: true, recording: false },
      { streaming: false, recording: true },
    ] as const) {
      const live: StreamLiveFlags = { ...quietStream(), obs: { ...obs } };
      const fake = fakeTransport(offer());
      const session = sessionFor(live, fake.transport);
      const started = await session.startup();
      expect(started.canCheck).toBe(false);
      expect(started.canDownload).toBe(false);
      expect(started.canRestart).toBe(false);
      expect(started.message).toMatch(/^OBS is /);
      expect(fake.calls.check).toBe(0);

      live.obs = { streaming: false, recording: false };
      expect((await session.check()).phase).toBe("available");
      live.obs = { ...obs };
      expect((await session.download()).canDownload).toBe(false);
      expect((await session.restart()).canRestart).toBe(false);
      expect(fake.calls.download).toBe(0);
      expect(fake.calls.install).toBe(0);

      live.obs = { streaming: false, recording: false };
      const held = fakeTransport(offer(), { hold: true });
      const downloading = sessionFor(live, held.transport);
      await downloading.check();
      const pending = downloading.download();
      await Promise.resolve();
      live.obs = { ...obs };
      downloading.noteLive();
      const cancelled = await pending;
      expect(cancelled.phase).toBe("available");
      expect(cancelled.message).toMatch(/^OBS is /);
      expect(cancelled.message).toContain("The download was cancelled.");
      expect(held.calls.install).toBe(0);
      expect((await downloading.restart()).canRestart).toBe(false);
    }
  });

  it("does not check at startup when the switch is off, and turning it on does not check", async () => {
    let auto = false;
    const fake = fakeTransport(offer());
    const session = createUpdateSession({
      version: CURRENT,
      mode: { kind: "appimage" },
      live: quietStream,
      auto: () => auto,
      setAuto: (on) => {
        auto = on;
      },
    });
    session.use(fake.transport);
    expect((await session.startup()).autoCheck).toBe(false);
    expect(fake.calls.check).toBe(0);
    expect((await session.setAutoCheck(true)).autoCheck).toBe(true);
    expect(fake.calls.check).toBe(0);
    expect((await session.check()).phase).toBe("available");
  });

  it("refuses download and restart until a click, and cancels a download that goes live", async () => {
    const live = quietStream();
    const fake = fakeTransport(offer());
    const session = sessionFor(live, fake.transport);
    await session.check();
    live.twitchLive = true;
    expect((await session.download()).canDownload).toBe(false);
    expect(fake.calls.download).toBe(0);
    live.twitchLive = false;
    const held = fakeTransport(offer(), { hold: true });
    const sessionHeld = sessionFor(live, held.transport);
    await sessionHeld.check();
    const pending = sessionHeld.download();
    await Promise.resolve();
    live.twitchLive = true;
    sessionHeld.noteLive();
    const cancelled = await pending;
    expect(cancelled.message).toContain("The download was cancelled.");
    expect(cancelled.phase).toBe("available");
    expect(held.calls.discard).toBeGreaterThan(0);
    expect(held.calls.install).toBe(0);
    expect((await sessionHeld.restart()).canRestart).toBe(false);
  });

  it("drops a download whose SHA-512 does not match and installs only from Restart", async () => {
    const live = quietStream();
    const found = offer();
    const bad = fakeTransport(found, { bytes: Buffer.alloc(found.size, 7) });
    const session = sessionFor(live, bad.transport);
    await session.check();
    const failed = await session.download();
    expect(failed.phase).toBe("error");
    expect(failed.message).toMatch(/SHA-512/);
    expect(bad.calls.install).toBe(0);
    expect(bad.calls.discard).toBeGreaterThan(0);

    const good = fakeTransport(offer());
    const ready = sessionFor(live, good.transport);
    await ready.check();
    expect((await ready.download()).phase).toBe("ready");
    expect((await ready.download()).phase).toBe("ready");
    expect(good.calls.download).toBe(1);
    await ready.restart();
    expect(good.calls.install).toBe(1);
    ready.quit();
    expect(good.calls.install).toBe(1);
  });

  it("does not construct a check for macOS or a missing APPIMAGE", async () => {
    const mac = createUpdateSession({
      version: CURRENT,
      mode: updateMode({ packaged: true, platform: "darwin", appImage: null }),
      live: quietStream,
      auto: () => true,
      setAuto: () => undefined,
    });
    const macScreen = await mac.startup();
    expect(macScreen.mode).toBe("manual-dmg");
    expect(macScreen.releaseUrl).toBe(UPDATE_RELEASE_PAGE);
    expect(macScreen.canCheck).toBe(false);
    expect(macScreen.canRestart).toBe(false);
    expect(macScreen.gatekeeper).toMatch(/Gatekeeper/);
    expect(macScreen.showAuto).toBe(false);

    const extracted = createUpdateSession({
      version: CURRENT,
      mode: updateMode({ packaged: true, platform: "linux", appImage: null }),
      live: quietStream,
      auto: () => true,
      setAuto: () => undefined,
    });
    const extractedScreen = await extracted.startup();
    expect(extractedScreen.mode).toBe("inactive");
    expect(extractedScreen.message).toMatch(/Extract-and-run/);
    expect(extractedScreen.message).toMatch(/could not find its AppImage/);
    expect(extractedScreen.message).toMatch(/release page/);
    expect(extractedScreen.releaseUrl).toBe(UPDATE_RELEASE_PAGE);
    expect(extractedScreen.canRestart).toBe(false);
    await extracted.restart();
    expect(extractedScreen.canRestart).toBe(false);
  });

  it("does not check or discard while a download waits or an install is running", async () => {
    const found = offer();
    const calls = { check: 0, download: 0, discard: 0, install: 0 };
    let releaseInstall: () => void = () => undefined;
    const installGate = new Promise<void>((resolve) => {
      releaseInstall = resolve;
    });
    const transport: UpdateTransport = {
      async check() {
        calls.check += 1;
        return { version: found.version, sha512: found.sha512, size: found.size };
      },
      async download() {
        calls.download += 1;
        return { bytes: found.bytes, file: "cached.bin", sha512: found.sha512, size: found.size };
      },
      discard() {
        calls.discard += 1;
      },
      async install() {
        calls.install += 1;
        await installGate;
      },
    };
    const session = sessionFor(quietStream(), transport);
    await session.check();
    expect((await session.download()).phase).toBe("ready");
    // The downloaded file waits for its restart; a check must not throw it away.
    const held = await session.check();
    expect(held.phase).toBe("ready");
    expect(held.canCheck).toBe(false);
    expect(calls.check).toBe(1);
    expect(calls.discard).toBe(0);

    const restarting = session.restart();
    expect(session.screen().phase).toBe("installing");
    const during = await session.check();
    expect(during.phase).toBe("installing");
    expect(during.canCheck).toBe(false);
    expect(calls.check).toBe(1);
    expect(calls.discard).toBe(0);
    releaseInstall();
    await restarting;
    expect(calls.install).toBe(1);
  });

  it("discards exactly the partial file a failed download reported", async () => {
    const found = offer();
    const discarded: Array<string | null> = [];
    const transport: UpdateTransport = {
      async check() {
        return { version: found.version, sha512: found.sha512, size: found.size };
      },
      async download(_cancel, onFile) {
        onFile?.("partial-download.bin");
        throw new Error("The connection dropped.");
      },
      discard(file) {
        discarded.push(file);
      },
      async install() {
        throw new Error("install must not run");
      },
    };
    const session = sessionFor(quietStream(), transport);
    await session.check();
    const failed = await session.download();
    expect(failed.phase).toBe("available");
    expect(discarded).toEqual(["partial-download.bin"]);
  });
});

describe("update feedback", () => {
  it("shows checking, the result, and the error text, and writes each one to the log", async () => {
    const seen: string[] = [];
    const logs: string[] = [];
    const fake = fakeTransport(offer());
    const session = createUpdateSession({
      version: CURRENT,
      mode: { kind: "appimage" },
      live: quietStream,
      auto: () => true,
      setAuto: () => undefined,
      onChange: (screen) => seen.push(screen.message),
      log: (level, message, extra) => logs.push(`${level} ${message} ${extra?.version ?? extra?.message ?? ""}`.trim()),
    });
    session.use(fake.transport);
    const found = await session.check();
    expect(seen).toContain("Checking…");
    expect(found.phase).toBe("available");
    expect(found.message).toMatch(/^Update available\./);
    expect(logs).toContain("info updater checking");
    expect(logs).toContain("info updater available 0.19.0");

    const downloaded = await session.download();
    expect(seen).toContain("Downloading…");
    expect(downloaded.message).toBe("Ready, restart to update.");
    expect(downloaded.canRestart).toBe(true);
    expect(logs).toContain("info updater downloaded 0.19.0");

    const current = fakeTransport(offer());
    current.transport.check = async () => null;
    const quiet = createUpdateSession({
      version: CURRENT,
      mode: { kind: "appimage" },
      live: quietStream,
      auto: () => false,
      setAuto: () => undefined,
      log: (level, message) => logs.push(`${level} ${message}`),
    });
    quiet.use(current.transport);
    expect((await quiet.check()).message).toBe("Up to date.");
    expect(logs).toContain("info updater not-available");

    const broken = fakeTransport(offer());
    broken.transport.check = async () => {
      throw new Error("APPIMAGE env is not defined");
    };
    const failed = createUpdateSession({
      version: CURRENT,
      mode: { kind: "appimage" },
      live: quietStream,
      auto: () => false,
      setAuto: () => undefined,
      log: (level, message, extra) => logs.push(`${level} ${message} ${extra?.message ?? ""}`.trim()),
    });
    failed.use(broken.transport);
    const error = await failed.check();
    expect(error.phase).toBe("error");
    expect(error.message).toBe("APPIMAGE env is not defined");
    expect(logs).toContain("error updater error APPIMAGE env is not defined");

    const crashed = fakeTransport(offer());
    crashed.transport.check = async () => {
      throw new TypeError("Cannot read properties of null (reading 'request')");
    };
    const raw = createUpdateSession({
      version: CURRENT,
      mode: { kind: "appimage" },
      live: quietStream,
      auto: () => false,
      setAuto: () => undefined,
      log: (level, message, extra) => logs.push(`${level} ${message} ${extra?.message ?? ""}`.trim()),
    });
    raw.use(crashed.transport);
    const hidden = await raw.check();
    expect(hidden.phase).toBe("error");
    expect(hidden.message).toBe("The update check did not finish.");
    expect(hidden.message).not.toMatch(/Cannot read properties/);
    expect(logs).toContain("error updater error Cannot read properties of null (reading 'request')");

    const early = createUpdateSession({
      version: CURRENT,
      mode: { kind: "appimage" },
      live: quietStream,
      auto: () => false,
      setAuto: () => undefined,
    });
    early.use(fakeTransport(offer()).transport);
    const refused = await early.restart();
    expect(refused.message).toBe("Restart waits until the download has been checked.");
    expect(refused.canRestart).toBe(false);

    const installing = fakeTransport(offer());
    installing.transport.install = async () => {
      installing.calls.install += 1;
      throw new Error("The previous AppImage could not be written. Restart was refused.");
    };
    const restart = sessionFor(quietStream(), installing.transport);
    await restart.check();
    await restart.download();
    const held = await restart.restart();
    expect(held.phase).toBe("ready");
    expect(held.message).toMatch(/previous AppImage/);
    expect(installing.calls.install).toBe(1);
  });

  it("puts the status line on the settings page for each update result", async () => {
    const settings = await new SettingsStore(tempDir("cleric-update-status-")).update({
      twitchChannel: "examplechannel",
      twitchClientId: "client1234567890",
    });
    for (const message of [
      "Checking…",
      "Up to date.",
      "Update available. 0.20.0 is ready to download. Download waits for a click.",
      "Downloading…",
      "Ready, restart to update.",
      "The update check did not run because the AppImage path was not available.",
    ]) {
      const html = render(settings, presentUpdate({
        version: CURRENT,
        mode: { kind: "appimage" },
        phase: "idle",
        remoteVersion: null,
        message,
        autoCheck: true,
        live: quietStream(),
      }));
      const status = html.slice(html.indexOf('data-testid="settings-update-status"'), html.indexOf("</p>", html.indexOf('data-testid="settings-update-status"')));
      expect(status).toContain(message);
    }
  });
});

describe("update transport", () => {
  it("keeps one previous AppImage and does not use the electron-updater install", async () => {
    const dir = tempDir("cleric-update-transport-");
    const appImage = path.join(dir, "StreamCleric.AppImage");
    const current = Buffer.from("current-app");
    const next = Buffer.from("next-app-bytes");
    fs.writeFileSync(appImage, current);
    const sha512 = createHash("sha512").update(next).digest("base64");
    let installed = 0;
    let spawned: string | null = null;
    let quit = 0;
    const transport = updateTransport({
      kind: "appimage",
      version: CURRENT,
      appImage,
      quit: () => {
        quit += 1;
      },
      spawnApp: (file) => {
        spawned = file;
      },
      updater: updaterStub({
        check: async () => ({
          isUpdateAvailable: true,
          updateInfo: { version: "0.19.0", files: [{ sha512, size: next.length }] },
        }),
        download: async () => {
          const file = path.join(dir, "cached.AppImage");
          fs.writeFileSync(file, next);
          return [file];
        },
        install: () => {
          installed += 1;
        },
      }),
    });
    expect(await transport.check()).toMatchObject({ version: "0.19.0", sha512, size: next.length });
    const got = await transport.download(() => undefined);
    await transport.install(got, quietStream());
    expect(installed).toBe(0);
    expect(spawned).toBe(appImage);
    expect(quit).toBe(1);
    expect(fs.readFileSync(appImage)).toEqual(next);
    expect(fs.readFileSync(path.join(dir, "StreamCleric.AppImage.previous"))).toEqual(current);
    expect(fs.existsSync(path.join(dir, "cached.AppImage"))).toBe(false);
  });

  it("refuses a download whose size is not the published size, before reading it", async () => {
    const dir = tempDir("cleric-update-size-");
    const appImage = path.join(dir, "StreamCleric.AppImage");
    fs.writeFileSync(appImage, Buffer.from("current-app"));
    const next = Buffer.from("next-app-bytes");
    const sha512 = createHash("sha512").update(next).digest("base64");
    const transport = updateTransport({
      kind: "appimage",
      version: CURRENT,
      appImage,
      quit: () => undefined,
      spawnApp: () => undefined,
      updater: updaterStub({
        check: async () => ({
          isUpdateAvailable: true,
          updateInfo: { version: "0.19.0", files: [{ sha512, size: next.length }] },
        }),
        download: async () => {
          const file = path.join(dir, "cached.AppImage");
          // One byte short of the published size: the stat alone condemns it.
          fs.writeFileSync(file, next.subarray(0, next.length - 1));
          return [file];
        },
        install: () => undefined,
      }),
    });
    await expect(transport.check()).resolves.toMatchObject({ version: "0.19.0", size: next.length });
    await expect(transport.download(() => undefined)).rejects.toThrow("That download does not match the published size.");
  });

  it("asks Windows to quit and install only after the hash matches", async () => {
    const dir = tempDir("cleric-update-win-");
    const next = Buffer.from("windows-installer");
    const installer = path.join(dir, "installer.exe");
    fs.writeFileSync(installer, next);
    const sha512 = createHash("sha512").update(next).digest("base64");
    let installed = 0;
    const remembered: string[] = [];
    const transport = updateTransport({
      kind: "nsis",
      version: CURRENT,
      appImage: null,
      quit: () => undefined,
      rememberPrevious: (version) => {
        remembered.push(version);
      },
      updater: updaterStub({
        check: async () => ({
          isUpdateAvailable: true,
          updateInfo: { version: "0.19.0", files: [{ sha512, size: next.length }] },
        }),
        download: async () => [installer],
        install: () => {
          installed += 1;
        },
      }),
    });
    await transport.check();
    const got = await transport.download(() => undefined);
    await expect(transport.install({ ...got, bytes: Buffer.alloc(got.bytes.length, 3) }, quietStream())).rejects.toThrow(/SHA-512/);
    expect(installed).toBe(0);
    expect(remembered).toEqual([]);
    await transport.install(got, quietStream());
    expect(installed).toBe(1);
    expect(remembered).toEqual([CURRENT]);
  });

  // The AppImage self-swap is a Linux-only path: on Windows there is no
  // AppImage to replace and no POSIX spawn failure to observe.
  it.skipIf(process.platform === "win32")("logs a replacement AppImage that fails to start instead of throwing", async () => {
    const dir = tempDir("cleric-update-spawn-");
    const appImage = path.join(dir, "StreamCleric.AppImage");
    fs.writeFileSync(appImage, Buffer.from("current-app"));
    // A shebang naming a path that exists but is not a program: starting the
    // replacement fails outright instead of falling back to a shell. A
    // missing interpreter is not used on purpose: on macOS that failure
    // surfaces as the child exiting rather than as a spawn error, so nothing
    // would be logged there. A non-executable interpreter is refused with a
    // spawn error (EACCES) on Linux and macOS alike.
    const next = Buffer.from("#!/dev/null\nnot a real AppImage\n");
    const sha512 = createHash("sha512").update(next).digest("base64");
    const logs: string[] = [];
    let quit = 0;
    const transport = updateTransport({
      kind: "appimage",
      version: CURRENT,
      appImage,
      quit: () => {
        quit += 1;
      },
      log: (level, message, extra) => logs.push(`${level} ${message} ${typeof extra?.message === "string" ? extra.message : ""}`.trim()),
      updater: updaterStub({
        check: async () => ({
          isUpdateAvailable: true,
          updateInfo: { version: "0.19.0", files: [{ sha512, size: next.length }] },
        }),
        download: async () => {
          const file = path.join(dir, "cached.AppImage");
          fs.writeFileSync(file, next);
          return [file];
        },
        install: () => undefined,
      }),
    });
    await transport.check();
    const got = await transport.download(() => undefined);
    await transport.install(got, quietStream());
    expect(quit).toBe(1);
    // The swap already happened; the replacement cannot start. The failure
    // lands in the log instead of throwing after the swap.
    expect(fs.readFileSync(appImage)).toEqual(next);
    await until(() => logs.some((line) => line.startsWith("error updater error")), "spawn failure logged");
  });

  it("does not treat a disabled AppImage check as up to date", async () => {
    const transport = updateTransport({
      kind: "appimage",
      version: CURRENT,
      appImage: null,
      quit: () => undefined,
      updater: updaterStub({
        check: async () => null,
        download: async () => [],
        install: () => undefined,
      }),
    });
    await expect(transport.check()).rejects.toThrow(/AppImage path was not available/);
  });
});

describe("OBS output on the desk", () => {
  it("passes a connected stream or recording into the update check and clears it when OBS disconnects", () => {
    const runtime = new Runtime({ dir: tempDir("cleric-obs-live-"), version: CURRENT });
    let notes = 0;
    runtime.setHooks({ live: () => { notes += 1; } });
    expect(runtime.desktopLiveFlags().obs).toBeNull();
    runtime.noteObsOutput({ streaming: true, recording: false });
    expect(runtime.desktopLiveFlags().obs).toEqual({ streaming: true, recording: false });
    runtime.noteObsOutput({ streaming: false, recording: true });
    expect(runtime.desktopLiveFlags().obs).toEqual({ streaming: false, recording: true });
    runtime.noteObsOutput(null);
    expect(runtime.desktopLiveFlags().obs).toBeNull();
    expect(notes).toBe(3);
    runtime.noteObsOutput(null);
    expect(notes).toBe(3);
  });
});

describe("update settings", () => {
  it("stores the on/off switch and drops a feed URL", async () => {
    const dir = tempDir("cleric-update-settings-");
    const store = new SettingsStore(dir);
    expect(store.load().updateCheck).toBe(true);
    await store.update({ updateCheck: false });
    const file = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")) as Record<string, unknown>;
    expect(file.updateCheck).toBe(false);
    expect(file.updateUrl).toBeUndefined();
    expect(JSON.stringify(file)).not.toContain("http");
    delete file.updateCheck;
    file.updateCheck = "https://evil.example/latest.yml";
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(file));
    expect(new SettingsStore(dir).load().updateCheck).toBe(true);
    const patch = asSettingsPatch({ twitchChannel: "examplechannel", updateCheck: false, updateUrl: "https://evil.example" });
    expect(patch).toEqual({ twitchChannel: "examplechannel" });
    expect(JSON.stringify(patch)).not.toContain("http");
  });

  it("shows the three buttons on Linux, the DMG link on macOS, and no replace button without APPIMAGE", async () => {
    const settings = await new SettingsStore(tempDir("cleric-update-html-")).update({
      twitchChannel: "examplechannel",
      twitchClientId: "client1234567890",
    });
    const linux = presentUpdate({
      version: CURRENT,
      mode: { kind: "appimage" },
      phase: "available",
      remoteVersion: "0.19.0",
      message: "0.19.0 is available. Download waits for a click.",
      autoCheck: true,
      live: quietStream(),
    });
    const linuxHtml = render(settings, linux);
    expect(button(linuxHtml, "settings-update-check")).not.toContain("disabled");
    expect(button(linuxHtml, "settings-update-download")).not.toContain("disabled");
    expect(button(linuxHtml, "settings-update-restart")).toContain("disabled");
    expect(linuxHtml).toContain("Restart and update");
    expect(linuxHtml).toContain(obsUncheckedNote(quietStream()) ?? "");
    expect(linuxHtml).not.toContain("Download the DMG");
    expect(linuxHtml).not.toContain("Open the previous release");
    expect(linuxHtml).not.toContain('data-setting="updateCheck"');

    const live = presentUpdate({
      version: CURRENT,
      mode: { kind: "appimage" },
      phase: "available",
      remoteVersion: "0.19.0",
      message: "0.19.0 is available. Download waits for a click.",
      autoCheck: true,
      live: { ...quietStream(), twitchLive: true },
    });
    const liveHtml = render(settings, live);
    expect(button(liveHtml, "settings-update-check")).toContain("disabled");
    expect(button(liveHtml, "settings-update-download")).toContain("disabled");
    expect(button(liveHtml, "settings-update-restart")).toContain("disabled");
    expect(liveHtml).toContain("OBS was not checked.");
    expect(liveHtml).not.toContain("can still be restarted");

    const obsStreaming = presentUpdate({
      version: CURRENT,
      mode: { kind: "appimage" },
      phase: "ready",
      remoteVersion: "0.19.0",
      message: "0.19.0 is downloaded. Restart and update waits for a click.",
      autoCheck: true,
      live: { ...quietStream(), obs: { streaming: true, recording: false } },
    });
    const obsHtml = render(settings, obsStreaming);
    expect(obsHtml).toContain("OBS is streaming.");
    expect(obsHtml).not.toContain("OBS was not checked");
    expect(button(obsHtml, "settings-update-download")).toContain("disabled");
    expect(button(obsHtml, "settings-update-restart")).toContain("disabled");

    const obsIdle = presentUpdate({
      version: CURRENT,
      mode: { kind: "appimage" },
      phase: "available",
      remoteVersion: "0.19.0",
      message: "0.19.0 is available. Download waits for a click.",
      autoCheck: true,
      live: { ...quietStream(), obs: { streaming: false, recording: false } },
    });
    const idleHtml = render(settings, obsIdle);
    expect(idleHtml).not.toContain("OBS was not checked");
    expect(button(idleHtml, "settings-update-download")).not.toContain("disabled");

    const mac = presentUpdate({
      version: CURRENT,
      mode: updateMode({ packaged: true, platform: "darwin", appImage: null }),
      phase: "idle",
      remoteVersion: null,
      message: "",
      autoCheck: true,
      live: quietStream(),
    });
    const macHtml = render(settings, mac);
    expect(macHtml).toContain("Download the DMG");
    expect(macHtml).toContain(`data-release-url="${UPDATE_RELEASE_PAGE}"`);
    expect(macHtml).toContain("Gatekeeper");
    expect(macHtml).not.toContain("Restart and update");
    expect(macHtml).not.toContain("settings-update-check");

    const extracted = presentUpdate({
      version: CURRENT,
      mode: updateMode({ packaged: true, platform: "linux", appImage: null }),
      phase: "idle",
      remoteVersion: null,
      message: "",
      autoCheck: true,
      live: quietStream(),
    });
    const extractedHtml = render(settings, extracted);
    expect(extractedHtml).toContain("Extract-and-run");
    expect(extractedHtml).toContain("could not find its AppImage");
    expect(extractedHtml).toContain("Open the release");
    expect(extractedHtml).not.toContain("Restart and update");

    const windows = presentUpdate({
      version: CURRENT,
      mode: { kind: "nsis" },
      phase: "ready",
      remoteVersion: "0.19.0",
      message: "0.19.0 is downloaded. Restart and update waits for a click.",
      autoCheck: true,
      live: quietStream(),
    });
    const windowsHtml = render(settings, windows);
    expect(windowsHtml).toContain("Windows protected your PC");
    expect(windowsHtml).toContain("Run anyway");
    expect(button(windowsHtml, "settings-update-restart")).not.toContain("disabled");
    expect(windowsHtml).toContain(`The previous release is ${CURRENT}. The app does not download it.`);
    expect(windowsHtml).toContain(`data-release-url="https://github.com/jay-conquers/stream-cleric/releases/tag/v${CURRENT}"`);
    expect(windowsHtml).toContain("Open the previous release");
    expect(windowsHtml).not.toContain("/releases/download/");

    const rolled = presentUpdate({
      version: "0.19.0",
      mode: { kind: "nsis" },
      phase: "idle",
      remoteVersion: null,
      message: "Check for updates looks at the GitHub release. Nothing downloads until Download is clicked.",
      autoCheck: true,
      live: quietStream(),
      previousRelease: CURRENT,
    });
    const rolledHtml = render(settings, rolled);
    expect(rolledHtml).toContain(`The previous release is ${CURRENT}.`);
    expect(rolledHtml).not.toContain("The previous release is 0.19.0");
    expect(rolledHtml).not.toContain("/releases/download/");
  });
});

function sessionFor(live: StreamLiveFlags, transport: UpdateTransport) {
  const session = createUpdateSession({
    version: CURRENT,
    mode: { kind: "appimage" },
    live: () => live,
    auto: () => true,
    setAuto: () => undefined,
  });
  session.use(transport);
  return session;
}

function offer(): { version: string; sha512: string; size: number; bytes: Buffer } {
  const bytes = Buffer.from("next-app-bytes");
  return { version: "0.19.0", sha512: createHash("sha512").update(bytes).digest("base64"), size: bytes.length, bytes };
}

function fakeTransport(
  found: { version: string; sha512: string; size: number; bytes: Buffer },
  options: { bytes?: Buffer; hold?: boolean } = {},
): {
  transport: UpdateTransport;
  calls: { check: number; download: number; discard: number; install: number };
} {
  const calls = { check: 0, download: 0, discard: 0, install: 0 };
  const bytes = options.bytes ?? found.bytes;
  const download: UpdateDownload = { bytes, file: "cached.bin", sha512: found.sha512, size: found.size };
  const transport: UpdateTransport = {
    async check() {
      calls.check += 1;
      return { version: found.version, sha512: found.sha512, size: found.size };
    },
    download(cancel) {
      calls.download += 1;
      return new Promise((resolve, reject) => {
        cancel(() => reject(new Error("cancelled")));
        if (!options.hold) resolve(download);
      });
    },
    discard() {
      calls.discard += 1;
    },
    async install() {
      calls.install += 1;
    },
  };
  return { transport, calls };
}

function updaterStub(input: {
  check: () => Promise<unknown>;
  download: () => Promise<string[]>;
  install: () => void;
}) {
  return {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    allowDowngrade: false,
    allowPrerelease: false,
    channel: null,
    requestHeaders: null,
    checkForUpdates: input.check,
    downloadUpdate: input.download,
    quitAndInstall: input.install,
  };
}

function render(settings: Settings, screen: UpdateScreen): string {
  const auth: AuthState = { loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: true };
  const status: ConnectionStatus = {
    twitch: { state: "idle", detail: "" },
    youtube: { state: "idle", detail: "" },
    kick: { state: "idle", detail: "" },
    rumble: { state: "idle", detail: "" },
    overlay: overlayEndpoint(true, "127.0.0.1", 4777),
  };
  return renderToStaticMarkup(
    createElement(SettingsView, {
      settings,
      auth,
      status,
      version: CURRENT,
      updateScreen: screen,
      onSave: async () => undefined,
      onLogin: () => undefined,
      onLogout: () => undefined,
      onOpenConsole: () => undefined,
    }),
  );
}

function button(html: string, testid: string): string {
  const marker = `data-testid="${testid}"`;
  const at = html.indexOf(marker);
  const start = html.lastIndexOf("<button", at);
  return html.slice(start, html.indexOf(">", at) + 1);
}
