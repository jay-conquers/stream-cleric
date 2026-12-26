import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountDeskService, type AccountDeskDeps } from "../src/main/account-desk-service";
import { DEFAULT_SETTINGS } from "../src/main/settings";
import type { BotHandle } from "../packages/bot/src/index.ts";
import { ConfigGuard } from "../src/shared/config-guard";
import type { SettingsPatch } from "../src/shared/api";
import type { BotSnapshot } from "../src/shared/bot-snapshot";
import type { AuthState, ConnectionStatus, Settings } from "../src/shared/types";
import type { YoutubeDeskState } from "../src/shared/youtube/desk-state";
import { youtubeDesk, YOUTUBE_SAME_CHANNEL_WARNING } from "../src/main/youtube/desk";
import { YOUTUBE_OAUTH_SCOPE } from "../src/shared/platform/youtube-oauth";
import { tempDir, writeJson } from "./helpers/tmp";

const LOGGED_OUT: AuthState = {
  loggedIn: false,
  login: null,
  userId: null,
  scopes: [],
  missingScopes: [],
  clientIdSet: true,
};

function copySettings(patch: Partial<Settings> = {}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...patch,
    feed: { ...DEFAULT_SETTINGS.feed, ...patch.feed, emotes: { ...DEFAULT_SETTINGS.feed.emotes, ...patch.feed?.emotes } },
    platforms: { ...DEFAULT_SETTINGS.platforms, enabled: [...DEFAULT_SETTINGS.platforms.enabled], ...patch.platforms },
    sendTargets: { ...DEFAULT_SETTINGS.sendTargets, ...patch.sendTargets },
  };
}

function deskState(patch: Partial<YoutubeDeskState> = {}): YoutubeDeskState {
  return {
    connected: false,
    account: null,
    channelId: null,
    scopes: [],
    status: "Signed out",
    login: null,
    purpose: null,
    reconnect: null,
    ...patch,
  };
}

function harness(patch: Partial<AccountDeskDeps> = {}) {
  const dir = tempDir("cleric-accounts-");
  let current = copySettings();
  let auth = { ...LOGGED_OUT };
  let status = {
    twitch: { state: "idle", detail: "" },
    youtube: { state: "idle", detail: "Waiting" },
    kick: { state: "idle", detail: "Connected" },
    overlay: { listening: true, host: "127.0.0.1", port: 4777, urls: { combined: "", alerts: "", chat: "" } },
  } as ConnectionStatus;
  let youtube = deskState();
  const events: unknown[] = [];
  const updates: SettingsPatch[] = [];
  const log = { error: vi.fn() };
  const botService = {
    setIdentity: vi.fn(async () => undefined),
    reconnectPlatform: vi.fn(async () => undefined),
    setEnabledPlatforms: vi.fn(async () => undefined),
    startLogin: vi.fn(async () => undefined),
    logout: vi.fn(),
    saveCommand: vi.fn(async () => undefined),
    deleteCommand: vi.fn(async () => undefined),
    saveTimer: vi.fn(async () => undefined),
    deleteTimer: vi.fn(async () => undefined),
    saveFilters: vi.fn(async () => undefined),
    saveExtras: vi.fn(async () => undefined),
    saveHook: vi.fn(async () => undefined),
    deleteHook: vi.fn(async () => undefined),
    testHook: vi.fn(async () => ({ ok: true, status: 204, ms: 3, detail: "" })),
    invokeCommand: vi.fn(async (input: { platform: string; command: string }) => ({ ok: true, outcome: { outcome: "fired", platform: input.platform, command: input.command } })),
    importSe: vi.fn(async () => undefined),
    importJson: vi.fn(async () => undefined),
    addImported: vi.fn(async () => ({ commandsAdded: 1, timersAdded: 0, skipped: [] })),
    exportConfig: vi.fn(async () => ({ commands: [] })),
    startYoutubeLogin: vi.fn(async () => undefined),
    logoutYoutube: vi.fn(),
    cancelYoutubeLogin: vi.fn(),
    setAccounts: vi.fn(async () => undefined),
    saveGoogleClient: vi.fn(async () => undefined),
  };
  const snapshot = { channelLogin: "caster" } as BotSnapshot;
  let bot: BotHandle | null = null;
  const deps: AccountDeskDeps = {
    dir: () => dir,
    files: new ConfigGuard(),
    load: () => current,
    update: async (next) => {
      updates.push(next);
      current = copySettings({
        ...current,
        ...next,
        feed: next.feed ? { ...current.feed, ...next.feed } : current.feed,
        platforms: next.platforms ? { ...current.platforms, ...next.platforms, enabled: [...(next.platforms.enabled ?? current.platforms.enabled)] } : current.platforms,
        sendTargets: next.sendTargets ? { ...current.sendTargets, ...next.sendTargets } : current.sendTargets,
        highlights: next.highlights ? { ...current.highlights, ...next.highlights } : current.highlights,
      });
      return current;
    },
    authState: () => auth,
    login: vi.fn(async () => undefined),
    cancelLogin: vi.fn(),
    logout: vi.fn(),
    forgetStream: vi.fn(),
    clearSession: vi.fn(),
    clearListed: vi.fn(),
    clearBroadcaster: vi.fn(),
    chatterPollOn: () => true,
    refreshChatters: vi.fn(async () => undefined),
    setBotIdentity: (identity) => bot?.service.setIdentity(identity),
    reconnectBot: (platform) => bot?.service.reconnectPlatform(platform),
    setYoutubeChannel: vi.fn(),
    restartOverlay: vi.fn(async () => 4800),
    overlayHost: () => "127.0.0.1",
    status: () => status,
    setStatus: (next) => {
      status = next;
    },
    emit: (event) => events.push(event),
    redeemSnapshot: () => undefined,
    publishSoundTimers: vi.fn(),
    alwaysOnTop: vi.fn(),
    appearance: vi.fn(),
    setEmotes: vi.fn(),
    clearModLog: vi.fn(),
    twitchOn: () => current.platforms.enabled.includes("twitch"),
    youtubeOn: () => current.platforms.enabled.includes("youtube"),
    kickOn: () => current.platforms.enabled.includes("kick"),
    retargetNotices: vi.fn(),
    openKick: vi.fn(async () => undefined),
    syncTips: vi.fn(),
    syncEnabledPlatforms: vi.fn(),
    syncOptionalCounts: vi.fn(),
    resetYoutubeMembers: vi.fn(),
    refreshStream: vi.fn(async () => undefined),
    armStreamPoll: vi.fn(),
    log,
    bot: () => bot,
    stopEmbedded: vi.fn(async () => undefined),
    useEmbedded: vi.fn(async () => undefined),
    youtubeState: () => youtube,
    youtubeReady: () => ({ canSend: youtube.connected, hint: "" }),
    youtubeConnect: vi.fn(async () => {
      youtube = deskState({ connected: true, account: "Tube", channelId: "UCexamplechannel00000001" });
    }),
    youtubeCancel: vi.fn(),
    youtubeLogout: vi.fn(),
    youtubeAllowMembers: vi.fn(async () => {
      youtube = deskState({ login: { verificationUri: "https://example.test/allow", expiresAt: 1 }, purpose: "members" });
    }),
    youtubeAllowUploads: vi.fn(async () => {
      youtube = deskState({ login: { verificationUri: "https://example.test/allow-uploads", expiresAt: 1 }, purpose: "upload" });
    }),
    youtubeLoginForBot: vi.fn(async () => ({ accessToken: "ya29.token" })),
    enabledPlatforms: () => current.platforms.enabled,
    ircSetChannel: vi.fn(),
    ircStop: vi.fn(),
    noticesStop: vi.fn(),
    refreshViewers: vi.fn(),
    kickSnapshot: () => ({ userId: null, account: null, detail: "Waiting" }),
    kickScopes: () => [],
    kickDetail: () => status.kick.detail,
    kickBeginLogin: vi.fn(async () => undefined),
    kickCancelLogin: vi.fn(),
    kickLoginWaiting: vi.fn(() => false),
    kickLogout: vi.fn(),
    pushLive: vi.fn(),
    ...patch,
  };
  return {
    service: new AccountDeskService(deps),
    deps,
    dir,
    events,
    updates,
    log,
    status: () => status,
    setAuth: (next: AuthState) => {
      auth = next;
    },
    setBot: (next: BotHandle | null) => {
      bot = next;
    },
    botService,
    snapshot,
    useBot() {
      bot = { service: botService, snapshot: () => snapshot, port: 1, close: async () => undefined } as unknown as BotHandle;
    },
  };
}

describe("account settings", () => {
  it("logs out when the Twitch client id changes and follows a new channel", async () => {
    const box = harness();
    box.useBot();
    await box.service.updateSettings({ twitchClientId: "client1234567890" });
    expect(box.deps.logout).toHaveBeenCalledTimes(1);
    expect(box.deps.forgetStream).toHaveBeenCalledTimes(1);

    await box.service.updateSettings({ twitchChannel: "otherchannel" });
    expect(box.deps.clearSession).toHaveBeenCalledWith("twitch");
    expect(box.deps.clearListed).toHaveBeenCalledTimes(1);
    expect(box.deps.clearBroadcaster).toHaveBeenCalledTimes(1);
    expect(box.deps.refreshChatters).toHaveBeenCalledTimes(1);
    expect(box.botService.setIdentity).toHaveBeenCalledWith({ channelLogin: "otherchannel" });
    expect(box.deps.retargetNotices).toHaveBeenCalled();
    expect(box.deps.ircSetChannel).toHaveBeenCalledWith("otherchannel");
  });

  it("points YouTube at the new channel and restarts the overlay port", async () => {
    const box = harness();
    box.useBot();
    await box.service.updateSettings({ youtubeChannelId: "UCexamplechannel00000001" });
    expect(box.deps.clearSession).toHaveBeenCalledWith("youtube");
    expect(box.deps.setYoutubeChannel).toHaveBeenCalledWith("UCexamplechannel00000001");
    expect(box.botService.setIdentity).toHaveBeenCalledWith({ youtubeChannelId: "UCexamplechannel00000001" });

    box.deps.redeemSnapshot = () => ({ rewards: [] } as never);
    await box.service.updateSettings({ overlayPort: 4800, alwaysOnTop: true, appearance: "light" });
    expect(box.deps.restartOverlay).toHaveBeenCalledWith(4800);
    expect(box.status().overlay.port).toBe(4800);
    expect(box.events.some((event) => (event as { type: string }).type === "redeems")).toBe(true);
    expect(box.deps.alwaysOnTop).toHaveBeenCalledWith(true);
    expect(box.deps.appearance).toHaveBeenCalledWith("light");
    expect(box.deps.publishSoundTimers).toHaveBeenCalled();
  });

  it("clears the mod log when that feed is turned off and opens Kick after a relay change", async () => {
    const box = harness();
    await box.service.updateSettings({
      feed: { ...copySettings().feed, modLog: false },
      platforms: { confirmed: true, enabled: ["kick"], kickAcknowledged: true },
      kickRelayUrl: "wss://relay.example/socket",
    });
    expect(box.deps.clearModLog).toHaveBeenCalledTimes(1);
    expect(box.events).toContainEqual({ type: "mod-log-clear" });
    expect(box.deps.openKick).toHaveBeenCalledTimes(1);
    expect(box.deps.syncEnabledPlatforms).toHaveBeenCalledTimes(1);
    expect(box.updates.some((patch) => patch.sendTargets?.kick === true)).toBe(true);
    expect(box.deps.syncTips).toHaveBeenCalled();
  });
});

describe("account login", () => {
  it("refreshes stream info after Twitch login and still arms the poll when that read fails", async () => {
    const box = harness();
    box.setAuth({ ...LOGGED_OUT, loggedIn: true, login: "caster", userId: "42" });
    await expect(box.service.startLogin()).resolves.toMatchObject({ login: "caster" });
    expect(box.deps.login).toHaveBeenCalledWith();
    expect(box.deps.refreshStream).toHaveBeenCalledWith(true);
    expect(box.deps.armStreamPoll).toHaveBeenCalledTimes(1);

    const failed = harness({
      refreshStream: vi.fn(async () => {
        throw new Error("Helix is down");
      }),
    });
    await failed.service.startLogin();
    expect(failed.log.error).toHaveBeenCalledWith("stream info after login failed", { message: "Helix is down" });
    expect(failed.deps.armStreamPoll).toHaveBeenCalledTimes(1);
  });

  it("cancels, logs out, and starts the optional-count consent", async () => {
    const box = harness();
    box.service.cancelLogin();
    expect(box.deps.cancelLogin).toHaveBeenCalledTimes(1);
    box.service.logout();
    expect(box.deps.logout).toHaveBeenCalledTimes(1);
    expect(box.deps.forgetStream).toHaveBeenCalledTimes(1);

    await expect(box.service.allowOptionalCount("twitch")).resolves.toBeNull();
    expect(box.deps.login).toHaveBeenCalledWith({ subscriptions: true });
    expect(box.deps.syncOptionalCounts).toHaveBeenCalled();
    await expect(box.service.allowOptionalCount("youtube")).resolves.toBe("https://example.test/allow");
    expect(box.deps.resetYoutubeMembers).toHaveBeenCalledTimes(1);
  });

  it("publishes the YouTube card after connect, cancel, and logout", async () => {
    const box = harness();
    const connected = await box.service.youtubeConnect();
    expect(connected.account).toBe("Tube");
    expect(box.status().youtube.canSend).toBe(true);
    expect(box.events.some((event) => (event as { type: string }).type === "youtube-desk")).toBe(true);
    box.service.youtubeCancel();
    box.service.youtubeLogout();
    expect(box.deps.youtubeCancel).toHaveBeenCalledTimes(1);
    expect(box.deps.youtubeLogout).toHaveBeenCalledTimes(1);
    expect(box.deps.syncOptionalCounts).toHaveBeenCalled();
  });

  it("stops the Twitch reader when that platform is off", async () => {
    const box = harness();
    await box.service.updateSettings({ platforms: { confirmed: true, enabled: ["youtube"] } });
    vi.mocked(box.deps.ircSetChannel).mockClear();
    vi.mocked(box.deps.ircStop).mockClear();
    vi.mocked(box.deps.noticesStop).mockClear();
    box.service.applyChannel();
    expect(box.deps.ircSetChannel).toHaveBeenCalledWith("", { connect: false });
    expect(box.deps.ircStop).toHaveBeenCalledTimes(1);
    expect(box.deps.noticesStop).toHaveBeenCalledTimes(1);
  });

  it("flags the same YouTube channel on the channel and bot slots", () => {
    const dir = tempDir("cleric-accounts-same-channel-");
    const channel = "UCsamechannel00000000001";
    writeJson(dir, "youtube-tokens.json", {
      clientId: "client.apps.googleusercontent.com",
      accessToken: "ya29.DESK",
      refreshToken: "refresh-desk",
      expiresAt: Date.now() + 3_600_000,
      scopes: [YOUTUBE_OAUTH_SCOPE],
      channelId: channel,
      title: "Example",
    });
    writeJson(dir, "bot-youtube-tokens.json", {
      clientId: "client.apps.googleusercontent.com",
      accessToken: "ya29.BOT",
      refreshToken: "refresh-bot",
      expiresAt: Date.now() + 3_600_000,
      scopes: [YOUTUBE_OAUTH_SCOPE],
      channelId: channel,
      title: "Example",
    });
    const desk = youtubeDesk(dir);
    const box = harness({ dir: () => dir, youtubeState: () => desk.state() });
    expect(box.service.youtubeDeskState().status).toBe(YOUTUBE_SAME_CHANNEL_WARNING);
    box.service.publishYoutube();
    const published = box.events.filter((event) => (event as { type: string }).type === "youtube-desk") as { desk: YoutubeDeskState }[];
    expect(published.at(-1)?.desk.status).toBe(YOUTUBE_SAME_CHANNEL_WARNING);
    expect(box.status().youtube.accountChannelId).toBe(channel);
  });
});

describe("kick card and bot desk", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports whether a Kick login is waiting for the browser callback", () => {
    expect(harness().service.kickDeskState().loginWaiting).toBe(false);
    const waiting = harness({ kickLoginWaiting: vi.fn(() => true) });
    expect(waiting.service.kickDeskState().loginWaiting).toBe(true);
  });

  it("refuses Kick login while Kick is off, then saves the client and relay", async () => {
    const box = harness();
    await expect(box.service.kickConnect()).rejects.toThrow("Turn Kick on before logging in.");
    expect(box.service.kickDeskState().status).toBe("Kick is off.");
    await box.service.updateSettings({ platforms: { confirmed: true, enabled: ["twitch", "kick"], kickAcknowledged: true } });
    await box.service.kickConnect();
    expect(box.deps.kickBeginLogin).toHaveBeenCalledTimes(1);
    box.service.kickCancel();
    expect(box.deps.kickCancelLogin).toHaveBeenCalledTimes(1);
    await box.service.kickSaveClient({ clientId: "kickclient01", clientSecret: "secret-value" });
    expect(box.service.kickDeskState().clientId).toBe("kickclient01");
    expect(box.service.kickDeskState().clientSecretSet).toBe(true);
    await box.service.kickSaveRelay({ secret: "0123456789abcdef" });
    expect(box.service.kickDeskState().relaySecretSet).toBe(true);
    expect(box.deps.openKick).toHaveBeenCalled();
    await box.service.kickLogout();
    expect(box.deps.kickLogout).toHaveBeenCalledTimes(1);
    expect(box.deps.pushLive).toHaveBeenCalledWith({ type: "kick-logout" });
  });

  it("switches the bot between this computer and a server", async () => {
    const box = harness();
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("offline");
    }));
    const server = await box.service.saveBotLink({
      mode: "server",
      serverUrl: "https://bot.example",
      adminToken: "0123456789abcdef",
    });
    expect(server.mode).toBe("server");
    expect(box.log.error).toHaveBeenCalledWith("could not update server bot platforms", expect.objectContaining({ message: expect.any(String) }));
    expect(box.deps.stopEmbedded).toHaveBeenCalledTimes(1);
    const embedded = await box.service.saveBotLink({ mode: "embedded", serverUrl: "" });
    expect(embedded.mode).toBe("embedded");
    expect(box.deps.useEmbedded).toHaveBeenCalledTimes(1);
  });

  it("uses the local bot, and says when that bot is not running", async () => {
    const box = harness();
    expect(() => box.service.botState()).toThrow("not running");
    box.useBot();
    await expect(box.service.botLogin()).resolves.toBe(box.snapshot);
    expect(box.botService.startLogin).toHaveBeenCalledTimes(1);
    await box.service.botSaveCommand({ id: "hi" });
    expect(box.botService.saveCommand).toHaveBeenCalledWith({ id: "hi" });
    await expect(box.service.botOps().addImported({ commands: [] })).resolves.toMatchObject({ commandsAdded: 1 });
    // A command invocation reaches the embedded bot's engine.
    const input = { platform: "twitch", command: "hello", args: "there", by: "Cursor" };
    expect(await box.service.botInvokeCommand(input)).toMatchObject({ ok: true, outcome: { outcome: "fired", command: "hello" } });
    expect(box.botService.invokeCommand).toHaveBeenCalledWith(input);
    await box.service.syncPlatforms();
    expect(box.botService.setEnabledPlatforms).toHaveBeenCalledWith(["twitch"]);
  });

  it("sends a command invocation to the linked server's own route", async () => {
    const box = harness();
    const calls: { url: string; method: string; body: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: unknown, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method ?? "", body: String(init?.body ?? "") });
      return new Response(JSON.stringify({ ok: false, reason: "platform-off" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }));
    await box.service.saveBotLink({ mode: "server", serverUrl: "https://bot.example", adminToken: "0123456789abcdef" });
    calls.length = 0;
    expect(await box.service.botInvokeCommand({ platform: "kick", command: "hello", args: "", by: "Cursor" })).toEqual({ ok: false, reason: "platform-off" });
    expect(calls).toEqual([{ url: "https://bot.example/api/command-invoke", method: "POST", body: JSON.stringify({ platform: "kick", command: "hello", args: "", by: "Cursor" }) }]);
    expect(box.botService.invokeCommand).not.toHaveBeenCalled();
  });
});
