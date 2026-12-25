// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { BotLogView, changeLine } from "../src/renderer/components/BotLogView";
import type { BotChangeRow } from "../src/shared/bot-snapshot";
import type { ModLogEntry } from "../src/shared/bot-model";
import type { ModAction } from "../src/shared/types";

/**
 * One Activity view over the three histories: what the bot did, what the
 * platform moderated, and what changed in its config. These pin the merged
 * order, the source filter, the humanized config line, the search, and the
 * caveats ModLogPanel used to show.
 */

type Props = Parameters<typeof BotLogView>[0];

const BOT_LOG: ModLogEntry[] = [
  { t: 1_000, action: "command", user: "ace", text: "!hello", by: "bot" },
  { t: 1_500, action: "invoke", user: "clericbot", text: "fired !hello", by: "synthetic:Cursor" },
];
const CHANGES: BotChangeRow[] = [{ t: 3_000, area: "commands", op: "update", name: "so", via: "desk" }];
const ACTIONS: ModAction[] = [
  {
    id: "m1",
    platform: "twitch",
    channel: "examplechannel",
    timestamp: 2_000,
    action: "timeout",
    actor: "modbot",
    target: "viewer",
    durationSeconds: 600,
    reason: "",
    summary: "Timed out viewer for 10 minutes",
  },
];

const PROPS: Props = {
  botLog: BOT_LOG,
  changes: CHANGES,
  actions: ACTIONS,
  modLogEnabled: true,
  enabledIds: ["twitch"],
  twitchMissingReadScopes: false,
  youtubeConnected: false,
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

async function mount(patch: Partial<Props> = {}): Promise<HTMLDivElement> {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(createElement(BotLogView, { ...PROPS, ...patch }));
  });
  return host;
}

/** The source tags of the rows in the order the view shows them. */
function order(page: HTMLElement): string[] {
  return [...page.querySelectorAll('[data-testid^="bot-log-row-"]')].map((row) => row.getAttribute("data-testid")!.replace("bot-log-row-", ""));
}

describe("the unified Activity view", () => {
  it("merges the three sources into one stream, newest first", async () => {
    const page = await mount();
    expect(order(page)).toEqual(["config", "platform", "bot", "bot"]);
    // Each row keeps its own source's detail.
    expect(page.querySelector('[data-testid="bot-log-row-bot"]')?.textContent).toContain("!hello");
    expect(page.querySelector('[data-testid="bot-log-row-platform"]')?.textContent).toContain("Timed out viewer for 10 minutes");
    // The time is ModLogPanel's own format, so both views read as one clock.
    const time = page.querySelector('[data-testid="bot-log-row-config"] time');
    expect(time?.getAttribute("datetime")).toBe(new Date(3_000).toISOString());
  });

  it("isolates one source per filter chip, and All shows everything again", async () => {
    const page = await mount();
    const chip = (id: string) => page.querySelector<HTMLButtonElement>(`[data-testid="bot-log-filter-${id}"]`);
    expect(chip("all")?.getAttribute("aria-current")).toBe("page");

    await act(async () => chip("bot")?.click());
    expect(order(page)).toEqual(["bot", "bot"]);

    await act(async () => chip("platform")?.click());
    expect(order(page)).toEqual(["platform"]);

    await act(async () => chip("config")?.click());
    expect(order(page)).toEqual(["config"]);

    await act(async () => chip("all")?.click());
    expect(order(page)).toEqual(["config", "platform", "bot", "bot"]);
  });

  it("renders a config change as one humanized line", async () => {
    const page = await mount({ changes: [
      { t: 1, area: "commands", op: "update", name: "so", via: "desk" },
      { t: 2, area: "filters", op: "replace", name: "config", via: "import" },
      { t: 3, area: "timers", op: "add", name: "plug", via: "portal" },
      { t: 4, area: "hooks", op: "delete", name: "reader", via: "api" },
    ] });
    const lines = [...page.querySelectorAll('[data-testid="bot-log-row-config"] p')].map((p) => p.textContent);
    expect(lines).toEqual([
      "Hook deleted: reader · via the API",
      "Timer added: plug · via the mod portal",
      "Spam protection replaced: config · via an import",
      "Command updated: !so · via the app",
    ]);
    expect(changeLine({ t: 1, area: "regulars", op: "update", name: "Regulars", via: "desk" })).toBe("Regulars updated: Regulars · via the app");
  });

  it("shows the platform caveats under ModLogPanel's conditions, and only with platform rows in view", async () => {
    const page = await mount({ enabledIds: ["twitch", "youtube"], twitchMissingReadScopes: true, youtubeConnected: true });
    expect(page.textContent).toContain("Log in again to record Twitch timeouts and bans.");
    expect(page.textContent).toContain("YouTube shows deletes and bans from this live chat.");

    // The bot filter is not the platform's view, so its caveats stay out.
    await act(async () => page.querySelector<HTMLButtonElement>('[data-testid="bot-log-filter-bot"]')?.click());
    expect(page.textContent).not.toContain("Log in again to record Twitch timeouts and bans.");
    expect(page.textContent).not.toContain("YouTube shows deletes and bans from this live chat.");

    await act(async () => page.querySelector<HTMLButtonElement>('[data-testid="bot-log-filter-config"]')?.click());
    expect(page.textContent).not.toContain("Log in again to record Twitch timeouts and bans.");
  });

  it("turns the platform rows off with the mod log, keeping the other two sources", async () => {
    const page = await mount({ modLogEnabled: false, twitchMissingReadScopes: true, youtubeConnected: true });
    expect(order(page)).toEqual(["config", "bot", "bot"]);
    expect(page.textContent).toContain("Mod log is off.");
    // An off log shows neither of the notes: there is no log for them to explain.
    expect(page.textContent).not.toContain("Log in again to record Twitch timeouts and bans.");
    expect(page.textContent).not.toContain("YouTube shows deletes and bans from this live chat.");
  });

  it("filters platform rows by the enabled platforms, the way ModLogPanel does", async () => {
    const youtube: ModAction = { ...ACTIONS[0]!, id: "m2", platform: "youtube", timestamp: 2_500, summary: "Deleted a message on YouTube" };
    const page = await mount({ actions: [...ACTIONS, youtube], enabledIds: ["twitch"] });
    expect(page.textContent).not.toContain("Deleted a message on YouTube");
    act(() => root?.unmount());
    host?.remove();
    const wider = await mount({ actions: [...ACTIONS, youtube], enabledIds: ["twitch", "youtube"] });
    expect(wider.textContent).toContain("Deleted a message on YouTube");
  });

  it("narrows the visible rows with the search box", async () => {
    const page = await mount();
    const search = page.querySelector<HTMLInputElement>('[data-testid="bot-log-search"]')!;
    const type = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, value);
        search.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };

    await type("hello");
    expect(order(page)).toEqual(["bot", "bot"]);

    // The search spans the sources the filter shows: a config word finds the config row.
    await type("!so");
    expect(order(page)).toEqual(["config"]);

    // A platform word finds the platform row.
    await type("timed out viewer");
    expect(order(page)).toEqual(["platform"]);

    // A phrase no source renders leaves one quiet line, not three empty states.
    await type("nothing matches this");
    expect(page.querySelectorAll('[data-testid^="bot-log-row-"]')).toHaveLength(0);
    expect(page.querySelector('[data-testid="bot-log-empty"]')?.textContent).toBe("Nothing here yet.");
  });

  it("says one quiet line when there is nothing at all", async () => {
    const page = await mount({ botLog: [], changes: [], actions: [] });
    expect(page.querySelector('[data-testid="bot-log-empty"]')?.textContent).toBe("Nothing here yet.");
  });

  it("keeps the assistant label on a bot row, from the one shared tag prefix", async () => {
    const page = await mount();
    expect(page.textContent).toContain("via assistant Cursor");
    expect(page.textContent).not.toContain("synthetic:");
  });
});
