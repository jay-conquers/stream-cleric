import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EventAlerts } from "../src/main/event-alerts";
import { localAlertMedia } from "../src/main/alert-media";
import { Logger } from "../src/shared/logger";
import { OverlayServer } from "../src/main/server";
import { ShoutoutClips } from "../src/main/shoutout-clips";
import { defaultAlertsFile, sampleAlertEvent } from "../src/shared/alerts";
import { PresentationLock } from "../src/shared/presentation-lock";
import type { ChatMessage } from "../src/shared/types";
import { testAuth, testSigner } from "./helpers/overlay-auth";

const authSigner = testSigner();

const servers: OverlayServer[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("shoutout clips and the speech lock", () => {
  it("waits for active speech to finish before the clip may start", async () => {
    const lock = new PresentationLock();
    const order: string[] = [];
    await lock.acquire("speech");
    order.push("speech");
    let started = false;
    const clip = lock.waitForClip({ raid: false, timeoutMs: 1000 }).then((result) => {
      started = true;
      order.push(`clip:${result}`);
      return result;
    });
    await delay(30);
    expect(started).toBe(false);
    expect(lock.holder()).toBe("speech");
    lock.release();
    await clip;
    expect(order).toEqual(["speech", "clip:clear"]);
    expect(lock.holder()).toBe("clip");
    lock.release();
    expect(lock.holder()).toBeNull();
  });

  it("plays the raid alert and its spoken line before the raid clip", async () => {
    const lock = new PresentationLock();
    const order: string[] = [];
    const releaseRaid = lock.reserveRaid();
    let started = false;
    const clip = lock.waitForClip({ raid: true, timeoutMs: 1000 }).then((result) => {
      started = true;
      order.push(`clip:${result}`);
      return result;
    });
    await delay(20);
    expect(started).toBe(false);
    await lock.acquire("alert");
    order.push("alert");
    order.push("alert-speech");
    expect(started).toBe(false);
    lock.release();
    releaseRaid();
    expect(await clip).toBe("clear");
    expect(order).toEqual(["alert", "alert-speech", "clip:clear"]);
  });

  it("still starts the clip when speech is off, fails, or never finishes", async () => {
    const idle = new PresentationLock();
    expect(await idle.waitForClip({ raid: true, timeoutMs: 50 })).toBe("clear");
    expect(idle.holder()).toBe("clip");
    idle.release();

    const failed = new PresentationLock();
    await failed.acquire("speech");
    const afterFailure = failed.waitForClip({ raid: false, timeoutMs: 1000 });
    failed.release();
    expect(await afterFailure).toBe("clear");
    failed.release();

    const stalled = new PresentationLock();
    await stalled.acquire("speech");
    expect(await stalled.waitForClip({ raid: true, timeoutMs: 20 })).toBe("timeout");
    expect(stalled.holder()).toBe("speech");
    stalled.release();
  });

  it("does not hold a manual shoutout for a raid alert that has not started", async () => {
    const lock = new PresentationLock();
    const releaseRaid = lock.reserveRaid();
    expect(await lock.waitForClip({ raid: false, timeoutMs: 50 })).toBe("clear");
    expect(lock.holder()).toBe("clip");
    lock.release();
    releaseRaid();
  });
});

describe("raid shoutout playback on /overlay", () => {
  it("holds the shoutout clip until active speech releases, including when speech fails", async () => {
    const harness = await openHarness();
    await harness.lock.acquire("speech");
    harness.clips.offer(raidMessage());
    await delay(250);
    expect(harness.plays).toEqual([]);
    harness.lock.release();
    await waitFor(() => harness.plays.length === 1);
    expect(harness.plays[0]).toMatchObject({ type: "shoutout-play", login: "ace" });
    harness.clips.stop();
    expect(harness.lock.holder()).toBeNull();
  });

  it("plays a manual shoutout after speech instead of over it", async () => {
    const harness = await openHarness();
    await harness.lock.acquire("speech");
    harness.clips.offer(soMessage());
    await delay(200);
    expect(harness.plays).toEqual([]);
    harness.lock.release();
    await waitFor(() => harness.plays.length === 1);
    expect(harness.plays[0]).toMatchObject({ type: "shoutout-play", login: "ace" });
    harness.clips.stop();
  });

  it("plays the raid alert and spoken thank-you before the shoutout clip", async () => {
    const harness = await openHarness();
    const order: string[] = [];
    let finishSpeech: () => void = () => undefined;
    const alerts = new EventAlerts({
      dir: harness.dir,
      media: localAlertMedia(),
      lock: harness.lock,
      speech: {
        offer(input) {
          order.push("speech");
          finishSpeech = () => {
            order.push("speech-end");
            input.onDone?.();
          };
          return { ok: true };
        },
      },
      holdClip: () => "",
      registerClips: () => undefined,
      broadcast: (event) => {
        if (event && typeof event === "object" && (event as { type?: string }).type === "stream-alert") order.push("alert");
      },
      overlayCount: () => 1,
      log: { info() {}, error() {} },
    });
    await alerts.save(raidAlert({ speak: true }));
    harness.clips.offer(raidMessage());
    alerts.offer({ ...sampleAlertEvent("raid"), test: false });
    await delay(200);
    expect(harness.plays).toEqual([]);
    expect(order).toEqual(["alert", "speech"]);
    finishSpeech();
    await waitFor(() => harness.plays.length === 1, 3000);
    expect(order).toEqual(["alert", "speech", "speech-end"]);
    expect(harness.plays[0]).toMatchObject({ type: "shoutout-play" });
    harness.clips.stop();
  });

  it("still plays the shoutout when raid speech is off or the spoken line fails", async () => {
    const off = await openHarness();
    const silent = new EventAlerts({
      dir: off.dir,
      media: localAlertMedia(),
      lock: off.lock,
      speech: { offer: () => ({ ok: true }) },
      holdClip: () => "",
      registerClips: () => undefined,
      broadcast: () => undefined,
      overlayCount: () => 1,
      log: { info() {}, error() {} },
    });
    await silent.save(raidAlert({ speak: false }));
    off.clips.offer(raidMessage());
    silent.offer({ ...sampleAlertEvent("raid"), test: false });
    await delay(300);
    expect(off.plays).toEqual([]);
    await waitFor(() => off.plays.length === 1, 3000);
    expect(off.plays[0]).toMatchObject({ type: "shoutout-play" });
    off.clips.stop();

    const failed = await openHarness();
    const broken = new EventAlerts({
      dir: failed.dir,
      media: localAlertMedia(),
      lock: failed.lock,
      speech: { offer: () => ({ ok: false, error: "Speech could not play that line." }) },
      holdClip: () => "",
      registerClips: () => undefined,
      broadcast: () => undefined,
      overlayCount: () => 1,
      log: { info() {}, error() {} },
    });
    await broken.save(raidAlert({ speak: true }));
    failed.clips.offer(raidMessage());
    broken.offer({ ...sampleAlertEvent("raid"), test: false });
    await delay(300);
    expect(failed.plays).toEqual([]);
    await waitFor(() => failed.plays.length === 1, 3000);
    expect(failed.plays[0]).toMatchObject({ type: "shoutout-play" });
    failed.clips.stop();
  });
});

describe("shoutout clip done-signal pin", () => {
  it("leaves the clip waiter and speech hold in place for a wrong or empty id", async () => {
    const harness = await openHarness();
    harness.clips.offer(soMessage());
    await waitFor(() => harness.plays.length === 1);
    const id = String(harness.plays[0]?.id ?? "");
    expect(id).toMatch(/^[a-f0-9]{32}$/);
    expect(harness.lock.holder()).toBe("clip");

    for (const body of [{}, { id: "" }, { id: "0".repeat(32) }]) {
      const res = await fetch(`http://127.0.0.1:${harness.port}/overlay/shoutout-clip/done`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-overlay-ticket": authSigner.mintSocketTicket("alerts") },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(204);
      await res.arrayBuffer();
    }
    await delay(100);
    // Only the real per-play media id resolves the waiter and releases the lock.
    expect(harness.lock.holder()).toBe("clip");
    expect(harness.plays).toHaveLength(1);

    const done = await fetch(`http://127.0.0.1:${harness.port}/overlay/shoutout-clip/done`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-overlay-ticket": authSigner.mintSocketTicket("alerts") },
      body: JSON.stringify({ id }),
    });
    expect(done.status).toBe(204);
    await done.arrayBuffer();
    await waitFor(() => harness.lock.holder() === null);
    harness.clips.stop();
  });
});

describe("shoutout clip log lines", () => {
  it("names the command source and the requester on a command clip", async () => {
    const harness = await openHarness();
    harness.clips.offer(commandMessage("ace"));
    await waitFor(() => harness.logs.some((line) => line.message === "shoutout clip"));
    expect(harness.logs.find((line) => line.message === "shoutout clip")?.extra).toEqual({
      login: "ace",
      slug: "AceClipOne",
      mode: "embed",
      source: "command",
      requester: "coolmod",
    });
    harness.clips.stop();
  });

  it("names the raid source and no requester on a raid clip", async () => {
    const harness = await openHarness();
    harness.clips.offer(raidMessage());
    await waitFor(() => harness.logs.some((line) => line.message === "shoutout clip"));
    expect(harness.logs.find((line) => line.message === "shoutout clip")?.extra).toEqual({
      login: "ace",
      slug: "AceClipOne",
      mode: "embed",
      source: "raid",
    });
    harness.clips.stop();
  });

  it("names the test source and no requester on a test clip", async () => {
    const harness = await openHarness();
    expect(harness.clips.test("ace").ok).toBe(true);
    await waitFor(() => harness.logs.some((line) => line.message === "shoutout clip"));
    expect(harness.logs.find((line) => line.message === "shoutout clip")?.extra).toEqual({
      login: "ace",
      slug: "AceClipOne",
      mode: "embed",
      source: "test",
    });
    harness.clips.stop();
  });

  it("names the source on a skipped clip", async () => {
    const harness = await openHarness();
    harness.clips.offer(commandMessage("ghost"));
    await waitFor(() => harness.logs.some((line) => line.message === "shoutout clip skipped"));
    expect(harness.logs.find((line) => line.message === "shoutout clip skipped")?.extra).toEqual({
      login: "ghost",
      source: "command",
      reason: "unknown channel",
    });
    harness.clips.stop();
  });
});

function raidAlert(patch: { speak: boolean }): unknown {
  const file = defaultAlertsFile();
  return {
    ...file,
    migratedThankYous: true,
    alerts: file.alerts.map((alert) => alert.kind === "raid"
      ? { ...alert, enabled: true, speak: patch.speak, durationMs: 1000, fade: false, raidDelaySec: 0 }
      : alert),
  };
}

function raidMessage(): ChatMessage {
  return {
    id: `raid-${Date.now()}-${Math.random()}`,
    platform: "twitch",
    channel: "example",
    username: "ace",
    displayName: "Ace",
    authorId: "7",
    color: "#fff",
    badges: [],
    segments: [],
    plainText: "Ace is raiding with 12 viewers",
    timestamp: Date.now(),
    kind: "system",
    noticeKind: "raid",
    noticeId: "raid",
    amount: "12 viewers",
  };
}

function soMessage(): ChatMessage {
  return {
    ...raidMessage(),
    id: `so-${Date.now()}`,
    kind: "chat",
    noticeKind: undefined,
    noticeId: undefined,
    amount: undefined,
    plainText: "!so ace",
    badges: [{ kind: "mod", label: "mod" }],
  };
}

/** A moderator asking for a clip, which is the only clip a person asks for by name. */
function commandMessage(target: string): ChatMessage {
  return {
    ...soMessage(),
    id: `command-${target}-${Date.now()}`,
    username: "coolmod",
    displayName: "CoolMod",
    authorId: "8",
    plainText: `!so ${target}`,
  };
}

async function openHarness(): Promise<{
  dir: string;
  lock: PresentationLock;
  clips: ShoutoutClips;
  plays: Array<Record<string, unknown>>;
  logs: Array<{ message: string; extra?: Record<string, unknown> }>;
  port: number;
}> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sc-clip-speech-"));
  dirs.push(dir);
  const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
  servers.push(server);
  const lock = new PresentationLock();
  const logs: Array<{ message: string; extra?: Record<string, unknown> }> = [];
  const clips = new ShoutoutClips({
    dir: () => dir,
    helix: {
      async getUser(login: string) {
        if (login === "ghost") return null;
        return { id: "1", login, displayName: "Ace" };
      },
      async listClips() {
        return {
          data: [{
            id: "AceClipOne",
            title: "A raid clip",
            view_count: 4,
            created_at: "2024-01-02T00:00:00Z",
            duration: 12,
            is_featured: false,
          }],
        };
      },
    },
    server,
    log: {
      info(message: string, extra?: Record<string, unknown>) {
        logs.push({ message, ...(extra ? { extra } : {}) });
      },
    },
    audience: () => ({ mods: true, vips: false, subscribers: false, followers: false, everyone: false }),
    follows: async () => "yes",
    raidDelaySec: () => 0,
    expectRaidSpeech: () => false,
    speechLock: () => lock,
  });
  const port = await server.start(0);
  const plays: Array<Record<string, unknown>> = [];
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/alerts?ticket=${authSigner.mintSocketTicket("alerts")}`);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error("overlay socket failed")));
  });
  socket.addEventListener("message", (event) => {
    const body = JSON.parse(String(event.data)) as Record<string, unknown>;
    if (body.type === "shoutout-play") plays.push(body);
  });
  await clips.save({ raidEnabled: true, player: "official", maxSeconds: 30 });
  return { dir, lock, clips, plays, logs, port };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check: () => boolean, ms = 2000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timed out waiting for the shoutout clip");
    await delay(20);
  }
}
