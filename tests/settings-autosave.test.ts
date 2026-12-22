// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { SettingsView } from "../src/renderer/components/SettingsView";
import { SettingsStore } from "../src/main/settings";
import type { SettingsPatch } from "../src/shared/api";
import type { StreamClericApi } from "../src/shared/api";
import { defaultChatAlert } from "../src/shared/chat-alert";
import { overlayEndpoint } from "../src/shared/overlay-address";
import type { AuthState, ConnectionStatus, Settings } from "../src/shared/types";
import { tempDir as makeTemp } from "./helpers/tmp";

const AUTH: AuthState = { loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: true };
const STATUS: ConnectionStatus = {
  twitch: { state: "idle", detail: "" },
  youtube: { state: "idle", detail: "" },
  kick: { state: "idle", detail: "" },
  rumble: { state: "idle", detail: "" },
  overlay: overlayEndpoint(true, "127.0.0.1", 4777),
};

async function settings(): Promise<Settings> {
  const store = new SettingsStore(makeTemp("cleric-settings-autosave-"));
  return store.update({
    platforms: { confirmed: true, enabled: ["twitch", "youtube", "kick"], kickAcknowledged: true },
    twitchClientId: "client1234567890",
    twitchChannel: "examplechannel",
    youtubeChannelId: "UCexamplechannel00000001",
    kickRelayUrl: "wss://relay.example.com/v1/events",
    overlayPort: 4777,
    chatAlert: { ...defaultChatAlert(), enabled: true },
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

describe("settings autosave", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  const saved: SettingsPatch[] = [];

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    await settle();
    host?.remove();
    root = null;
    host = null;
    saved.length = 0;
    delete window.streamCleric;
  });

  async function mount(onSave: (patch: SettingsPatch) => Promise<void> = async (patch) => {
    saved.push(patch);
  }): Promise<Settings> {
    const initial = await settings();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(SettingsView, {
        settings: initial,
        auth: AUTH,
        status: STATUS,
        version: "0.21.0",
        onSave,
        onLogin: () => undefined,
        onLogout: () => undefined,
        onOpenConsole: () => undefined,
      }));
    });
    return initial;
  }

  function field(id: string): HTMLInputElement {
    const input = host?.querySelector<HTMLInputElement>(`#${id}`);
    if (!input) throw new Error(`missing ${id}`);
    return input;
  }

  /** A credential this fixture has saved stands as a Set row until Show / change brings its input back. */
  async function reveal(id: string): Promise<void> {
    await act(async () => {
      host?.querySelector<HTMLButtonElement>(`[data-testid="${id}-show"]`)?.click();
    });
  }

  it("saves the form fields when the field blurs, on Enter, on a click elsewhere, and on a section change", async () => {
    await mount();
    // The Twitch client ID and the relay address are saved in this fixture, so both start folded.
    await reveal("settings-client-id");
    await reveal("settings-kick-relay-url");
    await act(async () => {
      typeInto(field("settings-client-id"), "client0987654321");
      typeInto(field("settings-twitch-channel"), "otherchannel");
      typeInto(field("settings-youtube-channel"), "UCotherchannel000000001");
      typeInto(field("settings-kick-relay-url"), "wss://relay.example.com/v2/events");
      typeInto(field("settings-alert-cooldown"), "3");
      field("settings-alert-cooldown").blur();
    });
    await settle();
    const patch = saved.at(-1);
    expect(patch?.twitchClientId).toBe("client0987654321");
    expect(patch?.twitchChannel).toBe("otherchannel");
    expect(patch?.youtubeChannelId).toBe("UCotherchannel000000001");
    expect(patch?.kickRelayUrl).toBe("wss://relay.example.com/v2/events");
    expect(patch?.overlayPort).toBe(4777);
    expect(patch?.chatAlert?.volume).toBeCloseTo(0.7);
    expect(patch?.chatAlert?.cooldownMs).toBe(3000);

    saved.length = 0;
    await act(async () => {
      typeInto(field("settings-twitch-channel"), "entertab");
      field("settings-twitch-channel").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await settle();
    expect(saved.at(-1)?.twitchChannel).toBe("entertab");

    saved.length = 0;
    field("settings-twitch-channel").focus();
    await act(async () => {
      typeInto(field("settings-twitch-channel"), "clickedaway");
      host?.querySelector("h2")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    await settle();
    expect(saved.at(-1)?.twitchChannel).toBe("clickedaway");

    saved.length = 0;
    field("settings-twitch-channel").focus();
    await act(async () => {
      typeInto(field("settings-twitch-channel"), "looksection");
      [...(host?.querySelectorAll("a") ?? [])].find((link) => link.textContent === "App")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle();
    expect(saved.at(-1)?.twitchChannel).toBe("looksection");
  });

  it("saves a switch as soon as it changes", async () => {
    await mount();
    await act(async () => {
      host?.querySelector<HTMLInputElement>("#settings-emote-extra")?.click();
    });
    await settle();
    expect(saved.at(-1)?.feed?.emotes).toMatchObject({ bttv: false, ffz: false, seventv: false });
  });

  it("saves a focused field when Settings unmounts", async () => {
    await mount();
    await act(async () => {
      typeInto(field("settings-twitch-channel"), "leftsettings");
    });
    expect(saved).toEqual([]);
    await act(async () => {
      root?.unmount();
    });
    root = null;
    await settle();
    expect(saved.at(-1)?.twitchChannel).toBe("leftsettings");
  });

  it("queues the focused field before the window closes", async () => {
    const flushed: SettingsPatch[] = [];
    await mount();
    await act(async () => {
      typeInto(field("settings-twitch-channel"), "closedwindow");
      window.streamCleric = {
        flushSettings: (patch) => {
          flushed.push(patch);
        },
      } as StreamClericApi;
      window.dispatchEvent(new Event("beforeunload"));
    });
    expect(flushed.at(-1)?.twitchChannel).toBe("closedwindow");
    expect(saved).toEqual([]);
  });

  it("keeps the Twitch steps open while a client ID is only typed, and lets a saved one be opened again", async () => {
    const empty = await new SettingsStore(makeTemp("cleric-settings-recipe-")).update({
      platforms: { confirmed: true, enabled: ["twitch"], kickAcknowledged: true },
      twitchClientId: "",
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(SettingsView, {
        settings: empty,
        auth: AUTH,
        status: STATUS,
        version: "0.32.0",
        onSave: async () => undefined,
        onLogin: () => undefined,
        onLogout: () => undefined,
        onOpenConsole: () => undefined,
      }));
    });
    const recipe = () => host?.querySelector<HTMLDetailsElement>('[data-testid="twitch-app-recipe"]');
    expect(recipe()?.open).toBe(true);
    await act(async () => {
      typeInto(field("settings-client-id"), "c");
    });
    expect(recipe()?.open).toBe(true);

    await act(async () => root?.unmount());
    const savedId = await new SettingsStore(makeTemp("cleric-settings-recipe-saved-")).update({
      platforms: { confirmed: true, enabled: ["twitch"], kickAcknowledged: true },
      twitchClientId: "client1234567890",
    });
    root = createRoot(host!);
    await act(async () => {
      root?.render(createElement(SettingsView, {
        settings: savedId,
        auth: AUTH,
        status: STATUS,
        version: "0.32.0",
        onSave: async () => undefined,
        onLogin: () => undefined,
        onLogout: () => undefined,
        onOpenConsole: () => undefined,
      }));
    });
    expect(recipe()?.open).toBe(false);
    await act(async () => {
      recipe()?.querySelector("summary")?.click();
    });
    expect(recipe()?.open).toBe(true);
  });

  it("keeps a save error on screen", async () => {
    await mount(async () => {
      throw new Error("Could not save settings.");
    });
    await act(async () => {
      typeInto(field("settings-twitch-channel"), "broken");
      field("settings-twitch-channel").blur();
    });
    await settle();
    expect(host?.querySelector(".form-error")?.textContent).toBe("Could not save settings.");
    expect(host?.querySelector('[data-testid="settings-save"]')).toBeNull();
  });
});
