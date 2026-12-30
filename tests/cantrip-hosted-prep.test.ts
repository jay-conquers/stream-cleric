import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HOSTED_BUNDLE_MAX_BYTES, HostedPrepError, planBundleRanges, prepFileSource } from "../src/main/cantrip/prep";
import { readHostedPrepRecord } from "../src/main/cantrip/hosted-prep-record";
import type { MediaRunner } from "../src/main/highlights/media";
import type { RunSource } from "../src/shared/highlights";
import { tempDir } from "./helpers/tmp";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function makeDir(): string {
  const dir = tempDir("cleric-hosted-prep-");
  dirs.push(dir);
  return dir;
}

function scanWithLoudStretch(durationSec = 120): { peaks: { start: number; end: number; db: number }[]; silence: never[]; scenes: never[] } {
  const peaks = Array.from({ length: durationSec }, (_, index) => ({
    start: index,
    end: index + 1,
    db: index >= 20 && index < 30 ? -5 : -50,
  }));
  return { peaks, silence: [], scenes: [] };
}

function flatScan(durationSec = 120): { peaks: { start: number; end: number; db: number }[]; silence: never[]; scenes: never[] } {
  return { peaks: Array.from({ length: durationSec }, (_, index) => ({ start: index, end: index + 1, db: -50 })), silence: [], scenes: [] };
}

interface StubOptions {
  durationMs?: number;
  tooLarge?: boolean;
}

function stubMedia(options: StubOptions = {}): { media: MediaRunner; calls: string[][] } {
  const calls: string[][] = [];
  const durationMs = options.durationMs ?? 120_000;
  const media = {
    probe: async (file: string) => ({
      ok: true as const,
      info: {
        durationMs: file.includes("hosted-bundle") ? 41_000 : durationMs,
        width: 1920,
        height: 1080,
        fps: 30,
        hasAudio: true,
        hasVideo: true,
      },
    }),
    run: async (_binary: string, args: string[]) => {
      calls.push(args);
      const out = args[args.length - 1] ?? "";
      if (args.some((arg) => arg.includes("silencedetect") || arg.includes("showinfo"))) {
        return { ok: true as const, code: 0, stdout: "", stderr: "" };
      }
      if (args.includes("-vn") && args.includes("16000")) {
        fs.writeFileSync(out, Buffer.from("wav"));
        return { ok: true as const, code: 0, stdout: "", stderr: "" };
      }
      if (args.includes("concat")) {
        if (options.tooLarge) {
          fs.writeFileSync(out, Buffer.alloc(1));
          fs.truncateSync(out, HOSTED_BUNDLE_MAX_BYTES + 1);
          return { ok: true as const, code: 0, stdout: "", stderr: "" };
        }
        const listPath = args[args.indexOf("-i") + 1] ?? "";
        const list = fs.readFileSync(listPath, "utf8");
        const parts = [...list.matchAll(/file '(.+)'/g)].map((match) => fs.readFileSync(match[1]!, "utf8"));
        fs.writeFileSync(out, parts.join("|"));
        return { ok: true as const, code: 0, stdout: "", stderr: "" };
      }
      fs.writeFileSync(out, Buffer.from(`tile:${args.join(",")}`));
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    },
  } as unknown as MediaRunner;
  return { media, calls };
}

function sourceFor(recording: string): RunSource {
  return { key: "s1", source: { kind: "file", path: recording, startMs: 0 } };
}

function recording(dir: string): string {
  const file = path.join(dir, "stream.mp4");
  fs.writeFileSync(file, Buffer.from("recording"));
  return file;
}

describe("hosted bundle range plan", () => {
  it("pads each candidate by CLIP_PAD_SEC and merges overlaps", () => {
    expect(planBundleRanges([
      { startSec: 10, endSec: 40 },
      { startSec: 35, endSec: 50 },
      { startSec: 100, endSec: 120 },
    ], 300)).toEqual([
      { startSec: 5, endSec: 55 },
      { startSec: 95, endSec: 125 },
    ]);
  });

  it("clamps to the recording and drops empty ranges", () => {
    expect(planBundleRanges([
      { startSec: -20, endSec: 3 },
      { startSec: 299, endSec: 400 },
      { startSec: 300, endSec: 310 },
    ], 300)).toEqual([
      { startSec: 0, endSec: 8 },
      { startSec: 294, endSec: 300 },
    ]);
  });
});

describe("hosted file prep", () => {
  it("builds a segment map and fingerprints the produced bundle bytes", async () => {
    const dir = makeDir();
    const file = recording(dir);
    fs.writeFileSync(path.join(dir, "scan.json"), JSON.stringify(scanWithLoudStretch()));
    const { media, calls } = stubMedia({ durationMs: 120_000 });
    const result = await prepFileSource({ runDir: dir, sources: [sourceFor(file)], runSource: sourceFor(file), media, leadInSkipSec: 0 });

    expect(result.quiet).toBe(false);
    expect(result.fingerprint).not.toBeNull();
    expect(result.segmentMap.length).toBeGreaterThan(0);
    expect(result.bundleFile).toBe(path.join(dir, "hosted-bundle.mp4"));
    const bytes = fs.readFileSync(result.bundleFile!);
    expect(result.fingerprint?.sizeBytes).toBe(bytes.byteLength);
    expect(result.fingerprint?.probeHash).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(result.fingerprint?.durationSec).toBe(41);
    expect(calls.some((args) => args.includes("concat"))).toBe(true);

    // The segment map is contiguous in object time and each tile's source
    // length equals its object length.
    let cursor = 0;
    for (const entry of result.segmentMap) {
      expect(entry.objectStartSec).toBe(cursor);
      expect(entry.objectEndSec - entry.objectStartSec).toBeCloseTo(entry.sourceEndSec - entry.sourceStartSec, 6);
      cursor = entry.objectEndSec;
    }
    expect(readHostedPrepRecord(dir)?.fingerprint.probeHash).toBe(result.fingerprint?.probeHash);
  });

  it("reuses an intact bundle and never re-cuts it", async () => {
    const dir = makeDir();
    const file = recording(dir);
    fs.writeFileSync(path.join(dir, "scan.json"), JSON.stringify(scanWithLoudStretch()));
    const first = stubMedia();
    const one = await prepFileSource({ runDir: dir, sources: [sourceFor(file)], runSource: sourceFor(file), media: first.media, leadInSkipSec: 0 });
    const cutCalls = first.calls.filter((args) => !args.includes("concat")).length;
    expect(cutCalls).toBeGreaterThan(0);

    const second = stubMedia();
    const two = await prepFileSource({ runDir: dir, sources: [sourceFor(file)], runSource: sourceFor(file), media: second.media, leadInSkipSec: 0 });
    expect(second.calls.filter((args) => !args.includes("concat"))).toHaveLength(0);
    expect(two.fingerprint).toEqual(one.fingerprint);
    expect(two.segmentMap).toEqual(one.segmentMap);
  });

  it("re-cuts when the bundle bytes no longer match the fingerprint", async () => {
    const dir = makeDir();
    const file = recording(dir);
    fs.writeFileSync(path.join(dir, "scan.json"), JSON.stringify(scanWithLoudStretch()));
    const first = stubMedia();
    await prepFileSource({ runDir: dir, sources: [sourceFor(file)], runSource: sourceFor(file), media: first.media, leadInSkipSec: 0 });
    fs.appendFileSync(path.join(dir, "hosted-bundle.mp4"), "corrupted");
    const second = stubMedia();
    await prepFileSource({ runDir: dir, sources: [sourceFor(file)], runSource: sourceFor(file), media: second.media, leadInSkipSec: 0 });
    expect(second.calls.filter((args) => !args.includes("concat")).length).toBeGreaterThan(0);
  });

  it("reports a source with zero candidates as quiet and cuts nothing", async () => {
    const dir = makeDir();
    const file = recording(dir);
    fs.writeFileSync(path.join(dir, "scan.json"), JSON.stringify(flatScan()));
    const { media, calls } = stubMedia();
    const result = await prepFileSource({ runDir: dir, sources: [sourceFor(file)], runSource: sourceFor(file), media, leadInSkipSec: 0 });
    expect(result).toMatchObject({ quiet: true, segmentMap: [], fingerprint: null, bundleFile: null, bytes: 0 });
    expect(calls).toHaveLength(0);
    expect(fs.existsSync(path.join(dir, "hosted-bundle.mp4"))).toBe(false);
  });

  it("refuses a bundle over 1 GB by source name, before any preflight", async () => {
    const dir = makeDir();
    const file = recording(dir);
    fs.writeFileSync(path.join(dir, "scan.json"), JSON.stringify(scanWithLoudStretch()));
    const { media } = stubMedia({ tooLarge: true });
    const error = await prepFileSource({ runDir: dir, sources: [sourceFor(file)], runSource: sourceFor(file), media, leadInSkipSec: 0 })
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(HostedPrepError);
    expect((error as HostedPrepError).code).toBe("media_too_large");
    expect((error as Error).message).toContain("stream.mp4");
    expect((error as Error).message).toContain("1 GB");
    expect(fs.existsSync(path.join(dir, "hosted-bundle.mp4"))).toBe(false);
  });

  it("uses the recorded content-start boundary so early candidates stay excluded", async () => {
    const dir = makeDir();
    const file = recording(dir);
    const peaks = Array.from({ length: 120 }, (_, index) => ({ start: index, end: index + 1, db: index >= 5 && index < 15 ? -5 : -50 }));
    fs.writeFileSync(path.join(dir, "scan.json"), JSON.stringify({ peaks, silence: [], scenes: [] }));
    const { media } = stubMedia();
    const result = await prepFileSource({
      runDir: dir,
      sources: [sourceFor(file)],
      runSource: sourceFor(file),
      media,
      leadInSkipSec: 0,
      contentStart: { source: "configured", startSec: 20 },
    });
    expect(result.quiet).toBe(true);
    expect(result.contentStart).toEqual({ source: "configured", startSec: 20 });
  });
});
