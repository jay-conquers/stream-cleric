// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { BotView, IDLE_BOT } from "../src/renderer/components/BotView";
import { ImportPanel } from "../src/renderer/components/ImportPanel";
import { ImportPreviewPanel, importResultText } from "../src/renderer/components/ImportPreviewPanel";
import type { StreamClericApi } from "../src/shared/api";
import type { ImportApplyResult, ImportPreview } from "../src/shared/import-preview";

/** The markup with the characters React escapes turned back into text. */
function plain(html: string): string {
  return html.replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
}

function preview(patch: Partial<ImportPreview> = {}): ImportPreview {
  return {
    source: "nightbot",
    commands: [],
    timers: [],
    effects: [],
    twitchRewards: [],
    filters: null,
    filtersChange: null,
    regulars: [],
    quotes: [],
    collisions: { commands: [], timers: [], regulars: [] },
    skipped: [],
    notes: [],
    needsReconnect: false,
    ...patch,
  };
}

const COMMAND = {
  id: "cmd-so",
  name: "so",
  response: "Go see {user}",
  enabled: true,
  cooldownSec: 5,
  userCooldownSec: 15,
  level: "everyone",
  aliases: [],
  keywords: [],
  count: 0,
  platforms: "twitch",
} satisfies ImportPreview["commands"][number];

const TIMER = {
  id: "timer-plug",
  name: "plug",
  enabled: true,
  messages: ["Check the links"],
  messageIndex: 0,
  message: "Check the links",
  mode: "live",
  intervalSec: 600,
  minChatLines: 0,
  linesSince: 0,
  lastFiredAt: 0,
  offlineIntervalSec: 1800,
  offlineMinChatLines: 0,
  offlineLinesSince: 0,
  offlineLastFiredAt: 0,
  platforms: "twitch",
} satisfies ImportPreview["timers"][number];

const APPLIED: ImportApplyResult = {
  commandsAdded: 0,
  timersAdded: 0,
  rewardsAdded: 0,
  rewardsFilled: 0,
  rewardsLeft: 0,
  commandsReplaced: 0,
  timersReplaced: 0,
  regularsAdded: 0,
  quotesAdded: 0,
  filtersApplied: false,
  skipped: [],
  error: "",
};

const COLLIDING = preview({
  commands: [COMMAND],
  timers: [TIMER],
  regulars: ["alice"],
  quotes: [{ text: "hello", by: "alice", at: 0 }],
  filters: { ...IDLE_BOT.filters },
  collisions: { commands: ["so"], timers: ["plug"], regulars: ["alice"] },
  skipped: ["A line that could not be imported."],
});

describe("the Bot tab's Import card", () => {
  it("names each source and what it carries before the user acts", () => {
    const html = renderToStaticMarkup(createElement(BotView, { enabledIds: ["twitch"] }));
    const shown = plain(html);
    expect(html).toContain('data-testid="bot-import-card"');
    expect(html).toContain('data-testid="bot-import-source-nightbot"');
    expect(html).toContain('data-testid="bot-import-source-streamelements"');
    expect(html).toContain('data-testid="bot-import-source-json"');
    expect(shown).toContain("Commands, timers, regulars, and spam protection.");
    expect(shown).toContain("Commands, timers, and spam protection.");
    expect(shown).toContain("Everything the file holds: commands, timers, spam protection, regulars, and quotes.");
    // The three sources are labeled before any control appears.
    const nightbot = html.indexOf('data-testid="bot-import-source-nightbot"');
    const streamElements = html.indexOf('data-testid="bot-import-source-streamelements"');
    const json = html.indexOf('data-testid="bot-import-source-json"');
    expect(nightbot).toBeGreaterThan(-1);
    expect(nightbot).toBeLessThan(streamElements);
    expect(streamElements).toBeLessThan(json);
    expect(html.indexOf('data-testid="bot-import-token"')).toBeLessThan(json);
    expect(html.indexOf('data-testid="bot-import-read-account"')).toBeLessThan(json);
    // The JSON block carries both a file picker and a paste box.
    expect(html).toContain('data-testid="bot-import-file"');
    expect(html).toContain('accept=".json"');
    expect(html).toContain('data-testid="bot-import-json"');
    expect(html).toContain('data-testid="bot-import-preview-json"');
    // The one-time account note is the Batch C wording, kept.
    expect(shown).toContain("It is not saved and is not shown again.");
    expect(shown).toContain("Nightbot does not offer a read-only permission");
  });
});

describe("the shared import preview", () => {
  it("renders the notes, the three groups, and every section the preview carries", () => {
    const shown = plain(renderToStaticMarkup(createElement(ImportPreviewPanel, { preview: COLLIDING })));
    expect(shown).toContain("Will be added");
    expect(shown).toContain("Already saved");
    expect(shown).toContain("Couldn't be imported");
    // Commands, timers, regulars, quotes, and the one-line filters summary.
    expect(shown).toContain("!so");
    expect(shown).toContain("plug");
    expect(shown).toContain("alice");
    expect(shown).toContain("hello");
    expect(shown).toContain("Spam protection settings");
    expect(shown).toContain("Applying this import replaces the current spam protection settings with the imported ones.");
    // The three collision groups are named, with the replace choice unchecked in markup.
    expect(shown).toContain("Replace the ones I already have");
    expect(shown).toContain("A line that could not be imported.");
    expect(shown).toContain("Confirm import");
  });

  it("shows the fields Apply will save, effect file paths, and the filter consequences", () => {
    const value = preview({
      commands: [{ ...COMMAND, response: "Go see {user}", level: "mod", cooldownSec: 12 }],
      effects: [{ twitchId: "", title: "Clip", action: "video", filePath: "/clips/a.mp4", volume: 100 }],
      filters: { ...IDLE_BOT.filters },
      filtersChange: {
        replaces: true,
        lines: [
          "Spam protection settings will be replaced with the imported ones.",
          "Blocked words are shared with Speech and Ask, so this change also affects their filtering.",
        ],
        blockedWordsChanged: true,
        blockedWordsAdded: ["new"],
        blockedWordsRemoved: ["old"],
      },
    });
    const shown = plain(renderToStaticMarkup(createElement(ImportPreviewPanel, { preview: value })));
    expect(shown).toContain("Response: Go see {user}");
    expect(shown).toContain("mod");
    expect(shown).toContain("12s cooldown");
    expect(shown).toContain("/clips/a.mp4");
    expect(shown).toContain("Spam protection settings will be replaced");
    expect(shown).toContain("Blocked words are shared with Speech and Ask");
  });

  it("keeps filters-only previews confirmable and shows the replace note", async () => {
    const { page, payloads } = await mountPreview(
      preview({ filters: { ...IDLE_BOT.filters } }),
      { ...APPLIED, filtersApplied: true },
    );
    expect(page.textContent).toContain("Spam protection settings");
    expect(page.textContent).toContain("Applying this import replaces the current spam protection settings with the imported ones.");
    const confirm = page.querySelector<HTMLButtonElement>('[data-testid="import-confirm"]');
    expect(confirm).not.toBeNull();
    expect(confirm!.disabled).toBe(false);
    await click(confirm);
    expect(payloads).toHaveLength(1);
    expect((payloads[0] as { filters: unknown }).filters).not.toBeNull();
  });

  it("sends no overwrite choice unless the replace box is checked, and sends true when it is", async () => {
    const first = await mountPreview(COLLIDING, APPLIED);
    const box = first.page.querySelector<HTMLInputElement>('[data-testid="import-overwrite"]');
    expect(box).not.toBeNull();
    expect(box!.checked).toBe(false);
    await click(first.page.querySelector<HTMLButtonElement>('[data-testid="import-confirm"]'));
    expect(first.payloads).toHaveLength(1);
    expect(first.payloads[0]).not.toHaveProperty("overwrite");

    act(() => root?.unmount());
    first.page.remove();
    root = null;
    host = null;
    delete window.streamCleric;

    const second = await mountPreview(COLLIDING, APPLIED);
    const replace = second.page.querySelector<HTMLInputElement>('[data-testid="import-overwrite"]');
    await act(async () => {
      replace!.click();
    });
    expect(replace!.checked).toBe(true);
    await click(second.page.querySelector<HTMLButtonElement>('[data-testid="import-confirm"]'));
    expect(second.payloads).toHaveLength(1);
    expect(second.payloads[0]).toMatchObject({ overwrite: true });
  });

  it("lists a colliding command only when the replace box is checked, and never lists a colliding regular", async () => {
    const value = preview({
      commands: [
        COMMAND,
        { ...COMMAND, id: "cmd-hug", name: "hug", response: "hugs {user}" },
      ],
      timers: [TIMER, { ...TIMER, id: "timer-lurk", name: "lurk" }],
      regulars: ["alice", "bob"],
      collisions: { commands: ["so"], timers: ["plug"], regulars: ["alice"] },
    });
    const { page } = await mountPreview(value, APPLIED);
    const section = (id: string): Element =>
      page.querySelector(`[data-testid="import-preview-${id}"]`) as Element;
    const count = (id: string): string =>
      section(id).querySelector("p.count")?.textContent ?? "";

    // Unchecked: colliding names are skipped, so only the new ones are listed
    // and counted. Colliding regulars stay out even here.
    expect(count("commands")).toBe("command");
    expect(section("commands").textContent).toContain("!hug");
    expect(section("commands").textContent).not.toContain("!so");
    expect(count("timers")).toBe("timer");
    expect(section("timers").textContent).toContain("lurk");
    expect(section("timers").textContent).not.toContain("plug");
    expect(count("regulars")).toBe("regular");
    expect(section("regulars").textContent).toContain("bob");
    expect(section("regulars").textContent).not.toContain("alice");

    const box = page.querySelector<HTMLInputElement>('[data-testid="import-overwrite"]');
    await act(async () => {
      box!.click();
    });

    // Checked: commands and timers will be replaced, so they count again.
    expect(count("commands")).toBe("commands");
    expect(section("commands").textContent).toContain("!so");
    expect(count("timers")).toBe("timers");
    expect(section("timers").textContent).toContain("plug");
    // Regulars are merged, never replaced: still one, still not alice.
    expect(count("regulars")).toBe("regular");
    expect(section("regulars").textContent).not.toContain("alice");
  });

  it("speaks the new counts in the confirm result", () => {
    const text = importResultText({
      ...APPLIED,
      commandsReplaced: 2,
      timersReplaced: 1,
      regularsAdded: 3,
      quotesAdded: 4,
      filtersApplied: true,
    });
    expect(text).toContain("2 commands replaced");
    expect(text).toContain("1 timer replaced");
    expect(text).toContain("3 regulars added");
    expect(text).toContain("4 quotes added");
    expect(text).toContain("Spam protection applied");
  });
});

describe("import copy", () => {
  it("replaces the old 'no import here' line with neutral words", () => {
    const shown = plain(renderToStaticMarkup(createElement(ImportPanel, { twitchOn: true, onLogin: () => undefined })));
    expect(shown).toContain("A JSON export from another bot can be read by the JSON importer.");
    expect(shown).not.toMatch(/Streamlabs|Fossabot|Moobot|Wizebot/i);
  });

  it("does not name a bot with no import route in the renderer or the user-facing docs", () => {
    const names = /\b(streamlabs|fossabot|moobot|wizebot)\b/i;
    const hits: string[] = [];
    const scan = (full: string): void => {
      const rel = path.relative(process.cwd(), full).split(path.sep).join("/");
      const text = readFileSync(full, "utf8");
      text.split(/\r?\n/).forEach((line, index) => {
        if (names.test(line)) hits.push(`${rel}:${index + 1}: ${line.trim()}`);
      });
    };
    for (const full of walk(path.join(process.cwd(), "src/renderer"))) scan(full);
    // README and the top-level user-facing docs. The internal design notes in
    // docs/design describe a donation provider, not an import source.
    scan(path.join(process.cwd(), "README.md"));
    for (const name of readdirSync(path.join(process.cwd(), "docs"))) {
      if (name.endsWith(".md")) scan(path.join(process.cwd(), "docs", name));
    }
    expect(hits).toEqual([]);
  });
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  delete window.streamCleric;
});

async function mountPreview(
  value: ImportPreview,
  applied: ImportApplyResult,
): Promise<{ page: HTMLDivElement; payloads: unknown[] }> {
  const payloads: unknown[] = [];
  window.streamCleric = {
    importApply: async (payload: unknown) => {
      payloads.push(payload);
      return applied;
    },
  } as unknown as StreamClericApi;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(createElement(ImportPreviewPanel, { preview: value, onApplied: () => undefined }));
  });
  return { page: host, payloads };
}

async function click(button: HTMLButtonElement | null): Promise<void> {
  expect(button).not.toBeNull();
  await act(async () => {
    button!.click();
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

function walk(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) found.push(...walk(full));
    else found.push(full);
  }
  return found;
}
