// #753 Batch MS-6 — the compilation feature becomes visible: start door,
// pool assembly, self-contained copies, grouped candidates/review, identity
// previews, order-by-date, and the duration target.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsService, type VideosProvider } from "../src/main/highlights/service";
import { emptySteps } from "../src/main/highlights/job-store";
import { planTiles } from "../src/main/highlights/clips";
import { formatYmd } from "../src/main/highlights/source";
import { asSettingsPatch } from "../src/main/ipc-args";
import { defaultHighlights, highlightsFromPatch, type JobManifest, type JobSource, type RunSource } from "../src/shared/highlights";
import { HIGHLIGHTS_SELECTION_FILE, previewNameForPick } from "../src/shared/highlights-selection";
import type { HighlightSignals } from "../src/shared/highlights-signals";
import type { ArchivedVideo } from "../src/main/twitch/helix";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";

const dirs: string[] = [];
const BASE = Date.parse("2026-12-20T18:00:00Z");

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ms6-"));
  dirs.push(dir);
  return dir;
}

function runsRoot(configDir: string): string {
  return path.join(configDir, "highlights", "runs");
}

function fileSource(filePath: string, startMs = 1_000): Extract<JobSource, { kind: "file" }> {
  return { kind: "file", path: filePath, startMs };
}

function vodSource(overrides: Partial<Extract<JobSource, { kind: "twitch-vod" }>> = {}): Extract<JobSource, { kind: "twitch-vod" }> {
  return {
    kind: "twitch-vod",
    vodId: "vod-1",
    broadcasterId: "broadcaster-1",
    sessionStartedAtMs: 111_222_333,
    vodCreatedAtMs: BASE,
    vodDurationSec: 3_600,
    mutedSegments: null,
    ...overrides,
  };
}

function fakeMedia(options: { writeOutputs?: boolean; onRun?: (args: string[]) => void; probeDurationMs?: number } = {}): MediaRunner {
  return {
    probe: async () => ({
      ok: true as const,
      info: { durationMs: options.probeDurationMs ?? 60_000, width: 1280, height: 720, fps: 30, hasAudio: true, hasVideo: true },
    }),
    run: async (_binary: string, args: string[]) => {
      options.onRun?.(args);
      if (options.writeOutputs !== false) {
        const out = args[args.length - 1];
        if (typeof out === "string") {
          fs.mkdirSync(path.dirname(out), { recursive: true });
          fs.writeFileSync(out, "fake-media");
        }
      }
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    },
  } as unknown as MediaRunner;
}

function failingMedia(): MediaRunner {
  return {
    probe: async () => {
      throw new Error("probe should have been skipped");
    },
    run: async () => {
      throw new Error("media should have been skipped");
    },
  } as unknown as MediaRunner;
}

function failingWhisper(): WhisperHelper {
  return {
    transcribe: async () => {
      throw new Error("transcription should have been skipped");
    },
  } as unknown as WhisperHelper;
}

function noopWhisper(): WhisperHelper {
  return { transcribe: async () => ({ ok: true as const, segments: [] }) } as unknown as WhisperHelper;
}

function makeService(configDir: string, extras: { media?: MediaRunner; whisper?: WhisperHelper; videos?: VideosProvider; settings?: () => ReturnType<typeof defaultHighlights> } = {}): HighlightsService {
  return new HighlightsService({
    configDir,
    settings: extras.settings ?? (() => defaultHighlights()),
    media: extras.media ?? fakeMedia(),
    whisper: extras.whisper ?? noopWhisper(),
    ...(extras.videos ? { videos: extras.videos } : {}),
    now: () => BASE,
  });
}

const DONE_STEPS = {
  source: { status: "done" },
  transcribe: { status: "done" },
  scan: { status: "done" },
  shortlist: { status: "done" },
  clips: { status: "done" },
  render: { status: "done" },
  review: { status: "done" },
  upload: { status: "done" },
} as JobManifest["steps"];

/** Lay a finished run on disk with a manifest, selection, and per-source artifacts. */
function writeRun(configDir: string, runId: string, sources: RunSource[], picks: { startSec: number; endSec: number; sourceKey?: string }[], options: { durations?: Record<string, number> } = {}): string {
  const runDir = path.join(runsRoot(configDir), runId);
  fs.mkdirSync(runDir, { recursive: true });
  const manifest: JobManifest = {
    version: 3,
    runId,
    sources,
    createdAt: BASE,
    updatedAt: BASE,
    step: "review",
    steps: { ...emptySteps(), ...DONE_STEPS },
    heartbeat: BASE,
    report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: BASE },
  };
  fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks, updatedAt: BASE }));
  for (const runSource of sources) {
    const sourceDir = sources.length > 1 ? path.join(runDir, "sources", runSource.key) : runDir;
    fs.mkdirSync(sourceDir, { recursive: true });
    const durationMs = (options.durations?.[runSource.key] ?? 300) * 1000;
    fs.writeFileSync(path.join(sourceDir, "probe.json"), JSON.stringify({ durationMs, width: 1280, height: 720, fps: 30, hasAudio: true, hasVideo: true }));
    fs.writeFileSync(path.join(sourceDir, "transcript.json"), JSON.stringify({ segments: [{ start: 10, end: 15, text: `${runSource.key} words`, words: [] }] }));
    fs.writeFileSync(path.join(sourceDir, "scan.json"), JSON.stringify({ peaks: [], silence: [], scenes: [] }));
    fs.writeFileSync(path.join(sourceDir, "candidates.json"), JSON.stringify({
      candidates: [{ startSec: 10, endSec: 30, score: 0.5, reasons: { loudness: 0.5, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] }],
    }));
  }
  fs.writeFileSync(path.join(runDir, "candidates.json"), JSON.stringify({
    candidates: [{ startSec: 10, endSec: 30, score: 0.5, reasons: { loudness: 0.5, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] }],
  }));
  return runDir;
}

function writeReadyVodMedia(sourceDir: string, pick: { startSec: number; endSec: number }, vodDurationSec: number): string {
  const tiles = planTiles([pick], vodDurationSec, "", "");
  const clipsDir = path.join(sourceDir, "clips");
  fs.mkdirSync(clipsDir, { recursive: true });
  const segments: Record<string, unknown> = {};
  for (const tile of tiles) {
    const localFile = path.join(clipsDir, `${tile.id}.mp4`);
    fs.writeFileSync(localFile, "clip-bytes");
    segments[tile.id] = { state: "ready", clipId: `clip-${tile.id}`, localFile, durationSec: tile.durationSec };
  }
  fs.writeFileSync(path.join(sourceDir, "clips.json"), JSON.stringify({ version: 1, segments }));
  return tiles[0]?.id ?? "";
}

const MIN = 60_000;
const SESSION_START = BASE + 5 * MIN;
const SESSION_END = BASE + 50 * MIN;
const SESSION_ID = String(SESSION_START);

function signals(startedAtMs: number, events: HighlightSignals["events"] = []): HighlightSignals {
  return { version: 1, startedAtMs, buckets: [], events };
}

function archivedVod(overrides: Partial<ArchivedVideo> = {}): ArchivedVideo {
  return {
    id: "vod-1",
    streamId: null,
    title: "Past Broadcast",
    createdAt: new Date(BASE).toISOString(),
    publishedAt: new Date(BASE + 3600_000).toISOString(),
    durationSec: 3600,
    mutedSegments: null,
    ...overrides,
  };
}

function fakeVideos(videos: ArchivedVideo[], broadcaster = "broadcaster-1"): VideosProvider {
  return {
    broadcasterId: async () => broadcaster,
    getArchivedVideos: async () => videos,
  };
}

describe("duration target settings (#753 MS-6 §6.3)", () => {
  it("accepts a whole minute count and strips a malformed value", () => {
    expect(highlightsFromPatch(defaultHighlights(), { targetDurationMinutes: 90 }).targetDurationMinutes).toBe(90);
    expect(highlightsFromPatch(defaultHighlights(), { targetDurationMinutes: 7.9 }).targetDurationMinutes).toBe(7);
    expect(highlightsFromPatch(defaultHighlights(), { targetDurationMinutes: -4 }).targetDurationMinutes).toBe(0);
    expect(highlightsFromPatch(defaultHighlights(), { targetDurationMinutes: "nope" }).targetDurationMinutes).toBe(0);
    const saved = highlightsFromPatch(defaultHighlights(), { targetDurationMinutes: 45 });
    expect(highlightsFromPatch(saved, { targetDurationMinutes: "nope" }).targetDurationMinutes).toBe(45);
  });

  it("joins the app:update-settings sanitizer allowlist", () => {
    const patch = asSettingsPatch({ highlights: { targetDurationMinutes: 45 } });
    expect(patch.highlights).toEqual({ targetDurationMinutes: 45 });
  });
});

describe("session membership (#753 MS-6 §8.3)", () => {
  it("records every run a session starts, keeping runId as the most recent link", async () => {
    const configDir = tempDir();
    const videos = fakeVideos([archivedVod({ id: "v1" })]);
    const service = makeService(configDir, { videos });
    await service.archiveSession(signals(SESSION_START, [{ atMs: BASE + 10 * MIN, kind: "follow" }]), SESSION_END);
    const first = await service.startClipSession(SESSION_ID);
    const row = (await service.listSessions()).find((session) => session.sessionId === SESSION_ID);
    expect(row?.runId).toBe(first.runId);
    expect(row?.runIds).toEqual([first.runId]);
    const view = (await service.listSessionViews()).sessions.find((session) => session.sessionId === SESSION_ID);
    expect(view?.runIds).toEqual([first.runId]);
  });
});

describe("the compilation start door (#753 MS-6 §1)", () => {
  it("starts a mixed recording + session run and records membership on the session", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(recording, "recording");
    const videos = fakeVideos([archivedVod({ id: "v1" })]);
    const service = makeService(configDir, { media: fakeMedia({ writeOutputs: false }), whisper: noopWhisper(), videos });
    await service.archiveSession(signals(SESSION_START, [{ atMs: BASE + 10 * MIN, kind: "follow" }]), SESSION_END);

    const run = await service.startCompilation({ recordings: [recording], sessions: [SESSION_ID] });

    expect(run.sourceCount).toBe(2);
    const manifest = JSON.parse(fs.readFileSync(path.join(runsRoot(configDir), run.runId, "job.json"), "utf8")) as JobManifest;
    expect(manifest.sources.map((source) => source.key)).toEqual(["s1", "s2"]);
    expect(manifest.sources[0]?.source.kind).toBe("file");
    expect(manifest.sources[1]?.source.kind).toBe("twitch-vod");
    const row = (await service.listSessions()).find((session) => session.sessionId === SESSION_ID);
    expect(row?.runIds).toContain(run.runId);
  });

  it("refuses a duplicate VOD without confirmation and allows it with confirmation", async () => {
    const configDir = tempDir();
    // Two overlapping sessions both bind the one VOD.
    const secondStart = SESSION_START + MIN;
    const videos = fakeVideos([archivedVod({ id: "same-vod" })]);
    const service = makeService(configDir, { media: fakeMedia({ writeOutputs: false }), whisper: noopWhisper(), videos });
    await service.archiveSession(signals(SESSION_START, [{ atMs: BASE + 10 * MIN, kind: "follow" }]), SESSION_END);
    // The second session's event is the SAME absolute moment, so both sources
    // map to the same VOD offset and the merged shortlist dedupes the pair.
    await service.archiveSession(signals(secondStart, [{ atMs: BASE + 10 * MIN, kind: "follow" }]), SESSION_END + MIN);

    await expect(service.startCompilation({ sessions: [SESSION_ID, String(secondStart)] })).rejects.toThrow(/appears twice|twice/i);
    const run = await service.startCompilation({ sessions: [SESSION_ID, String(secondStart)], confirmDuplicateVod: true });
    expect(run.sourceCount).toBe(2);

    // The merged shortlist proposes each (vodId, range) once.
    const dir = path.join(runsRoot(configDir), run.runId);
    const merged = JSON.parse(fs.readFileSync(path.join(dir, "candidates.json"), "utf8")) as { candidates: { startSec: number; endSec: number }[] };
    const s1 = JSON.parse(fs.readFileSync(path.join(dir, "sources", "s1", "candidates.json"), "utf8")) as { candidates: { startSec: number; endSec: number }[] };
    const s2 = JSON.parse(fs.readFileSync(path.join(dir, "sources", "s2", "candidates.json"), "utf8")) as { candidates: { startSec: number; endSec: number }[] };
    expect(merged.candidates.length).toBe(s1.candidates.length);
    expect(merged.candidates.length).toBeLessThan(s1.candidates.length + s2.candidates.length || 1);
  });

  it("refuses an ambiguous session with its existing reason", async () => {
    const configDir = tempDir();
    const first = archivedVod({ id: "a", createdAt: new Date(BASE).toISOString() });
    const second = archivedVod({ id: "b", createdAt: new Date(BASE + 1000).toISOString() });
    const videos = fakeVideos([first, second]);
    const service = makeService(configDir, { media: fakeMedia({ writeOutputs: false }), whisper: noopWhisper(), videos });
    await service.archiveSession(signals(SESSION_START), SESSION_END);
    await expect(service.startCompilation({ sessions: [SESSION_ID] })).rejects.toThrow(/Several VODs match/);
  });
});

describe("assembly from the pool (#753 MS-6 §2)", () => {
  it("pre-fills the selection in collection order and reuses origin artifacts", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(recording, "recording");
    const originDir = writeRun(configDir, "origin-1", [{ key: "s1", source: fileSource(recording) }], [{ startSec: 10, endSec: 30 }]);
    // A second run contributes a second distinct source.
    const recording2 = path.join(tempDir(), "rec2.mp4");
    fs.writeFileSync(recording2, "recording-2");
    const originDir2 = writeRun(configDir, "origin-2", [{ key: "s1", source: fileSource(recording2) }], [{ startSec: 40, endSec: 60 }]);
    expect(fs.existsSync(path.join(originDir, "probe.json"))).toBe(true);
    expect(fs.existsSync(path.join(originDir2, "probe.json"))).toBe(true);

    const service = makeService(configDir, { media: fakeMedia(), whisper: noopWhisper() });
    await service.saveRunToPool("origin-1");
    await service.saveRunToPool("origin-2");
    const material = await service.listPoolMaterial();
    const ids = material.entries.map((state) => state.entry.poolId);
    expect(ids).toHaveLength(2);

    // Prep must not probe or transcribe a reused source; only the shortlist
    // reads the copied artifacts.
    const reuseService = makeService(configDir, { media: failingMedia(), whisper: failingWhisper() });
    const run = await reuseService.assembleFromPool([ids[1], ids[0]]);
    expect(run.sourceCount).toBe(2);
    const manifest = JSON.parse(fs.readFileSync(path.join(runsRoot(configDir), run.runId, "job.json"), "utf8")) as JobManifest;
    // Pool insertion order (origin-1 then origin-2) wins over the input order.
    expect(manifest.sources.map((source) => source.source.kind === "file" ? source.source.path : "")).toEqual([recording, recording2]);
    const selection = JSON.parse(fs.readFileSync(path.join(runsRoot(configDir), run.runId, HIGHLIGHTS_SELECTION_FILE), "utf8")) as { picks: { startSec: number; endSec: number; sourceKey?: string }[] };
    expect(selection.picks).toEqual([
      { startSec: 10, endSec: 30 },
      { startSec: 40, endSec: 60, sourceKey: "s2" },
    ]);
    for (const key of ["s1", "s2"]) {
      const sourceDir = path.join(runsRoot(configDir), run.runId, "sources", key);
      expect(fs.existsSync(path.join(sourceDir, "probe.json"))).toBe(true);
      expect(fs.existsSync(path.join(sourceDir, "transcript.json"))).toBe(true);
      expect(fs.existsSync(path.join(sourceDir, "scan.json"))).toBe(true);
    }
    // Reused candidates are remapped to the target source's key.
    const reusedS2 = JSON.parse(fs.readFileSync(path.join(runsRoot(configDir), run.runId, "sources", "s2", "candidates.json"), "utf8")) as { candidates: { sourceKey?: string }[] };
    expect(reusedS2.candidates[0]?.sourceKey).toBe("s2");
    const reusedS1 = JSON.parse(fs.readFileSync(path.join(runsRoot(configDir), run.runId, "sources", "s1", "candidates.json"), "utf8")) as { candidates: { sourceKey?: string }[] };
    expect(reusedS1.candidates[0]?.sourceKey).toBeUndefined();
  });

  it("seeds each vod source's segment map from its entry after the selection is saved", async () => {
    const configDir = tempDir();
    const source = vodSource({ vodId: "vod-9" });
    const originDir = writeRun(configDir, "origin-vod", [{ key: "s1", source }], [{ startSec: 10, endSec: 30 }]);
    const tileId = writeReadyVodMedia(originDir, { startSec: 10, endSec: 30 }, source.vodDurationSec);
    const service = makeService(configDir, { media: fakeMedia({ writeOutputs: false }), whisper: noopWhisper() });
    await service.saveRunToPool("origin-vod");
    const entry = (await service.listPoolMaterial()).entries[0];
    expect(entry.entry.tiles?.length).toBeGreaterThan(0);

    const run = await service.assembleFromPool([entry.entry.poolId]);
    const runDir = path.join(runsRoot(configDir), run.runId);
    // One distinct source keeps the single-source root layout.
    const map = JSON.parse(fs.readFileSync(path.join(runDir, "clips.json"), "utf8")) as { segments: Record<string, unknown> };
    expect(map.segments[tileId]).toBeDefined();
  });

  it("refuses the whole assembly when a checked entry is unavailable", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "gone.mp4");
    fs.writeFileSync(recording, "recording");
    writeRun(configDir, "origin-gone", [{ key: "s1", source: fileSource(recording) }], [{ startSec: 10, endSec: 30 }]);
    const service = makeService(configDir);
    await service.saveRunToPool("origin-gone");
    const entry = (await service.listPoolMaterial()).entries[0];
    fs.rmSync(recording, { force: true });
    expect((await service.listPoolMaterial()).entries[0]?.availability).toBe("unavailable");
    await expect(service.assembleFromPool([entry.entry.poolId])).rejects.toThrow(/unavailable|missing/i);
  });
});

describe("make self-contained (#753 MS-6 §3)", () => {
  it("copies a file entry's range and keeps it available after the recording is deleted", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(recording, "recording");
    writeRun(configDir, "origin-file", [{ key: "s1", source: fileSource(recording) }], [{ startSec: 10, endSec: 30 }]);
    const service = makeService(configDir, { media: fakeMedia({ writeOutputs: true }) });
    await service.saveRunToPool("origin-file");
    const entry = (await service.listPoolMaterial()).entries[0];
    const updated = await service.makePoolEntrySelfContained(entry.entry.poolId);
    expect(updated.mediaFile).toBeDefined();
    expect((await service.listPoolMaterial()).entries[0]?.availability).toBe("ready-copied");
    fs.rmSync(recording, { force: true });
    expect((await service.listPoolMaterial()).entries[0]?.availability).toBe("ready-copied");
  });

  it("refuses a vod entry and a file entry whose recording is gone", async () => {
    const configDir = tempDir();
    const source = vodSource({ vodId: "vod-9" });
    const originDir = writeRun(configDir, "origin-vod2", [{ key: "s1", source }], [{ startSec: 10, endSec: 30 }]);
    writeReadyVodMedia(originDir, { startSec: 10, endSec: 30 }, source.vodDurationSec);
    const service = makeService(configDir);
    await service.saveRunToPool("origin-vod2");
    const vodEntry = (await service.listPoolMaterial()).entries[0];
    await expect(service.makePoolEntrySelfContained(vodEntry.entry.poolId)).rejects.toThrow(/Twitch clip|tiles/i);

    const recording = path.join(tempDir(), "gone.mp4");
    fs.writeFileSync(recording, "recording");
    writeRun(configDir, "origin-gone2", [{ key: "s1", source: fileSource(recording) }], [{ startSec: 10, endSec: 30 }]);
    await service.saveRunToPool("origin-gone2");
    // The save refuses a born-dead entry (#822), so the recording is removed
    // after the save to exercise make-self-contained's own missing check.
    fs.rmSync(recording, { force: true });
    const fileEntry = (await service.listPoolMaterial()).entries.find((state) => state.entry.origin.runId === "origin-gone2");
    await expect(service.makePoolEntrySelfContained(fileEntry!.entry.poolId)).rejects.toThrow(/recording is missing/i);
  });
});

describe("candidates groups (#753 MS-6 §4)", () => {
  it("reports each source's own duration, degraded flag, and picked subtotal", async () => {
    const configDir = tempDir();
    const a = fileSource(path.join(tempDir(), "a.mp4"));
    const b = fileSource(path.join(tempDir(), "b.mp4"));
    writeRun(configDir, "grouped", [{ key: "s1", source: a }, { key: "s2", source: b }], [
      { startSec: 10, endSec: 30 },
      { startSec: 10, endSec: 20, sourceKey: "s2" },
      { startSec: 40, endSec: 50, sourceKey: "s2" },
    ], { durations: { s1: 120, s2: 240 } });
    // Mark s2 degraded.
    const manifestPath = path.join(runsRoot(configDir), "grouped", "job.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as JobManifest;
    manifest.noTranscriptSources = ["s2"];
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    // The merged root candidate list carries both sources' cards.
    fs.writeFileSync(path.join(runsRoot(configDir), "grouped", "candidates.json"), JSON.stringify({
      candidates: [
        { startSec: 10, endSec: 30, score: 0.5, reasons: { loudness: 0.5, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] },
        { startSec: 10, endSec: 30, score: 0.5, reasons: { loudness: 0.5, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"], sourceKey: "s2" },
      ],
    }));

    const service = makeService(configDir);
    const view = await service.candidates("grouped");
    expect(view.groups).toHaveLength(2);
    expect(view.groups?.[0]?.durationSec).toBe(120);
    expect(view.groups?.[1]?.durationSec).toBe(240);
    expect(view.groups?.[0]?.degraded).toBe(false);
    expect(view.groups?.[1]?.degraded).toBe(true);
    expect(view.groups?.[0]?.pickedCount).toBe(1);
    expect(view.groups?.[0]?.pickedDurationSec).toBe(20);
    expect(view.groups?.[1]?.pickedCount).toBe(1);
    expect(view.groups?.[1]?.pickedDurationSec).toBe(20);
  });

  it("names a vod group by its date, never by the raw vodId", async () => {
    const configDir = tempDir();
    const file = fileSource(path.join(tempDir(), "recording.mp4"));
    const vod = vodSource({ vodId: "2260000001" });
    expect(vod.title).toBeUndefined();
    writeRun(configDir, "vod-name", [{ key: "s1", source: file }, { key: "s2", source: vod }], [
      { startSec: 10, endSec: 30 },
      { startSec: 10, endSec: 30, sourceKey: "s2" },
    ]);

    const view = await makeService(configDir).candidates("vod-name");
    expect(view.groups).toHaveLength(2);
    expect(view.groups?.[0]?.name).toBe("recording.mp4");
    expect(view.groups?.[1]?.name).toBe(formatYmd(BASE));
    expect(view.groups?.[1]?.name).not.toBe("2260000001");
  });

  it("uses a fetched vod tile for a card frame and leaves an unfetched card without an image", async () => {
    const configDir = tempDir();
    const source = vodSource({ vodId: "vod-9" });
    const runDir = writeRun(configDir, "vod-frames", [{ key: "s1", source }], [{ startSec: 10, endSec: 30 }]);
    writeReadyVodMedia(runDir, { startSec: 10, endSec: 30 }, source.vodDurationSec);
    const calls: string[][] = [];
    const media = fakeMedia({ onRun: (args) => calls.push(args) });
    const service = makeService(configDir, { media });
    const fetched = await service.candidates("vod-frames");
    expect(fetched.candidates[0]?.thumbnail).not.toBeNull();
    expect(calls.some((args) => args.some((arg) => arg.includes("clip-bytes") || arg.endsWith(".mp4")))).toBe(true);

    const emptyDir = writeRun(configDir, "vod-empty", [{ key: "s1", source }], [{ startSec: 10, endSec: 30 }]);
    const empty = await makeService(configDir, { media: fakeMedia() }).candidates("vod-empty");
    expect(empty.candidates[0]?.thumbnail).toBeNull();
    expect(fs.existsSync(path.join(emptyDir, "clips.json"))).toBe(false);
  });
});

describe("review rows, identity previews, and order by stream date (#753 MS-6 §5)", () => {
  it("gives every multi-source pick a row, including file picks, named by identity", async () => {
    const configDir = tempDir();
    const a = fileSource(path.join(tempDir(), "a.mp4"), 5_000);
    const b = fileSource(path.join(tempDir(), "b.mp4"), 1_000);
    fs.writeFileSync(a.path, "a");
    fs.writeFileSync(b.path, "b");
    const runDir = writeRun(configDir, "review-multi", [{ key: "s1", source: a }, { key: "s2", source: b }], [
      { startSec: 10, endSec: 30 },
      { startSec: 30, endSec: 60, sourceKey: "s2" },
    ]);
    const previews = path.join(runDir, "previews");
    fs.mkdirSync(previews, { recursive: true });
    fs.writeFileSync(path.join(previews, previewNameForPick(undefined, 10, 30)), "p1");
    fs.writeFileSync(path.join(previews, previewNameForPick("s2", 30, 60)), "p2");

    const service = makeService(configDir);
    const view = service.getReview("review-multi");
    expect(view.picks).toHaveLength(2);
    expect(view.picks?.[0]).toMatchObject({ index: 0, sourceKey: "s1", ready: true, preview: previewNameForPick(undefined, 10, 30), muted: false });
    expect(view.picks?.[1]).toMatchObject({ index: 1, sourceKey: "s2", ready: true, preview: previewNameForPick("s2", 30, 60), muted: false });
    expect(view.picks?.[0]?.transcript).toContain("s1 words");

    // Reorder: the row's own preview follows its pick, not its old index.
    await service.saveSelection("review-multi", [
      { startSec: 30, endSec: 60, sourceKey: "s2" },
      { startSec: 10, endSec: 30 },
    ]);
    const reordered = service.getReview("review-multi");
    const rowS2 = reordered.picks?.find((row) => row.sourceKey === "s2");
    const rowS1 = reordered.picks?.find((row) => row.sourceKey === "s1");
    expect(rowS2).toMatchObject({ index: 0, preview: previewNameForPick("s2", 30, 60) });
    expect(rowS1).toMatchObject({ index: 1, preview: previewNameForPick(undefined, 10, 30) });
  });

  it("orders picks by source stream date, preserving within-source order by range", async () => {
    const configDir = tempDir();
    const a = fileSource(path.join(tempDir(), "a.mp4"), 9_000); // later stream
    const b = fileSource(path.join(tempDir(), "b.mp4"), 1_000); // earlier stream
    writeRun(configDir, "order-run", [{ key: "s1", source: a }, { key: "s2", source: b }], [
      { startSec: 40, endSec: 60 },
      { startSec: 10, endSec: 30, sourceKey: "s2" },
      { startSec: 10, endSec: 30 },
      { startSec: 50, endSec: 70, sourceKey: "s2" },
    ]);
    const service = makeService(configDir);
    const ordered = await service.orderSelectionByStreamDate("order-run");
    expect(ordered.picks).toEqual([
      { startSec: 10, endSec: 30, sourceKey: "s2" },
      { startSec: 50, endSec: 70, sourceKey: "s2" },
      { startSec: 10, endSec: 30 },
      { startSec: 40, endSec: 60 },
    ]);
  });
});

describe("review duration target (#753 MS-6 §6)", () => {
  it("uses the saved setting, a per-run override, and clears back to the setting", () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "a.mp4");
    writeRun(configDir, "target-run", [{ key: "s1", source: fileSource(recording) }], [{ startSec: 10, endSec: 30 }]);
    const settings = { ...defaultHighlights(), targetDurationMinutes: 10 };
    const service = makeService(configDir, { settings: () => settings });
    const base = service.getReview("target-run");
    expect(base.targetDurationMinutes).toBe(10);
    expect(base.pickedDurationSec).toBe(20);
    expect(base.sourceSummaries?.[0]?.pickedDurationSec).toBe(20);

    return service.saveReviewTargetDuration("target-run", 25).then((overridden) => {
      expect(overridden.targetDurationMinutes).toBe(25);
      return service.saveReviewTargetDuration("target-run", null).then((cleared) => {
        expect(cleared.targetDurationMinutes).toBe(10);
      });
    });
  });
});

describe("pool collections (#753 MS-6 §3)", () => {
  it("creates, renames, tags, and deletes a collection", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(recording, "recording");
    writeRun(configDir, "collection-run", [{ key: "s1", source: fileSource(recording) }], [{ startSec: 10, endSec: 30 }]);
    const service = makeService(configDir);
    const collection = await service.createPoolCollection("Best of December");
    expect(collection.name).toBe("Best of December");
    await service.renamePoolCollection(collection.collectionId, "Best of the year");
    await service.saveRunToPool("collection-run", [collection.collectionId]);
    let entry = (await service.listPoolMaterial()).entries[0];
    expect(entry.entry.collectionIds).toEqual([collection.collectionId]);
    await service.setPoolEntryCollections(entry.entry.poolId, []);
    entry = (await service.listPoolMaterial()).entries[0];
    expect(entry.entry.collectionIds).toEqual([]);
    await service.deletePoolCollection(collection.collectionId);
    expect((await service.listPoolMaterial()).collections).toEqual([]);
  });
});
