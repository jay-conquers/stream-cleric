// @vitest-environment happy-dom
import { act, useState } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import fs from "node:fs";
import path from "node:path";
import { createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newAskProfile } from "../src/shared/ask-ai";
import type { AppSnapshot, AppEvent, ModAction } from "../src/shared/types";
import type { StreamClericApi } from "../src/shared/api";
import type { Settings } from "../src/shared/types";
import { defaultChatOverlayFile } from "../src/shared/chat-overlay";
import { defaultOptionalNotices } from "../src/shared/optional-counts";
import { overlayEndpoint } from "../src/shared/overlay-address";
import { emptyTwitchPinState } from "../src/shared/twitch-pins";
import type { SharedBlockedWords } from "../src/shared/blocked-words";
import { App } from "../src/renderer/App";
import { AskView } from "../src/renderer/components/AskView";
import { BotView, IDLE_BOT } from "../src/renderer/components/BotView";
import { SafetyRail, type SafetySection } from "../src/renderer/components/SafetyRail";
import { TtsView } from "../src/renderer/components/TtsView";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import type { TtsPanel } from "../src/shared/tts";

/**
 * Moderation is one Safety rail on the Chat view now (the Bot panel's
 * Moderation pane is gone). These pin what moved and where: the rail holds
 * the panels, a jump lands on its section, the rail alone edits the shared
 * blocked-words list, and every old link to Bot → Moderation leads here.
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

const MOD_LOG = { actions: [] as ModAction[], enabled: true, twitchMissingReadScopes: false, youtubeConnected: false };
const MOD_SETTINGS = { settings: null, shield: null, canManageSettings: true, canManageShield: true };
const UNBAN = { requests: [], canResolve: true };
const BLOCKED = { terms: [], canManage: true };

function rail(patch: Partial<ComponentProps<typeof SafetyRail>> = {}): ComponentProps<typeof SafetyRail> {
  return { enabledIds: ["twitch"], modLog: MOD_LOG, unbanQueue: UNBAN, modSettings: MOD_SETTINGS, blockedTerms: BLOCKED, ...patch };
}

function markup(props: Partial<ComponentProps<typeof SafetyRail>> = {}): string {
  return renderToStaticMarkup(createElement(SafetyRail, rail(props)));
}

function action(platform: "twitch" | "youtube", summary: string): ModAction {
  return { id: `${platform}-${summary}`, platform, channel: "examplechannel", timestamp: 1, action: "timeout", actor: "modbot", target: "viewer", durationSeconds: 10, reason: "", summary };
}

describe("the Safety rail on the Chat view", () => {
  it("holds every moderation panel with Twitch on, in order, with Shield mode pinned above the scrolling part", () => {
    const html = markup();
    expect(html).toContain('data-testid="safety-rail"');
    expect(html).toContain('class="safety-title">Safety<');
    for (const panel of ['data-testid="shield-mode"', 'data-testid="unban-queue"', 'data-testid="mod-log"', 'data-testid="chat-settings"', 'data-testid="blocked-terms"', 'data-testid="bot-filters"']) {
      expect(html).toContain(panel);
    }
    expect(html).toContain("Moderation rules");
    // The section ids a jump can name, each on a focusable wrapper of its own.
    for (const id of ["safety-shield", "safety-unban", "safety-mod-log", "safety-filters"]) {
      expect(html).toMatch(new RegExp(`<section class="safety-section[^"]*" id="${id}" tabindex="-1">`));
    }

    // Shield, unban queue, mod log, then the rules group: chat settings, blocked terms, filters.
    const at = (needle: string): number => {
      const index = html.indexOf(needle);
      expect(index, needle).toBeGreaterThan(-1);
      return index;
    };
    const body = at('class="safety-body"');
    expect(at('id="safety-shield"')).toBeLessThan(body);
    for (const panel of ['data-testid="unban-queue"', 'data-testid="mod-log"', "Moderation rules", 'data-testid="chat-settings"', 'data-testid="blocked-terms"', 'data-testid="bot-filters"']) {
      expect(at(panel)).toBeGreaterThan(body);
    }
    const ordered = ['data-testid="unban-queue"', 'data-testid="mod-log"', "Moderation rules", 'data-testid="chat-settings"', 'data-testid="blocked-terms"', 'data-testid="bot-filters"'].map(at);
    expect(ordered).toEqual(ordered.slice().sort((a, b) => a - b));
    // The pinned block is outside the part that scrolls, and ends where that part starts.
    expect(html.indexOf('id="safety-shield"')).toBeLessThan(html.indexOf('data-testid="shield-mode"'));
    expect(html.indexOf('data-testid="shield-mode"')).toBeLessThan(body);
  });

  it("keeps the mod log and the filters with Twitch off, and leaves out the four Twitch panels", () => {
    const html = markup({ enabledIds: ["youtube"], modLog: { ...MOD_LOG, actions: [action("twitch", "twitch timeout"), action("youtube", "youtube timeout")] } });
    for (const panel of ['data-testid="shield-mode"', 'data-testid="unban-queue"', 'data-testid="chat-settings"', 'data-testid="blocked-terms"']) {
      expect(html).not.toContain(panel);
    }
    for (const id of ["safety-shield", "safety-unban"]) expect(html).not.toContain(`id="${id}"`);
    expect(html).toContain('data-testid="mod-log"');
    expect(html).toContain("youtube timeout");
    expect(html).not.toContain("twitch timeout");
    expect(html).toContain('data-testid="bot-filters"');
    expect(html).toContain('id="safety-filters"');
    expect(html).toContain("Moderation rules");
  });

  it("hands each panel the state and the permission it is given", () => {
    const on = markup({
      modLog: { ...MOD_LOG, twitchMissingReadScopes: true },
      unbanQueue: { requests: [], canResolve: false },
      modSettings: { settings: null, shield: { active: true, lastActivatedAt: null, moderatorName: "modbot" }, canManageSettings: false, canManageShield: false },
      blockedTerms: { terms: [], canManage: false },
    });
    expect(on).toContain("Shield mode is <strong>on</strong>");
    expect(on).toContain("turned on by modbot");
    expect(on).toContain("Log in again to turn Shield mode on and off from here.");
    expect(on).toContain("Log in again to decide these requests from here.");
    expect(on).toContain("Log in again to record Twitch timeouts and bans.");
    expect(on).toContain("Log in again to change slow mode and the other chat settings from here.");
    expect(on).toContain("Log in again to change this list from here. You can still read it.");
    // The feed's own switch still governs the log, as it did under Bot.
    expect(markup({ modLog: { ...MOD_LOG, enabled: false } })).toContain("Mod log is off.");
    expect(on).not.toContain("Mod log is off.");
  });
});

describe("a jump to a Safety section", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  let scrollIntoView: ReturnType<typeof vi.fn> | null = null;

  beforeEach(() => {
    // happy-dom does not scroll. Record what the section is asked to do instead.
    scrollIntoView = vi.fn();
    (HTMLElement.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = scrollIntoView;
  });

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  async function mount(section: SafetySection | null): Promise<{ page: HTMLDivElement; jump: (next: SafetySection | null) => void; handled: () => number }> {
    let handled = 0;
    let jump: (next: SafetySection | null) => void = () => undefined;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(function FocusHarness() {
        const [focus, setFocus] = useState<SafetySection | null>(section);
        jump = setFocus;
        return createElement(SafetyRail, rail({ focus, onFocusHandled: () => {
          handled += 1;
          setFocus(null);
        } }));
      }));
    });
    return { page: host, jump, handled: () => handled };
  }

  it("puts the section in view and moves the keyboard to it, then lets the section go", async () => {
    const { page, jump, handled } = await mount(null);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(handled()).toBe(0);

    await act(async () => {
      jump("filters");
    });
    const filters = page.querySelector<HTMLElement>("#safety-filters");
    expect(filters).not.toBeNull();
    expect(filters!.tabIndex).toBe(-1);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "start" });
    expect(scrollIntoView!.mock.instances[0]).toBe(filters);
    expect(document.activeElement).toBe(filters);
    expect(handled()).toBe(1);

    // The section was handed back, so a jump to another section fires again.
    const log = page.querySelector<HTMLElement>("#safety-mod-log");
    expect(log).not.toBeNull();
    await act(async () => {
      jump("mod-log");
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(scrollIntoView!.mock.instances[1]).toBe(log);
    expect(document.activeElement).toBe(log);
    expect(handled()).toBe(2);

    // The pinned Shield block and the unban queue are sections too.
    for (const [index, id] of ["safety-shield", "safety-unban"].entries()) {
      const section = page.querySelector<HTMLElement>(`#${id}`);
      expect(section).not.toBeNull();
      await act(async () => {
        jump(id.slice("safety-".length) as SafetySection);
      });
      expect(scrollIntoView!.mock.instances[index + 2]).toBe(section);
      expect(document.activeElement).toBe(section);
    }
    expect(handled()).toBe(4);
  });

  it("counts a jump as handled when Twitch gating leaves the section out", async () => {
    let handled = 0;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(SafetyRail, rail({
        enabledIds: ["youtube"],
        focus: "unban",
        onFocusHandled: () => {
          handled += 1;
        },
      })));
    });
    expect(host.querySelector("#safety-unban")).toBeNull();
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(handled).toBe(1);
  });
});

describe("the shared blocked-words list", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  const listeners = new Set<(event: AppEvent) => void>();

  function setValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    listeners.clear();
    delete window.streamCleric;
  });

  it("is loaded and saved by the rail, which follows the bot and always saves with the migration flag", async () => {
    const saved: SharedBlockedWords[] = [];
    let loads = 0;
    const bot = { ...IDLE_BOT, status: "Listening as modbot." };
    window.streamCleric = {
      onEvent: (listener: (event: AppEvent) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      botState: async () => bot,
      botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
      blockedWords: () => {
        loads += 1;
        return Promise.resolve(SHARED);
      },
      saveBlockedWords: async (next: SharedBlockedWords) => {
        saved.push(next);
        return next;
      },
    } as unknown as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(SafetyRail, rail()));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(loads).toBe(1);
    // The shared list reached the editor: its words, and the switch each feature has.
    expect(host.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("slur\nnope");
    expect(host.querySelector<HTMLInputElement>("#blocked-toggle-bot")?.checked).toBe(true);
    expect(host.querySelector<HTMLInputElement>("#blocked-toggle-speech")?.checked).toBe(false);
    expect(host.querySelector<HTMLInputElement>("#blocked-toggle-ask")?.checked).toBe(true);

    // The filters come from the bot snapshot the rail loaded.
    const links = [...host.querySelectorAll<HTMLInputElement>("label.check-row input[type=checkbox]")];
    expect(links.some((box) => box.parentElement?.textContent?.includes("Delete links unless a mod used !permit") && !box.checked)).toBe(true);

    // A bot push reaches the rail: the links filter turns on.
    act(() => {
      for (const listener of listeners) listener({ type: "bot", snapshot: { ...bot, filters: { ...bot.filters, links: { ...bot.filters.links, enabled: true } } } } as AppEvent);
    });
    expect(links.find((box) => box.parentElement?.textContent?.includes("Delete links unless a mod used !permit"))?.checked).toBe(true);

    // Editing and saving goes through the shared list, with the migration flag, and keeps each switch.
    const words = host.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => {
      setValue(words, "slur\nnope\nspam");
    });
    await act(async () => {
      [...host!.querySelectorAll("button")].find((button) => button.textContent === "Save blocked words")?.click();
    });
    // The editor gives a new word the list's shared action, here the one "slur" and "nope" tie on.
    expect(saved).toHaveLength(1);
    expect(saved[0]).toEqual({ ...SHARED, words: [...SHARED.words, { word: "spam", action: "ban", timeoutSec: 60 }], migrated: true });
  });

  it("has the one editor in the window: the rail, and no longer the Bot panel", () => {
    const editors: string[] = [];
    const walk = (dir: string): void => {
      for (const name of fs.readdirSync(dir)) {
        const full = path.join(dir, name);
        if (fs.statSync(full).isDirectory()) walk(full);
        else if (/\.tsx?$/.test(full) && fs.readFileSync(full, "utf8").includes("saveBlockedWords(")) editors.push(full.split(path.sep).join("/"));
      }
    };
    walk(path.join("src", "renderer"));
    expect(editors, "the shared blocked-words list has one editor, the Safety rail").toEqual(["src/renderer/components/SafetyRail.tsx"]);

    // The Bot panel no longer loads or holds the list either.
    const loads: string[] = [];
    window.streamCleric = {
      onEvent: () => () => undefined,
      botState: async () => IDLE_BOT,
      botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
      blockedWords: () => {
        loads.push("loaded");
        return Promise.resolve(SHARED);
      },
    } as unknown as StreamClericApi;
    // Bot is one page with every section on it, so one render covers the whole page.
    const html = renderToStaticMarkup(createElement(BotView));
    expect(html).not.toContain("Words this app blocks");
    expect(html).not.toContain("Bot chat filters");
    expect(fs.readFileSync("src/renderer/components/BotView.tsx", "utf8")).not.toContain("saveBlockedWords");
  });
});

describe("jumps to Safety", () => {
  it("wire every old link to Bot → Moderation to the rail's section, in the desk", () => {
    const app = fs.readFileSync("src/renderer/App.tsx", "utf8");
    // Speech's and Ask's blocked-words links open the rail at its filters. The desk hands that
    // one jump to the Voice area, which passes it to the Speech tab and the Ask tab.
    expect(app.match(/onOpenSafety=\{\(\) => openSafety\("filters"\)\}/g)).toHaveLength(1);
    const voice = fs.readFileSync("src/renderer/components/VoiceView.tsx", "utf8");
    expect(voice.match(/onOpenSafety=\{onOpenSafety\}/g)).toHaveLength(2);
    expect(app).not.toContain("<TtsView");
    expect(app).not.toContain("<AskView");
    // The dashboard's mod attention jump opens it at the mod log.
    expect(app).toContain('onOpenModLog={() => openSafety("mod-log")}');
    // Bot's pointer opens the rail with no section named.
    expect(app).toContain("onOpenSafety={() => openSafety()}");
    expect(app).not.toContain('openBot("moderation"');
    expect(app).not.toContain('onOpenBot=');
    // The jump switches to the Chat view with the rail open and names the section,
    // in one step behind the unsaved-changes guard.
    expect(app).toMatch(/function openSafety\(section\?: SafetySection\): void \{\s*allowAskLeave\(\(\) => \{\s*setView\("desk"\);\s*setSafetyOpen\(true\);\s*setSafetyFocus\(section \?\? null\);\s*\}\);\s*\}/);
    expect(app).toContain("focus={safetyFocus}");
    expect(app).toContain("onFocusHandled={clearSafetyFocus}");
    // The rail opens with the desk. The toggle is the only thing that closes it: no width,
    // platform, saved-setting, or effect rule does.
    expect(app).toContain("const [safetyOpen, setSafetyOpen] = useState(true);");
    expect(app.match(/setSafetyOpen\(false\)/g)).toHaveLength(1);
    expect(app).toMatch(/if \(safetyOpen\) allowAskLeave\(\(\) => setSafetyOpen\(false\)\);\s*else setSafetyOpen\(true\);/);
    expect(app).not.toContain("modOpen");
    expect(app).not.toContain("ModLogPanel");
  });

  it("hand the jump to the desk from the Speech and the Ask blocked-words links", async () => {
    const jumps: string[] = [];
    const roots: Root[] = [];
    const mount = async (element: ReturnType<typeof createElement>): Promise<HTMLDivElement> => {
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      roots.push(root);
      await act(async () => {
        root.render(element);
      });
      return host;
    };
    try {
      const ask = await mount(createElement(AskView, {
        sharedBlocked: SHARED,
        onOpenSafety: () => jumps.push("ask"),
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
      // The Ask page's blocked-words note (the sheet has the other one, once a character is open).
      expect(ask.querySelector('[data-testid="ask-blocked-note"]')).not.toBeNull();
      await act(async () => {
        ask.querySelector<HTMLButtonElement>('[data-testid="ask-open-safety-filters"]')?.click();
      });
      expect(jumps).toEqual(["ask"]);

      const speech = await mount(createElement(TtsView, {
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
        onOpenSafety: () => jumps.push("speech"),
      }));
      await act(async () => {
        speech.querySelector<HTMLButtonElement>('[data-testid="open-safety-filters"]')?.click();
      });
      expect(jumps).toEqual(["ask", "speech"]);
    } finally {
      for (const root of roots) act(() => root.unmount());
    }
  });
});

describe("the Chat view's Safety rail in the desk", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  let scrollIntoView: ReturnType<typeof vi.fn> | null = null;
  const listeners = new Set<(event: AppEvent) => void>();

  beforeEach(() => {
    scrollIntoView = vi.fn();
    (HTMLElement.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = scrollIntoView;
  });

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    listeners.clear();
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

  /** A desk with Twitch on and one moderation action in its private log. */
  function desk(withChatSettings = false): StreamClericApi {
    const snapshot = {
      seq: 0,
      messages: [],
      modLog: [action("twitch", "Timed out viewer for 10 minutes")],
      obsHealth: null,
      hypeTrain: null,
      unbanRequests: [],
      // Twitch's chat settings as last read back. Null until the first read lands.
      chatSettings: withChatSettings ? {
        slowMode: false,
        slowModeWaitSeconds: 30,
        followerMode: false,
        followerModeDurationMinutes: 0,
        subscriberMode: false,
        emoteMode: false,
        uniqueChatMode: false,
        nonModeratorChatDelay: false,
        nonModeratorChatDelaySeconds: null,
      } : null,
      shieldMode: null,
      blockedTerms: [],
      twitchPin: emptyTwitchPinState(),
      status: { twitch: { state: "idle", detail: "" }, youtube: { state: "idle", detail: "" }, kick: { state: "idle", detail: "" }, rumble: { state: "idle", detail: "" }, overlay: overlayEndpoint(false, "127.0.0.1", 4777) },
      // `moderator:manage:chat_settings` lets the desk change the chat settings.
      auth: { loggedIn: true, login: "examplechannel", userId: "123", scopes: ["channel:manage:broadcast", "moderator:manage:chat_settings"], missingScopes: [], clientIdSet: true },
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
      onEvent: (listener: (event: AppEvent) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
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

  async function openDesk(withChatSettings = false): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    window.streamCleric = desk(withChatSettings);
    await act(async () => {
      root?.render(createElement(App));
    });
    // The desk's first snapshot is one IPC answer away.
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    expect(host.querySelector('[data-testid="desk-tab-chat"]')).not.toBeNull();
    return host;
  }

  it("opens with the rail beside the feed, and the Safety toggle is the only thing that closes it", async () => {
    const page = await openDesk();
    // The desk lands on the dashboard; Chat is one tab away and the rail is there on the first render of that view.
    expect(page.querySelector('[data-testid="safety-rail"]')).toBeNull();
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="desk-tab-chat"]')?.click();
    });
    const rail = page.querySelector<HTMLElement>('[data-testid="safety-rail"]');
    expect(rail).not.toBeNull();
    const workspace = rail!.closest(".workspace")!;
    expect(workspace.classList.contains("with-safety")).toBe(true);
    // The rail sits beside the chat column, after it, and the feed and the composer are still in their column.
    const column = workspace.querySelector(":scope > .chat-column");
    expect(column).not.toBeNull();
    expect(workspace.querySelector(":scope > .safety-rail")).toBe(rail);
    expect(workspace.children).toHaveLength(2);
    // The rail comes after the feed column, so it reads as the column beside it.
    expect(workspace.children[1]).toBe(rail);
    expect(column!.querySelector('[data-testid="safety-toggle"]')).not.toBeNull();
    expect(column!.querySelector('[data-testid="chat-feed"]')).not.toBeNull();
    expect(column!.querySelector('[data-testid="composer-input"]')).not.toBeNull();
    // The mod log lives inside the rail now, not under the feed.
    expect(rail!.querySelector('[data-testid="mod-log"]')).not.toBeNull();
    expect(page.querySelectorAll('[data-testid="mod-log"]')).toHaveLength(1);
    expect(rail!.textContent).toContain("Timed out viewer for 10 minutes");
    expect(column!.querySelector('[data-testid="mod-log"]')).toBeNull();

    const toggle = (): HTMLButtonElement | null => page.querySelector('[data-testid="safety-toggle"]');
    expect(toggle()!.textContent).toBe("Hide Safety");
    await act(async () => {
      toggle()!.click();
    });
    expect(page.querySelector('[data-testid="safety-rail"]')).toBeNull();
    expect(page.querySelector(".workspace")!.classList.contains("with-safety")).toBe(false);
    expect(page.querySelector('[data-testid="mod-log"]')).toBeNull();
    // Closed, the chat column is the whole workspace, exactly as before, feed and composer untouched.
    expect(page.querySelector(".workspace")!.children).toHaveLength(1);
    expect(page.querySelector(".workspace > .chat-column > [data-testid=\"chat-feed\"]")?.closest(".chat-column")).not.toBeNull();
    expect(page.querySelector('[data-testid="composer-input"]')).not.toBeNull();
    expect(toggle()!.textContent).toBe("Safety");

    await act(async () => {
      toggle()!.click();
    });
    expect(page.querySelector('[data-testid="safety-rail"] [data-testid="mod-log"]')).not.toBeNull();
    expect(toggle()!.textContent).toBe("Hide Safety");
  });

  it("lands the dashboard's mod attention jump on the Chat view, with the rail open at the mod log", async () => {
    const page = await openDesk();
    expect(page.querySelector('[data-testid="dashboard-mod-attention"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="safety-rail"]')).toBeNull();
    await act(async () => {
      [...page.querySelectorAll<HTMLButtonElement>('[data-testid="dashboard-mod-attention"] button')].find((button) => button.textContent === "Open mod log")?.click();
    });
    // The Chat view, with its rail, replaced the dashboard.
    expect(page.querySelector('[data-testid="dashboard-mod-attention"]')).toBeNull();
    expect(page.querySelector('[data-testid="desk-tab-chat"]')!.classList.contains("on")).toBe(true);
    const log = page.querySelector<HTMLElement>("#safety-mod-log");
    expect(log).not.toBeNull();
    expect(log!.querySelector('[data-testid="mod-log"]')).not.toBeNull();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView!.mock.instances[0]).toBe(log);
    expect(document.activeElement).toBe(log);
    // The focus is handed back once it has landed, so the next jump fires again.
    const focus = async (): Promise<void> => {
      await act(async () => {
        page.querySelector<HTMLButtonElement>('[data-testid="desk-tab-dashboard"]')?.click();
      });
      await act(async () => {
        [...page.querySelectorAll<HTMLButtonElement>('[data-testid="dashboard-mod-attention"] button')].find((button) => button.textContent === "Open mod log")?.click();
      });
    };
    await focus();
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it("asks before closing the rail over an unsaved Chat settings edit, the way leaving Bot → Moderation did", async () => {
    const page = await openDesk(true);
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="desk-tab-chat"]')?.click();
    });
    const settings = page.querySelector<HTMLElement>('[data-testid="chat-settings"]')!;
    expect(settings.textContent).toContain("Slow mode");
    const slow = settings.querySelector<HTMLInputElement>("label.settings-row input[type=checkbox]")!;
    expect(slow.disabled).toBe(false);
    await act(async () => {
      slow.click();
    });
    expect(page.querySelector('[data-testid="unsaved-status"]')?.textContent).toBe("Unsaved changes");

    // Hiding the rail would drop the edit, so it asks first and stays open behind the question.
    const toggle = (): HTMLButtonElement | null => page.querySelector('[data-testid="safety-toggle"]');
    await act(async () => {
      toggle()!.click();
    });
    expect(page.querySelector('[data-testid="leave-changes"]')).not.toBeNull();
    expect(page.textContent).toContain("Save changes before leaving?");
    expect(page.querySelector('[data-testid="safety-rail"]')).not.toBeNull();
    // Staying leaves everything as it was.
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="leave-cancel"]')?.click();
    });
    expect(page.querySelector('[data-testid="leave-changes"]')).toBeNull();
    expect(page.textContent).not.toContain("Save changes before leaving?");
    expect(page.querySelector<HTMLInputElement>('[data-testid="safety-rail"] label.settings-row input[type=checkbox]')?.checked).toBe(true);
    expect(toggle()!.textContent).toBe("Hide Safety");

    // Dropping the edit closes the rail; a fresh rail no longer carries the edit.
    await act(async () => {
      toggle()!.click();
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="leave-discard"]')?.click();
    });
    expect(page.querySelector('[data-testid="safety-rail"]')).toBeNull();
    await act(async () => {
      toggle()!.click();
    });
    expect(page.querySelector<HTMLInputElement>('[data-testid="safety-rail"] label.settings-row input[type=checkbox]')?.checked).toBe(false);
    expect(page.querySelector('[data-testid="unsaved-bar"]')).toBeNull();
  });
});
