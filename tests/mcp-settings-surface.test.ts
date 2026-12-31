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
import {
  SETTINGS_BUCKETS,
  SETTINGS_EXCLUDED_KEYS,
  SETTINGS_FULL_KEYS,
  SETTINGS_PRESENCE_KEYS,
  SETTINGS_SETTABLE_KEYS,
  redactBlockedTerms,
  redactConnections,
  redactSettings,
  redactUpdateStatus,
  type SettingsBucket,
  type SettingsSettableKey,
} from "../src/shared/mcp-tools";
import { confirmSentence, planMcpCall } from "../src/shared/mcp-policy";
import { defaultFeed } from "../src/shared/feed-toggles";
import { defaultHighlights } from "../src/shared/highlights";
import type { Settings } from "../src/shared/types";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

const servers: OverlayServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

/** Every top-level Settings key, checked against the interface at compile time. */
const ALL_SETTINGS_KEYS = {
  twitchClientId: true,
  twitchChannel: true,
  youtubeChannelId: true,
  kickRelayUrl: true,
  overlayPort: true,
  alwaysOnTop: true,
  autoImportFirebot: true,
  feed: true,
  sendTargets: true,
  chatAlert: true,
  platforms: true,
  appearance: true,
  updateCheck: true,
  optionalCounts: true,
  dashboardLayout: true,
  highlights: true,
  overlayNotice: true,
  reelThumbnailStyle: true,
  vodThumbnailStyle: true,
  nav: true,
  windowBounds: true,
} as const satisfies Record<keyof Settings, true>;

const EXPECTED_FULL = [
  "twitchChannel",
  "youtubeChannelId",
  "overlayPort",
  "alwaysOnTop",
  "feed",
  "sendTargets",
  "chatAlert",
  "platforms",
  "appearance",
  "updateCheck",
  "optionalCounts",
  "dashboardLayout",
] as const;

const EXPECTED_PRESENCE = ["twitchClientId", "kickRelayUrl"] as const;
const EXPECTED_EXCLUDED = ["autoImportFirebot", "highlights", "overlayNotice", "reelThumbnailStyle", "vodThumbnailStyle", "nav", "windowBounds"] as const;

/** A secret-shaped value planted where the settings read must never carry it. */
const SECRET = "sk-live-PLANTED000000000000000000000000";
/** A filesystem path planted in the chime slice. */
const PLANTED_PATH = "/Users/someone/sounds/chime.wav";

/** The valid value each settable slice takes in the enumeration test. */
const VALID_VALUES: Record<SettingsSettableKey, unknown> = {
  twitchChannel: "examplechannel",
  youtubeChannelId: `UC${"a".repeat(22)}`,
  overlayPort: 4900,
  alwaysOnTop: true,
  feed: { emotes: { bttv: false } },
  sendTargets: { twitch: true, youtube: false },
  chatAlert: { enabled: true, volume: 0.5 },
  platforms: { enabled: ["twitch"] },
  appearance: "light",
  updateCheck: false,
  optionalCounts: { twitchSubs: true },
  dashboardLayout: { order: ["tonight", "stream-health"], hidden: ["mod-log"] },
};

function fullSettings(over: Partial<Record<string, unknown>> = {}): Settings {
  return {
    twitchClientId: "client-id-on-file",
    twitchChannel: "examplechannel",
    youtubeChannelId: `UC${"a".repeat(22)}`,
    kickRelayUrl: "wss://relay.example.invalid",
    overlayPort: 4777,
    alwaysOnTop: false,
    autoImportFirebot: true,
    feed: defaultFeed(),
    sendTargets: { twitch: true, youtube: false, kick: false },
    chatAlert: { enabled: false, volume: 0.7, cooldownMs: 2_000, notices: false, soundPath: "", outputDeviceId: "" },
    platforms: { confirmed: true, enabled: ["twitch"], kickAcknowledged: false },
    appearance: "dark",
    updateCheck: true,
    optionalCounts: { twitchSubs: false, youtubeMembers: false },
    dashboardLayout: { order: ["tonight", "stream-health"], hidden: [], sizes: {}, chatSide: "right" },
    highlights: defaultHighlights(),
    overlayNotice: { dismissed: true },
    reelThumbnailStyle: null,
    vodThumbnailStyle: null,
    nav: { onStream: "chat" },
    windowBounds: { x: 20, y: 20, width: 1200, height: 800 },
    ...over,
  } as Settings;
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
    settings: () => fullSettings(),
    connections: () => ({ status: {}, auth: {}, obs: null }),
    updateStatus: () => ({ version: "0.38.0", mode: "inactive", phase: "idle", message: "Check for updates looks at the GitHub release.", autoCheck: true }),
    blockedWords: async () => ({ words: [], bot: false, speech: false, ask: false }),
    saveSettings: async () => fullSettings(),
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
  const dir = tempDir("cleric-mcp-settings-");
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

describe("the Settings key partition", () => {
  it("buckets every key of Settings exactly once, with the excluded keys listed here", () => {
    expect(Object.keys(SETTINGS_BUCKETS).sort()).toEqual(Object.keys(ALL_SETTINGS_KEYS).sort());
    expect([...SETTINGS_FULL_KEYS].sort()).toEqual([...EXPECTED_FULL].sort());
    expect([...SETTINGS_PRESENCE_KEYS].sort()).toEqual([...EXPECTED_PRESENCE].sort());
    expect([...SETTINGS_EXCLUDED_KEYS].sort()).toEqual([...EXPECTED_EXCLUDED].sort());
    const buckets: readonly SettingsBucket[] = ["full", "presence", "excluded"];
    for (const key of Object.keys(SETTINGS_BUCKETS)) {
      const placements = buckets.filter((bucket) => {
        if (bucket === "full") return (SETTINGS_FULL_KEYS as readonly string[]).includes(key);
        if (bucket === "presence") return (SETTINGS_PRESENCE_KEYS as readonly string[]).includes(key);
        return (SETTINGS_EXCLUDED_KEYS as readonly string[]).includes(key);
      });
      expect(placements, key).toHaveLength(1);
      expect(placements[0]).toBe(SETTINGS_BUCKETS[key as keyof Settings]);
    }
    // Every full slice is settable in this batch; the presence and excluded keys are not.
    expect([...SETTINGS_SETTABLE_KEYS].sort()).toEqual([...EXPECTED_FULL].sort());
  });

  it("returns no secret-shaped value or path from a hostile settings object, at any depth", () => {
    const settings = fullSettings({
      twitchClientId: SECRET,
      kickRelayUrl: `wss://relay.example.invalid/${SECRET}`,
      feed: { ...defaultFeed(), apiKey: SECRET, emotes: { bttv: true, ffz: true, seventv: true, token: SECRET } },
      sendTargets: { twitch: true, youtube: false, kick: false, secret: SECRET },
      chatAlert: { enabled: true, volume: 0.5, cooldownMs: 1000, notices: false, soundPath: PLANTED_PATH, outputDeviceId: "default", apiKey: SECRET },
      platforms: { confirmed: true, enabled: ["twitch"], kickAcknowledged: false, secret: SECRET },
      optionalCounts: { twitchSubs: true, youtubeMembers: false, secret: SECRET },
      dashboardLayout: { order: ["tonight"], hidden: [], secret: SECRET },
      highlights: { sourceFolder: PLANTED_PATH, whisperModel: SECRET },
      extra: SECRET,
    });
    const read = redactSettings(settings);
    const shown = JSON.stringify(read);
    expect(shown).not.toContain(SECRET);
    expect(shown).not.toContain(PLANTED_PATH);
    expect(read.twitchClientIdSet).toBe(true);
    expect(read.kickRelayUrlSet).toBe(true);
    expect(read.chatAlert.soundPathSet).toBe(true);
    expect(shown).not.toContain("apiKey");
    expect(shown).not.toContain("secret");
  });

  it("does not carry a token, password, or extra key out of the connections read", () => {
    const read = redactConnections({
      status: {
        twitch: { state: "connected", detail: "Connected", viewers: 12, token: SECRET },
        youtube: { state: "offline", detail: "Offline", viewers: null, sendAccount: "yt-account", canSend: false, sendGap: "permission" },
        kick: { state: "live", detail: "Live", viewers: 3, account: "kick-account" },
        rumble: { state: "idle", detail: "Read only", viewers: null },
        overlay: { listening: true, host: "127.0.0.1", port: 4777 },
      },
      auth: { loggedIn: true, login: "caster", userId: "42", scopes: ["chat:read"], missingScopes: [], clientIdSet: true, token: SECRET },
      obs: { host: "127.0.0.1", port: 4455, connect: true, allowRemote: false, hasPassword: true, password: SECRET, connected: true, scenes: [] },
    });
    const shown = JSON.stringify(read);
    expect(shown).not.toContain(SECRET);
    expect(read.platforms.twitch.login).toBe("caster");
    expect(read.platforms.twitch.viewers).toBe(12);
    expect(read.platforms.youtube.sendGap).toBe("permission");
    expect(read.platforms.kick.account).toBe("kick-account");
    expect(read.obs?.passwordSet).toBe(true);
    expect(read.obs?.connected).toBe(true);
  });

  it("reads the updater's recorded state without inventing a check time or calling check", () => {
    const read = redactUpdateStatus({
      version: "0.38.0",
      mode: "appimage",
      phase: "available",
      remoteVersion: "0.39.0",
      message: "Update available. 0.39.0 is ready to download.",
      autoCheck: true,
      token: SECRET,
    });
    expect(read.updateAvailable).toBe(true);
    expect(read.availableVersion).toBe("0.39.0");
    expect(read.lastCheckedAt).toBeNull();
    expect(JSON.stringify(read)).not.toContain(SECRET);
  });

  it("serves the four new reads through the route without a grant and without a planted secret", async () => {
    const started = await start({
      read: desk({
        settings: () => fullSettings({ twitchClientId: SECRET, kickRelayUrl: `wss://relay.example.invalid/${SECRET}` }),
        connections: () => ({
          status: { twitch: { state: "connected", detail: "Connected", viewers: 4 }, youtube: { state: "offline", detail: "", viewers: null }, kick: { state: "idle", detail: "", viewers: null }, rumble: { state: "idle", detail: "", viewers: null } },
          auth: { loggedIn: true, login: "caster", userId: "42", scopes: ["chat:read"], missingScopes: [], clientIdSet: true },
          obs: { host: "127.0.0.1", port: 4455, connect: true, allowRemote: false, hasPassword: true, connected: true },
        }),
        updateStatus: () => ({ version: "0.38.0", mode: "inactive", phase: "idle", message: "This platform has no updater.", autoCheck: true }),
        blockedWords: async () => ({ words: [{ word: "badword", action: "delete", timeoutSec: 60 }], bot: true, speech: true, ask: false }),
      }),
    });
    for (const name of ["settings_read", "connections_read", "update_status_read", "blocked_terms_read"]) {
      const response = await raw(started.port, started.token, "tools/call", { name, arguments: {} });
      expect(toolIsError(response.body), name).toBe(false);
      expect(toolText(response.body), name).not.toContain(SECRET);
    }
    const blocked = await raw(started.port, started.token, "tools/call", { name: "blocked_terms_read", arguments: {} });
    expect(toolText(blocked.body)).toContain("\"badword\"");
  });

  it("reads the shared blocked list through the store's own parser and caps it", () => {
    const read = redactBlockedTerms({
      words: [
        { word: "Bad Word", action: "timeout", timeoutSec: 600 },
        { word: "bad word", action: "ban", timeoutSec: 60 },
        "another",
        { word: "x", action: "delete" },
      ],
      bot: true,
      speech: true,
      ask: false,
      secret: SECRET,
    });
    expect(read.words).toEqual([
      { word: "bad word", action: "timeout", timeoutSec: 600 },
      { word: "another", action: "delete", timeoutSec: 60 },
    ]);
    expect(read).not.toHaveProperty("secret");
  });
});

describe("settings_set writes", () => {
  it("accepts every settable slice and refuses every non-settable readable slice plainly", () => {
    for (const slice of SETTINGS_SETTABLE_KEYS) {
      const planned = planMcpCall("settings_set", { slice, value: VALID_VALUES[slice] });
      expect(planned.ok, slice).toBe(true);
      if (!planned.ok) continue;
      if (planned.call.tool !== "settings_set") throw new Error("wrong tool");
      expect(planned.call.slice).toBe(slice);
    }
    for (const slice of SETTINGS_PRESENCE_KEYS) {
      const planned = planMcpCall("settings_set", { slice, value: "value" });
      expect(planned.ok, slice).toBe(false);
      if (planned.ok) continue;
      expect(planned.refused, slice).toBe(false);
      expect(planned.message, slice).toContain("Settings page");
    }
    for (const slice of ["highlights", ...SETTINGS_EXCLUDED_KEYS]) {
      const planned = planMcpCall("settings_set", { slice, value: true });
      expect(planned.ok, slice).toBe(false);
      if (planned.ok) continue;
      expect(planned.refused, slice).toBe(false);
      expect(planned.message).not.toBe("");
    }
    expect(planMcpCall("settings_set", { slice: "notAKey", value: true })).toMatchObject({ ok: false, refused: true });
    expect(planMcpCall("settings_set", { slice: "overlayPort", value: true })).toMatchObject({ ok: false, refused: false });
    expect(planMcpCall("settings_set", { slice: "alwaysOnTop", value: true, extra: 1 })).toMatchObject({ ok: false, refused: true });
    // A platforms object without an enabled list would reset the selection to
    // the default, and Kick without its acknowledgement would be dropped.
    expect(planMcpCall("settings_set", { slice: "platforms", value: { confirmed: true } })).toMatchObject({ ok: false, refused: false });
    expect(planMcpCall("settings_set", { slice: "platforms", value: { enabled: ["kick"] } })).toMatchObject({ ok: false, refused: false });
    // The dashboard layout is whole, not a partial patch.
    expect(planMcpCall("settings_set", { slice: "dashboardLayout", value: { hidden: ["mod-log"] } })).toMatchObject({ ok: false, refused: false });
  });

  it("drives every settable slice through the app's own entry, with the worst case named", async () => {
    let clock = 1_000;
    const saved: unknown[] = [];
    const autoChecks: boolean[] = [];
    let current = fullSettings();
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({
        settings: () => current,
        saveSettings: async (patch) => {
          saved.push(patch);
          const row = patch as Record<string, unknown>;
          current = fullSettings(row as Partial<Record<string, unknown>>);
          return current;
        },
        setUpdateAutoCheck: async (on) => {
          autoChecks.push(on);
          current = fullSettings({ updateCheck: on });
          return { autoCheck: on };
        },
      }),
      confirm,
      now: () => clock,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { settings: true });

    for (const slice of SETTINGS_SETTABLE_KEYS) {
      clock += 60_000;
      const response = await raw(started.port, started.token, "tools/call", {
        name: "settings_set",
        arguments: { slice, value: VALID_VALUES[slice] },
      });
      expect(toolIsError(response.body), slice).toBe(false);
      if (slice === "updateCheck") {
        expect(autoChecks).toEqual([false]);
      } else {
        expect(saved.at(-1), slice).toEqual({ [slice]: VALID_VALUES[slice] });
      }
    }
    expect(confirm).toHaveBeenCalledTimes(SETTINGS_SETTABLE_KEYS.length);

    // The two worst cases the brief names are in the confirm sentences.
    const port = planMcpCall("settings_set", { slice: "overlayPort", value: 4900 });
    if (port.ok && port.call.tool === "settings_set") {
      expect(confirmSentence("Cursor", port.call)).toContain("overlay port to 4900");
      expect(confirmSentence("Cursor", port.call)).toContain("restarts on the new port");
    }
    const platforms = planMcpCall("settings_set", { slice: "platforms", value: { enabled: ["twitch"] } });
    if (platforms.ok && platforms.call.tool === "settings_set") {
      expect(confirmSentence("Cursor", platforms.call)).toContain("Turning a platform off");
    }
  });

  it("records the named slice's prior and new value, through the same redactor as the read", async () => {
    let clock = 1_000;
    let current = fullSettings({ overlayPort: 4777 });
    const started = await start({
      read: desk({
        settings: () => current,
        saveSettings: async (patch) => {
          const row = patch as Record<string, unknown>;
          current = fullSettings(row as Partial<Record<string, unknown>>);
          return current;
        },
      }),
      confirm: async () => "allow",
      now: () => clock,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { settings: true });
    clock += 60_000;
    const response = await raw(started.port, started.token, "tools/call", {
      name: "settings_set",
      arguments: { slice: "overlayPort", value: 4900 },
    });
    expect(toolIsError(response.body)).toBe(false);
    const record = started.audit.recent()[0];
    expect(record?.tool).toBe("settings_set");
    expect(record?.before).toEqual({ slice: "overlayPort", value: 4777 });
    expect(record?.after).toEqual({ slice: "overlayPort", value: 4900 });
  });
});

describe("blocked_terms_set writes", () => {
  it("replaces the shared list through the store's own save entry and audits both lists", async () => {
    let clock = 1_000;
    let current: unknown = { words: [{ word: "oldword", action: "delete", timeoutSec: 60 }], bot: true, speech: true, ask: false };
    const saveBlockedWords = vi.fn(async (input: unknown) => {
      const row = input as Record<string, unknown>;
      current = { words: row.words, bot: row.bot ?? true, speech: row.speech ?? true, ask: row.ask ?? false };
      return current;
    });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ blockedWords: async () => current, saveBlockedWords }),
      confirm,
      now: () => clock,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { safety: true });
    clock += 60_000;
    const response = await raw(started.port, started.token, "tools/call", {
      name: "blocked_terms_set",
      arguments: { words: ["Bad Word", "another", { word: "TimeoutWord", action: "timeout", timeoutSec: 600 }], bot: false },
    });
    expect(toolIsError(response.body)).toBe(false);
    expect(saveBlockedWords).toHaveBeenCalledTimes(1);
    expect(saveBlockedWords.mock.calls[0]?.[0]).toEqual({
      words: [
        { word: "bad word", action: "delete", timeoutSec: 60 },
        { word: "another", action: "delete", timeoutSec: 60 },
        { word: "timeoutword", action: "timeout", timeoutSec: 600 },
      ],
      bot: false,
    });
    const record = started.audit.recent()[0];
    expect(record?.tool).toBe("blocked_terms_set");
    expect(record?.before).toEqual({ words: [{ word: "oldword", action: "delete", timeoutSec: 60 }], bot: true, speech: true, ask: false });
    expect(record?.after).toEqual({
      words: [
        { word: "bad word", action: "delete", timeoutSec: 60 },
        { word: "another", action: "delete", timeoutSec: 60 },
        { word: "timeoutword", action: "timeout", timeoutSec: 600 },
      ],
      bot: false,
      speech: true,
      ask: false,
    });
    expect(confirm.mock.calls[0]?.[0].sentence).toContain("replace the shared blocked word list with 3 blocked words");
    expect(confirm.mock.calls[0]?.[0].sentence).toContain("bot filter stays off");
  });
});
