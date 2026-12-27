import http from "node:http";
import { describe, expect, it } from "vitest";
import { redeemAlertPlay } from "../src/main/redeems/engine";
import { Logger } from "../src/shared/logger";
import { OverlayServer } from "../src/main/server";
import { alertEventFrame, streamEventFrame } from "../src/shared/event-frame";
import type { StreamEvent } from "../src/shared/stream-event";
import { normalizePlacement } from "../src/shared/redeems";
import { testAuth, testSigner } from "./helpers/overlay-auth";

const authSigner = testSigner();

function event(patch: Partial<StreamEvent> = {}): StreamEvent {
  return {
    v: 1,
    id: "follow:twitch::f1",
    sourceId: "f1",
    kind: "follow",
    platform: "twitch",
    provider: "",
    channel: "example",
    at: 10,
    actor: { id: "7", login: "ada", displayName: "Ada" },
    amount: null,
    text: "hello",
    title: "",
    count: 1,
    test: false,
    origin: "live",
    ...patch,
  };
}

describe("public event frames", () => {
  it("drops urls, emails, and filesystem paths and keeps the public fields", () => {
    const frame = streamEventFrame(event({
      text: "Hi https://evil.example/a ada@example.com C:\\keys\\token /home/ada/.ssh/id_rsa there",
      title: "Hydrate",
    }));
    expect(frame?.type).toBe("stream-event");
    const body = JSON.stringify(frame);
    expect(body).not.toContain("evil.example");
    expect(body).not.toContain("ada@example.com");
    expect(body).not.toContain("keys");
    expect(body).not.toContain(".ssh");
    expect(body).not.toContain("filePath");
    expect(frame?.event.text).toContain("Hi");
    expect(frame?.event.text).toContain("there");
    expect(frame?.event.title).toBe("Hydrate");
    expect(Object.keys(frame?.event ?? {}).sort()).toEqual([
      "actor", "amount", "at", "channel", "count", "id", "kind", "origin", "platform", "provider", "sourceId", "test", "text", "title", "v",
    ]);
  });

  it("publishes an alert as text only", () => {
    const frame = alertEventFrame({
      id: "banner:follow:twitch::f1",
      eventId: "follow:twitch::f1",
      title: "Welcome https://evil.example Ada",
      user: "Ada",
      amount: "",
      text: "mail ada@example.com",
      durationMs: 5000,
    });
    const body = JSON.stringify(frame);
    expect(frame.alert.durationMs).toBe(5000);
    expect(body).not.toContain("evil.example");
    expect(body).not.toContain("ada@example.com");
    expect(body).not.toContain("filePath");
    expect(frame.alert.title).toContain("Welcome");
    expect(frame.alert.title).toContain("Ada");
  });
});

describe("redeem alert frame", () => {
  it("keeps the alert-play fields and leaves the file path out", () => {
    const sound = redeemAlertPlay({
      id: "redeem-1",
      rewardId: "reward-1",
      title: "Hydrate",
      action: "sound",
      filePath: "/tmp/hydrate.mp3",
      volume: 50,
      maxDurationMs: null,
      owned: true,
      userName: "Ace",
    });
    expect(sound).toEqual({
      type: "alert-play",
      job: {
        id: "redeem-1",
        rewardId: "reward-1",
        title: "Hydrate",
        media: "audio",
        volume: 0.5,
        maxDurationMs: null,
        box: null,
      },
    });
    expect(JSON.stringify(sound)).not.toContain("/tmp/hydrate.mp3");
    const video = redeemAlertPlay({
      id: "redeem-2",
      rewardId: "reward-2",
      title: "Clip",
      action: "video",
      filePath: "/tmp/clip.mp4",
      volume: 100,
      maxDurationMs: 4000,
      placement: normalizePlacement({ preset: "top-left", sizePercent: 40 }),
      owned: true,
      userName: "Ace",
    });
    expect(video.job.media).toBe("video");
    expect(video.job.box).not.toBeNull();
    expect(video.job.volume).toBe(1);
    expect(JSON.stringify(video)).not.toContain("/tmp/clip.mp4");
  });
});

describe("events socket", () => {
  it("accepts loopback clients, ignores their text, and stays off the redeem socket", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    const texts: string[] = [];
    server.onClientText((text) => texts.push(text));
    const port = await server.start(0);
    const refused = await raw(port, "/ws/events", {
      Host: `127.0.0.1:${port}`,
      Origin: "https://evil.example",
      Connection: "Upgrade",
      Upgrade: "websocket",
      "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
      "Sec-WebSocket-Version": "13",
    });
    expect(refused.status).toBe(403);

    const events = new WebSocket(`ws://127.0.0.1:${port}/ws/events?ticket=${authSigner.mintSocketTicket("events")}`);
    const alerts = new WebSocket(`ws://127.0.0.1:${port}/ws/alerts?ticket=${authSigner.mintSocketTicket("alerts")}`);
    const eventMessages: string[] = [];
    const alertMessages: string[] = [];
    events.addEventListener("message", (message) => eventMessages.push(String(message.data)));
    alerts.addEventListener("message", (message) => alertMessages.push(String(message.data)));
    await opened(events);
    await opened(alerts);
    events.send(JSON.stringify({ type: "overlay-hello", overlayHash: "nope" }));
    alerts.send(JSON.stringify({ type: "overlay-hello", overlayHash: "page" }));
    // The accepted hello arrives; the refused one was sent first, so by the
    // time the accepted one lands the refused one has had its chance.
    await until(() => texts.length === 1);
    expect(texts).toEqual([JSON.stringify({ type: "overlay-hello", overlayHash: "page" })]);
    expect(eventMessages).toEqual([]);

    const frame = streamEventFrame(event({ text: "https://secret.example/path ada@example.com" }));
    server.broadcast(frame, "/ws/events");
    server.broadcast({ type: "alert-play", job: { id: "redeem-1", rewardId: "reward-1", title: "Hydrate", media: "audio", volume: 0.5, maxDurationMs: null, box: null } }, "/ws/alerts");
    await until(() => eventMessages.length === 1 && alertMessages.length === 1);
    expect(eventMessages).toHaveLength(1);
    expect(JSON.parse(eventMessages[0] ?? "{}").type).toBe("stream-event");
    expect(eventMessages[0]).not.toContain("secret.example");
    expect(eventMessages[0]).not.toContain("alert-play");
    expect(alertMessages.map((line) => JSON.parse(line).type)).toEqual(["alert-play"]);
    events.close();
    alerts.close();
    await server.stop();
  });
});

async function until(ready: () => boolean): Promise<void> {
  const start = Date.now();
  while (!ready()) {
    if (Date.now() - start > 4_000) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

function opened(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error("websocket failed")));
  });
}

function raw(port: number, path: string, headers: Record<string, string>): Promise<{ status: number }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, headers }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
    });
    req.on("error", reject);
    req.end();
  });
}
