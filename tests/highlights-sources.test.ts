import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isHighlightsVideo, listSourceFiles } from "../src/main/highlights/sources";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-highlights-sources-"));
  dirs.push(dir);
  return dir;
}

describe("highlights source listing", () => {
  it("knows the four video extensions, case-insensitively", () => {
    for (const name of ["a.mp4", "b.MKV", "c.mov", "d.WebM"]) expect(isHighlightsVideo(name), name).toBe(true);
    for (const name of ["a.txt", "b.mp3", "c.m4v"]) expect(isHighlightsVideo(name), name).toBe(false);
  });

  it("lists video files newest first with size, date, and a sibling-signals badge", () => {
    const dir = tempDir();
    const older = path.join(dir, "older.mp4");
    const newer = path.join(dir, "newer.mkv");
    fs.writeFileSync(older, Buffer.alloc(10));
    fs.writeFileSync(newer, Buffer.alloc(20));
    fs.writeFileSync(`${newer}.signals.json`, "{}");
    fs.writeFileSync(path.join(dir, "notes.txt"), "ignore me");
    fs.mkdirSync(path.join(dir, "folder.mp4"));
    fs.utimesSync(older, new Date(1_000), new Date(1_000));
    fs.utimesSync(newer, new Date(2_000), new Date(2_000));

    const listing = listSourceFiles(dir);
    expect(listing.error).toBeUndefined();
    expect(listing.files.map((file) => file.name)).toEqual(["newer.mkv", "older.mp4"]);
    expect(listing.files[0]).toMatchObject({ name: "newer.mkv", sizeBytes: 20, hasSignals: true });
    expect(listing.files[0]?.modifiedAt).toBeGreaterThan(1_000);
    expect(listing.files[1]).toMatchObject({ name: "older.mp4", sizeBytes: 10, hasSignals: false });
  });

  it("reports a missing folder as a note, and an empty folder as no files", () => {
    expect(listSourceFiles("")).toEqual({ folder: "", files: [] });
    const missing = listSourceFiles(path.join(tempDir(), "missing"));
    expect(missing.files).toEqual([]);
    expect(missing.error).toContain("could not be read");
    const empty = listSourceFiles(tempDir());
    expect(empty.files).toEqual([]);
    expect(empty.error).toBeUndefined();
  });
});
