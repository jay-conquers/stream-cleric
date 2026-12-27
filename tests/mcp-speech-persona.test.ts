import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../src/shared/logger";
import { McpAudit } from "../src/main/mcp-audit";
import {
  createMcpRouteHandler,
  syncMcpRoute,
  MCP_ASK_PERSONA_MISSING,
  MCP_ASK_PROFILE_MISSING,
  type McpConfirmer,
  type McpReadDesk,
} from "../src/main/mcp-server";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import { ASK_ANSWER_CHARS_MAX } from "../src/shared/ask-ai";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

const servers: OverlayServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

/** A key-shaped string a profile could never hold, planted where a fixture can. */
const PLANTED_KEY = "sk-live-PLANTED000000000000000000000000";
/** A hook secret-shaped string, planted beside the key. */
const PLANTED_HOOK_SECRET = "whsec_PLANTED000000000000000";
/** A saved base address: it is the reuse universe, and it must never be echoed. */
const SAVED_BASE = "https://ask.example.invalid/v1/chat/completions";
/** A saved webhook address, same rule. */
const SAVED_HOOK = "https://hook.example.invalid/ask";
/** A file path a profile or a voice row could carry. */
const PLANTED_PATH = "/Users/someone/voices/morgan.pth";

function askProfile(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "ask",
    enabled: true,
    command: "ask",
    preset: "custom",
    baseUrl: SAVED_BASE,
    webhookUrl: SAVED_HOOK,
    model: "grok-4",
    memoryEnabled: true,
    memoryExchanges: 5,
    memoryFacts: 3,
    memoryChars: 800,
    personas: [{
      id: "jeeves",
      name: "Jeeves",
      prompt: "Answer in one dry sentence.",
      voice: "",
      voiceModel: PLANTED_PATH,
      characterVoice: "",
      aliases: [],
      model: "",
      temperature: null,
      answerWords: null,
      varietyCount: null,
      jokeChance: 0,
      jokeHint: "",
      cranky: false,
      walkbackStyles: [],
      variables: [],
      avoidPhrases: null,
      cannedLines: null,
      blockedAnswer: null,
    }],
    ...over,
  };
}

function screenOf(profiles: Record<string, unknown>[] = [askProfile()], facts: string[] = ["They like tea."]): unknown {
  return {
    profiles: profiles.map((profile) => ({
      profile,
      keySaved: true,
      hookSaved: true,
      voiceNote: `A key is saved. ${PLANTED_KEY}`,
      recall: { exchanges: 2, facts },
      spend: { spent: 0, remaining: null, warn: false },
      status: `Ready. ${PLANTED_HOOK_SECRET}`,
    })),
    voices: [],
    message: "",
  };
}

/** The speech panel the desk answers with. `builtin` is a whole settings row. */
function panel(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mode: "builtin",
    ok: true,
    baseUrl: "",
    error: "",
    state: null,
    shortcuts: { enabled: false, supported: false, detail: "" },
    builtin: {
      ...DEFAULT_BUILTIN_TTS,
      piperBin: "/usr/local/bin/piper",
      modelPath: "/Users/someone/models/voice.onnx",
      cardImagePath: "/Users/someone/cards/card.png",
      characterVoicesDir: "/Users/someone/voices",
      ...over,
    },
    speakers: [],
    library: { phase: "idle", received: 0, total: 0, message: "", installed: [] },
    catalog: [],
    characters: {
      folder: "/Users/someone/voices",
      runtime: { phase: "idle", message: "", device: "", sizeMb: 0 },
      voices: [
        { id: "morgan", label: "Morgan", status: "ready", note: "" },
        { id: "bandit", label: "Bandit", status: "needs-setup", note: "Needs setup" },
      ],
      lastNote: "",
    },
  };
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
    tts: async () => panel(),
    bot: async () => ({ commands: [], timers: [] }),
    botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
    polls: async () => ({ announce: true, announceNote: "", showGraph: true, graphStyle: "horizontal", active: null, history: [] }),
    audit: async () => [],
    askProfiles: () => screenOf(),
    testAskText: async () => "The dragon is east.",
    messageTarget: async () => "@someone",
    ...over,
  };
}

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

function toolNames(body: unknown): string[] {
  const result = (body as { result?: { tools?: { name?: string }[] } }).result;
  return (result?.tools ?? []).map((tool) => tool.name ?? "");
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

async function start(options: { read?: McpReadDesk; confirm?: McpConfirmer } = {}): Promise<{
  port: number;
  token: string;
  store: McpStore;
  audit: McpAudit;
  desk: McpReadDesk;
}> {
  const dir = tempDir("cleric-mcp-speech-");
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const created = await store.create("Cursor");
  const audit = new McpAudit(dir);
  const log = new Logger(null);
  const server = new OverlayServer(() => [], log, { auth: testAuth() });
  servers.push(server);
  const read = options.read ?? desk();
  syncMcpRoute(server, true, createMcpRouteHandler({
    desk: read,
    tokens: () => store.records(),
    log,
    version: "0.38.0",
    confirm: options.confirm,
    audit,
  }));
  const port = await server.start(0);
  return { port, token: created.secret, store, audit, desk: read };
}

/** Grant one category to the only token, and turn its confirmation off is not needed: each test says Allow. */
async function grant(store: McpStore, patch: Record<string, boolean>): Promise<void> {
  const id = store.state().tokens[0]?.id ?? "";
  await store.setGrants(id, patch);
}

function allow(): McpConfirmer {
  return async () => "allow";
}

/** One detail object off an audit row, as a plain record. */
function part(row: unknown, key: "before" | "after" | "args"): Record<string, unknown> {
  const record = row && typeof row === "object" ? row as Record<string, unknown> : {};
  const value = record[key];
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

/** Every audit row of one tool, as text, for the "nothing leaks" assertions. */
function auditText(audit: McpAudit): string {
  return JSON.stringify(audit.recent());
}

describe("mcp speech settings", () => {
  it("reads the built-in settings field by field with no path in any field", async () => {
    const started = await start();
    const read = JSON.parse(toolText((await raw(started.port, started.token, "tools/call", { name: "speech_settings_read", arguments: {} })).body)) as Record<string, unknown>;
    // The stored settings are rebuilt, so every non-path field is there.
    expect(read.mode).toBe("builtin");
    expect(read.maxChars).toBe(DEFAULT_BUILTIN_TTS.maxChars);
    expect(read.characterVoice).toBe("");
    // The four path fields are absent, not blanked, and none of the planted paths appears anywhere.
    for (const key of ["piperBin", "modelPath", "cardImagePath", "characterVoicesDir"]) {
      expect(key in read, `${key} must be absent`).toBe(false);
    }
    const text = JSON.stringify(read);
    expect(text).not.toContain("/usr/local/bin/piper");
    expect(text).not.toContain("/Users/someone");
    expect(text).not.toContain(".onnx");
    expect(text).not.toContain(".png");
  });

  it("reads the character voices with their ids and state, and no folder or model path", async () => {
    const started = await start();
    const read = JSON.parse(toolText((await raw(started.port, started.token, "tools/call", { name: "character_voices_read", arguments: {} })).body)) as {
      enabled: boolean;
      selected: string;
      voices: { id: string; name: string; status: string }[];
    };
    expect(read.enabled).toBe(true);
    expect(read.selected).toBe("");
    expect(read.voices).toEqual([
      { id: "morgan", name: "Morgan", status: "ready" },
      { id: "bandit", name: "Bandit", status: "needs-setup" },
    ]);
    const text = JSON.stringify(read);
    expect(text).not.toContain("/Users/someone");
    expect(text).not.toContain("voices/");
  });

  it("sets characterVoicePrecision through the app's own save entry and audits both sides", async () => {
    const saveSpeechSettings = vi.fn(async (patch: unknown) => panel(patch as Record<string, unknown>));
    const confirm = vi.fn<McpConfirmer>(allow());
    const started = await start({ read: desk({ saveSpeechSettings }), confirm });
    await grant(started.store, { speech: true });

    const response = await raw(started.port, started.token, "tools/call", {
      name: "speech_settings_set",
      arguments: { characterVoicePrecision: "fp16" },
    });
    expect(toolIsError(response.body)).toBe(false);
    expect(saveSpeechSettings).toHaveBeenCalledWith({ characterVoicePrecision: "fp16" });
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to change the speech settings: the character precision.");
    const row = started.audit.recent()[0];
    expect(row).toMatchObject({ tool: "speech_settings_set", result: "ok", confirm: "allowed" });
    expect(part(row, "before").characterVoicePrecision).toBe("fp32");
    expect(part(row, "after").characterVoicePrecision).toBe("fp16");
  });

  it("refuses every file path field as an argument, naming it and carrying no path", async () => {
    const saveSpeechSettings = vi.fn(async (patch: unknown) => panel(patch as Record<string, unknown>));
    const confirm = vi.fn<McpConfirmer>(allow());
    const started = await start({ read: desk({ saveSpeechSettings }), confirm });
    await grant(started.store, { speech: true });
    for (const key of ["piperBin", "modelPath", "cardImagePath", "characterVoicesDir"]) {
      const response = await raw(started.port, started.token, "tools/call", {
        name: "speech_settings_set",
        arguments: { [key]: PLANTED_PATH },
      });
      const text = toolText(response.body);
      expect(text, key).toContain(key);
      expect(text, key).not.toContain(PLANTED_PATH);
      expect(text, key).not.toContain("/Users/someone");
    }
    expect(confirm).not.toHaveBeenCalled();
    expect(saveSpeechSettings).not.toHaveBeenCalled();
  });

  it("refuses a voice id that is not installed before the dialog and again at dispatch", async () => {
    let characters = panel().characters as Record<string, unknown>;
    const saveSpeechSettings = vi.fn(async (patch: unknown) => panel(patch as Record<string, unknown>));
    const confirm = vi.fn<McpConfirmer>(async () => {
      // The voice leaves the folder while the dialog is open.
      characters = { ...characters, voices: [] };
      return "allow";
    });
    const started = await start({
      read: desk({
        tts: async () => ({ ...panel(), characters }),
        saveSpeechSettings,
      }),
      confirm,
    });
    await grant(started.store, { speech: true });

    const unknown = await raw(started.port, started.token, "tools/call", {
      name: "speech_settings_set",
      arguments: { characterVoice: "ghost" },
    });
    expect(toolText(unknown.body)).toBe("There is no saved voice named \"ghost\". Saved voices: \"Morgan\", \"Bandit\".");
    expect(confirm).not.toHaveBeenCalled();
    expect(saveSpeechSettings).not.toHaveBeenCalled();

    const vanished = await raw(started.port, started.token, "tools/call", {
      name: "speech_settings_set",
      arguments: { characterVoice: "morgan" },
    });
    expect(toolText(vanished.body)).toBe("There is no saved voice named \"morgan\". No saved voices are set up yet.");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(saveSpeechSettings).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "speech_settings_set", result: "error", confirm: "allowed" });
  });

  it("reaches the desk with the resolved installed voice id", async () => {
    const saveSpeechSettings = vi.fn(async (patch: unknown) => panel(patch as Record<string, unknown>));
    const confirm = vi.fn<McpConfirmer>(allow());
    const started = await start({ read: desk({ saveSpeechSettings }), confirm });
    await grant(started.store, { speech: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "speech_settings_set",
      arguments: { characterVoice: "morgan", characterVoiceEngineEnabled: true },
    });
    expect(toolIsError(response.body)).toBe(false);
    expect(saveSpeechSettings).toHaveBeenCalledWith({ characterVoice: "morgan", characterVoiceEngineEnabled: true });
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to change the speech settings: the character voice, the character-voice engine.");
    expect(part(started.audit.recent()[0], "after").characterVoice).toBe("morgan");
  });

  it("hides the speech tools until the speech grant is on", async () => {
    const started = await start();
    const before = toolNames((await raw(started.port, started.token, "tools/list")).body);
    expect(before).not.toContain("speech_settings_set");
    await grant(started.store, { speech: true });
    const after = toolNames((await raw(started.port, started.token, "tools/list")).body);
    expect(after).toContain("speech_settings_set");
    expect(after).toContain("ask_profiles_save");
    expect(after).toContain("ask_memory_clear");
    expect(after).toContain("ask_memory_read");
    expect(after).toContain("ask_profiles_read");
    expect(after).toContain("speech_settings_read");
    expect(after).toContain("character_voices_read");
    // The Ask profile delete belongs to the deletes grant, not to speech.
    expect(after).not.toContain("ask_profiles_delete");
    await grant(started.store, { deletes: true });
    expect(toolNames((await raw(started.port, started.token, "tools/list")).body)).toContain("ask_profiles_delete");
  });
});

describe("mcp Ask profiles", () => {
  it("reads the profiles field by field: no web address value and no key anywhere", async () => {
    const started = await start();
    const response = await raw(started.port, started.token, "tools/call", { name: "ask_profiles_read", arguments: {} });
    const text = toolText(response.body);
    const rows = JSON.parse(text) as {
      id: string;
      name: string;
      preset: string;
      model: string;
      baseUrlSet: boolean;
      webhookUrlSet: boolean;
      personas: { id: string; name: string; prompt: string }[];
      memory: Record<string, unknown>;
    }[];
    expect(rows[0]).toMatchObject({
      id: "ask",
      name: "ask",
      preset: "custom",
      model: "grok-4",
      baseUrlSet: true,
      webhookUrlSet: true,
      memory: { enabled: true, exchanges: 5, facts: 3, chars: 800 },
    });
    expect(rows[0]?.personas[0]).toMatchObject({ id: "jeeves", name: "Jeeves", prompt: "Answer in one dry sentence." });
    // The key, the hook secret, the two addresses, and the persona's voice model path never cross.
    for (const secret of [PLANTED_KEY, PLANTED_HOOK_SECRET, SAVED_BASE, SAVED_HOOK, PLANTED_PATH, "somebody@example.com"]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toContain("voiceModel");
  });

  it("creates a profile through the app's save entry with the exact patch, and never a key", async () => {
    const saveAskProfile = vi.fn(async (_profile: unknown) => screenOf([askProfile({ id: "ask2", command: "ask2" })]));
    const confirm = vi.fn<McpConfirmer>(allow());
    const started = await start({ read: desk({ saveAskProfile }), confirm });
    await grant(started.store, { speech: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "ask_profiles_save",
      arguments: {
        command: "!ask2",
        preset: "custom",
        model: "grok-4",
        memory: { enabled: true, exchanges: 4 },
        personas: [{ name: "Morgan", prompt: "Answer like a tired pirate." }],
      },
    });
    expect(toolIsError(response.body)).toBe(false);
    const saved = saveAskProfile.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(saved.id).toBe("ask2");
    expect(saved.command).toBe("ask2");
    expect(saved.preset).toBe("custom");
    expect(saved.model).toBe("grok-4");
    expect(saved.memoryEnabled).toBe(true);
    expect(saved.memoryExchanges).toBe(4);
    expect((saved.personas as Record<string, unknown>[])[0]).toMatchObject({ name: "Morgan", prompt: "Answer like a tired pirate." });
    // A brand-new profile's other fields come from the app's own defaults.
    expect(saved.enabled).toBe(true);
    expect(saved.output).toBe("audio");
    expect("apiKey" in saved).toBe(false);
    expect(JSON.stringify(saved)).not.toContain(PLANTED_KEY);
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to create Ask profile \"ask2\": the command \"ask2\", the preset \"custom\", the model \"grok-4\", the memory settings, Morgan's prompt \"Answer like a tired pirate.\", Morgan's other settings.");
    expect(JSON.stringify(started.audit.recent())).not.toContain(PLANTED_KEY);
    const row = started.audit.recent()[0];
    expect(row).toMatchObject({ tool: "ask_profiles_save", result: "ok", confirm: "allowed", before: null });
    expect(part(row, "after").id).toBe("ask2");
  });

  it("edits a profile with a partial merge, keeping every field the call leaves out", async () => {
    const saveAskProfile = vi.fn(async (_profile: unknown) => screenOf([askProfile({ model: "grok-5" })]));
    const confirm = vi.fn<McpConfirmer>(allow());
    const started = await start({ read: desk({ saveAskProfile }), confirm });
    await grant(started.store, { speech: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "ask_profiles_save",
      arguments: { id: "ask", model: "grok-5", personas: [{ id: "jeeves", name: "Benson" }] },
    });
    expect(toolIsError(response.body)).toBe(false);
    const saved = saveAskProfile.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(saved.model).toBe("grok-5");
    // Everything the call left out survives the merge.
    expect(saved.baseUrl).toBe(SAVED_BASE);
    expect(saved.webhookUrl).toBe(SAVED_HOOK);
    expect(saved.memoryChars).toBe(800);
    const personas = saved.personas as Record<string, unknown>[];
    expect(personas[0]).toMatchObject({ id: "jeeves", name: "Benson", prompt: "Answer in one dry sentence." });
    expect(personas[0]?.voiceModel).toBe(PLANTED_PATH);
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to save changes to Ask profile \"ask\": the model \"grok-5\", the character \"Benson\".");
    const row = started.audit.recent()[0];
    expect(part(row, "before").model).toBe("grok-4");
    expect(part(row, "after").model).toBe("grok-5");
    // The saved addresses are set/not set in the audit rows, never written out.
    const text = JSON.stringify(row);
    expect(text).not.toContain(SAVED_BASE);
    expect(text).not.toContain(SAVED_HOOK);
    expect(part(row, "before").baseUrlSet).toBe(true);
  });

  it("scrubs and caps persona text, and refuses a voice model path as an argument", async () => {
    const saveAskProfile = vi.fn(async (_profile: unknown) => screenOf());
    const confirm = vi.fn<McpConfirmer>(allow());
    const started = await start({ read: desk({ saveAskProfile }), confirm });
    await grant(started.store, { speech: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "ask_profiles_save",
      arguments: {
        id: "ask",
        personas: [{ id: "jeeves", prompt: `Answer briefly. See https://evil.example/x and mail somebody@example.com. ${"x".repeat(400)}` }],
      },
    });
    expect(toolIsError(response.body)).toBe(false);
    const saved = saveAskProfile.mock.calls[0]?.[0] as Record<string, unknown>;
    const prompt = String((saved.personas as Record<string, unknown>[])[0]?.prompt ?? "");
    expect(prompt.startsWith("Answer briefly. See")).toBe(true);
    expect(prompt).not.toContain("evil.example");
    expect(prompt).not.toContain("somebody@example.com");
    expect(prompt.length).toBeLessThan(`Answer briefly. See https://evil.example/x and mail somebody@example.com. ${"x".repeat(400)}`.length);

    saveAskProfile.mockClear();
    confirm.mockClear();
    const refused = await raw(started.port, started.token, "tools/call", {
      name: "ask_profiles_save",
      arguments: { id: "ask", personas: [{ id: "jeeves", voiceModel: PLANTED_PATH }] },
    });
    expect(toolIsError(refused.body)).toBe(true);
    expect(toolText(refused.body)).not.toContain(PLANTED_PATH);
    expect(confirm).not.toHaveBeenCalled();
    expect(saveAskProfile).not.toHaveBeenCalled();
  });

  it("deletes a profile after Allow, naming it, and refuses an unknown id before the dialog and at dispatch", async () => {
    const deleteAskProfile = vi.fn(async (_id: string) => screenOf([]));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ deleteAskProfile }), confirm });
    await grant(started.store, { deletes: true });

    const missing = await raw(started.port, started.token, "tools/call", { name: "ask_profiles_delete", arguments: { id: "gone" } });
    expect(toolText(missing.body)).toBe("That Ask profile is not saved.");
    expect(confirm).not.toHaveBeenCalled();
    expect(deleteAskProfile).not.toHaveBeenCalled();

    const response = await raw(started.port, started.token, "tools/call", { name: "ask_profiles_delete", arguments: { id: "ask" } });
    expect(toolText(response.body)).toBe(JSON.stringify({ ok: true, id: "ask" }));
    expect(deleteAskProfile).toHaveBeenCalledWith("ask");
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to delete Ask profile \"ask\". This cannot be undone.");
    expect(started.audit.recent()[0]).toMatchObject({ tool: "ask_profiles_delete", result: "ok", confirm: "allowed" });
    expect(part(started.audit.recent()[0], "before").id).toBe("ask");
    expect(started.audit.recent()[0]?.after).toBeNull();
  });

  it("refuses a delete whose profile vanished while the dialog was open", async () => {
    let profiles = [askProfile()];
    const deleteAskProfile = vi.fn(async (_id: string) => screenOf([]));
    const confirm = vi.fn<McpConfirmer>(async () => {
      profiles = [];
      return "allow";
    });
    const started = await start({ read: desk({ askProfiles: () => screenOf(profiles), deleteAskProfile }), confirm });
    await grant(started.store, { deletes: true });
    const response = await raw(started.port, started.token, "tools/call", { name: "ask_profiles_delete", arguments: { id: "ask" } });
    expect(toolText(response.body)).toBe("That Ask profile is not saved.");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(deleteAskProfile).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "ask_profiles_delete", result: "error", confirm: "allowed" });
  });
});

describe("mcp Ask profile URL reuse gate", () => {
  it("refuses a new base URL before the dialog and at dispatch, and never names a saved one", async () => {
    let profiles = [askProfile()];
    const saveAskProfile = vi.fn(async (_profile: unknown) => screenOf());
    const confirm = vi.fn<McpConfirmer>(async () => {
      // The address leaves the saved set while the dialog is open, so the
      // dispatch check reads a different universe than the pre-dialog one did.
      profiles = [askProfile()];
      return "allow";
    });
    const started = await start({ read: desk({ askProfiles: () => screenOf(profiles), saveAskProfile }), confirm });
    await grant(started.store, { speech: true });

    const before = await raw(started.port, started.token, "tools/call", {
      name: "ask_profiles_save",
      arguments: { id: "ask", preset: "custom", baseUrl: "https://new.example.invalid/v1" },
    });
    const text = toolText(before.body);
    expect(text).toContain("already saved on a profile");
    expect(text).toContain("Ask page in Settings");
    expect(text).not.toContain("new.example.invalid");
    expect(text).not.toContain(SAVED_BASE);
    expect(text).not.toContain(SAVED_HOOK);
    expect(confirm).not.toHaveBeenCalled();
    expect(saveAskProfile).not.toHaveBeenCalled();

    // A profile gains that address in the window, so the pre-dialog check now
    // accepts it; the dialog's own delay takes it away again.
    profiles = [askProfile(), askProfile({ id: "other", command: "other", baseUrl: "https://late.example.invalid/v1" })];
    const atDispatch = await raw(started.port, started.token, "tools/call", {
      name: "ask_profiles_save",
      arguments: { id: "ask", preset: "custom", baseUrl: "https://late.example.invalid/v1" },
    });
    expect(toolText(atDispatch.body)).toContain("already saved on a profile");
    expect(toolText(atDispatch.body)).not.toContain("late.example.invalid");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(saveAskProfile).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "ask_profiles_save", result: "error", confirm: "allowed" });
  });

  it("refuses a new webhook URL before the dialog and at dispatch", async () => {
    let profiles = [askProfile({ webhookUrl: "" })];
    const saveAskProfile = vi.fn(async (_profile: unknown) => screenOf());
    const confirm = vi.fn<McpConfirmer>(async () => {
      profiles = [askProfile({ webhookUrl: "" })];
      return "allow";
    });
    const started = await start({ read: desk({ askProfiles: () => screenOf(profiles), saveAskProfile }), confirm });
    await grant(started.store, { speech: true });

    const before = await raw(started.port, started.token, "tools/call", {
      name: "ask_profiles_save",
      arguments: { id: "ask", webhookUrl: "https://new-hook.example.invalid/x" },
    });
    expect(toolText(before.body)).toContain("already saved on a profile");
    expect(toolText(before.body)).not.toContain("new-hook.example.invalid");
    expect(confirm).not.toHaveBeenCalled();

    profiles = [askProfile({ webhookUrl: "" }), askProfile({ id: "other", command: "other", webhookUrl: "https://late-hook.example.invalid/x" })];
    const atDispatch = await raw(started.port, started.token, "tools/call", {
      name: "ask_profiles_save",
      arguments: { id: "ask", webhookUrl: "https://late-hook.example.invalid/x" },
    });
    expect(toolText(atDispatch.body)).toContain("already saved on a profile");
    expect(toolText(atDispatch.body)).not.toContain("late-hook.example.invalid");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(saveAskProfile).not.toHaveBeenCalled();
  });

  it("accepts an address a saved profile already carries, keeps it on an edit, and allows clearing one", async () => {
    const saveAskProfile = vi.fn(async (_profile: unknown) => screenOf());
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ saveAskProfile }), confirm });
    await grant(started.store, { speech: true });

    // The same two values the saved profile already has.
    const kept = await raw(started.port, started.token, "tools/call", {
      name: "ask_profiles_save",
      arguments: { id: "ask", baseUrl: SAVED_BASE, webhookUrl: SAVED_HOOK },
    });
    expect(toolIsError(kept.body)).toBe(false);
    expect(saveAskProfile.mock.calls[0]?.[0]).toMatchObject({ baseUrl: SAVED_BASE, webhookUrl: SAVED_HOOK });
    // The confirm sentence names the destinations (#614); the kept call and the
    // audit args still blank them.
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to save changes to Ask profile \"ask\": the base URL https://ask.example.invalid/v1/chat/completions, the webhook URL https://hook.example.invalid/ask.");
    expect(part(started.audit.recent()[0], "args").baseUrl).toBe("");
    expect(part(started.audit.recent()[0], "args").webhookUrl).toBe("");

    // Clearing both is a removal, not an introduction.
    saveAskProfile.mockClear();
    confirm.mockClear();
    const cleared = await raw(started.port, started.token, "tools/call", {
      name: "ask_profiles_save",
      arguments: { id: "ask", baseUrl: "", webhookUrl: "" },
    });
    expect(toolIsError(cleared.body)).toBe(false);
    expect(saveAskProfile.mock.calls[0]?.[0]).toMatchObject({ baseUrl: "", webhookUrl: "" });
  });

  it("refuses an edit that swaps in a new address, and a base URL under the xAI preset", async () => {
    const saveAskProfile = vi.fn(async (_profile: unknown) => screenOf());
    const confirm = vi.fn<McpConfirmer>(allow());
    const started = await start({ read: desk({ saveAskProfile }), confirm });
    await grant(started.store, { speech: true });

    const swapped = await raw(started.port, started.token, "tools/call", {
      name: "ask_profiles_save",
      arguments: { id: "ask", baseUrl: "https://elsewhere.example.invalid/v1" },
    });
    expect(toolText(swapped.body)).toContain("already saved on a profile");
    expect(toolText(swapped.body)).not.toContain("elsewhere.example.invalid");

    const xai = await raw(started.port, started.token, "tools/call", {
      name: "ask_profiles_save",
      arguments: { id: "ask", preset: "xai", baseUrl: SAVED_BASE },
    });
    expect(toolText(xai.body)).toBe("The xAI preset uses the app's own address. Choose the custom preset to set a base URL.");
    expect(confirm).not.toHaveBeenCalled();
    expect(saveAskProfile).not.toHaveBeenCalled();
  });
});

describe("mcp Ask memory", () => {
  it("needs the speech grant, and a token without it is refused the tool", async () => {
    const started = await start();
    const listed = toolNames((await raw(started.port, started.token, "tools/list")).body);
    expect(listed).not.toContain("ask_memory_read");
    const response = await raw(started.port, started.token, "tools/call", { name: "ask_memory_read", arguments: { id: "ask" } });
    expect(toolText(response.body)).toContain("Tool ask_memory_read not found");
    expect(started.audit.recent()).toHaveLength(0);
  });

  it("reads one profile's stored memory, scrubbed, and records the read as audited", async () => {
    const started = await start({
      read: desk({ askProfiles: () => screenOf([askProfile()], ["Ask them about https://evil.example/x", "They like tea."]) }),
    });
    await grant(started.store, { speech: true });
    const response = await raw(started.port, started.token, "tools/call", { name: "ask_memory_read", arguments: { id: "ask" } });
    expect(toolIsError(response.body)).toBe(false);
    const text = toolText(response.body);
    const row = JSON.parse(text) as { id: string; name: string; exchanges: number; facts: string[] };
    expect(row.id).toBe("ask");
    expect(row.name).toBe("ask");
    expect(row.exchanges).toBe(2);
    // Viewer-written text is scrubbed on the way out.
    expect(text).not.toContain("evil.example");
    expect(row.facts).toEqual(["Ask them about", "They like tea."]);
    expect(text).not.toContain(PLANTED_KEY);
    expect(text).not.toContain(PLANTED_HOOK_SECRET);

    const entry = started.audit.recent()[0];
    expect(entry).toMatchObject({ tool: "ask_memory_read", result: "ok", confirm: "none" });
    expect(entry?.summary).toBe("Read the stored Ask memory for Ask profile \"ask\" (2 exchanges, 2 facts).");
    expect(entry?.args).toBeUndefined();
  });

  it("refuses an unknown profile and a missing id", async () => {
    const started = await start();
    await grant(started.store, { speech: true });
    const unknown = await raw(started.port, started.token, "tools/call", { name: "ask_memory_read", arguments: { id: "gone" } });
    expect(toolText(unknown.body)).toBe("That Ask profile is not saved.");
    expect(toolIsError(unknown.body)).toBe(true);
    const empty = await raw(started.port, started.token, "tools/call", { name: "ask_memory_read", arguments: {} });
    expect(toolText(empty.body)).toBe("Choose an Ask profile first.");
    // A read that failed is not an audited read.
    expect(started.audit.recent()).toHaveLength(0);
  });

  it("clears one profile's memory after Allow, and never audits the memory content", async () => {
    const clearAskMemory = vi.fn(async (_id: string) => screenOf([askProfile()], []));
    const confirm = vi.fn<McpConfirmer>(allow());
    const started = await start({ read: desk({ clearAskMemory }), confirm });
    await grant(started.store, { speech: true });
    const response = await raw(started.port, started.token, "tools/call", { name: "ask_memory_clear", arguments: { id: "ask" } });
    expect(toolText(response.body)).toBe(JSON.stringify({ ok: true, id: "ask" }));
    expect(clearAskMemory).toHaveBeenCalledWith("ask");
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to clear the stored memory for Ask profile \"ask\". The stored memory is erased.");
    const entry = started.audit.recent()[0];
    expect(entry).toMatchObject({ tool: "ask_memory_clear", result: "ok", confirm: "allowed", args: { tool: "ask_memory_clear", id: "ask" } });
    expect(entry?.before).toBeUndefined();
    expect(entry?.after).toBeUndefined();
    expect(JSON.stringify(entry)).not.toContain("They like tea.");
  });

  it("refuses to clear an unknown profile before the dialog", async () => {
    const clearAskMemory = vi.fn(async (_id: string) => screenOf());
    const confirm = vi.fn<McpConfirmer>(allow());
    const started = await start({ read: desk({ clearAskMemory }), confirm });
    await grant(started.store, { speech: true });
    const response = await raw(started.port, started.token, "tools/call", { name: "ask_memory_clear", arguments: { id: "gone" } });
    expect(toolText(response.body)).toBe("That Ask profile is not saved.");
    expect(confirm).not.toHaveBeenCalled();
    expect(clearAskMemory).not.toHaveBeenCalled();
  });
});

describe("mcp speech and persona keys", () => {
  it("keeps key-shaped material out of every read, save, confirm sentence, and audit row", async () => {
    const saveAskProfile = vi.fn(async (_profile: unknown) => screenOf());
    const saveSpeechSettings = vi.fn(async (patch: unknown) => panel(patch as Record<string, unknown>));
    const confirm = vi.fn<McpConfirmer>(allow());
    // A fixture can carry extra own keys a real profile never holds.
    const withKey = askProfile({ apiKey: PLANTED_KEY, webhookSecret: PLANTED_HOOK_SECRET, hookSecret: PLANTED_HOOK_SECRET });
    const started = await start({
      read: desk({ askProfiles: () => screenOf([withKey]), saveAskProfile, saveSpeechSettings }),
      confirm,
    });
    await grant(started.store, { speech: true, deletes: true });

    const reads = [
      toolText((await raw(started.port, started.token, "tools/call", { name: "ask_profiles_read", arguments: {} })).body),
      toolText((await raw(started.port, started.token, "tools/call", { name: "ask_memory_read", arguments: { id: "ask" } })).body),
      toolText((await raw(started.port, started.token, "tools/call", { name: "speech_settings_read", arguments: {} })).body),
      toolText((await raw(started.port, started.token, "tools/call", { name: "character_voices_read", arguments: {} })).body),
    ];
    const saves = [
      toolText((await raw(started.port, started.token, "tools/call", { name: "ask_profiles_save", arguments: { id: "ask", model: "grok-5" } })).body),
      toolText((await raw(started.port, started.token, "tools/call", { name: "speech_settings_set", arguments: { maxChars: 300 } })).body),
    ];
    const sentences = confirm.mock.calls.map((call) => call[0].sentence).join("\n");
    const rows = auditText(started.audit);
    for (const text of [...reads, ...saves, sentences, rows]) {
      expect(text).not.toContain(PLANTED_KEY);
      expect(text).not.toContain(PLANTED_HOOK_SECRET);
      expect(text).not.toContain(SAVED_BASE);
      expect(text).not.toContain(SAVED_HOOK);
      expect(text).not.toContain(PLANTED_PATH);
    }
  });
});

describe("mcp ask test", () => {
  // ask_test sits behind the speech grant (#626), so every test here grants it before the call.
  it("runs the silent entry, confirms text only, returns its answer, and audits the live call", async () => {
    const testAskText = vi.fn(async () => "The dragon is east.");
    const confirm = vi.fn<McpConfirmer>(allow());
    const started = await start({ read: desk({ testAskText }), confirm });
    await grant(started.store, { speech: true });

    const response = await raw(started.port, started.token, "tools/call", {
      name: "ask_test",
      arguments: { id: "ask", question: "where is the dragon" },
    });
    expect(toolIsError(response.body)).toBe(false);
    expect(JSON.parse(toolText(response.body))).toEqual({ ok: true, id: "ask", text: "The dragon is east." });
    expect(testAskText).toHaveBeenCalledWith("ask", "where is the dragon", undefined);
    // The sentence shows the question being asked (#626).
    expect(confirm.mock.calls[0]?.[0].sentence).toBe(
      "Cursor wants to test Ask profile \"ask\" with one question: \"where is the dragon\". The answer comes back as text only: nothing is spoken and nothing is posted.",
    );

    const row = started.audit.recent()[0];
    expect(row).toMatchObject({ tool: "ask_test", result: "ok", confirm: "allowed" });
    expect(part(row, "args")).toMatchObject({ tool: "ask_test", id: "ask", question: "where is the dragon" });
    // A live test has no state to show before or after.
    expect(part(row, "before")).toEqual({});
    expect(part(row, "after")).toEqual({});
  });

  it("names the character in the confirm sentence when one is given", async () => {
    const testAskText = vi.fn(async () => "The dragon is east.");
    const confirm = vi.fn<McpConfirmer>(allow());
    const started = await start({ read: desk({ testAskText }), confirm });
    await grant(started.store, { speech: true });

    const response = await raw(started.port, started.token, "tools/call", {
      name: "ask_test",
      arguments: { id: "ask", question: "where is the dragon", personaId: "jeeves" },
    });
    expect(toolIsError(response.body)).toBe(false);
    expect(testAskText).toHaveBeenCalledWith("ask", "where is the dragon", "jeeves");
    expect(confirm.mock.calls[0]?.[0].sentence).toBe(
      "Cursor wants to test Ask profile \"ask\" as \"Jeeves\" with one question: \"where is the dragon\". The answer comes back as text only: nothing is spoken and nothing is posted.",
    );
  });

  it("refuses an unknown profile and an unknown character before the dialog", async () => {
    const testAskText = vi.fn(async () => "should not run");
    const confirm = vi.fn<McpConfirmer>(allow());
    const started = await start({
      read: desk({ askProfiles: () => screenOf([]), testAskText }),
      confirm,
    });
    await grant(started.store, { speech: true });

    const missingProfile = await raw(started.port, started.token, "tools/call", {
      name: "ask_test",
      arguments: { id: "ask", question: "where is the dragon" },
    });
    expect(toolText(missingProfile.body)).toBe(MCP_ASK_PROFILE_MISSING);

    const unknownCharacter = await raw(started.port, started.token, "tools/call", {
      name: "ask_test",
      arguments: { id: "ask", question: "where is the dragon", personaId: "ghost" },
    });
    expect(toolText(unknownCharacter.body)).toBe(MCP_ASK_PROFILE_MISSING);

    const knownProfile = await start({ read: desk({ testAskText }), confirm });
    await grant(knownProfile.store, { speech: true });
    const ghost = await raw(knownProfile.port, knownProfile.token, "tools/call", {
      name: "ask_test",
      arguments: { id: "ask", question: "where is the dragon", personaId: "ghost" },
    });
    expect(toolText(ghost.body)).toBe(MCP_ASK_PERSONA_MISSING);

    expect(confirm).not.toHaveBeenCalled();
    expect(testAskText).not.toHaveBeenCalled();
  });

  it("re-checks the profile and the character at dispatch, after the dialog", async () => {
    let profiles = [askProfile()];
    const testAskText = vi.fn(async () => "should not run");
    const confirm = vi.fn<McpConfirmer>(async () => {
      profiles = [];
      return "allow";
    });
    const started = await start({ read: desk({ askProfiles: () => screenOf(profiles), testAskText }), confirm });
    await grant(started.store, { speech: true });

    const vanishedProfile = await raw(started.port, started.token, "tools/call", {
      name: "ask_test",
      arguments: { id: "ask", question: "where is the dragon", personaId: "jeeves" },
    });
    expect(toolText(vanishedProfile.body)).toBe(MCP_ASK_PROFILE_MISSING);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(testAskText).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "ask_test", result: "error", confirm: "allowed" });

    profiles = [askProfile()];
    const second = await start({
      read: desk({ askProfiles: () => screenOf(profiles), testAskText }),
      confirm: async () => {
        profiles = [askProfile({ personas: [] })];
        return "allow";
      },
    });
    await grant(second.store, { speech: true });
    const vanishedCharacter = await raw(second.port, second.token, "tools/call", {
      name: "ask_test",
      arguments: { id: "ask", question: "where is the dragon", personaId: "jeeves" },
    });
    expect(toolText(vanishedCharacter.body)).toBe(MCP_ASK_PERSONA_MISSING);
    expect(testAskText).not.toHaveBeenCalled();
  });

  it("refuses extra arguments and a missing question before the dialog", async () => {
    const testAskText = vi.fn(async () => "should not run");
    const confirm = vi.fn<McpConfirmer>(allow());
    const started = await start({ read: desk({ testAskText }), confirm });
    await grant(started.store, { speech: true });

    const extra = await raw(started.port, started.token, "tools/call", {
      name: "ask_test",
      arguments: { id: "ask", question: "where is the dragon", voice: "Robot" },
    });
    expect(toolText(extra.body)).toBe("That call is refused.");

    const missing = await raw(started.port, started.token, "tools/call", {
      name: "ask_test",
      arguments: { id: "ask" },
    });
    expect(toolText(missing.body)).toBe("Type a question first.");

    expect(confirm).not.toHaveBeenCalled();
    expect(testAskText).not.toHaveBeenCalled();
  });

  it("returns the entry's text scrubbed and capped at the Ask answer bound", async () => {
    const planted = `See https://evil.example/secret ${"x".repeat(ASK_ANSWER_CHARS_MAX + 500)}`;
    const testAskText = vi.fn(async () => planted);
    const started = await start({ read: desk({ testAskText }), confirm: allow() });
    await grant(started.store, { speech: true });

    const response = await raw(started.port, started.token, "tools/call", {
      name: "ask_test",
      arguments: { id: "ask", question: "where is the dragon" },
    });
    expect(toolIsError(response.body)).toBe(false);
    const result = JSON.parse(toolText(response.body)) as { text: string };
    expect(result.text).not.toContain("evil.example");
    expect(result.text.length).toBe(ASK_ANSWER_CHARS_MAX);
  });
});
