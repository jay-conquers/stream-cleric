import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CantripClient } from "../src/main/cantrip/client";
import { HostedRunOrchestrator } from "../src/main/cantrip/hosted";
import { readHostedSidecar, writeHostedSidecar } from "../src/main/cantrip/hosted-sidecar";
import { HighlightsJobStore, runsRoot } from "../src/main/highlights/job-store";
import { HighlightsService } from "../src/main/highlights/service";
import { defaultHighlights } from "../src/shared/highlights";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WireManifest } from "../src/shared/highlights-wire";
import { fetchRouter, json, until } from "./helpers/fetch-router";
import { tempDir } from "./helpers/tmp";

const BASE = "https://api.cantriplabs.com";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function makeDir(): string {
  const dir = tempDir("cleric-hosted-orchestrator-");
  dirs.push(dir);
  return dir;
}

/** A minimal 16 kHz mono WAV with one loud stretch, so scanSignals finds seeds. */
function wavBytes(loud: boolean): Buffer {
  const sampleRate = 8000;
  const seconds = 120;
  const samples = new Int16Array(sampleRate * seconds);
  for (let second = 0; second < seconds; second += 1) {
    const amplitude = loud && second >= 20 && second < 30 ? 20_000 : 20;
    samples.fill(amplitude, second * sampleRate, (second + 1) * sampleRate);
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

function stubMedia(loud = true): { media: MediaRunner; cuts: number } {
  const state = { cuts: 0 };
  const media = {
    probe: async (file: string) => ({
      ok: true as const,
      info: {
        durationMs: file.includes("hosted-bundle") ? 10_000 : 120_000,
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
        fs.writeFileSync(out, wavBytes(loud));
        return { ok: true as const, code: 0, stdout: "", stderr: "" };
      }
      if (args.includes("concat")) {
        const list = fs.readFileSync(args[args.indexOf("-i") + 1] ?? "", "utf8");
        const parts = [...list.matchAll(/file '(.+)'/g)].map((match) => fs.readFileSync(match[1]!));
        fs.writeFileSync(out, Buffer.concat(parts));
        return { ok: true as const, code: 0, stdout: "", stderr: "" };
      }
      state.cuts += 1;
      fs.writeFileSync(out, Buffer.from(`tile-${state.cuts}`));
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    },
  } as unknown as MediaRunner;
  return { media, get cuts() { return state.cuts; } } as unknown as { media: MediaRunner; cuts: number };
}

interface ServerState {
  jobCreations: number;
  putCalls: number;
  downloadCalls: number;
  statusCalls: number;
  failFirstPut?: boolean;
  status?: string;
  /** When set, the PUT handler waits on it before answering. */
  holdUpload?: Promise<void>;
  authHeaders: (string | undefined)[];
}

function server(state: ServerState) {
  return fetchRouter(async (request) => {
    if (request.where === "api.cantriplabs.com/jobs/preflight") {
      const manifest = JSON.parse(request.body) as WireManifest;
      return json({
        quoteId: "quote-1",
        countsNeeded: manifest.sources.length,
        sources: manifest.sources.map((source) => ({ key: source.key, freshOrKept: "fresh", mediaSeconds: 30 })),
        expiresAt: "2026-12-30T13:00:00.000Z",
      });
    }
    if (request.where === "api.cantriplabs.com/jobs" && request.method === "POST") {
      state.jobCreations += 1;
      return json({ id: "job-1", status: "awaiting_media", sources: [], countsCharged: 0, releasedCounts: 0, resultPrefix: null, materialExpiresAt: null, reportLines: [] }, 201);
    }
    if (request.where === "api.cantriplabs.com/jobs/job-1/uploads") {
      return json([{ key: "s1", uploadUrl: "https://objects.example/put/s1?signature=1", objectKey: "objects/s1" }]);
    }
    if (request.url.startsWith("https://objects.example/put/s1")) {
      state.putCalls += 1;
      state.authHeaders.push(request.headers.authorization);
      if (state.failFirstPut && state.putCalls === 1) throw new TypeError("network down");
      if (state.holdUpload) await state.holdUpload;
      return new Response(null, { status: 200 });
    }
    if (request.where === "api.cantriplabs.com/jobs/job-1/uploads/complete") {
      return new Response(null, { status: 204 });
    }
    if (request.where === "api.cantriplabs.com/jobs/job-1") {
      state.statusCalls += 1;
      const status = state.status ?? "awaiting_selection";
      return json({ id: "job-1", status, sources: [{ key: "s1", state: status, counts: null, chargedCounts: null }], countsCharged: 1, releasedCounts: 0, resultPrefix: "results/job-1/", materialExpiresAt: null, reportLines: [] });
    }
    if (request.where === "api.cantriplabs.com/jobs/job-1/candidates") {
      return json({ jobId: "job-1", sources: [{ key: "s1", downloadUrl: "https://objects.example/get/s1.json?signature=1", expiresAt: null }] });
    }
    if (request.url.startsWith("https://objects.example/get/s1.json")) {
      state.downloadCalls += 1;
      return json({
        protocol: 1,
        unitId: "unit-1",
        jobId: "job-1",
        sourceKey: "s1",
        stage: "transcribe",
        transcript: {
          segments: [
            { start: 0, end: 1, text: "hello", words: [{ start: 0, end: 1, word: "hello" }] },
          ],
        },
        scan: { peaks: [{ start: 0, end: 1, db: -10 }], silence: [], scenes: [] },
        candidates: {
          candidates: [
            { startSec: 0, endSec: 1, score: 0.9, reasons: { loudness: 0.9, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] },
          ],
          quiet: false,
        },
      });
    }
    return undefined;
  });
}

function orchestratorFor(root: string, fetchImpl: typeof fetch, media: MediaRunner): HostedRunOrchestrator {
  const store = new HighlightsJobStore({ root });
  const client = new CantripClient({ baseUrl: BASE, fetchImpl, accessToken: async () => "access-1" });
  return new HostedRunOrchestrator({
    store,
    media,
    client,
    createRun: async (input) => store.createRunFromSources(input.recordings.map((sourcePath) => ({ kind: "file", path: sourcePath, startMs: 0 }))),
    settings: () => ({ leadInSkipSec: 0 }),
    pollIntervalMs: 1,
    sleep: async () => undefined,
  });
}

function recording(dir: string): string {
  const file = path.join(dir, "stream.mp4");
  fs.writeFileSync(file, Buffer.from("recording"));
  return file;
}

function newServerState(): ServerState {
  return { jobCreations: 0, putCalls: 0, downloadCalls: 0, statusCalls: 0, authHeaders: [] };
}

describe("hosted run orchestrator", () => {
  it("prepares a quote, then submits, uploads, polls, and ingests local-shaped artifacts", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    fs.mkdirSync(root, { recursive: true });
    const file = recording(dir);
    const state = newServerState();
    const { fetchImpl, calls } = server(state);
    const { media } = stubMedia();
    const orchestrator = orchestratorFor(root, fetchImpl, media);

    const quote = await orchestrator.prepareHostedRun({ recordings: [file] });
    expect(quote.countsNeeded).toBe(1);
    expect(quote.sources).toEqual([{ key: "s1", freshOrKept: "fresh", mediaSeconds: 30 }]);
    expect(quote.totalUploadBytes).toBeGreaterThan(0);
    expect(quote.roughUploadMinutes).toBeGreaterThan(0);
    const prepared = readHostedSidecar(path.join(root, quote.runId));
    expect(prepared?.stage).toBe("awaiting-confirmation");
    expect(prepared?.jobId).toBeNull();
    expect(prepared?.sources.s1?.fingerprint?.sizeBytes).toBe(quote.totalUploadBytes);
    expect(state.jobCreations).toBe(0);

    // Hold the upload so the drive cannot finish while we check that confirm
    // itself resolves as soon as the job exists and the drive is armed.
    let releaseUpload!: () => void;
    state.holdUpload = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    const confirmed = await orchestrator.confirmHostedRun(quote.runId);
    const drive = orchestrator.hostedDrive(quote.runId);
    expect(drive).toBeInstanceOf(Promise);
    expect(confirmed.runId).toBe(quote.runId);
    expect(state.jobCreations).toBe(1);
    // The drive is still running: it has not reached awaiting_selection yet.
    await until(() => state.putCalls === 1, "the upload to start");
    expect(readHostedSidecar(path.join(root, quote.runId))?.stage).not.toBe("awaiting-selection");
    releaseUpload();
    await drive;

    expect(state.putCalls).toBe(1);
    expect(state.authHeaders).toEqual([undefined]);
    const sidecar = readHostedSidecar(path.join(root, quote.runId));
    expect(sidecar).toMatchObject({ jobId: "job-1", stage: "awaiting-selection" });
    expect(sidecar?.sources.s1?.uploaded).toBe(true);

    // A second confirm is the same job: no second submit and no second upload.
    const manifest = await orchestrator.confirmHostedRun(quote.runId);
    expect(state.jobCreations).toBe(1);
    expect(state.putCalls).toBe(1);
    expect(calls.filter((call) => call.where === "api.cantriplabs.com/jobs").length).toBe(1);
    expect(manifest.steps.source.status).toBe("done");
    expect(manifest.steps.transcribe.status).toBe("done");
    expect(manifest.steps.scan.status).toBe("done");
    expect(manifest.steps.shortlist.status).toBe("done");
    expect(manifest.report?.status).toBe("success");

    const candidates = JSON.parse(fs.readFileSync(path.join(root, quote.runId, "candidates.json"), "utf8")) as { candidates: { startSec: number; endSec: number }[] };
    const transcript = JSON.parse(fs.readFileSync(path.join(root, quote.runId, "transcript.json"), "utf8")) as { segments: { start: number; end: number }[] };
    const firstRange = sidecar!.sources.s1!.segmentMap[0]!;
    expect(firstRange.sourceStartSec).toBeGreaterThan(0);
    expect(candidates.candidates[0]?.startSec).toBeCloseTo(firstRange.sourceStartSec, 6);
    expect(candidates.candidates[0]?.endSec).toBeCloseTo(firstRange.sourceStartSec + 1, 6);
    expect(transcript.segments[0]?.start).toBeCloseTo(firstRange.sourceStartSec, 6);
    expect(fs.existsSync(path.join(root, quote.runId, "scan.json"))).toBe(true);
  });

  it("retries a presigned upload after a network failure", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    fs.mkdirSync(root, { recursive: true });
    const file = recording(dir);
    const state = newServerState();
    state.failFirstPut = true;
    const { fetchImpl } = server(state);
    const { media } = stubMedia();
    const orchestrator = orchestratorFor(root, fetchImpl, media);

    const quote = await orchestrator.prepareHostedRun({ recordings: [file] });
    await orchestrator.confirmHostedRun(quote.runId);
    await orchestrator.awaitHostedRun(quote.runId);
    expect(state.putCalls).toBe(2);
    expect(readHostedSidecar(path.join(root, quote.runId))?.sources.s1?.uploaded).toBe(true);
  });

  it("re-attaches at awaiting_selection without re-uploading when local artifacts are missing", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    fs.mkdirSync(root, { recursive: true });
    const file = recording(dir);
    const state = newServerState();
    const { fetchImpl } = server(state);
    const { media } = stubMedia();
    const first = orchestratorFor(root, fetchImpl, media);
    const quote = await first.prepareHostedRun({ recordings: [file] });
    await first.confirmHostedRun(quote.runId);
    await first.awaitHostedRun(quote.runId);
    const putCalls = state.putCalls;
    expect(putCalls).toBe(1);

    // A crash after ingest left the local artifacts gone; the server still has
    // the job and its candidates.
    for (const name of ["transcript.json", "scan.json", "candidates.json"]) {
      fs.rmSync(path.join(root, quote.runId, name), { force: true });
    }
    const restarted = orchestratorFor(root, fetchImpl, media);
    await restarted.resumeHostedRun(quote.runId);
    expect(state.putCalls).toBe(putCalls);
    expect(fs.existsSync(path.join(root, quote.runId, "transcript.json"))).toBe(true);
    expect(fs.existsSync(path.join(root, quote.runId, "scan.json"))).toBe(true);
    expect(fs.existsSync(path.join(root, quote.runId, "candidates.json"))).toBe(true);
    expect(readHostedSidecar(path.join(root, quote.runId))?.stage).toBe("awaiting-selection");
  });

  it("refuses an all-quiet run by name and discards the prepared run", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    fs.mkdirSync(root, { recursive: true });
    const file = recording(dir);
    const state = newServerState();
    const { fetchImpl } = server(state);
    const { media } = stubMedia(false);
    const orchestrator = orchestratorFor(root, fetchImpl, media);
    await expect(orchestrator.prepareHostedRun({ recordings: [file] })).rejects.toThrow(/No candidate moments found in stream\.mp4/);
    expect(state.jobCreations).toBe(0);
    expect(state.putCalls).toBe(0);
    expect(fs.existsSync(root) ? fs.readdirSync(root) : []).toEqual([]);
  });

  it("merges the hosted sidecar into getRun/listRuns and skips resumable runs at startup", async () => {
    const configDir = makeDir();
    const root = runsRoot(configDir);
    fs.mkdirSync(root, { recursive: true });
    const file = recording(configDir);
    const state = newServerState();
    const { fetchImpl } = server(state);
    const { media } = stubMedia();
    const orchestrator = orchestratorFor(root, fetchImpl, media);
    const quote = await orchestrator.prepareHostedRun({ recordings: [file] });

    const resumable = new HighlightsService({
      configDir,
      settings: () => defaultHighlights(),
      hostedResumable: () => true,
    });
    const view = resumable.getRun(quote.runId);
    expect(view.hosted).toMatchObject({ jobId: "", stage: "awaiting-confirmation" });
    expect(resumable.listRuns()[0]?.hosted?.stage).toBe("awaiting-confirmation");
    await resumable.reconcileAtStartup();
    expect(resumable.getRun(quote.runId).status).toBe("running");

    const unresumable = new HighlightsService({ configDir, settings: () => defaultHighlights() });
    await unresumable.reconcileAtStartup();
    expect(unresumable.getRun(quote.runId).status).toBe("interrupted");
    expect(unresumable.getRun(quote.runId).hosted?.stage).toBe("awaiting-confirmation");
  });

  it("stops polling on a terminal server state and surfaces it on the run", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    fs.mkdirSync(root, { recursive: true });
    const file = recording(dir);
    const state = newServerState();
    state.status = "failed";
    const { fetchImpl } = server(state);
    const { media } = stubMedia();
    const orchestrator = orchestratorFor(root, fetchImpl, media);
    const quote = await orchestrator.prepareHostedRun({ recordings: [file] });
    await orchestrator.confirmHostedRun(quote.runId);
    await orchestrator.awaitHostedRun(quote.runId);
    const manifest = await orchestrator.confirmHostedRun(quote.runId);
    expect(manifest.report?.status).toBe("failed");
    expect(manifest.report?.reason).toContain("Cantrip");
    expect(state.statusCalls).toBe(1);
    expect(readHostedSidecar(path.join(root, quote.runId))?.stage).toBe("failed");
  });

  it("lands a server-completed job as completed, not as a finished local render", async () => {
    const configDir = makeDir();
    const root = runsRoot(configDir);
    fs.mkdirSync(root, { recursive: true });
    const file = recording(configDir);
    const state = newServerState();
    state.status = "completed";
    const { fetchImpl } = server(state);
    const { media } = stubMedia();
    const orchestrator = orchestratorFor(root, fetchImpl, media);
    const quote = await orchestrator.prepareHostedRun({ recordings: [file] });
    await orchestrator.confirmHostedRun(quote.runId);
    await orchestrator.awaitHostedRun(quote.runId);

    const sidecar = readHostedSidecar(path.join(root, quote.runId));
    expect(sidecar?.stage).toBe("completed");
    expect(sidecar?.detail).toContain("reel download is the next step");

    const manifest = new HighlightsJobStore({ root }).read(quote.runId);
    expect(manifest?.report).toBeUndefined();
    expect(manifest?.steps.transcribe.status).not.toBe("done");
    expect(manifest?.steps.shortlist.status).not.toBe("done");

    const view = new HighlightsService({ configDir, settings: () => defaultHighlights() }).getRun(quote.runId);
    expect(view.status).not.toBe("success");
    expect(view.hosted).toMatchObject({ stage: "completed" });
  });

  it("hands a completed pool-seeded job's entry map to the adoption sync, once", async () => {
    const configDir = makeDir();
    const root = runsRoot(configDir);
    fs.mkdirSync(root, { recursive: true });
    const file = recording(configDir);
    const state = newServerState();
    state.status = "completed";
    const { fetchImpl } = server(state);
    const { media } = stubMedia();
    const store = new HighlightsJobStore({ root });
    const client = new CantripClient({ baseUrl: BASE, fetchImpl, accessToken: async () => "access-1" });
    const adopted: { jobId: string; poolEntries: Record<string, string> }[] = [];
    const orchestrator = new HostedRunOrchestrator({
      store,
      media,
      client,
      createRun: async (input) => store.createRunFromSources(input.recordings.map((sourcePath) => ({ kind: "file", path: sourcePath, startMs: 0 }))),
      settings: () => ({ leadInSkipSec: 0 }),
      pollIntervalMs: 1,
      sleep: async () => undefined,
      onJobCompleted: (input) => adopted.push(input),
    });
    const quote = await orchestrator.prepareHostedRun({ recordings: [file] });
    // The pool-seeded path records the entryRef behind each source key; write
    // the map the way `createRunFromPool` would have left it.
    const sidecar = readHostedSidecar(path.join(root, quote.runId));
    expect(sidecar).toBeTruthy();
    await writeHostedSidecar(path.join(root, quote.runId), { ...sidecar!, poolEntries: { s1: "pool-1" } });
    await orchestrator.confirmHostedRun(quote.runId);
    await orchestrator.awaitHostedRun(quote.runId);

    expect(adopted).toEqual([{ jobId: "job-1", poolEntries: { s1: "pool-1" } }]);
    // A second resume must not hand the same adoption over again.
    await orchestrator.resumeHostedRun(quote.runId);
    expect(adopted).toHaveLength(1);
  });
});
