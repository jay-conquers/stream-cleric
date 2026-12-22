import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { registerHighlightsIpc } from "../src/main/ipc/highlights";
import type { WindowIpc } from "../src/main/ipc/types";
import { emptySteps } from "../src/main/highlights/job-store";
import { defaultHighlights, type JobManifest } from "../src/shared/highlights";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-highlights-ipc-"));
  dirs.push(dir);
  return dir;
}

function harness() {
  const configDir = tempDir();
  const runId = "run-1";
  const runDir = path.join(configDir, "highlights", "runs", runId);
  fs.mkdirSync(runDir, { recursive: true });
  const manifest: JobManifest = {
    version: 1,
    runId,
    sourcePath: "/recordings/stream.mp4",
    sourceStartMs: 0,
    createdAt: 1_000,
    updatedAt: 2_000,
    step: "shortlist",
    steps: { ...emptySteps(), shortlist: { status: "done" } },
    heartbeat: 2_000,
    report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
  };
  fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));

  const handlers = new Map<string, Handler>();
  const deps = {
    ipc: {
      handle: (channel: string, fn: Handler) => handlers.set(channel, fn),
      on: () => undefined,
    },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    shell: {},
    runtime: {
      settings: {
        file: path.join(configDir, "settings.json"),
        load: () => ({ highlights: defaultHighlights() }),
      },
      log: { warn: () => undefined },
    },
    requireUpdates: () => {
      throw new Error("no updates in this harness");
    },
  } as unknown as WindowIpc;
  registerHighlightsIpc(deps);
  const handler = (channel: string): Handler => {
    const found = handlers.get(channel);
    if (!found) throw new Error(`handler missing: ${channel}`);
    return found;
  };
  return { configDir, runId, runDir, handler };
}

describe("highlights selection IPC", () => {
  it("round-trips the ordered picks through selection.json with the versioned shape", async () => {
    const { runId, runDir, handler } = harness();
    const saved = await handler("app:highlights-selection-set")({}, runId, {
      picks: [{ startSec: 12.3456, endSec: 40 }, { startSec: 70, endSec: 100 }],
    }) as { version: number; picks: { startSec: number; endSec: number }[]; updatedAt: number };

    expect(saved.version).toBe(1);
    expect(saved.picks).toEqual([{ startSec: 12.346, endSec: 40 }, { startSec: 70, endSec: 100 }]);
    expect(typeof saved.updatedAt).toBe("number");

    const file = JSON.parse(fs.readFileSync(path.join(runDir, "selection.json"), "utf8")) as Record<string, unknown>;
    expect(file).toEqual({
      version: 1,
      picks: [{ startSec: 12.346, endSec: 40 }, { startSec: 70, endSec: 100 }],
      updatedAt: saved.updatedAt,
    });

    await expect(handler("app:highlights-selection-get")({}, runId)).resolves.toEqual(saved);
  });

  it("starts an older run at no picks and refuses a bad range without writing", async () => {
    const { runId, runDir, handler } = harness();
    await expect(handler("app:highlights-selection-get")({}, runId)).resolves.toEqual({ version: 1, picks: [], updatedAt: 0 });
    await expect(handler("app:highlights-selection-set")({}, runId, { picks: [{ startSec: 40, endSec: 40 }] })).rejects.toThrow(/valid start and end/);
    expect(fs.existsSync(path.join(runDir, "selection.json"))).toBe(false);
  });

  it("refuses an unknown run for both reads and writes", async () => {
    const { handler } = harness();
    await expect(handler("app:highlights-selection-get")({}, "missing")).rejects.toThrow("That run could not be found.");
    await expect(handler("app:highlights-selection-set")({}, "missing", { picks: [] })).rejects.toThrow("That run could not be found.");
  });
});
