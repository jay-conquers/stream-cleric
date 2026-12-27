import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { registerAlertOverlayConnection, sanitizeAlertOverlayReport } from "../src/main/alert-overlay-log";
import type { AlertMedia } from "../src/main/alert-media";
import { EventAlerts } from "../src/main/event-alerts";
import { Logger } from "../src/shared/logger";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { OverlayServer } from "../src/main/server";
import type { BuiltinSpeech } from "../src/main/tts/builtin";
import {
  ALERT_SOCKET_CONNECT_TIMEOUT_MS,
  ALERT_SOCKET_SILENCE_MS,
  alertSocketRetryDelay,
  alertSocketShouldDrop,
} from "../src/overlay/alert-socket";
import { ALERT_OVERLAY_OFFLINE, describeAlertOverlay } from "../src/shared/alert-overlay";
import { PresentationLock } from "../src/shared/presentation-lock";
import { testAuth, testSigner } from "./helpers/overlay-auth";

const authSigner = testSigner();

const media: AlertMedia = {
  exists: () => false,
  stat: () => null,
  stream: () => Readable.from([]),
  read: async () => Buffer.alloc(0),
};

const speech = {
  offer: () => ({ ok: false, error: "off" }),
} as unknown as BuiltinSpeech;

describe("alert socket reconnect", () => {
  it("backs off and drops a socket OBS left open or stuck connecting", () => {
    expect(alertSocketRetryDelay(1)).toBe(500);
    expect(alertSocketRetryDelay(2)).toBe(1_000);
    expect(alertSocketRetryDelay(3)).toBe(2_000);
    expect(alertSocketRetryDelay(6)).toBe(15_000);
    expect(alertSocketRetryDelay(0)).toBe(500);
    expect(alertSocketShouldDrop({ phase: "connecting", ageMs: ALERT_SOCKET_CONNECT_TIMEOUT_MS - 1, silentMs: 0 })).toBe("");
    expect(alertSocketShouldDrop({ phase: "connecting", ageMs: ALERT_SOCKET_CONNECT_TIMEOUT_MS, silentMs: 0 })).toBe("connect-timeout");
    expect(alertSocketShouldDrop({ phase: "open", ageMs: 60_000, silentMs: ALERT_SOCKET_SILENCE_MS - 1 })).toBe("");
    expect(alertSocketShouldDrop({ phase: "open", ageMs: 60_000, silentMs: ALERT_SOCKET_SILENCE_MS })).toBe("silence");
    expect(alertSocketShouldDrop({ phase: "idle", ageMs: 60_000, silentMs: 60_000 })).toBe("");
  });

  it("keeps the overlay page on a watchdog instead of a single close timer", () => {
    const page = buildAlertsPage("0.27.1").html;
    expect(page).toContain('"/overlay/alerts/connection"');
    expect(page).toContain("alert-ping");
    expect(page).toContain("alert-pong");
    expect(page).toContain("connect-timeout");
    expect(page).toContain("silence");
    expect(page).toContain("reload-stayed");
    expect(page).toContain("sc-reload");
    expect(page).not.toContain("setTimeout(connectWithClips, 1000)");
  });
});

describe("test alert overlay", () => {
  const dirs: string[] = [];
  const servers: OverlayServer[] = [];

  afterEach(async () => {
    for (const server of servers) await server.stop();
    servers.length = 0;
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("rejects a test when no alert overlay is connected and plays when one is", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-alert-overlay-"));
    dirs.push(dir);
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log, { auth: testAuth() });
    servers.push(server);
    registerAlertOverlayConnection(server, log);
    const port = await server.start(0);
    const sent: { type?: string }[] = [];
    const lock = new PresentationLock();
    const alerts = new EventAlerts({
      dir,
      media,
      lock,
      speech,
      holdClip: () => "",
      registerClips: () => undefined,
      broadcast: (event) => {
        sent.push(event as { type?: string });
        server.broadcast(event, "/ws/alerts");
      },
      overlayCount: () => server.clientCount("/ws/alerts"),
      log,
    });

    expect(describeAlertOverlay(server.clientCount("/ws/alerts"))).toEqual({ connected: false, count: 0 });
    await expect(alerts.test({ kind: "follow", durationMs: 1000, fade: false })).rejects.toThrow(ALERT_OVERLAY_OFFLINE);
    expect(sent).toEqual([]);
    expect(lock.holder()).toBeNull();
    expect(log.lines.some((line) => line.includes("test alert skipped") && line.includes("Overlay isn't connected"))).toBe(true);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/alerts?ticket=${authSigner.mintSocketTicket("alerts")}`);
    const received: { type?: string }[] = [];
    ws.addEventListener("message", (event) => {
      received.push(JSON.parse(String(event.data)) as { type?: string });
    });
    await opened(ws);
    await until(() => log.lines.some((line) => line.includes("alert overlay connected") && line.includes("\"clients\":1")));
    expect(describeAlertOverlay(server.clientCount("/ws/alerts"))).toEqual({ connected: true, count: 1 });

    ws.send(JSON.stringify({ type: "alert-ping" }));
    await until(() => received.some((frame) => frame.type === "alert-pong"));

    const played = alerts.test({ kind: "follow", durationMs: 1000, fade: false, template: "{user} followed." });
    await until(() => received.some((frame) => frame.type === "stream-alert"));
    expect(sent.some((frame) => frame.type === "stream-alert")).toBe(true);
    expect(received.find((frame) => frame.type === "stream-alert")).toMatchObject({ type: "stream-alert", text: "Test followed." });
    await played;

    const posted = await fetch(`http://127.0.0.1:${port}/overlay/alerts/connection`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-overlay-ticket": authSigner.mintSocketTicket("alerts") },
      body: JSON.stringify({ event: "reconnect", attempt: 2, code: 1006, reason: "silence" }),
    });
    expect(posted.status).toBe(204);
    expect(log.lines.some((line) => line.includes("alert overlay socket") && line.includes("\"reason\":\"silence\"") && line.includes("\"attempt\":2"))).toBe(true);
    const before = log.lines.length;
    const ignored = await fetch(`http://127.0.0.1:${port}/overlay/alerts/connection`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-overlay-ticket": authSigner.mintSocketTicket("alerts") },
      body: JSON.stringify({ event: "inject", reason: "please log this secret" }),
    });
    expect(ignored.status).toBe(204);
    expect(log.lines.slice(before).join("\n")).not.toContain("inject");
    expect(log.lines.slice(before).join("\n")).not.toContain("secret");

    const second = new WebSocket(`ws://127.0.0.1:${port}/ws/alerts?ticket=${authSigner.mintSocketTicket("alerts")}`);
    await opened(second);
    await until(() => server.clientCount("/ws/alerts") === 2);
    expect(describeAlertOverlay(server.clientCount("/ws/alerts"))).toEqual({ connected: true, count: 2 });

    ws.close();
    second.close();
    await until(() => server.clientCount("/ws/alerts") === 0);
    expect(describeAlertOverlay(server.clientCount("/ws/alerts"))).toEqual({ connected: false, count: 0 });
    expect(log.lines.some((line) => line.includes("alert overlay disconnected") && line.includes("\"clients\":0"))).toBe(true);
  });

  it("drops a report that is not an overlay socket event", () => {
    expect(sanitizeAlertOverlayReport({ event: "open", attempt: 1.8, code: 1006, reason: "closed" })).toEqual({
      event: "open",
      attempt: 1,
      code: 1006,
      reason: "closed",
    });
    expect(sanitizeAlertOverlayReport({ event: "hello", reason: "silence" })).toBeNull();
    expect(sanitizeAlertOverlayReport({ event: "close", reason: "not-a-reason" })?.reason).toBe("");
    expect(sanitizeAlertOverlayReport(null)).toBeNull();
  });
});

function opened(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    if (socket.readyState === WebSocket.OPEN) {
      resolve();
      return;
    }
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error("websocket failed")));
  });
}

async function until(ready: () => boolean): Promise<void> {
  const start = Date.now();
  while (!ready()) {
    if (Date.now() - start > 4_000) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}
