import { createHash, createHmac } from "node:crypto";
import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { Logger } from "../src/main/logger";
import { createMcpRouteHandler, mediaIdForPath, syncMcpRoute, type McpReadDesk } from "../src/main/mcp-server";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { MCP_ACT_WARNING, MCP_CATEGORIES } from "../src/shared/mcp";
import { scrubPublicText } from "../src/shared/event-frame";
import { flushDurableWrites } from "../src/shared/durable-write";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

/**
 * FW-7 claims and scrubbing probes, re-materialized from the adversarial pass:
 *
 * #616 — the Settings copy and the act-without-asking warning must describe
 * the shipped live class (every authenticated token), not a grant that does
 * not gate those tools.
 * #623 — a client-facing MCP error must not carry the bot-server origin or
 * the external TTS base URL.
 * #624 — the public scrubber must also remove punctuation-attached absolute
 * paths and relative file paths.
 * #631 — media and source ids must not be a local path-confirmation oracle.
 * #632 is covered in tests/mcp-stdio.test.ts, where the shim runs.
 */

const servers: OverlayServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

function category(key: string) {
  const row = MCP_CATEGORIES.find((item) => item.key === key);
  if (!row) throw new Error(`No category ${key}`);
  return row;
}

describe("#616 settings copy and the act warning", () => {
  it("describes the live highlights powers as always on for any token", () => {
    const highlights = category("highlights");
    // The live tools are not behind this grant: start, cancel, retry, review
    // start/render, and thumbnail generation go to every authenticated token.
    expect(highlights.detail).toContain("always on for any token");
    expect(highlights.detail).toContain("Starting, cancelling, or retrying");
    expect(highlights.detail).toContain("starting or rendering its review");
    expect(highlights.detail).toContain("generating thumbnails");
    // Discard is gated by Deletes, not Highlights.
    expect(highlights.detail).not.toContain("discard");
    expect(category("deletes").detail).toContain("highlights run");
  });

  it("describes the live overlay powers as always on for any token", () => {
    const overlays = category("overlays");
    expect(overlays.detail).toContain("always on for any token");
    expect(overlays.detail).toContain("Testing an alert");
    expect(overlays.detail).toContain("pressing a widget's button");
    expect(overlays.detail).toContain("resetting a goal");
    expect(overlays.detail).toContain("starting, pausing, or resetting a timer");
    // The toggle covers changing the saved alerts, not testing them.
    expect(overlays.detail).toContain("Change the saved event alerts");
    expect(overlays.detail).not.toContain("Change or test the saved event alerts");
  });

  it("keeps the one category-gated live tool's copy consistent with FW-4", () => {
    // ask_test is live and gated by Speech (#626); the Speech detail already says so.
    expect(category("speech").detail).toContain("test one profile with a question");
    for (const row of MCP_CATEGORIES) {
      if (row.key === "speech") continue;
      expect(row.detail).not.toContain("test one profile with a question");
    }
  });

  it("names every read and always-on power the category grants gate, and the thumbnail approval caveat", () => {
    // Reads gated by a category: the unban queue (Moderation), Ask memory (Speech), and the audit log (Safety, #618).
    expect(category("moderation").detail).toContain("read and decide pending unban requests");
    expect(category("speech").detail).toContain("read or clear one profile's stored memory");
    expect(category("safety").detail).toContain("read the assistant audit log");
    // The one guarded Channel tool beyond stream edits and redeems.
    expect(category("channel").detail).toContain("post in chat as you");
    // Live powers that are always on but were not named before FW-8.
    expect(category("overlays").detail).toContain("showing a saved layout");
    expect(category("settings").detail).toContain("cancelling, rerunning");
    // #611: generation is frozen once approval lands (a reject returns the review to draft).
    expect(category("highlights").detail).toContain("generating thumbnails before approval");
  });

  it("names every kind of call that can run without a dialog, including the powers the probe found missing", () => {
    for (const phrase of [
      "Post/pin",
      "speak as bot/you",
      "panic",
      "pause",
      "resume",
      "skip",
      "marker",
      "layouts",
      "scenes",
      "delete Ask profiles",
      "sounds",
      "thumbnails",
      "no confirmation",
    ]) {
      expect(MCP_ACT_WARNING, phrase).toContain(phrase);
    }
    expect(MCP_ACT_WARNING.length).toBeLessThanOrEqual(600);
    expect(MCP_ACT_WARNING).not.toContain("\n");
  });
});

describe("#623 client error scrubbing", () => {
  it("does not let the bot-server origin reach the agent through bot_state_read", async () => {
    const started = await start({
      bot: async () => {
        throw new Error("Can't reach the bot server at https://bot.example.com.");
      },
    });
    const text = await call(started, "bot_state_read");
    expect(text).toContain("Can't reach the bot server");
    expect(text).not.toContain("bot.example.com");
    expect(text).not.toContain("https://");
  });

  it("does not let the external TTS base URL reach the agent through tts_status", async () => {
    const started = await start({
      tts: async () => {
        throw new Error("Can't reach the external TTS service at http://127.0.0.1:17761.");
      },
    });
    const text = await call(started, "tts_status");
    expect(text).toContain("Can't reach the external TTS service");
    expect(text).not.toContain("127.0.0.1:17761");
    expect(text).not.toContain("http://");
  });
});

describe("#624 punctuation-attached and relative paths", () => {
  it("removes absolute paths that touch a quote or an equals sign", () => {
    expect(scrubPublicText('check "/Users/alice/secret.wav" now', 200)).not.toContain("/Users");
    expect(scrubPublicText('check "/Users/alice/secret.wav" now', 200)).not.toContain("secret.wav");
    expect(scrubPublicText("x=/Users/alice/movie.mp4", 200)).not.toContain("/Users");
    expect(scrubPublicText("x=/Users/alice/movie.mp4", 200)).not.toContain("movie.mp4");
    // The already-working space-prefixed form stays covered.
    expect(scrubPublicText("saved /Users/alice/secret.wav now", 200)).not.toContain("/Users");
  });

  it("removes relative path shapes with a file extension", () => {
    for (const value of [
      "recordings/2026/clip.mp4",
      "see recordings/2026/clip.mp4 now",
      "see ./recordings/2026/clip.mp4 now",
      "see ../recordings/2026/clip.mp4 now",
    ]) {
      expect(scrubPublicText(value, 200), value).not.toContain("clip.mp4");
      expect(scrubPublicText(value, 200), value).not.toContain("recordings");
    }
  });

  it("removes relative media paths that have no file extension (#851)", () => {
    for (const value of [
      "the copied media/pool-abc here",
      "the folder sources/s1/segments here",
      "the tail recordings/2026/chunks here",
      "reach ../recordings/x here",
    ]) {
      const cleaned = scrubPublicText(value, 200);
      expect(cleaned, value).not.toContain("media/");
      expect(cleaned, value).not.toContain("sources/");
      expect(cleaned, value).not.toContain("recordings/");
      expect(cleaned, value).toContain("here");
    }
  });

  it("leaves dates, ratios, slash prose, and the absolute/Windows rules as they were (#851)", () => {
    for (const value of [
      "the date 12/27 and the fraction 3/4",
      "the ratio 24/7 and 1/2.5",
      "read and/or write",
    ]) {
      expect(scrubPublicText(value, 200), value).toBe(value);
    }
    expect(scrubPublicText("saved /Users/alice/secret.wav now", 200)).not.toContain("/Users");
    expect(scrubPublicText("open C:\\Users\\alice\\clip.mp4 now", 200)).not.toContain("Users");
    expect(scrubPublicText("the copied media/pool-abc.jpg here", 200)).not.toContain("pool-abc");
  });

  it("leaves ordinary prose and the existing URL rule alone", () => {
    for (const value of [
      "the date 12/24/2026 and the fraction 3/4",
      "read and/or write",
      "version v1.2.3 and 1.2.3",
      "the ratio 24/7 and 1/2.5",
    ]) {
      expect(scrubPublicText(value, 200), value).toBe(value);
    }
    const link = scrubPublicText("see https://example.com/a/b now", 200);
    expect(link).not.toContain("example.com");
    expect(link).toContain("see");
    expect(link).toContain("now");
  });
});

describe("#631 media ids are not a path-confirmation oracle", () => {
  it("does not equal the plain SHA-256 of the path", () => {
    const value = "/Users/alice/Videos/highlight.mp4";
    const oracle = createHash("sha256").update(value, "utf8").digest("hex").slice(0, 16);
    expect(mediaIdForPath(value)).not.toBe(oracle);
  });

  it("keeps ids stable within one install and different across installs", async () => {
    const dir = tempDir("cleric-fw7-install-");
    const first = new McpStore(dir);
    const secret = (first as unknown as { installSecret?: () => string }).installSecret?.();
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    await flushDurableWrites();
    const value = "/Users/alice/Videos/highlight.mp4";
    const id = mediaIdForPath(value);
    expect(mediaIdForPath(value)).toBe(id);

    const second = new McpStore(dir);
    expect((second as unknown as { installSecret?: () => string }).installSecret?.()).toBe(secret);
    expect(mediaIdForPath(value)).toBe(id);

    const other = new McpStore(tempDir("cleric-fw7-install-other-"));
    expect((other as unknown as { installSecret?: () => string }).installSecret?.()).not.toBe(secret);
  });
});

describe("#632 desk health proof", () => {
  it("carries a fresh challenge and a proof the shim can check with its own token", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    servers.push(server);
    const proofServer = server as unknown as { setHealthProof?: (fn: (challenge: string) => string[]) => void };
    expect(proofServer.setHealthProof).toBeTypeOf("function");
    if (!proofServer.setHealthProof) return;
    const token = "fw7-health-token";
    const digest = createHash("sha256").update(token).digest("hex");
    let seen = "";
    proofServer.setHealthProof((challenge) => {
      seen = challenge;
      return [createHmac("sha256", digest).update(challenge).digest("hex")];
    });
    const port = await server.start(0);
    const body = await fetchJson(port, "/health");
    expect(body).toMatchObject({ ok: true, service: "stream-cleric" });
    expect(body.challenge).toMatch(/^[0-9a-f]{64}$/);
    expect(body.challenge).toBe(seen);
    expect(body.proofs).toEqual([createHmac("sha256", digest).update(body.challenge as string).digest("hex")]);

    // A different request gets a different challenge, so a recorded proof is not replayable.
    const next = await fetchJson(port, "/health");
    expect(next.challenge).not.toBe(body.challenge);
  });
});

interface Started {
  port: number;
  secret: string;
}

async function start(over: Partial<McpReadDesk>): Promise<Started> {
  const dir = tempDir("cleric-fw7-");
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const created = await store.create("Probe");
  const log = new Logger(null);
  const server = new OverlayServer(() => [], log, { auth: testAuth() });
  servers.push(server);
  const handler = createMcpRouteHandler({
    desk: over as McpReadDesk,
    tokens: () => store.records(),
    log,
    version: "0.40.2",
    enabled: () => store.enabled(),
  });
  syncMcpRoute(server, true, handler);
  const port = await server.start(0);
  return { port, secret: created.secret };
}

async function call(started: Started, name: string, args: unknown = {}): Promise<string> {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  const reply = await request(started.port, "/mcp", "POST", body, {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${started.secret}`,
  });
  const parsed = parseMcpBody(reply.text) as {
    result?: { content?: { text?: string }[] };
    error?: { message?: string };
  };
  return parsed.result?.content?.[0]?.text ?? parsed.error?.message ?? reply.text;
}

/** The SDK may answer a POST as JSON or as one SSE event. Tests read either. */
function parseMcpBody(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return JSON.parse(trimmed) as unknown;
  const data = trimmed.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("");
  return data ? JSON.parse(data) as unknown : {};
}

function request(port: number, path: string, method: string, body: string, headers: Record<string, string>): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

async function fetchJson(port: number, path: string): Promise<Record<string, unknown>> {
  const reply = await request(port, path, "GET", "", { accept: "application/json" });
  return JSON.parse(reply.text) as Record<string, unknown>;
}
