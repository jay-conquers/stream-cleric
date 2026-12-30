import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  clipShortlistInputAtContentStart,
  clipTranscriptAtContentStart,
  contentStartAt,
  contentStartLine,
  excludeCandidatesBeforeContentStart,
  observedContentStart,
  resolveContentStart,
  type ContentStartRecord,
} from "../src/shared/highlights-content-start";
import type {
  ShortlistCandidate,
  ShortlistInput,
  ShortlistSegment,
} from "../src/shared/highlights-shortlist";
import type { AskFetchResult } from "../src/main/ask-service";
import type { HighlightsConnection, HighlightsConnections } from "../src/main/highlights/connections";
import { emptySteps, parseManifest } from "../src/main/highlights/job-store";
import { HighlightsJobStore } from "../src/main/highlights/job-store";
import { HighlightsRunner } from "../src/main/highlights/runner";
import { HighlightsService } from "../src/main/highlights/service";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import { defaultHighlights, type JobManifest } from "../src/shared/highlights";

const FAKE_KEY = "fake-key-for-tests-0000";
const ENDPOINT = "https://example.test/v1/chat/completions";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-content-start-"));
  dirs.push(dir);
  return dir;
}

function segment(start: number, end: number, text: string): ShortlistSegment {
  return { start, end, text, words: [{ start, end: Math.min(start + 1, end), word: text.split(" ")[0] ?? text }] };
}

function candidate(startSec: number, endSec: number): ShortlistCandidate {
  return {
    startSec,
    endSec,
    score: 0.5,
    reasons: { loudness: 1, chat: 0, events: 0, keywords: 0 },
    seeds: ["signal"],
  };
}

function baseInput(patch: Partial<ShortlistInput> = {}): ShortlistInput {
  return { loudness: [], silence: [], scenes: [], transcript: [], ...patch };
}

/** Run 6ab8783d's shape: a Starting Soon playback at 0:26–1:58, then five genuine moments. */
const HEAD = candidate(26, 118);
const GENUINE = [
  candidate(200, 260),
  candidate(300, 360),
  candidate(400, 460),
  candidate(500, 560),
  candidate(600, 660),
];

describe("content-start boundary (#934)", () => {
  it("prefers the observed session start, falls back to the configured lead-in, and otherwise changes nothing", () => {
    const observed = observedContentStart(91_000, 1_000, 1_000);
    expect(observed).toEqual({ source: "observed", startSec: 90 });
    expect(resolveContentStart(observed, 300, 1_000)).toEqual(observed);
    expect(resolveContentStart(null, 300, 1_000)).toEqual({ source: "configured", startSec: 300 });
    expect(resolveContentStart(null, 0, 1_000)).toEqual({ source: "none", startSec: 0 });
    // A session that started before the recording, or at its first second, is not an observed start.
    expect(observedContentStart(500, 1_000, 1_000)).toBeNull();
    expect(observedContentStart(1_500, 1_000, 1_000)).toBeNull();
    // A boundary at or past the recording's end leaves no content to analyze.
    expect(observedContentStart(1_001_000, 1_000, 1_000)).toBeNull();
    // The configured lead-in clamps to the recording.
    expect(resolveContentStart(null, 500, 120)).toEqual({ source: "configured", startSec: 120 });
    expect(contentStartAt({ source: "configured", startSec: 500 }, 120)).toBe(120);
    expect(contentStartLine({ source: "observed", startSec: 90 })).toBe("highlights content start: observed (90.000s)");
  });

  it("keeps run 6ab8783d's five genuine picks and excludes the Starting Soon head", () => {
    const candidates = [HEAD, ...GENUINE];
    expect(excludeCandidatesBeforeContentStart(candidates, 118)).toEqual(GENUINE);
    // A candidate after the boundary is untouched, including its exact range.
    expect(excludeCandidatesBeforeContentStart(candidates, 118).map((row) => [row.startSec, row.endSec])).toEqual([
      [200, 260],
      [300, 360],
      [400, 460],
      [500, 560],
      [600, 660],
    ]);
  });

  it("clips the picker input to the boundary while leaving the transcript artifact whole", () => {
    const transcript: ShortlistSegment[] = [
      segment(0, 40, "old pool playback"),
      {
        start: 100,
        end: 130,
        text: "a sentence crossing the boundary",
        words: [{ start: 100, end: 120, word: "a" }, { start: 125, end: 128, word: "b" }],
      },
      segment(200, 220, "real stream content"),
    ];
    const original = [...transcript];
    const clipped = clipShortlistInputAtContentStart(baseInput({
      loudness: [{ start: 0, end: 1, db: -20 }, { start: 118, end: 119, db: -10 }],
      silence: [{ start: 0, end: 80 }, { start: 120, end: 130 }],
      scenes: [5, 118.5],
      transcript,
      signals: {
        buckets: Array.from({ length: 30 }, (_, index) => (index === 0 ? 9 : 0)),
        events: [{ atSec: 20, kind: "raid" }, { atSec: 118, kind: "raid" }],
      },
    }), 118);

    const straddling = {
      ...transcript[1]!,
      start: 118,
      words: [{ start: 118, end: 120, word: "a" }, { start: 125, end: 128, word: "b" }],
    };
    expect(original).toEqual(transcript);
    expect(clipTranscriptAtContentStart(transcript, 118)).toEqual([straddling, transcript[2]]);
    expect(clipped.transcript).toEqual([straddling, transcript[2]]);
    expect(clipped.loudness).toEqual([{ start: 118, end: 119, db: -10 }]);
    expect(clipped.silence).toEqual([{ start: 120, end: 130 }]);
    expect(clipped.scenes).toEqual([118.5]);
    expect(clipped.signals?.buckets[0]).toBe(0);
    expect(clipped.signals?.events).toEqual([{ atSec: 118, kind: "raid" }]);
    // No boundary is the same input object: today's flow is untouched.
    expect(clipShortlistInputAtContentStart(baseInput(), 0)).toEqual(baseInput());
  });

  it("records the configured lead-in on the run and excludes pre-boundary signal candidates in the script path", async () => {
    const root = tempDir();
    const store = new HighlightsJobStore({ root, now: () => 1_000 });
    const sourcePath = path.join(tempDir(), "stream.mkv");
    writeSignals(sourcePath, 1_000, [21_100, 151_000]);
    const logs: string[] = [];
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(180_000),
      whisper: fakeWhisper(),
      settings: () => ({ ...defaultHighlights(), leadInSkipSec: 90 }),
      sourceStartMs: () => 1_000,
      now: () => 1_000,
      log: (message) => logs.push(message),
    });

    const final = await runner.startRun(sourcePath);
    expect(final.report?.status).toBe("success");
    expect(final.contentStart).toEqual({ source: "configured", startSec: 90 });
    expect(logs).toContain("highlights content start: configured (90.000s)");
    const candidates = readCandidates(store.dirOf(final.runId));
    expect(candidates.every((row) => row.startSec >= 90)).toBe(true);
    expect(candidates.some((row) => row.startSec > 140)).toBe(true);
  });

  it("uses an observed session start in the script path and lets it win over a configured lead-in", async () => {
    const root = tempDir();
    const store = new HighlightsJobStore({ root, now: () => 1_000 });
    const sourcePath = path.join(tempDir(), "stream.mkv");
    // The recording opened on a Starting Soon screen; OBS went live 90 s later.
    writeSignals(sourcePath, 1_000, [21_100, 151_000], 91_000);
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(180_000),
      whisper: fakeWhisper(),
      settings: () => ({ ...defaultHighlights(), leadInSkipSec: 15 }),
      sourceStartMs: () => 1_000,
      now: () => 1_000,
    });

    const final = await runner.startRun(sourcePath);
    expect(final.report?.status).toBe("success");
    expect(final.contentStart).toEqual({ source: "observed", startSec: 90 });
    const candidates = readCandidates(store.dirOf(final.runId));
    expect(candidates.every((row) => row.startSec >= 90)).toBe(true);
    expect(candidates.some((row) => row.startSec > 140)).toBe(true);
  });

  it("changes nothing when there is no observed boundary and the lead-in is zero", async () => {
    const root = tempDir();
    const store = new HighlightsJobStore({ root, now: () => 1_000 });
    const sourcePath = path.join(tempDir(), "stream.mkv");
    writeSignals(sourcePath, 1_000, [21_100, 151_000]);
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(180_000),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      sourceStartMs: () => 1_000,
      now: () => 1_000,
    });

    const final = await runner.startRun(sourcePath);
    expect(final.report?.status).toBe("success");
    expect(final.contentStart).toEqual({ source: "none", startSec: 0 });
    const candidates = readCandidates(store.dirOf(final.runId));
    expect(candidates.some((row) => row.startSec < 90)).toBe(true);
    expect(candidates.some((row) => row.startSec > 140)).toBe(true);
  });

  it("hands the model a timeline that starts at the boundary and refuses its pre-boundary span", async () => {
    const configDir = tempDir();
    const runId = "run-934";
    const runDir = path.join(configDir, "highlights", "runs", runId);
    fs.mkdirSync(runDir, { recursive: true });
    const contentStart: ContentStartRecord = { source: "configured", startSec: 118 };
    const manifest: JobManifest = {
      version: 3,
      runId,
      sources: [{ key: "s1", source: { kind: "file", path: "/recordings/stream.mp4", startMs: 1_000 } }],
      createdAt: 1_000,
      updatedAt: 2_000,
      step: "shortlist",
      steps: { ...emptySteps(), shortlist: { status: "done" } },
      heartbeat: 2_000,
      contentStart,
      report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
    };
    fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
    fs.writeFileSync(path.join(runDir, "probe.json"), JSON.stringify({ durationMs: 1_000_000 }));
    const transcript = [
      segment(0, 118, "old starting soon pool playback"),
      segment(200, 260, "genuine one"),
      segment(300, 360, "genuine two"),
      segment(400, 460, "genuine three"),
      segment(500, 560, "genuine four"),
      segment(600, 660, "genuine five"),
    ];
    fs.writeFileSync(path.join(runDir, "transcript.json"), JSON.stringify({ segments: transcript }));

    const calls: { body: Record<string, unknown> }[] = [];
    const logs: string[] = [];
    const service = new HighlightsService({
      configDir,
      settings: () => ({ ...defaultHighlights(), selectionModel: { connectionId: "meta", model: "Ember 1.1" } }),
      connections: connectionsFor(connection()),
      fetchCompletion: async (input) => {
        calls.push({ body: input.body });
        return reply(JSON.stringify({
          spans: [
            { startSec: 26, endSec: 118, reason: "the old clip" },
            { startSec: 200, endSec: 260, reason: "one" },
            { startSec: 300, endSec: 360, reason: "two" },
            { startSec: 400, endSec: 460, reason: "three" },
            { startSec: 500, endSec: 560, reason: "four" },
            { startSec: 600, endSec: 660, reason: "five" },
          ],
        }));
      },
      now: () => 4_000,
      log: (message) => logs.push(message),
    });

    const outcome = await service.proposeSelection(runId);
    if ("parked" in outcome) throw new Error("expected a landed proposal");
    expect(outcome.selection.picks).toEqual([
      { startSec: 200, endSec: 260 },
      { startSec: 300, endSec: 360 },
      { startSec: 400, endSec: 460 },
      { startSec: 500, endSec: 560 },
      { startSec: 600, endSec: 660 },
    ]);
    expect(outcome.proposal.selection?.picks.map((pick) => [pick.startSec, pick.endSec])).toEqual([
      [200, 260],
      [300, 360],
      [400, 460],
      [500, 560],
      [600, 660],
    ]);
    const prompt = JSON.stringify(calls[0]?.body);
    expect(prompt).toContain("[1:58]");
    expect(prompt).not.toContain("old starting soon pool playback");
    expect(logs).toContain("highlights content start: configured (118.000s)");
    expect(logs.some((line) => line.includes("6 span(s) proposed, 5 accepted, 1 refused"))).toBe(true);
  });

  it("round-trips the boundary on the manifest and treats an old manifest without one as valid", () => {
    const manifest: JobManifest = {
      version: 3,
      runId: "run-1",
      sources: [{ key: "s1", source: { kind: "file", path: "/recordings/stream.mp4", startMs: 1_000 } }],
      createdAt: 1_000,
      updatedAt: 2_000,
      step: "shortlist",
      steps: emptySteps(),
      heartbeat: 2_000,
      contentStart: { source: "observed", startSec: 90 },
    };
    const parsed = parseManifest(JSON.stringify(manifest));
    expect(parsed?.contentStart).toEqual({ source: "observed", startSec: 90 });
    const old = { ...manifest } as Partial<JobManifest>;
    delete old.contentStart;
    expect(parseManifest(JSON.stringify(old))?.contentStart).toBeUndefined();
  });
});

function writeSignals(sourcePath: string, startedAtMs: number, eventAtMs: number[], streamStartedAtMs?: number): void {
  fs.writeFileSync(`${sourcePath}.signals.json`, JSON.stringify({
    version: 1,
    startedAtMs,
    ...(streamStartedAtMs !== undefined ? { streamStartedAtMs } : {}),
    buckets: [],
    events: eventAtMs.map((atMs) => ({ atMs, kind: "raid", magnitude: 10 })),
  }));
}

function readCandidates(runDir: string): ShortlistCandidate[] {
  const file = path.join(runDir, "candidates.json");
  return (JSON.parse(fs.readFileSync(file, "utf8")) as { candidates: ShortlistCandidate[] }).candidates;
}

function fakeMedia(durationMs: number): MediaRunner {
  return {
    probe: async () => ({
      ok: true as const,
      info: { durationMs, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true },
    }),
    run: async () => ({ ok: true as const, code: 0, stdout: "", stderr: "" }),
  } as unknown as MediaRunner;
}

function fakeWhisper(): WhisperHelper {
  return {
    transcribe: async () => ({
      ok: true as const,
      segments: [{ start: 0, end: 2, text: "hello", words: [{ start: 0, end: 1, word: "hello" }] }],
    }),
  } as unknown as WhisperHelper;
}

function connection(): HighlightsConnection {
  return {
    id: "meta",
    label: "meta",
    model: "profile-model",
    endpoint: ENDPOINT,
    apiKey: FAKE_KEY,
    hasKey: true,
  };
}

function connectionsFor(item: HighlightsConnection): HighlightsConnections {
  return {
    list: () => [{ id: item.id, label: item.label, model: item.model, hasKey: true }],
    resolve: () => ({ ...item, hasKey: true }),
  };
}

function reply(content: string, status = 200): AskFetchResult {
  return { status, json: { choices: [{ message: { content } }] }, timedOut: false };
}
