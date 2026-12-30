import fs from "node:fs";
import path from "node:path";
import { tempDir as makeTemp } from "./helpers/tmp";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SettingsStore } from "../src/main/settings";
import { SettingsView } from "../src/renderer/components/SettingsView";
import { SETTINGS_SECTIONS, TWITCH_SCOPE_REASONS, settingsErrorField, settingsFormDirty, settingsFormFromSettings, settingsFormPatch, youtubeChannelIdFromInput } from "../src/renderer/settings-form";
import { defaultChatAlert } from "../src/shared/chat-alert";
import { NOTICE_KINDS, NOTICE_LABELS, defaultFeed } from "../src/shared/feed-toggles";
import { KICK_RELAY_DOCS_URL } from "../src/shared/kick/docs";
import { overlayEndpoint } from "../src/shared/overlay-address";
import type { AuthState, ConnectionStatus, Settings } from "../src/shared/types";
import { defaultOptionalNotices, type OptionalCountNotices } from "../src/shared/optional-counts";
import { YOUTUBE_OAUTH_SCOPE, YOUTUBE_UPLOAD_SCOPE } from "../src/shared/platform/youtube-scope";
import type { YoutubeDeskState } from "../src/shared/youtube/desk-state";

const AUTH: AuthState = { loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: true };
const LOGGED_IN: AuthState = {
  loggedIn: true,
  login: "examplechannel",
  userId: "1",
  scopes: [],
  missingScopes: ["moderator:read:followers"],
  clientIdSet: true,
};
const STATUS: ConnectionStatus = {
  twitch: { state: "idle", detail: "" },
  youtube: { state: "idle", detail: "" },
  kick: { state: "idle", detail: "Kick is off." },
  rumble: { state: "idle", detail: "Rumble is off." },
  overlay: overlayEndpoint(true, "127.0.0.1", 4777),
};

const tempDir = () => makeTemp("cleric-settings-screen-");

async function loadSettings(patch: Record<string, unknown> = {}): Promise<Settings> {
  const store = new SettingsStore(tempDir());
  return store.update({
    platforms: { confirmed: true, enabled: ["twitch", "youtube", "kick"], kickAcknowledged: true },
    twitchClientId: "client1234567890",
    twitchChannel: "examplechannel",
    youtubeChannelId: "UCexamplechannel00000001",
    kickRelayUrl: "wss://relay.example.com/v1/events",
    overlayPort: 4777,
    autoImportFirebot: true,
    chatAlert: { ...defaultChatAlert(), enabled: true, soundPath: "/tmp/cleric-chime.wav" },
    ...patch,
  });
}

/** The Settings screen's source: the shell plus its per-section components. */
function readSettingsSource(): string {
  const files = [
    "src/renderer/components/SettingsView.tsx",
    "src/renderer/components/settings/AccountsSection.tsx",
    "src/renderer/components/settings/ChatSection.tsx",
    "src/renderer/components/settings/HighlightsSection.tsx",
    "src/renderer/components/settings/HostingSection.tsx",
    "src/renderer/components/settings/AppSection.tsx",
    "src/renderer/components/settings/IntegrationsSection.tsx",
    "src/renderer/components/settings/SupportSection.tsx",
  ];
  return files.map((file) => fs.readFileSync(file, "utf8")).join("\n");
}

function htmlFor(settings: Settings, auth: AuthState = AUTH, notices: OptionalCountNotices = defaultOptionalNotices()): string {
  return renderToStaticMarkup(
    createElement(SettingsView, {
      settings,
      auth,
      status: STATUS,
      version: "0.14.2",
      onSave: async () => undefined,
      onLogin: () => undefined,
      onLogout: () => undefined,
      onOpenConsole: () => undefined,
      countNotices: notices,
      onAllowCount: () => undefined,
    }),
  );
}

function inputWithValue(html: string, value: string): string {
  const marker = `value="${value}"`;
  const at = html.indexOf(marker);
  const start = html.lastIndexOf("<input", at);
  return html.slice(start, html.indexOf(">", at) + 1);
}

function section(html: string, id: string): string {
  const marker = `data-testid="settings-section-${id}"`;
  const start = html.indexOf(marker);
  expect(start, id).toBeGreaterThanOrEqual(0);
  const rest = html.slice(start + marker.length);
  const next = rest.indexOf('data-testid="settings-section-');
  return next === -1 ? rest : rest.slice(0, next);
}

function block(html: string, id: string): string {
  const marker = `data-testid="settings-block-${id}"`;
  const start = html.indexOf(marker);
  expect(start, id).toBeGreaterThanOrEqual(0);
  const rest = html.slice(start + marker.length);
  const next = rest.search(/data-testid="settings-(section|block)-/);
  return next === -1 ? rest : rest.slice(0, next);
}

const FORM_KEYS = [
  "chatAlert",
  "feed",
  "kickRelayUrl",
  "overlayPort",
  "twitchChannel",
  "twitchClientId",
  "youtubeChannelId",
] as const;

const settings = await loadSettings();

describe("settings screen sections", () => {
  const html = htmlFor(settings);

  it("lists every section in the nav and in the page, in the same order", () => {
    expect(html).toContain('aria-label="Settings sections"');
    expect(html).toContain('data-testid="settings-nav"');
    let navAt = -1;
    let bodyAt = -1;
    for (const section of SETTINGS_SECTIONS) {
      const encoded = section.label.replaceAll("&", "&amp;");
      const nav = html.indexOf(`id="settings-nav-${section.id}"`);
      const href = html.indexOf(`href="#settings-section-${section.id}"`);
      const panel = html.indexOf(`data-testid="settings-section-${section.id}"`);
      expect(nav, section.id).toBeGreaterThan(navAt);
      expect(href, section.id).toBeGreaterThanOrEqual(0);
      expect(panel, section.id).toBeGreaterThan(bodyAt);
      expect(html).toContain(`id="settings-${section.id}-title">${encoded}</h3>`);
      expect(html).toContain(`tabindex="-1"`);
      expect(html).toContain(`aria-labelledby="settings-${section.id}-title"`);
      navAt = nav;
      bodyAt = panel;
    }
    expect(html).toContain('aria-current="true"');
    expect(html.toLowerCase()).not.toContain("jeeves");
  });

  it("gives donations their own Support / Donations section", () => {
    expect(SETTINGS_SECTIONS.map((item) => item.label)).toContain("Support / Donations");
    const support = section(html, "support");
    const integrations = section(html, "integrations");
    expect(support).toContain('data-testid="settings-block-tips"');
    expect(support).toContain('data-testid="support-donations-copy"');
    expect(support).toContain("Stream Cleric is free and open source");
    expect(support).toContain("donations are never required");
    expect(support).toContain("cantriplabs.com");
    expect(support).toContain("KOFI_VERIFICATION_TOKEN");
    expect(support).toContain("FOURTHWALL_WEBHOOK_SECRET");
    expect(integrations).not.toContain('data-testid="settings-block-tips"');
    expect(integrations).not.toContain("Ko-fi and Fourthwall can trigger actions.");
  });

  it("shows the Rumble secret field and read-only note only when Rumble is on", async () => {
    expect(html).not.toContain('data-testid="rumble-settings"');
    const rumbleSettings = await loadSettings({
      platforms: { confirmed: true, enabled: ["twitch", "rumble"], kickAcknowledged: true },
    });
    const platforms = section(htmlFor(rumbleSettings), "platforms");
    expect(platforms).toContain('data-testid="rumble-settings"');
    expect(platforms).toContain("Live Stream API URL");
    expect(platforms).toContain("read-only in Stream Cleric");
    expect(platforms).toContain("contains your stream key");
    expect(platforms).toContain('data-testid="rumble-status"');
    expect(platforms).toContain("Rumble is off.");
  });

  it("shows the assistant switch and generate control without a token", () => {
    const assistants = block(html, "assistants");
    expect(assistants).toContain("Allow an assistant on this computer");
    expect(assistants).toContain("Generate token");
    expect(assistants).toContain('id="settings-mcp-label"');
    expect(assistants).not.toContain("settings-mcp-secret");
    expect(assistants).toContain("No tokens yet.");
  });

  it("keeps every existing control in Accounts, Chat, App, and Integrations", () => {
    const platforms = section(html, "platforms");
    const chat = section(html, "chat");
    const alerts = block(html, "alerts");
    const app = section(html, "app");
    const bot = block(html, "bot");

    // Panels used to be a list of the top bar here. Panels cannot be hidden any
    // more, so App has no such block and nothing in Settings edits a panel list.
    expect(html).not.toContain('data-testid="settings-block-tabs"');
    expect(html).not.toContain('data-testid="tab-picker"');
    expect(html).not.toContain('data-setting="tabs"');
    expect(html).not.toContain('id="tab-chat"');
    expect(html).not.toContain("Panels");

    expect(platforms).toContain('data-setting="platforms"');
    expect(platforms).toContain('data-testid="platform-picker"');
    expect(platforms).toContain('id="platform-twitch"');
    expect(platforms).toContain('id="platform-youtube"');
    expect(platforms).toContain('id="platform-kick"');
    expect(platforms).toContain('data-setting="twitchChannel"');
    expect(platforms).toContain("Chat channel");
    expect(platforms).toContain('aria-label="Log in to Twitch"');
    expect(platforms).toContain(">Log in<");
    expect(platforms).toContain('data-setting="youtubeChannelId"');
    expect(platforms).toContain("YouTube channel ID");
    expect(platforms).toContain("Paste a channel link or ID.");
    expect(platforms).toContain("Reading chat works before you connect Google.");
    expect(platforms).not.toContain("youtube.force-ssl");
    expect(platforms).toContain('data-testid="kick-settings"');
    expect(platforms).toContain('data-testid="tips-relay"');
    expect(platforms).toContain('data-testid="kick-relay-status"');
    expect(platforms).toContain("No relay configured");
    expect(platforms).toContain("Kick can stay off.");
    expect(platforms).toContain("You run the relay yourself for now.");
    expect(platforms).toContain("What Kick can do");
    expect(platforms).toContain(KICK_RELAY_DOCS_URL);
    // The fixture saves the relay address, so it stands as a Set row and its input stays out of the surface.
    expect(platforms).toContain('data-testid="settings-kick-relay-url-set"');
    expect(platforms).not.toContain('data-setting="kickRelayUrl"');
    expect(platforms).toContain('data-setting="kickRelay.secret"');
    expect((platforms.match(/data-testid="settings-kick-relay-url-set"/g) ?? []).length).toBe(1);
    expect(platforms).toContain("Save relay secret");
    expect(platforms).toContain('aria-label="Log in to Kick"');
    expect(platforms).toContain("Not signed in.");
    // The fixture saves the Twitch client ID too: a Set row, not its input.
    expect(platforms).toContain('data-testid="settings-client-id-set"');
    expect(platforms).not.toContain('data-testid="settings-client-id"');
    expect(platforms).toContain("Register the Twitch app");
    expect(platforms).not.toContain("The Twitch client ID is under More");
    expect(platforms).not.toContain('data-testid="open-twitch-client-id"');
    expect(platforms).toContain('data-setting="kickClient.clientId"');
    expect(platforms).toContain("Relay address");
    expect(platforms).not.toContain("1. Relay address");
    expect(platforms).toContain("Kick app");
    expect(platforms).toContain('aria-label="Connect YouTube channel account"');
    expect(platforms).toContain('aria-label="Log out of YouTube"');
    expect(platforms).toContain('aria-label="Connect YouTube bot account"');
    expect(platforms).toContain('aria-label="Connect Twitch bot account"');
    expect(platforms).toContain('data-testid="twitch-who-posts"');
    expect(platforms).toContain('data-testid="youtube-who-posts"');
    expect(platforms).toContain("Post as me");
    expect(platforms).toContain("Separate bot account");
    expect(platforms).toContain("Channel account: not connected.");
    expect(platforms).toContain("Save OBS connection");
    expect(platforms).toContain('data-testid="obs-connection"');
    expect(platforms).toContain("Save Google client");
    expect(platforms).toContain("Copy this redirect into Google");
    expect(platforms).not.toContain('data-setting="overlayPort"');
    expect(platforms).not.toContain("/overlay");

    expect(chat).toContain("Extra emotes");
    expect(chat).toContain("BetterTTV");
    expect(chat).toContain("FrankerFaceZ");
    expect(chat).toContain("7TV");
    expect(chat).toContain("Choose which");
    expect(chat).toContain('data-setting="feed.emotes.bttv"');
    expect(chat).toContain('data-setting="feed.emotes.ffz"');
    expect(chat).toContain('data-setting="feed.emotes.seventv"');
    for (const item of NOTICE_LABELS) {
      expect(chat).toContain(item.label);
      expect(chat).toContain(`data-setting="feed.notices.${item.key}"`);
    }
    expect(chat).not.toContain("Mod log");
    expect(chat).not.toContain('id="settings-mod-log"');
    expect(chat).not.toContain('data-setting="feed.modLog"');
    expect(chat).not.toContain("Save bot connection");
    expect(chat).not.toContain('data-setting="botLink.mode"');
    expect(bot).toContain(">Bot</h4>");
    expect(bot).toContain("Save bot connection");
    expect(bot).toContain("On this computer");
    expect(bot).toContain("On a server I run");
    expect(bot).toContain('data-setting="botLink.mode"');
    expect(bot).toContain('data-setting="botLink.serverUrl"');
    expect(bot).toContain('data-setting="botLink.adminToken"');
    expect(bot).toContain("Save bot connection");
    expect(bot).toContain("Admin token");
    expect(bot).toContain("STREAMCLERIC_BOT_API_KEY");
    expect(chat).not.toContain("youtube.force-ssl");

    expect(alerts).toContain("Message sound");
    expect(alerts).toContain("Play a sound for new messages");
    expect(alerts).toContain("Also play for follows, subs, and raids");
    expect(alerts).toContain('data-setting="chatAlert.enabled"');
    expect(alerts).toContain('data-setting="chatAlert.notices"');
    expect(alerts).toContain('data-testid="open-overlay-audio"');
    expect(alerts).toContain("Open Overlay → Audio");
    expect(alerts).not.toContain('data-setting="chatAlert.volume"');
    expect(alerts).toContain('data-setting="chatAlert.cooldownMs"');
    expect(alerts).toContain('data-setting="chatAlert.outputDeviceId"');
    expect(alerts).toContain("Output device");
    expect(alerts).toContain("System default");
    expect(alerts).toContain("Refresh devices");
    expect(alerts).toContain("Pick a device OBS is not recording");
    expect(alerts).toContain("Test sound");
    expect(alerts).toContain("Choose sound");
    expect(alerts).toContain("Use built-in chime");
    expect(alerts).not.toContain("Custom sound selected.");
    expect(alerts).toContain('data-setting="chatAlert.soundPath"');
    expect(alerts).toContain("/tmp/cleric-chime.wav");

    const tips = block(html, "tips");
    expect(tips).toContain("KOFI_VERIFICATION_TOKEN");
    expect(tips).toContain("FOURTHWALL_WEBHOOK_SECRET");
    expect(tips).toContain("/webhooks/kofi");
    expect(tips).toContain("/webhooks/fourthwall");
    expect(tips).not.toContain("Not available yet");
    expect(tips).toContain("can trigger actions");
    expect(tips).toContain("two days");
    expect(tips).not.toContain("does not turn those payments into actions yet");
    expect(tips).not.toContain("data-setting");
    expect(tips).not.toContain('type="password"');
    expect(alerts).not.toContain('id="settings-actions-enabled"');
    expect(alerts).not.toContain("Run actions");

    expect(html).not.toContain('data-testid="settings-block-moderation"');
    expect(html).not.toContain('id="settings-mod-log"');
    expect(html).not.toContain('data-setting="feed.modLog"');
    expect(chat).toContain('data-setting="chatAlert.enabled"');

    expect(app).toContain('data-testid="settings-version"');
    expect(app).toContain("0.14.2");
    expect(app).not.toContain('data-testid="settings-block-tabs"');
    expect(html).not.toContain('data-setting="autoImportFirebot"');
    expect(app).not.toContain("Import Firebot reward files on startup");
    expect(app).not.toContain('data-testid="import-panel"');
    const imported = block(html, "import");
    expect(imported).toContain('data-testid="import-panel"');
    expect(imported).toContain("Nothing is saved until you confirm");
    expect(imported).toContain("Read Twitch channel rewards");
    expect(imported).toContain("It is not saved");
    expect(imported).toContain("YouTube memberships and Super Chat");
    expect(imported).not.toContain("The JWT is stored");

    const integrations = section(html, "integrations");
    expect(integrations).not.toContain("Tokens stay in the config folder");
    expect(platforms).toContain("STREAMCLERIC_BOT_API_KEY");
    expect(platforms).not.toContain('data-setting="twitchClientId"');
    expect(platforms).toContain("Twitch client ID");
    expect(platforms).toContain("Open Twitch developer console");
    expect(platforms).toContain("What Twitch will ask you to allow");
    expect(platforms).toContain("never asks for a Twitch client secret");
    expect(platforms).toContain("An older login can be missing a permission from the list above");
    const recipe = platforms.match(/<details[^>]*data-testid="twitch-app-recipe"[^>]*>/)?.[0] ?? "";
    expect(recipe).toContain("twitch-app-recipe");
    expect(recipe).not.toContain("open");
    expect(integrations).not.toMatch(/before 0\.\d+/);
    expect(integrations).not.toContain("0.8.0");
    expect(app).toContain("Match system");
    expect(app).toContain('data-setting="appearance"');
    expect(app).toContain('value="light"');
    expect(app).toContain('value="system"');
    expect(app).not.toContain("navy desk");
    expect(app).toContain("Dark");
    const darkChoice = inputWithValue(app, "dark");
    const lightChoice = inputWithValue(app, "light");
    const systemChoice = inputWithValue(app, "system");
    expect(darkChoice).toContain("checked");
    expect(lightChoice).not.toContain("checked");
    expect(systemChoice).not.toContain("checked");
    for (const [scope, reason] of TWITCH_SCOPE_REASONS) {
      expect(platforms).toContain(scope);
      expect(platforms).toContain(reason);
    }
    expect(integrations).not.toContain('data-setting="kickClient.clientId"');
    expect(integrations).not.toContain('data-setting="kickClient.clientSecret"');
    expect(integrations).not.toContain("Kick client ID");
    expect(integrations).not.toContain("Kick client secret");
    expect(integrations).not.toContain("Save Kick app");
    expect(integrations).not.toContain('data-setting="overlayPort"');
    expect(integrations).not.toContain("Overlay port");
    expect(integrations).not.toContain("Listening on 127.0.0.1:4777");
    expect(integrations).toContain("From an older setup");
    expect(integrations).toContain("Import answers");
    const older = integrations.match(/<details[^>]*data-testid="older-setup"[^>]*>/)?.[0] ?? "";
    expect(older).toContain("older-setup");
    expect(older).not.toContain("open");
    expect(integrations).not.toContain('data-setting="chatAlert.soundPath"');
    expect(integrations).not.toContain("/tmp/cleric-chime.wav");
    expect(integrations).not.toContain("OBS browser source");
    expect(integrations).not.toContain("/overlay/chat");
    expect(integrations).not.toContain('data-setting="twitchChannel"');
    expect(integrations).toContain('data-testid="ask-import"');
    expect(integrations).toContain("Import answers");

    expect(html).toContain('data-testid="settings-status"');
    expect(html).not.toContain('data-testid="settings-save"');
    expect(html).not.toContain("Save settings");
    expect(html).toContain("Save relay secret");
    expect(html).toContain("Save bot connection");
    expect(html).not.toContain("Log in with Twitch");
    const settingsSource = readSettingsSource();
    const appSource = fs.readFileSync("src/renderer/App.tsx", "utf8");
    expect(settingsSource).not.toMatch(/before 0\.\d+/);
    expect(settingsSource).not.toMatch(/\b0\.8\.0\b/);
    expect(appSource).not.toContain("0.11.0");
    expect(html).not.toContain("Log in with Kick");
    expect(html).not.toContain("Log out of Kick");
  });

  it("opens the Twitch registration steps until a client ID is saved", async () => {
    const empty = htmlFor(await loadSettings({ twitchClientId: "" }));
    const platforms = section(empty, "platforms");
    const recipe = platforms.match(/<details[^>]*data-testid="twitch-app-recipe"[^>]*>/)?.[0] ?? "";
    expect(recipe).toContain("open");
    expect(platforms).toContain("Register the Twitch app");
    expect(platforms).toContain("Do not reuse a Firebot client.");
    // With no client ID saved the input stands in the surface: no Set row, no Show / change.
    expect(platforms).toContain('data-testid="settings-client-id"');
    expect(platforms).toContain('data-setting="twitchClientId"');
    expect(platforms).not.toContain('data-testid="settings-client-id-set"');
  });

  it("keeps an unset credential inline instead of a Set row", async () => {
    const platforms = section(htmlFor(await loadSettings({ twitchClientId: "", kickRelayUrl: "" })), "platforms");
    expect(platforms).toContain('data-testid="settings-client-id"');
    expect(platforms).toContain('data-setting="twitchClientId"');
    expect(platforms).toContain('data-setting="kickRelayUrl"');
    expect(platforms).not.toContain('data-testid="settings-client-id-set"');
    expect(platforms).not.toContain('data-testid="settings-kick-relay-url-set"');
    expect(platforms).not.toContain("Show / change");
    expect(platforms).not.toContain("Set ✓");
  });

  it("shows Log out, and the missing-scope warning, for a Twitch account that is already signed in", () => {
    const signedIn = htmlFor(settings, LOGGED_IN);
    const platforms = section(signedIn, "platforms");
    expect(platforms).toContain("Channel connected as");
    expect(platforms).toContain("examplechannel");
    expect(platforms).toContain("Log in again to allow the missing permission.");
    expect(platforms).not.toContain("Reconnect Twitch to enable cheer events.");
    expect(platforms).not.toContain("Reconnect Twitch to read channel point rewards.");
    const account = platforms.slice(platforms.indexOf('class="account"'), platforms.indexOf('data-testid="twitch-bot-account"'));
    expect(account).toContain("Log in again to allow the missing permission.");
    expect(account).not.toContain("moderator:read:followers");
    expect(platforms).toContain('aria-label="Log out of Twitch"');
    expect(platforms).toContain(">Log out<");
    expect(platforms).not.toContain('aria-label="Log in to Twitch"');
    expect(platforms).toContain('aria-label="Log in to Kick"');
  });

  it("asks to reconnect Twitch when the saved login has no bits:read scope", () => {
    const signedIn = htmlFor(settings, { ...LOGGED_IN, missingScopes: ["bits:read"] });
    const platforms = section(signedIn, "platforms");
    expect(platforms).toContain('data-testid="twitch-cheer-scope"');
    expect(platforms).toContain("Log in again to show cheers. Chat still works.");
    expect(platforms).not.toContain("This login is missing a permission. Log out and log in again to grant it.");
    expect(platforms).not.toContain('data-testid="twitch-redeem-scope"');
    expect(platforms).toContain('aria-label="Log out of Twitch"');
  });

  it("asks to reconnect Twitch when the saved login cannot read channel point rewards", () => {
    const signedIn = htmlFor(settings, { ...LOGGED_IN, missingScopes: ["channel:read:redemptions"] });
    const platforms = section(signedIn, "platforms");
    expect(platforms).toContain('data-testid="twitch-redeem-scope"');
    expect(platforms).toContain("Log in again to read channel points. Chat still works.");
    expect(platforms).not.toContain("This login is missing a permission. Log out and log in again to grant it.");
    expect(platforms).toContain('aria-label="Log out of Twitch"');
  });

  it("asks to reconnect Twitch when the saved login cannot make clips from VODs", () => {
    const signedIn = htmlFor(settings, { ...LOGGED_IN, missingScopes: ["channel:manage:clips"] });
    const platforms = section(signedIn, "platforms");
    expect(platforms).toContain('data-testid="twitch-clips-scope"');
    expect(platforms).toContain(
      "Log in again to allow making clips from your past VODs when Highlights is ready. Everything else still works.",
    );
    expect(platforms).not.toContain("Log in again to allow the missing permission.");
    expect(platforms).not.toContain('data-testid="twitch-cheer-scope"');
    expect(platforms).not.toContain('data-testid="twitch-redeem-scope"');
    expect(platforms).toContain('aria-label="Log out of Twitch"');
  });

  it("keeps both reconnect notes when cheer and channel point scopes are missing", () => {
    const signedIn = htmlFor(settings, { ...LOGGED_IN, missingScopes: ["bits:read", "channel:read:redemptions"] });
    const platforms = section(signedIn, "platforms");
    expect(platforms).toContain('data-testid="twitch-cheer-scope"');
    expect(platforms).toContain('data-testid="twitch-redeem-scope"');
    expect(platforms).not.toContain("This login is missing a permission. Log out and log in again to grant it.");
  });

  it("hides Twitch and Kick controls when those platforms are off", async () => {
    const youtubeOnly = htmlFor(
      await loadSettings({
        platforms: { confirmed: true, enabled: ["youtube"], kickAcknowledged: false },
        twitchClientId: "",
        twitchChannel: "",
      }),
    );
    expect(youtubeOnly).not.toContain('data-testid="settings-client-id"');
    expect(youtubeOnly).not.toContain('data-testid="kick-settings"');
    expect(youtubeOnly).not.toContain("Import Firebot reward files on startup");
    expect(youtubeOnly).toContain('data-testid="import-panel"');
    expect(youtubeOnly).not.toContain("Read Twitch channel rewards");
    expect(youtubeOnly).not.toContain('aria-label="Log in to Twitch"');
    expect(youtubeOnly).not.toContain("Kick client ID");
    expect(youtubeOnly).toContain('data-setting="youtubeChannelId"');
    expect(youtubeOnly).toContain('aria-label="Connect YouTube channel account"');
    expect(youtubeOnly).toContain('aria-label="Log out of YouTube"');
    // The saved relay address stands as its Set row while Kick is off.
    expect(youtubeOnly).toContain('data-testid="settings-kick-relay-url-set"');
    expect(youtubeOnly).not.toContain('data-setting="kickRelayUrl"');
    expect(youtubeOnly).toContain("Save relay secret");
    expect(youtubeOnly).toContain('data-testid="tips-relay"');
    // A platform choice does not bring back a panel list either.
    expect(youtubeOnly).not.toContain('data-testid="settings-block-tabs"');
    expect(youtubeOnly).not.toContain('id="tab-chat"');
    expect(section(youtubeOnly, "integrations")).not.toContain("Overlay port");
    expect(section(youtubeOnly, "integrations")).toContain("From an older setup");
    expect(section(youtubeOnly, "chat")).not.toContain("Save bot connection");
    expect(block(youtubeOnly, "bot")).toContain("Save bot connection");
    expect(block(youtubeOnly, "import")).toContain('data-testid="import-panel"');
    expect(block(youtubeOnly, "import")).toContain("Import answers");
  });

  it("keeps the tips relay when Kick is off and shows YouTube login on the YouTube card", async () => {
    const twitchOnly = htmlFor(
      await loadSettings({
        platforms: { confirmed: true, enabled: ["twitch"], kickAcknowledged: false },
      }),
    );
    const accounts = section(twitchOnly, "platforms");
    expect(accounts).toContain('data-testid="tips-relay"');
    // The saved relay address stands as its Set row, in exactly one place.
    expect(accounts).toContain('data-testid="settings-kick-relay-url-set"');
    expect(accounts).not.toContain('data-setting="kickRelayUrl"');
    expect(accounts).toContain('data-setting="kickRelay.secret"');
    expect(accounts).toContain("Save relay secret");
    expect(accounts).toContain("Kick can stay off.");
    expect(accounts).not.toContain('data-testid="kick-settings"');
    expect(accounts).not.toContain("Kick client ID");
    expect(accounts).not.toContain('aria-label="Log in to Kick"');
    expect(accounts).toContain('aria-label="Connect Twitch bot account"');
    expect(accounts).not.toContain('aria-label="Connect YouTube channel account"');
    expect((accounts.match(/data-testid="settings-kick-relay-url-set"/g) ?? []).length).toBe(1);

    const both = section(html, "platforms");
    const kick = both.slice(both.indexOf('data-testid="kick-settings"'), both.indexOf('data-testid="tips-relay"'));
    expect(kick).not.toContain('data-setting="kickRelayUrl"');
    expect(kick).toContain('data-testid="open-tips-relay"');
    expect(both).toContain('aria-label="Connect YouTube channel account"');
  });

  it("keeps both optional counts off until the streamer turns one on", async () => {
    expect(html).toContain("Show subscriber count");
    expect(html).toContain("Show member count");
    expect(html).toContain('data-setting="optionalCounts.twitchSubs"');
    expect(html).toContain('data-setting="optionalCounts.youtubeMembers"');
    expect(html).not.toContain("Subscriber count needs permission");
    expect(html).not.toContain("Member count needs permission");
    expect(html).not.toContain("Twitch did not return a subscriber count.");
    expect(html).not.toContain("YouTube did not return a member count.");

    const twitch = htmlFor(
      await loadSettings({ optionalCounts: { twitchSubs: true, youtubeMembers: false } }),
      { ...LOGGED_IN, scopes: [] },
    );
    expect(twitch).toContain("Twitch will ask to see your subscriber list. Chat keeps working if you say no.");
    expect(twitch).toContain(">Allow<");
    expect(twitch).not.toContain("Member count needs permission");

    const granted = htmlFor(
      await loadSettings({ optionalCounts: { twitchSubs: true, youtubeMembers: false } }),
      { ...LOGGED_IN, scopes: ["channel:read:subscriptions"] },
    );
    expect(granted).not.toContain("Subscriber count needs permission");

    const youtube = htmlFor(
      await loadSettings({ optionalCounts: { twitchSubs: false, youtubeMembers: true } }),
      AUTH,
    );
    expect(youtube).toContain("YouTube will ask to see your members. Chat keeps working if you say no.");
    expect(youtube).not.toContain("Subscriber count needs permission");

    const errored = htmlFor(
      await loadSettings({ optionalCounts: { twitchSubs: false, youtubeMembers: true } }),
      AUTH,
      { twitch: "none", youtube: "error" },
    );
    expect(errored).toContain("YouTube did not return a member count.");
  });

  // #433 Batch 2: the uploads prompt beside the YouTube connection.
  function desk(patch: Partial<YoutubeDeskState> = {}): YoutubeDeskState {
    return {
      connected: true,
      account: "examplechannel",
      channelId: "UCexamplechannel00000001",
      scopes: [YOUTUBE_OAUTH_SCOPE],
      status: "Signed in as examplechannel.",
      login: null,
      purpose: null,
      reconnect: null,
      ...patch,
    };
  }

  function htmlWithDesk(settings: Settings, youtubeDesk: YoutubeDeskState): string {
    return renderToStaticMarkup(
      createElement(SettingsView, {
        settings,
        auth: AUTH,
        status: STATUS,
        version: "0.44.0",
        youtubeDesk,
        onSave: async () => undefined,
        onLogin: () => undefined,
        onLogout: () => undefined,
        onOpenConsole: () => undefined,
      }),
    );
  }

  it("asks for upload permission when the connected YouTube login cannot upload", async () => {
    const html = htmlWithDesk(await loadSettings(), desk());
    expect(html).toContain("Highlights can publish reels straight to YouTube. That needs upload permission on this connection.");
    expect(html).toContain('data-testid="youtube-uploads-allow"');
    expect(html).toContain("Allow uploads");
    expect(html).not.toContain("YouTube uploads allowed for Highlights publishing.");
  });

  it("shows a quiet line once the login can upload", async () => {
    const html = htmlWithDesk(await loadSettings(), desk({ scopes: [YOUTUBE_OAUTH_SCOPE, YOUTUBE_UPLOAD_SCOPE] }));
    expect(html).toContain("YouTube uploads allowed for Highlights publishing.");
    expect(html).not.toContain("That needs upload permission");
    expect(html).not.toContain('data-testid="youtube-uploads-prompt"');
  });

  it("shows nothing about uploads when YouTube is not connected", async () => {
    const html = htmlWithDesk(await loadSettings(), desk({
      connected: false,
      account: null,
      channelId: null,
      scopes: [],
      status: "YouTube send is not connected.",
    }));
    expect(html).not.toContain('data-testid="youtube-uploads-prompt"');
    expect(html).not.toContain('data-testid="youtube-uploads-allow"');
    expect(html).not.toContain("YouTube uploads allowed for Highlights publishing.");
  });
});

describe("settings form keys", () => {
  it("points a client id rejection at the client id field", () => {
    expect(settingsErrorField("That client ID does not look like a Twitch client ID.")).toBe("twitchClientId");
    expect(settingsErrorField("Could not save the bot connection.")).toBeNull();
  });

  it("saves the same settings.json keys the old form wrote", async () => {
    const feed = defaultFeed();
    feed.emotes.bttv = false;
    feed.notices.sub = false;
    feed.modLog = false;
    const alert = { ...defaultChatAlert(), enabled: true, volume: 0.4, cooldownMs: 3000, notices: true, soundPath: "/tmp/cleric-chime.wav" };
    const patch = settingsFormPatch({
      twitchClientId: "  client1234567890 ",
      twitchChannel: " ExampleChannel ",
      youtubeChannelId: " UCexamplechannel00000001 ",
      kickRelayUrl: " wss://relay.example.com/v1/events ",
      overlayPort: "4777",
      feed,
      chatAlert: alert,
    });
    expect(Object.keys(patch).sort()).toEqual([...FORM_KEYS].sort());
    expect(patch.twitchClientId).toBe("client1234567890");
    expect(patch.twitchChannel).toBe("ExampleChannel");
    expect(patch.youtubeChannelId).toBe("UCexamplechannel00000001");
    expect(youtubeChannelIdFromInput("https://www.youtube.com/channel/UCexamplechannel00000001/live")).toBe("UCexamplechannel00000001");
    expect(patch.kickRelayUrl).toBe("wss://relay.example.com/v1/events");
    expect(patch.overlayPort).toBe(4777);
    expect(patch).not.toHaveProperty("autoImportFirebot");
    expect(Object.keys(patch.chatAlert ?? {}).sort()).toEqual(["cooldownMs", "enabled", "notices", "outputDeviceId", "soundPath", "volume"]);
    expect(Object.keys(patch.feed ?? {}).sort()).toEqual(["emotes", "modLog", "notices"]);
    expect(NOTICE_KINDS.every((kind) => patch.feed?.notices[kind] !== undefined)).toBe(true);

    const dir = tempDir();
    const saved = await new SettingsStore(dir).update(patch);
    const file = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")) as Record<string, unknown>;
    expect(file.twitchClientId).toBe("client1234567890");
    expect(file.twitchChannel).toBe("examplechannel");
    expect(file.youtubeChannelId).toBe("UCexamplechannel00000001");
    expect(file.kickRelayUrl).toBe(saved.kickRelayUrl);
    expect(file.overlayPort).toBe(4777);
    expect(file.autoImportFirebot).toBe(true);
    const keptDir = tempDir();
    await new SettingsStore(keptDir).update({ autoImportFirebot: false, twitchChannel: "keptchannel" });
    const kept = await new SettingsStore(keptDir).update({ twitchChannel: "otherchannel" });
    const keptFile = JSON.parse(fs.readFileSync(path.join(keptDir, "settings.json"), "utf8")) as Record<string, unknown>;
    expect(kept.autoImportFirebot).toBe(false);
    expect(keptFile.autoImportFirebot).toBe(false);
    expect(file.feed).toMatchObject({ emotes: { bttv: false }, notices: { sub: false }, modLog: false });
    expect(file.chatAlert).toMatchObject({ enabled: true, volume: 0.4, cooldownMs: 3000, notices: true, soundPath: "/tmp/cleric-chime.wav" });
    expect(file).not.toHaveProperty("twitch_client_id");
    expect(file).not.toHaveProperty("botLink");
  });

  it("still saves platforms, the Kick relay, the Kick app, and the bot link through the same calls", () => {
    const source = readSettingsSource();
    expect(source).toContain("settingsFormPatch");
    expect(source).toContain("onSave({ platforms: result.next })");
    // Panels cannot be hidden any more: nothing in Settings saves a panel list.
    expect(source).not.toContain("setTabShown");
    expect(source).not.toContain("settings.tabs");
    expect(source).not.toContain("changeTab");
    expect(source).toContain("onSave({ platforms: enableKick(settings.platforms) })");
    expect(source).toContain("requestPlatformToggle");
    expect(source).toContain("KickRelayDialog");
    expect(source).toContain("kickSaveRelay({ secret: kickSecret })");
    expect(source).toContain("kickSaveClient({ clientId: kickClientId || kickDesk?.clientId || \"\", clientSecret: kickClientSecret })");
    expect(source).toContain("saveBotLink");
    expect(source).toContain("mode: botMode");
    expect(source).toContain("serverUrl: botUrl");
    expect(source).toContain("adminToken: botToken.trim() || undefined");
    expect(source).not.toContain("jeeves");
  });

  it("lights Save only when a stored field changes, and goes clean when that change is undone", async () => {
    const settings = await loadSettings();
    const draft = settingsFormFromSettings(settings);
    expect(settingsFormDirty(settings, draft)).toBe(false);
    expect(settingsFormDirty(settings, { ...draft, twitchChannel: "  ExampleChannel  " })).toBe(false);
    expect(settingsFormDirty(settings, { ...draft, twitchChannel: "#otherchannel" })).toBe(true);
    expect(settingsFormDirty(settings, { ...draft, overlayPort: "4778" })).toBe(true);
    expect(settingsFormDirty(settings, { ...draft, youtubeChannelId: "UCexamplechannel00000002" })).toBe(true);
    expect(settingsFormDirty(settings, { ...draft, feed: { ...draft.feed, modLog: !draft.feed.modLog } })).toBe(true);
    const quieter = { ...draft.chatAlert, volume: draft.chatAlert.volume === 0.2 ? 0.3 : 0.2 };
    expect(settingsFormDirty(settings, { ...draft, chatAlert: quieter })).toBe(true);
    expect(settingsFormDirty(settings, { ...draft, chatAlert: { ...draft.chatAlert, outputDeviceId: "headphones" } })).toBe(true);
    const toggled = { ...draft, feed: { ...draft.feed, emotes: { ...draft.feed.emotes, bttv: !draft.feed.emotes.bttv } } };
    expect(settingsFormDirty(settings, toggled)).toBe(true);
    expect(settingsFormDirty(settings, draft)).toBe(false);

    const dir = tempDir();
    const saved = await new SettingsStore(dir).update(settingsFormPatch({ ...draft, chatAlert: { ...draft.chatAlert, outputDeviceId: "desk-speakers" } }));
    expect(saved.chatAlert.outputDeviceId).toBe("desk-speakers");
    expect(settingsFormDirty(saved, settingsFormFromSettings(saved))).toBe(false);
    expect(settingsFormDirty(saved, { ...settingsFormFromSettings(saved), chatAlert: { ...saved.chatAlert, outputDeviceId: "" } })).toBe(true);
  });
});
