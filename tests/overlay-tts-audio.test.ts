import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ChatBus } from "../src/main/chat-bus";
import { DeskHost } from "../src/main/desk-host";
import { Logger } from "../src/shared/logger";
import { OverlayServer } from "../src/main/server";
import { ChatOverlayEngine } from "../src/main/stages/chat";
import { SettingsStore } from "../src/main/settings";
import type { AppContext } from "../src/main/stages/types";
import { BuiltinQueue } from "../src/main/tts/builtin-queue";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import { testAuth, testSigner } from "./helpers/overlay-auth";

const authSigner = testSigner();

const dirs: string[] = [];
const servers: OverlayServer[] = [];
const engines: ChatOverlayEngine[] = [];

afterEach(async () => {
  for (const engine of engines.splice(0)) await engine.stop();
  for (const server of servers.splice(0)) await server.stop();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function fakeContext(dir: string, chat: ChatBus, server: OverlayServer): AppContext {
  return {
    host: new DeskHost(),
    log: new Logger(null),
    settings: new SettingsStore(dir),
    tokens: {} as AppContext["tokens"],
    chat,
    server,
    helix: {} as AppContext["helix"],
    auth: {} as AppContext["auth"],
    emit: () => {},
    version: "0.3.2",
    badgeImage: () => null,
  };
}

describe("TTS clip ids (#804)", () => {
  it("mints unguessable, non-sequential line ids", () => {
    const queue = new BuiltinQueue(() => DEFAULT_BUILTIN_TTS);
    const a = queue.offer({ platform: "twitch", user: "a", text: "hello" }, 1);
    const b = queue.offer({ platform: "twitch", user: "b", text: "world" }, 2);
    const c = queue.offer({ platform: "twitch", user: "c", text: "third" }, 3);
    expect(a.ok && b.ok && c.ok).toBe(true);
    if (!a.ok || !b.ok || !c.ok) return;
    const ids = [a.id, b.id, c.id];
    for (const id of ids) expect(id).toMatch(/^tts-[A-Za-z0-9_-]{12}$/);
    // Distinct and unpredictable — not a count-up sequence.
    expect(new Set(ids).size).toBe(3);
  });
});

describe("TTS audio route ticket (#804)", () => {
  it("401s without a ticket, 401s a wrong-scope ticket, and serves with a valid tts ticket", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-tts-audio-"));
    dirs.push(dir);
    const bus = new ChatBus();
    const server = new OverlayServer(() => bus.messages, new Logger(null), { auth: testAuth() });
    servers.push(server);
    const port = await server.start(0);
    const engine = new ChatOverlayEngine(fakeContext(dir, bus, server));
    engines.push(engine);
    await engine.start();

    const id = "tts-plantedclip000";
    (engine as unknown as { clips: Map<string, Buffer> }).clips.set(id, Buffer.from("RIFF....WAVE"));

    const base = `http://127.0.0.1:${port}/overlay/tts-audio/${id}`;
    expect((await fetch(base)).status).toBe(401);
    expect((await fetch(`${base}?ticket=${authSigner.mintSocketTicket("chat")}`)).status).toBe(401);

    const ok = await fetch(`${base}?ticket=${authSigner.mintSocketTicket("tts")}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("audio/wav");
    expect(await ok.arrayBuffer()).toEqual(Buffer.from("RIFF....WAVE").buffer);
  });
});
