import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HEARTBEAT_STALE_MS, parseManifest } from "../src/main/highlights/job-store";
import { ObjectHighlightsJobStore } from "../src/main/highlights/job-store-object";
import { InMemoryObjectStoreClient } from "../src/main/highlights/object-store";
import type { JobManifest, RunReport } from "../src/shared/highlights";

const PREFIX = "tenants/tenant-1";
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-object-job-store-"));
  dirs.push(dir);
  return dir;
}

function manifestKey(runId: string): string {
  return `${PREFIX}/jobs/${runId}/job.json`;
}

function runPrefix(runId: string): string {
  return `${PREFIX}/jobs/${runId}/`;
}

/** A store over an in-memory client. `now` reads the mutable clock the tests keep. */
function rig(options: { client?: InMemoryObjectStoreClient; clock?: { now: number } } = {}): {
  client: InMemoryObjectStoreClient;
  store: ObjectHighlightsJobStore;
  scratchRoot: string;
  clock: { now: number };
} {
  const client = options.client ?? new InMemoryObjectStoreClient();
  const scratchRoot = tempDir();
  const clock = options.clock ?? { now: 1_000 };
  // A trailing slash on the prefix is normalized away; pass one to prove it.
  const store = new ObjectHighlightsJobStore({ client, prefix: `${PREFIX}/`, scratchRoot, now: () => clock.now });
  return { client, store, scratchRoot, clock };
}

const FILE_SOURCE = { kind: "file" as const, path: "/tmp/rec.mp4", startMs: 500 };

describe("object-backed highlights job store", () => {
  it("creates a run and reads the created manifest back", async () => {
    const { store, client } = rig();
    const created = await store.createRun(FILE_SOURCE);

    expect(created.version).toBe(3);
    expect(created.sources).toEqual([{ key: "s1", source: FILE_SOURCE }]);
    for (const record of Object.values(created.steps)) expect(record.status).toBe("pending");
    expect(created.report).toBeUndefined();

    const read = await store.read(created.runId);
    expect(read).toEqual(created);
    expect(await client.getObject(manifestKey(created.runId))).not.toBeNull();
  });

  it("writes and reads an updated manifest", async () => {
    const { store } = rig();
    const created = await store.createRun(FILE_SOURCE);
    const updated: JobManifest = { ...created, step: "scan", heartbeat: 2_000 };
    await store.write(updated);

    const read = await store.read(created.runId);
    expect(read?.step).toBe("scan");
    expect(read?.heartbeat).toBe(2_000);
    expect(read?.updatedAt).toBe(1_000);
  });

  it("refuses an empty source list with the filesystem store's sentence", async () => {
    const { store } = rig();
    await expect(store.createRunFromSources([])).rejects.toThrow("Choose at least one stream to compile.");
  });

  it("keeps the keyed source order createRunFromSources builds", async () => {
    const { store } = rig();
    const vod = {
      kind: "twitch-vod" as const,
      vodId: "vod-1",
      broadcasterId: "broadcaster-1",
      sessionStartedAtMs: 1,
      vodCreatedAtMs: 2,
      vodDurationSec: 3,
      mutedSegments: null,
    };
    const created = await store.createRunFromSources([FILE_SOURCE, vod]);
    expect(created.sources.map((runSource) => runSource.key)).toEqual(["s1", "s2"]);
    expect((await store.read(created.runId))?.sources).toEqual([
      { key: "s1", source: FILE_SOURCE },
      { key: "s2", source: vod },
    ]);
  });

  it("tombstones a run: a later write no-ops and a read answers null", async () => {
    const { store, client } = rig();
    const created = await store.createRun(FILE_SOURCE);
    store.tombstone(created.runId);

    await store.write({ ...created, step: "scan", heartbeat: 9_000 });

    expect(await store.read(created.runId)).toBeNull();
    const stored = parseManifest((await client.getObject(manifestKey(created.runId)))!.toString("utf8"));
    expect(stored?.step).toBe("source");
    expect(store.isTombstoned(created.runId)).toBe(true);
  });

  it("persists a tombstone for a later store instance", async () => {
    const client = new InMemoryObjectStoreClient();
    const first = rig({ client });
    const created = await first.store.createRun(FILE_SOURCE);
    first.store.tombstone(created.runId);
    // The tombstone write is fire-and-forget; let its queue settle.
    await new Promise((resolve) => setTimeout(resolve, 0));

    const second = rig({ client });
    expect(await second.store.read(created.runId)).toBeNull();
    expect(second.store.isTombstoned(created.runId)).toBe(true);
  });

  it("discards a run: the manifest and its other objects go, the tombstone stays, and the scratch dir is removed", async () => {
    const { store, client } = rig();
    const created = await store.createRun(FILE_SOURCE);
    fs.mkdirSync(store.dirOf(created.runId), { recursive: true });
    fs.writeFileSync(path.join(store.dirOf(created.runId), "audio.wav"), "fake");
    await client.putObject(`${runPrefix(created.runId)}extra.bin`, Buffer.from("x"));

    await store.discardRun(created.runId);

    expect(await client.getObject(manifestKey(created.runId))).toBeNull();
    expect(await client.getObject(`${runPrefix(created.runId)}extra.bin`)).toBeNull();
    expect(store.isTombstoned(created.runId)).toBe(true);
    expect((await client.getObject(`${PREFIX}/discarded-runs.json`))!.toString("utf8")).toContain(created.runId);
    expect(fs.existsSync(store.dirOf(created.runId))).toBe(false);
    expect((await store.listRuns()).runs).toEqual([]);
  });

  it("lists runs newest first and reports a corrupt manifest object as skipped", async () => {
    const clock = { now: 1_000 };
    const { store, client } = rig({ clock });
    const older = await store.createRun({ ...FILE_SOURCE, path: "/tmp/older.mp4" });
    clock.now = 2_000;
    const newer = await store.createRun({ ...FILE_SOURCE, path: "/tmp/newer.mp4" });
    await client.putObject(`${PREFIX}/jobs/bad-run/job.json`, Buffer.from("{ corrupted"));

    const { runs, skipped } = await store.listRuns();
    expect(runs.map((run) => run.runId)).toEqual([newer.runId, older.runId]);
    expect(runs.map((run) => run.sourcePath)).toEqual(["/tmp/newer.mp4", "/tmp/older.mp4"]);
    expect(skipped).toEqual(["bad-run"]);
  });
});

describe("object-backed job store reconcile", () => {
  const NOW = 100_000;

  it("marks a stale non-terminal run interrupted with the filesystem store's report shape", async () => {
    const clock = { now: NOW };
    const { store } = rig({ clock });
    const stale = await store.createRun(FILE_SOURCE);
    const heartbeat = NOW - HEARTBEAT_STALE_MS - 1;
    await store.write({
      ...stale,
      step: "transcribe",
      heartbeat,
      steps: { ...stale.steps, transcribe: { status: "running", startedAt: 1 } },
    });

    expect(await store.reconcileInterruptedRuns()).toBe(1);

    const read = await store.read(stale.runId);
    expect(read?.report).toEqual({
      status: "interrupted",
      summary: "This run was interrupted before it finished.",
      artifacts: {},
      finishedAt: NOW,
      failedStep: "transcribe",
      reason: "The app stopped while the transcribe step was running.",
      lastHeartbeat: heartbeat,
    });
    // The in-flight step stays `running` on purpose, so a retry can recognise it.
    expect(read?.steps.transcribe.status).toBe("running");
  });

  it("leaves a fresh-heartbeat run untouched", async () => {
    const clock = { now: NOW };
    const { store } = rig({ clock });
    const fresh = await store.createRun(FILE_SOURCE);
    await store.write({ ...fresh, step: "transcribe", heartbeat: NOW - 5_000 });

    expect(await store.reconcileInterruptedRuns()).toBe(0);
    expect((await store.read(fresh.runId))?.report).toBeUndefined();
  });

  it("reconciles regardless of heartbeat when forced", async () => {
    const clock = { now: NOW };
    const { store } = rig({ clock });
    const recent = await store.createRun(FILE_SOURCE);
    await store.write({ ...recent, step: "transcribe", heartbeat: NOW - 5_000 });

    expect(await store.reconcileInterruptedRuns({ force: true })).toBe(1);
    expect((await store.read(recent.runId))?.report?.status).toBe("interrupted");
  });

  it("settles a running step under a finished report", async () => {
    const clock = { now: NOW };
    const { store } = rig({ clock });
    const report: RunReport = { status: "success", summary: "done", artifacts: {}, finishedAt: NOW - 1_000 };
    const base = await store.createRun(FILE_SOURCE);
    await store.write({
      ...base,
      step: "render",
      heartbeat: NOW - HEARTBEAT_STALE_MS - 1,
      report,
      steps: { ...base.steps, render: { status: "running", startedAt: 95_000 } },
    });

    expect(await store.reconcileInterruptedRuns()).toBe(1);
    const read = await store.read(base.runId);
    expect(read?.report).toEqual(report);
    expect(read?.steps.render).toEqual({
      status: "failed",
      startedAt: 95_000,
      endedAt: NOW,
      detail: "The app stopped while this step was running.",
    });
  });

  it("does not clobber a run that completed between the snapshot and the reconcile write-back", async () => {
    class LandingClient extends InMemoryObjectStoreClient {
      onGet?: (key: string, current: Buffer) => Promise<void>;
      override async getObject(key: string): Promise<Buffer | null> {
        const current = await super.getObject(key);
        if (current && this.onGet) await this.onGet(key, current);
        return current;
      }
    }

    const clock = { now: NOW };
    const client = new LandingClient();
    const { store } = rig({ client, clock });
    const created = await store.createRun(FILE_SOURCE);
    const snapshot: JobManifest = { ...created, step: "transcribe", heartbeat: NOW - HEARTBEAT_STALE_MS - 1 };
    await store.write(snapshot);

    const completed: JobManifest = {
      ...snapshot,
      heartbeat: snapshot.heartbeat + 1,
      report: { status: "success", summary: "finished while reconciling", artifacts: {}, finishedAt: NOW },
    };
    let armed = true;
    client.onGet = async (key) => {
      if (!armed || key !== manifestKey(created.runId)) return;
      armed = false;
      // The completion lands between reconcile's snapshot read and its
      // write-if-unchanged re-read.
      await client.putObject(key, Buffer.from(JSON.stringify(completed)));
    };

    expect(await store.reconcileInterruptedRuns()).toBe(0);

    const read = await store.read(created.runId);
    expect(read?.report?.status).toBe("success");
    expect(read?.report?.summary).toBe("finished while reconciling");
    expect(read?.heartbeat).toBe(snapshot.heartbeat + 1);
  });
});
