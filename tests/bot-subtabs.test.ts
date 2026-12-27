// @vitest-environment happy-dom
import { act, useState } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import fs from "node:fs";
import { createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/renderer/App";
import { AskView } from "../src/renderer/components/AskView";
import { BotView, IDLE_BOT } from "../src/renderer/components/BotView";
import { SafetyRail } from "../src/renderer/components/SafetyRail";
import { commandAudienceLabel } from "../src/renderer/components/bot-editors";
import { Composer } from "../src/renderer/components/Composer";
import { TtsView, EMPTY_TTS_PANEL } from "../src/renderer/components/TtsView";
import type { StreamClericApi } from "../src/shared/api";
import { newAskProfile, type AskProfile } from "../src/shared/ask-ai";
import type { AskProfileView, AskScreen } from "../src/shared/ask-desk";
import type { SharedBlockedWords } from "../src/shared/blocked-words";
import { defaultChatOverlayFile } from "../src/shared/chat-overlay";
import { botAnchorFrom } from "../src/shared/desk-tabs";
import { overlayEndpoint } from "../src/shared/overlay-address";
import { defaultOptionalNotices } from "../src/shared/optional-counts";
import { twitchLink, youtubeLink } from "../src/shared/send-targets";
import type { ActionsScreen, BotSnapshot } from "../src/shared/api";
import { emptyRule, emptyStep, type EditorRule } from "../src/shared/actions-form";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import type { TtsPanel } from "../src/shared/tts";
import { emptyTwitchPinState } from "../src/shared/twitch-pins";
import type { AppSnapshot, Settings } from "../src/shared/types";

/**
 * Bot is a tabbed workspace: Commands, Shoutouts, Timers, Moderation, and
 * Import / Export, under the same header. Every panel stays mounted; only the
 * selected one is visible. A link that still names one of the old panes
 * (commands, automation, moderation) lands on the tab that holds its section.
 */

const SHARED: SharedBlockedWords = {
  words: [
    { word: "slur", action: "ban", timeoutSec: 60 },
    { word: "nope", action: "delete", timeoutSec: 60 },
  ],
  bot: true,
  speech: false,
  ask: true,
  migrated: true,
};

const MODERATION_PANELS = [
  'data-testid="shield-mode"',
  'data-testid="chat-settings"',
  'data-testid="blocked-terms"',
  'data-testid="unban-queue"',
  'data-testid="bot-log"',
  'data-testid="bot-filters"',
];

/** The page's markup on one render. Twitch is on, so every section it gates is there. */
function bot(props: Partial<ComponentProps<typeof BotView>> = {}): string {
  return renderToStaticMarkup(createElement(BotView, {
    enabledIds: ["twitch"],
    onOpenEvents: () => undefined,
    ...props,
  }));
}

/** The markup with the characters React escapes turned back into text. */
function plain(html: string): string {
  return html.replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
}

/** Where a marker first appears in the markup. The marker has to be there. */
function place(html: string, marker: string): number {
  const at = html.indexOf(marker);
  expect(at, marker).toBeGreaterThan(-1);
  return at;
}

/** A mounted tab panel, by the tab id it holds. */
function panel(page: HTMLElement, id: string): HTMLElement {
  const node = page.querySelector<HTMLElement>(`[data-testid="bot-tab-panel-${id}"]`);
  expect(node, id).not.toBeNull();
  return node!;
}

/** True when `id` is the tab button that is on. */
function tabOn(page: HTMLElement, id: string): boolean {
  return page.querySelector(`[data-testid="bot-tab-${id}"]`)?.classList.contains("on") === true;
}

/** Set a controlled input or textarea the way a person typing would. */
function setControl(element: HTMLInputElement | HTMLTextAreaElement | null, value: string): void {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
  element?.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("the Bot page", () => {
  it("is tabbed: Commands first, every panel mounted, and the shortcut strip gone", () => {
    const html = bot();
    // The tab row is there in the Voice page's shape, with its five tabs in order.
    expect(html).toContain('data-testid="bot-tabs"');
    expect(html).toContain('class="bot-sub"');
    expect(html).toContain('data-testid="bot-tab-commands"');
    expect(html).toContain('data-testid="bot-tab-shoutouts"');
    expect(html).toContain('data-testid="bot-tab-timers"');
    expect(html).toContain('data-testid="bot-tab-moderation"');
    expect(html).toContain('data-testid="bot-tab-import-export"');
    expect(html).not.toContain("bot-pane-");
    // The "Other chat commands" strip and its four jumps are gone.
    expect(html).not.toContain('data-testid="other-chat-commands"');
    expect(html).not.toContain('data-testid="jump-shoutout"');
    expect(html).not.toContain('data-testid="jump-tts"');
    expect(html).not.toContain('data-testid="jump-ask"');
    expect(html).not.toContain('data-testid="jump-actions"');
    expect(html).not.toContain("Other chat commands");
    // The connection header and the mode line are as they were. The mod portal
    // is in the header bar now.
    expect(html).toContain('data-testid="bot-connection"');
    expect(html).toContain("Not connected. The bot is on this computer.");
    expect(html).toContain('data-testid="bot-status"');
    expect(html).toContain('data-testid="bot-mod-portal"');
    expect(html).toContain("Open mod portal");
    expect(html).not.toContain("<summary>Connection</summary>");
    expect(html).not.toContain('data-testid="bot-open-accounts"');
    expect(html).not.toContain("Post as me");
    // Commands holds the command card and the hooks; quotes is its own sub-view.
    expect(html).toContain('data-testid="bot-commands"');
    expect(html).toContain('data-testid="add-command"');
    expect(html).toContain("Chat hooks");
    expect(html).toContain('data-testid="bot-command-view-quotes"');
    expect(html).not.toContain('data-testid="bot-quotes"');
    // Every panel is mounted; only Commands is visible.
    expect(html).not.toMatch(/data-testid="bot-tab-panel-commands"[^>]*hidden/);
    for (const id of ["shoutouts", "timers", "moderation", "import-export"]) {
      expect(html).toMatch(new RegExp(`data-testid="bot-tab-panel-${id}"[^>]*hidden`));
    }
    // The moved sections are all still on the page, with everything they had.
    expect(html).toContain('data-testid="shoutouts"');
    expect(html).toContain('data-bot-anchor="shoutouts"');
    expect(html).toContain('data-testid="shoutout-player"');
    expect(html).toContain('data-testid="shoutout-open-overlay"');
    expect(html).toContain("Level clip loudness");
    expect(html).toContain('data-testid="thank-viewers-link"');
    expect(html).toContain("Open Events → Alerts");
    expect(html).toContain("A hidden notice still does not get a thank-you.");
    expect(html).not.toContain("Lines you already saved were copied there.");
    expect(html).toContain("Chat timers");
    expect(html).toContain("New timer");
    expect(html).toContain('data-testid="bot-download-config"');
    expect(html).toContain('data-testid="bot-download-config-warning"');
    expect(plain(html)).toContain("chat-hook signing secrets and full webhook URLs");
    expect(plain(html)).toContain("Treat it like a password");
    expect(plain(html)).toContain("no passwords or tokens");
    // Panels follow the tab order.
    const commandsPanel = place(html, 'data-testid="bot-tab-panel-commands"');
    const shoutoutsPanel = place(html, 'data-testid="bot-tab-panel-shoutouts"');
    const timersPanel = place(html, 'data-testid="bot-tab-panel-timers"');
    const moderationPanel = place(html, 'data-testid="bot-tab-panel-moderation"');
    const importPanel = place(html, 'data-testid="bot-tab-panel-import-export"');
    expect(commandsPanel).toBeLessThan(shoutoutsPanel);
    expect(shoutoutsPanel).toBeLessThan(timersPanel);
    expect(timersPanel).toBeLessThan(moderationPanel);
    expect(moderationPanel).toBeLessThan(importPanel);
    // Each tab's sections keep their relative order.
    expect(place(html, 'data-testid="bot-commands"')).toBeLessThan(place(html, "Chat hooks"));
    expect(place(html, "Chat timers")).toBeLessThan(place(html, 'data-testid="thank-viewers-link"'));
    expect(timersPanel).toBeLessThan(place(html, 'data-testid="thank-viewers-link"'));
    expect(place(html, 'data-testid="bot-filters"')).toBeGreaterThan(moderationPanel);
    expect(place(html, 'data-testid="bot-download-config"')).toBeGreaterThan(importPanel);
  });

  it("puts one purpose line at the top of each tab panel", () => {
    const html = bot();
    const shown = plain(html);
    const purposes: Record<string, string> = {
      commands: "Commands the bot answers in chat — yours, the built-ins, hooks, and quotes.",
      shoutouts: "Shout out another streamer with !so and play a clip from their channel.",
      timers: "Messages the bot posts on a timer while you stream. These are chat timers — sound timers live in Alerts & Rewards.",
      moderation: "Keep chat clean: word filters, link and caps rules, shield mode, and the mod log.",
      "import-export": "Bring your setup from another bot, or take yours with you in one file.",
    };
    for (const [id, text] of Object.entries(purposes)) {
      expect(html).toMatch(new RegExp(`class="form-note" data-testid="bot-tab-purpose-${id}"`));
      expect(shown).toContain(text);
      expect(place(html, `data-testid="bot-tab-purpose-${id}"`)).toBeGreaterThan(place(html, `data-testid="bot-tab-panel-${id}"`));
    }
    // The purpose line is the first thing in its panel, before its first card.
    expect(place(html, 'data-testid="bot-tab-purpose-commands"')).toBeLessThan(place(html, 'data-testid="bot-commands"'));
    expect(place(html, 'data-testid="bot-tab-purpose-shoutouts"')).toBeLessThan(place(html, 'data-testid="shoutouts"'));
    expect(place(html, 'data-testid="bot-tab-purpose-timers"')).toBeLessThan(place(html, "Chat timers"));
    expect(place(html, 'data-testid="bot-tab-purpose-moderation"')).toBeLessThan(place(html, 'data-testid="bot-filters"'));
    expect(place(html, 'data-testid="bot-tab-purpose-import-export"')).toBeLessThan(place(html, 'data-testid="bot-download-config"'));
  });

  it("puts a fuller native tooltip on each panel's first heading", () => {
    const shown = plain(bot());
    expect(shown).toContain('title="Your commands, the built-in commands, chat hooks, and the quote library."');
    expect(shown).toContain('title="The !so line, who can use it, and the clip that plays on the overlay."');
    expect(shown).toContain('title="Messages the bot posts on an interval while you stream. Sound timers are on Alerts & Rewards."');
    expect(shown).toContain('title="Download the bot\'s saved configuration as one JSON file."');
  });

  it("shows each tab's empty state while the bot's first answer is still on its way", () => {
    // The first render is IDLE_BOT: no snapshot has arrived yet.
    const html = bot();
    expect(html).toContain("Starting the bot…");
    expect(html).toContain("No commands yet.");
    expect(html).not.toContain("No quotes yet.");
    expect(html).toContain('data-testid="bot-command-view-quotes"');
    expect(html).toContain("No hooks yet.");
    expect(html).toContain("Shoutout line");
    expect(html).toContain("New timer");
  });

  it("replaces the pointer with the full moderation tools, and leaves the pointer card out", () => {
    const html = bot();
    // The pointer card is gone.
    expect(html).not.toContain('data-testid="bot-moderation-moved"');
    expect(html).not.toContain('data-testid="bot-open-safety"');
    expect(html).not.toContain("Moderation moved.");
    expect(html).not.toContain("Open Safety");
    // The moderation tools are back, in their own tab after Timers.
    expect(place(html, 'data-testid="bot-tab-panel-timers"')).toBeLessThan(place(html, 'data-testid="bot-filters"'));
    for (const marker of MODERATION_PANELS) expect(html).toContain(marker);
    // The unified Activity view replaces the old separate Bot activity card in
    // this tab: one list over the bot log, the platform mod log, and changes.
    expect(html).not.toContain('data-testid="bot-activity"');
    expect(html).toContain('data-testid="bot-log-filters"');
    // The shared-settings note sits under the purpose line.
    expect(html).toContain('data-testid="bot-moderation-shared-note"');
    expect(html).toContain("These are the same settings as Chat → Safety.");
    expect(place(html, 'data-testid="bot-tab-purpose-moderation"')).toBeLessThan(place(html, 'data-testid="bot-moderation-shared-note"'));
  });

  it("routes the old YouTube bot link to Settings", () => {
    const composer = renderToStaticMarkup(createElement(Composer, {
      channel: "examplechannel",
      targets: { twitch: true, youtube: true },
      shown: { twitch: true, youtube: true },
      onTargets: () => undefined,
      twitch: twitchLink({ state: "connected" }, true),
      youtube: youtubeLink({ state: "idle", canSend: false }),
      canSendYoutube: false,
      youtubeAccount: null,
      sendGap: "account",
      onOpenSettings: () => undefined,
      onSend: async () => undefined,
    }));
    expect(composer).toContain('data-testid="composer-youtube-accounts"');
    expect(composer).toContain("Connect YouTube");
    const app = fs.readFileSync("src/renderer/App.tsx", "utf8");
    expect(app).not.toContain('onOpenBot={() => setView("bot")}');
    expect(app).toContain('openSettingsField("platforms", "settings-youtube-channel")');
  });
});

describe("a link that still names one of the old panes", () => {
  it("lands on the part of the page that pane held", () => {
    // Commands is the top of the page, or the section the link names.
    expect(botAnchorFrom("commands")).toBeNull();
    expect(botAnchorFrom("commands", null)).toBeNull();
    expect(botAnchorFrom("commands", undefined)).toBeNull();
    expect(botAnchorFrom("commands", "shoutouts")).toBe("shoutouts");
    // Automation is the section the link names, or the start of its sections.
    expect(botAnchorFrom("automation", "shoutouts")).toBe("shoutouts");
    expect(botAnchorFrom("automation", null)).toBe("automation");
    expect(botAnchorFrom("automation")).toBe("automation");
    expect(botAnchorFrom("automation", "")).toBe("automation");
    // Moderation is the page's pointer. The filters an old link may still name are on the Safety rail, not here.
    expect(botAnchorFrom("moderation")).toBe("moderation");
    expect(botAnchorFrom("moderation", "filters")).toBe("moderation");
    expect(botAnchorFrom("moderation", null)).toBe("moderation");
    // A name that was never a pane is no anchor: the page opens from the top.
    expect(botAnchorFrom("nonsense")).toBeNull();
    expect(botAnchorFrom("nonsense", "shoutouts")).toBeNull();
    expect(botAnchorFrom("")).toBeNull();
  });

  it("names sections the page has, in the tab that holds them", () => {
    const html = bot();
    expect(html).toMatch(/data-testid="bot-filters"[^>]*data-bot-anchor="filters"/);
    // With Twitch on, the automation sections start in the Shoutouts tab, so a
    // link to Automation has a group to land on there.
    const group = html.match(/<div class="bot-group" data-bot-anchor="automation">/);
    expect(group).not.toBeNull();
    const shoutoutsPanel = place(html, 'data-testid="bot-tab-panel-shoutouts"');
    expect(shoutoutsPanel).toBeLessThan(place(html, 'data-bot-anchor="automation"'));
    expect(place(html, 'data-bot-anchor="automation"')).toBeLessThan(place(html, 'data-testid="shoutouts"'));
    expect(place(html, 'data-testid="shoutouts"')).toBeLessThan(place(html, 'data-testid="bot-tab-panel-timers"'));
  });

  it("is what App's openBot still takes, with no pane state or pane prop left", () => {
    const app = fs.readFileSync("src/renderer/App.tsx", "utf8");
    expect(app).toMatch(
      /function openBot\(pane: BotPane, anchor\?: string\): void \{\s*allowAskLeave\(\(\) => \{\s*setBotAnchor\(botAnchorFrom\(pane, anchor\)\);\s*setView\("bot"\);\s*\}\);\s*\}/,
    );
    expect(app).toContain("anchor={botAnchor}");
    expect(app).toContain("onAnchorHandled={clearBotAnchor}");
    expect(app).not.toContain("onPane=");
    expect(app).not.toContain("onOpenSpeech");
    expect(app).not.toContain("onOpenAsk");
    expect(app).not.toContain("openSpeechAudience");
    expect(app).not.toContain("botPane");
    // The pointer card is gone, so Bot takes no onOpenSafety prop any more.
    expect(app).not.toContain("onOpenSafety={() => openSafety()}");
    expect(app).not.toContain('openBot("moderation"');
    // The pane list is gone; the tab row uses the shared sub-navigation.
    const tabs = fs.readFileSync("src/shared/desk-tabs.ts", "utf8");
    expect(tabs).not.toContain("BOT_PANES");
    const view = fs.readFileSync("src/renderer/components/BotView.tsx", "utf8");
    expect(view).not.toContain("BOT_PANES");
    expect(view).not.toContain("openPane");
    expect(view).toContain("SubNav");
  });
});

describe("a link to a section of the Bot page", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  let scrollIntoView: ReturnType<typeof vi.fn> | null = null;

  beforeEach(() => {
    // happy-dom does not scroll. Record what each section is asked to do instead.
    scrollIntoView = vi.fn();
    (HTMLElement.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = scrollIntoView;
  });

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  /** The page under a host that does what App does with an anchor: it holds the anchor until the page has put it in view. */
  async function mount(
    anchor: string | null,
    enabledIds: readonly string[] = ["twitch"],
  ): Promise<{ page: HTMLDivElement; link: (next: string | null) => void; handled: () => number }> {
    let handled = 0;
    let link: (next: string | null) => void = () => undefined;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(function AnchorHarness() {
        const [current, setCurrent] = useState<string | null>(anchor);
        link = setCurrent;
        return createElement(BotView, {
          enabledIds,
          anchor: current,
          onAnchorHandled: () => {
            handled += 1;
            setCurrent(null);
          },
        });
      }));
    });
    return { page: host, link, handled: () => handled };
  }

  it("selects the tab a cold link names, scrolls to its section, then hands the anchor back", async () => {
    // Bot was just switched to, so the page mounted with this anchor: every section is there on its first render.
    const { page, link, handled } = await mount("shoutouts");
    const shoutouts = page.querySelector('[data-testid="shoutouts"]');
    expect(shoutouts).not.toBeNull();
    expect(tabOn(page, "shoutouts")).toBe(true);
    expect(panel(page, "shoutouts").hidden).toBe(false);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "start" });
    expect(scrollIntoView!.mock.instances[0]).toBe(shoutouts);
    expect(handled()).toBe(1);

    // An old link to Moderation selects that tab and lands on the filters editor.
    const filters = page.querySelector('[data-testid="bot-filters"]');
    expect(filters).not.toBeNull();
    await act(async () => {
      link("filters");
    });
    expect(tabOn(page, "moderation")).toBe(true);
    expect(panel(page, "moderation").hidden).toBe(false);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(scrollIntoView!.mock.instances[1]).toBe(filters);
    expect(handled()).toBe(2);

    // An old link to Automation with no section named selects Shoutouts while
    // that tab is shown, and lands where its sections start.
    const group = page.querySelector('[data-bot-anchor="automation"]');
    expect(group).not.toBeNull();
    await act(async () => {
      link("automation");
    });
    expect(tabOn(page, "shoutouts")).toBe(true);
    expect(panel(page, "shoutouts").hidden).toBe(false);
    expect(scrollIntoView).toHaveBeenCalledTimes(3);
    expect(scrollIntoView!.mock.instances[2]).toBe(group);
    expect(handled()).toBe(3);

    // Handing the anchor back is what lets the same link fire again.
    await act(async () => {
      link("shoutouts");
    });
    expect(tabOn(page, "shoutouts")).toBe(true);
    expect(scrollIntoView).toHaveBeenCalledTimes(4);
    expect(scrollIntoView!.mock.instances[3]).toBe(shoutouts);
    expect(handled()).toBe(4);
  });

  it("does nothing with no anchor, which is how the page opens on Commands", async () => {
    const { page, handled } = await mount(null);
    expect(tabOn(page, "commands")).toBe(true);
    expect(panel(page, "commands").hidden).toBe(false);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(handled()).toBe(0);
  });

  it("counts a link as handled when Twitch being off leaves its section out", async () => {
    const { page, handled } = await mount("shoutouts", ["youtube"]);
    expect(page.querySelector('[data-testid="shoutouts"]')).toBeNull();
    expect(tabOn(page, "commands")).toBe(true);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(handled()).toBe(1);
  });

  it("lands an Automation link on Timers when Twitch being off leaves Shoutouts out", async () => {
    const { page, link, handled } = await mount(null, ["youtube"]);
    await act(async () => {
      link("automation");
    });
    expect(page.querySelector('[data-testid="shoutouts"]')).toBeNull();
    expect(tabOn(page, "timers")).toBe(true);
    const timers = panel(page, "timers");
    expect(timers.hidden).toBe(false);
    const group = timers.querySelector('[data-bot-anchor="automation"]');
    expect(group).not.toBeNull();
    expect(group!.querySelector('[data-testid="thank-viewers-link"]')).not.toBeNull();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView!.mock.instances[0]).toBe(group);
    expect(handled()).toBe(1);
  });
});

describe("the Bot page in the desk", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  let scrollIntoView: ReturnType<typeof vi.fn> | null = null;

  beforeEach(() => {
    scrollIntoView = vi.fn();
    (HTMLElement.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = scrollIntoView;
  });

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  const SETTINGS = {
    platforms: { confirmed: true, enabled: ["twitch"], kickAcknowledged: false },
    nav: undefined,
    feed: { modLog: true },
    appearance: "dark",
    alwaysOnTop: false,
    sendTargets: { twitch: true, youtube: true },
    twitchChannel: "examplechannel",
    youtubeChannelId: "",
    kickRelayUrl: "",
  } as unknown as Settings;

  /** The desk's snapshot and bridge with Twitch on and nothing live. The bot's own answers are IDLE_BOT. */
  function desk(): StreamClericApi {
    const snapshot = {
      seq: 0,
      messages: [],
      modLog: [],
      obsHealth: null,
      hypeTrain: null,
      unbanRequests: [],
      chatSettings: null,
      shieldMode: null,
      blockedTerms: [],
      twitchPin: emptyTwitchPinState(),
      status: { twitch: { state: "idle", detail: "" }, youtube: { state: "idle", detail: "" }, kick: { state: "idle", detail: "" }, rumble: { state: "idle", detail: "" }, overlay: overlayEndpoint(false, "127.0.0.1", 4777) },
      auth: { loggedIn: true, login: "examplechannel", userId: "123", scopes: [], missingScopes: [], clientIdSet: true },
      settings: SETTINGS,
      stream: null,
      login: null,
      redeems: null,
      chatOverlay: defaultChatOverlayFile(),
      version: "",
      fileNotices: [],
      cipherAvailable: true,
      optionalCountNotices: defaultOptionalNotices(),
    } as unknown as AppSnapshot;
    return {
      getSnapshot: async () => snapshot,
      onEvent: () => () => undefined,
      actionsState: async () => null,
      eventAlerts: async () => null,
      pollsState: async () => null,
      updateScreen: async () => null,
      youtubeDeskState: async () => null,
      kickDeskState: async () => null,
      botState: async () => IDLE_BOT,
      blockedWords: async () => SHARED,
      botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
    } as unknown as StreamClericApi;
  }

  async function openBotTab(): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    window.streamCleric = desk();
    await act(async () => {
      root?.render(createElement(App));
    });
    // The desk's first snapshot is one IPC answer away.
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    await act(async () => {
      host?.querySelector<HTMLButtonElement>('[data-testid="desk-tab-bot"]')?.click();
    });
    expect(host.querySelector('[data-testid="bot-connection"]')).not.toBeNull();
    return host;
  }

  it("opens from its tab on Commands, with every other panel mounted but hidden", async () => {
    const page = await openBotTab();
    expect(page.querySelector('[data-testid="bot-tabs"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-pane-commands"]')).toBeNull();
    expect(tabOn(page, "commands")).toBe(true);
    expect(panel(page, "commands").hidden).toBe(false);
    for (const id of ["shoutouts", "timers", "moderation", "import-export"]) {
      expect(panel(page, id).hidden).toBe(true);
    }
    // The sections are all mounted, wherever their tab is. Quotes lives in its
    // own Commands sub-view, so it is not mounted until that view is chosen.
    expect(page.querySelector('[data-testid="bot-commands"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-command-view-quotes"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-quotes"]')).toBeNull();
    expect(page.querySelector('[data-testid="shoutouts"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="thank-viewers-link"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-filters"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-download-config"]')).not.toBeNull();
    // Opening by tab names no section, so the page is not scrolled anywhere.
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("switches panels from the tab row without leaving Bot or scrolling", async () => {
    const page = await openBotTab();
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-tab-timers"]')?.click();
    });
    expect(page.querySelector('[data-testid="desk-tab-bot"]')!.classList.contains("on")).toBe(true);
    expect(tabOn(page, "timers")).toBe(true);
    expect(panel(page, "timers").hidden).toBe(false);
    expect(panel(page, "commands").hidden).toBe(true);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("shows the full Moderation tab, and no longer a pointer to the Safety rail", async () => {
    const page = await openBotTab();
    expect(page.querySelector('[data-testid="safety-rail"]')).toBeNull();
    // The pointer card is gone; the moderation tools render in the tab instead.
    expect(page.querySelector('[data-testid="bot-open-safety"]')).toBeNull();
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-tab-moderation"]')?.click();
    });
    expect(page.querySelector('[data-testid="bot-filters"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-log"]')).not.toBeNull();
    // The desk stays on the Bot view; nothing jumped to the Chat rail.
    expect(page.querySelector('[data-testid="bot-connection"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="desk-tab-bot"]')!.classList.contains("on")).toBe(true);
  });
});

describe("the Bot page's mounted tab panels", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  it("keeps an unsaved timer draft when switching tabs and coming back", async () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(BotView, { enabledIds: ["twitch"] }));
    });
    const page = host;
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-tab-timers"]')?.click();
    });
    const timers = panel(page, "timers");
    const draft = (): HTMLTextAreaElement | null => timers.querySelector<HTMLTextAreaElement>("textarea");
    expect(draft()).not.toBeNull();
    act(() => setControl(draft(), "an unsaved timer message"));
    expect(draft()?.value).toBe("an unsaved timer message");

    // Commands, then back. The panel was hidden, not unmounted, so its editor
    // kept the draft.
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-tab-commands"]')?.click();
    });
    expect(timers.hidden).toBe(true);
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-tab-timers"]')?.click();
    });
    expect(timers.hidden).toBe(false);
    expect(draft()?.value).toBe("an unsaved timer message");
  });
});

describe("the Timers panel's editor", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  const TIMER: BotSnapshot["timers"][number] = {
    id: "timer-plug",
    name: "Plug",
    enabled: true,
    messages: ["Welcome in!", "Grab a snack."],
    messageIndex: 0,
    message: "Welcome in!",
    mode: "live",
    intervalSec: 600,
    minChatLines: 4,
    linesSince: 0,
    lastFiredAt: 0,
    offlineIntervalSec: 1800,
    offlineMinChatLines: 0,
    offlineLinesSince: 0,
    offlineLastFiredAt: 0,
    platforms: "twitch",
  };

  it("shows the full field set and both message lines of a saved timer", async () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    window.streamCleric = {
      getSnapshot: async () => ({} as never),
      onEvent: () => () => undefined,
      botState: async () => ({ ...IDLE_BOT, timers: [TIMER] }),
      botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
    } as unknown as StreamClericApi;
    await act(async () => {
      root?.render(createElement(BotView, { enabledIds: ["twitch"] }));
    });
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    await act(async () => {
      host?.querySelector<HTMLButtonElement>('[data-testid="bot-tab-timers"]')?.click();
    });
    const timers = panel(host, "timers");
    const editor = timers.querySelector<HTMLElement>(".timer-editor");
    expect(editor).not.toBeNull();
    // Every field the timer editor offers has its label. The offline pair is
    // not shown for a live-only timer; these are the live-mode fields.
    const labels = [...editor!.querySelectorAll("label")].map((label) => label.textContent);
    for (const expected of ["Name", "When", "Every (seconds)", "After this many chat lines", "Enabled"]) {
      expect(labels.some((label) => label?.startsWith(expected)), expected).toBe(true);
    }
    const messages = editor!.querySelector<HTMLTextAreaElement>("textarea");
    expect(messages).not.toBeNull();
    expect(labels.some((label) => label?.startsWith("Messages"))).toBe(true);
    // A saved timer with two lines opens with both of them in the box.
    expect(messages!.value).toBe("Welcome in!\nGrab a snack.");
    expect(editor!.textContent).toContain("2 messages");
  });
});

describe("the status header's moderator chip", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  const CAPABILITIES = { send: true, deleteMessage: true, timeout: true, ban: true, unban: true };

  function section(moderator: boolean | null, patch: Partial<BotSnapshot["platforms"][number]> = {}): BotSnapshot["platforms"][number] {
    return {
      id: "twitch",
      label: "Twitch",
      connected: true,
      status: "Listening as clericbot.",
      account: "clericbot",
      accountMode: "bot",
      separateAccount: null,
      capabilities: CAPABILITIES,
      quota: null,
      moderator,
      ...patch,
    };
  }

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  async function mountBot(snapshot: BotSnapshot): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    window.streamCleric = {
      getSnapshot: async () => ({} as never),
      onEvent: () => () => undefined,
      botState: async () => snapshot,
      botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
    } as unknown as StreamClericApi;
    await act(async () => {
      root?.render(createElement(BotView, { enabledIds: ["twitch"] }));
    });
    // The bot's first answer is one IPC round-trip away.
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    return host;
  }

  it("names a moderator bot", async () => {
    const page = await mountBot({ ...IDLE_BOT, botLogin: "clericbot", platforms: [section(true)] });
    expect(page.querySelector('[data-testid="bot-mod-state"]')?.textContent).toBe("Bot is a moderator");
    expect(page.querySelector('[data-testid="bot-mod-fix"]')).toBeNull();
  });

  it("names a non-moderator bot and says how to fix it", async () => {
    const page = await mountBot({ ...IDLE_BOT, botLogin: "clericbot", platforms: [section(false)] });
    expect(page.querySelector('[data-testid="bot-mod-state"]')?.textContent).toBe("Bot is NOT a moderator");
    expect(page.querySelector('[data-testid="bot-mod-fix"]')?.textContent).toBe("Type /mod clericbot in your Twitch chat to make the bot a moderator.");
  });

  it("shows no chip at all when the check cannot tell", async () => {
    const page = await mountBot({ ...IDLE_BOT, botLogin: "clericbot", platforms: [section(null)] });
    expect(page.querySelector('[data-testid="bot-mod-state"]')).toBeNull();
    expect(page.querySelector('[data-testid="bot-mod-fix"]')).toBeNull();
  });

  it("keeps the connection and status lines while the rows are shown", async () => {
    const page = await mountBot({ ...IDLE_BOT, connected: true, botLogin: "clericbot", platforms: [section(true)] });
    expect(page.querySelector('[data-testid="bot-connection"]')?.textContent).toContain("Connected as clericbot");
    expect(page.querySelector('[data-testid="bot-status"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-platform-twitch"]')).not.toBeNull();
  });
});

describe("the first-run setup checklist", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  const CAPABILITIES = { send: true, deleteMessage: true, timeout: true, ban: true, unban: true };

  function section(patch: Partial<BotSnapshot["platforms"][number]> = {}): BotSnapshot["platforms"][number] {
    return {
      id: "twitch",
      label: "Twitch",
      connected: true,
      status: "Listening as clericbot.",
      account: "clericbot",
      accountMode: "bot",
      separateAccount: null,
      capabilities: CAPABILITIES,
      quota: null,
      moderator: null,
      ...patch,
    };
  }

  function command(count: number): BotSnapshot["commands"][number] {
    return {
      id: "cmd-hi",
      name: "hi",
      response: "Hello",
      enabled: true,
      cooldownSec: 5,
      userCooldownSec: 15,
      level: "everyone",
      aliases: [],
      keywords: [],
      count,
      platforms: "twitch",
    };
  }

  /** A brand-new bot: nothing connected, no preset picked, no command run. */
  function fresh(patch: Partial<BotSnapshot> = {}): Partial<BotSnapshot> {
    return {
      platforms: [],
      commands: [],
      filters: { ...IDLE_BOT.filters, presetDecided: false },
      ...patch,
    };
  }

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  async function mount(patch: Partial<BotSnapshot>): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    window.streamCleric = {
      getSnapshot: async () => ({} as never),
      onEvent: () => () => undefined,
      botState: async () => ({ ...IDLE_BOT, ...patch }),
      botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
    } as unknown as StreamClericApi;
    await act(async () => {
      root?.render(createElement(BotView, { enabledIds: ["twitch"] }));
    });
    // The bot's first answer is one IPC round-trip away.
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    return host;
  }

  function row(page: HTMLElement, id: string): HTMLElement | null {
    return page.querySelector<HTMLElement>(`[data-testid="bot-setup-step-${id}"]`);
  }

  it("walks a fresh install through all four steps and sits above the Commands card", async () => {
    const page = await mount(fresh());
    const card = page.querySelector<HTMLElement>('[data-testid="bot-setup-checklist"]');
    expect(card).not.toBeNull();
    expect(card!.querySelector("h3")?.textContent).toBe("Set up your bot");
    const shown = plain(card!.textContent ?? "");
    expect(shown).toContain("Four quick steps and the bot is ready for your stream.");
    for (const [id, label] of [
      ["connect", "Connect the bot"],
      ["moderator", "Make the bot a moderator"],
      ["protection", "Pick a protection level"],
      ["try", "Try a command"],
    ] as const) {
      const step = row(page, id);
      expect(step, id).not.toBeNull();
      expect(step!.getAttribute("data-done")).toBe("false");
      // An undone step is a button that jumps somewhere.
      expect(step!.tagName).toBe("BUTTON");
      expect(step!.textContent).toBe(label);
    }
    // The rows render in the brief's order.
    const order = ["connect", "moderator", "protection", "try"].map((id) => card!.innerHTML.indexOf(`bot-setup-step-${id}`));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // The card is the first thing under the Commands purpose line, above the commands card.
    const commandsPanel = panel(page, "commands");
    const checklistAt = commandsPanel.innerHTML.indexOf('data-testid="bot-setup-checklist"');
    expect(checklistAt).toBeGreaterThan(commandsPanel.innerHTML.indexOf('data-testid="bot-tab-purpose-commands"'));
    expect(checklistAt).toBeLessThan(commandsPanel.innerHTML.indexOf('data-testid="bot-commands"'));
  });

  it("disappears once the bot is connected, a moderator, protected, and used", async () => {
    const page = await mount({
      platforms: [section({ moderator: true })],
      commands: [command(3)],
      filters: { ...IDLE_BOT.filters, presetDecided: true },
    });
    expect(page.querySelector('[data-testid="bot-setup-checklist"]')).toBeNull();
    // Nothing takes its place.
    expect(panel(page, "commands").querySelector('[data-testid="bot-setup-checklist"]')).toBeNull();
  });

  it("keeps step 2 open when a connected platform says the bot is not a moderator", async () => {
    const page = await mount(fresh({ platforms: [section({ moderator: false })] }));
    expect(row(page, "connect")?.getAttribute("data-done")).toBe("true");
    expect(row(page, "connect")?.textContent).toBe("✓ Connect the bot");
    expect(row(page, "moderator")?.getAttribute("data-done")).toBe("false");
  });

  it("counts step 2 done when every connected platform cannot tell", async () => {
    const page = await mount(fresh({ platforms: [section({ moderator: null })] }));
    expect(row(page, "connect")?.getAttribute("data-done")).toBe("true");
    expect(row(page, "moderator")?.getAttribute("data-done")).toBe("true");
    expect(row(page, "moderator")?.textContent).toBe("✓ Make the bot a moderator");
  });

  it("keeps steps 1 and 2 open when nothing is connected", async () => {
    const page = await mount(fresh({ platforms: [section({ connected: false, moderator: null })] }));
    expect(row(page, "connect")?.getAttribute("data-done")).toBe("false");
    expect(row(page, "moderator")?.getAttribute("data-done")).toBe("false");
  });

  it("jumps step 3 to the Moderation tab", async () => {
    const page = await mount(fresh());
    expect(panel(page, "moderation").hidden).toBe(true);
    await act(async () => {
      row(page, "protection")?.click();
    });
    expect(panel(page, "moderation").hidden).toBe(false);
    expect(tabOn(page, "moderation")).toBe(true);
    expect(panel(page, "commands").hidden).toBe(true);
  });

  it("jumps step 4 to the Custom commands sub-view without leaving Commands", async () => {
    const page = await mount(fresh());
    // Start on Default so the jump is what selects Custom.
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-command-view-default"]')?.click();
    });
    expect(page.querySelector('[data-testid="bot-command-view-default"]')?.getAttribute("aria-current")).toBe("page");
    await act(async () => {
      row(page, "try")?.click();
    });
    expect(page.querySelector('[data-testid="bot-command-view-custom"]')?.getAttribute("aria-current")).toBe("page");
    expect(panel(page, "commands").hidden).toBe(false);
  });
});

describe("command audience labels", () => {
  it("prints saved permission words instead of the stored codes", () => {
    expect(commandAudienceLabel("everyone")).toBe("Everyone");
    expect(commandAudienceLabel("regular")).toBe("Regulars");
    expect(commandAudienceLabel("sub")).toBe("Subscriber");
    expect(commandAudienceLabel("vip")).toBe("VIP");
    expect(commandAudienceLabel("mod")).toBe("Moderator");
    expect(commandAudienceLabel("broadcaster")).toBe("Broadcaster");
    expect(commandAudienceLabel("founder")).toBe("founder");
  });
});

describe("the Commands card's sub-views", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  const COMMANDS: BotSnapshot["commands"] = [
    {
      id: "cmd-hi",
      name: "hi",
      response: "Hello {user}, welcome to the stream!",
      enabled: true,
      cooldownSec: 5,
      userCooldownSec: 15,
      level: "everyone",
      aliases: ["hello"],
      keywords: ["greetings", "hey there"],
      count: 12,
      platforms: "twitch+youtube",
    },
    {
      id: "cmd-lurk",
      name: "lurk",
      response: "Lurk away — enjoy the show.",
      enabled: false,
      cooldownSec: 0,
      userCooldownSec: 0,
      level: "sub",
      aliases: [],
      keywords: ["afk"],
      count: 3,
      platforms: "twitch",
    },
  ];

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  /**
   * Mount BotView over a fake bot that answers with `commands` and records
   * every command save. A save replaces its row and comes back as the next
   * snapshot, the way the API answers.
   */
  async function mount(patch: Partial<BotSnapshot> = {}): Promise<{ page: HTMLDivElement; saves: unknown[] }> {
    let current: BotSnapshot = { ...IDLE_BOT, commands: COMMANDS, ...patch };
    const saves: unknown[] = [];
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    window.streamCleric = {
      getSnapshot: async () => ({} as never),
      onEvent: () => () => undefined,
      botState: async () => current,
      botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
      botSaveCommand: async (command: unknown) => {
        saves.push(command);
        const next = command as BotSnapshot["commands"][number];
        current = { ...current, commands: current.commands.map((item) => (item.id === next.id ? { ...item, ...next } : item)) };
        return current;
      },
      botDeleteCommand: async () => current,
    } as unknown as StreamClericApi;
    await act(async () => {
      root?.render(createElement(BotView, { enabledIds: ["twitch"] }));
    });
    // The bot's first answer is one IPC round-trip away.
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    return { page: host, saves };
  }

  it("opens on Custom and switches to Default and back", async () => {
    const { page } = await mount();
    expect(page.querySelector('[data-testid="bot-command-views"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-command-view-custom"]')?.getAttribute("aria-current")).toBe("page");
    expect(page.querySelector('[data-testid="bot-command-view-default"]')?.getAttribute("aria-current")).toBeNull();
    expect(page.querySelector('[data-testid="bot-command-search"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-command-row-hi"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="add-command"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-builtin-commands"]')).toBeNull();

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-command-view-default"]')?.click();
    });
    expect(page.querySelector('[data-testid="bot-builtin-commands"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-command-row-hi"]')).toBeNull();
    expect(page.querySelector('[data-testid="add-command"]')).toBeNull();
    expect(page.querySelector('[data-testid="bot-command-search"]')).toBeNull();
    // The hooks render under both lists; quotes has a sub-view of its own.
    expect(page.querySelector('[data-testid="bot-quotes"]')).toBeNull();
    expect(page.textContent).toContain("Chat hooks");

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-command-view-custom"]')?.click();
    });
    expect(page.querySelector('[data-testid="bot-command-row-hi"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="add-command"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-builtin-commands"]')).toBeNull();
    expect(page.querySelector('[data-testid="bot-quotes"]')).toBeNull();
  });

  it("renders the quotes library only in the Quotes sub-view", async () => {
    const { page } = await mount({ quotes: [{ id: 7, text: "old quote", by: "someone", at: 1 }] });
    const quotes = () => page.querySelector<HTMLElement>('[data-testid="bot-quotes"]');
    // Custom is the default sub-view, and it never carries the quotes card.
    expect(page.querySelector('[data-testid="bot-command-view-custom"]')?.getAttribute("aria-current")).toBe("page");
    expect(page.querySelector('[data-testid="bot-command-row-hi"]')).not.toBeNull();
    expect(quotes()).toBeNull();

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-command-view-default"]')?.click();
    });
    expect(page.querySelector('[data-testid="bot-builtin-commands"]')).not.toBeNull();
    expect(quotes()).toBeNull();

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-command-view-quotes"]')?.click();
    });
    expect(page.querySelector('[data-testid="bot-command-view-quotes"]')?.getAttribute("aria-current")).toBe("page");
    expect(quotes()).not.toBeNull();
    expect(quotes()!.textContent).toContain("old quote");
    expect(page.querySelector('[data-testid="quote-text"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="quote-add"]')).not.toBeNull();
    expect(page.textContent).toContain("Import quotes");
    expect(page.textContent).toContain("Import a saved list");
    // The command lists are not rendered alongside it.
    expect(page.querySelector('[data-testid="bot-command-row-hi"]')).toBeNull();
    expect(page.querySelector('[data-testid="bot-builtin-commands"]')).toBeNull();

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-command-view-custom"]')?.click();
    });
    expect(quotes()).toBeNull();
    expect(page.querySelector('[data-testid="bot-command-row-hi"]')).not.toBeNull();
  });

  it("shows a custom row as a compact preview with no row platform boxes", async () => {
    const { page } = await mount();
    const row = page.querySelector<HTMLElement>('[data-testid="bot-command-row-hi"]');
    expect(row).not.toBeNull();
    const preview = row!.querySelector(".bot-cmd-preview");
    expect(preview?.textContent).toBe("Hello {user}, welcome to the stream!");
    expect(preview?.getAttribute("title")).toBe("Hello {user}, welcome to the stream!");
    expect(row!.querySelector(".bot-cmd-meta")?.textContent).toBe("Everyone · Twitch and YouTube · 12 uses · 5s · 15s per user");
    // The platform boxes, the full response paragraph, and the keyword list
    // came off the row; platforms stay in the editor.
    expect(row!.querySelector(".composer-targets")).toBeNull();
    expect(row!.textContent).not.toContain("Keywords:");
    // One checkbox plus Edit and Delete are the row's only controls.
    expect(row!.querySelectorAll('input[type="checkbox"]').length).toBe(1);
    expect([...row!.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["Edit", "Delete"]);
  });

  it("saves the whole command with only enabled flipped when the box is toggled", async () => {
    const { page, saves } = await mount();
    const box = page.querySelector<HTMLInputElement>('[data-testid="bot-command-enable-hi"]');
    expect(box).not.toBeNull();
    expect(box!.checked).toBe(true);
    expect(box!.getAttribute("aria-label")).toBe("Enable !hi");

    await act(async () => {
      box!.click();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });

    expect(saves.length).toBe(1);
    expect(saves[0]).toEqual({ ...COMMANDS[0], enabled: false });
    // The snapshot fields the row does not show must survive the save untouched.
    const saved = saves[0] as BotSnapshot["commands"][number];
    expect(saved.id).toBe("cmd-hi");
    expect(saved.count).toBe(12);
    expect(saved.aliases).toEqual(["hello"]);
    expect(saved.userCooldownSec).toBe(15);
    expect(saved.keywords).toEqual(["greetings", "hey there"]);
    expect(saved.platforms).toBe("twitch+youtube");
    // The returned snapshot re-renders the row as off and dimmed.
    expect(page.querySelector<HTMLInputElement>('[data-testid="bot-command-enable-hi"]')?.checked).toBe(false);
    expect(page.querySelector('[data-testid="bot-command-row-hi"]')?.classList.contains("bot-cmd-off")).toBe(true);
  });

  it("filters by name, keyword, and response text, and says when nothing matches", async () => {
    const { page } = await mount();
    const search = page.querySelector<HTMLInputElement>('[data-testid="bot-command-search"]');
    expect(search).not.toBeNull();
    expect(search!.placeholder).toBe("Search commands");
    const rows = (): (string | null)[] =>
      [...page.querySelectorAll('[data-testid^="bot-command-row-"]')].map((row) => row.getAttribute("data-testid"));

    // Name, case-insensitively.
    act(() => setControl(search, "LUR"));
    expect(rows()).toEqual(["bot-command-row-lurk"]);

    // A keyword on the hi command.
    act(() => setControl(search, "GREET"));
    expect(rows()).toEqual(["bot-command-row-hi"]);

    // Response text.
    act(() => setControl(search, "welcome"));
    expect(rows()).toEqual(["bot-command-row-hi"]);

    // Nothing matches, but the list itself is not empty.
    act(() => setControl(search, "zzz"));
    expect(rows()).toEqual([]);
    expect(page.textContent).toContain("No commands match.");
    expect(page.textContent).not.toContain("No commands yet.");

    // Clearing the box brings both rows back.
    act(() => setControl(search, ""));
    expect(rows()).toEqual(["bot-command-row-hi", "bot-command-row-lurk"]);
  });

  it("replaces the old Built-in commands disclosure with readable Default rows", async () => {
    const html = bot();
    expect(html).toContain('data-testid="bot-command-views"');
    expect(html).toContain('data-testid="bot-command-view-custom"');
    expect(html).toContain('data-testid="bot-command-view-default"');
    expect(html).toContain('data-testid="bot-command-view-quotes"');
    expect(html).not.toContain("<summary>Built-in commands</summary>");
    expect(html).not.toContain("!permit, !timeout, !ban, !unban");

    const { page } = await mount();
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-command-view-default"]')?.click();
    });
    const text = plain(page.textContent ?? "");
    // Every built-in from the old list is named, aliases included.
    for (const name of ["!permit", "!timeout", "!ban", "!unban", "!commands", "!cmds", "!followage", "!howlong", "!accountage", "!so", "!shoutout", "!quote"]) {
      expect(text).toContain(name);
    }
    // Grouped by job, each with the engine's who-can-use reading.
    for (const title of ["Moderation", "Shoutouts", "Quotes", "Info"]) expect(text).toContain(title);
    expect(text).toContain("Who can use it: moderators and the broadcaster");
    expect(text).toContain("Set up in the Shoutouts tab.");
    expect(text).toContain("Moderators can add and remove quotes with !quote add and !quote remove.");
    // The groups below the editable Voice commands group are reference only:
    // no toggles or fake controls, just the three sub-view buttons.
    expect([...page.querySelectorAll<HTMLElement>('[data-testid="bot-builtin-list"]')].every((list) => list.querySelectorAll("input, button").length === 0)).toBe(true);
    expect(page.querySelectorAll('[data-testid="bot-commands"] button').length).toBe(3);
  });

  it("reads the shoutout row's who-can-use line from the live audience", async () => {
    const { page } = await mount({
      shoutout: { ...IDLE_BOT.shoutout, audience: { mods: false, vips: true, subscribers: true, followers: false, everyone: false } },
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-command-view-default"]')?.click();
    });
    expect(plain(page.textContent ?? "")).toContain("Who can use it: VIPs, subscribers and the broadcaster");
  });
});

describe("the Voice commands group in Commands → Default", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  const SETTINGS = {
    ...DEFAULT_BUILTIN_TTS,
    commandAudience: "mods" as const,
    cooldownMs: 3_000,
    userCooldownMs: 20_000,
    triggerPlatforms: {
      ...DEFAULT_BUILTIN_TTS.triggerPlatforms,
      command: { twitch: true, youtube: false, kick: true },
      // A trigger this row does not edit: a platform save must carry it through unchanged.
      follow: { twitch: true, youtube: false, kick: false },
    },
  };

  function view(overrides: Partial<ReturnType<typeof newAskProfile>> = {}): AskProfileView {
    const profile = { ...newAskProfile("ask"), audience: "subs" as const, cooldownMs: 10_000, ...overrides };
    return {
      profile,
      keySaved: true,
      hookSaved: false,
      voiceNote: "",
      spend: { spent: 0, remaining: null, warn: false },
      status: "",
      recall: { exchanges: 0, facts: [] },
    };
  }

  function screen(profiles: AskProfileView[]): AskScreen {
    return { profiles, voices: [], message: "" };
  }

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  /** Mount over a fake bot plus the two stores the Voice pages read, recording every save. */
  async function mount(options: {
    tts?: Partial<typeof SETTINGS>;
    ask?: AskScreen;
    ttsFails?: boolean;
    askFails?: boolean;
  } = {}): Promise<{ page: HTMLDivElement; ttsSaves: unknown[]; askSaves: unknown[] }> {
    let panel: TtsPanel = { ...EMPTY_TTS_PANEL, builtin: { ...SETTINGS, ...options.tts } };
    let ask = options.ask ?? screen([view()]);
    const ttsSaves: unknown[] = [];
    const askSaves: unknown[] = [];
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    window.streamCleric = {
      getSnapshot: async () => ({} as never),
      onEvent: () => () => undefined,
      botState: async () => ({ ...IDLE_BOT, commands: [{ id: "cmd-hi", name: "hi", response: "Hello", enabled: true, cooldownSec: 5, userCooldownSec: 0, level: "everyone", aliases: [], keywords: [], count: 1, platforms: "twitch" }] }),
      botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
      ttsState: async () => {
        if (options.ttsFails) throw new Error("Speech is unavailable.");
        return panel;
      },
      saveTtsSettings: async (patch: Partial<typeof SETTINGS>) => {
        ttsSaves.push(patch);
        panel = { ...panel, builtin: { ...panel.builtin, ...patch } };
        return panel;
      },
      askScreen: async () => {
        if (options.askFails) throw new Error("Ask is unavailable.");
        return ask;
      },
      askSave: async (profile: AskProfile) => {
        askSaves.push(profile);
        ask = { ...ask, profiles: ask.profiles.map((row) => (row.profile.id === profile.id ? { ...row, profile } : row)) };
        return ask;
      },
    } as unknown as StreamClericApi;
    await act(async () => {
      root?.render(createElement(BotView, { enabledIds: ["twitch"] }));
    });
    for (let i = 0; i < 8; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    await act(async () => {
      host?.querySelector<HTMLButtonElement>('[data-testid="bot-command-view-default"]')?.click();
    });
    return { page: host, ttsSaves, askSaves };
  }

  function choose(element: HTMLSelectElement | null, value: string): void {
    expect(element).not.toBeNull();
    element!.value = value;
    element!.dispatchEvent(new Event("change", { bubbles: true }));
  }

  it("puts the Voice commands group above the reference groups, showing the saved !tts values", async () => {
    const { page } = await mount();
    const group = page.querySelector<HTMLElement>('[data-testid="bot-voice-commands"]');
    expect(group).not.toBeNull();
    expect(group!.querySelector("h4")?.textContent).toBe("Voice commands");
    // First: before every reference group and its list.
    const builtin = page.querySelector('[data-testid="bot-builtin-commands"]')!;
    expect(builtin.firstElementChild).toBe(group);
    expect(builtin.children[1]?.querySelector("h4")?.textContent).toBe("Moderation");
    // The !tts row carries the stored audience and per-platform flags.
    const row = page.querySelector<HTMLElement>('[data-testid="bot-config-tts"]');
    expect(row).not.toBeNull();
    expect(row!.querySelector<HTMLSelectElement>('[data-testid="bot-tts-audience"]')?.value).toBe("mods");
    expect(row!.querySelector<HTMLInputElement>('[data-testid="bot-tts-platform-twitch"]')?.checked).toBe(true);
    expect(row!.querySelector<HTMLInputElement>('[data-testid="bot-tts-platform-youtube"]')?.checked).toBe(false);
    expect(row!.querySelector<HTMLInputElement>('[data-testid="bot-tts-platform-kick"]')?.checked).toBe(true);
    expect(row!.querySelector<HTMLInputElement>('[data-testid="bot-tts-cooldown"]')?.value).toBe("3");
    expect(row!.querySelector<HTMLInputElement>('[data-testid="bot-tts-user-cooldown"]')?.value).toBe("20");
    // No separate master switch: the platform flags are the only on/off control.
    expect(row!.querySelectorAll('input[type="checkbox"]').length).toBe(3);
  });

  it("saves the !tts audience through the same call and payload the Speech page sends", async () => {
    const { page, ttsSaves } = await mount();
    await act(async () => {
      choose(page.querySelector<HTMLSelectElement>('[data-testid="bot-tts-audience"]'), "everyone");
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
    expect(ttsSaves).toEqual([{ commandAudience: "everyone" }]);
    expect(page.querySelector<HTMLSelectElement>('[data-testid="bot-tts-audience"]')?.value).toBe("everyone");
  });

  it("flips one !tts platform flag and sends triggerPlatforms.command with only that flag changed", async () => {
    const { page, ttsSaves } = await mount();
    await act(async () => {
      page.querySelector<HTMLInputElement>('[data-testid="bot-tts-platform-youtube"]')?.click();
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
    expect(ttsSaves.length).toBe(1);
    const patch = ttsSaves[0] as { triggerPlatforms: typeof SETTINGS.triggerPlatforms };
    expect(Object.keys(patch)).toEqual(["triggerPlatforms"]);
    expect(patch.triggerPlatforms.command).toEqual({ twitch: true, youtube: true, kick: true });
    // Every other trigger keeps the value it had in the store.
    expect(patch.triggerPlatforms.follow).toEqual({ twitch: true, youtube: false, kick: false });
    expect(page.querySelector<HTMLInputElement>('[data-testid="bot-tts-platform-youtube"]')?.checked).toBe(true);
  });

  it("saves a !tts cooldown in seconds on blur", async () => {
    const { page, ttsSaves } = await mount();
    const input = page.querySelector<HTMLInputElement>('[data-testid="bot-tts-cooldown"]');
    await act(async () => {
      setControl(input, "12");
      input?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
    expect(ttsSaves).toEqual([{ cooldownMs: 12_000 }]);
  });

  it("names the active Ask profile and saves its command fields against that profile", async () => {
    const { page, askSaves } = await mount();
    expect(page.querySelector('[data-testid="bot-ask-profile"]')?.textContent).toBe("Ask — profile: Jeeves");

    await act(async () => {
      page.querySelector<HTMLInputElement>('[data-testid="bot-ask-enabled"]')?.click();
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
    expect(askSaves.length).toBe(1);
    const disabled = askSaves[0] as AskProfile;
    expect(disabled.id).toBe("ask");
    expect(disabled.enabled).toBe(false);
    // The whole profile goes back, so nothing the row does not show is dropped.
    expect(disabled.personas.map((item) => item.name)).toEqual(["Jeeves"]);
    expect(disabled.cooldownMs).toBe(10_000);

    await act(async () => {
      choose(page.querySelector<HTMLSelectElement>('[data-testid="bot-ask-audience"]'), "mods");
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
    expect((askSaves[1] as AskProfile).audience).toBe("mods");
    expect((askSaves[1] as AskProfile).id).toBe("ask");

    const cooldown = page.querySelector<HTMLInputElement>('[data-testid="bot-ask-cooldown"]');
    await act(async () => {
      setControl(cooldown, "30");
      cooldown?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
    expect((askSaves[2] as AskProfile).cooldownMs).toBe(30_000);
    expect((askSaves[2] as AskProfile).enabled).toBe(false);
    expect((askSaves[2] as AskProfile).audience).toBe("mods");
  });

  it("says Ask is not set up yet, with no controls, when no profile exists", async () => {
    const { page } = await mount({ ask: screen([]) });
    const row = page.querySelector<HTMLElement>('[data-testid="bot-config-ask"]');
    expect(row).not.toBeNull();
    expect(row!.textContent).toContain("Ask is not set up yet — set it up on the Voice page.");
    expect(row!.querySelector("input, select, button")).toBeNull();
    expect(page.querySelector('[data-testid="bot-ask-profile"]')).toBeNull();
  });

  it("keeps the rest of the Commands tab working when the TTS and Ask loads fail", async () => {
    const { page, ttsSaves, askSaves } = await mount({ ttsFails: true, askFails: true });
    expect(page.querySelector('[data-testid="bot-config-tts-error"]')?.textContent).toContain("Speech is unavailable.");
    expect(page.querySelector('[data-testid="bot-config-ask-error"]')?.textContent).toContain("Ask is unavailable.");
    expect(page.querySelector('[data-testid="bot-config-tts"] input, [data-testid="bot-config-tts"] select, [data-testid="bot-config-ask"] input')).toBeNull();
    expect(ttsSaves).toEqual([]);
    expect(askSaves).toEqual([]);
    // The tab itself is intact: the reference groups, hooks, and the custom list still render.
    expect(page.querySelector('[data-testid="bot-builtin-commands"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-quotes"]')).toBeNull();
    expect(page.textContent).toContain("Chat hooks");
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-command-view-custom"]')?.click();
    });
    expect(page.querySelector('[data-testid="bot-command-row-hi"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="add-command"]')).not.toBeNull();
  });
});

describe("the Custom actions group in Commands → Default", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  // One action exposed as a chat command, plus a redeem action that is not a
  // command. Bot must show the first and nothing of the second.
  const HYPE: EditorRule = {
    ...emptyRule(),
    id: "rule-hype",
    name: "Hype cheer",
    enabled: true,
    kinds: ["chat.command"],
    platforms: ["twitch"],
    command: "hype",
    cooldownSeconds: "30",
    userCooldownSeconds: "10",
    steps: [{ ...emptyStep("chat"), text: "Hype!" }],
  };
  const REDEEM: EditorRule = {
    ...emptyRule(),
    id: "rule-redeem",
    name: "Redeem shout",
    enabled: true,
    kinds: ["redeem"],
    rewardTitle: "Shout",
  };

  function screen(rules: EditorRule[], patch: Partial<ActionsScreen> = {}): ActionsScreen {
    return { enabled: true, refused: false, message: "", paused: false, rules, log: [], allowPrivateHttp: false, ...patch };
  }

  /**
   * Mount BotView over a fake desk that answers with the actions screen and
   * records every save, plus a harness that does what App does: it owns the one
   * screen and takes the saved one back.
   */
  async function mount(options: {
    actions: ActionsScreen | null;
    saveFails?: boolean;
  }): Promise<{ page: HTMLDivElement; saves: EditorRule[][]; handed: ActionsScreen[] }> {
    const saves: EditorRule[][] = [];
    const handed: ActionsScreen[] = [];
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    window.streamCleric = {
      getSnapshot: async () => ({} as never),
      onEvent: () => () => undefined,
      botState: async () => IDLE_BOT,
      botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
      actionsSave: async (rules: EditorRule[]) => {
        saves.push(rules);
        if (options.saveFails) throw new Error("The actions desk said no.");
        return screen(rules);
      },
    } as unknown as StreamClericApi;
    const initial = options.actions;
    await act(async () => {
      root?.render(createElement(function ActionsHarness() {
        const [current, setCurrent] = useState<ActionsScreen | null>(initial);
        return createElement(BotView, {
          enabledIds: ["twitch"],
          actions: current,
          onActionsChange: (next) => {
            handed.push(next);
            setCurrent(next);
          },
        });
      }));
    });
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    await act(async () => {
      host?.querySelector<HTMLButtonElement>('[data-testid="bot-command-view-default"]')?.click();
    });
    return { page: host, saves, handed };
  }

  it("lists only the chat-command rules, between the Voice group and the reference groups", async () => {
    const { page } = await mount({ actions: screen([HYPE, REDEEM]) });
    const group = page.querySelector<HTMLElement>('[data-testid="bot-action-commands"]');
    expect(group).not.toBeNull();
    expect(group!.querySelector("h4")?.textContent).toBe("Custom actions");
    expect(group!.textContent).toContain(
      "These are the actions set up in Alerts & Rewards. Turning a command off or changing its cooldowns here changes it there too.",
    );
    // Real controls sit together: Voice, then Custom actions, then reference.
    const builtin = page.querySelector('[data-testid="bot-builtin-commands"]')!;
    const voice = page.querySelector('[data-testid="bot-voice-commands"]');
    expect(builtin.firstElementChild).toBe(voice);
    expect(voice!.nextElementSibling).toBe(group);
    expect(group!.nextElementSibling?.querySelector("h4")?.textContent).toBe("Moderation");

    const row = group!.querySelector<HTMLElement>('[data-testid="bot-action-command-rule-hype"]');
    expect(row).not.toBeNull();
    expect(row!.querySelector("h5")?.textContent).toBe("!hype Hype cheer");
    expect(row!.querySelector<HTMLInputElement>('[data-testid="bot-action-enabled-rule-hype"]')?.checked).toBe(true);
    expect(row!.querySelector<HTMLInputElement>('[data-testid="bot-action-cooldown-rule-hype"]')?.value).toBe("30");
    expect(row!.querySelector<HTMLInputElement>('[data-testid="bot-action-user-cooldown-rule-hype"]')?.value).toBe("10");
    expect(group!.querySelectorAll('[data-testid^="bot-action-command-"]').length).toBe(1);
    // The redeem action is not a chat command, so Bot never mentions it.
    expect(page.querySelector('[data-testid="bot-action-command-rule-redeem"]')).toBeNull();
    expect(page.textContent).not.toContain("Redeem shout");
  });

  it("toggles one rule's enabled on the full list and hands back the saved screen", async () => {
    const { page, saves, handed } = await mount({ actions: screen([HYPE, REDEEM]) });
    await act(async () => {
      page.querySelector<HTMLInputElement>('[data-testid="bot-action-enabled-rule-hype"]')?.click();
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });
    expect(saves.length).toBe(1);
    // The whole list goes back in screen order with only that rule changed.
    expect(saves[0].map((rule) => rule.id)).toEqual(["rule-hype", "rule-redeem"]);
    expect(saves[0][0]).toEqual({ ...HYPE, enabled: false });
    expect(saves[0][1]).toEqual(REDEEM);
    // Everything the row does not edit survives the save untouched.
    expect(saves[0][0].cooldownSeconds).toBe("30");
    expect(saves[0][0].userCooldownSeconds).toBe("10");
    expect(saves[0][0].steps).toEqual(HYPE.steps);
    expect(handed.length).toBe(1);
    expect(page.querySelector<HTMLInputElement>('[data-testid="bot-action-enabled-rule-hype"]')?.checked).toBe(false);
  });

  it("commits a new cooldown string for that rule only, and puts an empty entry back", async () => {
    const { page, saves } = await mount({ actions: screen([HYPE, REDEEM]) });
    const input = (): HTMLInputElement | null =>
      page.querySelector<HTMLInputElement>('[data-testid="bot-action-cooldown-rule-hype"]');
    await act(async () => {
      setControl(input(), "45");
      input()?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });
    expect(saves.length).toBe(1);
    expect(saves[0][0]).toEqual({ ...HYPE, cooldownSeconds: "45" });
    expect(saves[0][1]).toEqual(REDEEM);
    expect(input()?.value).toBe("45");

    // An empty entry restores the stored value and saves nothing.
    await act(async () => {
      setControl(input(), "");
      input()?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
    });
    expect(saves.length).toBe(1);
    expect(input()?.value).toBe("45");
  });

  it("renders Default as before when there is no actions screen", async () => {
    const { page } = await mount({ actions: null });
    expect(page.querySelector('[data-testid="bot-builtin-commands"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-action-commands"]')).toBeNull();
    expect(page.querySelector('[data-testid="bot-voice-commands"]')).not.toBeNull();
  });

  it("renders no group when no rule is a chat command", async () => {
    const { page } = await mount({ actions: screen([REDEEM]) });
    expect(page.querySelector('[data-testid="bot-builtin-commands"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-action-commands"]')).toBeNull();
  });

  it("renders no group when the desk refused the screen", async () => {
    const { page } = await mount({ actions: screen([HYPE], { refused: true, message: "Actions are unavailable." }) });
    expect(page.querySelector('[data-testid="bot-action-commands"]')).toBeNull();
  });
});

describe("the command editor", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  const COMMANDS: BotSnapshot["commands"] = [
    {
      id: "cmd-hi",
      name: "hi",
      response: "Hello {user}!",
      enabled: true,
      cooldownSec: 5,
      userCooldownSec: 20,
      level: "everyone",
      aliases: ["hello", "hey"],
      keywords: ["greetings"],
      count: 12,
      platforms: "twitch",
    },
    {
      id: "cmd-lurk",
      name: "lurk",
      response: "Lurk away.",
      enabled: false,
      cooldownSec: 0,
      userCooldownSec: 0,
      level: "sub",
      aliases: [],
      keywords: [],
      count: 3,
      platforms: "twitch",
    },
    {
      id: "cmd-deaths",
      name: "deaths",
      response: "{count} deaths",
      enabled: true,
      cooldownSec: 0,
      userCooldownSec: 0,
      level: "everyone",
      aliases: [],
      keywords: [],
      count: 7,
      counter: true,
      platforms: "twitch",
    },
  ];

  const TOKENS = [
    "{user}",
    "{touser}",
    "{count}",
    "{uptime}",
    "{game}",
    "{title}",
    "{followage}",
    "{amount}",
    "{1}",
    "{random.chatter}",
    "{random: a|b}",
    "{random: 1-20}",
  ];

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  /** Mount the page over a fake bot that records every command save. */
  async function mount(): Promise<{ page: HTMLDivElement; saves: unknown[] }> {
    let current: BotSnapshot = { ...IDLE_BOT, commands: COMMANDS };
    const saves: unknown[] = [];
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    window.streamCleric = {
      getSnapshot: async () => ({} as never),
      onEvent: () => () => undefined,
      botState: async () => current,
      botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
      botSaveCommand: async (command: unknown) => {
        saves.push(command);
        const next = command as BotSnapshot["commands"][number];
        current = { ...current, commands: current.commands.map((item) => (item.id === next.id ? { ...item, ...next } : item)) };
        return current;
      },
      botDeleteCommand: async () => current,
    } as unknown as StreamClericApi;
    await act(async () => {
      root?.render(createElement(BotView, { enabledIds: ["twitch"] }));
    });
    // The bot's first answer is one IPC round-trip away.
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    return { page: host, saves };
  }

  /** Click a control and let every promise the click started settle. */
  async function click(node: Element | null): Promise<void> {
    expect(node).not.toBeNull();
    await act(async () => {
      (node as HTMLElement).click();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
  }

  function field(page: HTMLElement, id: string): HTMLInputElement {
    const node = page.querySelector<HTMLInputElement>(`[data-testid="${id}"]`);
    expect(node, id).not.toBeNull();
    return node!;
  }

  /** The button in the Commands card whose whole text is `label`. */
  function button(page: HTMLElement, label: string): HTMLElement | null {
    return [...page.querySelectorAll<HTMLElement>('[data-testid="bot-commands"] button')].find((node) => node.textContent === label) ?? null;
  }

  async function openAdd(page: HTMLElement): Promise<void> {
    await click(page.querySelector('[data-testid="add-command"]'));
  }

  async function openEdit(page: HTMLElement, name: string): Promise<void> {
    const row = page.querySelector(`[data-testid="bot-command-row-${name}"]`);
    expect(row, name).not.toBeNull();
    await click(row!.querySelector("button"));
  }

  it("keeps Name, Response, platforms, and the Variables helper outside Advanced", async () => {
    const { page } = await mount();
    await openAdd(page);
    const advanced = page.querySelector<HTMLDetailsElement>('[data-testid="bot-command-advanced"]');
    expect(advanced).not.toBeNull();
    expect(advanced!.querySelector("summary")?.textContent).toBe("Advanced");

    // The basic fields render, and none of them are inside the expander.
    for (const id of ["bot-command-name", "bot-command-response", "bot-variables"]) {
      const node = page.querySelector(`[data-testid="${id}"]`);
      expect(node, id).not.toBeNull();
      expect(advanced!.contains(node)).toBe(false);
    }
    const platforms = page.querySelector('[data-testid="bot-commands"] .composer-targets');
    expect(platforms).not.toBeNull();
    expect(advanced!.contains(platforms)).toBe(false);

    // Everything a command rarely changes lives inside it, in this order.
    const order = ["bot-command-level", "bot-command-cooldown", "bot-command-user-cooldown", "bot-command-aliases", "bot-command-keywords"];
    for (const id of order) {
      const node = page.querySelector(`[data-testid="${id}"]`);
      expect(node, id).not.toBeNull();
      expect(advanced!.contains(node)).toBe(true);
    }
    const markup = advanced!.innerHTML;
    let last = -1;
    for (const id of order) {
      const at = markup.indexOf(`data-testid="${id}"`);
      expect(at, id).toBeGreaterThan(last);
      last = at;
    }
    // The notes that go with the new fields, and the keyword note that no
    // longer says "above" (the cooldown is two fields up now).
    const text = plain(page.textContent ?? "");
    expect(text).toContain("0 means no per-user limit.");
    expect(text).toContain("Other names that run this command, without the !.");
    expect(text).toContain("A keyword fires when that word or phrase appears in a normal message. The cooldown stops it repeating.");
    expect(text).not.toContain("The cooldown above stops it repeating.");
  });

  it("offers Regulars in the level select, between Everyone and Subscriber", async () => {
    const { page } = await mount();
    await openAdd(page);
    const select = page.querySelector<HTMLSelectElement>('[data-testid="bot-command-level"]');
    const options = [...(select?.options ?? [])].map((option) => option.value);
    expect(options).toEqual(["everyone", "regular", "sub", "vip", "mod", "broadcaster"]);
  });

  it("fills the new fields from the command being edited, and resets them for a new one", async () => {
    const { page } = await mount();
    await openEdit(page, "hi");
    expect(field(page, "bot-command-user-cooldown").value).toBe("20");
    expect(field(page, "bot-command-aliases").value).toBe("hello, hey");
    expect(field(page, "bot-command-keywords").value).toBe("greetings");
    expect(field(page, "bot-command-cooldown").value).toBe("5");
    expect(page.querySelector<HTMLSelectElement>('[data-testid="bot-command-level"]')?.value).toBe("everyone");

    // A command with the per-user limit off and no aliases shows its own values.
    await openEdit(page, "lurk");
    expect(field(page, "bot-command-user-cooldown").value).toBe("0");
    expect(field(page, "bot-command-aliases").value).toBe("");
    expect(page.querySelector<HTMLSelectElement>('[data-testid="bot-command-level"]')?.value).toBe("sub");

    // Cancel, then a new command starts from the form's defaults.
    await click(button(page, "Cancel"));
    expect(page.querySelector('[data-testid="bot-command-name"]')).toBeNull();
    await openAdd(page);
    expect(field(page, "bot-command-user-cooldown").value).toBe("15");
    expect(field(page, "bot-command-aliases").value).toBe("");
    expect(field(page, "bot-command-keywords").value).toBe("");
    expect(field(page, "bot-command-cooldown").value).toBe("5");
  });

  it("saves the entered per-user cooldown and parsed aliases, keeping enabled and count", async () => {
    const { page, saves } = await mount();
    await openEdit(page, "hi");
    act(() => setControl(field(page, "bot-command-user-cooldown"), "45"));
    act(() => setControl(field(page, "bot-command-aliases"), " buddy, , friend "));
    await click(button(page, "Save command"));

    expect(saves.length).toBe(1);
    const saved = saves[0] as BotSnapshot["commands"][number];
    expect(saved.id).toBe("cmd-hi");
    expect(saved.name).toBe("hi");
    expect(saved.userCooldownSec).toBe(45);
    expect(saved.aliases).toEqual(["buddy", "friend"]);
    expect(saved.keywords).toEqual(["greetings"]);
    expect(saved.cooldownSec).toBe(5);
    // The save still carries the row's live state: `enabled` is sent, and
    // `count` is left out so the bot keeps the row's own count.
    expect(saved.enabled).toBe(true);
    expect("count" in saved).toBe(false);
    expect(page.querySelector('[data-testid="bot-command-row-hi"] .bot-cmd-meta')?.textContent).toContain("12 uses");
  });

  it("saves a new command with the 15-second default and the aliases it was given", async () => {
    const { page, saves } = await mount();
    await openAdd(page);
    act(() => setControl(field(page, "bot-command-name"), "hype"));
    act(() => setControl(field(page, "bot-command-response"), "Hype train!"));
    act(() => setControl(field(page, "bot-command-aliases"), "letsgo, hype"));
    await click(button(page, "Save command"));

    expect(saves.length).toBe(1);
    const saved = saves[0] as (BotSnapshot["commands"][number] & { id?: string }) | undefined;
    expect(saved?.id).toBeUndefined();
    expect(saved?.name).toBe("hype");
    expect(saved?.response).toBe("Hype train!");
    expect(saved?.userCooldownSec).toBe(15);
    expect(saved?.aliases).toEqual(["letsgo", "hype"]);
    expect(saved?.enabled).toBe(true);
  });

  it("saves a cleared per-user cooldown as 0, which the engine reads as no limit", async () => {
    const { page, saves } = await mount();
    await openEdit(page, "hi");
    act(() => setControl(field(page, "bot-command-user-cooldown"), ""));
    await click(button(page, "Save command"));
    expect((saves[0] as BotSnapshot["commands"][number]).userCooldownSec).toBe(0);
  });

  it("lists every variable and inserts one where the cursor is", async () => {
    const { page, saves } = await mount();
    await openAdd(page);
    const section = page.querySelector<HTMLElement>('[data-testid="bot-variables"]');
    expect(section).not.toBeNull();
    const buttons = [...section!.querySelectorAll("button")];
    expect(buttons.map((node) => node.textContent)).toEqual(TOKENS);
    for (const node of buttons) expect(node.getAttribute("type")).toBe("button");
    const text = plain(section!.textContent ?? "");
    for (const what of [
      "who typed it",
      "the name after the command",
      "how many times this command has run",
      "how long the stream has been live",
      "the game or category being streamed",
      "the stream title",
      "how long the viewer has followed",
      "the first word after the command",
      "a random viewer in chat",
      "picks one of the choices",
      "a random number in the range",
    ]) {
      expect(text, what).toContain(what);
    }
    // {2} and {3} are named where {1} is explained.
    expect(text).toContain("{2}, {3}");

    const response = page.querySelector<HTMLTextAreaElement>('[data-testid="bot-command-response"]');
    expect(response).not.toBeNull();
    act(() => setControl(response, "Hello , welcome to the stream"));
    response!.focus();
    response!.setSelectionRange(6, 6);
    await click(buttons[0]!);
    expect(response!.value).toBe("Hello {user}, welcome to the stream");
    // Focus comes back and the caret sits just past the inserted token.
    expect(document.activeElement).toBe(response);
    expect(response!.selectionStart).toBe(12);
    expect(response!.selectionEnd).toBe(12);
    // Clicking a variable edits the draft; it never saves anything.
    expect(saves).toEqual([]);
  });

  it("appends a variable when the response field has not been focused", async () => {
    const { page } = await mount();
    await openAdd(page);
    const response = page.querySelector<HTMLTextAreaElement>('[data-testid="bot-command-response"]');
    expect(response).not.toBeNull();
    act(() => setControl(response, "Thanks "));
    const user = [...page.querySelectorAll<HTMLElement>('[data-testid="bot-variables"] button')].find((node) => node.textContent === "{user}");
    await click(user ?? null);
    expect(response!.value).toBe("Thanks {user}");
    expect(response!.selectionStart).toBe("Thanks {user}".length);
  });

  it("replaces the prose Variables disclosure with the helper", async () => {
    const { page } = await mount();
    await openAdd(page);
    const markup = plain(page.querySelector('[data-testid="bot-commands"]')!.innerHTML);
    expect(markup).not.toContain("<summary>Variables</summary>");
    expect(markup).not.toContain("is who typed it");
    // The helper is the only disclosure besides Advanced.
    expect([...page.querySelectorAll('[data-testid="bot-commands"] summary')].map((node) => node.textContent)).toEqual(["Advanced"]);
    // It sits under the Response, before the platform boxes.
    expect(place(markup, 'data-testid="bot-command-response"')).toBeLessThan(place(markup, 'data-testid="bot-variables"'));
    expect(place(markup, 'data-testid="bot-variables"')).toBeLessThan(place(markup, 'class="composer-targets"'));
  });

  it("renders the Counter checkbox and populates it from an edited counter command", async () => {
    const { page } = await mount();
    await openAdd(page);
    const box = field(page, "bot-command-counter");
    expect(box.type).toBe("checkbox");
    expect(box.checked).toBe(false);
    // A new command is a text command, not a counter.
    const text = plain(page.textContent ?? "");
    expect(text).toContain("The reply shows a number. Viewers type the command to see it; moderators change it with +, -, or = 5 after the command name.");

    await click(button(page, "Cancel"));
    await openEdit(page, "deaths");
    expect(field(page, "bot-command-counter").checked).toBe(true);
  });

  it("saves the entered counter flag and reads a counter row as a count", async () => {
    const { page, saves } = await mount();
    // A counter command's row meta reads "7 count", not "7 uses".
    expect(page.querySelector('[data-testid="bot-command-row-deaths"] .bot-cmd-meta')?.textContent).toContain("7 count");
    expect(page.querySelector('[data-testid="bot-command-row-hi"] .bot-cmd-meta')?.textContent).toContain("12 uses");

    await openEdit(page, "hi");
    expect(field(page, "bot-command-counter").checked).toBe(false);
    await click(field(page, "bot-command-counter"));
    expect(field(page, "bot-command-counter").checked).toBe(true);
    await click(button(page, "Save command"));

    expect(saves.length).toBe(1);
    const saved = saves[0] as BotSnapshot["commands"][number];
    expect(saved.counter).toBe(true);
  });
});

describe("Speech and Ask blocked-word links", () => {
  it("replaces the Speech word box and the Ask word box with a link to Chat → Safety", () => {
    const speech = renderToStaticMarkup(createElement(TtsView, {
      panel: {
        baseUrl: "http://127.0.0.1:17761",
        ok: true,
        error: "",
        state: null,
        shortcuts: { enabled: false, supported: true, detail: "" },
        mode: "builtin",
        builtin: { ...DEFAULT_BUILTIN_TTS, blockedWords: ["nope"] },
        speakers: [],
        library: { phase: "idle", received: 0, total: 0, message: "", installed: [] },
        catalog: [],
        characters: { folder: "", runtime: { phase: "idle", message: "", device: "", sizeMb: 0 }, voices: [], lastNote: "" },
      } satisfies TtsPanel,
      sharedBlocked: SHARED,
    }));
    expect(speech).toContain('data-testid="speech-blocked-words"');
    expect(speech).toContain('data-testid="open-safety-filters"');
    expect(speech).toContain("Open Chat → Safety");
    expect(speech).not.toContain("Bot → Moderation");
    expect(speech).not.toContain("Lines you already saved were copied there.");
    expect(speech).toContain("Speech is not skipping blocked words.");
    expect(speech).toContain('data-testid="tts-audience"');
    expect(speech).not.toContain('placeholder="comma separated"');

    const ask = renderToStaticMarkup(createElement(AskView, {
      sharedBlocked: SHARED,
      initial: {
        profiles: [{
          profile: newAskProfile("ask"),
          keySaved: false,
          hookSaved: false,
          voiceNote: "",
          spend: { spent: 0, remaining: null, warn: false },
          status: "",
          recall: { exchanges: 0, facts: [] },
        }],
        voices: [],
        message: "",
      },
    }));
    expect(ask).toContain('data-testid="ask-blocked-note"');
    expect(ask).toContain('data-testid="ask-open-safety-filters"');
    expect(ask).toContain("Open Chat → Safety");
    expect(ask).not.toContain("Bot → Moderation");
    expect(ask).toContain("Ask filters 2 shared blocked words.");
    expect(ask).not.toMatch(/Blocked words<textarea/);
    const askSource = fs.readFileSync("src/renderer/components/AskView.tsx", "utf8");
    expect(askSource).toContain("Pre-filter");
    expect(askSource).toContain("Canned lines");
  });
});

describe("the Moderation tab's filters editor", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  /** Mount BotView over a fake bot that records every filter and regulars save and answers with the next snapshot. */
  async function mount(patch: Partial<BotSnapshot> = {}): Promise<{ page: HTMLDivElement; saves: unknown[]; regularSaves: unknown[] }> {
    let current: BotSnapshot = { ...IDLE_BOT, ...patch };
    const saves: unknown[] = [];
    const regularSaves: unknown[] = [];
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    window.streamCleric = {
      getSnapshot: async () => ({} as never),
      onEvent: () => () => undefined,
      botState: async () => current,
      botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
      botSaveFilters: async (filters: unknown) => {
        saves.push(filters);
        current = { ...current, filters: { ...current.filters, ...(filters as Partial<BotSnapshot["filters"]>) } };
        return current;
      },
      botSaveRegulars: async (logins: unknown) => {
        regularSaves.push(logins);
        current = { ...current, regulars: logins as string[] };
        return current;
      },
      blockedWords: async () => SHARED,
    } as unknown as StreamClericApi;
    await act(async () => {
      root?.render(createElement(BotView, { enabledIds: ["twitch"] }));
    });
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    await act(async () => {
      host?.querySelector<HTMLButtonElement>('[data-testid="bot-tab-moderation"]')?.click();
    });
    return { page: host, saves, regularSaves };
  }

  function choose(element: HTMLSelectElement | null, value: string): void {
    expect(element).not.toBeNull();
    element!.value = value;
    element!.dispatchEvent(new Event("change", { bubbles: true }));
  }

  it("gives each rule the uniform shape: an Action select, a Timeout on Timeout, and thresholds on caps and symbols", async () => {
    const { page } = await mount();
    // Every rule has an Enabled toggle and an Action select.
    for (const id of ["links", "caps", "symbols"]) {
      expect(page.querySelector(`[data-testid="bot-filter-${id}-enabled"]`)).not.toBeNull();
      expect(page.querySelector(`[data-testid="bot-filter-${id}-action"]`)).not.toBeNull();
    }
    // Timeout is hidden while the action is Delete, and revealed for Timeout.
    expect(page.querySelector('[data-testid="bot-filter-links-timeout"]')).toBeNull();
    expect(page.querySelector('[data-testid="bot-filter-caps-timeout"]')).toBeNull();
    expect(page.querySelector('[data-testid="bot-filter-symbols-timeout"]')).toBeNull();
    // Caps and symbols expose their thresholds; links has none.
    for (const id of ["caps", "symbols"]) {
      expect(page.querySelector(`[data-testid="bot-filter-${id}-min-length"]`)).not.toBeNull();
      expect(page.querySelector(`[data-testid="bot-filter-${id}-max-percent"]`)).not.toBeNull();
    }
    expect(page.querySelector('[data-testid="bot-filter-links-min-length"]')).toBeNull();
    // The exempt footer appears once per rule, in the "regulars exempt" copy by default.
    expect(page.textContent?.match(/Moderators, the broadcaster, and regulars are exempt from this rule\./g)).toHaveLength(3);

    await act(async () => {
      choose(page.querySelector<HTMLSelectElement>('[data-testid="bot-filter-caps-action"]'), "timeout");
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(page.querySelector('[data-testid="bot-filter-caps-timeout"]')).not.toBeNull();
  });

  it("toggles links on with the current action and timeout preserved", async () => {
    const { page, saves } = await mount({
      filters: { ...IDLE_BOT.filters, links: { enabled: false, action: "timeout", timeoutSec: 99, exemptRegulars: true } },
    });
    await act(async () => {
      page.querySelector<HTMLInputElement>('[data-testid="bot-filter-links-enabled"]')?.click();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(saves).toEqual([{ links: { enabled: true, action: "timeout", timeoutSec: 99, exemptRegulars: true } }]);
  });

  it("saves a changed Action or Timeout as the whole rule object", async () => {
    const { page, saves } = await mount({
      filters: { ...IDLE_BOT.filters, caps: { ...IDLE_BOT.filters.caps, action: "timeout", timeoutSec: 45 } },
    });
    // Changing the timeout commits the whole caps rule, thresholds included.
    const timeout = page.querySelector<HTMLInputElement>('[data-testid="bot-filter-caps-timeout"]');
    expect(timeout).not.toBeNull();
    await act(async () => {
      setControl(timeout, "120");
      timeout?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(saves).toEqual([{ caps: { ...IDLE_BOT.filters.caps, action: "timeout", timeoutSec: 120 } }]);
  });

  it("shows the protection preset above the filters, with Off selected from the default filters", async () => {
    const { page } = await mount();
    const control = page.querySelector<HTMLElement>('[data-testid="bot-protection-preset"]');
    expect(control).not.toBeNull();
    expect(control?.querySelectorAll("button")).toHaveLength(5);
    // The default fixture has all three rules off, so Off is the derived level.
    expect(page.querySelector('[data-testid="bot-protection-preset-off"]')?.classList.contains("on")).toBe(true);
    expect(page.querySelector('[data-testid="bot-protection-preset-standard"]')?.classList.contains("on")).toBe(false);
    // Custom is shown but is never a choice.
    expect(page.querySelector<HTMLButtonElement>('[data-testid="bot-protection-preset-custom"]')?.disabled).toBe(true);
    expect(page.textContent).toContain("Protection level");
    expect(page.textContent).toContain("Standard is recommended for most streams.");
    // It sits in the Moderation panel above the filters editor.
    const panel = page.querySelector<HTMLElement>('[data-testid="bot-tab-panel-moderation"]');
    const presetAt = panel?.innerHTML.indexOf('data-testid="bot-protection-preset"') ?? -1;
    const filtersAt = panel?.innerHTML.indexOf('data-testid="bot-filters"') ?? -1;
    expect(presetAt).toBeGreaterThan(-1);
    expect(filtersAt).toBeGreaterThan(presetAt);
  });

  it("saves a clicked level as one standard patch and selects Standard", async () => {
    const { page, saves } = await mount();
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-protection-preset-standard"]')?.click();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(saves).toEqual([
      {
        links: { enabled: true, action: "timeout", timeoutSec: 120 },
        caps: { enabled: true, action: "timeout", timeoutSec: 60, minLength: 16, maxPercent: 80 },
        symbols: { enabled: true, action: "timeout", timeoutSec: 60, minLength: 16, maxPercent: 70 },
        presetDecided: true,
      },
    ]);
    expect(page.querySelector('[data-testid="bot-protection-preset-standard"]')?.classList.contains("on")).toBe(true);
    expect(page.querySelector('[data-testid="bot-protection-preset-off"]')?.classList.contains("on")).toBe(false);
  });

  it("shows Custom selected and disabled when the rules match no level", async () => {
    const { page } = await mount({
      filters: { ...IDLE_BOT.filters, caps: { ...IDLE_BOT.filters.caps, enabled: true } },
    });
    const custom = page.querySelector<HTMLButtonElement>('[data-testid="bot-protection-preset-custom"]');
    expect(custom?.classList.contains("on")).toBe(true);
    expect(custom?.disabled).toBe(true);
    expect(page.querySelector('[data-testid="bot-protection-preset-off"]')?.classList.contains("on")).toBe(false);
  });

  it("renders the Regulars section with the fixture list", async () => {
    const { page } = await mount({ regulars: ["ace", "bob"] });
    const section = page.querySelector('[data-testid="bot-regulars"]');
    expect(section).not.toBeNull();
    expect(section?.textContent).toContain("Regulars");
    expect(section?.textContent).toContain("ace");
    expect(section?.textContent).toContain("bob");
    expect(page.querySelector('[data-testid="bot-regular-remove-ace"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-regular-remove-bob"]')).not.toBeNull();
  });

  it("adds a regular through botSaveRegulars with the name trimmed and lowercased", async () => {
    const { page, regularSaves } = await mount({ regulars: ["ace"] });
    setControl(page.querySelector<HTMLInputElement>('[data-testid="bot-regulars-input"]'), "  Bob ");
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-regulars-add"]')?.click();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(regularSaves).toEqual([["ace", "bob"]]);
  });

  it("removes a regular through botSaveRegulars", async () => {
    const { page, regularSaves } = await mount({ regulars: ["ace", "bob"] });
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-regular-remove-ace"]')?.click();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(regularSaves).toEqual([["bob"]]);
  });

  it("saves the whole rule with exemptRegulars off and changes the footer copy", async () => {
    const { page, saves } = await mount();
    const toggle = page.querySelector<HTMLInputElement>('[data-testid="bot-filter-links-exempt-regulars"]');
    expect(toggle).not.toBeNull();
    await act(async () => {
      toggle?.click();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(saves).toEqual([{ links: { ...IDLE_BOT.filters.links, exemptRegulars: false } }]);
    // Only the links rule changed its copy; caps and symbols keep the on copy.
    expect(page.textContent?.match(/Moderators and the broadcaster are exempt from this rule\./g)).toHaveLength(1);
    expect(page.textContent?.match(/Moderators, the broadcaster, and regulars are exempt from this rule\./g)).toHaveLength(2);
  });

  it("saves the blacklist exemption flag alone", async () => {
    const { page, saves } = await mount();
    await act(async () => {
      page.querySelector<HTMLInputElement>('[data-testid="bot-filter-blacklist-exempt-regulars"]')?.click();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(saves).toEqual([{ blacklistExemptRegulars: false }]);
  });
});

describe("the Moderation tab's panels", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  it("renders each panel's distinctive content from the snapshot", async () => {
    const snapshot = {
      modLog: [
        { id: "m1", platform: "twitch", channel: "examplechannel", timestamp: 1, action: "timeout", actor: "modbot", target: "viewer", durationSeconds: 10, reason: "", summary: "Timed out viewer for 10 minutes" },
      ],
      unbanRequests: [{ id: "r1", userId: "u1", userLogin: "bannedviewer", userName: "BannedViewer", text: "Sorry, let me back in.", createdAt: 1 }],
      chatSettings: { slowMode: true, slowModeWaitSeconds: 30, followerMode: false, followerModeDurationMinutes: 0, subscriberMode: false, emoteMode: false, uniqueChatMode: false, nonModeratorChatDelay: false, nonModeratorChatDelaySeconds: null },
      shieldMode: { active: true, moderatorName: "modbot", lastActivatedAt: null },
      blockedTerms: [{ id: "t1", text: "spam", createdAt: 1, expiresAt: null }],
      auth: { loggedIn: true, login: "examplechannel", userId: "123", scopes: ["moderator:manage:chat_settings", "moderator:manage:shield_mode", "moderator:manage:unban_requests", "moderator:manage:blocked_terms"], missingScopes: [], clientIdSet: true },
      status: { twitch: { state: "idle", detail: "" }, youtube: { state: "idle", detail: "" }, kick: { state: "idle", detail: "" }, rumble: { state: "idle", detail: "" }, overlay: overlayEndpoint(false, "127.0.0.1", 4777) },
      settings: { feed: { modLog: true } },
    };
    window.streamCleric = {
      getSnapshot: async () => snapshot,
      onEvent: () => () => undefined,
      botState: async () => ({
        ...IDLE_BOT,
        log: [{ t: 4, action: "command", user: "ace", text: "!hello", by: "bot" }],
        changes: [{ t: 5, area: "commands", op: "add", name: "hello", via: "desk" }],
      }),
      botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
      blockedWords: async () => SHARED,
    } as unknown as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(BotView, { enabledIds: ["twitch"] }));
    });
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    expect(host.querySelector('[data-testid="shield-mode"]')?.textContent).toContain("Shield mode is on");
    expect(host.querySelector('[data-testid="unban-queue"]')?.textContent).toContain("BannedViewer");
    // One Activity view holds the platform row, the bot's own row, and the
    // change row; the old separate Bot activity card is not here too.
    const activity = host.querySelector('[data-testid="bot-log"]');
    expect(activity?.textContent).toContain("Timed out viewer for 10 minutes");
    expect(activity?.textContent).toContain("!hello");
    expect(activity?.textContent).toContain("Command added: !hello · via the app");
    expect(host.querySelector('[data-testid="bot-activity"]')).toBeNull();
    expect(host.querySelector('[data-testid="chat-settings"]')?.textContent).toContain("Slow mode");
    expect(host.querySelector('[data-testid="blocked-terms"]')?.textContent).toContain("spam");
  });
});

describe("one shared settings store, two views", () => {
  let roots: Root[] = [];
  let hosts: HTMLDivElement[] = [];

  afterEach(() => {
    for (const root of roots) act(() => root.unmount());
    roots = [];
    hosts = [];
    delete window.streamCleric;
  });

  it("sends the same filters save from the Bot tab and from the Safety rail", async () => {
    const filterSaves: unknown[] = [];
    const bridge = {
      getSnapshot: async () => ({} as never),
      onEvent: () => () => undefined,
      botState: async () => IDLE_BOT,
      botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
      botSaveFilters: async (filters: unknown) => {
        filterSaves.push(filters);
        return IDLE_BOT;
      },
      blockedWords: async () => SHARED,
      saveBlockedWords: async (next: unknown) => next,
    } as unknown as StreamClericApi;
    window.streamCleric = bridge;

    const mountOne = async (element: ReturnType<typeof createElement>): Promise<HTMLDivElement> => {
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      roots.push(root);
      hosts.push(host);
      await act(async () => {
        root.render(element);
      });
      for (let i = 0; i < 5; i += 1) {
        await act(async () => {
          await Promise.resolve();
        });
      }
      return host;
    };

    const bot = await mountOne(createElement(BotView, { enabledIds: ["twitch"] }));
    await act(async () => {
      bot.querySelector<HTMLButtonElement>('[data-testid="bot-tab-moderation"]')?.click();
    });
    await act(async () => {
      bot.querySelector<HTMLInputElement>('[data-testid="bot-filter-links-enabled"]')?.click();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });

    const rail = await mountOne(createElement(SafetyRail, {
      enabledIds: ["twitch"],
      modLog: { actions: [], enabled: true, twitchMissingReadScopes: false, youtubeConnected: false },
      unbanQueue: { requests: [], canResolve: true },
      modSettings: { settings: null, shield: null, canManageSettings: true, canManageShield: true },
      blockedTerms: { terms: [], canManage: true },
    }));
    await act(async () => {
      rail.querySelector<HTMLInputElement>('[data-testid="bot-filter-links-enabled"]')?.click();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });

    expect(filterSaves).toHaveLength(2);
    expect(filterSaves[0]).toEqual({ links: { enabled: true, action: "delete", timeoutSec: 30, exemptRegulars: true } });
    expect(filterSaves[1]).toEqual(filterSaves[0]);
  });
});
