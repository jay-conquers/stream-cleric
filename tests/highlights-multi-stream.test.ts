import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HighlightsJobStore } from "../src/main/highlights/job-store";
import { HighlightsRunner } from "../src/main/highlights/runner";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import { defaultHighlights, type JobManifest, type JobSource, type RunSource } from "../src/shared/highlights";
import { HIGHLIGHTS_SELECTION_FILE } from "../src/shared/highlights-selection";
import { candidateIdFor } from "../src/main/highlights/candidate-id";
import { canonicalSourceKey, normalizeSourceKey } from "../src/shared/highlights-source-key";
import { pickIndexForCandidate, toggleCandidate, parsePick } from "../src/shared/highlights-selection";
import { writeSelection, readSelection } from "../src/main/highlights/selection";
import { validateSelectionPicks } from "../src/shared/highlights-proposal";
import type { ShortlistCandidate } from "../src/shared/highlights-shortlist";
import type { ClipsProvider } from "../src/main/highlights/service";
import type { HelixClip, ClipDownload } from "../src/main/twitch/helix";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-multi-stream-"));
  dirs.push(dir);
  return dir;
}

function makeStore(root: string, now = 1_000): HighlightsJobStore {
  return new HighlightsJobStore({ root, now: () => now });
}

function fakeMedia(overrides: { hasAudio?: boolean; durationMs?: number } = {}): MediaRunner {
  return {
    probe: async () => ({
      ok: true as const,
      info: {
        durationMs: overrides.durationMs ?? 40_000,
        width: 1920,
        height: 1080,
        fps: 30,
        hasAudio: overrides.hasAudio ?? true,
        hasVideo: true,
      },
    }),
    run: async () => ({ ok: true as const, code: 0, stdout: "", stderr: "" }),
  } as unknown as MediaRunner;
}

function fakeWhisper(onTranscribe?: (audio: string) => Promise<unknown>): WhisperHelper {
  return {
    transcribe: async ({ audio }: { audio: string }) =>
      (onTranscribe ?? (async () => ({
        ok: true as const,
        segments: [{ start: 0, end: 2, text: "hello", words: [{ start: 0, end: 1, word: "hello" }] }],
      })))(audio),
  } as unknown as WhisperHelper;
}

/** A file source whose path lives in a temp dir (so its signals sidecar can be written). */
function fileSource(name: string): Extract<JobSource, { kind: "file" }> {
  const dir = tempDir();
  return { kind: "file", path: path.join(dir, name), startMs: 1_000 };
}

function writeSignals(sourcePath: string, atMs: number): void {
  fs.writeFileSync(`${sourcePath}.signals.json`, JSON.stringify({
    version: 1,
    startedAtMs: 1_000,
    buckets: [],
    events: [{ atMs, kind: "raid", magnitude: 50 }],
  }));
}

/** Create a run, then overwrite its sources to a multi-source manifest and resume prep. */
async function runPrep(store: HighlightsJobStore, runner: HighlightsRunner, sources: RunSource[]): Promise<JobManifest> {
  const manifest = await store.createRun(sources[0].source);
  await store.write({ ...manifest, sources });
  return runner.retryStep(manifest.runId);
}

describe("multi-stream prep (MS-2)", () => {
  it("preps two file sources into per-source dirs and a merged candidates list with keys", async () => {
    const root = tempDir();
    const store = makeStore(root);
    const a = fileSource("a.mp4");
    const b = fileSource("b.mp4");
    writeSignals(a.path, 21_000);
    writeSignals(b.path, 21_000);
    const runner = new HighlightsRunner({ store, media: fakeMedia(), whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => 1_000 });
    const final = await runPrep(store, runner, [{ key: "s1", source: a }, { key: "s2", source: b }]);

    expect(final.report?.status).toBe("success");
    const dir = store.dirOf(final.runId);
    for (const key of ["s1", "s2"]) {
      const sourceDir = path.join(dir, "sources", key);
      expect(fs.existsSync(path.join(sourceDir, "probe.json"))).toBe(true);
      expect(fs.existsSync(path.join(sourceDir, "transcript.json"))).toBe(true);
      expect(fs.existsSync(path.join(sourceDir, "scan.json"))).toBe(true);
    }
    // No flat per-source artifacts leak to the run root.
    expect(fs.existsSync(path.join(dir, "probe.json"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "transcript.json"))).toBe(false);

    const merged = JSON.parse(fs.readFileSync(path.join(dir, "candidates.json"), "utf8")) as { candidates: ShortlistCandidate[] };
    expect(merged.candidates).toHaveLength(2);
    expect(merged.candidates.filter((c) => c.sourceKey === undefined)).toHaveLength(1);
    expect(merged.candidates.filter((c) => c.sourceKey === "s2")).toHaveLength(1);
  });

  it("keeps a single-source run's flat layout unchanged", async () => {
    const root = tempDir();
    const store = makeStore(root);
    const runner = new HighlightsRunner({ store, media: fakeMedia(), whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => 1_000 });
    const final = await runner.startRun("/tmp/rec.mp4");
    const dir = store.dirOf(final.runId);
    expect(fs.existsSync(path.join(dir, "probe.json"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "transcript.json"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "scan.json"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "candidates.json"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "sources"))).toBe(false);
  });

  it("re-arms the timeout per source: a hung source does not starve later sources", async () => {
    const root = tempDir();
    const store = makeStore(root);
    let hangS1 = true;
    const transcribed = new Map<string, number>();
    const whisper = fakeWhisper(async (audio) => {
      transcribed.set(audio, (transcribed.get(audio) ?? 0) + 1);
      if (hangS1 && audio.includes(`${path.sep}sources${path.sep}s1${path.sep}`)) return new Promise<never>(() => undefined);
      return { ok: true as const, segments: [{ start: 0, end: 2, text: "hello", words: [] }] };
    });
    const runner = new HighlightsRunner({ store, media: fakeMedia(), whisper, settings: () => defaultHighlights(), now: () => 1_000, stepTimeoutMs: 100 });

    const failed = await runPrep(store, runner, [{ key: "s1", source: fileSource("a.mp4") }, { key: "s2", source: fileSource("b.mp4") }]);
    expect(failed.report?.status).toBe("failed");
    expect(failed.report?.failedStep).toBe("transcribe");
    expect(failed.report?.reason).toMatch(/timed out/i);
    // Source 2 still completed its transcription despite source 1 hanging.
    const s2Dir = path.join(store.dirOf(failed.runId), "sources", "s2");
    expect(fs.existsSync(path.join(s2Dir, "transcript.json"))).toBe(true);
    expect(fs.existsSync(path.join(store.dirOf(failed.runId), "sources", "s1", "transcript.json"))).toBe(false);

    // Retry now that source 1 transcribes; source 2 must not be re-transcribed.
    hangS1 = false;
    const retried = await runner.retryStep(failed.runId);
    expect(retried.report?.status).toBe("success");
    const s2Calls = [...transcribed.entries()].filter(([audio]) => audio.includes(`${path.sep}sources${path.sep}s2${path.sep}`));
    expect(s2Calls.length).toBe(1);
  });

  it("passes each source's child signal into the probe, so a timeout stops the probe (#838)", async () => {
    const root = tempDir();
    const store = makeStore(root);
    let s1Signal: AbortSignal | undefined;
    let s1Aborted = false;
    const media = fakeMedia();
    (media as { probe: typeof media.probe }).probe = async (file: string, options?: { signal?: AbortSignal }) => {
      if (file.endsWith("a.mp4")) {
        s1Signal = options?.signal;
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => {
            s1Aborted = true;
            reject(new Error("aborted"));
          }, { once: true });
        });
      }
      return { ok: true as const, info: { durationMs: 30_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true } };
    };
    const runner = new HighlightsRunner({ store, media, whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => 1_000, stepTimeoutMs: 50 });
    await runPrep(store, runner, [{ key: "s1", source: fileSource("a.mp4") }, { key: "s2", source: fileSource("b.mp4") }]);
    expect(s1Signal).toBeDefined();
    expect(s1Aborted).toBe(true);
  });

  it("names the failing source in a per-source prep failure (#839)", async () => {
    const root = tempDir();
    const store = makeStore(root);
    const media = fakeMedia();
    (media as { probe: typeof media.probe }).probe = async (file: string) => {
      if (file.endsWith("b.mp4")) return { ok: false as const, code: "missing", message: "That recording could not be read." };
      return { ok: true as const, info: { durationMs: 30_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true } };
    };
    const runner = new HighlightsRunner({ store, media, whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => 1_000 });
    const failed = await runPrep(store, runner, [{ key: "s1", source: fileSource("a.mp4") }, { key: "s2", source: fileSource("b.mp4") }]);
    expect(failed.report?.status).toBe("failed");
    expect(failed.report?.reason).toMatch(/b\.mp4/);
  });

  it("re-runs a source's shortlist when its candidates.json is truncated (#843)", async () => {
    const root = tempDir();
    const store = makeStore(root);
    const a = fileSource("a.mp4");
    const b = fileSource("b.mp4");
    writeSignals(a.path, 21_000);
    writeSignals(b.path, 21_000);
    const runner = new HighlightsRunner({ store, media: fakeMedia(), whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => 1_000 });
    const final = await runPrep(store, runner, [{ key: "s1", source: a }, { key: "s2", source: b }]);
    const dir = store.dirOf(final.runId);
    const s1File = path.join(dir, "sources", "s1", "candidates.json");
    const s2File = path.join(dir, "sources", "s2", "candidates.json");
    const s2Before = fs.readFileSync(s2File, "utf8");
    fs.writeFileSync(s1File, "{\"candidates\":[{\"startSec\":10");
    // Simulate a crash before the shortlist step was recorded done.
    await store.write({ ...final, report: undefined, step: "shortlist", steps: { ...final.steps, shortlist: { status: "pending" } } });

    const spy = vi.spyOn(runner as unknown as { buildSourceCandidates: (...args: unknown[]) => unknown }, "buildSourceCandidates");
    const resumed = await runner.retryStep(final.runId);
    expect(resumed.report?.status).toBe("success");
    const reparsed = JSON.parse(fs.readFileSync(s1File, "utf8")) as { candidates: ShortlistCandidate[] };
    expect(reparsed.candidates.length).toBeGreaterThan(0);
    expect(fs.readFileSync(s2File, "utf8")).toBe(s2Before);
    // Only the truncated source re-ran; the valid one was skipped.
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("aborts a hung source's own signal before the next source's transcription begins", async () => {
    const root = tempDir();
    const store = makeStore(root);
    let s1Signal: AbortSignal | undefined;
    let s1AbortedWhenS2Begins: boolean | undefined;
    const whisper = {
      transcribe: async ({ audio }: { audio: string }, _onProgress?: unknown, signal?: AbortSignal) => {
        if (audio.includes(`${path.sep}sources${path.sep}s1${path.sep}`)) {
          s1Signal = signal;
          return new Promise<never>(() => undefined);
        }
        if (audio.includes(`${path.sep}sources${path.sep}s2${path.sep}`)) {
          s1AbortedWhenS2Begins = s1Signal?.aborted;
        }
        return { ok: true as const, segments: [{ start: 0, end: 2, text: "hello", words: [] }] };
      },
    } as unknown as WhisperHelper;
    const runner = new HighlightsRunner({ store, media: fakeMedia(), whisper, settings: () => defaultHighlights(), now: () => 1_000, stepTimeoutMs: 100 });

    const failed = await runPrep(store, runner, [{ key: "s1", source: fileSource("a.mp4") }, { key: "s2", source: fileSource("b.mp4") }]);
    expect(failed.report?.status).toBe("failed");
    // Source 2's transcription began, so source 1's own signal was already aborted.
    expect(s1Signal).toBeDefined();
    expect(s1AbortedWhenS2Begins).toBe(true);
  });

  it("resumes at the grain of one source's step without re-probing or re-transcribing a done source", async () => {
    const root = tempDir();
    const store = makeStore(root);
    const b = fileSource("b.mp4");
    let probes = 0;
    let transcribes = 0;
    let failScan = true;
    const media = fakeMedia();
    (media as { probe: typeof media.probe }).probe = async () => {
      probes += 1;
      return { ok: true as const, info: { durationMs: 30_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true } };
    };
    (media as { run: typeof media.run }).run = async (_binary: string, args: string[]) => {
      const isScan = args.some((a) => typeof a === "string" && a.includes("silencedetect"));
      if (failScan && isScan && args.some((a) => a === b.path)) return { ok: false as const, code: "exit", message: "scan failed" };
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    };
    const whisper = fakeWhisper(async () => {
      transcribes += 1;
      return { ok: true as const, segments: [{ start: 0, end: 2, text: "hello", words: [] }] };
    });
    const runner = new HighlightsRunner({ store, media, whisper, settings: () => defaultHighlights(), now: () => 1_000 });

    const failed = await runPrep(store, runner, [{ key: "s1", source: fileSource("a.mp4") }, { key: "s2", source: b }]);
    expect(failed.report?.status).toBe("failed");
    expect(failed.report?.failedStep).toBe("scan");
    expect(probes).toBe(2);
    expect(transcribes).toBe(2);

    failScan = false;
    const retried = await runner.retryStep(failed.runId);
    expect(retried.report?.status).toBe("success");
    expect(probes).toBe(2);
    expect(transcribes).toBe(2);
    expect(fs.existsSync(path.join(store.dirOf(retried.runId), "candidates.json"))).toBe(true);
  });

  it("isolates degradation per source and keeps the all-degraded flag for a full degrade", async () => {
    const root = tempDir();
    const store = makeStore(root);
    const a = fileSource("a.mp4");
    const b = fileSource("b.mp4");
    writeSignals(a.path, 21_000);
    writeSignals(b.path, 21_000);
    // Source 1's transcription is unavailable; source 2 transcribes normally.
    const whisper = fakeWhisper(async (audio) => {
      if (audio.includes(`${path.sep}sources${path.sep}s1${path.sep}`)) {
        return { ok: false as const, code: "stalled", message: "The transcription helper stopped answering." };
      }
      return { ok: true as const, segments: [{ start: 0, end: 2, text: "hello", words: [] }] };
    });
    const runner = new HighlightsRunner({ store, media: fakeMedia(), whisper, settings: () => defaultHighlights(), now: () => 1_000 });

    const final = await runPrep(store, runner, [{ key: "s1", source: a }, { key: "s2", source: b }]);
    expect(final.report?.status).toBe("success");
    expect(final.noTranscript).toBeUndefined();
    expect(final.noTranscriptSources).toEqual(["s1"]);
    expect(final.steps.transcribe.detail).toMatch(/Transcription unavailable for a\.mp4/);
    const candidates = JSON.parse(fs.readFileSync(path.join(store.dirOf(final.runId), "candidates.json"), "utf8")) as { candidates: ShortlistCandidate[] };
    // Both sources still contribute candidates (s1 from signals, s2 from transcript+signals).
    expect(candidates.candidates.length).toBeGreaterThan(0);
    expect(candidates.candidates.filter((c) => c.sourceKey === "s2").length).toBeGreaterThan(0);
  });

  it("sets noTranscript when every source degrades", async () => {
    const root = tempDir();
    const store = makeStore(root);
    const a = fileSource("a.mp4");
    const b = fileSource("b.mp4");
    writeSignals(a.path, 21_000);
    writeSignals(b.path, 21_000);
    const whisper = fakeWhisper(async () => ({ ok: false as const, code: "stalled", message: "The transcription helper stopped answering." }));
    const runner = new HighlightsRunner({ store, media: fakeMedia(), whisper, settings: () => defaultHighlights(), now: () => 1_000 });

    const final = await runPrep(store, runner, [{ key: "s1", source: a }, { key: "s2", source: b }]);
    expect(final.report?.status).toBe("success");
    expect(final.noTranscript).toBe(true);
    expect(final.noTranscriptSources).toEqual(["s1", "s2"]);
    expect(final.steps.transcribe.detail).toBe("Skipped: transcription unavailable — signals only.");
  });

  it("reclaims a source's audio.wav after its scan and re-extracts it on a scan resume", async () => {
    const root = tempDir();
    const store = makeStore(root);
    const b = fileSource("b.mp4");
    let failScan = true;
    const media = fakeMedia();
    (media as { run: typeof media.run }).run = async (_binary: string, args: string[]) => {
      const isScan = args.some((a) => typeof a === "string" && a.includes("silencedetect"));
      if (failScan && isScan && args.some((a) => a === b.path)) return { ok: false as const, code: "exit", message: "scan failed" };
      const out = args[args.length - 1];
      if (typeof out === "string" && out.endsWith("audio.wav")) fs.writeFileSync(out, "fake wav");
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    };
    const runner = new HighlightsRunner({ store, media, whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => 1_000 });

    const failed = await runPrep(store, runner, [{ key: "s1", source: fileSource("a.mp4") }, { key: "s2", source: b }]);
    expect(failed.report?.failedStep).toBe("scan");
    const dir = store.dirOf(failed.runId);
    // Source 1's scan completed, so its wav is already gone; source 2's scan
    // failed, but the terminal write reclaims EVERY source's prep WAV (§5).
    expect(fs.existsSync(path.join(dir, "sources", "s1", "audio.wav"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "sources", "s2", "audio.wav"))).toBe(false);

    failScan = false;
    const retried = await runner.retryStep(failed.runId);
    expect(retried.report?.status).toBe("success");
    expect(fs.existsSync(path.join(dir, "sources", "s2", "audio.wav"))).toBe(false);
  });
});

describe("source-key threading (MS-2 §5.1)", () => {
  it("derives distinct candidate ids for the same range from different sources", () => {
    const a = candidateIdFor("run-1", { startSec: 10, endSec: 20 });
    const b = candidateIdFor("run-1", { startSec: 10, endSec: 20, sourceKey: "s2" });
    expect(a).not.toBe(b);
    // The primary key normalizes to the same id as an absent key.
    expect(candidateIdFor("run-1", { startSec: 10, endSec: 20, sourceKey: "s1" })).toBe(a);
    expect(normalizeSourceKey(undefined)).toBe("s1");
    expect(canonicalSourceKey("s1")).toBeUndefined();
    expect(canonicalSourceKey("s2")).toBe("s2");
  });

  it("does not match a pick across sources and stamps a new pick with its key", () => {
    const s2: ShortlistCandidate = { startSec: 10, endSec: 20, score: 0.5, reasons: { loudness: 0, chat: 0, events: 0, keywords: 0 }, seeds: [], sourceKey: "s2" };
    const s1Picks = [{ startSec: 10, endSec: 20 }];
    expect(pickIndexForCandidate(s2, s1Picks)).toBe(-1);
    const toggled = toggleCandidate(s2, s1Picks, 60);
    expect(toggled).toHaveLength(2);
    expect(toggled[1]).toMatchObject({ sourceKey: "s2" });
    // A primary-source candidate stamps no key.
    const s1: ShortlistCandidate = { startSec: 10, endSec: 20, score: 0.5, reasons: { loudness: 0, chat: 0, events: 0, keywords: 0 }, seeds: [] };
    expect(toggleCandidate(s1, [], 60)[0]).toEqual({ startSec: 10, endSec: 20 });
  });

  it("stamps the accepted pick's key in the selection validator", () => {
    const candidates: ShortlistCandidate[] = [
      { startSec: 10, endSec: 20, score: 0.5, reasons: { loudness: 0, chat: 0, events: 0, keywords: 0 }, seeds: [], sourceKey: "s2" },
    ];
    const validation = validateSelectionPicks([{ candidateIndex: 0, startSec: 10, endSec: 20, reason: "r" }], candidates);
    expect(validation.picks[0]).toMatchObject({ sourceKey: "s2" });
  });

  it("round-trips a pick's source key through selection.json", async () => {
    const dir = tempDir();
    await writeSelection(dir, [{ startSec: 10, endSec: 20, sourceKey: "s2" }], 1);
    const selection = readSelection(dir);
    expect(selection.picks).toEqual([{ startSec: 10, endSec: 20, sourceKey: "s2" }]);
    expect(parsePick({ startSec: 10, endSec: 20, sourceKey: "s2" })).toMatchObject({ sourceKey: "s2" });
    expect(parsePick({ startSec: 10, endSec: 20 })).toEqual({ startSec: 10, endSec: 20 });
  });

  it("omits the key when a pick is spelled with the primary sourceKey s1", async () => {
    const dir = tempDir();
    await writeSelection(dir, [{ startSec: 10, endSec: 20, sourceKey: "s1" }], 1);
    const selection = readSelection(dir);
    expect(selection.picks).toEqual([{ startSec: 10, endSec: 20 }]);
    expect(parsePick({ startSec: 10, endSec: 20, sourceKey: "s1" })).toEqual({ startSec: 10, endSec: 20 });
  });
});

describe("per-source clip transcripts (MS-2 §3)", () => {
  const BASE = Date.parse("2026-12-25T12:00:00Z");
  const VOD_A: JobSource = { kind: "twitch-vod", vodId: "vod-1", broadcasterId: "broadcaster-123", sessionStartedAtMs: BASE, vodCreatedAtMs: BASE, vodDurationSec: 3600, mutedSegments: null, title: "Past Broadcast" };
  const VOD_B: JobSource = { kind: "twitch-vod", vodId: "vod-2", broadcasterId: "broadcaster-123", sessionStartedAtMs: BASE, vodCreatedAtMs: BASE, vodDurationSec: 3600, mutedSegments: null, title: "Past Broadcast" };

  function fakeClips(): { provider: ClipsProvider; created: string[] } {
    let count = 0;
    const created: string[] = [];
    return {
      created,
      provider: {
        tokenUserId: async () => "broadcaster-123",
        createClipFromVod: async (input) => {
          count += 1;
          created.push(input.vodId);
          return { id: `clip-${count}`, editUrl: `https://clips.twitch.tv/edit/clip-${count}` };
        },
        getClipsById: async (ids) => ids.map((id) => ({ id, vodId: null, durationSec: null, url: null, createdAt: null, viewCount: null, language: null, state: "ready" } as HelixClip)),
        getClipDownloads: async ({ clipIds }) => clipIds.map((clipId) => ({ clipId, landscapeUrl: "https://downloads.twitch.tv/clip.mp4", portraitUrl: null } as ClipDownload)),
        listClipsByBroadcaster: async () => [],
      },
    };
  }

  function fakeFetch(): typeof fetch {
    return (async () => new Response("fake-clip-bytes", { status: 200 })) as typeof fetch;
  }

  async function writeVodRun(root: string, sources: RunSource[], picks: { startSec: number; endSec: number; sourceKey?: string }[]): Promise<{ store: HighlightsJobStore; manifest: JobManifest }> {
    const store = new HighlightsJobStore({ root, now: () => BASE });
    const manifest = await store.createRun(sources[0].source);
    await store.write({ ...manifest, sources, noTranscript: true, report: { status: "success", summary: "Prep done.", artifacts: {}, finishedAt: BASE } });
    fs.writeFileSync(path.join(store.dirOf(manifest.runId), HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks, updatedAt: BASE }));
    return { store, manifest };
  }

  it("writes a per-source clip-transcript and a merged root transcript for two vod sources", async () => {
    const root = tempDir();
    const { store, manifest } = await writeVodRun(root,
      [{ key: "s1", source: VOD_A }, { key: "s2", source: VOD_B }],
      [{ startSec: 10, endSec: 30 }, { startSec: 10, endSec: 30, sourceKey: "s2" }],
    );
    const clips = fakeClips();
    const runner = new HighlightsRunner({ store, media: fakeMedia(), whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => BASE, clips: clips.provider, fetchImpl: fakeFetch() });
    const final = await runner.startReview(manifest.runId);
    expect(final.steps.clips.status).toBe("done");
    const dir = store.dirOf(manifest.runId);
    expect(fs.existsSync(path.join(dir, "sources", "s1", "clip-transcript.json"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "sources", "s2", "clip-transcript.json"))).toBe(true);
    const merged = JSON.parse(fs.readFileSync(path.join(dir, "transcript.json"), "utf8")) as { segments: { start: number; text: string }[] };
    // Each source contributes one "hello" segment.
    expect(merged.segments).toHaveLength(2);
    expect(merged.segments.every((s) => s.text === "hello")).toBe(true);
    expect(final.noTranscript).toBeUndefined();
  });

  it("records an audio-less VOD tile's hasAudio and synthesizes silence in the combined render (#844)", async () => {
    const root = tempDir();
    const { store, manifest } = await writeVodRun(root,
      [{ key: "s1", source: VOD_A }, { key: "s2", source: VOD_B }],
      [{ startSec: 10, endSec: 30 }, { startSec: 10, endSec: 30, sourceKey: "s2" }],
    );
    const calls: string[][] = [];
    const media = fakeMedia();
    (media as { probe: typeof media.probe }).probe = async () => ({
      ok: true as const,
      info: { durationMs: 40_000, width: 1920, height: 1080, fps: 30, hasAudio: false, hasVideo: true },
    });
    (media as { run: typeof media.run }).run = async (_binary: string, args: string[]) => {
      calls.push(args);
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    };
    const clips = fakeClips();
    const runner = new HighlightsRunner({ store, media, whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => BASE, clips: clips.provider, fetchImpl: fakeFetch() });
    const final = await runner.renderFinal(manifest.runId);
    expect(final.report?.status).toBe("success");
    const normalized = calls.find((args) => args.includes("anullsrc=channel_layout=stereo:sample_rate=48000"));
    expect(normalized).toBeDefined();
    expect(normalized).toContain("1:a:0");
  });

  it("degrades only the source whose clip transcription fails", async () => {
    const root = tempDir();
    const { store, manifest } = await writeVodRun(root,
      [{ key: "s1", source: VOD_A }, { key: "s2", source: VOD_B }],
      [{ startSec: 10, endSec: 30 }, { startSec: 10, endSec: 30, sourceKey: "s2" }],
    );
    const clips = fakeClips();
    // Source 2's clip transcription fails.
    const whisper = fakeWhisper(async (audio) => {
      if (audio.includes(`${path.sep}sources${path.sep}s2${path.sep}`)) {
        return { ok: false as const, code: "audio", message: "broken clip audio" };
      }
      return { ok: true as const, segments: [{ start: 0, end: 1, text: "hello", words: [] }] };
    });
    const runner = new HighlightsRunner({ store, media: fakeMedia(), whisper, settings: () => defaultHighlights(), now: () => BASE, clips: clips.provider, fetchImpl: fakeFetch() });
    const final = await runner.startReview(manifest.runId);
    expect(final.steps.clips.status).toBe("done");
    expect(final.noTranscriptSources).toEqual(["s2"]);
    expect(final.noTranscript).toBeUndefined();
    const merged = JSON.parse(fs.readFileSync(path.join(store.dirOf(manifest.runId), "transcript.json"), "utf8")) as { segments: { start: number; text: string }[] };
    expect(merged.segments).toHaveLength(1);
    expect(merged.segments[0]?.text).toBe("hello");
  });
});

describe("renderRanges per source (MS-2 §4)", () => {
  it("snaps a source-2 pick against source 2's transcript, not source 1's", async () => {
    const root = tempDir();
    const store = makeStore(root);
    const calls: string[][] = [];
    const media = fakeMedia();
    (media as { run: typeof media.run }).run = async (_binary: string, args: string[]) => {
      calls.push(args);
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    };
    const runner = new HighlightsRunner({ store, media, whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => 1_000 });
    const final = await runPrep(store, runner, [{ key: "s1", source: fileSource("a.mp4") }, { key: "s2", source: fileSource("b.mp4") }]);
    const dir = store.dirOf(final.runId);
    // Source 1 has a sentence at 0–5; source 2's only sentence is at 100–105.
    fs.writeFileSync(path.join(dir, "sources", "s1", "transcript.json"), JSON.stringify({ segments: [{ start: 0, end: 5, text: "One.", words: [] }] }));
    fs.writeFileSync(path.join(dir, "sources", "s2", "transcript.json"), JSON.stringify({ segments: [{ start: 100, end: 105, text: "Two.", words: [] }] }));
    fs.writeFileSync(path.join(dir, "sources", "s1", "probe.json"), JSON.stringify({ durationMs: 60_000 }));
    fs.writeFileSync(path.join(dir, "sources", "s2", "probe.json"), JSON.stringify({ durationMs: 60_000 }));
    fs.writeFileSync(path.join(dir, "sources", "s1", "scan.json"), JSON.stringify({ peaks: [], silence: [], scenes: [] }));
    fs.writeFileSync(path.join(dir, "sources", "s2", "scan.json"), JSON.stringify({ peaks: [], silence: [], scenes: [] }));
    fs.writeFileSync(path.join(dir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({
      version: 1,
      picks: [{ startSec: 3, endSec: 27 }, { startSec: 3, endSec: 27, sourceKey: "s2" }],
      updatedAt: 1,
    }));
    calls.length = 0;

    await runner.startReview(final.runId);

    const previews = calls.filter((args) => args.includes("-ss"));
    expect(previews).toHaveLength(2);
    // Pick 0 (source 1) snaps its start back to source 1's sentence at 0.
    expect(previews[0]?.[previews[0].indexOf("-ss") + 1]).toBe("0.000");
    // Pick 1 (source 2) does NOT snap to source 1's sentence; it stays near 3.
    expect(previews[1]?.[previews[1].indexOf("-ss") + 1]).toBe("2.750");
  });

  it("refuses a pick naming an unknown source at render, and renders a valid one unchanged (#840)", async () => {
    const root = tempDir();
    const store = makeStore(root);
    const media = fakeMedia();
    (media as { run: typeof media.run }).run = async (_binary: string, args: string[]) => ({
      ok: true as const,
      code: 0,
      stdout: "",
      stderr: args.some((arg) => arg.includes("print_format=json"))
        ? JSON.stringify({ input_i: "-14.5", input_tp: "-1.2", input_lra: "10", input_thresh: "-24.5", target_offset: "0.1" })
        : "",
    });
    const runner = new HighlightsRunner({ store, media, whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => 1_000 });
    const final = await runner.startRun(fileSource("a.mp4").path);
    const dir = store.dirOf(final.runId);
    fs.writeFileSync(path.join(dir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({
      version: 1,
      picks: [{ startSec: 10, endSec: 30, sourceKey: "s9" }],
      updatedAt: 1,
    }));

    const refused = await runner.renderFinal(final.runId);
    expect(refused.steps.render.status).toBe("failed");
    expect(refused.steps.render.detail).toMatch(/s9/);

    // A fresh, valid selection renders normally (the refusal is only for the
    // unknown key, not a change to the valid path).
    const valid = await runner.startRun(fileSource("valid.mp4").path);
    const validDir = store.dirOf(valid.runId);
    fs.writeFileSync(path.join(validDir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({
      version: 1,
      picks: [{ startSec: 10, endSec: 30 }],
      updatedAt: 1,
    }));
    const rendered = await runner.renderFinal(valid.runId);
    expect(rendered.report?.status).toBe("success");
    expect(rendered.steps.render.status).toBe("done");
  });

  it("names the source in the render timeout message (#839)", async () => {
    const root = tempDir();
    const store = makeStore(root);
    const media = fakeMedia();
    (media as { run: typeof media.run }).run = async (_binary: string, args: string[]) => {
      if (args.includes("libx264")) return new Promise(() => undefined);
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    };
    const runner = new HighlightsRunner({ store, media, whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => 1_000, stepTimeoutMs: 50 });
    const final = await runner.startRun(fileSource("timeout-source.mp4").path);
    const dir = store.dirOf(final.runId);
    fs.writeFileSync(path.join(dir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({
      version: 1,
      picks: [{ startSec: 10, endSec: 30 }],
      updatedAt: 1,
    }));
    const timedOut = await runner.renderFinal(final.runId);
    expect(timedOut.steps.render.status).toBe("failed");
    expect(timedOut.steps.render.detail).toMatch(/timeout-source\.mp4/);
  });
});
