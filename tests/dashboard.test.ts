import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  DASHBOARD_PANELS,
  dashboardChatSide,
  dashboardLayoutFromPatch,
  dashboardPanelShown,
  dashboardPanelSize,
  dashboardReadiness,
  dashboardSetup,
  dashboardSetupTitles,
  defaultDashboardLayout,
  formatDuration,
  platformConnectionLabel,
  formatRelativeTime,
  formatBitrate,
  modAttention,
  moveDashboardPanel,
  moveDashboardPanelTo,
  parseDashboardLayout,
  readinessSummary,
  recentEvents,
  resolveDashboardOrder,
  streamHealthView,
  setDashboardChatSide,
  setDashboardPanelShown,
  setDashboardPanelSize,
  swapDashboardPanels,
  tonightStats,
  visibleDashboardPanels,
} from "../src/shared/dashboard";
import { DEFAULT_SETTINGS, mergeSettings } from "../src/main/settings";
import { overlayEndpoint } from "../src/shared/overlay-address";
import type { PollScreen } from "../src/shared/polls";
import { EventsPanel } from "../src/renderer/components/EventsPanel";
import { ModAttentionPanel } from "../src/renderer/components/ModAttentionPanel";
import { StreamHealthPanel } from "../src/renderer/components/StreamHealthPanel";
import type { ObsStreamHealth } from "../src/shared/obs-connection";
import { SetupGuide } from "../src/renderer/components/SetupGuide";
import { TonightStrip } from "../src/renderer/components/TonightStrip";
import { DashboardView } from "../src/renderer/components/DashboardView";
import { defaultAlertsFile, withAlertsMuted } from "../src/shared/alerts";
import type { AuthState, ChatMessage, ConnectionStatus, ModAction, StreamInfo } from "../src/shared/types";

const AUTH_OUT: AuthState = { loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: true };
const AUTH_IN: AuthState = { loggedIn: true, login: "examplechannel", userId: "123", scopes: [], missingScopes: [], clientIdSet: true };

function status(
  patch: Partial<Record<"twitch" | "youtube" | "kick" | "rumble", { state: string; detail: string; viewers?: number | null }>> = {},
  listening = true,
): ConnectionStatus {
  return {
    twitch: { state: "idle", detail: "", ...patch.twitch } as ConnectionStatus["twitch"],
    youtube: { state: "idle", detail: "", ...patch.youtube } as ConnectionStatus["youtube"],
    kick: { state: "idle", detail: "", ...patch.kick } as ConnectionStatus["kick"],
    rumble: { state: "idle", detail: "", ...patch.rumble } as ConnectionStatus["rumble"],
    overlay: overlayEndpoint(listening, "127.0.0.1", 4777),
  };
}

describe("dashboard readiness", () => {
  it("passes every check when the desk is connected, the bot is in, the overlay listens, and an alert is on", () => {
    const ready = dashboardReadiness({
      status: status({ twitch: { state: "connected", detail: "Joined #examplechannel" } }),
      auth: AUTH_IN,
      enabledIds: ["twitch"],
      bot: { connected: true, status: "Bot is connected." },
      enabledAlertCount: 3,
    });
    expect(ready.allOk).toBe(true);
    expect(ready.passed).toBe(ready.total);
    expect(ready.anyLive).toBe(false);
    expect(readinessSummary(ready)).toContain("ready to go live");
  });

  it("names a muted library without treating the mute as alerts turned off", () => {
    const ready = dashboardReadiness({
      status: status(),
      auth: AUTH_IN,
      enabledIds: ["twitch"],
      bot: { connected: true, status: "Bot is connected." },
      enabledAlertCount: 2,
      alertsMuted: true,
    });
    const alerts = ready.items.find((item) => item.id === "alerts");
    expect(alerts?.detail).toBe("2 alerts turned on. Muted from the dashboard.");
  });

  it("fails the alerts check while alerts are dashboard-muted, even with alerts turned on", () => {
    const ready = dashboardReadiness({
      status: status({ twitch: { state: "connected", detail: "Joined #examplechannel" } }),
      auth: AUTH_IN,
      enabledIds: ["twitch"],
      bot: { connected: true, status: "Bot is connected." },
      enabledAlertCount: 3,
      alertsMuted: true,
    });
    const alerts = ready.items.find((item) => item.id === "alerts");
    expect(alerts?.ok).toBe(false);
    expect(ready.allOk).toBe(false);
    expect(readinessSummary(ready)).not.toContain("ready to go live");
  });

  it("writes platform card states in words", () => {
    expect(platformConnectionLabel("offline")).toBe("Not live");
    expect(platformConnectionLabel("idle")).toBe("Not connected");
    expect(platformConnectionLabel("live")).toBe("Live");
    expect(platformConnectionLabel("reconnecting")).toBe("Reconnecting");
    expect(platformConnectionLabel("mystery")).toBe("Not connected");
  });

  it("fails the Twitch check when signed out even if the socket looks connected", () => {
    const ready = dashboardReadiness({
      status: status({ twitch: { state: "connected", detail: "Joined #examplechannel" } }),
      auth: AUTH_OUT,
      enabledIds: ["twitch"],
      bot: { connected: true, status: "Bot is connected." },
      enabledAlertCount: 1,
    });
    const twitch = ready.items.find((item) => item.id === "twitch");
    expect(twitch?.ok).toBe(false);
    expect(twitch?.detail).toContain("Not signed in");
    expect(ready.allOk).toBe(false);
  });

  it("only lists enabled platforms, and flags live when any of them is broadcasting", () => {
    const ready = dashboardReadiness({
      status: status({ youtube: { state: "live", detail: "Live on YouTube" }, kick: { state: "live", detail: "" } }),
      auth: AUTH_OUT,
      enabledIds: ["youtube"],
      bot: null,
      enabledAlertCount: 0,
    });
    expect(ready.items.map((item) => item.id)).toEqual(["youtube", "bot", "overlay", "alerts"]);
    expect(ready.anyLive).toBe(true);
    expect(readinessSummary(ready)).toContain("You're live");
  });

  it("lists Rumble when enabled and counts a live Rumble side as broadcasting", () => {
    const ready = dashboardReadiness({
      status: status({ rumble: { state: "live", detail: "Live on Rumble" } }),
      auth: AUTH_OUT,
      enabledIds: ["rumble"],
      bot: { connected: true, status: "Bot is connected." },
      enabledAlertCount: 1,
    });
    const rumble = ready.items.find((item) => item.id === "rumble");
    expect(rumble).toMatchObject({ label: "Rumble", ok: true, detail: "Live on Rumble" });
    expect(ready.anyLive).toBe(true);

    const tonight = tonightStats({
      status: status({ rumble: { state: "live", detail: "", viewers: 19 } }),
      stream: null,
      enabledIds: ["rumble"],
    });
    expect(tonight.platforms).toEqual([{ id: "rumble", label: "Rumble", viewers: 19, live: true }]);
    expect(tonight.totalViewers).toBe(19);
    expect(tonight.anyLive).toBe(true);
  });

  it("marks the bot check as not ready until the first snapshot lands, and alerts off as not ready", () => {
    const ready = dashboardReadiness({
      status: status({}, false),
      auth: AUTH_IN,
      enabledIds: [],
      bot: null,
      enabledAlertCount: 0,
    });
    expect(ready.items.find((item) => item.id === "bot")?.ok).toBe(false);
    expect(ready.items.find((item) => item.id === "overlay")?.ok).toBe(false);
    expect(ready.items.find((item) => item.id === "alerts")?.ok).toBe(false);
    expect(ready.passed).toBe(0);
  });
});

const STREAM: StreamInfo = {
  title: "The run continues",
  gameId: "509658",
  gameName: "King's Field II",
  tags: ["retro"],
  language: "en",
  live: true,
  viewerCount: 12,
  startedAt: "2026-12-14T02:00:00.000Z",
};

type DashboardProps = ComponentProps<typeof DashboardView>;
const BLOCKED = { enabled: false, reason: "" };

/** A connected Twitch desk with every panel on, plus whatever a test overrides. */
function dashboardProps(patch: Partial<DashboardProps> = {}): DashboardProps {
  const base: DashboardProps = {
    messages: [],
    enabledIds: ["twitch"],
    offerFor: () => ({ delete: BLOCKED, timeout: BLOCKED, ban: BLOCKED, unban: BLOCKED, warn: BLOCKED }),
    onModerate: () => Promise.resolve(),
    composer: createElement("p", null, "composer"),
    status: status({ twitch: { state: "offline", detail: "" } }),
    auth: AUTH_IN,
    eventAlerts: defaultAlertsFile(),
    stream: STREAM,
    youtube: { loggedIn: false, scopes: [], title: "" },
    kick: { loggedIn: false, scopes: [], title: "", categoryId: "", categoryName: "" },
    onSaveStream: () => Promise.resolve({ stream: null, results: [] }),
    onSearchCategories: () => Promise.resolve([]),
    chatChannel: "examplechannel",
    onStreamLogin: () => undefined,
    onStreamOpenSettings: () => undefined,
    onOpenStreamInfo: () => undefined,
    actions: null,
    onToggleActions: () => undefined,
    onAlertsChange: () => undefined,
    onOpenView: () => undefined,
    layout: undefined,
    onLayoutChange: () => undefined,
    modLog: { actions: [], enabled: false, twitchMissingReadScopes: false, youtubeConnected: false },
    onOpenModLog: () => undefined,
    obsHealth: null,
    hypeTrain: null,
    polls: null,
    onPollStart: () => Promise.resolve(),
    onPollEnd: () => Promise.resolve(),
    onPollCancel: () => Promise.resolve(),
    onPollAnnounce: () => Promise.resolve(),
    onPollShowGraph: () => Promise.resolve(),
    onPollRerun: () => Promise.resolve(),
    onOpenPolls: () => undefined,
  };
  return { ...base, ...patch };
}

function dashboardHtml(patch: Partial<DashboardProps> = {}): string {
  return renderToStaticMarkup(createElement(DashboardView, dashboardProps(patch)));
}

const PANEL = 'data-testid="dashboard-stream-info"';
/** The Quick poll panel's own marker: it holds the polls editor now. */
const POLL_PANEL = 'data-testid="dashboard-quick-poll"';

describe("dashboard stream info panel", () => {
  it("holds the full editor: a card per enabled platform, with the Twitch tags and the shared-title switch", () => {
    const html = dashboardHtml({
      enabledIds: ["twitch", "youtube", "kick"],
      youtube: { loggedIn: true, scopes: [], title: "SaGa prep stream", videoId: "abcdefghijk" },
      kick: { loggedIn: true, scopes: ["channel:write"], title: "Kick hangout", categoryId: "1", categoryName: "Just Chatting" },
    });
    expect(html.match(/data-testid="dashboard-stream-info"/g)).toHaveLength(1);
    const panel = html.slice(html.indexOf(PANEL));
    expect(panel).toContain('data-testid="stream-info"');
    expect(panel).toContain('data-platform="twitch"');
    expect(panel).toContain('data-platform="youtube"');
    expect(panel).toContain('data-platform="kick"');
    expect(panel).toContain("The run continues");
    expect(panel).toContain("SaGa prep stream");
    expect(panel).toContain("Kick hangout");
    // The editor's own controls are all there: title, category search, tags, and Studio.
    expect(panel).toContain('data-testid="stream-panel"');
    expect(panel).toContain('data-testid="stream-title"');
    expect(panel).toContain('data-testid="category-search"');
    expect(panel).toContain('id="tag-input"');
    expect(panel).toContain('data-testid="kick-category"');
    expect(panel).toContain('data-testid="youtube-game-note"');
    expect(panel).toContain('data-testid="youtube-studio"');
    // With more than one platform on, one title can go to all of them.
    expect(panel).toContain('data-testid="apply-all"');
    expect(panel).toContain("Use the same title everywhere");
    expect(panel).not.toContain('data-testid="shared-title"');
    // The compact cards are gone with their Edit buttons; nothing of them is left behind.
    for (const platform of ["twitch", "youtube", "kick"]) {
      expect(html).not.toContain(`data-testid="dashboard-stream-card-${platform}"`);
    }
    expect(html).not.toContain(">Edit<");
    expect(html).not.toContain("What each channel says right now");
    expect(html).not.toContain("Log in again from Stream info");
  });

  it("offers no shared title with a single platform", () => {
    const html = dashboardHtml();
    const panel = html.slice(html.indexOf(PANEL));
    expect(panel).not.toContain('data-testid="apply-all"');
    expect(panel).not.toContain("Use the same title everywhere");
    expect(panel).toContain('data-testid="stream-panel"');
  });

  it("keeps the login actions the page had: the sign-in lock, and Log in again where a scope is missing", () => {
    // Signed out of Twitch while YouTube keeps the desk past the first-run guide,
    // so the panels (this one included) are on the page.
    const signedOut = (patch: Partial<DashboardProps> = {}) =>
      dashboardHtml({
        enabledIds: ["twitch", "youtube"],
        status: status({ youtube: { state: "connected", detail: "" } }),
        auth: AUTH_OUT,
        stream: null,
        ...patch,
      });
    const locked = signedOut({ chatChannel: "" });
    expect(locked).toContain("Set a Twitch channel in Settings to read chat.");
    expect(locked).toContain("Log in with Twitch");
    expect(locked).not.toContain('data-testid="stream-title"');
    expect(signedOut()).toContain("Log in to edit the title. Reading chat already works.");
    expect(signedOut({ auth: { ...AUTH_OUT, clientIdSet: false } })).toContain("Add client ID");

    const scopes = dashboardHtml({
      enabledIds: ["twitch", "youtube", "kick"],
      auth: { ...AUTH_IN, missingScopes: ["channel:manage:broadcast"] },
      youtube: { loggedIn: true, scopes: ["https://www.googleapis.com/auth/youtube.readonly"], title: "" },
      kick: { loggedIn: true, scopes: [], title: "", categoryId: "", categoryName: "" },
    });
    expect(scopes).toContain('data-testid="twitch-scope"');
    expect(scopes).toContain('data-testid="youtube-scope"');
    expect(scopes).toContain('data-testid="kick-scope"');
    expect(scopes.match(/>Log in again</g)).toHaveLength(3);

    const signedOutElsewhere = dashboardHtml({
      enabledIds: ["youtube", "kick"],
      youtube: { loggedIn: false, scopes: [], title: "" },
      kick: { loggedIn: false, scopes: [], title: "", categoryId: "", categoryName: "" },
    });
    expect(signedOutElsewhere).toContain("Connect YouTube");
    expect(signedOutElsewhere).toContain("Log in with Kick");
    expect(signedOutElsewhere).not.toContain('data-testid="twitch-scope"');
  });

  it("keeps Rumble read-only, below the editor", () => {
    const card = 'data-testid="dashboard-stream-card-rumble"';
    const rumbleLive = (category: string): ConnectionStatus => ({
      ...status(),
      rumble: { state: "live", detail: "", title: "Rumble rumble", category },
    });
    const beside = dashboardHtml({ enabledIds: ["twitch", "rumble"], status: rumbleLive("Gaming") });
    expect(beside).toContain(card);
    expect(beside).toContain("Rumble rumble");
    expect(beside).toContain("Gaming");
    expect(beside).toContain("Rumble is read-only");
    // The card sits after the editor, not inside one of its forms.
    expect(beside.indexOf('data-testid="stream-info"')).toBeLessThan(beside.indexOf(card));
    expect(beside.indexOf('data-testid="stream-panel"')).toBeLessThan(beside.indexOf(card));
    // Rumble gets no editor of its own.
    expect(beside).not.toContain('data-platform="rumble"');

    // With Rumble as the only platform the panel still shows: the editor's note, then the card.
    const alone = dashboardHtml({ enabledIds: ["rumble"], status: rumbleLive("") });
    expect(alone).toContain(PANEL);
    expect(alone).toContain('data-testid="stream-info"');
    expect(alone).toContain("Turn a platform on in Settings to edit its title and category.");
    expect(alone).toContain(card);
    expect(alone).toContain("No category set.");
    expect(alone).not.toContain('data-testid="stream-panel"');
  });

  it("shows nothing at all while no platform is on, as the compact cards did", () => {
    const html = dashboardHtml({ enabledIds: [] });
    expect(html).not.toContain(PANEL);
    expect(html).not.toContain('data-testid="stream-info"');
    expect(html).not.toContain("Turn a platform on in Settings");
  });

  it("stays off when the streamer turned the panel off, and is one focus target otherwise", () => {
    const html = dashboardHtml({ layout: setDashboardPanelShown(undefined, "stream-info", false) });
    expect(html).not.toContain(PANEL);
    expect(html).not.toContain('data-testid="stream-info"');
    // Every other panel is still there, so hiding this one hides only this one.
    expect(html).toContain('data-testid="dashboard-events"');
    // The panel takes the keyboard as a whole when a jump puts it in view.
    expect(dashboardHtml()).toMatch(/<section class="dash-panel" data-testid="dashboard-stream-info" tabindex="-1">/);
  });
});

describe("dashboard grid rendering", () => {
  it("lays panels out in bands: wide panels span the width, square panels stack in two independent columns", () => {
    const html = dashboardHtml();
    expect(html).toContain('class="dash-grid"');
    // Tonight and readiness are the two wide strips; each is its own full-width band.
    expect(html.match(/class="dash-cell is-wide"/g)).toHaveLength(2);
    expect(html.match(/class="dash-band is-wide"/g)).toHaveLength(2);
    // The square panels share a band of two independent columns.
    expect(html).toContain('class="dash-band dash-band-columns"');
    expect(html).toContain('class="dash-column"');
    // Square panels carry the plain cell class.
    expect(html).toContain('class="dash-cell"');
  });

  it("puts the chat column on the left when the layout says so, and right by default", () => {
    expect(dashboardHtml({ layout: setDashboardChatSide(undefined, "left") })).toContain(
      'class="workspace dashboard chat-left"',
    );
    expect(dashboardHtml()).toContain('class="workspace dashboard"');
  });
});

describe("tonight stats", () => {
  it("sums the viewers the platforms report and takes the start from the Twitch stream", () => {
    const stats = tonightStats({
      status: status({
        twitch: { state: "live", detail: "Live", viewers: 12 },
        youtube: { state: "live", detail: "Live", viewers: 5 },
        kick: { state: "live", detail: "Live", viewers: null },
      }),
      stream: STREAM,
      enabledIds: ["twitch", "youtube"],
    });
    expect(stats.anyLive).toBe(true);
    expect(stats.liveSince).toBe(Date.parse(STREAM.startedAt!));
    expect(stats.platforms.map((row) => row.id)).toEqual(["twitch", "youtube"]);
    expect(stats.totalViewers).toBe(17);
  });

  it("reports no start and no total while everything is offline", () => {
    const stats = tonightStats({ status: status(), stream: null, enabledIds: ["twitch"] });
    expect(stats.anyLive).toBe(false);
    expect(stats.liveSince).toBeNull();
    expect(stats.totalViewers).toBeNull();
  });

  it("formats durations as m:ss under an hour and h:mm:ss past it", () => {
    expect(formatDuration(0)).toBe("00:00");
    expect(formatDuration(65_000)).toBe("01:05");
    expect(formatDuration(3_725_000)).toBe("1:02:05");
    expect(formatDuration(-5_000)).toBe("00:00");
    expect(formatDuration(Number.NaN)).toBe("00:00");
  });

  it("renders the strip with per-platform viewers, the session message count, and both toggles", () => {
    const html = renderToStaticMarkup(
      createElement(TonightStrip, {
        status: status({ twitch: { state: "live", detail: "Live", viewers: 12 } }),
        stream: STREAM,
        enabledIds: ["twitch"],
        messageCount: 342,
        actions: null,
        onToggleActions: () => undefined,
        eventAlerts: null,
        onAlertsChange: () => undefined,
      }),
    );
    expect(html).toContain("Uptime");
    expect(html).toContain("Twitch viewers");
    expect(html).toContain(">12<");
    expect(html).toContain("Messages this session");
    expect(html).toContain("342");
    expect(html).toContain("Run actions");
    expect(html).toContain("All alerts");
    expect(html).toContain("turns custom actions on or off");
    expect(html).not.toContain("Hype Train");
  });

  it("checks All alerts when nothing is muted, and unchecks it without needing every alert on", () => {
    const file = defaultAlertsFile();
    const followOn = {
      ...file,
      alerts: file.alerts.map((alert) => (alert.kind === "follow" ? { ...alert, enabled: true } : alert)),
    };
    const base = {
      status: status(),
      stream: null,
      enabledIds: ["twitch"],
      messageCount: 0,
      actions: null,
      onToggleActions: () => undefined,
      onAlertsChange: () => undefined,
    };
    const open = renderToStaticMarkup(createElement(TonightStrip, { ...base, eventAlerts: followOn }));
    const muted = renderToStaticMarkup(createElement(TonightStrip, { ...base, eventAlerts: withAlertsMuted(followOn, true) }));
    const openBox = open.match(/<input[^>]*id="tonight-all-alerts"[^>]*>/)?.[0] ?? "";
    const mutedBox = muted.match(/<input[^>]*id="tonight-all-alerts"[^>]*>/)?.[0] ?? "";
    expect(openBox).toContain("checked");
    expect(mutedBox).not.toContain("checked");
    expect(muted).toContain("does not change which alerts you left on");
    expect(withAlertsMuted(followOn, true).alerts).toBe(followOn.alerts);
  });

  it("shows the hype train level in the strip and calls out a new all-time record", () => {
    const base = {
      status: status({ twitch: { state: "live", detail: "Live", viewers: 12 } }),
      stream: STREAM,
      enabledIds: ["twitch"],
      messageCount: 342,
      actions: null,
      onToggleActions: () => undefined,
      eventAlerts: null,
      onAlertsChange: () => undefined,
    };
    const running = renderToStaticMarkup(
      createElement(TonightStrip, { ...base, hypeTrain: { id: "train-1", level: 2, allTimeHigh: 4, record: false } }),
    );
    expect(running).toContain("Hype Train");
    expect(running).toContain("Level 2");
    expect(running).not.toContain("New all-time record!");
    const record = renderToStaticMarkup(
      createElement(TonightStrip, { ...base, hypeTrain: { id: "train-1", level: 5, allTimeHigh: 4, record: true } }),
    );
    expect(record).toContain("Level 5");
    expect(record).toContain("New all-time record!");
  });
});

function chatLine(patch: Partial<ChatMessage>): ChatMessage {
  return {
    id: "m1",
    platform: "twitch",
    channel: "examplechannel",
    username: "viewer",
    displayName: "Viewer",
    color: "",
    badges: [],
    segments: [],
    plainText: "hello",
    timestamp: 0,
    kind: "chat",
    ...patch,
  } as ChatMessage;
}

describe("recent events feed", () => {
  it("pulls notice lines out of the chat feed, newest first, and skips chat and deleted lines", () => {
    const messages = [
      chatLine({ id: "a", plainText: "just chatting", timestamp: 1_000 }),
      chatLine({ id: "b", noticeKind: "follow", notice: "newfan followed.", timestamp: 2_000 }),
      chatLine({ id: "c", noticeKind: "raid", notice: "raider brought 9 viewers.", timestamp: 3_000, deleted: true }),
      chatLine({ id: "d", platform: "youtube", noticeKind: "superchat", notice: "A super chat arrived.", timestamp: 4_000 }),
    ];
    const events = recentEvents(messages);
    expect(events.map((event) => event.id)).toEqual(["d", "b"]);
    expect(events[0]).toMatchObject({ platform: "youtube", kind: "superchat", text: "A super chat arrived." });
  });

  it("bounds the feed to the limit, keeping the newest", () => {
    const messages = Array.from({ length: 12 }, (_, index) =>
      chatLine({ id: `e${index}`, noticeKind: "cheer", notice: `cheer ${index}`, timestamp: index }),
    );
    const events = recentEvents(messages, 8);
    expect(events).toHaveLength(8);
    expect(events[0].id).toBe("e11");
    expect(events[7].id).toBe("e4");
  });

  it("formats relative times coarsely", () => {
    const now = 10_000_000;
    expect(formatRelativeTime(now - 10_000, now)).toBe("just now");
    expect(formatRelativeTime(now - 5 * 60_000, now)).toBe("5m ago");
    expect(formatRelativeTime(now - 2 * 3_600_000, now)).toBe("2h ago");
    expect(formatRelativeTime(now - 3 * 86_400_000, now)).toBe("3d ago");
  });

  it("renders the quick actions and the events, with an empty state when nothing has happened", () => {
    const withEvents = renderToStaticMarkup(
      createElement(EventsPanel, {
        messages: [chatLine({ id: "b", noticeKind: "follow", notice: "newfan followed.", timestamp: Date.now() - 60_000 })],
        overlayUrl: "http://127.0.0.1:4777/overlay",
        onOpenView: () => undefined,
      }),
    );
    expect(withEvents).toContain("Quick actions");
    expect(withEvents).toContain("Copy overlay link");
    expect(withEvents).toContain("newfan followed.");
    expect(withEvents).toContain("1m ago");

    const empty = renderToStaticMarkup(
      createElement(EventsPanel, { messages: [], overlayUrl: "http://127.0.0.1:4777/overlay", onOpenView: () => undefined }),
    );
    expect(empty).toContain("Nothing yet this session.");
  });
});

describe("first-run setup guide", () => {
  it("shows on an untouched desk with all four steps open", () => {
    const setup = dashboardSetup({
      status: status(),
      auth: AUTH_OUT,
      enabledIds: ["twitch"],
      bot: null,
      enabledAlertCount: 0,
      titles: [""],
    });
    expect(setup.show).toBe(true);
    expect(setup.steps.map((step) => step.id)).toEqual(["connect", "bot", "alerts", "title"]);
    expect(setup.steps.every((step) => !step.done)).toBe(true);
  });

  it("stays up until a platform is connected, even when the bot and an alert are already on", () => {
    const started = dashboardSetup({
      status: status(),
      auth: AUTH_OUT,
      enabledIds: ["twitch"],
      bot: { connected: true },
      enabledAlertCount: 2,
      titles: ["Tonight"],
    });
    expect(started.show).toBe(true);
    expect(started.steps.find((step) => step.id === "connect")?.done).toBe(false);
    expect(started.steps.find((step) => step.id === "bot")?.done).toBe(true);
    expect(started.steps.find((step) => step.id === "alerts")?.done).toBe(true);
  });

  it("steps aside once a platform is connected, and counts a saved title as done", () => {
    const connected = dashboardSetup({
      status: status({ twitch: { state: "connected", detail: "Joined #examplechannel" } }),
      auth: AUTH_IN,
      enabledIds: ["twitch"],
      bot: { connected: false },
      enabledAlertCount: 0,
      titles: ["The run continues"],
    });
    expect(connected.show).toBe(false);
    expect(connected.steps.find((step) => step.id === "connect")?.done).toBe(true);
    expect(connected.steps.find((step) => step.id === "title")?.done).toBe(true);
    expect(connected.steps.find((step) => step.id === "bot")?.done).toBe(false);
  });

  it("does not let a title on a disabled platform complete the title step", () => {
    // The view feeds the guide only the enabled platforms' titles: a
    // stale YouTube title must not count when YouTube is not enabled.
    const titles = dashboardSetupTitles(["twitch"], {
      twitch: "",
      youtube: "Leftover YouTube title",
      kick: "Leftover Kick title",
    });
    expect(titles).toEqual([""]);
    const setup = dashboardSetup({
      status: status(),
      auth: AUTH_OUT,
      enabledIds: ["twitch"],
      bot: null,
      enabledAlertCount: 0,
      titles,
    });
    expect(setup.steps.find((step) => step.id === "title")?.done).toBe(false);
    // The same title counts once its platform is enabled.
    expect(dashboardSetupTitles(["twitch", "youtube"], { twitch: "", youtube: "Leftover YouTube title" })).toEqual([
      "",
      "Leftover YouTube title",
    ]);
  });

  it("renders the guide only while the desk is untouched", () => {
    const guide = renderToStaticMarkup(
      createElement(SetupGuide, {
        setup: dashboardSetup({
          status: status(),
          auth: AUTH_OUT,
          enabledIds: ["twitch"],
          bot: null,
          enabledAlertCount: 0,
          titles: [""],
        }),
        onOpenView: () => undefined,
      }),
    );
    expect(guide).toContain("first stream ready");
    expect(guide).toContain("until a platform is connected");
    expect(guide).toContain("Connect the bot");
    expect(guide).toContain('data-setup-step="connect"');
    expect(guide).toContain("is-current");
    const focused = renderToStaticMarkup(
      createElement(SetupGuide, {
        setup: dashboardSetup({
          status: status(),
          auth: AUTH_OUT,
          enabledIds: ["twitch"],
          bot: null,
          enabledAlertCount: 0,
          titles: [""],
        }),
        onOpenView: () => undefined,
        focusFirstStep: true,
      }),
    );
    expect(focused).toContain('data-setup-step="connect"');
    expect(focused).toContain('class="primary"');

    const gone = renderToStaticMarkup(
      createElement(SetupGuide, {
        setup: dashboardSetup({
          status: status({ twitch: { state: "connected", detail: "Joined" } }),
          auth: AUTH_IN,
          enabledIds: ["twitch"],
          bot: { connected: true },
          enabledAlertCount: 2,
          titles: ["Live"],
        }),
        onOpenView: () => undefined,
      }),
    );
    expect(gone).toBe("");
  });

  it("lets the setup guide own the dashboard until a platform is connected", () => {
    const first = dashboardHtml({ auth: AUTH_OUT, stream: null });
    expect(first).toContain("first stream ready");
    expect(first).not.toContain("Quick poll");
    expect(first).not.toContain("All alerts");
    expect(first).not.toContain("Edit layout");
    expect(first).not.toContain("Before you go live");
    expect(first).toContain("composer");
    // The Stream info panel is a panel like the others: the guide keeps it off the page too.
    expect(first).not.toContain(PANEL);
    // So is the Quick poll panel, which holds the polls editor now.
    expect(first).not.toContain(POLL_PANEL);

    const desk = dashboardHtml({ status: status({ twitch: { state: "offline", detail: "Chat is connected." } }), stream: null });
    expect(desk).not.toContain("first stream ready");
    // Both panels are back on the page once a platform keeps the desk past the guide.
    expect(desk).toContain(POLL_PANEL);
    expect(desk).toContain("All alerts");
    expect(desk).toContain("Before you go live");
    expect(desk).toContain("Not live");
    expect(desk).not.toContain(">offline<");
    expect(desk.indexOf("Send test alert")).toBeLessThan(desk.indexOf("check-list"));
  });

  it("sends the guide's sign-in and title steps to Stream info on the dashboard, not to a page of its own", () => {
    const untouched = dashboardSetup({
      status: status(),
      auth: AUTH_OUT,
      enabledIds: ["twitch"],
      bot: null,
      enabledAlertCount: 0,
      titles: [""],
    });
    expect(untouched.steps.find((step) => step.id === "connect")?.view).toBe("dashboard");
    expect(untouched.steps.find((step) => step.id === "title")?.view).toBe("dashboard");
    expect(untouched.steps.map((step) => step.view)).not.toContain("stream");
  });
});

const POLL_SCREEN: PollScreen = {
  announce: true,
  announceNote: "",
  showGraph: true,
  graphStyle: "horizontal",
  active: {
    id: "p1",
    question: "What should we play next?",
    status: "running",
    startedAt: 1_000,
    endsAt: Date.now() + 120_000,
    endedAt: null,
    options: [
      { letter: "A", text: "King's Field", votes: 3, percent: 75, leading: true },
      { letter: "B", text: "SaGa", votes: 1, percent: 25, leading: false },
    ],
    total: 4,
    winnerLetters: [],
    tie: false,
  },
  history: [],
};

/**
 * The Quick poll panel is the full polls editor now, the one the retired Polls
 * page showed. The compact launcher it replaced (1/5/10 minutes, an "Open
 * Polls" button) is gone, so these pin the editor inside the panel instead.
 */
describe("quick poll panel", () => {
  it("holds the full editor when no poll is running: the presets, a custom duration, and the graph switch", () => {
    const html = dashboardHtml({ polls: null });
    expect(html.match(/data-testid="dashboard-quick-poll"/g)).toHaveLength(1);
    const panel = html.slice(html.indexOf(POLL_PANEL));
    // The draft form, with every quick choice the Polls page offered and a custom time.
    expect(panel).toContain('class="polls embedded"');
    expect(panel).toContain('data-testid="poll-question"');
    expect(panel).toContain('data-testid="poll-option-0"');
    expect(panel).toContain('data-testid="poll-option-1"');
    expect(panel).toContain('data-testid="poll-add-option"');
    expect(panel).toContain('data-testid="poll-presets"');
    for (const preset of [30, 60, 120, 300]) expect(panel).toContain(`data-testid="poll-preset-${preset}"`);
    expect(panel).toContain('data-testid="poll-seconds"');
    // The graph controls and the announcement switch, which the launcher did not have.
    expect(panel).toContain('data-testid="poll-graph"');
    expect(panel).toContain('id="poll-show-graph"');
    expect(panel).toContain('data-testid="poll-graph-link"');
    expect(panel).toContain('id="poll-announce"');
    expect(panel).toContain("!a");
    expect(panel).toContain('data-testid="poll-start"');
    // The launcher is gone with its 10-minute choice, its own Start poll button, and its way out to a Polls page.
    expect(panel).not.toContain("10 min");
    expect(panel).not.toContain("Start poll");
    expect(panel).not.toContain("Open Polls");
  });

  it("shows live counts and the end controls while a poll runs", () => {
    const html = dashboardHtml({ polls: POLL_SCREEN });
    const panel = html.slice(html.indexOf(POLL_PANEL));
    expect(panel).toContain("What should we play next?");
    expect(panel).toContain("King&#x27;s Field");
    expect(panel).toContain("75%");
    expect(panel).toContain("4 votes");
    expect(panel).toContain('data-testid="poll-live"');
    expect(panel).toContain('data-testid="poll-count-A"');
    expect(panel).toContain('data-testid="poll-end"');
    expect(panel).toContain("End poll");
    expect(panel).toContain('data-testid="poll-cancel"');
  });

  it("shows the result sentence once the poll has ended, beside the draft form", () => {
    const ended: PollScreen = {
      ...POLL_SCREEN,
      active: { ...POLL_SCREEN.active!, status: "ended", endedAt: Date.now(), winnerLetters: ["A"] },
    };
    const html = dashboardHtml({ polls: ended });
    const panel = html.slice(html.indexOf(POLL_PANEL));
    expect(panel).toContain('data-testid="poll-result"');
    expect(panel).toContain("wins");
    // The form is back for the next poll right away, the way the page showed it: there is no "Start a new poll" step.
    expect(panel).toContain('data-testid="poll-question"');
    expect(panel).toContain('data-testid="poll-start"');
    expect(panel).not.toContain("Start a new poll");
    expect(panel).not.toContain('data-testid="poll-end"');
  });
});

describe("dashboard layout", () => {
  const DEFAULT_ORDER = ["tonight", "stream-health", "readiness", "ask-activity", "mod-log", "stream-info", "events", "quick-poll"];

  it("defaults to the registry order with every panel shown", () => {
    expect(DASHBOARD_PANELS.map((panel) => panel.id)).toEqual(DEFAULT_ORDER);
    expect(resolveDashboardOrder(undefined)).toEqual(DEFAULT_ORDER);
    expect(visibleDashboardPanels(undefined)).toEqual(DEFAULT_ORDER);
    expect(defaultDashboardLayout()).toEqual({ order: DEFAULT_ORDER, hidden: [], sizes: {}, chatSide: "right" });
  });

  it("falls back to the default for missing or broken saved values", () => {
    expect(parseDashboardLayout(undefined)).toEqual(defaultDashboardLayout());
    expect(parseDashboardLayout("tonight")).toEqual(defaultDashboardLayout());
    expect(parseDashboardLayout({ order: "tonight", hidden: 3 })).toEqual(defaultDashboardLayout());
  });

  it("sanitises a broken field per-value without discarding the other field", () => {
    // A non-array hidden hides nothing, but the streamer's valid custom
    // order survives — the bad value must not take the good one with it.
    const parsed = parseDashboardLayout({ order: ["events", "tonight"], hidden: 3 });
    expect(parsed).toEqual({ order: ["events", "tonight"], hidden: [], sizes: {}, chatSide: "right" });
    expect(resolveDashboardOrder(parsed)[0]).toBe("events");
    // And the mirror image: a broken order falls back alone, a valid
    // hidden list is kept.
    expect(parseDashboardLayout({ order: "tonight", hidden: ["events"] })).toEqual({
      order: DEFAULT_ORDER,
      hidden: ["events"],
      sizes: {},
      chatSide: "right",
    });
  });

  it("drops a bad entry inside an array without dropping its valid neighbours", () => {
    const parsed = parseDashboardLayout({
      order: ["events", 3, "tonight"],
      hidden: ["mod-log", null, "events"],
    });
    expect(parsed).toEqual({ order: ["events", "tonight"], hidden: ["mod-log", "events"], sizes: {}, chatSide: "right" });
    expect(visibleDashboardPanels(parsed)).not.toContain("mod-log");
    expect(visibleDashboardPanels(parsed)).toContain("tonight");
  });

  it("drops saved ids the registry no longer knows, and duplicates", () => {
    const parsed = parseDashboardLayout({ order: ["events", "gone", "events", "tonight"], hidden: ["gone", "events"] });
    expect(parsed).toEqual({ order: ["events", "tonight"], hidden: ["events"], sizes: {}, chatSide: "right" });
    expect(visibleDashboardPanels(parsed)).toEqual(["tonight", "stream-health", "readiness", "ask-activity", "mod-log", "stream-info", "quick-poll"]);
  });

  it("slots panels missing from an older save into their default place", () => {
    const older = { order: ["tonight", "events", "quick-poll"], hidden: [] as string[], sizes: {}, chatSide: "right" as const };
    expect(resolveDashboardOrder(older)).toEqual(DEFAULT_ORDER);
  });

  it("keeps the streamer's order and fills the gaps around it", () => {
    const saved = { order: ["quick-poll", "tonight"], hidden: [] as string[], sizes: {}, chatSide: "right" as const };
    expect(resolveDashboardOrder(saved)).toEqual(["quick-poll", "tonight", "stream-health", "readiness", "ask-activity", "mod-log", "stream-info", "events"]);
  });

  it("hides and re-shows a panel without disturbing the order", () => {
    const hidden = setDashboardPanelShown(undefined, "events", false);
    expect(visibleDashboardPanels(hidden)).toEqual(["tonight", "stream-health", "readiness", "ask-activity", "mod-log", "stream-info", "quick-poll"]);
    expect(dashboardPanelShown(hidden, "events")).toBe(false);
    expect(dashboardPanelShown(hidden, "tonight")).toBe(true);
    expect(visibleDashboardPanels(setDashboardPanelShown(hidden, "events", true))).toEqual(DEFAULT_ORDER);
    expect(setDashboardPanelShown(hidden, "gone", false)).toEqual(hidden);
  });

  it("moves a panel one step at a time and stops at the ends", () => {
    const moved = moveDashboardPanel(undefined, "events", -1);
    expect(moved.order).toEqual(["tonight", "stream-health", "readiness", "ask-activity", "mod-log", "events", "stream-info", "quick-poll"]);
    expect(moveDashboardPanel(moved, "events", -1).order).toEqual(["tonight", "stream-health", "readiness", "ask-activity", "events", "mod-log", "stream-info", "quick-poll"]);
    expect(moveDashboardPanel(undefined, "tonight", -1).order).toEqual(DEFAULT_ORDER);
    expect(moveDashboardPanel(undefined, "quick-poll", 1).order).toEqual(DEFAULT_ORDER);
    expect(moveDashboardPanel(undefined, "gone", 1).order).toEqual(DEFAULT_ORDER);
  });

  it("keeps hidden panels hidden after a move", () => {
    const layout = moveDashboardPanel(setDashboardPanelShown(undefined, "events", false), "quick-poll", -1);
    expect(visibleDashboardPanels(layout)).toEqual(["tonight", "stream-health", "readiness", "ask-activity", "mod-log", "stream-info", "quick-poll"]);
  });

  it("treats an omitted patch as keep and a provided one as replace", () => {
    const current = setDashboardPanelShown(undefined, "events", false);
    expect(dashboardLayoutFromPatch(current, undefined)).toEqual(current);
    expect(dashboardLayoutFromPatch(current, { order: ["events"], hidden: [] })).toEqual({
      order: ["events"],
      hidden: [],
      sizes: {},
      chatSide: "right",
    });
  });

  it("round-trips through the settings merge", () => {
    const layout = moveDashboardPanel(undefined, "quick-poll", -1);
    const saved = mergeSettings(DEFAULT_SETTINGS, { dashboardLayout: layout });
    expect(saved.dashboardLayout).toEqual(layout);
    expect(mergeSettings(saved, {}).dashboardLayout).toEqual(layout);
    expect(mergeSettings(DEFAULT_SETTINGS, {}).dashboardLayout).toEqual(defaultDashboardLayout());
  });
});

describe("dashboard panel sizes and chat side", () => {
  it("falls back to the registry default size for a panel without an explicit choice", () => {
    // Tonight and readiness are the wide strips; everything else is square.
    expect(dashboardPanelSize(undefined, "tonight")).toBe("wide");
    expect(dashboardPanelSize(undefined, "readiness")).toBe("wide");
    expect(dashboardPanelSize(undefined, "mod-log")).toBe("square");
    expect(dashboardPanelSize(undefined, "quick-poll")).toBe("square");
    // Unknown ids read as square.
    expect(dashboardPanelSize(undefined, "gone")).toBe("square");
  });

  it("keeps a size the streamer set explicitly, over the registry default", () => {
    const wide = setDashboardPanelSize(undefined, "mod-log", "wide");
    expect(dashboardPanelSize(wide, "mod-log")).toBe("wide");
    // Other panels keep their own size.
    expect(dashboardPanelSize(wide, "quick-poll")).toBe("square");
    // An explicit square overrides the wide default.
    expect(dashboardPanelSize(setDashboardPanelSize(undefined, "readiness", "square"), "readiness")).toBe("square");
    // An unknown id is a no-op.
    expect(setDashboardPanelSize(undefined, "gone", "wide")).toEqual(defaultDashboardLayout());
  });

  it("sanitises the saved sizes object per entry", () => {
    const parsed = parseDashboardLayout({
      sizes: { "mod-log": "wide", gone: "wide", events: "big", tonight: "square", "stream-info": 3 },
    });
    expect(parsed.sizes).toEqual({ "mod-log": "wide", tonight: "square" });
    // A non-object sizes falls back to empty without discarding the order.
    expect(parseDashboardLayout({ order: ["events"], sizes: "wide" }).sizes).toEqual({});
    expect(parseDashboardLayout({ order: ["events"], sizes: ["mod-log"] }).sizes).toEqual({});
  });

  it("defaults the chat side to right and only accepts left otherwise", () => {
    expect(dashboardChatSide(undefined)).toBe("right");
    expect(dashboardChatSide(parseDashboardLayout({ chatSide: "left" }))).toBe("left");
    expect(dashboardChatSide(parseDashboardLayout({ chatSide: "RIGHT" }))).toBe("right");
    expect(dashboardChatSide(parseDashboardLayout({ chatSide: 3 }))).toBe("right");
    expect(dashboardChatSide(parseDashboardLayout({ chatSide: undefined }))).toBe("right");
    expect(setDashboardChatSide(undefined, "left").chatSide).toBe("left");
  });

  it("parses a pre-W1 layout (no sizes or chat side) into defaults", () => {
    const preW1 = { order: ["events", "tonight"], hidden: ["mod-log"] };
    const parsed = parseDashboardLayout(preW1);
    expect(parsed).toEqual({ order: ["events", "tonight"], hidden: ["mod-log"], sizes: {}, chatSide: "right" });
    expect(dashboardPanelSize(parsed, "readiness")).toBe("wide");
    expect(dashboardChatSide(parsed)).toBe("right");
  });

  it("carries sizes and chat side through hide/show and stepwise moves", () => {
    const layout = setDashboardChatSide(setDashboardPanelSize(undefined, "mod-log", "wide"), "left");
    const hidden = setDashboardPanelShown(layout, "events", false);
    expect(hidden.sizes).toEqual({ "mod-log": "wide" });
    expect(hidden.chatSide).toBe("left");
    const moved = moveDashboardPanel(hidden, "quick-poll", -1);
    expect(moved.sizes).toEqual({ "mod-log": "wide" });
    expect(moved.chatSide).toBe("left");
  });
});

describe("dashboard panel insert move (moveDashboardPanelTo)", () => {
  const DEFAULT_ORDER = ["tonight", "stream-health", "readiness", "ask-activity", "mod-log", "stream-info", "events", "quick-poll"];

  it("moves a panel to a target index", () => {
    expect(moveDashboardPanelTo(undefined, "quick-poll", 0).order).toEqual([
      "quick-poll",
      "tonight",
      "stream-health",
      "readiness",
      "ask-activity",
      "mod-log",
      "stream-info",
      "events",
    ]);
  });

  it("moves a panel to the end when the target is past it", () => {
    expect(moveDashboardPanelTo(undefined, "tonight", 99).order).toEqual([
      "stream-health",
      "readiness",
      "ask-activity",
      "mod-log",
      "stream-info",
      "events",
      "quick-poll",
      "tonight",
    ]);
  });

  it("clamps a negative target to the start", () => {
    expect(moveDashboardPanelTo(undefined, "events", -5).order[0]).toBe("events");
  });

  it("is a no-op when the target is the panel's own slot, and for unknown ids", () => {
    expect(moveDashboardPanelTo(undefined, "quick-poll", 7).order).toEqual(DEFAULT_ORDER);
    expect(moveDashboardPanelTo(undefined, "mod-log", 4).order).toEqual(DEFAULT_ORDER);
    expect(moveDashboardPanelTo(undefined, "gone", 3).order).toEqual(DEFAULT_ORDER);
  });

  it("keeps hidden and sizes through a drag move", () => {
    const layout = setDashboardChatSide(setDashboardPanelSize(setDashboardPanelShown(undefined, "events", false), "mod-log", "wide"), "left");
    const moved = moveDashboardPanelTo(layout, "quick-poll", 0);
    expect(moved.hidden).toEqual(["events"]);
    expect(moved.sizes).toEqual({ "mod-log": "wide" });
    expect(moved.chatSide).toBe("left");
  });
});

describe("dashboard drag swap (#904)", () => {
  const DEFAULT_ORDER = ["tonight", "stream-health", "readiness", "ask-activity", "mod-log", "stream-info", "events", "quick-poll"];

  it("swaps two middle panels and leaves every other panel in place", () => {
    expect(swapDashboardPanels(undefined, "stream-health", "mod-log").order).toEqual([
      "tonight",
      "mod-log",
      "readiness",
      "ask-activity",
      "stream-health",
      "stream-info",
      "events",
      "quick-poll",
    ]);
  });

  it("swaps the first and last panels", () => {
    expect(swapDashboardPanels(undefined, "tonight", "quick-poll").order).toEqual([
      "quick-poll",
      "stream-health",
      "readiness",
      "ask-activity",
      "mod-log",
      "stream-info",
      "events",
      "tonight",
    ]);
  });

  it("is a no-op when either id is unknown or both are the same panel", () => {
    expect(swapDashboardPanels(undefined, "gone", "mod-log").order).toEqual(DEFAULT_ORDER);
    expect(swapDashboardPanels(undefined, "events", "gone").order).toEqual(DEFAULT_ORDER);
    expect(swapDashboardPanels(undefined, "mod-log", "mod-log").order).toEqual(DEFAULT_ORDER);
  });

  it("swaps in a scrambled saved order without touching the untouched panels' positions", () => {
    const layout = { order: ["events", "tonight", "quick-poll"], hidden: [], sizes: {}, chatSide: "right" as const };
    const swapped = swapDashboardPanels(layout, "events", "quick-poll");
    // Resolution fills in the registry panels; only the two ids swap places.
    expect(swapped.order).toEqual([
      "quick-poll",
      "tonight",
      "stream-health",
      "readiness",
      "ask-activity",
      "mod-log",
      "stream-info",
      "events",
    ]);
  });

  it("preserves hidden, sizes, and chat side", () => {
    const layout = setDashboardChatSide(setDashboardPanelSize(setDashboardPanelShown(undefined, "events", false), "mod-log", "wide"), "left");
    const swapped = swapDashboardPanels(layout, "stream-health", "mod-log");
    expect(swapped.hidden).toEqual(["events"]);
    expect(swapped.sizes).toEqual({ "mod-log": "wide" });
    expect(swapped.chatSide).toBe("left");
    // Hidden follows the id, not the slot.
    expect(visibleDashboardPanels(swapped)).not.toContain("events");
    expect(visibleDashboardPanels(swapped)).toContain("stream-health");
  });

  it("swaps a hidden panel's position while it stays hidden", () => {
    const layout = setDashboardPanelShown(undefined, "mod-log", false);
    const swapped = swapDashboardPanels(layout, "mod-log", "tonight");
    expect(swapped.order[0]).toBe("mod-log");
    expect(swapped.order[4]).toBe("tonight");
    expect(swapped.hidden).toEqual(["mod-log"]);
    expect(visibleDashboardPanels(swapped)[0]).toBe("stream-health");
  });
});

describe("mod attention panel", () => {
  const act = (id: string, summary: string, platform: "twitch" | "youtube" = "twitch"): ModAction => ({
    id,
    platform,
    channel: "examplechannel",
    timestamp: 1_700_000_000_000 + Number(id.replace(/\D/g, "") || 0) * 60_000,
    action: "timeout",
    actor: "mod",
    target: "viewer",
    durationSeconds: 600,
    reason: "",
    summary,
  });
  const bundle = (actions: ModAction[], patch: Partial<{ enabled: boolean; twitchMissingReadScopes: boolean; youtubeConnected: boolean }> = {}) => ({
    actions,
    enabled: patch.enabled ?? true,
    twitchMissingReadScopes: patch.twitchMissingReadScopes ?? false,
    youtubeConnected: patch.youtubeConnected ?? false,
  });

  it("reads the log newest-first, bounded, with the total kept", () => {
    const actions = [act("1", "first"), act("2", "second"), act("3", "third"), act("4", "fourth"), act("5", "fifth"), act("6", "sixth")];
    const attention = modAttention(actions);
    expect(attention.total).toBe(6);
    expect(attention.recent.map((row) => row.summary)).toEqual(["sixth", "fifth", "fourth", "third", "second"]);
    expect(modAttention(actions, 2).recent.map((row) => row.summary)).toEqual(["sixth", "fifth"]);
    expect(modAttention([])).toEqual({ recent: [], total: 0 });
  });

  it("renders the newest actions with the private marker", () => {
    const html = renderToStaticMarkup(
      createElement(ModAttentionPanel, { modLog: bundle([act("1", "Timed out viewer for 10 minutes")]), onOpenModLog: () => undefined }),
    );
    expect(html).toContain("Mod attention");
    expect(html).toContain("Private");
    expect(html).toContain("Timed out viewer for 10 minutes");
    expect(html).toContain("1 moderation action in the log.");
    expect(html).toContain("Open mod log");
  });

  it("stays quiet when the log is empty or off", () => {
    const empty = renderToStaticMarkup(createElement(ModAttentionPanel, { modLog: bundle([]), onOpenModLog: () => undefined }));
    expect(empty).toContain("No moderation actions yet.");
    const off = renderToStaticMarkup(
      createElement(ModAttentionPanel, { modLog: bundle([act("1", "x")], { enabled: false }), onOpenModLog: () => undefined }),
    );
    expect(off).toContain("Mod log is off.");
  });

  it("shows the re-login note when Twitch read scopes are missing", () => {
    const html = renderToStaticMarkup(
      createElement(ModAttentionPanel, {
        modLog: bundle([], { twitchMissingReadScopes: true }),
        onOpenModLog: () => undefined,
      }),
    );
    expect(html).toContain("Log in again to record Twitch timeouts and bans.");
  });

  it("shows the pending unban count with a jump to the queue, and stays quiet at zero", () => {
    const html = renderToStaticMarkup(
      createElement(ModAttentionPanel, { modLog: bundle([]), onOpenModLog: () => undefined, unbanCount: 2 }),
    );
    expect(html).toContain("2 unban requests waiting for a decision.");
    expect(html).toContain("Review unban requests");
    const quiet = renderToStaticMarkup(createElement(ModAttentionPanel, { modLog: bundle([]), onOpenModLog: () => undefined }));
    expect(quiet).not.toContain("unban request");
  });
});

describe("stream health panel", () => {
  const health = (patch: Partial<ObsStreamHealth> = {}): ObsStreamHealth => ({
    at: 1_700_000_000_000,
    streaming: true,
    reconnecting: false,
    durationMs: 3_661_000,
    bitrateKbps: 6013,
    skippedFrames: 120,
    totalFrames: 108_000,
    ...patch,
  });

  it("reads bitrate plainly and rounds it for display", () => {
    expect(streamHealthView(health()).bitrateKbps).toBe(6010);
    expect(streamHealthView(health()).bitrateRead).toBe("Good");
    expect(streamHealthView(health({ bitrateKbps: 1500 })).bitrateRead).toBe("Low");
    expect(streamHealthView(health({ bitrateKbps: 500 })).bitrateRead).toBe("Very low");
    expect(streamHealthView(health({ bitrateKbps: null })).bitrateRead).toBe("");
    expect(formatBitrate(6010)).toBe("6,010 kbps");
    expect(formatBitrate(null)).toBe("—");
  });

  it("computes the skipped share only when both counts exist", () => {
    expect(streamHealthView(health()).skippedPct).toBeCloseTo(0.111, 2);
    expect(streamHealthView(health({ totalFrames: null })).skippedPct).toBeNull();
    expect(streamHealthView(health({ totalFrames: 0 })).skippedPct).toBeNull();
  });

  it("renders the encoder numbers with the OBS label", () => {
    const html = renderToStaticMarkup(createElement(StreamHealthPanel, { health: health() }));
    expect(html).toContain("Stream health");
    expect(html).toContain("Live");
    expect(html).toContain("6,010 kbps");
    expect(html).toContain("Good");
    expect(html).toContain("Dropped frames (OBS)");
    expect(html).toContain("120 (0.1%)");
    expect(html).toContain("From your OBS output");
  });

  it("shows reconnecting and the connected-but-idle states", () => {
    const reconnecting = renderToStaticMarkup(createElement(StreamHealthPanel, { health: health({ reconnecting: true }) }));
    expect(reconnecting).toContain("Reconnecting");
    const idle = renderToStaticMarkup(
      createElement(StreamHealthPanel, { health: health({ streaming: false, durationMs: null, bitrateKbps: null }) }),
    );
    expect(idle).toContain("OBS is connected, but not streaming.");
  });
});
