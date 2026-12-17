import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { verifyUpdateBytes } from "../src/main/app-updater";
import { validSemver } from "../src/shared/widget-package";
import { tempDir } from "./helpers/tmp";

const root = process.cwd();
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function version(): string {
  const raw = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { version: string };
  return raw.version;
}

function run(args: string[], env: Record<string, string> = {}) {
  const base = { ...process.env };
  delete base.RELEASE_VERSION;
  delete base.RELEASE_TAG;
  delete base.GH_TOKEN;
  return spawnSync(process.execPath, [path.join(root, "scripts/prepare-release.mjs"), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...base, ...env },
  });
}

function sha512(bytes: Buffer): string {
  return createHash("sha512").update(bytes).digest("base64");
}

function manifest(appVersion: string, file: string, bytes: Buffer, patch?: (text: string) => string): string {
  const hash = sha512(bytes);
  const text = [
    `version: ${JSON.stringify(appVersion)}`,
    "files:",
    `  - url: ${file}`,
    `    sha512: ${hash}`,
    `    size: ${bytes.length}`,
    `path: ${file}`,
    `sha512: ${hash}`,
    "releaseDate: \"2026-12-06T00:00:00.000Z\"",
    "",
  ].join("\n");
  return patch ? patch(text) : text;
}

function stage(appVersion = version()): { dir: string; files: Record<"appImage" | "nsis" | "dmg", Buffer> } {
  const dir = tempDir("cleric-release-");
  dirs.push(dir);
  const files = {
    appImage: Buffer.from(`appimage-${appVersion}`),
    nsis: Buffer.from(`nsis-${appVersion}`),
    dmg: Buffer.from(`dmg-${appVersion}`),
  };
  const names = {
    appImage: `StreamCleric-${appVersion}.AppImage`,
    nsis: `StreamCleric-${appVersion}-win-x64.exe`,
    dmg: `StreamCleric-${appVersion}-mac-arm64.dmg`,
  };
  fs.writeFileSync(path.join(dir, names.appImage), files.appImage);
  fs.writeFileSync(path.join(dir, names.nsis), files.nsis);
  fs.writeFileSync(path.join(dir, names.dmg), files.dmg);
  fs.writeFileSync(path.join(dir, "latest-linux.yml"), manifest(appVersion, names.appImage, files.appImage));
  fs.writeFileSync(path.join(dir, "latest.yml"), manifest(appVersion, names.nsis, files.nsis));
  return { dir, files };
}

describe("prepare-release", () => {
  it("writes SHA256SUMS.txt only when the SHA-512 and the size match", () => {
    const appVersion = version();
    const { dir, files } = stage(appVersion);
    const result = run(["--dir", dir, "--expect-version", appVersion]);
    expect(result.status, result.stderr).toBe(0);
    const again = run(["--dir", dir, "--expect-version", appVersion]);
    expect(again.status, again.stderr).toBe(0);
    const sums = fs.readFileSync(path.join(dir, "SHA256SUMS.txt"), "utf8");
    const lines = sums.trim().split("\n");
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line).toMatch(/^[0-9a-f]{64}  \S+$/);
    expect(sums.endsWith("\n")).toBe(true);
    expect(lines.some((line) => line.endsWith(".AppImage"))).toBe(true);
    expect(lines.some((line) => line.endsWith("-win-x64.exe"))).toBe(true);
    expect(lines.some((line) => line.endsWith("-mac-arm64.dmg"))).toBe(true);
    expect(verifyUpdateBytes(files.nsis, {
      url: `StreamCleric-${appVersion}-win-x64.exe`,
      sha512: sha512(files.nsis),
      size: files.nsis.length,
    })).toBeNull();
    if (process.platform === "linux") {
      const check = spawnSync("sha256sum", ["-c", "SHA256SUMS.txt"], { cwd: dir, encoding: "utf8" });
      expect(check.status, check.stderr).toBe(0);
    }
  });

  it("refuses a bad SHA-512, a bad size, and latest-mac.yml without leaving a checksum file", () => {
    const appVersion = version();
    const badHash = stage(appVersion);
    const yml = path.join(badHash.dir, "latest.yml");
    fs.writeFileSync(yml, fs.readFileSync(yml, "utf8").replace("sha512: ", "sha512: A"));
    expect(run(["--dir", badHash.dir, "--expect-version", appVersion]).status).toBe(1);
    expect(fs.existsSync(path.join(badHash.dir, "SHA256SUMS.txt"))).toBe(false);
    expect(fs.existsSync(path.join(badHash.dir, ".SHA256SUMS.txt.partial"))).toBe(false);

    const badSize = stage(appVersion);
    const sized = path.join(badSize.dir, "latest-linux.yml");
    fs.writeFileSync(sized, fs.readFileSync(sized, "utf8").replace(/size: \d+/, "size: 1"));
    expect(run(["--dir", badSize.dir, "--expect-version", appVersion]).status).toBe(1);
    expect(fs.existsSync(path.join(badSize.dir, "SHA256SUMS.txt"))).toBe(false);

    const mac = stage(appVersion);
    fs.writeFileSync(path.join(mac.dir, "latest-mac.yml"), "version: 0.0.0\n");
    const refused = run(["--dir", mac.dir, "--expect-version", appVersion]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toMatch(/latest-mac\.yml/);
    expect(fs.existsSync(path.join(mac.dir, "SHA256SUMS.txt"))).toBe(false);
  });

  it("reports a missing manifest distinctly from a malformed one", () => {
    const appVersion = version();
    const missing = stage(appVersion);
    fs.rmSync(path.join(missing.dir, "latest.yml"));
    const unreadable = run(["--dir", missing.dir, "--expect-version", appVersion]);
    expect(unreadable.status).toBe(1);
    expect(unreadable.stderr).toMatch(/missing latest\.yml\./);
    expect(fs.existsSync(path.join(missing.dir, "SHA256SUMS.txt"))).toBe(false);

    const malformed = stage(appVersion);
    fs.writeFileSync(path.join(malformed.dir, "latest.yml"), "version 0.33.0\nfiles are not a list\n");
    const unparsable = run(["--dir", malformed.dir, "--expect-version", appVersion]);
    expect(unparsable.status).toBe(1);
    expect(unparsable.stderr).toMatch(/latest\.yml could not be parsed\./);
    expect(fs.existsSync(path.join(malformed.dir, "SHA256SUMS.txt"))).toBe(false);
  });

  it("tolerates extra keys in a manifest file entry", () => {
    const appVersion = version();
    const { dir } = stage(appVersion);
    const yml = path.join(dir, "latest.yml");
    fs.writeFileSync(yml, fs.readFileSync(yml, "utf8").replace(/^(    size: \d+)$/m, "$1\n    blockMapSize: 42"));
    const result = run(["--dir", dir, "--expect-version", appVersion]);
    expect(result.status, result.stderr).toBe(0);
  });

  it("refuses a mismatched path, an outside name, an extra file, and the wrong version", () => {
    const appVersion = version();
    const top = stage(appVersion);
    const topFile = path.join(top.dir, "latest.yml");
    const topText = fs.readFileSync(topFile, "utf8");
    const topAt = topText.lastIndexOf("sha512: ");
    fs.writeFileSync(topFile, `${topText.slice(0, topAt)}sha512: A${topText.slice(topAt + "sha512: ".length)}`);
    expect(run(["--dir", top.dir, "--expect-version", appVersion]).stderr).toMatch(/top-level SHA-512/);

    const wrongPath = stage(appVersion);
    const yml = path.join(wrongPath.dir, "latest.yml");
    const text = fs.readFileSync(yml, "utf8");
    fs.writeFileSync(yml, text.replace(/^path: .+$/m, "path: other.exe"));
    expect(run(["--dir", wrongPath.dir, "--expect-version", appVersion]).stderr).toMatch(/path/);

    const outside = stage(appVersion);
    const linux = path.join(outside.dir, "latest-linux.yml");
    fs.writeFileSync(linux, fs.readFileSync(linux, "utf8").replace(/url: \S+/, "url: ../StreamCleric.AppImage"));
    expect(run(["--dir", outside.dir, "--expect-version", appVersion]).status).toBe(1);

    const extra = stage(appVersion);
    fs.writeFileSync(path.join(extra.dir, "latest-linux-beta.yml"), "version: 0.0.0\n");
    expect(run(["--dir", extra.dir, "--expect-version", appVersion]).status).toBe(1);

    const other = stage(appVersion);
    const win = path.join(other.dir, "latest.yml");
    fs.writeFileSync(win, fs.readFileSync(win, "utf8").replaceAll(appVersion, "9.9.9"));
    expect(run(["--dir", other.dir, "--expect-version", appVersion]).status).toBe(1);

    expect(run(["--expect-version", "9.9.9"]).status).toBe(1);
    expect(run(["--dir", other.dir]).status).toBe(1);
  });

  it("accepts only a stable vMAJOR.MINOR.PATCH tag", () => {
    const appVersion = version();
    expect(validSemver(appVersion)).toBe(true);
    const stable = run(["--check-tag", `v${appVersion}`]);
    expect(stable.status).toBe(0);
    expect(stable.stdout).toBe(`version=${appVersion}\n`);
    for (const tag of ["v1.2.3-beta.1", "v1.2", "v01.2.3", "1.2.3", "vv1.2.3"]) {
      const skipped = run(["--check-tag", tag]);
      expect(skipped.status, tag).toBe(0);
      expect(skipped.stdout, tag).toBe("version=\n");
      expect(skipped.stderr, tag).toMatch(/prerelease/);
    }
    expect(run(["--check-tag"], { RELEASE_TAG: `v${appVersion}` }).stdout).toBe(`version=${appVersion}\n`);
    expect(run(["--check-tag"]).status).toBe(1);
  });

  it("requires the channel file for linux and windows and refuses latest-mac.yml", () => {
    const appVersion = version();
    const release = path.join(root, "release");
    const made = !fs.existsSync(release);
    fs.mkdirSync(release, { recursive: true });
    const names = [
      `StreamCleric-${appVersion}.AppImage`,
      `StreamCleric-${appVersion}-win-x64.exe`,
      `StreamCleric-${appVersion}-mac-arm64.dmg`,
      "latest.yml",
      "latest-linux.yml",
    ];
    try {
      for (const name of names) fs.writeFileSync(path.join(release, name), "x");
      expect(run(["--require-channel", "linux"], { RELEASE_VERSION: appVersion }).status).toBe(0);
      expect(run(["--require-channel", "win"], { RELEASE_VERSION: appVersion }).status).toBe(0);
      expect(run(["--require-channel", "mac"], { RELEASE_VERSION: appVersion }).status).toBe(0);
      fs.writeFileSync(path.join(release, "latest-mac.yml"), "nope");
      expect(run(["--require-channel", "mac"], { RELEASE_VERSION: appVersion }).status).toBe(1);
    } finally {
      for (const name of [...names, "latest-mac.yml"]) fs.rmSync(path.join(release, name), { force: true });
      if (made) fs.rmSync(release, { recursive: true, force: true });
    }
  });
});

describe("release workflow", () => {
  it("publishes only from a stable tag, and pull requests stay --publish never", () => {
    const release = fs.readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8");
    const pull = fs.readFileSync(path.join(root, ".github/workflows/appimage.yml"), "utf8");
    const script = fs.readFileSync(path.join(root, "scripts/prepare-release.mjs"), "utf8");
    const builder = fs.readFileSync(path.join(root, "electron-builder.yml"), "utf8");
    const appimage = fs.readFileSync(path.join(root, "scripts/build-appimage.sh"), "utf8");
    expect(release).toContain('tags:\n      - "v*"');
    expect(release).not.toContain("pull_request");
    expect(release).not.toContain("workflow_dispatch");
    expect(release).not.toContain("docker");
    expect(release).not.toContain("checkForUpdates");
    expect(release.match(/electron-builder[^\n]*--publish never/g)).toHaveLength(3);
    expect(release.match(/-c\.publish\.provider=github/g)).toHaveLength(3);
    expect(release.match(/-c\.publish\.owner=jay-conquers/g)).toHaveLength(3);
    expect(release.match(/-c\.publish\.repo=stream-cleric/g)).toHaveLength(3);
    const releaseWin = jobBody(release, "windows");
    expect(packagingStep(releaseWin)).toContain("shell: bash");
    const dotted = dottedFlagSteps(releaseWin);
    expect(dotted).toEqual([packagingStep(releaseWin)]);
    for (const step of dotted) expect(step).toContain("shell: bash");
    expect(dottedFlagSteps(jobBody(release, "gate"))).toEqual([]);
    expect(dottedFlagSteps(jobBody(release, "publish"))).toEqual([]);
    expect(jobBody(release, "appimage")).toContain("runs-on: ubuntu-latest");
    expect(jobBody(release, "macos")).toContain("runs-on: [self-hosted, macOS, ARM64, macbook-ci]");
    expect(release.match(/contents: write/g)).toEqual(["contents: write"]);
    expect(release.match(/GH_TOKEN/g)).toEqual(["GH_TOKEN"]);
    expect(release).toContain("GH_TOKEN: ${{ github.token }}");
    expect(release).toContain("--verify-tag");
    expect(release).toContain("--repo jay-conquers/stream-cleric");
    expect(release).not.toContain("--prerelease");
    const upload = release.slice(release.indexOf("gh release create"));
    expect(upload).toContain("StreamCleric-${RELEASE_VERSION}.AppImage");
    expect(upload).toContain("StreamCleric-${RELEASE_VERSION}-win-x64.exe");
    expect(upload).toContain("StreamCleric-${RELEASE_VERSION}-mac-arm64.dmg");
    expect(upload).toContain("SHA256SUMS.txt");
    expect(upload).toContain("latest.yml");
    expect(upload).toContain("latest-linux.yml");
    expect(upload).not.toContain("latest-mac.yml");
    expect(upload).not.toContain("*");
    expect(script).toContain("latest-mac.yml is not published");
    expect(script).toContain("StreamCleric-${version}.AppImage");
    expect(script).toContain("StreamCleric-${version}-win-x64.exe");
    expect(script).toContain("StreamCleric-${version}-mac-arm64.dmg");
    expect(script).not.toMatch(/["']electron-updater["']/);
    expect(script).not.toContain("checkForUpdates");
    expect(script).not.toMatch(/from "node:https?"/);
    expect(script).not.toContain("fetch(");
    expect(pull).toContain("pull_request");
    expect(pull).toContain("contents: read");
    expect(pull).not.toContain("contents: write");
    expect(pull).not.toContain("gh release");
    const pullWin = jobBody(pull, "windows");
    expect(packagingStep(pullWin)).toContain("shell: bash");
    for (const step of dottedFlagSteps(pullWin)) expect(step).toContain("shell: bash");
    expect(packagingStep(pullWin)).toContain(
      "npx electron-builder --win nsis --publish never -c.publish.provider=github -c.publish.owner=jay-conquers -c.publish.repo=stream-cleric",
    );
    expect(pullWin).toContain("--require-channel win");
    expect(pullWin).not.toMatch(/path:\s*[|>]?\s*\n(?:\s+.*\n)*?\s+release\/.*latest\.yml/);
    expect(pullWin).toContain("path: release/StreamCleric-*-win-*.exe");
    expect(pull).toContain("docker build");
    expect(pull).not.toContain("docker push");
    // The AppImage script, the PR workflow, and the tag workflow all package
    // with the same electron-builder invocation, so a main build and a
    // release build write identical update metadata.
    const linuxPackage =
      "npx electron-builder --linux AppImage --publish never -c.publish.provider=github -c.publish.owner=jay-conquers -c.publish.repo=stream-cleric";
    const macPackage =
      "npx electron-builder --mac dmg --publish never -c.publish.provider=github -c.publish.owner=jay-conquers -c.publish.repo=stream-cleric";
    expect(appimage).toContain(linuxPackage);
    expect(appimage).not.toContain("npm test");
    expect(jobBody(release, "appimage")).toContain(linuxPackage);
    const pullMac = jobBody(pull, "macos");
    expect(pullMac).toContain(macPackage);
    expect(pullMac).toContain("--require-channel mac");
    expect(jobBody(release, "macos")).toContain(macPackage);
    expect(jobBody(release, "macos")).toContain("--require-channel mac");
    expect(builder).toMatch(/^publish: null$/m);
    expect(builder).toMatch(/writeUpdateInfo:\s*false/);
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["build:appimage"]).toBe("./scripts/build-appimage.sh");
    for (const name of ["build:win", "build:mac"]) {
      expect(pkg.scripts[name]).toContain("--publish never");
      expect(pkg.scripts[name]).toContain(
        "-c.publish.provider=github -c.publish.owner=jay-conquers -c.publish.repo=stream-cleric",
      );
    }
  });

  it("keeps publish null on disk and lets the tag command replace it", () => {
    const probe = path.join(tempDir("cleric-publish-"), "probe.cjs");
    dirs.push(path.dirname(probe));
    fs.writeFileSync(
      probe,
      `const { createRequire } = require("module");
const requireFromRepo = createRequire(process.argv[2] + "/package.json");
const { createYargs, configureBuildCommand } = requireFromRepo("electron-builder/out/builder.js");
const { getConfig } = requireFromRepo("app-builder-lib/out/util/config/config.js");
const parsed = createYargs().command(["build", "*"], "Build", configureBuildCommand).parse([
  "--linux", "AppImage", "--publish", "never",
  "-c.publish.provider=github",
  "-c.publish.owner=jay-conquers",
  "-c.publish.repo=stream-cleric",
]);
const overlay = process.argv[3] === "overlay";
const extra = overlay ? { publish: parsed.config.publish } : {};
getConfig(process.argv[2], null, extra).then((config) => {
  process.stdout.write(JSON.stringify({
    publishFlag: parsed.publish,
    publish: config.publish ?? null,
    writeUpdateInfo: config.dmg ? config.dmg.writeUpdateInfo : null,
  }));
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
`,
    );
    const plain = spawnSync(process.execPath, [probe, root, "plain"], { encoding: "utf8" });
    expect(plain.status, plain.stderr).toBe(0);
    expect(JSON.parse(plain.stdout)).toEqual({ publishFlag: "never", publish: null, writeUpdateInfo: false });
    const overlaid = spawnSync(process.execPath, [probe, root, "overlay"], { encoding: "utf8" });
    expect(overlaid.status, overlaid.stderr).toBe(0);
    expect(JSON.parse(overlaid.stdout)).toEqual({
      publishFlag: "never",
      publish: { provider: "github", owner: "jay-conquers", repo: "stream-cleric" },
      writeUpdateInfo: false,
    });
  });

  it("calls checkForUpdates only from the desktop updater", () => {
    const files = ["src", "packages"].flatMap((dir) => walk(path.join(root, dir)));
    const callers = files.filter((file) => fs.readFileSync(file, "utf8").includes(".checkForUpdates("));
    expect(callers.map((file) => path.relative(root, file).split(path.sep).join("/"))).toEqual(["src/main/app-updater.ts"]);
  });
});

function jobBody(yaml: string, id: string): string {
  const marker = `\n  ${id}:\n`;
  const start = yaml.indexOf(marker);
  if (start < 0) throw new Error(`missing job ${id}`);
  const rest = yaml.slice(start + marker.length);
  const next = rest.search(/\n  [a-z]/);
  return next < 0 ? rest : rest.slice(0, next);
}

function steps(job: string): string[] {
  return job.split(/\n(?= {6}- )/).slice(1);
}

function packagingStep(job: string): string {
  const step = steps(job).find((item) => item.includes("npx electron-builder --win nsis"));
  if (!step) throw new Error("missing Windows packaging step");
  return step;
}

/** PowerShell splits an unquoted -name.property argument at the dot. */
function dottedFlagSteps(job: string): string[] {
  return steps(job).filter((step) => /(^|\s)-\w+\.\w+/.test(step));
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) return walk(full);
    return full.endsWith(".ts") || full.endsWith(".tsx") ? [full] : [];
  });
}
