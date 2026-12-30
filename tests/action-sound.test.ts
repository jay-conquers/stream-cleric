import http from "node:http";
import { describe, expect, it } from "vitest";
import { ActionClips, actionSoundFrame } from "../src/main/actions/overlay-sound";
import { Logger } from "../src/shared/logger";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { OverlayServer } from "../src/main/server";
import { buildChimeWav } from "../src/shared/chat-alert";
import { testAuth, testSigner } from "./helpers/overlay-auth";

const authSigner = testSigner();

describe("overlay action sound", () => {
  it("ignores an unknown alert message and leaves redeem playback alone", () => {
    const page = buildAlertsPage("0.14.5");
    expect(page.html).toContain('if (message.type === "alert-stop") hide();');
    expect(page.html).toContain('if (message.type === "alert-play" && message.job) play(message.job);');
    expect(page.html).toContain('const url = withDocTicket("/overlay/media/" + encodeURIComponent(job.rewardId) + "?job=" + encodeURIComponent(job.id), scTickets);');
    const action = page.html.slice(page.html.indexOf("var actionQueue"), page.html.indexOf("function connect"));
    expect(action).toContain('"/overlay/action-sound/"');
    expect(action).toContain('"/overlay/action-clip/"');
    expect(action).not.toContain("finish");
    expect(action).not.toContain("hide(");
    expect(action).not.toContain("/overlay/alerts/done");
    expect(action).not.toContain("filePath");
    expect(page.html).toContain('if (message.type === "action-sound") playActionSound(message);');
    expect(page.html).toContain('if (message.type === "overlay-alert") playOverlayAlert(message);');
    expect(page.html).toContain('if (message.type === "stream-alert") showStreamAlert(message);');
    expect(page.html).toContain('if (message.type === "overlay-audio")');
    expect(page.html).toContain('if (message.type === "alert-caption") {');
    expect(page.html).toContain("paintAlertCaption();");
    expect(page.html.match(/if \(message\.type ===/g)).toHaveLength(15);
  });

  it("serves only a held clip on loopback and sends no file path", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    const clips = new ActionClips();
    clips.register(server);
    const port = await server.start(0);
    const wav = buildChimeWav();
    const secretPath = "/tmp/cleric-private-action.wav";
    const id = clips.hold(wav, "audio/wav");
    const frame = actionSoundFrame(id, 1.4);
    expect(frame).toEqual({ type: "action-sound", id, volume: 1 });
    expect(JSON.stringify(frame)).not.toContain(secretPath);
    expect(JSON.stringify(frame)).not.toContain("file");

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/alerts?ticket=${authSigner.mintSocketTicket("alerts")}`);
    const received: string[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("message", (event) => {
        received.push(String(event.data));
        if (received.length >= 2) resolve();
      });
      ws.addEventListener("error", () => reject(new Error("websocket failed")));
      ws.addEventListener("open", () => {
        server.broadcast(frame, "/ws/alerts");
        server.broadcast({
          type: "alert-play",
          job: { id: "redeem-1", rewardId: "reward-1", title: "Hydrate", media: "audio", volume: 0.5, maxDurationMs: null, box: null },
        }, "/ws/alerts");
      });
    });
    expect(JSON.parse(received[0] ?? "{}")).toEqual(frame);
    expect(JSON.parse(received[1] ?? "{}")).toEqual({
      type: "alert-play",
      job: { id: "redeem-1", rewardId: "reward-1", title: "Hydrate", media: "audio", volume: 0.5, maxDurationMs: null, box: null },
    });

    const played = await fetch(`http://127.0.0.1:${port}/overlay/action-sound/${id}`);
    expect(played.status).toBe(200);
    expect(played.headers.get("content-type")).toBe("audio/wav");
    expect(played.headers.get("cache-control")).toBe("no-store");
    expect(Buffer.from(await played.arrayBuffer())).toEqual(Buffer.from(wav));
    expect((await fetch(`http://127.0.0.1:${port}/overlay/action-sound/${"ab".repeat(16)}`)).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${port}/overlay/action-sound/..%2Fetc%2Fpasswd`)).status).toBe(404);
    expect((await raw(port, `/overlay/action-sound/${id}`, { Host: "evil.example" })).status).toBe(403);
    expect((await raw(port, `/overlay/action-sound/${id}`, { Host: `127.0.0.1:${port}`, Origin: "https://evil.example" })).status).toBe(403);
    ws.close();
    await server.stop();
  });
});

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
