import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AppImageUpdater, NoOpLogger, NsisUpdater } from "electron-updater";
import {
  applyDownloadedUpdate,
  configureDesktopUpdater,
  keepOnePreviousAppImage,
  packagedUpdaterPaths,
  nodeUpdateFiles,
  readLocalUpdateManifest,
  readPreviousReleaseVersion,
  rememberPreviousRelease,
  verifyUpdateBytes,
  type UpdateFiles,
} from "../src/main/app-updater";
import {
  PREVIOUS_APPIMAGE_NAME,
  finishQuit,
  newerAppRelease,
  previousReleasePage,
  windowsPreviousRelease,
  obsUncheckedNote,
  pinnedUpdateFeed,
  quietStream,
  updateActionProblem,
  updateBlockedReason,
  updateChannelFile,
  updateFeedProblem,
  updateFeedUrlProblem,
  updateMode,
  updateRedirectProblem,
  type StreamLiveFlags,
} from "../src/shared/app-update";
import { tempDir } from "./helpers/tmp";

const CURRENT = "0.18.0";
const FIXTURE = "tests/fixtures/updates";
const PAYLOAD = fs.readFileSync(path.join(FIXTURE, "payload.bin"));
const LINUX_YAML = fs.readFileSync(path.join(FIXTURE, "latest-linux.yml"), "utf8");
const WINDOWS_YAML = fs.readFileSync(path.join(FIXTURE, "latest.yml"), "utf8");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function scratch(): string {
  const dir = tempDir("cleric-update-");
  dirs.push(dir);
  return dir;
}

function appImageIn(dir: string, bytes: Buffer = Buffer.from("running-v1")): string {
  const file = path.join(dir, "StreamCleric.AppImage");
  fs.writeFileSync(file, bytes);
  return file;
}

function live(patch: Partial<StreamLiveFlags> = {}): StreamLiveFlags {
  return { ...quietStream(), ...patch };
}

describe("update feed", () => {
  it("pins the public GitHub provider and rejects another host", () => {
    expect(updateFeedProblem(pinnedUpdateFeed())).toBeNull();
    expect(updateFeedProblem("https://streamcleric.com/latest.yml")).toMatch(/GitHub provider/);
    expect(updateFeedProblem({ provider: "generic", url: "https://streamcleric.com/desktop" })).toMatch(/GitHub provider/);
    expect(updateFeedProblem({ ...pinnedUpdateFeed(), owner: "someone-else" })).toMatch(/pinned/);
    expect(updateFeedProblem({ ...pinnedUpdateFeed(), repo: "fork" })).toMatch(/pinned/);
    expect(updateFeedProblem({ ...pinnedUpdateFeed(), protocol: "http" })).toMatch(/https/);
    expect(updateFeedProblem({ ...pinnedUpdateFeed(), host: "github.example" })).toMatch(/github.com/);
    expect(updateFeedProblem({ ...pinnedUpdateFeed(), private: true })).toMatch(/public/);
    expect(updateFeedProblem({ ...pinnedUpdateFeed(), token: "ghp_secret" })).toMatch(/token/);
    expect(updateFeedProblem({ ...pinnedUpdateFeed(), channel: "beta" })).toMatch(/latest/);
    expect(updateFeedProblem({ ...pinnedUpdateFeed(), releaseType: "prerelease" })).toMatch(/prerelease/);
    expect(updateFeedProblem({ ...pinnedUpdateFeed(), url: "https://example.com" })).toMatch(/URL/);
    expect(updateFeedProblem({ ...pinnedUpdateFeed(), requestHeaders: { Authorization: "Bearer secret" } })).toMatch(/Authorization/);
  });

  it("refuses an https to http redirect and a feed outside this repository", () => {
    const feed = "https://github.com/jay-conquers/stream-cleric/releases/latest";
    const linux = "https://github.com/jay-conquers/stream-cleric/releases/download/v0.19.0/latest-linux.yml";
    expect(updateFeedUrlProblem(feed)).toBeNull();
    expect(updateFeedUrlProblem(linux)).toBeNull();
    expect(updateFeedUrlProblem("https://github.com/jay-conquers/stream-cleric/releases/download/v0.19.0/latest.yml")).toBeNull();
    expect(updateFeedUrlProblem("https://gitlab.com/jay-conquers/stream-cleric/releases/latest")).toMatch(/pinned/);
    expect(updateFeedUrlProblem("https://github.com/other/stream-cleric/releases/latest")).toMatch(/pinned/);
    expect(updateFeedUrlProblem("http://github.com/jay-conquers/stream-cleric/releases/latest")).toMatch(/https/);
    expect(updateFeedUrlProblem("https://streamcleric.com/latest.yml")).toMatch(/streamcleric.com/);
    expect(updateFeedUrlProblem("https://github.com/jay-conquers/stream-cleric/releases/download/v0.19.0/latest-mac.yml")).toMatch(/latest/);
    expect(updateFeedUrlProblem("https://github.com/jay-conquers/stream-cleric/releases/download/v0.19.0/latest-linux-beta.yml")).toMatch(/latest/);
    expect(updateFeedUrlProblem(`${linux}?access_token=secret`)).toMatch(/token/);

    expect(updateRedirectProblem(linux, "http://github.com/jay-conquers/stream-cleric/releases/download/v0.19.0/file")).toMatch(/https to http/);
    expect(updateRedirectProblem(linux, "http://127.0.0.1/latest-linux.yml")).toMatch(/this computer/);
    expect(updateRedirectProblem(linux, "https://streamcleric.app/latest-linux.yml")).toMatch(/streamcleric.com/);
    expect(updateRedirectProblem(linux, "https://release-assets.githubusercontent.com/object")).toBeNull();
    expect(updateRedirectProblem("http://127.0.0.1/fixture.yml", "http://127.0.0.1/payload.bin")).toBeNull();
    expect(updateRedirectProblem("https://evil.example/latest.yml", "http://127.0.0.1/")).toMatch(/this computer/);
  });
});

describe("versions and stream gates", () => {
  it("treats only a newer MAJOR.MINOR.PATCH as an update", () => {
    expect(newerAppRelease(CURRENT, "0.19.0")).toBe(true);
    expect(newerAppRelease(CURRENT, "0.18.0")).toBe(false);
    expect(newerAppRelease(CURRENT, "0.17.9")).toBe(false);
    expect(newerAppRelease(CURRENT, "0.19.0-beta.1")).toBe(false);
    expect(updateChannelFile("linux")).toBe("latest-linux.yml");
    expect(updateChannelFile("win32")).toBe("latest.yml");
    expect(updateChannelFile("darwin")).toBeNull();
  });

  it("refuses download and restart without a click or while a platform or OBS is live", () => {
    const mode = updateMode({ packaged: true, platform: "linux", appImage: "/opt/StreamCleric.AppImage" });
    expect(updateActionProblem({ action: "download", userRequested: false, mode, live: quietStream() })).toMatch(/click/);
    expect(updateActionProblem({ action: "restart", userRequested: false, mode, live: quietStream() })).toMatch(/click/);
    expect(updateActionProblem({ action: "check", userRequested: false, mode, live: quietStream() })).toBeNull();
    for (const flags of [
      live({ twitchLive: true }),
      live({ youtubeLive: true }),
      live({ kickLive: true }),
      live({ obs: { streaming: true, recording: false } }),
      live({ obs: { streaming: false, recording: true } }),
    ]) {
      expect(updateBlockedReason(flags)).toBeTruthy();
      expect(updateActionProblem({ action: "download", userRequested: true, mode, live: flags })).toBeTruthy();
      expect(updateActionProblem({ action: "restart", userRequested: true, mode, live: flags })).toBeTruthy();
    }
    expect(updateActionProblem({ action: "restart", userRequested: true, mode, live: quietStream() })).toBeNull();
    expect(obsUncheckedNote(quietStream())).toMatch(/can still be restarted/);
    expect(obsUncheckedNote(live({ twitchLive: true }))).toBe("OBS was not checked.");
    expect(obsUncheckedNote(live({ youtubeLive: true }))).toBe("OBS was not checked.");
    expect(obsUncheckedNote(live({ kickLive: true }))).toBe("OBS was not checked.");
    expect(obsUncheckedNote(live({ obs: { streaming: false, recording: false } }))).toBeNull();
    expect(obsUncheckedNote(live({ twitchLive: true, obs: { streaming: true, recording: false } }))).toBeNull();
    expect(previousReleasePage("0.18.0")).toBe("https://github.com/jay-conquers/stream-cleric/releases/tag/v0.18.0");
    expect(previousReleasePage("0.18.0-beta.1")).toBeNull();
    expect(previousReleasePage("https://evil.example/latest.yml")).toBeNull();
    const pending = windowsPreviousRelease({
      mode: "nsis",
      running: CURRENT,
      remembered: null,
      phase: "ready",
      remoteVersion: "0.19.0",
    });
    expect(pending).toMatchObject({ version: CURRENT, url: previousReleasePage(CURRENT) });
    expect(pending?.note).toMatch(/does not download/);
    expect(windowsPreviousRelease({
      mode: "nsis",
      running: "0.19.0",
      remembered: CURRENT,
      phase: "idle",
      remoteVersion: null,
    })?.version).toBe(CURRENT);
    expect(windowsPreviousRelease({
      mode: "nsis",
      running: CURRENT,
      remembered: CURRENT,
      phase: "idle",
      remoteVersion: null,
    })).toBeNull();
    expect(windowsPreviousRelease({
      mode: "appimage",
      running: "0.19.0",
      remembered: CURRENT,
      phase: "idle",
      remoteVersion: null,
    })).toBeNull();
    expect(finishQuit()).toEqual({ installed: false, reason: "Quit does not install an update." });
  });

  it("leaves macOS and an unpackaged app inactive", () => {
    expect(updateMode({ packaged: true, platform: "darwin", appImage: null }).kind).toBe("manual-dmg");
    expect(updateMode({ packaged: false, platform: "linux", appImage: "/opt/StreamCleric.AppImage" }).kind).toBe("inactive");
    expect(updateMode({ packaged: true, platform: "linux", appImage: null }).kind).toBe("inactive");
    expect(updateMode({ packaged: true, platform: "linux", appImage: "" }).kind).toBe("inactive");
    expect(updateMode({ packaged: true, platform: "win32", appImage: null }).kind).toBe("nsis");
  });
});

describe("local manifests", () => {
  it("reads the fixture files and does not ask for them when a check is not allowed", async () => {
    const linux = await readLocalUpdateManifest({
      currentVersion: CURRENT,
      platform: "linux",
      packaged: true,
      appImage: "/opt/StreamCleric.AppImage",
      readFixture: () => LINUX_YAML,
    });
    expect(linux.ok).toBe(true);
    if (linux.ok) {
      expect(linux.manifest.version).toBe("0.19.0");
      expect(linux.manifest.file.url).toBe("StreamCleric-0.19.0.AppImage");
      expect(linux.manifest.file.size).toBe(PAYLOAD.length);
      expect(verifyUpdateBytes(PAYLOAD, linux.manifest.file)).toBeNull();
      expect(linux.requested).toBe(true);
    }
    const windows = await readLocalUpdateManifest({
      currentVersion: CURRENT,
      platform: "win32",
      packaged: true,
      appImage: null,
      readFixture: () => WINDOWS_YAML,
    });
    expect(windows.ok).toBe(true);

    let requests = 0;
    const unpackaged = await readLocalUpdateManifest({
      currentVersion: CURRENT,
      platform: "linux",
      packaged: false,
      appImage: "/opt/StreamCleric.AppImage",
      readFixture: () => {
        requests += 1;
        return LINUX_YAML;
      },
    });
    expect(unpackaged.ok).toBe(false);
    expect(unpackaged.requested).toBe(false);
    expect(requests).toBe(0);

    const mac = await readLocalUpdateManifest({
      currentVersion: CURRENT,
      platform: "darwin",
      packaged: true,
      appImage: null,
      readFixture: () => {
        requests += 1;
        return LINUX_YAML;
      },
    });
    expect(mac.ok).toBe(false);
    if (!mac.ok) expect(mac.reason).toMatch(/macOS/);
    expect(requests).toBe(0);

    const during = await readLocalUpdateManifest({
      currentVersion: CURRENT,
      platform: "linux",
      packaged: true,
      appImage: "/opt/StreamCleric.AppImage",
      live: live({ twitchLive: true }),
      readFixture: () => {
        requests += 1;
        return LINUX_YAML;
      },
    });
    expect(during.requested).toBe(false);
    if (!during.ok) expect(during.reason).toMatch(/Twitch/);
    expect(requests).toBe(0);
  });

  it("rejects an older manifest, a prerelease, a missing SHA-512, and two installers", async () => {
    const older = await readLocalUpdateManifest({
      currentVersion: CURRENT,
      platform: "linux",
      packaged: true,
      appImage: "/opt/StreamCleric.AppImage",
      readFixture: () => LINUX_YAML.replace("0.19.0", "0.17.0"),
    });
    expect(older.ok).toBe(false);
    if (!older.ok) expect(older.reason).toMatch(/not newer/);

    const same = await readLocalUpdateManifest({
      currentVersion: CURRENT,
      platform: "linux",
      packaged: true,
      appImage: "/opt/StreamCleric.AppImage",
      readFixture: () => LINUX_YAML.replaceAll("0.19.0", "0.18.0"),
    });
    expect(same.ok).toBe(false);

    const preview = await readLocalUpdateManifest({
      currentVersion: CURRENT,
      platform: "linux",
      packaged: true,
      appImage: "/opt/StreamCleric.AppImage",
      readFixture: () => LINUX_YAML.replace("0.19.0", "0.19.0-beta.1"),
    });
    expect(preview.ok).toBe(false);
    if (!preview.ok) expect(preview.reason).toMatch(/MAJOR.MINOR.PATCH/);

    const sha2 = await readLocalUpdateManifest({
      currentVersion: CURRENT,
      platform: "linux",
      packaged: true,
      appImage: "/opt/StreamCleric.AppImage",
      readFixture: () => "version: \"0.19.0\"\nfiles:\n  - url: StreamCleric-0.19.0.AppImage\n    sha2: aaaa\n    size: 29\n",
    });
    expect(sha2.ok).toBe(false);
    if (!sha2.ok) expect(sha2.reason).toMatch(/SHA-512/);

    const doubled = LINUX_YAML.replace(
      "size: 29\n",
      "size: 29\n  - url: Other.AppImage\n    sha512: kmAu4NK5Fke/EZ9hoxVVSggWJ7W7jvVb3GbeMtret+fVq5TK5cpbnN02KymGzBA4Bpmef6DdwaE6+hR59i/EdA==\n    size: 29\n",
    );
    const many = await readLocalUpdateManifest({
      currentVersion: CURRENT,
      platform: "linux",
      packaged: true,
      appImage: "/opt/StreamCleric.AppImage",
      readFixture: () => doubled,
    });
    expect(many.ok).toBe(false);
  });
});

describe("installing a verified file", () => {
  it("leaves the running file and the previous file alone when the SHA-512 or size does not match", () => {
    const dir = scratch();
    const current = Buffer.from("running-v1");
    const previous = Buffer.from("running-v0");
    const appImage = appImageIn(dir, current);
    fs.writeFileSync(path.join(dir, PREVIOUS_APPIMAGE_NAME), previous);
    const wrongHash = createHash("sha512").update("not-the-payload").digest("base64");
    const badHash = applyDownloadedUpdate({
      currentVersion: CURRENT,
      platform: "linux",
      packaged: true,
      appImagePath: appImage,
      manifestYaml: LINUX_YAML.replace(/sha512: .+/g, `sha512: ${wrongHash}`),
      download: PAYLOAD,
      userRequested: true,
    });
    expect(badHash.ok).toBe(false);
    expect(fs.readFileSync(appImage)).toEqual(current);
    expect(fs.readFileSync(path.join(dir, PREVIOUS_APPIMAGE_NAME))).toEqual(previous);

    const badSize = applyDownloadedUpdate({
      currentVersion: CURRENT,
      platform: "linux",
      packaged: true,
      appImagePath: appImage,
      manifestYaml: LINUX_YAML.replace("size: 29", "size: 30"),
      download: PAYLOAD,
      userRequested: true,
    });
    expect(badSize.ok).toBe(false);
    expect(fs.readFileSync(appImage)).toEqual(current);
    expect(fs.readdirSync(dir).sort()).toEqual(["StreamCleric.AppImage", PREVIOUS_APPIMAGE_NAME].sort());
  });

  it("keeps exactly one previous AppImage and drops the older one on the next update", () => {
    const dir = scratch();
    const first = Buffer.from("version-one");
    const second = Buffer.from("version-two-bytes");
    const third = Buffer.from("version-three!!!");
    const appImage = appImageIn(dir, first);
    fs.writeFileSync(path.join(dir, "notes.txt"), "leave me");

    const toSecond = applyDownloadedUpdate({
      currentVersion: CURRENT,
      platform: "linux",
      packaged: true,
      appImagePath: appImage,
      manifestYaml: manifestFor(second),
      download: second,
      userRequested: true,
    });
    expect(toSecond).toMatchObject({ ok: true, installed: true });
    expect(fs.readFileSync(appImage)).toEqual(second);
    expect(fs.readFileSync(path.join(dir, PREVIOUS_APPIMAGE_NAME))).toEqual(first);

    const toThird = applyDownloadedUpdate({
      currentVersion: "0.19.0",
      platform: "linux",
      packaged: true,
      appImagePath: appImage,
      manifestYaml: manifestFor(third, "0.20.0"),
      download: third,
      userRequested: true,
      live: live({ obs: { streaming: false, recording: false } }),
    });
    expect(toThird).toMatchObject({ ok: true, installed: true });
    expect(fs.readFileSync(appImage)).toEqual(third);
    expect(fs.readFileSync(path.join(dir, PREVIOUS_APPIMAGE_NAME))).toEqual(second);
    expect(fs.readdirSync(dir).sort()).toEqual(["StreamCleric.AppImage", PREVIOUS_APPIMAGE_NAME, "notes.txt"].sort());
    if (process.platform !== "win32") expect(fs.statSync(appImage).mode & 0o111).not.toBe(0);
  });

  it("remembers one Windows release version and ignores a URL in that file", async () => {
    const dir = scratch();
    expect(readPreviousReleaseVersion(dir)).toBeNull();
    await rememberPreviousRelease(dir, CURRENT);
    expect(readPreviousReleaseVersion(dir)).toBe(CURRENT);
    const file = JSON.parse(fs.readFileSync(path.join(dir, "previous-release.json"), "utf8")) as Record<string, unknown>;
    expect(file).toEqual({ version: CURRENT });
    expect(JSON.stringify(file)).not.toContain("http");
    await rememberPreviousRelease(dir, "https://evil.example/latest.yml");
    expect(readPreviousReleaseVersion(dir)).toBe(CURRENT);
    fs.writeFileSync(path.join(dir, "previous-release.json"), JSON.stringify({ version: "https://evil.example/latest.yml", url: "https://evil.example" }));
    expect(readPreviousReleaseVersion(dir)).toBeNull();
    await rememberPreviousRelease(dir, "0.19.0-beta.1");
    expect(readPreviousReleaseVersion(dir)).toBeNull();
  });

  it("refuses restart when the previous copy cannot be written", () => {
    const dir = scratch();
    const current = Buffer.from("running-v1");
    const previous = Buffer.from("running-v0");
    const appImage = appImageIn(dir, current);
    const previousPath = path.join(dir, PREVIOUS_APPIMAGE_NAME);
    fs.writeFileSync(previousPath, previous);
    const files = nodeUpdateFiles();
    const failing: UpdateFiles = {
      ...files,
      copy() {
        throw new Error("disk full");
      },
    };
    const refused = applyDownloadedUpdate({
      currentVersion: CURRENT,
      platform: "linux",
      packaged: true,
      appImagePath: appImage,
      manifestYaml: manifestFor(PAYLOAD),
      download: PAYLOAD,
      userRequested: true,
      files: failing,
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reason).toMatch(/previous AppImage/);
    expect(fs.readFileSync(appImage)).toEqual(current);
    expect(fs.readFileSync(previousPath)).toEqual(previous);
    expect(fs.readdirSync(dir).sort()).toEqual(["StreamCleric.AppImage", PREVIOUS_APPIMAGE_NAME].sort());
  });

  it("puts the previous file back when replacing it fails", () => {
    const dir = scratch();
    const current = Buffer.from("running-v1");
    const previous = Buffer.from("running-v0");
    const appImage = appImageIn(dir, current);
    const previousPath = path.join(dir, PREVIOUS_APPIMAGE_NAME);
    fs.writeFileSync(previousPath, previous);
    const files = nodeUpdateFiles();
    const failing: UpdateFiles = {
      ...files,
      rename(from, to) {
        if (from.endsWith(".incoming") && path.basename(to) === PREVIOUS_APPIMAGE_NAME) throw new Error("rename failed");
        fs.renameSync(from, to);
      },
    };
    const refused = keepOnePreviousAppImage(appImage, failing);
    expect(refused.ok).toBe(false);
    expect(fs.readFileSync(appImage)).toEqual(current);
    expect(fs.readFileSync(previousPath)).toEqual(previous);
    expect(fs.readdirSync(dir).sort()).toEqual(["StreamCleric.AppImage", PREVIOUS_APPIMAGE_NAME].sort());
  });

  it("does not replace a file without a click, while live, on Windows, or on quit", () => {
    const dir = scratch();
    const current = Buffer.from("running-v1");
    const appImage = appImageIn(dir, current);
    const sentinel = path.join(dir, "installed.exe");
    fs.writeFileSync(sentinel, current);
    const input = {
      currentVersion: CURRENT,
      platform: "linux" as const,
      packaged: true,
      appImagePath: appImage,
      manifestYaml: manifestFor(PAYLOAD),
      download: PAYLOAD,
    };
    expect(applyDownloadedUpdate({ ...input, userRequested: false }).ok).toBe(false);
    expect(applyDownloadedUpdate({ ...input, userRequested: true, live: live({ youtubeLive: true }) }).ok).toBe(false);
    expect(applyDownloadedUpdate({ ...input, userRequested: true, live: live({ kickLive: true }) }).ok).toBe(false);
    expect(applyDownloadedUpdate({ ...input, userRequested: true, live: live({ obs: { streaming: true, recording: false } }) }).ok).toBe(false);
    const windows = applyDownloadedUpdate({
      ...input,
      platform: "win32",
      appImagePath: null,
      manifestYaml: manifestFor(PAYLOAD, "0.19.0", "StreamCleric-0.19.0-win-x64.exe"),
      userRequested: true,
    });
    expect(windows).toMatchObject({ ok: true, installed: false });
    expect(fs.readFileSync(appImage)).toEqual(current);
    expect(fs.readFileSync(sentinel)).toEqual(current);
    expect(finishQuit().installed).toBe(false);
    expect(fs.readdirSync(dir).sort()).toEqual(["StreamCleric.AppImage", "installed.exe"].sort());
  });
});

describe("electron-updater", () => {
  it("configures Linux and Windows manually and does not construct a macOS updater or a request", async () => {
    const paths = tempPaths();
    const handlers: Array<(code: number) => void> = [];
    const linux = await configureDesktopUpdater({
      version: CURRENT,
      packaged: true,
      platform: "linux",
      appImage: path.join(paths.userData, "StreamCleric.AppImage"),
      paths,
      onQuitRegistered: (handler) => handlers.push(handler),
      open: (kind, app, feed) => {
        expect(kind).toBe("appimage");
        expect(feed).toEqual(pinnedUpdateFeed());
        expect(updateFeedProblem(feed)).toBeNull();
        const updater = new AppImageUpdater(feed, app);
        updater.logger = new NoOpLogger();
        updater.checkForUpdates = () => {
          throw new Error("checkForUpdates contacted a feed");
        };
        return updater;
      },
    });
    expect(linux.updater).toBeTruthy();
    expect(linux.updater?.constructor.name).toBe("AppImageUpdater");
    expect(linux.updater?.autoDownload).toBe(false);
    expect(linux.updater?.autoInstallOnAppQuit).toBe(false);
    expect(linux.updater?.allowDowngrade).toBe(false);
    expect(linux.updater?.allowPrerelease).toBe(false);
    expect(linux.updater?.channel).toBeNull();
    expect(linux.updater?.requestHeaders).toBeNull();
    (linux.updater as unknown as { addQuitHandler(): void }).addQuitHandler();
    expect(handlers).toEqual([]);
    expect(linux.onQuit()).toEqual(finishQuit());

    const preview = await configureDesktopUpdater({
      version: "1.2.3-beta.1",
      packaged: true,
      platform: "win32",
      appImage: null,
      paths,
      open: (kind, app, feed) => {
        expect(kind).toBe("nsis");
        const updater = new NsisUpdater(feed, app);
        updater.logger = new NoOpLogger();
        updater.checkForUpdates = () => {
          throw new Error("checkForUpdates contacted a feed");
        };
        return updater;
      },
    });
    expect(preview.updater?.constructor.name).toBe("NsisUpdater");
    expect(preview.updater?.allowPrerelease).toBe(false);
    expect(preview.updater?.autoInstallOnAppQuit).toBe(false);

    let opened = false;
    const mac = await configureDesktopUpdater({
      version: CURRENT,
      packaged: true,
      platform: "darwin",
      appImage: null,
      open: () => {
        opened = true;
        throw new Error("macOS must not construct electron-updater");
      },
    });
    expect(opened).toBe(false);
    expect(mac.updater).toBeNull();
    expect(mac.mode.kind).toBe("manual-dmg");

    const dev = await configureDesktopUpdater({
      version: CURRENT,
      packaged: false,
      platform: "linux",
      appImage: "/opt/StreamCleric.AppImage",
      open: () => {
        opened = true;
        throw new Error("an unpackaged app must not construct electron-updater");
      },
    });
    expect(opened).toBe(false);
    expect(dev.updater).toBeNull();

    const shipped = await configureDesktopUpdater({
      version: CURRENT,
      packaged: true,
      platform: "linux",
      appImage: path.join(paths.userData, "StreamCleric.AppImage"),
      paths,
    });
    expect(shipped.updater?.constructor.name).toBe("AppImageUpdater");
    expect(shipped.updater?.autoDownload).toBe(false);
    expect(shipped.updater?.autoInstallOnAppQuit).toBe(false);
    expect(shipped.updater?.allowDowngrade).toBe(false);
    expect(shipped.updater?.allowPrerelease).toBe(false);
    expect(shipped.feed).toEqual(pinnedUpdateFeed());
    const live = shipped.updater as NonNullable<typeof shipped.updater> & {
      httpExecutor: { constructor: { name: string } } | null;
      clientPromise: Promise<{ executor: unknown }>;
    };
    expect(live.httpExecutor?.constructor.name).toBe("ElectronHttpExecutor");
    await expect(live.clientPromise).resolves.toMatchObject({ executor: live.httpExecutor });
  });

  it("logs every updater event and the missing APPIMAGE warning", async () => {
    const lines: Array<{ level: string; message: string; extra?: Record<string, unknown> }> = [];
    const emitter = new EventEmitter();
    let checked = 0;
    const updater = Object.assign(emitter, {
      autoDownload: true,
      autoInstallOnAppQuit: true,
      allowDowngrade: true,
      allowPrerelease: true,
      channel: null as string | null,
      requestHeaders: null,
      logger: null as { warn?: (message?: unknown) => void } | null,
      checkForUpdates: () => {
        checked += 1;
        return Promise.reject(new Error("checkForUpdates contacted a feed"));
      },
      quitAndInstall() {
        checked += 1;
      },
    });
    const configured = await configureDesktopUpdater({
      version: CURRENT,
      packaged: true,
      platform: "linux",
      appImage: "/opt/StreamCleric.AppImage",
      paths: tempPaths(),
      open: () => updater,
      log: (level, message, extra) => lines.push({ level, message, extra }),
    });
    expect(configured.updater?.autoDownload).toBe(false);
    expect(configured.updater?.autoInstallOnAppQuit).toBe(false);
    updater.emit("checking-for-update");
    updater.emit("update-available", { version: "0.20.0", files: [{ url: "https://github.com/jay-conquers/stream-cleric/releases/download/v0.20.0/StreamCleric-0.20.0.AppImage" }] });
    updater.emit("update-not-available", { version: "0.19.1" });
    updater.emit("download-progress", { percent: 40, transferred: 4, total: 10 });
    updater.emit("update-downloaded", { version: "0.20.0" });
    updater.emit("error", new Error("APPIMAGE env is not defined"));
    updater.logger?.warn?.("APPIMAGE env is not defined, current application is not an AppImage");
    expect(lines).toEqual([
      { level: "info", message: "updater checking", extra: undefined },
      { level: "info", message: "updater available", extra: { version: "0.20.0" } },
      { level: "info", message: "updater not-available", extra: { version: "0.19.1" } },
      { level: "info", message: "updater download progress", extra: { percent: 40 } },
      { level: "info", message: "updater downloaded", extra: { version: "0.20.0" } },
      { level: "error", message: "updater error", extra: { message: "APPIMAGE env is not defined" } },
      { level: "warn", message: "updater APPIMAGE env is not defined, current application is not an AppImage", extra: undefined },
    ]);
    expect(checked).toBe(0);
    expect(JSON.stringify(lines)).not.toContain("releases/download");
  });

  it("builds packaged paths from the resources and userData directories, never the working directory", () => {
    const paths = packagedUpdaterPaths({ resourcesPath: "/opt/StreamCleric/resources", userData: "/home/jay/.config/Stream Cleric" });
    expect(paths.updateConfig).toBe(path.join("/opt/StreamCleric/resources", "app-update.yml"));
    expect(paths.userData).toBe("/home/jay/.config/Stream Cleric");
    expect(paths.cache).toBe(path.join("/home/jay/.config/Stream Cleric", "updater-cache"));
    for (const value of Object.values(paths)) {
      expect(value.startsWith(process.cwd())).toBe(false);
    }
  });

  it("refuses to configure a packaged updater without paths", async () => {
    await expect(
      configureDesktopUpdater({
        version: CURRENT,
        packaged: true,
        platform: "linux",
        appImage: "/opt/StreamCleric.AppImage",
        open: () => {
          throw new Error("an updater without paths must not be constructed");
        },
      }),
    ).rejects.toThrow("packaged paths");
  });
});

function manifestFor(bytes: Buffer, version = "0.19.0", name = "StreamCleric-0.19.0.AppImage"): string {
  const sha512 = createHash("sha512").update(bytes).digest("base64");
  return [
    `version: "${version}"`,
    "files:",
    `  - url: ${name}`,
    `    sha512: ${sha512}`,
    `    size: ${bytes.length}`,
    `path: ${name}`,
    `sha512: ${sha512}`,
    `releaseDate: "2026-12-06T14:00:00.000Z"`,
    "",
  ].join("\n");
}

function tempPaths(): { userData: string; cache: string; updateConfig: string } {
  const dir = scratch();
  return {
    userData: path.join(dir, "user"),
    cache: path.join(dir, "cache"),
    updateConfig: path.join(dir, "app-update.yml"),
  };
}
