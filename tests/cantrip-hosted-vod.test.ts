import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CantripClient } from "../src/main/cantrip/client";
import { HostedRunOrchestrator } from "../src/main/cantrip/hosted";
import { readHostedSidecar } from "../src/main/cantrip/hosted-sidecar";
import { bundleMapFromTiles, prepVodCandidates, prepVodSource, type HostedClipDriver } from "../src/main/cantrip/prep-vod";
import { planTiles, readSegmentMap, writeSegmentMap, type ClipTile } from "../src/main/highlights/clips";
import { HighlightsJobStore } from "../src/main/highlights/job-store";
import { writeSelection } from "../src/main/highlights/selection";
import type { JobManifest, JobSource } from "../src/shared/highlights";
import type { HighlightSignals } from "../src/shared/highlights-signals";
import type { HighlightPick } from "../src/shared/highlights-selection";
import type { MediaRunner } from "../src/main/highlights/media";
import type { HostedCreateInput } from "../src/shared/cantrip";
import { bodyOf, fetchRouter, json } from "./helpers/fetch-router";
import { tempDir } from "./helpers/tmp";

const BASE = "https://api.cantriplabs.com";
const T0 = Date.parse("2026-12-20T18:00:00.000Z");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function makeDir(): string {
  const dir = tempDir("cleric-hosted-vod-");
  dirs.push(dir);
  return dir;
}

function vodSource(overrides: Partial<Extract<JobSource, { kind: "twitch-vod" }>> = {}): Extract<JobSource, { kind: "twitch-vod" }> {
  return {
    kind: "twitch-vod",
    vodId: "vod-1",
    broadcasterId: "broadcaster-123",
    sessionStartedAtMs: T0,
    vodCreatedAtMs: T0,
    vodDurationSec: 300,
    mutedSegments: null,
    title: "Monday Night",
    ...overrides,
  };
}

/** Raw session signals with a chat/event spike at each given VOD second. */
function signalsAt(seconds: number[], durationSec = 300): HighlightSignals {
  const buckets = Array.from({ length: Math.ceil(durationSec / 5) }, () => 1);
  for (const second of seconds) buckets[Math.floor(second / 5)] = 30;
  return {
    version: 1,
    startedAtMs: T0,
    buckets,
    events: seconds.map((second) => ({ atMs: T0 + second * 1000, kind: "raid", magnitude: 100 })),
  };
}

function mappedSignals(seconds: number[], durationSec = 300): { buckets: number[]; events: { atSec: number; kind: string; magnitude: number }[] } {
  const buckets = Array.from({ length: Math.ceil(durationSec / 5) }, () => 1);
  for (const second of seconds) buckets[Math.floor(second / 5)] = 30;
  return { buckets, events: seconds.map((atSec) => ({ atSec, kind: "raid", magnitude: 100 })) };
}

interface DriverOptions {
  fail?: boolean;
  onCall?: (input: { sourceDir: string; tiles: ClipTile[] }) => void;
}

/** A stub of the shipped clip driver: writes ready records + tile files, never a Twitch call. */
function fakeDriver(options: DriverOptions = {}): { driver: HostedClipDriver; calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    driver: {
      pullClipTiles: async ({ sourceDir, tiles }) => {
        calls += 1;
        options.onCall?.({ sourceDir, tiles });
        const map = readSegmentMap(sourceDir);
        for (const tile of tiles) {
          const existing = map.segments[tile.id];
          if (existing?.state === "ready" && existing.localFile && fs.existsSync(existing.localFile)) continue;
          if (options.fail) {
            map.segments[tile.id] = { state: "failed", reason: "The VOD is not available on Twitch." };
            continue;
          }
          const clipsDir = path.join(sourceDir, "clips");
          fs.mkdirSync(clipsDir, { recursive: true });
          const file = path.join(clipsDir, `${tile.id}.mp4`);
          fs.writeFileSync(file, Buffer.from(`clip:${tile.id}`));
          map.segments[tile.id] = {
            state: "ready",
            clipId: `clip-${tile.id}`,
            localFile: file,
            durationSec: tile.durationSec,
          };
        }
        await writeSegmentMap(sourceDir, map);
        return map;
      },
    },
  };
}

/** A concat-only media runner: joins the list's bytes in order and probes a fixed bundle length. */
function prepMedia(bundleDurationSec = 41): { media: MediaRunner; calls: string[][] } {
  const calls: string[][] = [];
  const media = {
    probe: async (file: string) => ({
      ok: true as const,
      info: {
        durationMs: file.includes("hosted-bundle") ? bundleDurationSec * 1000 : 120_000,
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
      if (args.includes("concat")) {
        const list = fs.readFileSync(args[args.indexOf("-i") + 1] ?? "", "utf8");
        const parts = [...list.matchAll(/file '(.+)'/g)].map((match) => fs.readFileSync(match[1]!));
        fs.writeFileSync(out, Buffer.concat(parts));
        return { ok: true as const, code: 0, stdout: "", stderr: "" };
      }
      fs.writeFileSync(out, Buffer.from(`tile:${args.join(",")}`));
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    },
  } as unknown as MediaRunner;
  return { media, calls };
}

function singleSource(source: Extract<JobSource, { kind: "twitch-vod" }>): { key: string; source: JobSource } {
  return { key: "s1", source };
}

describe("hosted VOD candidates", () => {
  it("builds candidates from the session's mapped signals alone", () => {
    const candidates = prepVodCandidates({ durationSec: 300, contentStartSec: 0, signals: mappedSignals([20, 200]) });
    expect(candidates.some((candidate) => candidate.startSec <= 20 && candidate.endSec >= 20)).toBe(true);
    expect(candidates.some((candidate) => candidate.startSec <= 200 && candidate.endSec >= 200)).toBe(true);
  });

  it("applies the content-start exclusion to VOD signals", () => {
    const candidates = prepVodCandidates({ durationSec: 300, contentStartSec: 100, signals: mappedSignals([20]) });
    expect(candidates).toHaveLength(0);
  });
});

describe("hosted VOD prep", () => {
  it("plans tiles over candidates and maps the bundle from tile geometry", async () => {
    const dir = makeDir();
    const picks: HighlightPick[] = prepVodCandidates({ durationSec: 300, contentStartSec: 0, signals: mappedSignals([20, 200]) })
      .map((candidate) => ({ startSec: candidate.startSec, endSec: candidate.endSec }));
    const tiles = planTiles(picks, 300, "Monday Night", "2026-12-20");
    expect(tiles.length).toBeGreaterThanOrEqual(2);

    const map = { version: 1 as const, segments: {} as Record<string, { state: "ready"; clipId: string; localFile: string; durationSec: number }> };
    for (const tile of tiles) {
      const file = path.join(dir, `${tile.id}.mp4`);
      fs.writeFileSync(file, Buffer.from(tile.id));
      map.segments[tile.id] = { state: "ready", clipId: `clip-${tile.id}`, localFile: file, durationSec: tile.durationSec };
    }
    const geometry = bundleMapFromTiles(tiles, map);
    expect("segmentMap" in geometry).toBe(true);
    if (!("segmentMap" in geometry)) return;
    expect(geometry.files).toEqual(tiles.map((tile) => map.segments[tile.id]!.localFile));
    let cursor = 0;
    geometry.segmentMap.forEach((entry, index) => {
      const tile = tiles[index]!;
      expect(entry.objectStartSec).toBeCloseTo(cursor, 6);
      expect(entry.objectEndSec - entry.objectStartSec).toBeCloseTo(tile.durationSec, 6);
      expect(entry.sourceEndSec).toBeCloseTo(tile.vodOffsetSec, 6);
      expect(entry.sourceStartSec).toBeCloseTo(tile.vodOffsetSec - tile.durationSec, 6);
      cursor = entry.objectEndSec;
    });
  });

  it("stitches the tiles and declares the produced bundle's sha256 and size", async () => {
    const dir = makeDir();
    const source = vodSource();
    const { media } = prepMedia();
    const { driver } = fakeDriver();
    const result = await prepVodSource({
      runDir: dir,
      sources: [singleSource(source)],
      runSource: singleSource(source),
      runId: "run-1",
      media,
      clips: driver,
      leadInSkipSec: 0,
      sessionSignals: () => signalsAt([20, 200]),
    });

    expect(result.quiet).toBe(false);
    expect(result.fingerprint).not.toBeNull();
    expect(result.segmentMap.length).toBeGreaterThanOrEqual(2);
    const bytes = fs.readFileSync(result.bundleFile!);
    expect(result.fingerprint?.sizeBytes).toBe(bytes.byteLength);
    expect(result.fingerprint?.probeHash).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(result.bytes).toBe(bytes.byteLength);
    expect(fs.existsSync(path.join(dir, "probe.json"))).toBe(true);
  });

  it("reuses an unchanged bundle and never re-runs the clip driver", async () => {
    const dir = makeDir();
    const source = vodSource();
    const { media } = prepMedia();
    const driver = fakeDriver();
    const input = {
      runDir: dir,
      sources: [singleSource(source)],
      runSource: singleSource(source),
      runId: "run-1",
      media,
      clips: driver.driver,
      leadInSkipSec: 0,
      sessionSignals: () => signalsAt([20, 200]),
    };
    const first = await prepVodSource(input);
    expect(driver.calls()).toBe(1);
    const second = await prepVodSource(input);
    expect(driver.calls()).toBe(1);
    expect(second.fingerprint).toEqual(first.fingerprint);
    expect(second.segmentMap).toEqual(first.segmentMap);
  });

  it("excludes a source whose tiles cannot be fetched, naming the reason", async () => {
    const dir = makeDir();
    const source = vodSource();
    const { media } = prepMedia();
    const { driver } = fakeDriver({ fail: true });
    const result = await prepVodSource({
      runDir: dir,
      sources: [singleSource(source)],
      runSource: singleSource(source),
      runId: "run-1",
      media,
      clips: driver,
      leadInSkipSec: 0,
      sessionSignals: () => signalsAt([20]),
    });
    expect(result.quiet).toBe(true);
    expect(result.excludedReason).toContain("Monday Night");
    expect(result.excludedReason).toContain("VOD is not available");
    expect(result.bundleFile).toBeNull();
  });
});

describe("hosted upload declarations", () => {
  it("sends an empty body when no declarations exist", async () => {
    const { fetchImpl, calls } = fetchRouter(async (request) => {
      if (request.where === "api.cantriplabs.com/jobs/job-1/uploads") return json([]);
      return undefined;
    });
    const client = new CantripClient({ baseUrl: BASE, fetchImpl, accessToken: async () => "access-1" });
    await client.requestUploads("job-1");
    expect(bodyOf(calls[0])).toEqual({});
  });

  it("sends the declarations map exactly when a VOD source declares", async () => {
    const { fetchImpl, calls } = fetchRouter(async (request) => {
      if (request.where === "api.cantriplabs.com/jobs/job-1/uploads") {
        return json([{ key: "s2", uploadUrl: "https://objects.example/put/s2?signature=1", objectKey: "objects/s2" }]);
      }
      return undefined;
    });
    const client = new CantripClient({ baseUrl: BASE, fetchImpl, accessToken: async () => "access-1" });
    await client.requestUploads("job-1", { s2: { sizeBytes: 1234, sha256: "abc123" } });
    expect(bodyOf(calls[0])).toEqual({ declarations: { s2: { sizeBytes: 1234, sha256: "abc123" } } });
  });
});

// ---------------------------------------------------------------------------
// End-to-end VOD and mixed jobs against the scripted fake control plane.
// ---------------------------------------------------------------------------

interface ServerState {
  keys: string[];
  phase: "selection" | "render";
  renderPolls: number;
  uploadsBody: string;
  picksBody: string;
  segmentCalls: string[];
}

function newState(keys: string[]): ServerState {
  return { keys, phase: "selection", renderPolls: 0, uploadsBody: "", picksBody: "", segmentCalls: [] };
}

function jobView(state: ServerState): Record<string, unknown> {
  if (state.phase === "selection") {
    return {
      id: "job-1",
      status: "awaiting_selection",
      sources: state.keys.map((key) => ({ key, state: "awaiting_selection", counts: null, chargedCounts: null })),
      countsCharged: 0,
      releasedCounts: 0,
      resultPrefix: null,
      materialExpiresAt: null,
      reportLines: [],
    };
  }
  state.renderPolls += 1;
  const status = state.renderPolls <= 1 ? "rendering" : "completed";
  return {
    id: "job-1",
    status,
    sources: state.keys.map((key) => ({ key, state: status, counts: { render: 1 }, chargedCounts: { render: 1 } })),
    countsCharged: state.keys.length,
    releasedCounts: 0,
    resultPrefix: "results/job-1/",
    materialExpiresAt: "2027-01-05T00:00:00.000Z",
    reportLines: [],
  };
}

function server(state: ServerState) {
  return fetchRouter(async (request) => {
    if (request.where === "api.cantriplabs.com/jobs/preflight") {
      const manifest = JSON.parse(request.body) as { sources: { key: string }[] };
      return json({
        quoteId: "quote-1",
        countsNeeded: manifest.sources.length,
        sources: manifest.sources.map((source) => ({ key: source.key, freshOrKept: "fresh", mediaSeconds: 30 })),
        expiresAt: "2026-12-30T13:00:00.000Z",
      });
    }
    if (request.where === "api.cantriplabs.com/jobs" && request.method === "POST") {
      return json({ id: "job-1", status: "awaiting_media", sources: [], countsCharged: 0, releasedCounts: 0, resultPrefix: null, materialExpiresAt: null, reportLines: [] }, 201);
    }
    if (request.where === "api.cantriplabs.com/jobs/job-1/uploads") {
      state.uploadsBody = request.body;
      return json(state.keys.map((key) => ({ key, uploadUrl: `https://objects.example/put/${key}?signature=1`, objectKey: `objects/${key}` })));
    }
    if (request.url.startsWith("https://objects.example/put/")) {
      return new Response(null, { status: 200 });
    }
    if (request.where === "api.cantriplabs.com/jobs/job-1/uploads/complete") {
      return new Response(null, { status: 204 });
    }
    if (request.where === "api.cantriplabs.com/jobs/job-1/picks") {
      state.picksBody = request.body;
      state.phase = "render";
      return json(jobView(state));
    }
    if (request.where === "api.cantriplabs.com/jobs/job-1/result") {
      return json({
        jobId: "job-1",
        status: "completed",
        resultPrefix: "results/job-1/",
        releasedCounts: 0,
        sources: state.keys.map((key) => ({
          sourceKey: key,
          outcome: "rendered",
          counts: { render: 1 },
          resultRef: `results/${key}.mp4`,
          downloadUrl: `https://objects.example/seg/${key}?signature=1`,
        })),
        gaps: [],
      });
    }
    if (request.where === "api.cantriplabs.com/jobs/job-1") {
      return json(jobView(state));
    }
    if (request.where === "api.cantriplabs.com/jobs/job-1/candidates") {
      return json({
        jobId: "job-1",
        sources: state.keys.map((key) => ({ key, downloadUrl: `https://objects.example/get/${key}.json?signature=1`, expiresAt: null })),
      });
    }
    if (request.url.startsWith("https://objects.example/get/")) {
      const key = new URL(request.url).pathname.split("/").pop()?.replace(/\.json$/, "") ?? "s1";
      return json({
        protocol: 1,
        unitId: "unit-1",
        jobId: "job-1",
        sourceKey: key,
        stage: "transcribe",
        transcript: { segments: [{ start: 0, end: 1, text: "hello", words: [{ start: 0, end: 1, word: "hello" }] }] },
        scan: { peaks: [], silence: [], scenes: [] },
        candidates: {
          candidates: [{ startSec: 0, endSec: 1, score: 0.9, reasons: { loudness: 0.9, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] }],
          quiet: false,
        },
      });
    }
    if (request.url.startsWith("https://objects.example/seg/")) {
      const key = new URL(request.url).pathname.split("/").pop() ?? "unknown";
      state.segmentCalls.push(key);
      return new Response(Buffer.from(`segment-${key}`), { status: 200 });
    }
    return undefined;
  });
}

/** A media runner that scans a WAV, cuts file tiles, and concatenates bundles/reels. */
function jobMedia(): MediaRunner {
  return {
    probe: async (file: string) => ({
      ok: true as const,
      info: {
        durationMs: file.includes("hosted-bundle") ? 20_000 : 120_000,
        width: 1920,
        height: 1080,
        fps: 30,
        hasAudio: true,
        hasVideo: true,
      },
    }),
    run: async (_binary: string, args: string[]) => {
      const out = args[args.length - 1] ?? "";
      if (args.some((arg) => arg.includes("silencedetect") || arg.includes("showinfo"))) {
        return { ok: true as const, code: 0, stdout: "", stderr: "" };
      }
      if (args.includes("-vn") && args.includes("16000")) {
        fs.writeFileSync(out, wavWithLoudStretch());
        return { ok: true as const, code: 0, stdout: "", stderr: "" };
      }
      if (args.includes("concat")) {
        const list = fs.readFileSync(args[args.indexOf("-i") + 1] ?? "", "utf8");
        const parts = [...list.matchAll(/file '(.+)'/g)].map((match) => fs.readFileSync(match[1]!));
        fs.writeFileSync(out, Buffer.concat(parts));
        return { ok: true as const, code: 0, stdout: "", stderr: "" };
      }
      fs.writeFileSync(out, Buffer.from("tile"));
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    },
  } as unknown as MediaRunner;
}

function wavWithLoudStretch(): Buffer {
  const sampleRate = 8000;
  const seconds = 120;
  const samples = new Int16Array(sampleRate * seconds);
  for (let second = 0; second < seconds; second += 1) {
    samples.fill(second >= 20 && second < 30 ? 20_000 : 20, second * sampleRate, (second + 1) * sampleRate);
  }
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function orchestratorFor(options: {
  store: HighlightsJobStore;
  fetchImpl: typeof fetch;
  media: MediaRunner;
  createRun: (input: HostedCreateInput) => Promise<JobManifest>;
  clips: HostedClipDriver;
  sessionSignals?: (sessionId: string) => HighlightSignals | null;
}): HostedRunOrchestrator {
  return new HostedRunOrchestrator({
    store: options.store,
    media: options.media,
    client: new CantripClient({ baseUrl: BASE, fetchImpl: options.fetchImpl, accessToken: async () => "access-1" }),
    createRun: options.createRun,
    clips: options.clips,
    ...(options.sessionSignals ? { sessionSignals: options.sessionSignals } : {}),
    settings: () => ({ leadInSkipSec: 0 }),
    pollIntervalMs: 1,
    sleep: async () => undefined,
  });
}

function picksFromCandidates(runDir: string): HighlightPick[] {
  const file = path.join(runDir, "candidates.json");
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { candidates: { startSec: number; endSec: number; sourceKey?: string }[] };
  const picks: HighlightPick[] = [];
  const seen = new Set<string>();
  for (const candidate of parsed.candidates) {
    const key = candidate.sourceKey ?? "s1";
    if (seen.has(key)) continue;
    seen.add(key);
    picks.push({
      startSec: candidate.startSec,
      endSec: candidate.endSec,
      ...(candidate.sourceKey ? { sourceKey: candidate.sourceKey } : {}),
    });
  }
  return picks;
}

describe("hosted VOD job", () => {
  it("prepares, ingests VOD-time artifacts, renders, and assembles the reel", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    fs.mkdirSync(root, { recursive: true });
    const source = vodSource();
    const state = newState(["s1"]);
    const { fetchImpl, calls } = server(state);
    const store = new HighlightsJobStore({ root });
    const createRun = async (input: HostedCreateInput) => store.createRunFromSources(input.sessions.map(() => source as JobSource));
    let stageDuringFetch = "";
    const clip = fakeDriver({
      onCall: ({ sourceDir }) => {
        stageDuringFetch = readHostedSidecar(sourceDir)?.stage ?? "";
      },
    });
    const orchestrator = orchestratorFor({
      store,
      fetchImpl,
      media: jobMedia(),
      createRun,
      clips: clip.driver,
      sessionSignals: () => signalsAt([20, 200]),
    });

    const quote = await orchestrator.prepareHostedRun({ recordings: [], sessions: [String(T0)] });
    expect(quote.sources).toEqual([{ key: "s1", freshOrKept: "fresh", mediaSeconds: 30 }]);
    expect(stageDuringFetch).toBe("fetching-clips");
    const prepared = readHostedSidecar(path.join(root, quote.runId));
    expect(prepared?.sources.s1?.fingerprint?.sizeBytes).toBeGreaterThan(0);

    await orchestrator.confirmHostedRun(quote.runId);
    await orchestrator.awaitHostedRun(quote.runId);
    expect(readHostedSidecar(path.join(root, quote.runId))?.stage).toBe("awaiting-selection");

    // The upload body declares the VOD bundle exactly.
    const declaration = JSON.parse(state.uploadsBody) as { declarations: Record<string, { sizeBytes: number; sha256: string }> };
    expect(Object.keys(declaration.declarations)).toEqual(["s1"]);
    expect(declaration.declarations.s1).toEqual({
      sizeBytes: prepared!.sources.s1!.fingerprint!.sizeBytes,
      sha256: prepared!.sources.s1!.fingerprint!.probeHash,
    });

    // Ingest lands source-time (VOD-time) artifacts.
    const sourceDir = path.join(root, quote.runId);
    const candidates = JSON.parse(fs.readFileSync(path.join(sourceDir, "candidates.json"), "utf8")) as { candidates: { startSec: number }[] };
    const segmentStart = prepared!.sources.s1!.segmentMap[0]!.sourceStartSec;
    expect(candidates.candidates[0]?.startSec).toBeCloseTo(segmentStart, 6);
    expect(fs.existsSync(path.join(sourceDir, "scan.json"))).toBe(true);
    expect(readSegmentMap(sourceDir).version).toBe(1);

    await writeSelection(sourceDir, picksFromCandidates(sourceDir));
    await orchestrator.submitPicksAndDrive(quote.runId);
    await orchestrator.awaitHostedRun(quote.runId);

    const manifest = new HighlightsJobStore({ root }).read(quote.runId);
    expect(manifest?.report?.status).toBe("success");
    expect(manifest?.steps.render.status).toBe("done");
    expect(fs.existsSync(path.join(root, quote.runId, "reel.mp4"))).toBe(true);
    expect(state.segmentCalls).toEqual(["s1"]);
    expect(JSON.parse(state.picksBody).picks).toHaveLength(1);
    expect(calls.some((call) => call.where === "api.cantriplabs.com/jobs/job-1/result")).toBe(true);
  });

  it("completes a mixed file + VOD compilation through the same legs", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    fs.mkdirSync(root, { recursive: true });
    const recording = path.join(dir, "stream.mp4");
    fs.writeFileSync(recording, Buffer.from("recording"));
    const source = vodSource();
    const state = newState(["s1", "s2"]);
    const { fetchImpl } = server(state);
    const store = new HighlightsJobStore({ root });
    const createRun = async (input: HostedCreateInput) => store.createRunFromSources([
      ...input.recordings.map((file) => ({ kind: "file" as const, path: file, startMs: 0 })),
      ...input.sessions.map(() => source as JobSource),
    ]);
    const clip = fakeDriver();
    const orchestrator = orchestratorFor({
      store,
      fetchImpl,
      media: jobMedia(),
      createRun,
      clips: clip.driver,
      sessionSignals: () => signalsAt([20, 200]),
    });

    const quote = await orchestrator.prepareHostedRun({ recordings: [recording], sessions: [String(T0)] });
    expect(quote.sources.map((source) => source.key)).toEqual(["s1", "s2"]);
    await orchestrator.confirmHostedRun(quote.runId);
    await orchestrator.awaitHostedRun(quote.runId);

    // Only the VOD source declares.
    const declaration = JSON.parse(state.uploadsBody) as { declarations: Record<string, unknown> };
    expect(Object.keys(declaration.declarations)).toEqual(["s2"]);

    const runDir = path.join(root, quote.runId);
    expect(fs.existsSync(path.join(runDir, "sources", "s1", "scan.json"))).toBe(true);
    expect(fs.existsSync(path.join(runDir, "sources", "s2", "scan.json"))).toBe(true);

    await writeSelection(runDir, picksFromCandidates(runDir));
    await orchestrator.submitPicksAndDrive(quote.runId);
    await orchestrator.awaitHostedRun(quote.runId);

    const manifest = new HighlightsJobStore({ root }).read(quote.runId);
    expect(manifest?.report?.status).toBe("success");
    expect(fs.existsSync(path.join(runDir, "reel.mp4"))).toBe(true);
    expect(state.segmentCalls.sort()).toEqual(["s1", "s2"]);
  });

  it("sends an empty uploads body for a file-only job", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    fs.mkdirSync(root, { recursive: true });
    const recording = path.join(dir, "stream.mp4");
    fs.writeFileSync(recording, Buffer.from("recording"));
    const state = newState(["s1"]);
    const { fetchImpl } = server(state);
    const store = new HighlightsJobStore({ root });
    const createRun = async (input: HostedCreateInput) => store.createRunFromSources(
      input.recordings.map((file) => ({ kind: "file" as const, path: file, startMs: 0 })),
    );
    const orchestrator = orchestratorFor({
      store,
      fetchImpl,
      media: jobMedia(),
      createRun,
      clips: fakeDriver().driver,
    });
    const quote = await orchestrator.prepareHostedRun({ recordings: [recording] });
    await orchestrator.confirmHostedRun(quote.runId);
    await orchestrator.awaitHostedRun(quote.runId);
    expect(JSON.parse(state.uploadsBody)).toEqual({});
    expect(state.uploadsBody).toBe("{}");
  });

  it("refuses prepare by name when every VOD source is excluded", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    fs.mkdirSync(root, { recursive: true });
    const source = vodSource();
    const state = newState(["s1"]);
    const { fetchImpl } = server(state);
    const store = new HighlightsJobStore({ root });
    const createRun = async (input: HostedCreateInput) => store.createRunFromSources(input.sessions.map(() => source as JobSource));
    const clip = fakeDriver({ fail: true });
    const orchestrator = orchestratorFor({
      store,
      fetchImpl,
      media: jobMedia(),
      createRun,
      clips: clip.driver,
      sessionSignals: () => signalsAt([20]),
    });
    await expect(orchestrator.prepareHostedRun({ recordings: [], sessions: [String(T0)] }))
      .rejects.toThrow(/No candidate moments found in Monday Night.*VOD is not available/);
    expect(state.uploadsBody).toBe("");
    expect(fs.existsSync(root) ? fs.readdirSync(root) : []).toEqual([]);
  });
});
