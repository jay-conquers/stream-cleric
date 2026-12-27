import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Logger } from "../src/main/logger";
import { McpService } from "../src/main/mcp-service";
import type { McpReadDesk } from "../src/main/mcp-server";
import { OverlayServer } from "../src/main/server";
import { flushDurableWrites } from "../src/shared/durable-write";
import { MCP_RATE_LIMITS } from "../src/shared/mcp-policy";
import { redactChat } from "../src/shared/mcp-tools";
import type { ChatMessage } from "../src/shared/types";
import { RawWs } from "./helpers/raw-ws";
import { tempDir } from "./helpers/tmp";
import { testAuth, testSigner } from "./helpers/overlay-auth";

const authSigner = testSigner();

const servers: OverlayServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

function message(index: number, over: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: `m${index}`,
    platform: "twitch",
    channel: "examplechannel",
    username: "ace-login",
    displayName: "Ace",
    authorId: "author-123",
    color: "#ffffff",
    badges: [{ kind: "sub", label: "Sub" }],
    segments: [{ type: "text", text: `line ${index}` }],
    plainText: `line ${index}`,
    timestamp: 1_700_000_000_000 + index,
    kind: "chat",
    ...over,
  };
}

function desk(): McpReadDesk {
  return {
    status: async () => ({}),
    liveValues: async () => ({}),
    events: async () => [],
    chat: async () => [],
    layouts: async () => ({}),
    actions: async () => ({ rules: [] }),
    redeems: async () => [],
    soundTimers: async () => [],
    tts: async () => ({ mode: "builtin", paused: false, queueLength: 0 }),
    bot: async () => ({ commands: [], timers: [] }),
    polls: async () => ({ announce: true, announceNote: "", showGraph: true, graphStyle: "horizontal", active: null, history: [] }),
    audit: async () => [],
  };
}

async function recent(port: number, token?: string): Promise<{ status: number; text: string; body: { messages?: unknown[]; error?: string } }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/chat/recent`, {
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  });
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as { messages?: unknown[]; error?: string } };
}

async function startWithService(messages: ChatMessage[]): Promise<{ service: McpService; port: number; dir: string }> {
  const dir = tempDir("cleric-mcp-chat-recent-");
  const log = new Logger(null);
  const server = new OverlayServer(() => messages, log, { auth: testAuth() });
  servers.push(server);
  const service = new McpService({
    dir,
    log,
    server,
    version: "0.37.4",
    desk: () => desk(),
  });
  const port = await server.start(0);
  return { service, port, dir };
}

describe("GET /api/chat/recent token gate", () => {
  it("answers 401 on a bare OverlayServer with no guard set", async () => {
    const server = new OverlayServer(() => [message(1)], new Logger(null), { auth: testAuth() });
    servers.push(server);
    const port = await server.start(0);
    const res = await recent(port, "anything");
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: "Unauthorized" });
  });

  it("answers the same 401 for a missing, wrong, and revoked token", async () => {
    const { service, port } = await startWithService([message(1)]);
    const created = await service.generate("Cursor");
    const revoked = await service.generate("Old assistant");
    const revokedId = revoked.state.tokens.find((token) => token.label === "Old assistant")?.id;
    expect(revokedId).toBeTruthy();
    await service.revoke(revokedId ?? "");

    const missing = await recent(port);
    const wrong = await recent(port, "wrong-token");
    const revokedRes = await recent(port, revoked.secret);

    for (const res of [missing, wrong, revokedRes]) {
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: "Unauthorized" });
    }
    expect(wrong.text).toBe(missing.text);
    expect(revokedRes.text).toBe(missing.text);

    const valid = await recent(port, created.secret);
    expect(valid.status).toBe(200);
  });

  it("answers the same 401 for an expired token, and does not count the refusal as a use", async () => {
    const { service, port } = await startWithService([message(1)]);
    const created = await service.generate("Cursor");
    const id = created.state.tokens[0]?.id ?? "";

    // With an expiry still ahead the token is accepted, and the request is a use.
    const until = Date.now() + 60_000;
    expect((await service.setExpiry(id, until)).tokens[0]?.expiresAt).toBe(until);
    expect((await recent(port, created.secret)).status).toBe(200);
    const usedAt = service.state().tokens[0]?.lastUsedAt;
    expect(usedAt).not.toBeNull();

    // An expired token is refused like a missing one, and the refusal is not a use.
    await service.setExpiry(id, Date.now() - 1);
    const missing = await recent(port);
    const expired = await recent(port, created.secret);
    for (const res of [missing, expired]) {
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: "Unauthorized" });
    }
    expect(expired.text).toBe(missing.text);
    expect(service.state().tokens[0]?.lastUsedAt).toBe(usedAt);

    // The token also expires by the clock passing its expiry, with nothing written after it.
    await service.setExpiry(id, Date.now() + 200);
    expect((await recent(port, created.secret)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await recent(port, created.secret)).status).toBe(401);
    expect(service.state().tokens[0]?.lastUsedAt).not.toBeNull();
  });

  it("answers 200 with the redacted shape for a valid token while the MCP switch is off", async () => {
    const { service, port } = await startWithService([message(1)]);
    expect(service.state().enabled).toBe(false);
    const created = await service.generate("Cursor");

    const res = await recent(port, created.secret);
    expect(res.status).toBe(200);
    expect(res.text).not.toContain("authorId");
    expect(res.text).not.toContain("badges");
    expect(res.text).not.toContain("segments");
    expect(res.text).not.toContain("username");
    expect(res.text).not.toContain("channel");
    expect(res.text).not.toContain("plainText");
    expect(res.text).not.toContain("ace-login");
    expect(res.text).not.toContain("examplechannel");
    expect(res.text).not.toContain("author-123");
    expect(res.body.messages).toEqual([{
      id: "m1",
      platform: "twitch",
      displayName: "Ace",
      text: "line 1",
      timestamp: 1_700_000_000_001,
    }]);
  });

  it("caps the redacted response at the 50 newest lines and omits desk-only and deleted lines", async () => {
    const messages = [
      ...Array.from({ length: 60 }, (_, index) => message(index)),
      message(999, { deskOnly: true, plainText: "desk only line", segments: [{ type: "text", text: "desk only line" }] }),
      message(998, { deleted: true, plainText: "deleted line", segments: [{ type: "text", text: "deleted line" }] }),
    ];
    const { service, port } = await startWithService(messages);
    const created = await service.generate("Cursor");

    const res = await recent(port, created.secret);
    expect(res.status).toBe(200);
    expect(res.text).not.toContain("desk only line");
    expect(res.text).not.toContain("deleted line");
    const lines = res.body.messages as { id: string; platform: string; displayName: string; text: string; timestamp: number }[];
    expect(lines).toHaveLength(50);
    expect(lines[0]?.id).toBe("m59");
    expect(lines[49]?.id).toBe("m10");
    for (const line of lines) {
      expect(Object.keys(line).sort()).toEqual(["displayName", "id", "platform", "text", "timestamp"]);
    }
  });
});

describe("GET /api/chat/recent rate bucket", () => {
  it("refuses a token's next read once it has reached the read limit inside the minute, and leaves another token unaffected", async () => {
    const { service, port } = await startWithService([message(1)]);
    const busy = await service.generate("Busy");
    const other = await service.generate("Other");
    const lastUsed = (label: string) => service.state().tokens.find((token) => token.label === label)?.lastUsedAt;
    expect(MCP_RATE_LIMITS.read).toBe(60);

    // Up to the limit every read of the same lines is answered, and each is a use.
    for (let read = 1; read <= MCP_RATE_LIMITS.read; read += 1) {
      expect((await recent(port, busy.secret)).status).toBe(200);
    }
    const usedAt = lastUsed("Busy");
    expect(usedAt).not.toBeNull();

    // The next read inside the minute is refused the way a request with no right to the data is, and the refusal is not a use.
    const limited = await recent(port, busy.secret);
    const missing = await recent(port);
    expect(limited.status).toBe(401);
    expect(limited.body).toEqual({ error: "Unauthorized" });
    expect(limited.text).toBe(missing.text);
    expect(lastUsed("Busy")).toBe(usedAt);

    // The bucket is that token's own. Another token's first read is still answered.
    expect((await recent(port, other.secret)).status).toBe(200);
    expect(lastUsed("Other")).not.toBeNull();
  });
});

describe("token last used", () => {
  async function mcp(port: number, token: string | undefined, body: string): Promise<Response> {
    return fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      body,
    });
  }

  it("marks a token when a request with its secret is accepted, at either door, and never when one is refused", async () => {
    const { service, port, dir } = await startWithService([message(1)]);
    const before = Date.now();
    const cursor = await service.generate("Cursor");
    const lastUsed = (label: string) => service.state().tokens.find((token) => token.label === label)?.lastUsedAt;

    // Reading the state for Settings is not a use. Neither is a refused request.
    expect(lastUsed("Cursor")).toBeNull();
    expect(lastUsed("Cursor")).toBeNull();
    expect((await recent(port)).status).toBe(401);
    expect((await recent(port, "wrong-token")).status).toBe(401);
    expect(lastUsed("Cursor")).toBeNull();

    // The recent-chat door takes the secret, so that request is a use.
    expect((await recent(port, cursor.secret)).status).toBe(200);
    const first = lastUsed("Cursor");
    expect(first).toBeGreaterThanOrEqual(before);
    // A later Settings read shows the same time and does not move it.
    expect(lastUsed("Cursor")).toBe(first);

    // The MCP door, on a token that has not been used yet.
    await service.setEnabled(true);
    const claude = await service.generate("Claude");
    expect((await mcp(port, undefined, "{}")).status).toBe(401);
    expect((await mcp(port, "wrong-token", "{}")).status).toBe(401);
    expect(lastUsed("Claude")).toBeNull();
    const listed = await mcp(port, claude.secret, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    expect(listed.status).toBe(200);
    expect(lastUsed("Claude")).toBeGreaterThanOrEqual(before);

    // Both uses reach the file. It stays version 1 and carries no secret.
    await flushDurableWrites();
    const file = fs.readFileSync(path.join(dir, "mcp.json"), "utf8");
    const saved = JSON.parse(file) as { version: number; tokens: { label: string; lastUsedAt?: number }[] };
    expect(saved.version).toBe(1);
    expect(saved.tokens.map((token) => token.label)).toEqual(["Cursor", "Claude"]);
    for (const token of saved.tokens) expect(token.lastUsedAt).toBeGreaterThanOrEqual(before);
    expect(file).not.toContain(cursor.secret);
    expect(file).not.toContain(claude.secret);
  });

  it("does not mark a token that was revoked before its secret was used again", async () => {
    const { service, port } = await startWithService([message(1)]);
    const created = await service.generate("Cursor");
    await service.revoke(created.state.tokens[0]?.id ?? "");
    expect((await recent(port, created.secret)).status).toBe(401);
    expect(service.state().tokens).toEqual([]);
    await service.setEnabled(true);
    expect((await mcp(port, created.secret, "{}")).status).toBe(401);
    expect(service.state().tokens).toEqual([]);
  });
});

describe("redactChat deleted lines", () => {
  it("produces no line for a deleted row", () => {
    const lines = redactChat([
      { id: "m1", platform: "twitch", displayName: "Ace", plainText: "normal line", timestamp: 1_700_000_000_001 },
      { id: "m2", platform: "twitch", displayName: "Ace", plainText: "deleted line", timestamp: 1_700_000_000_002, deleted: true },
    ]);
    expect(lines).toEqual([{
      id: "m1",
      platform: "twitch",
      displayName: "Ace",
      text: "normal line",
      timestamp: 1_700_000_000_001,
    }]);
    expect(JSON.stringify(lines)).not.toContain("deleted line");
  });
});

describe("WebSocket snapshot filter", () => {
  it("sends only the normal line in the snapshot frame", async () => {
    const messages = [
      message(1, { plainText: "normal line", segments: [{ type: "text", text: "normal line" }] }),
      message(2, { deskOnly: true, plainText: "desk only line", segments: [{ type: "text", text: "desk only line" }] }),
      message(3, { deleted: true, plainText: "deleted line", segments: [{ type: "text", text: "deleted line" }] }),
    ];
    const server = new OverlayServer(() => messages, new Logger(null), { auth: testAuth() });
    servers.push(server);
    const port = await server.start(0);
    const ws = await RawWs.connect(port, `/ws?ticket=${authSigner.mintSocketTicket("chat")}`);
    try {
      const snapshotText = () =>
        ws.frames().find((frame) => frame.opcode === 0x1 && frame.payload.toString("utf8").includes("\"type\":\"snapshot\""))?.payload.toString("utf8") ?? "";
      await ws.until(() => snapshotText() !== "");
      const frameText = snapshotText();
      expect(frameText).not.toContain("desk only line");
      expect(frameText).not.toContain("deleted line");
      const parsed = JSON.parse(frameText) as { type: string; messages: unknown[] };
      expect(parsed.type).toBe("snapshot");
      expect(parsed.messages).toHaveLength(1);
      expect(parsed.messages[0]).toEqual({
        id: "m1",
        platform: "twitch",
        displayName: "Ace",
        text: "normal line",
        timestamp: 1_700_000_000_001,
      });
      expect(frameText).not.toContain("authorId");
      expect(frameText).not.toContain("username");
      expect(frameText).not.toContain("plainText");
      expect(frameText).not.toContain("segments");
      expect(frameText).not.toContain("badges");
      expect(frameText).not.toContain("examplechannel");
    } finally {
      ws.destroy();
    }
  });
});
