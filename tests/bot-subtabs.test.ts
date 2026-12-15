// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import fs from "node:fs";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { AskView } from "../src/renderer/components/AskView";
import { BotView } from "../src/renderer/components/BotView";
import { commandAudienceLabel } from "../src/renderer/components/bot-editors";
import { Composer } from "../src/renderer/components/Composer";
import { TtsView } from "../src/renderer/components/TtsView";
import { newAskProfile } from "../src/shared/ask-ai";
import type { SharedBlockedWords } from "../src/shared/blocked-words";
import type { BotPane } from "../src/shared/desk-tabs";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import type { TtsPanel } from "../src/shared/tts";
import { twitchLink, youtubeLink } from "../src/shared/send-targets";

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

function bot(pane: BotPane, anchor: string | null = null): string {
  return renderToStaticMarkup(createElement(BotView, {
    pane,
    anchor,
    initialShared: SHARED,
    onPane: () => undefined,
    onOpenEvents: () => undefined,
    onOpenSpeech: () => undefined,
    onOpenAsk: () => undefined,
    modLog: { actions: [], enabled: true, twitchMissingReadScopes: false, youtubeConnected: false },
  }));
}

describe("Bot sub-tabs", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  it("opens on Commands and jumps to Automation, Speech, Ask, and custom actions", () => {
    const html = bot("commands");
    expect(html).toContain('data-testid="bot-sub"');
    expect(html).toContain('data-testid="bot-pane-commands"');
    expect(html).toContain('data-testid="bot-pane-automation"');
    expect(html).toContain('data-testid="bot-pane-moderation"');
    expect(html).toMatch(/data-testid="bot-pane-commands"[^>]*class="text-button on"/);
    expect(html).toContain('data-testid="other-chat-commands"');
    expect(html).toContain("edited on this page");
    expect(html).not.toContain("These are set somewhere else.");
    expect(html).toContain('data-testid="jump-shoutout"');
    expect(html).toContain('data-testid="jump-tts"');
    expect(html).toContain('data-testid="jump-ask"');
    expect(html).toContain('data-testid="jump-actions"');
    expect(html).toContain('data-testid="bot-commands"');
    expect(html).toContain('data-testid="bot-quotes"');
    expect(html).toContain('data-testid="bot-download-config"');
    expect(html).not.toContain('data-testid="shoutouts"');
    expect(html).not.toContain('data-testid="bot-filters"');
    expect(html).not.toContain("<summary>Connection</summary>");
    expect(html).not.toContain('data-testid="bot-open-accounts"');
    expect(html).not.toContain("Post as me");
  });

  it("puts timers and shoutouts on Automation, and filters plus the mod log on Moderation", () => {
    const automation = bot("automation", "shoutouts");
    expect(automation).toMatch(/data-testid="bot-pane-automation"[^>]*class="text-button on"/);
    expect(automation).toContain('data-testid="shoutouts"');
    expect(automation).toContain('data-bot-anchor="shoutouts"');
    expect(automation).toContain('data-testid="shoutout-player"');
    expect(automation).toContain('data-testid="shoutout-open-overlay"');
    expect(automation).toContain("Level clip loudness");
    expect(automation).toContain('data-testid="thank-viewers-link"');
    expect(automation).toContain("Open Events → Alerts");
    expect(automation).toContain("A hidden notice still does not get a thank-you.");
    expect(automation).not.toContain("Lines you already saved were copied there.");
    expect(automation).toContain("Chat timers");
    expect(automation).not.toContain('data-testid="bot-commands"');
    expect(automation).not.toContain('data-testid="bot-filters"');

    const moderation = bot("moderation", "filters");
    expect(moderation).toMatch(/data-testid="bot-pane-moderation"[^>]*class="text-button on"/);
    expect(moderation).toContain('data-testid="bot-filters"');
    expect(moderation).toContain('data-bot-anchor="filters"');
    expect(moderation).toContain('id="blocked-toggle-bot"');
    expect(moderation).toContain('id="blocked-toggle-speech"');
    expect(moderation).toContain('id="blocked-toggle-ask"');
    expect(moderation).toContain("Bot chat filters");
    expect(moderation).toContain("Speech skips lines containing these words");
    expect(moderation).toContain("Ask filters");
    expect(moderation).toContain("Twitch blocked terms");
    expect(moderation).toContain("Words this app blocks");
    expect(moderation).toContain("Chat shows this same log.");
    expect(moderation).not.toContain("moderator:manage:blocked_terms");
    expect(moderation).toContain('data-testid="bot-activity"');
    expect(moderation).toContain('data-testid="mod-log"');
    expect(moderation).not.toContain('data-testid="jump-shoutout"');
    expect(moderation).not.toContain("<summary>Connection</summary>");
  });

  it("follows a sub-tab click and routes the old YouTube bot link to Settings", async () => {
    const panes: BotPane[] = [];
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(BotView, {
        pane: "commands",
        initialShared: SHARED,
        onPane: (pane) => panes.push(pane),
      }));
    });
    await act(async () => {
      host?.querySelector<HTMLButtonElement>('[data-testid="bot-pane-moderation"]')?.click();
    });
    expect(panes).toEqual(["moderation"]);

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
  it("replaces the Speech word box and the Ask word box with a link to Moderation", () => {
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
    expect(speech).toContain('data-testid="open-bot-moderation"');
    expect(speech).toContain("Open Bot → Moderation");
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
    expect(ask).toContain('data-testid="ask-open-moderation"');
    expect(ask).toContain("Ask filters 2 shared blocked words.");
    expect(ask).not.toMatch(/Blocked words<textarea/);
    const askSource = fs.readFileSync("src/renderer/components/AskView.tsx", "utf8");
    expect(askSource).toContain("Pre-filter");
    expect(askSource).toContain("Canned lines");
  });
});
