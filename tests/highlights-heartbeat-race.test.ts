import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsJobStore, manifestPath } from "../src/main/highlights/job-store";
import { HighlightsRunner } from "../src/main/highlights/runner";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import { defaultHighlights, type JobSource } from "../src/shared/highlights";
import { flushDurableWrites, setDurablePerformer, writeAtomically, type DiskOps, type FileOpener } from "../src/shared/durable-write";

const BASE = Date.parse("2026-12-25T12:00:00Z");
const FILE_SOURCE: JobSource = { kind: "file", path: "/tmp/source.mp4", startMs: 0 };

const dirs: string[] = [];
afterEach(() => {
  setDurablePerformer(null);
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-heartbeat-"));
  dirs.push(dir);
  return dir;
}

async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function diskOps(removeDirAfterRename?: string): DiskOps {
  return {
    mkdir: async (dir) => {
      await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    },
    open: async (file, flags, mode): Promise<FileOpener> => {
      const handle = await fs.promises.open(file, flags, mode);
      return {
        write: (data, offset) => handle.write(data, offset),
        sync: () => handle.sync(),
        close: () => handle.close(),
      };
    },
    chmod: (file, mode) => fs.promises.chmod(file, mode),
    rename: async (from, to) => {
      await fs.promises.rename(from, to);
      if (removeDirAfterRename) fs.rmSync(removeDirAfterRename, { recursive: true, force: true });
    },
  };
}

function fakeMedia(): MediaRunner {
  return {
    probe: async () => ({
      ok: true as const,
      info: { durationMs: 40_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true },
    }),
    run: async () => ({ ok: true as const, code: 0, stdout: "", stderr: "" }),
  } as unknown as MediaRunner;
}

function fakeWhisper(): WhisperHelper {
  return {
    transcribe: async () => ({
      ok: true as const,
      segments: [{ start: 0, end: 1, text: "hello", words: [{ start: 0, end: 1, word: "hello" }] }],
    }),
  } as unknown as WhisperHelper;
}

describe("run manifest writes against a deleted run directory", () => {
  it("resolves benignly when the run directory is deleted between rename and chmod", async () => {
    const configDir = tempDir();
    const root = path.join(configDir, "highlights", "runs");
    const store = new HighlightsJobStore({ root, now: () => BASE });
    const manifest = await store.createRun(FILE_SOURCE);
    const runDir = store.dirOf(manifest.runId);

    // The exact CI interleaving: the rename succeeds, the owner then removes
    // the run directory, and the final chmod of the target hits ENOENT.
    setDurablePerformer((request) => writeAtomically(request.file, request.data, diskOps(runDir)));
    try {
      await expect(store.write({ ...manifest, heartbeat: BASE + 1_000 })).resolves.toBeUndefined();
      // The global durable-write teardown must see a settled, successful lane.
      await expect(flushDurableWrites()).resolves.toBeUndefined();
    } finally {
      setDurablePerformer(null);
    }
    expect(fs.existsSync(manifestPath(root, manifest.runId))).toBe(false);
    expect(fs.existsSync(runDir)).toBe(false);
  });

  it("still surfaces an ENOENT for a run whose directory is still there", async () => {
    const configDir = tempDir();
    const root = path.join(configDir, "highlights", "runs");
    const store = new HighlightsJobStore({ root, now: () => BASE });
    const manifest = await store.createRun(FILE_SOURCE);

    setDurablePerformer(async () => {
      const err = new Error("ENOENT: no such file or directory") as NodeJS.ErrnoException;
      err.code = "ENOENT";
      throw err;
    });
    try {
      await expect(store.write({ ...manifest, heartbeat: BASE + 1_000 })).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      setDurablePerformer(null);
    }
    expect(fs.existsSync(store.dirOf(manifest.runId))).toBe(true);
  });
});

describe("heartbeat quiescence", () => {
  it("stopHeartbeat waits for an in-flight heartbeat write", async () => {
    const root = tempDir();
    const store = new HighlightsJobStore({ root, now: () => BASE });
    const manifest = await store.createRun(FILE_SOURCE);

    let clock = BASE;
    const ticks: Array<() => void> = [];
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => clock,
      schedule: (_ms, fn) => {
        ticks.push(fn);
        return () => undefined;
      },
    });

    let started = false;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    setDurablePerformer(async (request) => {
      const row = JSON.parse(request.data.toString()) as { heartbeat?: number };
      if (row.heartbeat === BASE + 10_000) {
        started = true;
        await gate;
      }
      await writeAtomically(request.file, request.data);
    });

    try {
      const arm = (runner as unknown as { armHeartbeat: (runId: string) => () => Promise<void> }).armHeartbeat.bind(runner);
      const stop = arm(manifest.runId);
      clock = BASE + 10_000;
      ticks[0]?.();
      await waitFor(() => started);

      let settled = false;
      const stopping = Promise.resolve(stop()).finally(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(settled).toBe(false);

      release();
      await stopping;
      expect(settled).toBe(true);
    } finally {
      release();
      setDurablePerformer(null);
    }
  });
});
