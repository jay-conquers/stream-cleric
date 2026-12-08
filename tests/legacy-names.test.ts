import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { brand } from "../src/shared/brand";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * 0.18.0 release notes still name the previous product. Nothing in the current
 * tree reads those names. This file builds the search token so the notes are
 * the only place the spelling remains.
 */
const ALLOW = new Set(["CHANGELOG.md"]);

const SKIP_DIRS = new Set(["node_modules", "dist", "release", "out", "coverage", ".git", ".vite", "artifacts", "__pycache__"]);
const SKIP_EXT = new Set([".png", ".ico", ".icns", ".jpg", ".jpeg", ".gif", ".webp", ".wav", ".mp3", ".ttf", ".woff", ".woff2"]);

const previousName = ["ras", "cal"].join("");
const previousPattern = new RegExp(previousName, "i");
const previousEnv = previousName.toUpperCase() + "_";

function files(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) found.push(...files(full));
    else found.push(full);
  }
  return found;
}

describe("previous product name", () => {
  it("uses only the Stream Cleric identifiers", () => {
    expect("legacy" in brand).toBe(false);
    expect(brand.envPrefix).toBe("STREAMCLERIC");
    expect(brand.configDirName).toBe("stream-cleric");
    expect(brand.dataDirName).toBe("Stream Cleric");
    expect(brand.appId).toBe("app.streamcleric.desktop");
    expect(brand.packageName).toBe("stream-cleric");
    expect(brand.botPackageName).toBe("@stream-cleric/bot");
    expect(brand.relayPackageName).toBe("@stream-cleric/relay");
    expect(brand.protocol).toBe("stream-cleric");
    expect(brand.executableName).toBe("stream-cleric");
    expect(brand.wmClass).toBe("stream-cleric");
    expect(brand.desktopFile).toBe("stream-cleric.desktop");
    expect(brand.healthService).toBe("stream-cleric");
    expect(brand.botHealthService).toBe("stream-cleric-bot");
    expect(brand.signatureHeader).toBe("x-stream-cleric-signature");
    expect(brand.logFile).toBe("stream-cleric.log");
    expect(brand.soundFolderName).toBe("StreamCleric-Assets");
    expect(brand.overlayPort).toBe(4777);
    expect(brand.portalPort).toBe(4788);
  });

  it("does not keep the previous environment prefix in the container", () => {
    const entry = readFileSync(path.join(root, "packages/bot/docker-entrypoint.cjs"), "utf8");
    const image = readFileSync(path.join(root, "packages/bot/Dockerfile"), "utf8");
    expect(entry).toContain("STREAMCLERIC_");
    expect(entry).not.toContain(previousEnv);
    expect(image).toContain("STREAMCLERIC_BOT_BIND=0.0.0.0");
    expect(image).not.toContain(previousEnv);
    expect(image).not.toContain("ENV STREAMCLERIC_BOT_DIR");
    expect(image).not.toContain("ENV STREAMCLERIC_BOT_PORT");
  });

  it("does not spell the previous product name outside the 0.18.0 release notes", () => {
    const hits: string[] = [];
    for (const full of files(root)) {
      const rel = path.relative(root, full).split(path.sep).join("/");
      if (ALLOW.has(rel)) continue;
      if (previousPattern.test(rel)) hits.push(rel);
      if (SKIP_EXT.has(path.extname(full).toLowerCase())) continue;
      let text = "";
      try {
        text = readFileSync(full, "utf8");
      } catch {
        continue;
      }
      if (text.includes("\0")) continue;
      text.split(/\r?\n/).forEach((line, index) => {
        if (previousPattern.test(line)) hits.push(`${rel}:${index + 1}: ${line.trim().slice(0, 180)}`);
      });
    }
    expect(hits).toEqual([]);
  });
});
