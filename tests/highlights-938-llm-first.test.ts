/**
 * #938 — LLM-first picking.
 *
 * These tests prove the ruled behavior end to end:
 *   - a model-connected run never runs the heuristic scan/shortlist picker,
 *     while a run with no model keeps today's pipeline;
 *   - 30–90 seconds is a weighted guide, so a shorter and a longer span both
 *     survive validation and are changed only by sentence snapping;
 *   - a failed model call stops loudly and never falls back to the script
 *     picker, and the script picker runs only on the user's explicit action.
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultHighlights, type HighlightsSettings, type JobManifest } from "../src/shared/highlights";
import { parseSpanReply, buildSpanPrompt } from "../src/shared/highlights-proposal";
import { snapSpanToSentences, type ShortlistSegment } from "../src/shared/highlights-shortlist";
import { emptySteps, HighlightsJobStore } from "../src/main/highlights/job-store";
import { HighlightsRunner } from "../src/main/highlights/runner";
import { HighlightsService } from "../src/main/highlights/service";
import { planMcpCall } from "../src/shared/mcp-policy";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import type { AskFetchResult } from "../src/main/ask-service";
import type { HighlightsConnection, HighlightsConnections } from "../src/main/highlights/connections";
import { tempDir } from "./helpers/tmp";

const dirs: string[] = [];
const services: HighlightsService[] = [];

afterEach(() => {
  services.length = 0;
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function configDir(): string {
  const dir = tempDir("cleric-938-");
  dirs.push(dir);
  return dir;
}

function fakeMedia(): MediaRunner {
  return {
    probe: async () => ({
      ok: true as const,
      info: { durationMs: 400_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true },
    }),
    run: async () => ({ ok: true as const, code: 0, stdout: "", stderr: "" }),
  } as unknown as MediaRunner;
}

function fakeWhisper(): WhisperHelper {
  return {
    transcribe: async () => ({
      ok: true as const,
      segments: [
        { start: 10, end: 30, text: "a short moment", words: [{ start: 10, end: 11, word: "a" }] },
        { start: 100, end: 250, text: "a long moment", words: [{ start: 100, end: 101, word: "a" }] },
      ],
    }),
  } as unknown as WhisperHelper;
}

function connection(): HighlightsConnection {
  return {
    id: "meta",
    label: "meta",
    model: "profile-model",
    endpoint: "https://example.test/v1/chat/completions",
    apiKey: "fake-key-for-tests-0000",
    hasKey: true,
  };
}

function connectionsFor(item: HighlightsConnection): HighlightsConnections {
  return {
    list: () => [{ id: item.id, label: item.label, model: item.model, hasKey: true }],
    resolve: () => ({ ...item, hasKey: true }),
  };
}

function modelSettings(): HighlightsSettings {
  return {
    ...defaultHighlights(),
    selectionModel: { connectionId: "meta", model: "Ember 1.1" },
    titlingModel: { connectionId: "meta", model: "Ember 1.1" },
  };
}

function timeout(): AskFetchResult {
  return { status: null, json: null, timedOut: true };
}

describe("#938 the pipeline mode seam", () => {
  it("skips scan and shortlist when the decision is LLM-first, and leaves no candidate list", async () => {
    const root = configDir();
    const store = new HighlightsJobStore({ root, now: () => 1_000 });
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => 1_000,
      pickingDecision: () => ({ mode: "llm", reason: "model-connected" }),
    });

    const final = await runner.startRun("/tmp/rec.mp4");
    const runDir = store.dirOf(final.runId);
    expect(final.report?.status).toBe("success");
    expect(fs.existsSync(path.join(runDir, "transcript.json"))).toBe(true);
    // The heuristic picker never ran: no scan artifact, no candidates list.
    expect(fs.existsSync(path.join(runDir, "scan.json"))).toBe(false);
    expect(fs.existsSync(path.join(runDir, "candidates.json"))).toBe(false);
    // The two skipped steps are recorded honestly, not left pending.
    expect(final.steps.scan.status).toBe("done");
    expect(final.steps.shortlist.status).toBe("done");
    expect(final.steps.scan.detail ?? "").toContain("the model picks from the transcript");
    expect(final.steps.shortlist.detail ?? "").toContain("the model picks from the transcript");
    expect(final.step).toBe("shortlist");
    expect(final.report?.summary).toContain("ready for the model to pick");
  });

  it("keeps today's script pipeline when no model is connected", async () => {
    const root = configDir();
    const store = new HighlightsJobStore({ root, now: () => 1_000 });
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => 1_000,
      pickingDecision: () => ({ mode: "script", reason: "no-model-connected" }),
    });

    const final = await runner.startRun("/tmp/rec.mp4");
    const runDir = store.dirOf(final.runId);
    expect(fs.existsSync(path.join(runDir, "scan.json"))).toBe(true);
    expect(fs.existsSync(path.join(runDir, "candidates.json"))).toBe(true);
    expect(final.steps.scan.detail).toBeUndefined();
    expect(final.steps.shortlist.detail).toBeUndefined();
    expect(final.report?.summary).toContain("The run finished");
  });
});

describe("#938 the 30–90 second guide", () => {
  const transcript: ShortlistSegment[] = [
    { start: 10, end: 30, text: "a short moment", words: [] },
    { start: 100, end: 250, text: "a long moment", words: [] },
  ];

  it("states 30–90 seconds as a weighted guide, not a hard limit", () => {
    const prompt = buildSpanPrompt({ timelineText: "timeline" });
    expect(prompt.user).toContain("Aim for 30 to 90 seconds");
    expect(prompt.user).toContain("weighted guide, not a hard limit");
  });

  it("accepts a <30s and a >90s span unchanged apart from sentence snapping", () => {
    const checked = parseSpanReply(JSON.stringify({
      spans: [
        { startSec: 12, endSec: 28, reason: "a quick beat" },
        { startSec: 105, endSec: 240, reason: "a long story" },
      ],
    }), 400, 10);

    expect(checked.issues).toEqual([]);
    expect(checked.picks.map((pick) => [pick.startSec, pick.endSec])).toEqual([[12, 28], [105, 240]]);

    const snapped = checked.picks.map((pick) => snapSpanToSentences(pick.startSec, pick.endSec, transcript, 400));
    expect(snapped).toEqual([
      { startSec: 10, endSec: 30 },
      { startSec: 100, endSec: 250 },
    ]);
  });
});

describe("#938 the agent span door", () => {
  function agentHarness(): { service: HighlightsService; runId: string; runDir: string } {
    const dir = configDir();
    const runId = "run-938-agent";
    const runDir = path.join(dir, "highlights", "runs", runId);
    fs.mkdirSync(runDir, { recursive: true });
    const manifest: JobManifest = {
      version: 3,
      runId,
      sources: [{ key: "s1", source: { kind: "file", path: "/recordings/stream.mp4", startMs: 0 } }],
      createdAt: 1_000,
      updatedAt: 2_000,
      step: "transcribe",
      steps: { ...emptySteps(), source: { status: "done" }, transcribe: { status: "done" } },
      heartbeat: 2_000,
      report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
    };
    fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
    fs.writeFileSync(path.join(runDir, "probe.json"), JSON.stringify({ durationMs: 400_000 }));
    fs.writeFileSync(path.join(runDir, "transcript.json"), JSON.stringify({
      segments: [
        { start: 10, end: 30, text: "a short moment", words: [] },
        { start: 100, end: 250, text: "a long moment", words: [] },
      ],
    }));
    const service = new HighlightsService({
      configDir: dir,
      settings: () => ({ ...defaultHighlights(), selectionBrain: "agent", titlingBrain: "agent" }),
      connections: { list: () => [], resolve: () => null },
      media: fakeMedia(),
      whisper: fakeWhisper(),
      now: () => 4_000,
    });
    services.push(service);
    return { service, runId, runDir };
  }

  it("shapes spans in the planner without a 30–90 length rule", () => {
    const planned = planMcpCall("highlights_proposal_submit", {
      runId: "run-938-agent",
      step: "selection",
      spans: [
        { startSec: 12, endSec: 28, reason: "a quick beat" },
        { startSec: 105, endSec: 240, reason: "a long story" },
      ],
    });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(planned.call).toMatchObject({
      tool: "highlights_proposal_submit",
      step: "selection",
      spans: [
        { startSec: 12, endSec: 28, reason: "a quick beat" },
        { startSec: 105, endSec: 240, reason: "a long story" },
      ],
    });
  });

  it("lands an agent's short and long spans through the same validation and snapping", async () => {
    const h = agentHarness();
    // Park the run for the agent, as the in-app step does.
    const parked = await h.service.proposeSelection(h.runId);
    expect("parked" in parked).toBe(true);

    const landed = await h.service.submitProposal(h.runId, "selection", {
      spans: [
        { startSec: 12, endSec: 28, reason: "a quick beat" },
        { startSec: 105, endSec: 240, reason: "a long story" },
      ],
    }, { kind: "agent", label: "Cursor" });
    if ("parked" in landed) throw new Error("expected the agent's spans to land");
    if (!("proposal" in landed)) throw new Error("expected a landed selection proposal");

    expect(landed.selection.picks).toEqual([
      { startSec: 10, endSec: 30 },
      { startSec: 100, endSec: 250 },
    ]);
    expect(landed.proposal.selection?.agent).toBe(true);
    expect(landed.proposal.selection?.picks.map((pick) => pick.reason)).toEqual(["a quick beat", "a long story"]);
  });
});

describe("#938 the failure path", () => {
  function writeLlmRun(dir: string): { runId: string; runDir: string } {
    const runId = "run-938";
    const runDir = path.join(dir, "highlights", "runs", runId);
    fs.mkdirSync(runDir, { recursive: true });
    const manifest: JobManifest = {
      version: 3,
      runId,
      sources: [{ key: "s1", source: { kind: "file", path: "/recordings/stream.mp4", startMs: 0 } }],
      createdAt: 1_000,
      updatedAt: 2_000,
      step: "transcribe",
      steps: { ...emptySteps(), source: { status: "done" }, transcribe: { status: "done" } },
      heartbeat: 2_000,
      report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
    };
    fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
    fs.writeFileSync(path.join(runDir, "probe.json"), JSON.stringify({ durationMs: 400_000 }));
    fs.writeFileSync(path.join(runDir, "transcript.json"), JSON.stringify({
      segments: [
        { start: 10, end: 30, text: "a short moment", words: [] },
        { start: 100, end: 250, text: "a long moment", words: [] },
      ],
    }));
    return { runId, runDir };
  }

  function harness(): { service: HighlightsService; runId: string; runDir: string; calls: number } {
    const dir = configDir();
    const { runId, runDir } = writeLlmRun(dir);
    const state = { calls: 0 };
    const service = new HighlightsService({
      configDir: dir,
      settings: modelSettings,
      connections: connectionsFor(connection()),
      media: fakeMedia(),
      whisper: fakeWhisper(),
      fetchCompletion: async () => {
        state.calls += 1;
        return timeout();
      },
      now: () => 4_000,
    });
    services.push(service);
    return {
      service,
      runId,
      runDir,
      get calls() {
        return state.calls;
      },
    };
  }

  it("stops loudly on a model failure and never runs the script picker", async () => {
    const h = harness();
    await expect(h.service.proposeSelection(h.runId)).rejects.toThrow(/did not answer in time/);
    expect(h.calls).toBe(1);
    expect(fs.existsSync(path.join(h.runDir, "selection.json"))).toBe(false);
    // No candidate work happened: the script picker did not run behind the failure.
    expect(fs.existsSync(path.join(h.runDir, "candidates.json"))).toBe(false);
    expect(fs.existsSync(path.join(h.runDir, "scan.json"))).toBe(false);
  });

  it("runs the script picker only on the user's explicit fallback action", async () => {
    const h = harness();
    await expect(h.service.proposeSelection(h.runId)).rejects.toThrow(/did not answer in time/);

    const view = await h.service.runScriptPicker(h.runId);
    expect(view.scriptFallback).toBe(true);
    expect(view.status).toBe("success");
    const manifest = JSON.parse(fs.readFileSync(path.join(h.runDir, "job.json"), "utf8")) as JobManifest;
    expect(manifest.scriptFallback).toBe(true);
    expect(manifest.steps.shortlist.status).toBe("done");
    expect(fs.existsSync(path.join(h.runDir, "candidates.json"))).toBe(true);
  });
});
