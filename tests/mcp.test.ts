import fs from "node:fs";
import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../src/shared/logger";
import { expectPrivateMode } from "./expect-mode";
import { createMcpRouteHandler, syncMcpRoute, type McpReadDesk } from "../src/main/mcp-server";
import { McpStore, digestSecret, tokenAccepted } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { flushDurableWrites, setDurablePerformer, writeAtomically } from "../src/shared/durable-write";
import { redactActions, redactBot, redactCategorySearch, redactLiveValues, redactPolls, redactStreamInfo, redactTts, GUARDED_TOOL_NAMES } from "../src/shared/mcp-tools";
import { toolCategory } from "../src/shared/mcp-policy";
import {
  defaultMcpGrants,
  defaultMcpOptOut,
  MCP_ACT_WARNING,
  MCP_CATEGORIES,
  MCP_LAST_USED_WRITE_MS,
  mcpGrantPatch,
  mcpOptOutPatch,
  nextMcpOptOut,
  type McpCategoryKey,
  type McpOptOut,
} from "../src/shared/mcp";
import { tempDir, writeJson } from "./helpers/tmp";

const SECRET_A = "secret-a-not-a-real-token-value";
const SECRET_B = "secret-b-not-a-real-token-value";

/** The nine category keys, in the order the shared list names them. */
const CATEGORY_KEYS: readonly McpCategoryKey[] = MCP_CATEGORIES.map(({ key }) => key);
/** Every category key set to one value. */
const eachCategory = (value: boolean): Record<McpCategoryKey, boolean> =>
  Object.fromEntries(CATEGORY_KEYS.map((key) => [key, value])) as Record<McpCategoryKey, boolean>;

function desk(over: Partial<McpReadDesk> = {}): McpReadDesk {
  return {
    status: async () => ({
      platforms: {
        twitch: { enabled: true, loggedIn: true, login: "ace", live: false, userId: "should-drop" },
        youtube: { enabled: false, loggedIn: false, login: null, live: false },
        kick: { enabled: false, loggedIn: false, login: null, live: false },
      },
      obs: { connected: false },
      bot: { placement: "in-process" },
    }),
    liveValues: async () => ({ "twitch.title": "hello https://evil.example/a there" }),
    streamInfo: async () => ({ values: { "twitch.title": "hello https://evil.example/a there" }, tags: [] }),
    searchCategories: async () => [],
    events: async () => [],
    chat: async () => [],
    layouts: async () => ({ activeId: "lay-1", layouts: [{ id: "lay-1", name: "Main" }], scenes: { map: [] } }),
    actions: async () => ({
      rules: [{
        id: "rule-1",
        name: "Thanks",
        enabled: true,
        kinds: ["follow"],
        steps: [
          { type: "webhook", url: "https://hooks.example/secret" },
          { type: "chat", text: "welcome in" },
        ],
      }],
    }),
    redeems: async () => [],
    soundTimers: async () => [{ id: "timer-1", name: "Horn", enabled: true, delayMs: 60000, files: [{ path: "/tmp/horn.wav" }] }],
    tts: async () => ({ mode: "builtin", paused: false, queueLength: 0 }),
    bot: async () => ({ commands: [], timers: [], hooks: [{ url: "https://hooks.example/bot" }] }),
    polls: async () => ({ announce: true, announceNote: "", showGraph: true, graphStyle: "horizontal", active: null, history: [] }),
    audit: async () => [{ secret: SECRET_A }],
    ...over,
  };
}

async function raw(port: number, options: { method?: string; path?: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      method: options.method ?? "POST",
      path: options.path ?? "/mcp",
      headers: options.headers,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

function parseMcpBody(body: string): unknown {
  const trimmed = body.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return JSON.parse(trimmed) as unknown;
  const data = trimmed.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("");
  return JSON.parse(data) as unknown;
}

function toolNames(body: unknown): string[] {
  const result = (body as { result?: { tools?: { name?: string }[] } }).result;
  return (result?.tools ?? []).map((tool) => tool.name ?? "");
}

function toolText(body: unknown): string {
  const result = body as { result?: { content?: { text?: string }[]; isError?: boolean } };
  return result.result?.content?.[0]?.text ?? JSON.stringify(body);
}

function mcpHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

async function rpc(port: number, token: string, method: string, params: unknown = {}): Promise<{ status: number; body: unknown }> {
  const response = await raw(port, {
    headers: mcpHeaders(token),
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return { status: response.status, body: parseMcpBody(response.body) };
}

describe("mcp tokens", () => {
  it("stores a digest, shows the secret once, and stops matching after revoke", async () => {
    const dir = tempDir("cleric-mcp-");
    const store = new McpStore(dir);
    expect(store.state()).toEqual({ enabled: false, tokens: [] });
    const created = await store.create("Cursor");
    const file = fs.readFileSync(store.file, "utf8");
    expect(file).not.toContain(created.secret);
    expect(file).toContain(digestSecret(created.secret));
    expectPrivateMode(store.file, 0o600);
    const saved = JSON.parse(file) as { tokens: { grants: Record<string, boolean>; optOut: Record<string, boolean> }[] };
    // Every category defaults off, grants and opt-outs alike, and the new ones are no exception.
    expect(saved.tokens[0]?.grants).toEqual({ ...eachCategory(false), ask: false });
    expect(saved.tokens[0]?.optOut).toEqual({ actWithoutAsking: false, ...eachCategory(false) });
    expect(Object.keys(saved.tokens[0]?.grants ?? {})).toEqual([...CATEGORY_KEYS, "ask"]);
    expect(Object.keys(saved.tokens[0]?.optOut ?? {})).toEqual(["actWithoutAsking", ...CATEGORY_KEYS]);
    expect(tokenAccepted(created.secret, store.records())).toBe(true);
    expect(tokenAccepted("", store.records())).toBe(false);
    expect(tokenAccepted("wrong", store.records())).toBe(false);
    const id = created.state.tokens[0]?.id ?? "";
    await store.revoke(id);
    expect(tokenAccepted(created.secret, store.records())).toBe(false);
    expect(fs.readFileSync(store.file, "utf8")).not.toContain(created.secret);
  });

  it("turns the finer opt-outs on with Act without asking and keeps the secret out of the public state", async () => {
    const dir = tempDir("cleric-mcp-flags-");
    const store = new McpStore(dir);
    const created = await store.create("Cursor");
    const id = created.state.tokens[0]?.id ?? "";
    const asking = await store.setOptOut(id, { actWithoutAsking: true });
    expect(asking.tokens[0]?.optOut).toEqual({ actWithoutAsking: true, ...eachCategory(true) });
    expect(asking.tokens[0]?.grants.moderation).toBe(false);
    const one = await store.setOptOut(id, { actWithoutAsking: false, moderation: true });
    expect(one.tokens[0]?.optOut).toEqual({ actWithoutAsking: false, ...eachCategory(false), moderation: true });
    const restored = await store.setOptOut(id, { actWithoutAsking: true });
    expect(restored.tokens[0]?.optOut.actWithoutAsking).toBe(true);
    const dropped = await store.setOptOut(id, { moderation: false });
    expect(dropped.tokens[0]?.optOut).toEqual({ actWithoutAsking: false, ...eachCategory(true), moderation: false });
    const granted = await store.setGrants(id, { channel: true });
    expect(granted.tokens[0]?.grants).toEqual({ ...eachCategory(false), channel: true, ask: false });
    const file = fs.readFileSync(store.file, "utf8");
    expect(file).not.toContain(created.secret);
    expect(JSON.stringify(granted)).not.toContain(created.secret);
    // The public state never carries the digest either.
    expect(JSON.stringify(granted)).not.toContain(digestSecret(created.secret));
    expect(JSON.stringify(granted)).not.toContain("digest");
  });
});

/** The guarded tools that have shipped in one category. */
function shippedIn(key: McpCategoryKey): string[] {
  return GUARDED_TOOL_NAMES.filter((name) => toolCategory(name) === key);
}

describe("mcp category flags", () => {
  it("names nine categories once, each with a label and a detail that claims no tool that is not shipped", () => {
    expect(CATEGORY_KEYS).toEqual([
      "moderation",
      "channel",
      "deletes",
      "speech",
      "highlights",
      "overlays",
      "botconfig",
      "settings",
      "safety",
    ]);
    expect(MCP_CATEGORIES.map(({ label }) => label)).toEqual([
      "Moderate chat",
      "Edit the stream",
      "Delete saved items",
      "Control speech",
      "Mark highlights",
      "Change the overlay",
      "Change bot setup",
      "Change app settings",
      "Change safety rules",
    ]);
    for (const category of MCP_CATEGORIES) {
      expect(category.label.trim()).not.toBe("");
      expect(category.detail.trim()).not.toBe("");
      // A tool name is a word with an underscore in it, such as moderate_ban. A detail never names a tool.
      expect(category.detail).not.toMatch(/[a-z]+_[a-z_]+/);
      // Until a tool has shipped in a category, its detail can only describe the family.
      expect(category.detail.startsWith("Tools that ")).toBe(shippedIn(category.key).length === 0);
    }
  });

  it("defaults every grant and every opt-out to off", () => {
    expect(defaultMcpGrants()).toEqual({ ...eachCategory(false), ask: false });
    expect(defaultMcpOptOut()).toEqual({ actWithoutAsking: false, ...eachCategory(false) });
    expect(Object.keys(defaultMcpGrants())).toEqual([...CATEGORY_KEYS, "ask"]);
    expect(Object.keys(defaultMcpOptOut())).toEqual(["actWithoutAsking", ...CATEGORY_KEYS]);
  });

  it("names everything that can run without a dialog in the Act-without-asking warning, in one plain paragraph", () => {
    // The tools it always named, and the ones the Phase 0 review found missing, each by the words the warning uses.
    const named = [
      "post in chat",
      "speak aloud in your voice",
      "saved personas' voices",
      "change the overlay",
      "ban",
      "time out",
      "delete",
      "run saved actions",
      "webhook steps",
      "test redeems",
      "edit the stream title",
      "category",
      "tags",
      "start or end polls",
      "answer Ask questions aloud",
      "without a confirmation",
    ];
    for (const phrase of named) expect(MCP_ACT_WARNING, phrase).toContain(phrase);
    // One paragraph, in the plain register it had, and no longer than about twice what it was (207 characters).
    expect(MCP_ACT_WARNING).not.toContain("\n");
    expect(MCP_ACT_WARNING.length).toBeLessThanOrEqual(2 * 207);
    expect(MCP_ACT_WARNING).not.toMatch(/\b(?:shall|hereby|liable|liability|warrant(?:y|s)?)\b/i);
    expect(MCP_ACT_WARNING.endsWith("Leave this off unless you trust this assistant with the channel.")).toBe(true);
  });

  it.each(CATEGORY_KEYS)("turns all nine opt-outs on when Act without asking goes on with the %s opt-out already on", (key) => {
    const on = nextMcpOptOut(nextMcpOptOut(defaultMcpOptOut(), { [key]: true }), { actWithoutAsking: true });
    expect(on).toEqual({ actWithoutAsking: true, ...eachCategory(true) });
  });

  it("clears every category opt-out when Act without asking is turned off", () => {
    const all: McpOptOut = { actWithoutAsking: true, ...eachCategory(true) };
    expect(nextMcpOptOut(all, { actWithoutAsking: false })).toEqual({ actWithoutAsking: false, ...eachCategory(false) });
  });

  it.each(CATEGORY_KEYS)("turns Act without asking off when the %s opt-out is unchecked, and leaves the rest on", (key) => {
    const all: McpOptOut = { actWithoutAsking: true, ...eachCategory(true) };
    const next = nextMcpOptOut(all, { [key]: false });
    expect(next).toEqual({ actWithoutAsking: false, ...eachCategory(true), [key]: false });
    // Turning that box back on does not turn the big one on again.
    expect(nextMcpOptOut(next, { [key]: true })).toEqual({ actWithoutAsking: false, ...eachCategory(true) });
  });

  it.each(CATEGORY_KEYS)("keeps only %s on when Act without asking is turned off with it in the same patch", (key) => {
    const all: McpOptOut = { actWithoutAsking: true, ...eachCategory(true) };
    expect(nextMcpOptOut(all, { actWithoutAsking: false, [key]: true })).toEqual({ actWithoutAsking: false, ...eachCategory(false), [key]: true });
  });

  it.each(CATEGORY_KEYS)("turns the %s opt-out on by itself, without Act without asking", (key) => {
    expect(nextMcpOptOut(defaultMcpOptOut(), { [key]: true })).toEqual({ actWithoutAsking: false, ...eachCategory(false), [key]: true });
  });

  it("lets a grant patch carry the nine category keys and ask, and nothing else", () => {
    const every: Record<string, boolean> = { ...eachCategory(true), ask: true };
    expect(mcpGrantPatch(every)).toEqual(every);
    expect(Object.keys(mcpGrantPatch(every)).sort()).toEqual([...CATEGORY_KEYS, "ask"].sort());
    // A key that is not a grant, and a value that is not a literal boolean, are left out.
    const mixed = mcpGrantPatch({ ...eachCategory(true), speech: 1, ask: "true", actWithoutAsking: true, bogus: true });
    expect(mixed).toEqual({ ...eachCategory(true), speech: undefined });
    expect(Object.keys(mixed).sort()).toEqual(CATEGORY_KEYS.filter((key) => key !== "speech").sort());
    expect(mixed).not.toHaveProperty("ask");
    expect(mixed).not.toHaveProperty("actWithoutAsking");
    expect(mixed).not.toHaveProperty("bogus");
    expect(mcpGrantPatch("yes")).toEqual({});
    expect(mcpGrantPatch(null)).toEqual({});
    expect(mcpGrantPatch(["moderation", true])).toEqual({});
  });

  it("lets an opt-out patch carry Act without asking and the nine category keys, and nothing else", () => {
    const every: Record<string, boolean> = { actWithoutAsking: true, ...eachCategory(true) };
    expect(mcpOptOutPatch(every)).toEqual(every);
    expect(Object.keys(mcpOptOutPatch(every)).sort()).toEqual(["actWithoutAsking", ...CATEGORY_KEYS].sort());
    const mixed = mcpOptOutPatch({ ...eachCategory(true), safety: "true", actWithoutAsking: 1, ask: true, bogus: false });
    expect(mixed).toEqual({ ...eachCategory(true), safety: undefined });
    expect(Object.keys(mixed).sort()).toEqual(CATEGORY_KEYS.filter((key) => key !== "safety").sort());
    expect(mixed).not.toHaveProperty("actWithoutAsking");
    expect(mixed).not.toHaveProperty("ask");
    expect(mixed).not.toHaveProperty("bogus");
  });
});

/** A token row as a build before the six categories and the last-used time wrote it. */
function oldTokenRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "tok-old",
    label: "Cursor",
    digest: digestSecret(SECRET_A),
    createdAt: 1_700_000_000_000,
    grants: { moderation: true, channel: false, deletes: true, ask: true },
    optOut: { actWithoutAsking: false, moderation: true, channel: false, deletes: false },
    ...over,
  };
}

const OLD_GRANTS = {
  moderation: true,
  channel: false,
  deletes: true,
  speech: false,
  highlights: false,
  overlays: false,
  botconfig: false,
  settings: false,
  safety: false,
  ask: true,
};
const OLD_OPT_OUT = {
  actWithoutAsking: false,
  moderation: true,
  channel: false,
  deletes: false,
  speech: false,
  highlights: false,
  overlays: false,
  botconfig: false,
  settings: false,
  safety: false,
};

describe("mcp token file load", () => {
  it("loads a row written before the six categories and the last-used time existed, and keeps it losslessly", async () => {
    const dir = tempDir("cleric-mcp-old-file-");
    writeJson(dir, "mcp.json", { version: 1, enabled: true, tokens: [oldTokenRow()] });
    const store = new McpStore(dir);
    const loaded = {
      id: "tok-old",
      label: "Cursor",
      createdAt: 1_700_000_000_000,
      grants: OLD_GRANTS,
      optOut: OLD_OPT_OUT,
      lastUsedAt: null,
    };
    expect(store.state()).toEqual({ enabled: true, tokens: [loaded] });
    // The secret still matches the digest the old file carries.
    expect(tokenAccepted(SECRET_A, store.records())).toBe(true);
    expect("lastUsedAt" in (store.records()[0] ?? {})).toBe(false);

    // The next write adds the six as off, keeps everything the old row had, and the file stays version 1.
    await store.setGrants("tok-old", { speech: true });
    const saved = JSON.parse(fs.readFileSync(store.file, "utf8")) as { version: number; tokens: Record<string, unknown>[] };
    expect(saved.version).toBe(1);
    expect(saved.tokens).toEqual([oldTokenRow({ grants: { ...OLD_GRANTS, speech: true }, optOut: OLD_OPT_OUT })]);
    expect(new McpStore(dir).state()).toEqual({ enabled: true, tokens: [{ ...loaded, grants: { ...OLD_GRANTS, speech: true } }] });
  });

  it("loads a flag as on only for a literal true. A missing key, and any other value, is off", () => {
    const dir = tempDir("cleric-mcp-flags-load-");
    const notTrue: unknown[] = ["true", "True", 1, "yes", {}, [true], null];
    const write = (grants: unknown, optOut: unknown) =>
      writeJson(dir, "mcp.json", { version: 1, enabled: false, tokens: [oldTokenRow({ id: "tok-flags", grants, optOut })] });
    const load = () => new McpStore(dir).state().tokens[0];
    for (const key of CATEGORY_KEYS) {
      // A literal true beside the bad value, on a key that is not the one under test.
      const beside = key === "channel" ? "deletes" : "channel";
      write({ [key]: true }, { [key]: true });
      expect(load()?.grants[key]).toBe(true);
      expect(load()?.optOut[key]).toBe(true);
      for (const value of notTrue) {
        write({ [beside]: true, [key]: value }, { actWithoutAsking: true, [key]: value });
        expect(load()?.grants[key]).toBe(false);
        expect(load()?.optOut[key]).toBe(false);
        expect(load()?.grants[beside]).toBe(true);
        expect(load()?.optOut.actWithoutAsking).toBe(true);
      }
      // Missing altogether.
      write({}, {});
      expect(load()?.grants[key]).toBe(false);
      expect(load()?.optOut[key]).toBe(false);
    }
    // Nothing usable there at all is the same as every key missing.
    write("yes", 7);
    expect(load()?.grants).toEqual({ ...eachCategory(false), ask: false });
    expect(load()?.optOut).toEqual({ actWithoutAsking: false, ...eachCategory(false) });
    // Ask and Act without asking keep the same rule.
    write({ ask: "true", moderation: true }, { actWithoutAsking: 1, moderation: true });
    expect(load()?.grants).toEqual({ ...eachCategory(false), moderation: true, ask: false });
    expect(load()?.optOut).toEqual({ actWithoutAsking: false, ...eachCategory(false), moderation: true });
  });
});

describe("mcp token last used", () => {
  async function fresh(label = "Cursor"): Promise<{ store: McpStore; dir: string; id: string; secret: string }> {
    const dir = tempDir("cleric-mcp-used-");
    const store = new McpStore(dir);
    const created = await store.create(label);
    await flushDurableWrites();
    return { store, dir, id: created.state.tokens[0]?.id ?? "", secret: created.secret };
  }

  /** What the file says about one token once every queued save has finished. */
  async function savedToken(store: McpStore, id: string): Promise<(Record<string, unknown> & { lastUsedAt?: number }) | undefined> {
    await flushDurableWrites();
    const saved = JSON.parse(fs.readFileSync(store.file, "utf8")) as { tokens: (Record<string, unknown> & { lastUsedAt?: number })[] };
    return saved.tokens.find((token) => token.id === id);
  }

  it("is null for a new token, moves in memory on every use, and is written at most once a minute", async () => {
    const { store, id, secret } = await fresh();
    expect(store.state().tokens[0]?.lastUsedAt).toBeNull();
    expect(await savedToken(store, id)).not.toHaveProperty("lastUsedAt");

    // The first use is written, and the call settles once its write is on disk.
    await store.markUsed(id, 1_000);
    expect(store.state().tokens[0]?.lastUsedAt).toBe(1_000);
    const onDisk = JSON.parse(fs.readFileSync(store.file, "utf8")) as { tokens: { lastUsedAt?: number }[] };
    expect(onDisk.tokens[0]?.lastUsedAt).toBe(1_000);

    // Inside the minute after that write: the time moves in memory, and the file does not.
    await store.markUsed(id, 20_000);
    await store.markUsed(id, 40_000);
    await store.markUsed(id, 1_000 + MCP_LAST_USED_WRITE_MS - 1);
    expect(store.state().tokens[0]?.lastUsedAt).toBe(1_000 + MCP_LAST_USED_WRITE_MS - 1);
    expect((await savedToken(store, id))?.lastUsedAt).toBe(1_000);

    // The first use a minute after the last write is written again.
    await store.markUsed(id, 1_000 + MCP_LAST_USED_WRITE_MS);
    expect((await savedToken(store, id))?.lastUsedAt).toBe(1_000 + MCP_LAST_USED_WRITE_MS);

    // The secret and the digest stay out of what the public state says.
    const state = JSON.stringify(store.state());
    expect(state).not.toContain(secret);
    expect(state).not.toContain(digestSecret(secret));
  });

  it("keeps the one write a minute per token", async () => {
    const { store, id } = await fresh("Cursor");
    const otherId = (await store.create("Claude")).state.tokens.find((token) => token.label === "Claude")?.id ?? "";
    expect(otherId).not.toBe(id);
    await store.markUsed(id, 1_000);
    expect((await savedToken(store, id))?.lastUsedAt).toBe(1_000);
    // The other token has no write of its own yet, so its first use is written at once.
    await store.markUsed(otherId, 30_000);
    expect((await savedToken(store, otherId))?.lastUsedAt).toBe(30_000);
    // Each token waits out its own minute. Neither use here is written.
    await store.markUsed(id, 45_000);
    await store.markUsed(otherId, 40_000);
    expect((await savedToken(store, id))?.lastUsedAt).toBe(1_000);
    expect((await savedToken(store, otherId))?.lastUsedAt).toBe(30_000);
    expect(store.state().tokens.map((token) => token.lastUsedAt)).toEqual([45_000, 40_000]);
  });

  it("reaches the file with the next write made for any other change", async () => {
    const { store, dir, id } = await fresh();
    await store.markUsed(id, 1_000);
    // This use is waiting: it is inside the minute.
    await store.markUsed(id, 30_000);
    expect((await savedToken(store, id))?.lastUsedAt).toBe(1_000);
    // A grant change writes the file for its own reason, and the waiting time goes with it.
    await store.setGrants(id, { speech: true });
    const saved = await savedToken(store, id);
    expect(saved?.lastUsedAt).toBe(30_000);
    expect(saved?.grants).toEqual({ ...eachCategory(false), speech: true, ask: false });
    expect(new McpStore(dir).state()).toEqual(store.state());
  });

  it("never marks a token that is not there, and never with a time the file could not keep", async () => {
    const { store, id } = await fresh();
    await store.markUsed("tok-missing", 5_000);
    await store.markUsed("", 5_000);
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) await store.markUsed(id, bad);
    expect(store.state().tokens[0]?.lastUsedAt).toBeNull();
    expect(await savedToken(store, id)).not.toHaveProperty("lastUsedAt");
    // A revoked token is no longer a record, so a late request with its secret has nothing to mark.
    await store.revoke(id);
    await store.markUsed(id, 9_000);
    expect(await savedToken(store, id)).toBeUndefined();
    expect(store.state().tokens).toEqual([]);
  });

  it("drops a write for a use that fails, and the next change still saves", async () => {
    const { store, id } = await fresh();
    let failing = true;
    setDurablePerformer(async (request) => {
      if (failing) throw new Error("disk full");
      await writeAtomically(request.file, request.data);
    });
    // The request that used the token never sees the failure, and the time still moved in memory.
    await expect(store.markUsed(id, 1_000)).resolves.toBeUndefined();
    expect(store.state().tokens[0]?.lastUsedAt).toBe(1_000);
    // That failure was not left on the queue: the next change saves, and its write carries the time.
    failing = false;
    await store.setGrants(id, { speech: true });
    const saved = await savedToken(store, id);
    expect(saved?.lastUsedAt).toBe(1_000);
    expect(saved?.grants).toEqual({ ...eachCategory(false), speech: true, ask: false });
    // A change whose own write fails still reports it, as it always has.
    failing = true;
    await expect(store.setGrants(id, { deletes: true })).rejects.toThrow("disk full");
  });

  it("loads a last-used time only when it is a finite positive number", () => {
    const dir = tempDir("cleric-mcp-used-load-");
    const values: [unknown, number | null][] = [
      [1_700_000_000_000, 1_700_000_000_000],
      [2_000.5, 2_000.5],
      ["1700000000000", null],
      [0, null],
      [-5, null],
      [null, null],
      [true, null],
      [{}, null],
    ];
    writeJson(dir, "mcp.json", {
      version: 1,
      enabled: false,
      tokens: values.map(([value], index) => oldTokenRow({ id: `tok-${index}`, digest: digestSecret(`secret-${index}`), lastUsedAt: value })),
    });
    const store = new McpStore(dir);
    const kept = values.map(([, expected]) => expected);
    expect(store.state().tokens.map((token) => token.lastUsedAt)).toEqual(kept);
    // A kept time is on the record. A dropped one is not there at all, which is the never-used state.
    expect(store.records().map((record) => record.lastUsedAt ?? null)).toEqual(kept);
    expect(store.records().map((record) => "lastUsedAt" in record)).toEqual(kept.map((time) => time !== null));
  });
});

describe("mcp route", () => {
  const servers: OverlayServer[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.stop()));
  });

  it("answers 404 when the switch is off and does not listen on a second port", async () => {
    const listen = vi.spyOn(http.Server.prototype, "listen");
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log);
    servers.push(server);
    const handler = createMcpRouteHandler({ desk: desk(), tokens: () => [], log, version: "0.19.1" });
    syncMcpRoute(server, false, handler);
    const port = await server.start(0);
    expect(listen).toHaveBeenCalledTimes(1);
    const response = await raw(port, { method: "GET", headers: mcpHeaders(SECRET_A) });
    expect(response.status).toBe(404);
    expect(response.body).toContain("Not found");
    listen.mockRestore();
  });

  it("refuses a non-loopback host and a null origin before the token is read", async () => {
    let reads = 0;
    const { port } = await start(desk(), () => {
      reads += 1;
      return [{ digest: digestSecret(SECRET_A) }];
    });
    const host = await raw(port, { headers: { ...mcpHeaders(SECRET_A), host: "example.com" } });
    const origin = await raw(port, { headers: { ...mcpHeaders(SECRET_A), origin: "null" } });
    expect(host.status).toBe(403);
    expect(origin.status).toBe(403);
    expect(reads).toBe(0);
  });

  it("returns the same 401 for a missing token, a wrong token, a query token, and a revoked digest", async () => {
    const dir = tempDir("cleric-mcp-auth-");
    const store = new McpStore(dir);
    await store.setEnabled(true);
    const created = await store.create("Cursor");
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log);
    servers.push(server);
    syncMcpRoute(server, true, createMcpRouteHandler({
      desk: desk(),
      tokens: () => store.records(),
      log,
      version: "0.19.1",
    }));
    const port = await server.start(0);
    const missing = await raw(port, { headers: mcpHeaders(), body: "{}" });
    const wrong = await raw(port, { headers: mcpHeaders(SECRET_B), body: "{}" });
    const query = await raw(port, {
      path: `/mcp?token=${encodeURIComponent(created.secret)}`,
      headers: mcpHeaders(),
      body: "{}",
    });
    expect(missing.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(query.status).toBe(401);
    expect(missing.body).toBe(wrong.body);
    expect(query.body).toBe(missing.body);
    expect(JSON.parse(missing.body)).toEqual({});
    await store.revoke(created.state.tokens[0]?.id ?? "");
    const revoked = await raw(port, { headers: mcpHeaders(created.secret), body: "{}" });
    expect(revoked.status).toBe(401);
    expect(revoked.body).toBe(missing.body);
    const lines = log.lines.join("\n");
    expect(lines).not.toContain(created.secret);
    expect(lines).not.toContain(SECRET_B);
    expect(lines).not.toContain(digestSecret(created.secret));
    expect(lines).toContain("mcp auth refused");
  });

  it("lists read, local, and live tools and redacts live values, actions, and speech", async () => {
    const { port, token } = await start(desk({
      tts: async () => ({
        mode: "builtin",
        state: { paused: true, queue: [], pending: [], current: { text: "spoken secret line" } },
      }),
    }), undefined, true);
    const listed = await rpc(port, token, "tools/list");
    expect(listed.status).toBe(200);
    const names = toolNames(listed.body);
    expect(names).toEqual(expect.arrayContaining([
      "status_read",
      "live_values_read",
      "stream_info_read",
      "category_search",
      "events_recent",
      "chat_recent",
      "layouts_list",
      "actions_list",
      "redeems_list",
      "sound_timers_list",
      "tts_status",
      "bot_state_read",
      "polls_state",
      "audit_recent",
    ]));
    expect(names).toEqual(expect.arrayContaining([
      "sound_timer_test",
      "tts_skip",
      "tts_pause",
      "tts_resume",
      "alert_skip",
      "alert_clear",
      "highlights_marker",
      "chat_send",
      "tts_speak",
      "layout_show",
      "redeem_test",
      "action_trigger",
      "polls_start",
      "polls_end",
      "polls_cancel",
      "polls_rerun",
      "polls_announce",
      "polls_graph_show",
    ]));
    for (const hidden of ["moderate_ban", "moderate_delete", "stream_update", "redeem_delete", "ask_pending", "ask_reply"]) {
      expect(names).not.toContain(hidden);
    }
    const live = await rpc(port, token, "tools/call", { name: "live_values_read", arguments: {} });
    const liveText = toolText(live.body);
    expect(liveText).toContain("hello");
    expect(liveText).toContain("there");
    expect(liveText).not.toContain("https://evil.example");
    const actions = await rpc(port, token, "tools/call", { name: "actions_list", arguments: {} });
    const actionText = toolText(actions.body);
    expect(actionText).toContain("webhook");
    expect(actionText).toContain("chat");
    expect(actionText).not.toContain("https://hooks.example");
    expect(actionText).not.toContain("welcome in");
    const speech = await rpc(port, token, "tools/call", { name: "tts_status", arguments: {} });
    const speechText = toolText(speech.body);
    expect(speechText).toContain("paused");
    expect(speechText).not.toContain("spoken secret line");
    const audit = await rpc(port, token, "tools/call", { name: "audit_recent", arguments: {} });
    expect(toolText(audit.body)).toBe("[]");
    const opened = await raw(port, { method: "GET", headers: mcpHeaders() });
    expect(opened.status).toBe(401);
    const allowed = await raw(port, { method: "DELETE", headers: mcpHeaders(token) });
    expect(allowed.status).toBe(200);
  });

  it("reads the stream form's state and category ids through the desk, scrubbed", async () => {
    const search = vi.fn(async () => [
      { id: "123", name: "Cozy https://evil.example/cat", boxArtUrl: "https://art.example/x" },
      { id: "bad/id", name: "Bad id https://evil.example/b" },
      { id: "456", name: "Mail me@example.com" },
    ]);
    const values = {
      "twitch.title": "Cozy https://evil.example/title",
      "twitch.game": "Quiet /home/user/game",
      "youtube.title": "Mail me@example.com",
      "kick.title": "Kick https://evil.example/kick",
      "kick.game": "Art",
    };
    const { port, token } = await start(desk({
      liveValues: async () => values,
      streamInfo: async () => ({
        values,
        tags: ["cozy", "bad https://evil.example/tag", "mail me@example.com"],
      }),
      searchCategories: search,
    }));
    const info = await rpc(port, token, "tools/call", { name: "stream_info_read", arguments: {} });
    const infoText = toolText(info.body);
    const infoValue = JSON.parse(infoText) as {
      platforms: Record<string, { title: string | null; category: string | null; tags: string[] | null }>;
    };
    expect(infoValue.platforms.twitch).toEqual({ title: "Cozy", category: "Quiet", tags: ["cozy", "bad", "mail"] });
    expect(infoValue.platforms.youtube).toEqual({ title: "Mail", category: null, tags: null });
    expect(infoValue.platforms.kick).toEqual({ title: "Kick", category: "Art", tags: null });
    for (const raw of ["https://evil.example", "/home/user/game", "me@example.com"]) expect(infoText).not.toContain(raw);

    const found = await rpc(port, token, "tools/call", {
      name: "category_search",
      arguments: { query: "Cozy https://evil.example/q", platform: "kick" },
    });
    expect(search).toHaveBeenCalledWith("Cozy", "kick");
    const foundText = toolText(found.body);
    expect(JSON.parse(foundText)).toEqual([{ id: "123", name: "Cozy" }, { id: "456", name: "Mail" }]);
    expect(foundText).not.toContain("boxArt");
    expect(foundText).not.toContain("https://evil.example");
    expect(foundText).not.toContain("me@example.com");

    const missing = await rpc(port, token, "tools/call", { name: "category_search", arguments: {} });
    expect(toolText(missing.body)).toBe("Enter a category to search for.");
    expect(search).toHaveBeenCalledTimes(1);

    const emptyStart = await start(desk());
    const empty = await rpc(emptyStart.port, emptyStart.token, "tools/call", { name: "category_search", arguments: { query: "nothing" } });
    expect(toolText(empty.body)).toBe("[]");
  });

  it("refuses a body over 32 KiB before the desk is called", async () => {
    let reads = 0;
    const { port, token } = await start(desk({
      status: async () => {
        reads += 1;
        return {};
      },
    }));
    const response = await raw(port, {
      headers: mcpHeaders(token),
      body: `{"pad":"${"x".repeat(32 * 1024)}"}`,
    });
    expect(response.status).toBe(413);
    expect(reads).toBe(0);
  });

  it("reports a matched token as used once per request, at the handler's clock, and never a refused one", async () => {
    const used: { id: string; at: number }[] = [];
    const { port } = await start(
      desk(),
      () => [
        { digest: digestSecret(SECRET_A), id: "tok-1" },
        // A bare digest has no record to mark.
        { digest: digestSecret(SECRET_B) },
      ],
      true,
      { used, now: () => 7 },
    );
    expect((await rpc(port, SECRET_A, "tools/list")).status).toBe(200);
    expect(used).toEqual([{ id: "tok-1", at: 7 }]);
    // Missing and wrong secrets are refused, so neither is a use.
    expect((await raw(port, { headers: mcpHeaders(), body: "{}" })).status).toBe(401);
    expect((await raw(port, { headers: mcpHeaders("wrong"), body: "{}" })).status).toBe(401);
    expect(used).toEqual([{ id: "tok-1", at: 7 }]);
    // Every authenticated request counts, whatever it then does.
    await rpc(port, SECRET_A, "tools/call", { name: "status_read", arguments: {} });
    await raw(port, { method: "DELETE", headers: mcpHeaders(SECRET_A) });
    expect(used).toEqual([{ id: "tok-1", at: 7 }, { id: "tok-1", at: 7 }, { id: "tok-1", at: 7 }]);
    // The second token authenticates, but it has no id to report.
    expect((await rpc(port, SECRET_B, "tools/list")).status).toBe(200);
    expect(used).toHaveLength(3);
  });

  async function start(
    read: McpReadDesk,
    tokens: (() => readonly { digest: string; id?: string }[]) | undefined = undefined,
    enabled = true,
    used: { used: { id: string; at: number }[]; now: () => number } = { used: [], now: Date.now },
  ): Promise<{ port: number; token: string; used: { id: string; at: number }[] }> {
    const dir = tempDir("cleric-mcp-route-");
    const store = new McpStore(dir);
    if (enabled) await store.setEnabled(true);
    const created = await store.create("Cursor");
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log);
    servers.push(server);
    syncMcpRoute(server, enabled, createMcpRouteHandler({
      desk: read,
      tokens: () => (tokens ? tokens() : store.records()),
      log,
      version: "0.19.1",
      markUsed: (id, at) => used.used.push({ id, at }),
      now: used.now,
    }));
    const port = await server.start(0);
    return { port, token: created.secret, used: used.used };
  }
});

describe("mcp redaction", () => {
  it("drops a url from a title, a webhook url, speech text, and bot secrets", () => {
    expect(redactLiveValues({ "twitch.title": "watch https://evil.example/x now", "not.a.key": "nope" })["twitch.title"]).not.toContain("http");
    const actions = JSON.stringify(redactActions({
      rules: [{ id: "r", name: "n", enabled: true, kinds: ["tip"], steps: [{ type: "webhook", url: "https://hooks.example/a" }] }],
    }));
    expect(actions).toContain("webhook");
    expect(actions).not.toContain("hooks.example");
    const speech = JSON.stringify(redactTts({ mode: "external", state: { paused: false, queue: [{ text: "secret line" }], pending: [], current: null } }));
    expect(speech).not.toContain("secret line");
    expect(speech).toContain("external");
    const bot = JSON.stringify(redactBot({
      commands: [{ name: "hi", enabled: true, cooldownSec: 10, userCooldownSec: 20, response: "token-body" }],
      timers: [{ name: "soon", enabled: false, intervalSec: 30, messages: ["hidden"] }],
      hooks: [{ url: "https://hooks.example/hook" }],
      googleClientSecretSet: true,
    }));
    expect(bot).not.toContain("token-body");
    expect(bot).not.toContain("hooks.example");
    expect(bot).not.toContain("hidden");
  });

  it("scrubs stream info and category titles, and keeps only ids and titles", () => {
    const info = redactStreamInfo({
      values: {
        "twitch.title": "Watch https://evil.example/x now",
        "twitch.game": "Play /home/user/game",
        "kick.title": "Mail me@example.com",
        "youtube.title": "Quiet",
      },
      tags: ["cozy", "bad https://evil.example/tag", "mail me@example.com"],
    });
    const infoText = JSON.stringify(info);
    expect(info.platforms.twitch).toEqual({ title: "Watch  now", category: "Play", tags: ["cozy", "bad", "mail"] });
    expect(info.platforms.kick).toEqual({ title: "Mail", category: null, tags: null });
    expect(info.platforms.youtube).toEqual({ title: "Quiet", category: null, tags: null });
    expect(infoText).not.toContain("https://evil.example");
    expect(infoText).not.toContain("/home/user/game");
    expect(infoText).not.toContain("me@example.com");

    const hits = redactCategorySearch([
      { id: "123", name: "Cozy https://evil.example/cat", boxArtUrl: "https://art.example/x" },
      { id: "bad/id", name: "Bad id https://evil.example/b" },
      { id: "456", name: "Mail me@example.com" },
      { id: "789", name: "Path /tmp/game" },
    ]);
    expect(hits).toEqual([{ id: "123", name: "Cozy" }, { id: "456", name: "Mail" }, { id: "789", name: "Path" }]);
    const hitsText = JSON.stringify(hits);
    expect(hitsText).not.toContain("boxArt");
    expect(hitsText).not.toContain("https://");
    expect(hitsText).not.toContain("me@example.com");
    expect(hitsText).not.toContain("/tmp/game");
  });

  it("scrubs poll question and option text and keeps the recent list and settings", () => {
    const state = redactPolls({
      announce: true,
      announceNote: "No bot account is connected, so watch https://evil.example/a now",
      showGraph: false,
      graphStyle: "pie",
      active: {
        id: "poll-1",
        question: "Best snack? https://evil.example/a",
        status: "running",
        startedAt: 1_000,
        endsAt: 61_000,
        endedAt: null,
        options: [
          { letter: "A", text: "Pizza at /tmp/pizza.png", votes: 2, percent: 67, leading: true, voter: "should-drop" },
          { letter: "B", text: "Tacos", votes: 1, percent: 33, leading: false },
        ],
        total: 3,
        winnerLetters: ["A", "Z", 7],
        tie: false,
        votes: { "twitch:viewer-1": 0 },
      },
      history: [{
        id: "poll-0",
        question: "Old question https://evil.example/b",
        options: ["Yes", "/home/user/yes.txt"],
        durationSec: 60,
        startedAt: 1,
        endedAt: 2,
        status: "ended",
        counts: [3, 1],
        total: 4,
        winnerLetters: ["A"],
      }],
    });
    const text = JSON.stringify(state);
    expect(text).not.toContain("https://evil.example");
    expect(text).not.toContain("/tmp/pizza.png");
    expect(text).not.toContain("/home/user/yes.txt");
    expect(text).not.toContain("should-drop");
    expect(text).not.toContain("viewer-1");
    expect(state.graphStyle).toBe("pie");
    expect(state.showGraph).toBe(false);
    expect(state.active?.question).toBe("Best snack?");
    expect(state.active?.options[0]?.text).toBe("Pizza at");
    expect(state.active?.winnerLetters).toEqual(["A"]);
    expect(state.history[0]?.question).toBe("Old question");
    expect(state.history[0]?.options).toEqual(["Yes", ""]);
    expect(state.announceNote).not.toContain("https://evil.example");
  });
});
