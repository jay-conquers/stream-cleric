// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { SettingsView } from "../src/renderer/components/SettingsView";
import { SettingsStore } from "../src/main/settings";
import type { BotSnapshot, SettingsPatch, StreamClericApi } from "../src/shared/api";
import { defaultChatAlert } from "../src/shared/chat-alert";
import type { KickDeskState } from "../src/shared/kick/desk-state";
import { overlayEndpoint } from "../src/shared/overlay-address";
import type { AuthState, ConnectionStatus, Settings } from "../src/shared/types";
import type { SettingsFocus } from "../src/renderer/settings-form";
import type { YoutubeDeskState } from "../src/shared/youtube/desk-state";
import { YOUTUBE_OAUTH_SCOPE } from "../src/shared/platform/youtube-scope";
import { tempDir as makeTemp } from "./helpers/tmp";

const AUTH: AuthState = { loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: true };
const STATUS: ConnectionStatus = {
  twitch: { state: "idle", detail: "" },
  youtube: { state: "idle", detail: "" },
  kick: { state: "idle", detail: "" },
  rumble: { state: "idle", detail: "" },
  overlay: overlayEndpoint(true, "127.0.0.1", 4777),
};

const CLIENT_ID = "client1234567890";
const RELAY_URL = "wss://relay.example.com/v1/events";
const GOOGLE_CLIENT = "saved.apps.googleusercontent.com";

/** Every credential input the Accounts section can fold, by element id. */
const INPUTS = [
  "settings-client-id",
  "settings-kick-client-id",
  "settings-kick-client-secret",
  "settings-kick-relay-url",
  "settings-kick-relay-secret",
  "settings-bot-url",
  "settings-bot-token",
  "settings-google-client-id",
  "settings-google-client-secret",
];

/** The compact row each one stands as once it is saved. */
const ROWS = [
  "settings-client-id",
  "settings-kick-client-id",
  "settings-kick-client-secret",
  "settings-kick-relay-url",
  "settings-kick-relay-secret",
  "settings-bot-connection",
  "settings-google-client",
];

const KICK_DESK: KickDeskState = {
  loggedIn: true,
  account: "kicker",
  userId: "1",
  clientId: "kick-client-123456",
  clientSecretSet: true,
  relaySecretSet: true,
  scopes: ["channel:write"],
  status: "Signed in as kicker.",
  loginWaiting: false,
};

/** What the main process reports as saved. Nothing here comes from a draft. */
interface Saved {
  botLink: { mode: "embedded" | "server"; serverUrl: string; tokenSet: boolean };
  google: { clientId: string; secretSet: boolean; fromEnv: boolean };
}

const NOTHING_SAVED: Saved = {
  botLink: { mode: "embedded", serverUrl: "", tokenSet: false },
  google: { clientId: "", secretSet: false, fromEnv: false },
};

const EVERYTHING_SAVED: Saved = {
  botLink: { mode: "server", serverUrl: "https://bot.example.com", tokenSet: true },
  google: { clientId: GOOGLE_CLIENT, secretSet: true, fromEnv: false },
};

function install(saved: Saved): void {
  const snapshot = {
    googleClientId: saved.google.clientId,
    googleClientSecretSet: saved.google.secretSet,
    googleClientFromEnv: saved.google.fromEnv,
    youtubeApiPoll: false,
    platforms: [],
  } as unknown as BotSnapshot;
  window.streamCleric = {
    onEvent: () => () => undefined,
    botLink: async () => saved.botLink,
    botState: async () => snapshot,
    botSaveGoogleClient: async () => snapshot,
    obsConnection: async () => null,
    // The assistant card on Integrations loads with the bridge. It is not part of this surface.
    mcpState: async () => Promise.reject(new Error("No assistant in this test.")),
    mcpAudit: async () => Promise.reject(new Error("No assistant in this test.")),
  } as unknown as StreamClericApi;
}

async function settings(patch: Record<string, unknown> = {}): Promise<Settings> {
  const store = new SettingsStore(makeTemp("cleric-settings-credentials-"));
  return store.update({
    platforms: { confirmed: true, enabled: ["twitch", "youtube", "kick"], kickAcknowledged: true },
    twitchClientId: CLIENT_ID,
    twitchChannel: "examplechannel",
    youtubeChannelId: "UCexamplechannel00000001",
    kickRelayUrl: RELAY_URL,
    overlayPort: 4777,
    chatAlert: { ...defaultChatAlert(), enabled: true },
    ...patch,
  });
}

function typeInto(input: HTMLInputElement, value: string): void {
  input.focus();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new InputEvent("input", { bubbles: true, data: value }));
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("settings credentials", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    await settle();
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  async function mount(input: {
    settings?: Settings;
    kickDesk?: KickDeskState | null;
    youtubeDesk?: YoutubeDeskState | null;
    focusTarget?: SettingsFocus | null;
    onSave?: (patch: SettingsPatch) => Promise<void>;
  } = {}): Promise<void> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await show(input);
  }

  /** Starts Settings over, as leaving and reopening it does. */
  async function restart(input: Parameters<typeof mount>[0] = {}): Promise<void> {
    await act(async () => {
      root?.unmount();
    });
    host?.remove();
    root = null;
    host = null;
    await mount(input);
  }

  /** (Re)renders Settings the way App does: the same mounted view with new props. */
  async function show(input: Parameters<typeof mount>[0] = {}): Promise<void> {
    const props = {
      settings: input.settings ?? await settings(),
      auth: AUTH,
      status: STATUS,
      version: "0.36.0",
      kickDesk: input.kickDesk ?? null,
      youtubeDesk: input.youtubeDesk ?? null,
      focusTarget: input.focusTarget ?? null,
      onSave: input.onSave ?? (async () => undefined),
      onLogin: () => undefined,
      onLogout: () => undefined,
      onOpenConsole: () => undefined,
    };
    await act(async () => {
      root?.render(createElement(SettingsView, props));
    });
    await settle();
  }

  function field(id: string): HTMLInputElement {
    const input = host?.querySelector<HTMLInputElement>(`#${id}`);
    if (!input) throw new Error(`missing ${id}`);
    return input;
  }

  function row(id: string): Element | null {
    return host?.querySelector(`[data-testid="${id}-set"]`) ?? null;
  }

  async function press(testid: string): Promise<void> {
    await act(async () => {
      host?.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`)?.click();
    });
  }

  function button(label: string): HTMLButtonElement | undefined {
    return [...(host?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((item) => item.textContent === label);
  }

  it("stands every saved credential as a Set row instead of its input", async () => {
    install(EVERYTHING_SAVED);
    await mount({ kickDesk: KICK_DESK });

    for (const id of ROWS) expect(row(id), id).not.toBeNull();
    for (const id of INPUTS) expect(host?.querySelector(`#${id}`), id).toBeNull();
    for (const id of ROWS) expect(host?.querySelector(`[data-testid="${id}-show"]`), id).not.toBeNull();

    // The connect controls and the Save buttons keep their place. Kick is signed in, so it offers Log out.
    expect(host?.querySelector("#settings-bot-mode")).not.toBeNull();
    expect(host?.querySelector("#settings-twitch-channel")).not.toBeNull();
    for (const label of ["Log in to Twitch", "Log out of Kick", "Connect YouTube channel account", "Connect Twitch bot account"]) {
      expect(host?.querySelector(`[aria-label="${label}"]`), label).not.toBeNull();
    }
    expect(host?.textContent).toContain("Connected as kicker.");
    // The Kick app and relay secret Save buttons stay in place; the bot and Google Save buttons fold with their units.
    for (const label of ["Save Kick app", "Save relay secret"]) {
      expect(button(label), label).toBeDefined();
    }
    for (const label of ["Save bot connection", "Save Google client"]) {
      expect(button(label), label).toBeUndefined();
    }
    expect(host?.querySelector('[data-testid="youtube-google-client"] > details')).not.toBeNull();
  });

  it("keeps every credential inline while nothing is saved", async () => {
    install(NOTHING_SAVED);
    await mount({ settings: await settings({ twitchClientId: "", kickRelayUrl: "" }) });

    for (const id of INPUTS) expect(host?.querySelector(`#${id}`), id).not.toBeNull();
    for (const id of ROWS) expect(row(id), id).toBeNull();
    expect(host?.textContent).not.toContain("Show / change");
    expect(host?.textContent).not.toContain("Set ✓");
  });

  it("keeps a unit inline until every part of it is saved", async () => {
    install({ ...EVERYTHING_SAVED, google: { clientId: "", secretSet: false, fromEnv: true } });
    await mount({
      kickDesk: { ...KICK_DESK, clientSecretSet: false, relaySecretSet: false },
    });

    // Kick: a saved client ID folds; without a secret stored the secret fields stay inline.
    expect(row("settings-kick-client-id")).not.toBeNull();
    expect(field("settings-kick-client-secret")).not.toBeNull();
    expect(field("settings-kick-relay-secret")).not.toBeNull();
    expect(row("settings-kick-client-secret")).toBeNull();
    expect(row("settings-kick-relay-secret")).toBeNull();

    // Google: the environment supplies the client ID, but with no secret stored the unit stays open.
    expect(field("settings-google-client-id")).not.toBeNull();
    expect(row("settings-google-client")).toBeNull();

    // The bot link needs both the server URL and the token. Mode stays outside the unit either way.
    install({ ...EVERYTHING_SAVED, botLink: { mode: "server", serverUrl: "https://bot.example.com", tokenSet: false } });
    await restart({ kickDesk: KICK_DESK });
    expect(field("settings-bot-url")).not.toBeNull();
    expect(field("settings-bot-token")).not.toBeNull();
    expect(row("settings-bot-connection")).toBeNull();
    expect(button("Save bot connection")).toBeDefined();
    expect(host?.querySelector("#settings-bot-mode")).not.toBeNull();
  });

  it("reveals a saved input with its saved value on Show / change, and folds it again on Hide", async () => {
    install(EVERYTHING_SAVED);
    await mount({ kickDesk: KICK_DESK });

    await press("settings-client-id-show");
    expect(row("settings-client-id")).toBeNull();
    expect(field("settings-client-id").value).toBe(CLIENT_ID);
    expect(host?.querySelector('[data-testid="settings-client-id-hide"]')).not.toBeNull();

    // Typing changes only the draft; nothing folds or opens until a value is saved.
    await act(async () => {
      typeInto(field("settings-client-id"), "client0987654321");
    });
    expect(field("settings-client-id").value).toBe("client0987654321");

    await press("settings-client-id-hide");
    expect(host?.querySelector("#settings-client-id")).toBeNull();
    expect(row("settings-client-id")).not.toBeNull();
  });

  it("returns a field to its row once a new value is saved", async () => {
    install(EVERYTHING_SAVED);
    await mount();
    await press("settings-client-id-show");
    await act(async () => {
      typeInto(field("settings-client-id"), "client0987654321");
    });
    expect(field("settings-client-id")).not.toBeNull();

    // The save lands and App re-renders Settings with the stored value.
    await show({ settings: await settings({ twitchClientId: "client0987654321" }) });
    expect(host?.querySelector("#settings-client-id")).toBeNull();
    expect(row("settings-client-id")).not.toBeNull();

    // Saving an empty value leaves nothing saved, so the input stands inline again with no Hide.
    await press("settings-client-id-show");
    await act(async () => {
      typeInto(field("settings-client-id"), "");
    });
    await show({ settings: await settings({ twitchClientId: "" }) });
    expect(field("settings-client-id")).not.toBeNull();
    expect(row("settings-client-id")).toBeNull();
    expect(host?.querySelector('[data-testid="settings-client-id-hide"]')).toBeNull();
  });

  it("opens the Google client for a focus target that names its client ID, and focuses the input", async () => {
    install(EVERYTHING_SAVED);
    await mount({ kickDesk: KICK_DESK, focusTarget: { section: "platforms", elementId: "settings-google-client-id", token: 7 } });

    expect(row("settings-google-client")).toBeNull();
    expect(field("settings-google-client-id").value).toBe(GOOGLE_CLIENT);
    expect(field("settings-google-client-secret")).not.toBeNull();
    expect(button("Save Google client")).toBeDefined();
    expect(document.activeElement?.id).toBe("settings-google-client-id");

    // A focus target for a different field leaves the Google client folded.
    await show({ kickDesk: KICK_DESK, focusTarget: { section: "platforms", elementId: "settings-obs-host", token: 8 } });
    expect(row("settings-google-client")).not.toBeNull();
    expect(host?.querySelector("#settings-google-client-id")).toBeNull();
  });

  it("opens a folded relay address for the Kick card's Open the relay address button", async () => {
    install(EVERYTHING_SAVED);
    await mount({ kickDesk: KICK_DESK });
    expect(row("settings-kick-relay-url")).not.toBeNull();

    await press("open-tips-relay");
    await settle();
    expect(row("settings-kick-relay-url")).toBeNull();
    expect(field("settings-kick-relay-url").value).toBe(RELAY_URL);
    expect(document.activeElement?.id).toBe("settings-kick-relay-url");
  });

  it("lets a deep link from App take over from the focus asked for inside Settings", async () => {
    install(EVERYTHING_SAVED);
    await mount({ kickDesk: KICK_DESK });
    await press("open-tips-relay");
    await settle();
    expect(field("settings-kick-relay-url")).not.toBeNull();

    await show({ kickDesk: KICK_DESK, focusTarget: { section: "platforms", elementId: "settings-google-client-id", token: 11 } });
    expect(field("settings-google-client-id")).not.toBeNull();
    expect(host?.querySelector("#settings-kick-relay-url")).toBeNull();
    expect(row("settings-kick-relay-url")).not.toBeNull();
  });

  it("keeps a field with a validation error open, with the error visible", async () => {
    install(EVERYTHING_SAVED);
    await mount({
      onSave: async () => {
        throw new Error("That client ID does not look like a Twitch client ID.");
      },
    });
    await press("settings-client-id-show");
    await act(async () => {
      typeInto(field("settings-client-id"), "not a client id");
      field("settings-client-id").blur();
    });
    await settle();

    const message = "That client ID does not look like a Twitch client ID.";
    expect(host?.textContent).toContain(message);
    expect(field("settings-client-id")).not.toBeNull();
    expect(row("settings-client-id")).toBeNull();
    expect(host?.querySelector('[data-testid="settings-client-id-hide"]')).toBeNull();
  });

  it("counts the Google client as set only once a client and a secret are saved", async () => {
    install(NOTHING_SAVED);
    await mount();
    expect(field("settings-google-client-id")).not.toBeNull();

    await act(async () => {
      typeInto(field("settings-google-client-id"), "new.apps.googleusercontent.com");
      typeInto(field("settings-google-client-secret"), "secret");
    });
    await act(async () => {
      button("Save Google client")?.click();
    });
    await settle();
    expect(row("settings-google-client")).not.toBeNull();
    expect(host?.querySelector("#settings-google-client-id")).toBeNull();

    // A secret saved without a client ID leaves the unit unset, so it stays inline.
    await restart();
    await act(async () => {
      typeInto(field("settings-google-client-secret"), "secret");
      button("Save Google client")?.click();
    });
    await settle();
    expect(field("settings-google-client-id")).not.toBeNull();
    expect(row("settings-google-client")).toBeNull();
  });

  // #433 Batch 2: the Allow uploads prompt starts the desk's upload-purpose login.
  it("starts the upload login only when Allow uploads is pressed, and opens the approval page", async () => {
    const started: string[] = [];
    const opened: string[] = [];
    install(EVERYTHING_SAVED);
    window.streamCleric = {
      ...(window.streamCleric as StreamClericApi),
      youtubeAllowUploads: async () => {
        started.push("allow-uploads");
        return {
          connected: true,
          account: "examplechannel",
          channelId: "UCexamplechannel00000001",
          scopes: [YOUTUBE_OAUTH_SCOPE],
          status: "Waiting for Google to approve YouTube.",
          login: { verificationUri: "https://accounts.google.com/o/oauth2/v2/auth?state=test", expiresAt: 1 },
          purpose: "upload",
          reconnect: null,
        } satisfies YoutubeDeskState;
      },
      openExternal: async (url: string) => {
        opened.push(url);
      },
    } as StreamClericApi;

    await mount({
      youtubeDesk: {
        connected: true,
        account: "examplechannel",
        channelId: "UCexamplechannel00000001",
        scopes: [YOUTUBE_OAUTH_SCOPE],
        status: "Signed in as examplechannel.",
        login: null,
        purpose: null,
        reconnect: null,
      },
    });

    const allow = host?.querySelector<HTMLButtonElement>('[data-testid="youtube-uploads-allow"]');
    expect(allow?.textContent).toBe("Allow uploads");
    // The button is the explicit action: mounting and every other control leave the login alone.
    expect(started).toEqual([]);

    await press("youtube-uploads-allow");
    await settle();
    expect(started).toEqual(["allow-uploads"]);
    expect(opened).toEqual(["https://accounts.google.com/o/oauth2/v2/auth?state=test"]);
  });

  it("shows the quiet line once the connected login can upload", async () => {
    install(EVERYTHING_SAVED);
    await mount({
      youtubeDesk: {
        connected: true,
        account: "examplechannel",
        channelId: "UCexamplechannel00000001",
        scopes: [YOUTUBE_OAUTH_SCOPE, "https://www.googleapis.com/auth/youtube.upload"],
        status: "Signed in as examplechannel.",
        login: null,
        purpose: null,
        reconnect: null,
      },
    });
    expect(host?.querySelector('[data-testid="youtube-uploads-allowed"]')?.textContent).toBe("YouTube uploads allowed for Highlights publishing.");
    expect(host?.querySelector('[data-testid="youtube-uploads-allow"]')).toBeNull();
  });
});
