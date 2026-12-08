import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appImageMountSources,
  fieldsFromProc,
  findRunningAppImage,
  nodeAppImageLookup,
  parentPid,
  pinAppImage,
  type AppImageLookup,
  type AppImageProc,
} from "../src/main/app-image-path";
import { tempDir } from "./helpers/tmp";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

describe("proc text", () => {
  it("reads a parent pid, command fields, and the mounted AppImage", () => {
    expect(fieldsFromProc(Buffer.from("/usr/lib/appimagelauncher/binfmt-interpreter\0/home/jay/Applications/StreamCleric-0.18.0.AppImage\0"))).toEqual([
      "/usr/lib/appimagelauncher/binfmt-interpreter",
      "/home/jay/Applications/StreamCleric-0.18.0.AppImage",
    ]);
    expect(parentPid("4242 (stream-cleric) S 100 4242 1")).toBe(100);
    expect(parentPid("4242 (stream cleric) S 100 1")).toBe(100);
    expect(parentPid("4242 (weird) name) S 7 1")).toBe(7);
    expect(parentPid("nope")).toBeNull();

    const mount = [
      "36 1 8:1 / / rw - ext4 /dev/sda1 rw",
      "47 23 0:46 / /tmp/.mount_StreamCleric rw,nosuid - fuse /home/jay/My\\040Apps/StreamCleric-0.18.0.AppImage ro",
      "48 23 0:47 / /tmp/.mount_Other rw - fuse /home/jay/Other.AppImage ro",
    ].join("\n");
    expect(appImageMountSources(mount, ["/tmp/.mount_StreamCleric/stream-cleric"])).toEqual([
      "/home/jay/My Apps/StreamCleric-0.18.0.AppImage",
    ]);
  });
});

describe("finding the running AppImage", () => {
  it("uses APPIMAGE when that file exists", () => {
    const dir = scratch();
    const appImage = writeAppImage(dir, "StreamCleric-0.19.1.AppImage");
    const env = { APPIMAGE: appImage };
    expect(pinAppImage(lookup(dir, { env }))).toBe(fs.realpathSync(appImage));
    expect(env.APPIMAGE).toBe(fs.realpathSync(appImage));
  });

  it("resolves a symlink to the AppImage it points at", () => {
    if (process.platform === "win32") return;
    const dir = scratch();
    const appImage = writeAppImage(dir, "StreamCleric-0.19.1.AppImage");
    const link = path.join(dir, "StreamCleric.AppImage");
    fs.symlinkSync(appImage, link);
    const env = { APPIMAGE: link };
    expect(pinAppImage(lookup(dir, { env }))).toBe(fs.realpathSync(appImage));
    expect(env.APPIMAGE).toBe(fs.realpathSync(appImage));
  });

  it("reads the AppImageLauncher command when APPIMAGE is missing or not an AppImage", () => {
    const dir = scratch();
    const appImage = writeAppImage(dir, "StreamCleric-0.18.0.AppImage", "version-inside-is-newer");
    const env: NodeJS.ProcessEnv = { APPIMAGE: "/usr/lib/appimagelauncher/binfmt-interpreter" };
    const found = pinAppImage(lookup(dir, {
      env,
      pid: 40,
      proc: {
        cmdline(pid) {
          if (pid === 40) return ["/tmp/.mount_StreamCleric/stream-cleric"];
          if (pid === 30) return ["/usr/lib/appimagelauncher/binfmt-interpreter", appImage];
          return null;
        },
        environ: () => null,
        ppid(pid) {
          if (pid === 40) return 30;
          if (pid === 30) return 1;
          return null;
        },
        mountinfo: () => null,
      },
    }));
    expect(found).toBe(fs.realpathSync(appImage));
    expect(env.APPIMAGE).toBe(fs.realpathSync(appImage));
    expect(found).not.toContain("binfmt-interpreter");
  });

  it("does not read pid 1 and takes APPIMAGE from a parent environment", () => {
    const dir = scratch();
    const appImage = writeAppImage(dir, "StreamCleric.AppImage");
    const seen: number[] = [];
    const found = findRunningAppImage(lookup(dir, {
      pid: 40,
      proc: {
        cmdline(pid) {
          seen.push(pid);
          return pid === 40 ? ["/tmp/.mount_StreamCleric/stream-cleric"] : ["/usr/bin/something"];
        },
        environ(pid) {
          return pid === 20 ? { APPIMAGE: appImage } : null;
        },
        ppid(pid) {
          if (pid === 40) return 20;
          if (pid === 20) return 1;
          return null;
        },
        mountinfo: () => null,
      },
    }));
    expect(found).toBe(fs.realpathSync(appImage));
    expect(seen).toEqual([40, 20]);
  });

  it("uses the fuse mount that covers this process", () => {
    const dir = scratch();
    const appImage = writeAppImage(dir, "StreamCleric-0.18.0.AppImage");
    const point = "/tmp/.mount_StreamCleric";
    const found = findRunningAppImage(lookup(dir, {
      exe: `${point}/stream-cleric`,
      env: { APPDIR: point },
      proc: {
        cmdline: () => ["/tmp/.mount_StreamCleric/stream-cleric"],
        environ: () => null,
        ppid: () => 1,
        mountinfo: () => `47 23 0:46 / ${point} rw - fuse ${mountEscape(appImage)} ro\n48 23 0:47 / /tmp/.mount_Other rw - fuse ${mountEscape(path.join(dir, "Other.AppImage"))} ro`,
      },
    }));
    expect(found).toBe(fs.realpathSync(appImage));
  });

  it("uses a command-line AppImage whose name is not the running version", () => {
    const dir = scratch();
    const appImage = writeAppImage(dir, "desk.AppImage");
    expect(findRunningAppImage(lookup(dir, { argv: [appImage] }))).toBe(fs.realpathSync(appImage));
  });

  it("recovers a stale AppImageLauncher path from the integrated directory", () => {
    const dir = scratch();
    const destination = path.join(dir, "Applications");
    fs.mkdirSync(destination);
    const appImage = writeAppImage(destination, "StreamCleric-0.18.0.AppImage");
    const missing = path.join(dir, "gone", "StreamCleric-0.18.0.AppImage");
    const found = findRunningAppImage(lookup(dir, {
      pid: 40,
      proc: {
        cmdline(pid) {
          if (pid === 30) return ["/usr/lib/appimagelauncher/binfmt-interpreter", missing];
          return ["/tmp/.mount_StreamCleric/stream-cleric"];
        },
        environ: () => null,
        ppid: (pid) => (pid === 40 ? 30 : 1),
        mountinfo: () => null,
      },
    }));
    expect(found).toBe(fs.realpathSync(appImage));
  });

  it("uses the one integrated Stream Cleric AppImage when the launcher hid the path", () => {
    const dir = scratch();
    const destination = path.join(dir, "Applications");
    fs.mkdirSync(destination);
    const appImage = writeAppImage(destination, "StreamCleric-0.19.1.AppImage");
    fs.writeFileSync(path.join(destination, "Other.AppImage"), "leave me");
    fs.mkdirSync(path.join(dir, ".config"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".config", "appimagelauncher.cfg"), "destination = ~/Applications\n");
    const found = findRunningAppImage(lookup(dir, {
      proc: {
        cmdline: () => ["/usr/bin/appimagelauncherd"],
        environ: () => null,
        ppid: () => 1,
        mountinfo: () => null,
      },
    }));
    expect(found).toBe(fs.realpathSync(appImage));
  });

  it("uses the Stream Cleric desktop file when that is the only integrated copy", () => {
    const dir = scratch();
    const appImage = writeAppImage(dir, "desk.AppImage");
    const applications = path.join(dir, ".local", "share", "applications");
    fs.mkdirSync(applications, { recursive: true });
    fs.writeFileSync(
      path.join(applications, "stream-cleric.desktop"),
      `[Desktop Entry]\nName=Stream Cleric\nExec="${appImage}" %U\n`,
    );
    const found = findRunningAppImage(lookup(dir, {
      proc: {
        cmdline: () => ["/usr/lib/appimagelauncher/binfmt-interpreter"],
        environ: () => null,
        ppid: () => 1,
        mountinfo: () => null,
      },
    }));
    expect(found).toBe(fs.realpathSync(appImage));
  });

  it("does not guess when several AppImages could be this copy", () => {
    const dir = scratch();
    const destination = path.join(dir, "Applications");
    fs.mkdirSync(destination);
    writeAppImage(destination, "StreamCleric-0.18.0.AppImage");
    writeAppImage(destination, "StreamCleric-0.19.1.AppImage");
    const env: NodeJS.ProcessEnv = {};
    expect(pinAppImage(lookup(dir, {
      env,
      proc: {
        cmdline: () => ["/usr/lib/appimagelauncher/binfmt-interpreter"],
        environ: () => null,
        ppid: () => 1,
        mountinfo: () => null,
      },
    }))).toBeNull();
    expect(env.APPIMAGE).toBeUndefined();
  });

  it("does not take an AppImage that merely sits in ~/Applications", () => {
    const dir = scratch();
    const destination = path.join(dir, "Applications");
    fs.mkdirSync(destination);
    writeAppImage(destination, "StreamCleric.AppImage");
    const env: NodeJS.ProcessEnv = {};
    expect(pinAppImage(lookup(dir, { env, argv: ["electron"] }))).toBeNull();
    expect(env.APPIMAGE).toBeUndefined();
  });

  it("rejects a relative path, a directory, and the previous file", () => {
    const dir = scratch();
    writeAppImage(dir, "StreamCleric.AppImage");
    fs.mkdirSync(path.join(dir, "folder.AppImage"));
    fs.writeFileSync(path.join(dir, "StreamCleric.AppImage.previous"), "old");
    expect(findRunningAppImage(lookup(dir, { argv: ["StreamCleric.AppImage"] }))).toBeNull();
    expect(findRunningAppImage(lookup(dir, { argv: [path.join(dir, "folder.AppImage")] }))).toBeNull();
    expect(findRunningAppImage(lookup(dir, { argv: [path.join(dir, "StreamCleric.AppImage.previous")] }))).toBeNull();
    expect(findRunningAppImage(lookup(dir, { platform: "win32", env: { APPIMAGE: writeAppImage(dir, "StreamCleric-win.AppImage") } }))).toBeNull();
  });
});

function scratch(): string {
  const dir = tempDir("cleric-appimage-");
  dirs.push(dir);
  return dir;
}

function writeAppImage(dir: string, name: string, bytes = "appimage"): string {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  return file;
}

function lookup(dir: string, patch: Partial<AppImageLookup> = {}): AppImageLookup {
  const proc: AppImageProc = {
    cmdline: () => null,
    environ: () => null,
    ppid: () => null,
    mountinfo: () => null,
    ...patch.proc,
  };
  return nodeAppImageLookup({
    platform: "linux",
    env: {},
    argv: [],
    pid: 40,
    exe: null,
    home: dir,
    ...patch,
    proc,
  });
}

function mountEscape(file: string): string {
  return file.replace(/ /g, "\\040");
}
