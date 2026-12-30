import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EventAlerts } from "../src/main/event-alerts";
import type { AlertMedia } from "../src/main/alert-media";
import {
  LIVE_SIGNALS_FILE,
  LIVE_SIGNALS_FLUSH_MS,
  SessionSignalsRecorder,
  signalFromStreamEvent,
} from "../src/main/highlights/recorder";
import { signalsPathFor } from "../src/main/highlights/runner";
import { sampleAlertEvent } from "../src/shared/alerts";
import { flushDurableWrites } from "../src/shared/durable-write";
import { parseHighlightSignals, type SignalKind } from "../src/shared/highlights-signals";
import { PresentationLock } from "../src/shared/presentation-lock";
import type { StreamEvent, StreamEventKind } from "../src/shared/stream-event";
import type { ChatMessage } from "../src/shared/types";
import { tempDir } from "./helpers/tmp";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function configDir(): string {
  const dir = tempDir("cleric-signals-");
  dirs.push(dir);
  return dir;
}

function livePath(dir: string): string {
  return path.join(dir, "highlights", LIVE_SIGNALS_FILE);
}

function readSignals(file: string) {
  return parseHighlightSignals(fs.readFileSync(file, "utf8"));
}

function logBox() {
  const infos: { message: string; extra?: Record<string, unknown> }[] = [];
  const errors: { message: string; extra?: Record<string, unknown> }[] = [];
  return {
    infos,
    errors,
    log: {
      info: (message: string, extra?: Record<string, unknown>) => infos.push({ message, extra }),
      error: (message: string, extra?: Record<string, unknown>) => errors.push({ message, extra }),
    },
  };
}

/** Let the recorder's queued best-effort writes run; failures are observed through its log. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
    .then(() => flushDurableWrites())
    .catch(() => undefined);
}

function baseEvent(patch: Partial<StreamEvent> = {}): StreamEvent {
  return {
    v: 1,
    id: "event-1",
    sourceId: "event-1",
    kind: "follow",
    platform: "twitch",
    provider: "",
    channel: "channel",
    at: 5_000,
    actor: { id: "1", login: "ace", displayName: "Ace" },
    amount: null,
    text: "",
    title: "",
    fields: {},
    count: 1,
    test: false,
    origin: "live",
    ...patch,
  };
}

describe("session signals recorder", () => {
  it("indexes chat into five-second buckets across window boundaries", async () => {
    const dir = configDir();
    const startedAt = 1_000_000;
    const recorder = new SessionSignalsRecorder({ configDir: dir, now: () => startedAt });
    recorder.noteChatMessage(startedAt);
    recorder.startSession(startedAt);
    recorder.noteChatMessage(startedAt);
    recorder.noteChatMessage(startedAt + 4_999);
    recorder.noteChatMessage(startedAt + 5_000);
    recorder.noteChatMessage(startedAt + 14_999);
    recorder.noteChatMessage(startedAt + 20_000);
    await recorder.stopSession(null);
    const signals = readSignals(livePath(dir));
    expect(signals).toMatchObject({
      version: 1,
      startedAtMs: startedAt,
      buckets: [2, 1, 1, 0, 1],
    });
  });

  it("ignores chat and events while idle, and resets when a new session starts", async () => {
    const dir = configDir();
    const box = logBox();
    const recorder = new SessionSignalsRecorder({ configDir: dir, now: () => 10_000, log: box.log });
    recorder.noteChatMessage(10_000);
    recorder.noteEvent(10_000, "follow");
    await recorder.stopSession(null);
    expect(fs.existsSync(livePath(dir))).toBe(false);

    recorder.startSession(10_000);
    recorder.noteChatMessage(10_000);
    recorder.noteEvent(10_000, "follow");
    recorder.startSession(20_000);
    expect(box.infos.some((row) => /reset/.test(row.message))).toBe(true);
    recorder.noteChatMessage(20_000);
    recorder.noteChatMessage(20_500);
    await recorder.stopSession(null);
    const signals = readSignals(livePath(dir));
    expect(signals).toMatchObject({ startedAtMs: 20_000, buckets: [2], events: [] });

    recorder.noteChatMessage(20_000);
    recorder.noteEvent(20_000, "raid", 9);
    await recorder.stopSession(null);
    expect(readSignals(livePath(dir))?.buckets).toEqual([2]);
  });

  it("writes an HL1-parseable file named after the recording and removes the live file", async () => {
    const dir = configDir();
    const startedAt = 50_000;
    const recorder = new SessionSignalsRecorder({ configDir: dir, now: () => startedAt });
    recorder.startSession(startedAt);
    recorder.noteChatMessage(startedAt + 1_000);
    recorder.noteEvent(startedAt + 2_000, "follow");
    recorder.noteEvent(startedAt + 3_000, "raid", 42);
    recorder.noteEvent(startedAt + 4_000, "cheer", 250);
    recorder.noteEvent(startedAt + 5_000, "sub");
    await recorder.stopSession(path.join(dir, "recordings", "capture.mkv"));

    const target = path.join(dir, "recordings", "capture.mkv.signals.json");
    expect(fs.existsSync(livePath(dir))).toBe(false);
    expect(readSignals(target)).toEqual({
      version: 1,
      startedAtMs: startedAt,
      buckets: [1],
      events: [
        { atMs: startedAt + 2_000, kind: "follow" },
        { atMs: startedAt + 3_000, kind: "raid", magnitude: 42 },
        { atMs: startedAt + 4_000, kind: "cheer", magnitude: 250 },
        { atMs: startedAt + 5_000, kind: "sub" },
      ],
    });
  });

  it("finalizes the live file in place when OBS names no output path", async () => {
    const dir = configDir();
    const box = logBox();
    const recorder = new SessionSignalsRecorder({ configDir: dir, now: () => 1_000, log: box.log });
    recorder.startSession(1_000);
    recorder.noteChatMessage(1_100);
    recorder.noteEvent(1_200, "host");
    await recorder.stopSession(null);
    expect(readSignals(livePath(dir))).toMatchObject({
      version: 1,
      startedAtMs: 1_000,
      buckets: [1],
      events: [{ atMs: 1_200, kind: "host" }],
    });
    expect(box.infos.some((row) => row.extra?.file === livePath(dir))).toBe(true);
  });

  it("leaves a previous crashed session's live file alone and logs it", () => {
    const dir = configDir();
    const file = livePath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const previous = JSON.stringify({ version: 1, startedAtMs: 1, buckets: [7], events: [] });
    fs.writeFileSync(file, previous);
    const box = logBox();
    new SessionSignalsRecorder({ configDir: dir, now: () => 2_000, log: box.log });
    expect(fs.readFileSync(file, "utf8")).toBe(previous);
    expect(box.infos.some((row) => /left a live signals file/.test(row.message))).toBe(true);
    expect(box.infos.some((row) => row.extra?.file === file)).toBe(true);
  });

  it("flushes the live file on the timer and on every event, but not on chat", async () => {
    const dir = configDir();
    const timer: { tick: (() => void) | null } = { tick: null };
    const fire = (): void => {
      const tick = timer.tick;
      if (!tick) throw new Error("missing flush timer");
      tick();
    };
    const recorder = new SessionSignalsRecorder({
      configDir: dir,
      now: () => 10_000,
      schedule: (ms, fn) => {
        expect(ms).toBe(LIVE_SIGNALS_FLUSH_MS);
        timer.tick = fn;
        return () => {
          timer.tick = null;
        };
      },
    });
    recorder.startSession(10_000);
    recorder.noteChatMessage(10_000);
    await settle();
    expect(fs.existsSync(livePath(dir))).toBe(false);

    fire();
    await settle();
    expect(readSignals(livePath(dir))?.buckets).toEqual([1]);

    fire();
    recorder.noteChatMessage(10_100);
    await settle();
    expect(readSignals(livePath(dir))?.buckets).toEqual([2]);

    recorder.noteEvent(11_000, "cheer", 100);
    await settle();
    expect(readSignals(livePath(dir))?.events).toEqual([{ atMs: 11_000, kind: "cheer", magnitude: 100 }]);
  });

  it("swallows a finalize failure, logs it, and keeps a complete live file", async () => {
    const dir = configDir();
    const blocker = path.join(dir, "not-a-dir");
    fs.writeFileSync(blocker, "a file, not a directory");
    const box = logBox();
    const recorder = new SessionSignalsRecorder({ configDir: dir, now: () => 1_000, log: box.log });
    recorder.startSession(1_000);
    recorder.noteChatMessage(1_000);
    await expect(recorder.stopSession(path.join(blocker, "capture.mkv"))).resolves.toBeUndefined();
    expect(box.errors.some((row) => /not written/.test(row.message))).toBe(true);
    expect(readSignals(livePath(dir))?.buckets).toEqual([1]);
  });

  it("never throws from an event flush into a caller when the config path is unusable", async () => {
    const dir = configDir();
    const configFile = path.join(dir, "config-file");
    fs.writeFileSync(configFile, "not a directory");
    const box = logBox();
    const recorder = new SessionSignalsRecorder({ configDir: configFile, now: () => 1_000, log: box.log });
    recorder.startSession(1_000);
    expect(() => recorder.noteEvent(1_100, "follow")).not.toThrow();
    await settle();
    expect(box.errors.some((row) => /not flushed/.test(row.message))).toBe(true);
    await expect(recorder.stopSession(null)).resolves.toBeUndefined();
  });
});

describe("stream event to signal mapping", () => {
  it("maps each signals kind and ignores everything else", () => {
    expect(signalFromStreamEvent(baseEvent({ kind: "follow" }))).toEqual({ kind: "follow" });
    expect(signalFromStreamEvent(baseEvent({ kind: "raid", count: 42 }))).toEqual({ kind: "raid", magnitude: 42 });
    expect(signalFromStreamEvent(baseEvent({
      kind: "cheer",
      amount: { minor: 250, currency: "BITS", display: "250 bits" },
    }))).toEqual({ kind: "cheer", magnitude: 250 });
    expect(signalFromStreamEvent(baseEvent({ kind: "sub" }))).toEqual({ kind: "sub" });
    expect(signalFromStreamEvent(baseEvent({ kind: "resub" }))).toEqual({ kind: "sub" });
    expect(signalFromStreamEvent(baseEvent({ kind: "gift" }))).toEqual({ kind: "sub" });
    expect(signalFromStreamEvent(baseEvent({ kind: "host" as StreamEventKind }))).toEqual({ kind: "host" });

    const ignored: StreamEventKind[] = [
      "superchat",
      "supersticker",
      "membership",
      "gift-membership",
      "milestone",
      "redeem",
      "stream.online",
      "stream.offline",
      "chat.command",
      "tip",
      "hype-train-begin",
      "hype-train-record",
      "goal-begin",
      "goal-end",
      "charity",
      "kicks",
      "rant",
    ];
    for (const kind of ignored) expect(signalFromStreamEvent(baseEvent({ kind })), kind).toBeNull();
    expect(signalFromStreamEvent(baseEvent({ kind: "follow", test: true }))).toBeNull();
  });

  it("omits a magnitude the event does not actually carry", () => {
    expect(signalFromStreamEvent(baseEvent({ kind: "raid", count: 1 }))).toEqual({ kind: "raid" });
    expect(signalFromStreamEvent(baseEvent({ kind: "cheer", amount: null }))).toEqual({ kind: "cheer" });
    expect(signalFromStreamEvent(baseEvent({
      kind: "cheer",
      amount: { minor: 500, currency: "USD", display: "5.00 USD" },
    }))).toEqual({ kind: "cheer" });
  });

  it("records the mapped events with their wall-clock timestamps and magnitudes", async () => {
    const dir = configDir();
    const recorder = new SessionSignalsRecorder({ configDir: dir, now: () => 1_000 });
    recorder.startSession(1_000);
    const mapped: [number, SignalKind, number | undefined][] = [
      [1_500, "follow", undefined],
      [2_500, "raid", 12],
      [3_500, "cheer", 300],
      [4_500, "sub", undefined],
      [5_500, "host", undefined],
    ];
    for (const [atMs, kind, magnitude] of mapped) recorder.noteEvent(atMs, kind, magnitude);
    recorder.noteEvent(6_500, "bogus" as SignalKind);
    recorder.noteEvent(7_500, "cheer", Number.NaN);
    await recorder.stopSession(null);
    expect(readSignals(livePath(dir))?.events).toEqual([
      { atMs: 1_500, kind: "follow" },
      { atMs: 2_500, kind: "raid", magnitude: 12 },
      { atMs: 3_500, kind: "cheer", magnitude: 300 },
      { atMs: 4_500, kind: "sub" },
      { atMs: 5_500, kind: "host" },
      { atMs: 7_500, kind: "cheer" },
    ]);
  });
});

describe("alert event acceptance hook", () => {
  it("notifies subscribers for offered and chat-derived events, and stops after unsubscribe", () => {
    const dir = tempDir("cleric-signals-alerts-");
    dirs.push(dir);
    const alerts = new EventAlerts({
      dir,
      media: {} as AlertMedia,
      lock: new PresentationLock(),
      speech: { offer: () => ({ ok: true }) },
      holdClip: () => "",
      registerClips: () => undefined,
      broadcast: () => undefined,
      overlayCount: () => 0,
      log: { info: () => undefined, error: () => undefined },
    });
    const seen: StreamEventKind[] = [];
    const off = alerts.subscribe((event) => seen.push(event.kind));
    alerts.offer({ ...sampleAlertEvent("follow"), test: false });
    alerts.offerChat({
      id: "m-1",
      platform: "twitch",
      channel: "channel",
      username: "ace",
      displayName: "Ace",
      authorId: "7",
      color: "#fff",
      badges: [],
      segments: [],
      plainText: "Ace followed",
      timestamp: 1,
      kind: "system",
      noticeKind: "follow",
      noticeId: "follow",
    } as ChatMessage);
    expect(seen).toEqual(["follow", "follow"]);
    off();
    alerts.offer({ ...sampleAlertEvent("raid"), test: false });
    expect(seen).toEqual(["follow", "follow"]);
  });

  it("keeps an alert path alive when a subscriber throws", () => {
    const dir = tempDir("cleric-signals-alerts-throw-");
    dirs.push(dir);
    const alerts = new EventAlerts({
      dir,
      media: {} as AlertMedia,
      lock: new PresentationLock(),
      speech: { offer: () => ({ ok: true }) },
      holdClip: () => "",
      registerClips: () => undefined,
      broadcast: () => undefined,
      overlayCount: () => 0,
      log: { info: () => undefined, error: () => undefined },
    });
    alerts.subscribe(() => {
      throw new Error("signals exploded");
    });
    expect(() => alerts.offer({ ...sampleAlertEvent("follow"), test: false })).not.toThrow();
  });
});

describe("stream-gated session operations (#443 CP-2)", () => {
  it("snapshots to a beside-recording file without closing the session", async () => {
    const dir = configDir();
    const recorder = new SessionSignalsRecorder({ configDir: dir, now: () => 1_000 });
    recorder.startSession(1_000);
    recorder.noteChatMessage(1_100);
    recorder.noteEvent(1_200, "follow");

    await recorder.snapshotToFile(path.join(dir, "recordings", "capture.mkv"));
    const target = signalsPathFor(path.join(dir, "recordings", "capture.mkv"));
    expect(readSignals(target)?.buckets).toEqual([1]);
    expect(readSignals(target)?.events).toEqual([{ atMs: 1_200, kind: "follow" }]);
    // The session stays open and the live file survives.
    expect(recorder.isRecording()).toBe(true);
    expect(recorder.startedAt()).toBe(1_000);

    // A later stop still writes the full session.
    await recorder.stopSession(path.join(dir, "recordings", "capture2.mkv"));
    expect(readSignals(signalsPathFor(path.join(dir, "recordings", "capture2.mkv")))?.buckets).toEqual([1]);
  });

  it("records the OBS stream-live edge once per session and persists it (#934)", async () => {
    const dir = configDir();
    const recorder = new SessionSignalsRecorder({ configDir: dir, now: () => 1_000 });
    recorder.startSession(1_000);
    recorder.noteStreamLive(91_000);
    recorder.noteStreamLive(95_000);
    expect(recorder.snapshotSignals()?.streamStartedAtMs).toBe(91_000);

    await recorder.snapshotToFile(path.join(dir, "recordings", "capture.mkv"));
    const target = signalsPathFor(path.join(dir, "recordings", "capture.mkv"));
    expect(readSignals(target)?.streamStartedAtMs).toBe(91_000);

    // A new session starts without a live edge again.
    recorder.startSession(100_000);
    expect(recorder.snapshotSignals()?.streamStartedAtMs).toBeUndefined();
  });

  it("snapshotSignals copies the session without closing it", () => {
    const dir = configDir();
    const recorder = new SessionSignalsRecorder({ configDir: dir, now: () => 1_000 });
    recorder.startSession(1_000);
    recorder.noteChatMessage(1_100);

    const snapshot = recorder.snapshotSignals();
    expect(snapshot).toMatchObject({ startedAtMs: 1_000, buckets: [1] });
    expect(recorder.isRecording()).toBe(true);

    // The copy is independent of later recording.
    recorder.noteChatMessage(1_200);
    expect(snapshot?.buckets).toEqual([1]);
    expect(recorder.snapshotSignals()?.buckets).toEqual([2]);
  });

  it("closeSession returns the final signals and removes the live file", async () => {
    const dir = configDir();
    const recorder = new SessionSignalsRecorder({ configDir: dir, now: () => 1_000 });
    recorder.startSession(1_000);
    recorder.noteChatMessage(1_100);
    recorder.noteEvent(1_200, "raid", 9);

    const final = await recorder.closeSession();
    expect(final).toMatchObject({ startedAtMs: 1_000, buckets: [1] });
    expect(final?.events).toEqual([{ atMs: 1_200, kind: "raid", magnitude: 9 }]);
    expect(recorder.isRecording()).toBe(false);
    expect(fs.existsSync(livePath(dir))).toBe(false);
    await expect(recorder.closeSession()).resolves.toBeNull();
  });

  it("closeSession does not remove a new session's live file", async () => {
    const dir = configDir();
    const recorder = new SessionSignalsRecorder({ configDir: dir, now: () => 1_000 });
    recorder.startSession(1_000);
    recorder.noteEvent(1_100, "follow");

    // Close A without awaiting, then open B before A's close settles: B owns
    // the live file now, and A's close must not remove it (stopSession's guard).
    const closing = recorder.closeSession();
    recorder.startSession(5_000);
    recorder.noteEvent(5_100, "raid", 3);
    await closing;
    // Let B's flush chain settle, then the live file must be B's session.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(fs.existsSync(livePath(dir))).toBe(true);
    expect(readSignals(livePath(dir))?.startedAtMs).toBe(5_000);
  });

  it("recovers a leftover live file and hands it over exactly once", async () => {
    const dir = configDir();
    const file = livePath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, startedAtMs: 7, buckets: [3], events: [] }));
    const mtime = fs.statSync(file).mtimeMs;

    const recorder = new SessionSignalsRecorder({ configDir: dir, now: () => 2_000 });
    const seen = recorder.recoveredSession();
    expect(seen?.signals.startedAtMs).toBe(7);
    expect(seen?.signals.buckets).toEqual([3]);
    expect(seen?.endedAtMs).toBe(mtime);

    // read-only peek does not consume it.
    expect(fs.existsSync(file)).toBe(true);
    expect(recorder.recoveredSession()).not.toBeNull();

    const consumed = await recorder.consumeRecoveredSession();
    expect(consumed?.signals.startedAtMs).toBe(7);
    expect(fs.existsSync(file)).toBe(false);
    expect(await recorder.consumeRecoveredSession()).toBeNull();
  });
});
