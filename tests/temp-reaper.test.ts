import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reapStaleClericTempDirs } from "./temp-reaper";

const TWO_HOURS_MS = 2 * 60 * 60_000;

describe("reapStaleClericTempDirs", () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "temp-reaper-sandbox-"));
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("reaps only stale cleric- directories", async () => {
    const old = new Date(Date.now() - TWO_HOURS_MS);
    const staleDir = path.join(root, "cleric-old-");
    const freshDir = path.join(root, "cleric-fresh-");
    const foreignDir = path.join(root, "unrelated-");
    const staleFile = path.join(root, "cleric-file-");

    mkdirSync(staleDir);
    writeFileSync(path.join(staleDir, "inside.txt"), "stale");
    mkdirSync(freshDir);
    mkdirSync(foreignDir);
    writeFileSync(staleFile, "not a directory");
    utimesSync(staleDir, old, old);
    utimesSync(foreignDir, old, old);
    utimesSync(staleFile, old, old);

    const summary = await reapStaleClericTempDirs(root);

    expect(existsSync(staleDir)).toBe(false);
    expect(existsSync(freshDir)).toBe(true);
    expect(existsSync(foreignDir)).toBe(true);
    expect(existsSync(staleFile)).toBe(true);
    expect(summary.reaped).toBe(1);
    expect(summary.capped).toBe(false);
  });
});
