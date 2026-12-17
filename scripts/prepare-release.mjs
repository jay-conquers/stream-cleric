#!/usr/bin/env node
/**
 * Checks a stable tag's installers before anything is uploaded.
 * The tag workflow runs this. It does not contact GitHub and it does not
 * call electron-updater. A mismatch deletes no installer; the upload does not run.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const STABLE_TAG = /^v(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

const CHANNELS = {
  linux: {
    manifest: "latest-linux.yml",
    installer: (version) => `StreamCleric-${version}.AppImage`,
  },
  win: {
    manifest: "latest.yml",
    installer: (version) => `StreamCleric-${version}-win-x64.exe`,
  },
  mac: {
    manifest: null,
    installer: (version) => `StreamCleric-${version}-mac-arm64.dmg`,
  },
};

function fail(message) {
  throw new Error(message);
}

export function stableReleaseVersion(tag) {
  const match = STABLE_TAG.exec(tag);
  if (!match) return null;
  return `${match[1]}.${match[2]}.${match[3]}`;
}

export function packageVersion(root) {
  const raw = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  if (typeof raw.version !== "string" || !SEMVER.test(raw.version)) {
    fail("package.json version is not MAJOR.MINOR.PATCH");
  }
  return raw.version;
}

function releaseVersion(explicit) {
  const version = explicit || process.env.RELEASE_VERSION || "";
  if (!SEMVER.test(version)) fail("The release version is not MAJOR.MINOR.PATCH.");
  const actual = packageVersion(process.cwd());
  if (actual !== version) fail(`package.json version ${actual} is not the tag version ${version}.`);
  return version;
}

function installerSet(version) {
  return {
    appImage: CHANNELS.linux.installer(version),
    nsis: CHANNELS.win.installer(version),
    dmg: CHANNELS.mac.installer(version),
  };
}

function decodeSha512(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const digest = Buffer.from(value, "base64");
  if (digest.length !== 64 || digest.toString("base64") !== value) return null;
  return digest;
}

function sameBytes(left, right) {
  return left.length === right.length && timingSafeEqual(left, right);
}

function sha256Line(dir, name) {
  const hex = createHash("sha256").update(fs.readFileSync(path.join(dir, name))).digest("hex");
  return `${hex}  ${name}`;
}

function checksumText(dir, names) {
  return `${names.map((name) => sha256Line(dir, name)).sort().join("\n")}\n`;
}

function verifyChecksumText(dir, text, names) {
  if (!text.endsWith("\n")) fail("SHA256SUMS.txt has no trailing newline.");
  const lines = text.slice(0, -1).split("\n");
  const expected = [...names].sort();
  if (lines.length !== expected.length) fail("SHA256SUMS.txt does not list the three installers.");
  const seen = [];
  for (const line of lines) {
    const match = /^([0-9a-f]{64})  (\S+)$/.exec(line);
    if (!match) fail("SHA256SUMS.txt is not sha256sum form (digest, two spaces, file name).");
    if (!expected.includes(match[2])) fail(`SHA256SUMS.txt names ${match[2]}, which is not one of the three installers.`);
    const actual = Buffer.from(createHash("sha256").update(fs.readFileSync(path.join(dir, match[2]))).digest("hex"));
    if (!sameBytes(Buffer.from(match[1]), actual)) fail(`${match[2]} does not match its SHA256SUMS.txt line.`);
    seen.push(match[2]);
  }
  if (seen.slice().sort().join("\n") !== expected.join("\n")) fail("SHA256SUMS.txt does not list each installer once.");
}

/**
 * Parses the flat electron-builder update manifest by hand. The publish
 * job runs this script with no node_modules at all (nothing a dependency
 * ships may execute next to the publishing credential), so no YAML
 * library may be involved. The manifest shape is small and stable:
 * top-level `key: value` scalars plus one `files:` block list whose
 * entries are `- key: value` followed by indented `key: value` lines.
 * Anything outside that shape is a parse failure, reported as such.
 */
function parseManifestScalar(raw, channelFile) {
  const value = raw.trim();
  if (value.startsWith('"')) {
    try {
      const parsed = JSON.parse(value);
      if (typeof parsed === "string") return parsed;
    } catch {
      // fall through to the parse failure below
    }
    fail(`${channelFile} could not be parsed.`);
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  if (/^-?\d+$/.test(value)) {
    const number = Number(value);
    if (Number.isSafeInteger(number)) return number;
  }
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "" || value === "null" || value === "~") return null;
  return value;
}

function parseUpdateManifest(text, channelFile) {
  const bad = () => fail(`${channelFile} could not be parsed.`);
  const row = {};
  let files = null;
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    const pair = /^([A-Za-z0-9_.-]+):(?:\s+(.*))?$/.exec(line);
    if (indent === 0) {
      current = null;
      if (!pair) bad();
      const [, key, value] = /** @type {RegExpExecArray} */ (pair);
      if (key === "files") {
        if (value !== undefined && value.trim() !== "") bad();
        files = [];
        row.files = files;
      } else {
        row[key] = value === undefined ? null : parseManifestScalar(value, channelFile);
      }
    } else if (files) {
      let entryLine = line;
      if (entryLine.startsWith("- ")) {
        current = {};
        files.push(current);
        entryLine = entryLine.slice(2).trim();
      }
      const entryPair = /^([A-Za-z0-9_.-]+):(?:\s+(.*))?$/.exec(entryLine);
      if (!entryPair) bad();
      const [, key, value] = /** @type {RegExpExecArray} */ (entryPair);
      if (!current) bad();
      /** @type {Record<string, unknown>} */ (current)[key] =
        value === undefined ? null : parseManifestScalar(value, channelFile);
    } else {
      bad();
    }
  }
  return row;
}

function verifyManifest(dir, channelFile, installerName, version) {
  let text;
  try {
    text = fs.readFileSync(path.join(dir, channelFile), "utf8");
  } catch {
    fail(`${channelFile} could not be read.`);
  }
  const row = parseUpdateManifest(text, channelFile);
  if (Object.keys(row).length === 0) fail(`${channelFile} is not an update manifest.`);
  if (row.version !== version) fail(`${channelFile} version is not ${version}.`);
  if (!Array.isArray(row.files)) fail(`${channelFile} has no file list.`);
  for (const entry of row.files) {
    if (!entry || typeof entry !== "object" || typeof entry.url !== "string" || entry.url !== path.posix.basename(entry.url)) {
      fail(`${channelFile} names a file outside this release.`);
    }
  }
  const matches = row.files.filter((entry) => entry.url === installerName);
  if (matches.length !== 1) fail(`${channelFile} does not name ${installerName} once.`);
  const file = matches[0];
  if (typeof file.sha512 !== "string" || !Number.isSafeInteger(file.size)) {
    fail(`${channelFile} is missing a SHA-512 or a size for ${installerName}.`);
  }
  const bytes = fs.readFileSync(path.join(dir, installerName));
  if (file.size !== bytes.length) fail(`${installerName} size does not match ${channelFile}.`);
  const expected = decodeSha512(file.sha512);
  const actual = createHash("sha512").update(bytes).digest();
  if (!expected || !sameBytes(expected, actual)) fail(`${installerName} SHA-512 does not match ${channelFile}.`);
  if (row.path != null && row.path !== installerName) fail(`${channelFile} path is not ${installerName}.`);
  if (typeof row.sha512 === "string") {
    const top = decodeSha512(row.sha512);
    if (!top || !sameBytes(top, actual)) fail(`${channelFile} top-level SHA-512 does not match ${installerName}.`);
  }
}

function listedFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).map((entry) => {
    if (entry.isSymbolicLink() || !entry.isFile()) fail(`${entry.name} is not a release file.`);
    return entry.name;
  });
}

export async function prepareReleaseDirectory(dir, version) {
  const names = installerSet(version);
  const installers = [names.appImage, names.nsis, names.dmg];
  const required = new Set([...installers, "latest.yml", "latest-linux.yml"]);
  const allowed = new Set([...required, "SHA256SUMS.txt"]);
  const present = listedFiles(dir);
  if (present.includes("latest-mac.yml")) {
    fail("latest-mac.yml is not published. macOS stays a manual DMG until the app is signed.");
  }
  for (const name of present) {
    if (!allowed.has(name)) fail(`${name} is not a release asset.`);
  }
  for (const name of required) {
    if (!present.includes(name)) fail(`missing ${name}.`);
  }
  verifyManifest(dir, "latest.yml", names.nsis, version);
  verifyManifest(dir, "latest-linux.yml", names.appImage, version);
  const text = checksumText(dir, installers);
  verifyChecksumText(dir, text, installers);
  const sums = path.join(dir, "SHA256SUMS.txt");
  const partial = path.join(dir, ".SHA256SUMS.txt.partial");
  fs.writeFileSync(partial, text);
  try {
    const written = fs.readFileSync(partial, "utf8");
    if (written !== text) fail("SHA256SUMS.txt changed while it was written.");
    verifyChecksumText(dir, written, installers);
    fs.rmSync(sums, { force: true });
    fs.renameSync(partial, sums);
    verifyChecksumText(dir, fs.readFileSync(sums, "utf8"), installers);
  } catch (error) {
    fs.rmSync(partial, { force: true });
    fs.rmSync(sums, { force: true });
    throw error;
  }
}

function requireChannel(channel, version) {
  const spec = CHANNELS[channel];
  if (!spec) fail("--require-channel is linux, win, or mac.");
  const releaseDir = "release";
  const macFeed = path.join(releaseDir, "latest-mac.yml");
  if (fs.existsSync(macFeed)) fail("latest-mac.yml is not published. macOS stays a manual DMG until the app is signed.");
  const required = [spec.installer(version)];
  if (spec.manifest) required.push(spec.manifest);
  for (const name of required) {
    const file = path.join(releaseDir, name);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) fail(`missing ${file}.`);
  }
}

function flag(name) {
  const index = process.argv.indexOf(name);
  if (index < 0) return { present: false, value: "" };
  const next = process.argv[index + 1];
  if (next && !next.startsWith("--")) return { present: true, value: next };
  return { present: true, value: "" };
}

async function main() {
  const check = flag("--check-tag");
  const expectVersion = flag("--expect-version");
  const channel = flag("--require-channel");
  const dir = flag("--dir");
  if (!check.present && !expectVersion.present && !channel.present && !dir.present) {
    fail("usage: node scripts/prepare-release.mjs --check-tag | --expect-version | --require-channel linux|win|mac | --dir <directory>");
  }
  if (check.present) {
    const tag = check.value || process.env.RELEASE_TAG || "";
    if (!tag) fail("--check-tag needs a tag.");
    const version = stableReleaseVersion(tag);
    if (version) process.stdout.write(`version=${version}\n`);
    else {
      console.error("Not a stable MAJOR.MINOR.PATCH tag. A prerelease is published by hand, without latest.yml.");
      process.stdout.write("version=\n");
    }
  }
  const needsVersion = expectVersion.present || channel.present || dir.present;
  const version = needsVersion ? releaseVersion(expectVersion.value) : "";
  if (channel.present) requireChannel(channel.value, version);
  if (dir.present) {
    if (!dir.value) fail("--dir needs a directory.");
    await prepareReleaseDirectory(path.resolve(dir.value), version);
    console.error(`Checked ${version}. SHA256SUMS.txt matches the installers.`);
  }
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
