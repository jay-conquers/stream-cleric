import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../src/shared/logger";
import { McpAudit } from "../src/main/mcp-audit";
import {
  createMcpRouteHandler,
  syncMcpRoute,
  type McpConfirmer,
  type McpReadDesk,
} from "../src/main/mcp-server";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { confirmSentence, planMcpCall, type McpCall } from "../src/shared/mcp-policy";
import { planStreamEdits } from "../src/shared/stream-edit";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

/* ---- write-path harness (mirrors tests/mcp-settings-surface.test.ts) ---- */

const servers: OverlayServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

function mcpHeaders(token: string): Record<string, string> {
  return {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${token}`,
  };
}

function parseMcpBody(body: string): unknown {
  const trimmed = body.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return JSON.parse(trimmed) as unknown;
  const data = trimmed.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("");
  return data ? JSON.parse(data) as unknown : {};
}

function toolText(body: unknown): string {
  const result = body as { result?: { content?: { text?: string }[]; isError?: boolean } };
  return result.result?.content?.[0]?.text ?? JSON.stringify(body);
}

function toolIsError(body: unknown): boolean {
  return (body as { result?: { isError?: boolean } }).result?.isError === true;
}

async function raw(port: number, token: string, method: string, params: unknown = {}): Promise<{ status: number; body: unknown }> {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      method: "POST",
      path: "/mcp",
      headers: mcpHeaders(token),
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: parseMcpBody(Buffer.concat(chunks).toString("utf8")) }));
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

function desk(over: Partial<McpReadDesk> = {}): McpReadDesk {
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
    botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
    polls: async () => ({ announce: true, announceNote: "", showGraph: true, graphStyle: "horizontal", active: null, history: [] }),
    audit: async () => [],
    messageTarget: async () => "@someone",
    settings: async () => ({}),
    connections: async () => ({ status: {}, auth: {}, obs: null }),
    updateStatus: async () => ({ version: "0.38.0", mode: "inactive", phase: "idle", message: "", autoCheck: true }),
    blockedWords: async () => ({ words: [], bot: false, speech: false, ask: false }),
    saveSettings: async () => ({}),
    setUpdateAutoCheck: async () => ({ autoCheck: false }),
    saveBlockedWords: async (input) => input,
    ...over,
  };
}

async function start(options: { read?: McpReadDesk; confirm?: McpConfirmer; now?: () => number } = {}): Promise<{
  port: number;
  token: string;
  store: McpStore;
  audit: McpAudit;
}> {
  const dir = tempDir("cleric-mcp-fidelity-");
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const created = await store.create("Cursor");
  const audit = new McpAudit(dir);
  const log = new Logger(null);
  const server = new OverlayServer(() => [], log, { auth: testAuth() });
  servers.push(server);
  syncMcpRoute(server, true, createMcpRouteHandler({
    desk: options.read ?? desk(),
    tokens: () => store.records(),
    log,
    version: "0.38.0",
    confirm: options.confirm,
    audit,
    now: options.now,
  }));
  const port = await server.start(0);
  return { port, token: created.secret, store, audit };
}

/* ---- #613.1: sendTargets sentences name the merged state ---- */

describe("FW-2 #613.1 sendTargets merged destinations", () => {
  it("lists the merged destinations, not only the platforms this call turned on", () => {
    const call: McpCall = { tool: "settings_set", slice: "sendTargets", value: { twitch: false } };
    expect(confirmSentence("Cursor", call, "", { sendTargets: { twitch: false, youtube: true, kick: false } }))
      .toBe("Cursor wants to change which chat platforms typed messages go to: YouTube.");
  });

  it("says none only when the merged state has no destinations", () => {
    const call: McpCall = { tool: "settings_set", slice: "sendTargets", value: { twitch: false } };
    expect(confirmSentence("Cursor", call, "", { sendTargets: { twitch: false, youtube: false, kick: false } }))
      .toBe("Cursor wants to change which chat platforms typed messages go to: none.");
  });

  it("names the merged state through the write path, from the saved settings", async () => {
    let saved = { twitch: true, youtube: true, kick: false };
    const started = await start({
      read: desk({
        settings: async () => ({ sendTargets: saved }),
        saveSettings: async (patch) => {
          saved = { ...saved, ...(patch as { sendTargets?: Record<string, boolean> }).sendTargets };
          return { sendTargets: saved };
        },
      }),
      confirm: vi.fn<McpConfirmer>(async () => "allow"),
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { settings: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "settings_set",
      arguments: { slice: "sendTargets", value: { twitch: false } },
    });
    expect(toolIsError(response.body)).toBe(false);
    // With YouTube still saved on, the sentence must say messages still go to YouTube.
    expect(started.audit.recent()[0]?.summary).toContain("go to: YouTube");
  });
});

/* ---- #613.2: blocked_terms_set clauses describe the post-save state ---- */

describe("FW-2 #613.2 blocked_terms_set switch clauses", () => {
  it("describes each switch's post-save state, not 'Speech skips them' when speech is off", () => {
    const planned = planMcpCall("blocked_terms_set", { words: ["bad"], speech: false, ask: true });
    expect(planned.ok).toBe(true);
    if (planned.ok) {
      expect(confirmSentence("Cursor", planned.call, "", { blockedTerms: { bot: true, speech: true, ask: false } }))
        .toBe("Cursor wants to replace the shared blocked word list with 1 blocked word. The bot filter stays on, so chat containing them can be deleted, timed out, or banned. Speech reads them. Ask refuses questions containing them.");
    }
  });

  it("treats an omitted switch as unchanged from the saved state", () => {
    const planned = planMcpCall("blocked_terms_set", { words: ["bad"] });
    expect(planned.ok).toBe(true);
    if (planned.ok) {
      expect(confirmSentence("Cursor", planned.call, "", { blockedTerms: { bot: false, speech: true, ask: true } }))
        .toBe("Cursor wants to replace the shared blocked word list with 1 blocked word. The bot filter stays off. Speech skips them. Ask refuses questions containing them.");
    }
  });
});

/* ---- #613.3: stream_update keeps tags, names the category ---- */

describe("FW-2 #613.3 stream_update plan and sentence", () => {
  it("keeps the saved tags when a Twitch edit omits them", () => {
    const planned = planStreamEdits({
      enabled: ["twitch"],
      request: { applyAll: false, title: "", edits: [{ platform: "twitch", title: "New title" }] },
    });
    expect(planned).toEqual([{ platform: "twitch", title: "New title", gameId: undefined, tags: undefined }]);
  });

  it("names the category the way the app does when the desk resolves a name", () => {
    const planned = planMcpCall("stream_update", {
      applyAll: false,
      edits: [{ platform: "twitch", title: "New title", gameId: "509658" }],
    });
    expect(planned.ok).toBe(true);
    if (planned.ok) {
      expect(confirmSentence("Cursor", planned.call, "", { streamCategories: { "twitch:509658": "Just Chatting" } }))
        .toBe('Cursor wants to update twitch title to "New title" with category "Just Chatting".');
    }
  });
});

/* ---- #614: durable-effect saves name the payload ---- */

describe("FW-2 #614 payload-naming sentences", () => {
  it("names the webhook address, method, body, and chat text in actions_save", () => {
    const call: McpCall = {
      tool: "actions_save",
      name: "Raid thanks",
      steps: [
        { id: "webhook-1", type: "webhook", url: "https://hook.example/x", method: "POST", body: "thanks {user}" },
        { id: "chat-2", type: "chat", text: "Thanks for the raid!", platforms: ["twitch"] },
      ],
    };
    expect(confirmSentence("Cursor", call))
      .toBe('Cursor wants to create action "Raid thanks" with steps: webhook POST https://hook.example/x with body "thanks {user}", chat "Thanks for the raid!".');
  });

  it("names the reply text in command_save", () => {
    const call: McpCall = { tool: "command_save", name: "hi", response: "Hello {user}!" };
    expect(confirmSentence("Cursor", call))
      .toBe('Cursor wants to create bot command "hi" that replies "Hello {user}!".');
  });

  it("digests a long reply rather than silently truncating it", () => {
    const long = "x".repeat(120);
    const call: McpCall = { tool: "command_save", name: "hi", response: long };
    expect(confirmSentence("Cursor", call))
      .toBe(`Cursor wants to create bot command "hi" that replies "${"x".repeat(80)}… (120 chars)".`);
  });

  it("names the destinations, model, and persona text in ask_profiles_save", () => {
    const call: McpCall = {
      tool: "ask_profiles_save",
      command: "ask2",
      preset: "custom",
      model: "grok-4",
      baseUrl: "https://x.ai/v1",
      personas: [{ id: "jeeves", prompt: "Be kind.", cannedLines: ["Hello!"], blockedAnswer: "No." }],
    };
    expect(confirmSentence("Cursor", call, "", { name: "ask2", created: true }))
      .toBe('Cursor wants to create Ask profile "ask2": the command "ask2", the preset "custom", the model "grok-4", the base URL https://x.ai/v1, jeeves\'s prompt "Be kind.", jeeves\'s canned lines "Hello!", jeeves\'s blocked answer "No.".');
  });

  it("names the templates, enabled change, and media change in event_alerts_save", () => {
    const call: McpCall = {
      tool: "event_alerts_save",
      id: "follow",
      enabled: true,
      visualId: null,
      template: "{user} followed!",
      chatTemplate: "Say hi to {user}!",
    };
    expect(confirmSentence("Cursor", call))
      .toBe('Cursor wants to change the overlay alert for Follow: turn it on, template "{user} followed!", chat line "Say hi to {user}!", clear the visual.');
  });

  it("names every field in speech_settings_set, with no 'and N more'", () => {
    const call: McpCall = {
      tool: "speech_settings_set",
      settings: { maxChars: 300, volume: 50, cardShow: true, characterVoice: "morgan", cardColor: "#ffffff" },
    };
    expect(confirmSentence("Cursor", call))
      .toBe("Cursor wants to change the speech settings: the longest chat line, the volume, drawing the card, the character voice, the card text color.");
  });

  it("names the scene bindings themselves in layouts_scene_map_set", () => {
    const call: McpCall = {
      tool: "layouts_scene_map_set",
      map: [
        { sceneName: "Main", layoutId: "lay-main" },
        { sceneName: "BRB", layoutId: "lay-brb" },
      ],
    };
    expect(confirmSentence("Cursor", call, "", {
      sceneMap: [
        { sceneName: "Main", layoutName: "Main layout" },
        { sceneName: "BRB", layoutName: "Be right back" },
      ],
    })).toBe('Cursor wants to replace the overlay scene map: "Main" to "Main layout", "BRB" to "Be right back".');
  });

  it("names the resolution text in unban_request_resolve", () => {
    const call: McpCall = { tool: "unban_request_resolve", requestId: "req-1", decision: "approved", resolutionText: "Welcome back, friend!" };
    expect(confirmSentence("Cursor", call))
      .toBe('Cursor wants to approve this unban request. They will be able to chat again. The requester sees: "Welcome back, friend!".');
  });

  it("names the picks in highlights_selection_save", () => {
    const call: McpCall = { tool: "highlights_selection_save", runId: "run-1", candidateIds: ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"] };
    expect(confirmSentence("Cursor", call, "", { pickLabels: ["0:12–0:45", "1:05–1:20"] }))
      .toBe('Cursor wants to replace the picks for the highlights run "run-1": "0:12–0:45", "1:05–1:20".');
  });

  it("names the title lines in highlights_thumbnail_generate", () => {
    const call: McpCall = { tool: "highlights_thumbnail_generate", runId: "run-1", reelTitleLine: "Big win", vodTitleLine: "Full VOD" };
    expect(confirmSentence("Cursor", call))
      .toBe('Cursor wants to generate the two thumbnail options for the highlights run "run-1" from the title lines "Big win" and "Full VOD".');
  });
});

/* ---- #625: speech_settings_set refuses blockedWords ---- */

describe("FW-2 #625 blockedWords refusal", () => {
  it("refuses blockedWords with a pointer to blocked_terms_set", () => {
    const planned = planMcpCall("speech_settings_set", { blockedWords: ["bad"] });
    expect(planned.ok).toBe(false);
    if (!planned.ok) {
      expect(planned.refused).toBe(false);
      expect(planned.message).toBe("Blocked words are one shared list. Change them with blocked_terms_set, not this tool.");
    }
  });
});

/* ---- #609: confirmation skip reads the live token, not the arrival snapshot ---- */

describe("FW-2 #609 confirmation skip re-reads the token", () => {
  it("shows the dialog when act-without-asking was withdrawn before dispatch", async () => {
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    let storeRef: McpStore | null = null;
    let tokenId = "";
    const read = desk({
      bot: async () => {
        // Withdraw the opt-out mid-flight, after the request arrived.
        if (storeRef && tokenId) await storeRef.setOptOut(tokenId, { actWithoutAsking: false });
        return { commands: [], timers: [] };
      },
      saveCommand: async () => ({}),
    });
    const started = await start({ confirm, read });
    storeRef = started.store;
    tokenId = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(tokenId, { botconfig: true });
    await started.store.setOptOut(tokenId, { actWithoutAsking: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "command_save",
      arguments: { name: "hi", response: "Hello" },
    });
    expect(toolIsError(response.body)).toBe(false);
    // The dialog must have appeared: the skip decision saw the withdrawn opt-out.
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

/* ---- #615: polls end/cancel bind the poll at arrival ---- */

describe("FW-2 #615 polls identity binding", () => {
  it("refuses to end poll B when the dialog was approved for poll A", async () => {
    let active = { id: "poll-a", question: "Which game?", status: "running", options: [], total: 0 };
    const pollsEnd = vi.fn(async () => ({ ok: true }));
    const confirm = vi.fn<McpConfirmer>(async () => {
      active = { id: "poll-b", question: "Other?", status: "running", options: [], total: 0 };
      return "allow";
    });
    const started = await start({
      read: desk({
        polls: async () => ({ announce: true, announceNote: "", showGraph: true, graphStyle: "horizontal", active, history: [] }),
        pollsEnd,
        pollsCancel: vi.fn(async () => ({ ok: true })),
      }),
      confirm,
    });
    const response = await raw(started.port, started.token, "tools/call", { name: "polls_end", arguments: {} });
    expect(toolIsError(response.body)).toBe(true);
    expect(toolText(response.body)).toContain("The poll changed");
    expect(pollsEnd).not.toHaveBeenCalled();
  });

  it("ends the poll when it is still the one the dialog named", async () => {
    const active = { id: "poll-a", question: "Which game?", status: "running", options: [], total: 0 };
    const pollsEnd = vi.fn(async () => ({ ok: true }));
    const started = await start({
      read: desk({
        polls: async () => ({ announce: true, announceNote: "", showGraph: true, graphStyle: "horizontal", active, history: [] }),
        pollsEnd,
        pollsCancel: vi.fn(async () => ({ ok: true })),
      }),
      confirm: vi.fn<McpConfirmer>(async () => "allow"),
    });
    const response = await raw(started.port, started.token, "tools/call", { name: "polls_end", arguments: {} });
    expect(toolIsError(response.body)).toBe(false);
    expect(pollsEnd).toHaveBeenCalledTimes(1);
  });
});
