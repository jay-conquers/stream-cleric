import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { flushDurableWrites, setDurablePerformer, writeAtomically } from "../src/shared/durable-write";
import {
  defaultHighlights,
  type HighlightsSettings,
} from "../src/shared/highlights";
import { HIGHLIGHTS_PROPOSAL_FILE } from "../src/shared/highlights-proposal";
import { candidateIdFor } from "../src/main/highlights/candidate-id";
import { emptySteps } from "../src/main/highlights/job-store";
import {
  proposalPath,
  readProposal,
  writeSelectionProposal,
  writeTitlingProposal,
} from "../src/main/highlights/proposal";
import { HighlightsService } from "../src/main/highlights/service";
import type { HighlightsConnection, HighlightsConnections } from "../src/main/highlights/connections";
import type { ShortlistCandidate } from "../src/shared/highlights-shortlist";
import { tempDir } from "./helpers/tmp";

/**
 * #583: two legitimate writers target one run's `proposal.json` — the app's
 * pipeline (a model reply landing selection or titling) and an agent's
 * submit/revise. The durable-write lane orders the bytes, but a writer that
 * reads the file before another writer's bytes land can write a whole record
 * worked out from the stale file. These tests put the two writers at the same
 * instant and check that neither writer's half is lost.
 */

const RUN = "run-1";
const TOKEN_LABEL = "Cursor";
const ENDPOINT = "https://example.test/v1/chat/completions";
const SOURCE_PATH = "/Users/alice/Recordings/stream.mp4";
const AGENT_AUTHOR = { kind: "agent", label: TOKEN_LABEL } as const;

const dirs: string[] = [];

afterEach(async () => {
  await flushDurableWrites();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function candidate(index: number): ShortlistCandidate {
  const startSec = 10 + index * 100;
  return { startSec, endSec: startSec + 30, score: 0.5, reasons: { loudness: 1, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] };
}

function connection(over: Partial<HighlightsConnection> = {}): HighlightsConnection {
  return { id: "meta", label: "meta", model: "profile-model", endpoint: ENDPOINT, apiKey: "fake-key-for-tests-0000", hasKey: true, ...over };
}

interface Harness {
  runDir: string;
  service: HighlightsService;
  id(index: number): string;
}

function harness(settings: Partial<HighlightsSettings>): Harness {
  const configDir = tempDir("cleric-proposal-contention-");
  dirs.push(configDir);
  const runDir = path.join(configDir, "highlights", "runs", RUN);
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify({
    version: 1,
    runId: RUN,
    sourcePath: SOURCE_PATH,
    sourceStartMs: 0,
    createdAt: 1_000,
    updatedAt: 2_000,
    step: "shortlist",
    steps: { ...emptySteps(), shortlist: { status: "done" } },
    heartbeat: 2_000,
    report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
  }));
  fs.writeFileSync(path.join(runDir, "transcript.json"), JSON.stringify({ segments: [] }));
  fs.writeFileSync(path.join(runDir, "candidates.json"), JSON.stringify({ candidates: [candidate(0), candidate(1), candidate(2)] }));

  const resolved: HighlightsSettings = { ...defaultHighlights(), ...settings };
  const connections: HighlightsConnection[] = [connection()];
  const ask: HighlightsConnections = {
    list: () => connections.map(({ id, label, model, apiKey }) => ({ id, label, model, hasKey: apiKey.trim() !== "" })),
    resolve: (id) => {
      const wanted = id.trim();
      return (wanted ? connections.find((item) => item.id === wanted) : undefined) ?? connections[0] ?? null;
    },
  };
  const service = new HighlightsService({
    configDir,
    settings: () => resolved,
    connections: ask,
    fetchCompletion: async () => ({
      status: 200,
      json: {
        choices: [{
          message: {
            content: JSON.stringify({
              titles: ["The run"],
              reelThumbnailLines: ["Best moments"],
              vodThumbnailLines: ["The whole story"],
            }),
          },
        }],
      },
      timedOut: false,
    }),
    now: () => 5_000,
  });
  return {
    runDir,
    service,
    id: (index) => candidateIdFor(RUN, candidate(index)),
  };
}

/**
 * Hold every proposal write open long enough for the other writer to reach
 * its read. On the unfixed writers both reads see the same old file and one
 * half is lost; on a serialized read-modify-write the second writer's read
 * waits for the first write, so both halves land.
 */
function holdProposalWrites(ms = 40): void {
  setDurablePerformer(async (request) => {
    if (request.file.endsWith(HIGHLIGHTS_PROPOSAL_FILE)) await new Promise<void>((resolve) => setTimeout(resolve, ms));
    await writeAtomically(request.file, request.data);
  });
}

function titlingArgs(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { runId: RUN, step: "titling", titles: ["The run"], reelThumbnailLines: ["Best moments"], vodThumbnailLines: ["The whole story"], ...over };
}

describe("proposal.json two-writer contention (#583)", () => {
  it("keeps both halves when an agent submits selection while the pipeline lands titles", async () => {
    const h = harness({ selectionBrain: "agent", titlingBrain: "model" });
    // A selection exists so the titling step has something to draft from; it
    // is not the proposal this test races.
    await h.service.saveSelection(RUN, [{ startSec: 250, endSec: 280 }]);
    await h.service.proposeSelection(RUN);
    holdProposalWrites();

    await Promise.all([
      h.service.submitProposal(RUN, "selection", { candidateIds: [h.id(0)] }, AGENT_AUTHOR),
      h.service.draftTitles(RUN),
    ]);

    const proposal = h.service.readProposal(RUN);
    expect(proposal.selection).toMatchObject({
      agent: true,
      connectionLabel: TOKEN_LABEL,
      picks: [{ startSec: 10, endSec: 40, reason: "" }],
    });
    expect(proposal.titling).toMatchObject({
      connectionLabel: "meta",
      model: "profile-model",
      titles: ["The run"],
      reelThumbnailLines: ["Best moments"],
      vodThumbnailLines: ["The whole story"],
    });
  });

  it("keeps both halves when an agent submits selection while revising titles", async () => {
    const h = harness({ selectionBrain: "agent", titlingBrain: "agent" });
    await h.service.saveSelection(RUN, [{ startSec: 10, endSec: 40 }]);
    // Land both agent-authored halves, then leave selection parked so a second
    // submission can race a revision of the titling half.
    await h.service.proposeSelection(RUN);
    await h.service.submitProposal(RUN, "selection", { candidateIds: [h.id(0)] }, AGENT_AUTHOR);
    await h.service.draftTitles(RUN);
    await h.service.submitProposal(RUN, "titling", titlingArgs(), AGENT_AUTHOR);
    await h.service.proposeSelection(RUN);
    holdProposalWrites();

    await Promise.all([
      h.service.submitProposal(RUN, "selection", { candidateIds: [h.id(1)] }, AGENT_AUTHOR),
      h.service.reviseProposal(RUN, "titling", titlingArgs({ titles: ["The run, revised"] }), AGENT_AUTHOR),
    ]);

    const proposal = h.service.readProposal(RUN);
    expect(proposal.selection).toMatchObject({
      agent: true,
      connectionLabel: TOKEN_LABEL,
      picks: [{ startSec: 110, endSec: 140, reason: "" }],
    });
    expect(proposal.titling).toMatchObject({
      agent: true,
      connectionLabel: TOKEN_LABEL,
      titles: ["The run, revised"],
    });
  });

  it("serializes the read-modify-write in the storage writers themselves", async () => {
    const dir = tempDir("cleric-proposal-storage-contention-");
    dirs.push(dir);
    const observed: unknown[] = [];
    setDurablePerformer(async (request) => {
      if (request.file.endsWith(HIGHLIGHTS_PROPOSAL_FILE)) {
        const before = fs.existsSync(request.file) ? JSON.parse(fs.readFileSync(request.file, "utf8")) : null;
        observed.push(before);
      }
      await writeAtomically(request.file, request.data);
      if (request.file.endsWith(HIGHLIGHTS_PROPOSAL_FILE)) {
        observed.push(JSON.parse(fs.readFileSync(request.file, "utf8")));
      }
    });

    await Promise.all([
      writeSelectionProposal(dir, {
        connectionLabel: TOKEN_LABEL,
        model: "agent",
        agent: true,
        picks: [{ startSec: 10, endSec: 40, reason: "" }],
      }, 1),
      writeTitlingProposal(dir, {
        connectionLabel: "meta",
        model: "profile-model",
        titles: ["The run"],
        reelThumbnailLines: ["Best moments"],
        vodThumbnailLines: ["The whole story"],
      }, 2),
    ]);

    const proposal = readProposal(dir);
    expect(proposal.selection).toMatchObject({ agent: true, picks: [{ startSec: 10, endSec: 40 }] });
    expect(proposal.titling).toMatchObject({ titles: ["The run"] });
    // Every state the writer exposed to a reader was a valid proposal (or no file yet).
    expect(observed.some((row) => row === null)).toBe(true);
    expect(JSON.parse(fs.readFileSync(proposalPath(dir), "utf8"))).toEqual(proposal);
  });
});
