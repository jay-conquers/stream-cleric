import { afterEach, describe, expect, it } from "vitest";
import { Logger } from "../src/main/logger";
import { McpService } from "../src/main/mcp-service";
import type { McpReadDesk } from "../src/main/mcp-server";
import { OverlayServer } from "../src/main/server";
import { redactChat } from "../src/shared/mcp-tools";
import type { ChatMessage } from "../src/shared/types";
import { RawWs } from "./helpers/raw-ws";
import { tempDir } from "./helpers/tmp";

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

async function startWithService(messages: ChatMessage[]): Promise<{ service: McpService; port: number }> {
  const dir = tempDir("cleric-mcp-chat-recent-");
  const log = new Logger(null);
  const server = new OverlayServer(() => messages, log);
  servers.push(server);
  const service = new McpService({
    dir,
    log,
    server,
    version: "0.37.4",
    desk: () => desk(),
  });
  const port = await server.start(0);
  return { service, port };
}

describe("GET /api/chat/recent token gate", () => {
  it("answers 401 on a bare OverlayServer with no guard set", async () => {
    const server = new OverlayServer(() => [message(1)], new Logger(null));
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
    const server = new OverlayServer(() => messages, new Logger(null));
    servers.push(server);
    const port = await server.start(0);
    const ws = await RawWs.connect(port, "/ws");
    try {
      const snapshotText = () =>
        ws.frames().find((frame) => frame.opcode === 0x1 && frame.payload.toString("utf8").includes("\"type\":\"snapshot\""))?.payload.toString("utf8") ?? "";
      await ws.until(() => snapshotText() !== "");
      const frameText = snapshotText();
      expect(frameText).not.toContain("desk only line");
      expect(frameText).not.toContain("deleted line");
      const parsed = JSON.parse(frameText) as { type: string; messages: ChatMessage[] };
      expect(parsed.type).toBe("snapshot");
      expect(parsed.messages).toHaveLength(1);
      expect(parsed.messages[0]?.id).toBe("m1");
      expect(parsed.messages[0]?.plainText).toBe("normal line");
    } finally {
      ws.destroy();
    }
  });
});
