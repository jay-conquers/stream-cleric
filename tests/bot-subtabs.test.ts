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
import { commandAudienceLabel } from "../src/renderer/components/bot-editors";
import { Composer } from "../src/renderer/components/Composer";
import { TtsView } from "../src/renderer/components/TtsView";
import type { StreamClericApi } from "../src/shared/api";
import { newAskProfile } from "../src/shared/ask-ai";
import type { SharedBlockedWords } from "../src/shared/blocked-words";
import { defaultChatOverlayFile } from "../src/shared/chat-overlay";
import { botAnchorFrom } from "../src/shared/desk-tabs";
import { overlayEndpoint } from "../src/shared/overlay-address";
import { defaultOptionalNotices } from "../src/shared/optional-counts";
import { twitchLink, youtubeLink } from "../src/shared/send-targets";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import type { TtsPanel } from "../src/shared/tts";
import { emptyTwitchPinState } from "../src/shared/twitch-pins";
import type { AppSnapshot, Settings } from "../src/shared/types";

/**
 * Bot is one page: the command sections, then the automation sections, with a
 * pointer to Chat → Safety at the end, and no sub-nav between them. A link
 * that still names one of the old panes (commands, automation, moderation)
 * lands on the part of the page that pane held.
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
  'data-testid="mod-log"',
  'data-testid="bot-filters"',
  'data-testid="bot-activity"',
];

/** The page's markup on one render. Twitch is on, so every section it gates is there. */
function bot(props: Partial<ComponentProps<typeof BotView>> = {}): string {
  return renderToStaticMarkup(createElement(BotView, {
    enabledIds: ["twitch"],
    onOpenEvents: () => undefined,
    onOpenSpeech: () => undefined,
    onOpenAsk: () => undefined,
    ...props,
  }));
}

/** Where a marker first appears in the markup. The marker has to be there. */
function place(html: string, marker: string): number {
  const at = html.indexOf(marker);
  expect(at, marker).toBeGreaterThan(-1);
  return at;
}

describe("the Bot page", () => {
  it("is one page: the command sections, then the automation sections, and no sub-nav", () => {
    const html = bot();
    // There are no panes to switch between, so the sub-nav and its buttons are gone.
    expect(html).not.toContain('data-testid="bot-sub"');
    expect(html).not.toContain("bot-pane-");
    expect(html).not.toContain("bot-sub");
    // The connection header and the mode line are as they were.
    expect(html).toContain('data-testid="bot-connection"');
    expect(html).toContain("Not connected. The bot is on this computer.");
    expect(html).toContain('data-testid="bot-status"');
    // The command sections: the list of other chat commands and their jumps, the commands, and the export actions.
    expect(html).toContain('data-testid="other-chat-commands"');
    expect(html).toContain("edited on this page");
    expect(html).not.toContain("These are set somewhere else.");
    expect(html).toContain('data-testid="jump-shoutout"');
    expect(html).toContain("!so · Shoutouts");
    expect(html).toContain('data-testid="jump-tts"');
    expect(html).toContain('data-testid="jump-ask"');
    expect(html).toContain('data-testid="jump-actions"');
    expect(html).toContain('data-testid="bot-commands"');
    expect(html).toContain('data-testid="add-command"');
    expect(html).toContain('data-testid="bot-quotes"');
    expect(html).toContain('data-testid="bot-download-config"');
    expect(html).toContain('data-testid="bot-mod-portal"');
    expect(html).toContain("Open mod portal");
    expect(html).not.toContain("<summary>Connection</summary>");
    expect(html).not.toContain('data-testid="bot-open-accounts"');
    expect(html).not.toContain("Post as me");
    // The automation sections are on the same page now, with everything they had.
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
    // Commands come first, the way its pane opened first, and the automation sections follow it.
    const otherCommands = place(html, 'data-testid="other-chat-commands"');
    const commands = place(html, 'data-testid="bot-commands"');
    const quotes = place(html, 'data-testid="bot-quotes"');
    const download = place(html, 'data-testid="bot-download-config"');
    const shoutouts = place(html, 'data-testid="shoutouts"');
    const thankViewers = place(html, 'data-testid="thank-viewers-link"');
    const timers = place(html, "Chat timers");
    expect(otherCommands).toBeLessThan(commands);
    expect(commands).toBeLessThan(quotes);
    expect(quotes).toBeLessThan(download);
    expect(download).toBeLessThan(shoutouts);
    expect(shoutouts).toBeLessThan(thankViewers);
    expect(thankViewers).toBeLessThan(timers);
  });

  it("shows each half's empty state while the bot's first answer is still on its way", () => {
    // The first render is IDLE_BOT: no snapshot has arrived yet.
    const html = bot();
    expect(html).toContain("Starting the bot…");
    expect(html).toContain("No commands yet.");
    expect(html).toContain("No quotes yet.");
    expect(html).toContain("No hooks yet.");
    expect(html).toContain("Shoutout line");
    expect(html).toContain("New timer");
  });

  it("keeps the pointer to Chat → Safety on the page, and leaves the moderation tools out", () => {
    const html = bot();
    expect(html).toContain('data-testid="bot-moderation-moved"');
    expect(html).toContain("Moderation moved. Shield mode, chat settings, blocked terms, unban requests, and the mod log now live in Chat → Safety.");
    expect(html).toContain('data-testid="bot-open-safety"');
    expect(html).toContain("Open Safety");
    // The pointer is the end of the page, after the automation sections.
    expect(place(html, "New timer")).toBeLessThan(place(html, 'data-testid="bot-moderation-moved"'));
    for (const panel of MODERATION_PANELS) expect(html).not.toContain(panel);
  });

  it("opens the Safety rail from the pointer", async () => {
    const opened: number[] = [];
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(createElement(BotView, { enabledIds: ["twitch"], onOpenSafety: () => opened.push(1) }));
      });
      const pointer = host.querySelector<HTMLButtonElement>('[data-testid="bot-open-safety"]');
      expect(pointer).not.toBeNull();
      await act(async () => {
        pointer?.click();
      });
      expect(opened).toEqual([1]);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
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

  it("names sections the page has", () => {
    const html = bot();
    expect(html).toMatch(/data-testid="bot-moderation-moved"[^>]*data-bot-anchor="moderation"/);
    // The automation sections sit in one group, so a link to Automation has a start to land on.
    const group = html.match(/<div class="bot-group" data-bot-anchor="automation">/);
    expect(group).not.toBeNull();
    expect(place(html, 'data-bot-anchor="automation"')).toBeLessThan(place(html, 'data-testid="shoutouts"'));
    expect(place(html, 'data-testid="shoutouts"')).toBeLessThan(place(html, 'data-testid="thank-viewers-link"'));
  });

  it("is what App's openBot still takes, with no pane state left", () => {
    const app = fs.readFileSync("src/renderer/App.tsx", "utf8");
    expect(app).toMatch(
      /function openBot\(pane: BotPane, anchor\?: string\): void \{\s*allowAskLeave\(\(\) => \{\s*setBotAnchor\(botAnchorFrom\(pane, anchor\)\);\s*setView\("bot"\);\s*\}\);\s*\}/,
    );
    expect(app).toContain("anchor={botAnchor}");
    expect(app).toContain("onAnchorHandled={clearBotAnchor}");
    expect(app).toContain("onPane={openBot}");
    expect(app).not.toContain("botPane");
    expect(app).not.toMatch(/\bpane=\{/);
    // The pointer's action is still the rail with no section named.
    expect(app).toContain("onOpenSafety={() => openSafety()}");
    expect(app).not.toContain('openBot("moderation"');
    // The pane list is gone with the sub-nav.
    const tabs = fs.readFileSync("src/shared/desk-tabs.ts", "utf8");
    expect(tabs).not.toContain("BOT_PANES");
    expect(fs.readFileSync("src/renderer/components/BotView.tsx", "utf8")).not.toContain("BOT_PANES");
    expect(fs.readFileSync("src/renderer/components/BotView.tsx", "utf8")).not.toContain("SubNav");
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

  it("scrolls to the section a cold link names once the page has rendered, then hands the anchor back", async () => {
    // Bot was just switched to, so the page mounted with this anchor: every section is there on its first render.
    const { page, link, handled } = await mount("shoutouts");
    const shoutouts = page.querySelector('[data-testid="shoutouts"]');
    expect(shoutouts).not.toBeNull();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "start" });
    expect(scrollIntoView!.mock.instances[0]).toBe(shoutouts);
    expect(handled()).toBe(1);

    // An old link to Moderation lands on the pointer, not on a blank page.
    const pointer = page.querySelector('[data-testid="bot-moderation-moved"]');
    expect(pointer).not.toBeNull();
    await act(async () => {
      link("moderation");
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(scrollIntoView!.mock.instances[1]).toBe(pointer);
    expect(handled()).toBe(2);

    // An old link to Automation with no section named lands where its sections start.
    const group = page.querySelector('[data-bot-anchor="automation"]');
    expect(group).not.toBeNull();
    await act(async () => {
      link("automation");
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(3);
    expect(scrollIntoView!.mock.instances[2]).toBe(group);
    expect(handled()).toBe(3);

    // Handing the anchor back is what lets the same link fire again.
    await act(async () => {
      link("shoutouts");
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(4);
    expect(scrollIntoView!.mock.instances[3]).toBe(shoutouts);
    expect(handled()).toBe(4);
  });

  it("does nothing with no anchor, which is how the page opens from its tab", async () => {
    const { handled } = await mount(null);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(handled()).toBe(0);
  });

  it("counts a link as handled when Twitch being off leaves its section out", async () => {
    const { page, handled } = await mount("shoutouts", ["youtube"]);
    expect(page.querySelector('[data-testid="shoutouts"]')).toBeNull();
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(handled()).toBe(1);
  });
});

describe("the Shoutouts jump on the Bot page", () => {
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
  });

  /** The page under App's wiring for a jump: the old pane name becomes an anchor, which the page scrolls to and hands back. */
  function Page({ twitch }: { twitch: boolean }) {
    const [anchor, setAnchor] = useState<string | null>(null);
    return createElement(BotView, {
      enabledIds: twitch ? ["twitch"] : ["youtube"],
      anchor,
      onAnchorHandled: () => setAnchor(null),
      onPane: (pane, next) => setAnchor(botAnchorFrom(pane, next)),
    });
  }

  async function open(twitch: boolean): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(Page, { twitch }));
    });
    return host;
  }

  it("is a scroll on this page, to the Shoutouts section, and it fires again", async () => {
    const page = await open(true);
    const shoutouts = page.querySelector('[data-testid="shoutouts"]');
    expect(shoutouts).not.toBeNull();
    const jump = (): HTMLButtonElement | null => page.querySelector<HTMLButtonElement>('[data-testid="jump-shoutout"]');
    expect(scrollIntoView).not.toHaveBeenCalled();
    await act(async () => {
      jump()?.click();
    });
    // Bot stays open: nothing is switched, the same page is scrolled.
    expect(page.querySelector('[data-testid="bot-commands"]')).not.toBeNull();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView!.mock.instances[0]).toBe(shoutouts);
    // The anchor was handed back once it landed, so a second click scrolls again.
    await act(async () => {
      jump()?.click();
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(scrollIntoView!.mock.instances[1]).toBe(shoutouts);
  });

  it("lands where the automation sections start when Twitch being off leaves Shoutouts out", async () => {
    // Opening the old Automation pane used to land at its top, which is the next section when there is no Shoutouts card.
    const page = await open(false);
    expect(page.querySelector('[data-testid="shoutouts"]')).toBeNull();
    const group = page.querySelector('[data-bot-anchor="automation"]');
    expect(group).not.toBeNull();
    expect(group!.querySelector('[data-testid="shoutouts"]')).toBeNull();
    expect(group!.querySelector('[data-testid="thank-viewers-link"]')).not.toBeNull();
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="jump-shoutout"]')?.click();
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView!.mock.instances[0]).toBe(group);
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
    tabs: { hidden: [] },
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

  it("opens from its tab at the top with both halves on it and no sub-nav", async () => {
    const page = await openBotTab();
    expect(page.querySelector('[data-testid="bot-sub"]')).toBeNull();
    expect(page.querySelector('[data-testid="bot-pane-commands"]')).toBeNull();
    expect(page.querySelector('[data-testid="bot-commands"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-quotes"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="shoutouts"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="thank-viewers-link"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="bot-moderation-moved"]')).not.toBeNull();
    // Opening by tab names no section, so the page is not scrolled anywhere.
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("lands the Shoutouts jump on the Shoutouts section of the open page", async () => {
    const page = await openBotTab();
    const shoutouts = page.querySelector('[data-testid="shoutouts"]');
    expect(shoutouts).not.toBeNull();
    const jump = (): HTMLButtonElement | null => page.querySelector<HTMLButtonElement>('[data-testid="jump-shoutout"]');
    await act(async () => {
      jump()?.click();
    });
    // The jump names pane automation with anchor shoutouts: Bot stays open and the page scrolls to that section.
    expect(page.querySelector('[data-testid="desk-tab-bot"]')!.classList.contains("on")).toBe(true);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView!.mock.instances[0]).toBe(shoutouts);
    // The anchor was handed back, so the jump works again from wherever the page was scrolled to.
    await act(async () => {
      jump()?.click();
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(scrollIntoView!.mock.instances[1]).toBe(shoutouts);
  });

  it("opens the Chat view's Safety rail from the pointer", async () => {
    const page = await openBotTab();
    expect(page.querySelector('[data-testid="safety-rail"]')).toBeNull();
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="bot-open-safety"]')?.click();
    });
    // The Chat view with its rail open replaced Bot, and the Bot tab is no longer the one that is on.
    expect(page.querySelector('[data-testid="bot-connection"]')).toBeNull();
    expect(page.querySelector('[data-testid="safety-rail"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="desk-tab-chat"]')!.classList.contains("on")).toBe(true);
    expect(page.querySelector('[data-testid="desk-tab-bot"]')!.classList.contains("on")).toBe(false);
  });
});

describe("command audience labels", () => {
  it("prints saved permission words instead of the stored codes", () => {
    expect(commandAudienceLabel("everyone")).toBe("Everyone");
    expect(commandAudienceLabel("sub")).toBe("Subscriber");
    expect(commandAudienceLabel("vip")).toBe("VIP");
    expect(commandAudienceLabel("mod")).toBe("Moderator");
    expect(commandAudienceLabel("broadcaster")).toBe("Broadcaster");
    expect(commandAudienceLabel("founder")).toBe("founder");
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
