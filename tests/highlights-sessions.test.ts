import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  matchVod,
  SessionStore,
  SESSION_RETENTION_COUNT,
  SESSION_RETENTION_MS,
  VOD_MISSING_REASON,
  type SessionRow,
} from "../src/main/highlights/sessions";
import { HighlightsService, type VideosProvider } from "../src/main/highlights/service";
import { defaultHighlights } from "../src/shared/highlights";
import type { HighlightSignals } from "../src/shared/highlights-signals";
import type { ArchivedVideo } from "../src/main/twitch/helix";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sessions-"));
  dirs.push(dir);
  return dir;
}

function signals(startedAtMs: number, buckets: number[], events: HighlightSignals["events"] = []): HighlightSignals {
  return { version: 1, startedAtMs, buckets, events };
}

const BASE = Date.parse("2026-12-25T12:00:00.000Z");

function vod(patch: Partial<ArchivedVideo> = {}): ArchivedVideo {
  return {
    id: "vod-1",
    streamId: null,
    title: "Past Broadcast",
    createdAt: new Date(BASE).toISOString(),
    publishedAt: new Date(BASE + 3600_000).toISOString(),
    durationSec: 3600,
    mutedSegments: null,
    ...patch,
  };
}

const MIN = 60_000;
const HOUR = 3600_000;

describe("VOD matcher", () => {
  it("binds a session fully contained by the VOD window", () => {
    const match = matchVod(
      { startedAtMs: BASE + 5 * MIN, endedAtMs: BASE + 50 * MIN },
      [vod({ id: "v1" })],
    );
    expect(match).toMatchObject({ kind: "bound", vodId: "v1", vodDurationSec: 3600, title: "Past Broadcast" });
  });

  it("omits the title when the VOD carries none", () => {
    const match = matchVod(
      { startedAtMs: BASE + 5 * MIN, endedAtMs: BASE + 50 * MIN },
      [vod({ id: "v1", title: "" })],
    );
    expect(match).toMatchObject({ kind: "bound", vodId: "v1" });
    expect(match).not.toHaveProperty("title");
  });

  it("binds a session that starts mid-stream (app restart)", () => {
    const match = matchVod(
      { startedAtMs: BASE + 30 * MIN, endedAtMs: BASE + HOUR },
      [vod({ id: "v1" })],
    );
    expect(match).toMatchObject({ kind: "bound", vodId: "v1" });
  });

  it("binds two app-restart sessions to the same VOD (many-to-one)", () => {
    const v = [vod({ id: "v1" })];
    const first = matchVod({ startedAtMs: BASE, endedAtMs: BASE + 40 * MIN }, v);
    const second = matchVod({ startedAtMs: BASE + 40 * MIN, endedAtMs: BASE + HOUR }, v);
    expect(first).toMatchObject({ kind: "bound", vodId: "v1" });
    expect(second).toMatchObject({ kind: "bound", vodId: "v1" });
  });

  it("does not bind a session that overlaps less than 80% of its own length", () => {
    const v = [vod({ id: "v1", durationSec: 3600 })];
    const match = matchVod({ startedAtMs: BASE, endedAtMs: BASE + 2 * HOUR }, v);
    expect(match).toMatchObject({ kind: "vod-missing", reason: VOD_MISSING_REASON });
  });

  it("returns vod-missing for zero matches with the honest reason", () => {
    const match = matchVod({ startedAtMs: BASE, endedAtMs: BASE + 10 * MIN }, []);
    expect(match).toEqual({ kind: "vod-missing", reason: VOD_MISSING_REASON });
  });

  it("returns ambiguous with the candidate list for multiple matches", () => {
    const v = [
      vod({ id: "v1", createdAt: new Date(BASE).toISOString() }),
      vod({ id: "v2", createdAt: new Date(BASE + 2 * MIN).toISOString(), durationSec: 3660 }),
    ];
    const match = matchVod({ startedAtMs: BASE + 5 * MIN, endedAtMs: BASE + 50 * MIN }, v);
    expect(match?.kind).toBe("ambiguous");
    if (match?.kind === "ambiguous") {
      expect(match.candidates.map((c) => c.vodId).sort()).toEqual(["v1", "v2"]);
      expect(match.candidates[0]).toHaveProperty("title");
      expect(match.candidates[0]).toHaveProperty("createdAtMs");
      expect(match.candidates[0]).toHaveProperty("durationSec");
    }
  });

  it("never binds an unpublished VOD (publishedAt null)", () => {
    const match = matchVod(
      { startedAtMs: BASE + 5 * MIN, endedAtMs: BASE + 50 * MIN },
      [vod({ id: "v1", publishedAt: null })],
    );
    expect(match).toMatchObject({ kind: "vod-missing" });
  });

  it("never binds a VOD with a null duration", () => {
    const match = matchVod(
      { startedAtMs: BASE + 5 * MIN, endedAtMs: BASE + 50 * MIN },
      [vod({ id: "v1", durationSec: null })],
    );
    expect(match).toMatchObject({ kind: "vod-missing" });
  });

  it("lets a streamId exact match win ahead of the interval test", () => {
    const v = [
      // This one does NOT interval-match (only ~44% overlap), but its streamId
      // equals the session's, and its window overlaps — an exact match binds.
      vod({ id: "exact", streamId: "stream-a", createdAt: new Date(BASE + 30 * MIN).toISOString() }),
      // This one interval-matches but has a different streamId.
      vod({ id: "interval", streamId: "stream-b" }),
    ];
    const match = matchVod(
      { startedAtMs: BASE + 5 * MIN, endedAtMs: BASE + 50 * MIN, streamId: "stream-a" },
      v,
    );
    expect(match).toMatchObject({ kind: "bound", vodId: "exact" });
  });
});

describe("session store", () => {
  it("round-trips archive, list, and read", async () => {
    const dir = tempDir();
    const store = new SessionStore({ configDir: dir, now: () => 1_000_000 });
    const row = await store.writeSession(signals(100, [1, 2, 3]), 200, { recovered: true });
    expect(row).toMatchObject({ sessionId: "100", startedAtMs: 100, endedAtMs: 200, recovered: true, binding: { kind: "unbound" } });

    const listed = store.list();
    expect(listed).toHaveLength(1);
    expect(listed[0].sessionId).toBe("100");

    expect(store.readSignals("100")?.buckets).toEqual([1, 2, 3]);
    expect(store.readSignals("missing")).toBeNull();
  });

  it("prunes to the retention count, keeping the newest", async () => {
    const dir = tempDir();
    const store = new SessionStore({ configDir: dir, now: () => 1_000_000 });
    for (let i = 0; i < SESSION_RETENTION_COUNT + 10; i += 1) {
      await store.writeSession(signals(i, [1]), i + 1);
    }
    const rows = store.list();
    expect(rows).toHaveLength(SESSION_RETENTION_COUNT);
    expect(rows[0].startedAtMs).toBe(SESSION_RETENTION_COUNT + 9);
    expect(rows[rows.length - 1].startedAtMs).toBe(10);
  });

  it("prunes sessions older than the retention window", async () => {
    const dir = tempDir();
    const now = 1_000_000;
    const store = new SessionStore({ configDir: dir, now: () => now });
    await store.writeSession(signals(now - SESSION_RETENTION_MS - 1000, [1]), now - 1000);
    await store.writeSession(signals(now, [1]), now);
    expect(store.list().map((row) => row.startedAtMs)).toEqual([now]);
  });

  it("keeps a runId row through pruning", async () => {
    const dir = tempDir();
    const sessionsDir = path.join(dir, "highlights", "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionsDir, "index.json"),
      JSON.stringify({
        version: 1,
        rows: [{ sessionId: "5", startedAtMs: 5, endedAtMs: 6, binding: { kind: "unbound" }, runId: "run-x" }],
      }),
    );
    const store = new SessionStore({ configDir: dir, now: () => 1_000_000 });
    for (let i = 0; i < SESSION_RETENTION_COUNT + 10; i += 1) {
      await store.writeSession(signals(1000 + i, [1]), 1000 + i + 1);
    }
    const rows = store.list();
    expect(rows.some((row) => row.runId === "run-x")).toBe(true);
  });

  it("saves the index before deleting a pruned session's signals file (#836b)", async () => {
    const dir = tempDir();
    const store = new SessionStore({ configDir: dir, now: () => 1_000_000 });
    // A full retention window, so the next write prunes the oldest row.
    for (let i = 0; i < SESSION_RETENTION_COUNT; i += 1) await store.writeSession(signals(i, [1]), i + 1);
    const sessionsDir = path.join(dir, "highlights", "sessions");
    const oldestSignals = path.join(sessionsDir, "0.signals.json");
    expect(fs.existsSync(oldestSignals)).toBe(true);

    // Make the index save fail without blocking the signals write: replace the
    // index file with a directory, which the atomic rename cannot overwrite.
    const indexFile = path.join(sessionsDir, "index.json");
    fs.renameSync(indexFile, `${indexFile}.bak`);
    fs.mkdirSync(indexFile);

    await store.writeSession(signals(1_000_000, [1]), 1_000_001);

    // A failed save leaves the old index pointing at the old row, so its
    // signals file must still be there.
    expect(fs.existsSync(oldestSignals)).toBe(true);
  });

  it("survives a store re-open", async () => {
    const dir = tempDir();
    const store = new SessionStore({ configDir: dir, now: () => 1_000_000 });
    await store.writeSession(signals(100, [1, 2]), 200);
    await store.writeSession(signals(300, [3]), 400);

    const reopened = new SessionStore({ configDir: dir, now: () => 1_000_000 });
    expect(reopened.list().map((row) => row.sessionId)).toEqual(["300", "100"]);
    expect(reopened.readSignals("100")?.buckets).toEqual([1, 2]);
  });

  it("persists the bound title and tolerates a bound row without one", async () => {
    const dir = tempDir();
    const sessionsDir = path.join(dir, "highlights", "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionsDir, "index.json"),
      JSON.stringify({
        version: 1,
        rows: [
          { sessionId: "with", startedAtMs: 1, endedAtMs: 2, binding: { kind: "bound", vodId: "v1", vodCreatedAtMs: 3, vodDurationSec: 3600, mutedSegments: null, title: "My Stream" } },
          { sessionId: "without", startedAtMs: 4, endedAtMs: 5, binding: { kind: "bound", vodId: "v2", vodCreatedAtMs: 6, vodDurationSec: 3600, mutedSegments: null } },
        ],
      }),
    );
    const store = new SessionStore({ configDir: dir, now: () => 1_000_000 });
    const rows = store.list();
    const withTitle = rows.find((row) => row.sessionId === "with");
    const withoutTitle = rows.find((row) => row.sessionId === "without");
    expect(withTitle?.binding).toMatchObject({ kind: "bound", title: "My Stream" });
    expect(withoutTitle?.binding).toMatchObject({ kind: "bound" });
    expect(withoutTitle?.binding).not.toHaveProperty("title");
  });
});

function fakeMedia(): MediaRunner {
  return {} as unknown as MediaRunner;
}

function fakeWhisper(): WhisperHelper {
  return {} as unknown as WhisperHelper;
}

function makeService(dir: string, videos?: VideosProvider): HighlightsService {
  return new HighlightsService({
    configDir: dir,
    settings: () => defaultHighlights(),
    media: fakeMedia(),
    whisper: fakeWhisper(),
    videos,
  });
}

function fakeVideos(sequence: ArchivedVideo[][]): { provider: VideosProvider; calls: () => number } {
  let index = 0;
  let calls = 0;
  return {
    calls: () => calls,
    provider: {
      broadcasterId: async () => "123",
      getArchivedVideos: async () => {
        calls += 1;
        return sequence[Math.min(index++, sequence.length - 1)];
      },
    },
  };
}

describe("service session resolver", () => {
  it("rechecks a bound row on a second listing and keeps an unchanged binding", async () => {
    const dir = tempDir();
    const v = fakeVideos([[vod({ id: "v1" })], [vod({ id: "v1" })]]);
    const service = makeService(dir, v.provider);
    await service.archiveSession(signals(BASE + 5 * MIN, [1]), BASE + 50 * MIN);

    const first = await service.listSessions();
    expect(first[0].binding.kind).toBe("bound");

    const second = await service.listSessions();
    expect(second[0].binding).toMatchObject({ kind: "bound", vodId: "v1" });
    // A bound row is now re-checked against a fresh VOD list (#796).
    expect(v.calls()).toBe(2);
  });

  it("rechecks a vod-missing row once the VOD appears", async () => {
    const dir = tempDir();
    const v = fakeVideos([[], [vod({ id: "v1" })]]);
    const service = makeService(dir, v.provider);
    await service.archiveSession(signals(BASE + 5 * MIN, [1]), BASE + 50 * MIN);

    const missing = await service.listSessions();
    expect(missing[0].binding.kind).toBe("vod-missing");

    const bound = await service.listSessions();
    expect(bound[0].binding.kind).toBe("bound");
    expect(v.calls()).toBe(2);
  });

  it("leaves rows unbound and does not throw without a provider", async () => {
    const dir = tempDir();
    const service = makeService(dir);
    await service.archiveSession(signals(BASE + 5 * MIN, [1]), BASE + 50 * MIN);
    await expect(service.listSessions()).resolves.toEqual([
      expect.objectContaining({ binding: { kind: "unbound" } }) as SessionRow,
    ]);
  });

  it("serves a whole listing from one batched fetch", async () => {
    const dir = tempDir();
    const v = fakeVideos([[vod({ id: "v1" })]]);
    const service = makeService(dir, v.provider);
    await service.archiveSession(signals(BASE + 5 * MIN, [1]), BASE + 10 * MIN);
    await service.archiveSession(signals(BASE + 40 * MIN, [1]), BASE + 45 * MIN);

    const rows = await service.listSessions();
    expect(rows.every((row) => row.binding.kind === "bound")).toBe(true);
    expect(v.calls()).toBe(1);
  });
});
