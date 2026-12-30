// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { asSettingsPatch } from "../src/main/ipc-args";
import { SettingsStore } from "../src/main/settings";
import { App } from "../src/renderer/App";
import { IDLE_BOT } from "../src/renderer/components/BotView";
import type { SettingsPatch, StreamClericApi } from "../src/shared/api";
import { defaultChatOverlayFile } from "../src/shared/chat-overlay";
import { flushDurableWrites } from "../src/shared/durable-write";
import type { HighlightsConnectionSummary, HighlightsRunView, HighlightsSettings } from "../src/shared/highlights";
import { defaultOptionalNotices } from "../src/shared/optional-counts";
import { overlayEndpoint } from "../src/shared/overlay-address";
import { emptyTwitchPinState } from "../src/shared/twitch-pins";
import type { AppSnapshot } from "../src/shared/types";
import { tempDir } from "./helpers/tmp";

/**
 * #455 — what the Highlights page saves has to reach settings.json.
 *
 * The desk here is the real App. Its bridge's `updateSettings` is the main
 * process's `app:update-settings` handler without Electron's transport: every
 * patch goes through the real argument sanitizer (`asSettingsPatch`) into a
 * real `SettingsStore` on a real temp folder. A save's answer can be held and
 * released in either order, so two saves overlap the way slow writes make them
 * overlap live. A relaunch is a fresh `SettingsStore` over that same folder,
 * which is what the next launch loads.
 */

const CONNECTIONS: HighlightsConnectionSummary[] = [
  { id: "meta", label: "Meta", model: "muse-ember-1.1", hasKey: true },
];

/** A finished run whose shortlist has one pick, so the page shows its review. */
const RENDERED_RUN: HighlightsRunView = {
  runId: "run-1",
  sourcePath: "/recordings/stream.mp4",
  sourceName: "stream.mp4",
  sourceNames: ["stream.mp4"],
  sourceCount: 1,
  sourceKind: "file",
  createdAt: 1_000,
  step: "review",
  status: "success",
  heartbeat: 1_000,
  report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 1_000 },
};

const CANDIDATE = {
  startSec: 30,
  endSec: 60,
  score: 0.72,
  reasons: { loudness: 0.8, chat: 0, events: 0, keywords: 0 },
  seeds: ["loudness"],
  transcript: "that was huge",
  thumbnail: null,
};

/** The review of a run whose reel has rendered. Reading it makes the page offer auto-prepare. */
const RENDERED_REVIEW = {
  runId: "run-1",
  state: "rendered",
  reelTitleLine: "",
  vodTitleLine: "",
  previews: [],
  outputs: { reel: "/runs/run-1/reel.mp4" },
  chosenThumbnail: null,
  thumbnails: { "option-a": null, "option-b": null },
};

type AnswerOrder = "oldest-first" | "newest-first";

const ANSWER_ORDERS: readonly AnswerOrder[] = ["oldest-first", "newest-first"];

interface Desk {
  bridge: StreamClericApi;
  /** Every patch main received, as its argument sanitizer left it. */
  received: SettingsPatch[];
  /** Send order of the saves whose answers the desk has taken, in the order it took them. */
  answered: number[];
  /** From now on an answer waits until `answer` releases it. */
  hold(): void;
  /** Saves whose answers are still waiting. */
  pending(): number;
  /** Release every waiting answer, oldest or newest first. */
  answer(order: AnswerOrder): Promise<void>;
  /** A fresh read of the saved file: what the next launch loads. */
  reload(): HighlightsSettings;
  /** Answer the open folder picker. */
  pick(folder: string): Promise<void>;
  /** The first run finishes now; its reel is already rendered. */
  finishFirstReel(): void;
}

async function desk(dir = tempDir("cleric-highlights-persist-")): Promise<Desk> {
  const store = new SettingsStore(dir);
  await store.update({ platforms: { confirmed: true, enabled: ["twitch"], kickAcknowledged: false } });
  const fresh = () => new SettingsStore(dir).load();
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
    status: {
      twitch: { state: "idle", detail: "" },
      youtube: { state: "idle", detail: "" },
      kick: { state: "idle", detail: "" },
      rumble: { state: "idle", detail: "" },
      overlay: overlayEndpoint(true, "127.0.0.1", 4777),
    },
    auth: { loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: true },
    settings: store.load(),
    stream: null,
    login: null,
    redeems: null,
    chatOverlay: defaultChatOverlayFile(),
    version: "",
    fileNotices: [],
    cipherAvailable: true,
    optionalCountNotices: defaultOptionalNotices(),
  } as unknown as AppSnapshot;
  const received: SettingsPatch[] = [];
  const answered: number[] = [];
  const waiting: Array<{ seq: number; release: () => void }> = [];
  let runs: HighlightsRunView[] = [];
  let picked: ((folder: string) => void) | null = null;
  let holding = false;
  let sent = 0;
  const bridge = {
    // Each launch loads the file as the last one left it.
    getSnapshot: async () => ({ ...snapshot, settings: fresh() }),
    onEvent: () => () => undefined,
    obsConnection: async () => ({ connected: true, hasPassword: true }),
    actionsState: async () => null,
    eventAlerts: async () => null,
    pollsState: async () => null,
    updateScreen: async () => null,
    youtubeDeskState: async () => null,
    kickDeskState: async () => null,
    botState: async () => IDLE_BOT,
    updateSettings: async (patch: SettingsPatch) => {
      const kept = asSettingsPatch(patch);
      received.push(kept);
      // Main merges a patch as the call arrives; only the answer is held back.
      const saved = store.update(kept, { commit: true });
      const seq = sent;
      sent += 1;
      if (holding) await new Promise<void>((resolve) => { waiting.push({ seq, release: resolve }); });
      answered.push(seq);
      return saved;
    },
    highlightsConnections: async () => CONNECTIONS,
    highlightsListRuns: async () => runs,
    highlightsSources: async () => ({ folder: "", files: [] }),
    // The picker stays open until `pick` answers it.
    highlightsPickFolder: () => new Promise<string | null>((resolve) => { picked = resolve; }),
    highlightsCandidates: async () => ({ runId: "run-1", durationSec: 300, candidates: [CANDIDATE] }),
    highlightsSelection: async () => ({ version: 1, picks: [{ startSec: 30, endSec: 60 }], updatedAt: 1 }),
    highlightsProposal: async () => ({ version: 1 }),
    highlightsReview: async () => RENDERED_REVIEW,
  } as unknown as StreamClericApi;
  return {
    bridge,
    received,
    answered,
    hold: () => {
      holding = true;
    },
    pending: () => waiting.length,
    async answer(order) {
      const tickets = waiting.splice(0).sort((a, b) => (order === "oldest-first" ? a.seq - b.seq : b.seq - a.seq));
      for (let round = 0; round < 20 && answered.length < sent; round++) {
        await act(async () => {
          for (const ticket of tickets.splice(0)) ticket.release();
          await new Promise((resolve) => setTimeout(resolve, 10));
          await flushDurableWrites();
        });
      }
    },
    reload: () => fresh().highlights,
    async pick(folder) {
      await act(async () => {
        picked?.(folder);
        await new Promise((resolve) => setTimeout(resolve, 20));
        await flushDurableWrites();
      });
    },
    finishFirstReel: () => {
      runs = [RENDERED_RUN];
    },
  };
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    await flushDurableWrites();
  });
}

/** The page polls runs every two seconds; this waits (up to six) for something it then shows. */
async function until(condition: () => boolean): Promise<void> {
  for (let round = 0; round < 60 && !condition(); round++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
  }
  await settle();
}

async function close(): Promise<void> {
  await act(async () => {
    root?.unmount();
  });
  await settle();
  root = null;
  host?.remove();
  host = null;
  delete window.streamCleric;
}

/** The next launch of the app over the same folder. */
async function launch(desked: Desk): Promise<HTMLElement> {
  await close();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  window.streamCleric = desked.bridge;
  await act(async () => {
    root?.render(createElement(App));
  });
  await settle();
  await act(async () => {
    host?.querySelector<HTMLButtonElement>('[data-testid="desk-tab-highlights"]')?.click();
  });
  await settle();
  return host;
}

function control<T extends Element>(page: HTMLElement, testId: string): T {
  const found = page.querySelector<T>(`[data-testid="${testId}"]`);
  if (!found) throw new Error(`The Highlights page has no ${testId}.`);
  return found;
}

function choose(page: HTMLElement, testId: string, value: string): void {
  const select = control<HTMLSelectElement>(page, testId);
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function type(page: HTMLElement, testId: string, value: string): void {
  const input = control<HTMLInputElement>(page, testId);
  input.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** The model field saves when it loses focus. */
function leave(page: HTMLElement, testId: string): void {
  control<HTMLInputElement>(page, testId).dispatchEvent(new Event("focusout", { bubbles: true }));
}

function click(page: HTMLElement, testId: string): void {
  control<HTMLButtonElement>(page, testId).click();
}

afterEach(close);

describe("Highlights settings reach settings.json (#455)", () => {
  it("marks the first-open offer seen, and the next launch does not offer again", async () => {
    const desked = await desk();
    let page = await launch(desked);
    expect(page.querySelector('[data-testid="highlights-auto-prepare-offer"]')).not.toBeNull();
    expect(desked.reload().autoPrepareOfferSeen).toBe(true);

    page = await launch(desked);
    expect(page.querySelector('[data-testid="highlights-auto-prepare-offer"]')).toBeNull();
  });

  it("saves the export folder, and the next launch shows it", async () => {
    const desked = await desk();
    const first = await launch(desked);
    await act(async () => {
      type(first, "highlights-export-folder", "/exports");
    });
    await act(async () => {
      leave(first, "highlights-export-folder");
    });
    await settle();
    expect(desked.reload().exportFolder).toBe("/exports");

    const page = await launch(desked);
    expect(control<HTMLInputElement>(page, "highlights-export-folder").value).toBe("/exports");
  });

  it("saves the Selection connection and model, and the next launch shows them", async () => {
    const desked = await desk();
    const first = await launch(desked);
    await act(async () => {
      choose(first, "highlights-selection-connection", "meta");
    });
    await settle();
    await act(async () => {
      type(host as HTMLElement, "highlights-selection-model", "muse-ember-1.1");
      leave(host as HTMLElement, "highlights-selection-model");
    });
    await settle();
    expect(desked.reload().selectionModel).toEqual({ connectionId: "meta", model: "muse-ember-1.1" });

    const page = await launch(desked);
    expect(control<HTMLSelectElement>(page, "highlights-selection-connection").value).toBe("meta");
    expect(control<HTMLInputElement>(page, "highlights-selection-model").value).toBe("muse-ember-1.1");
  });

  it("saves the Titling connection and model, and the next launch shows them", async () => {
    const desked = await desk();
    const first = await launch(desked);
    await act(async () => {
      choose(first, "highlights-titling-connection", "meta");
    });
    await settle();
    await act(async () => {
      type(host as HTMLElement, "highlights-titling-model", "muse-ember-1.1");
      leave(host as HTMLElement, "highlights-titling-model");
    });
    await settle();
    expect(desked.reload().titlingModel).toEqual({ connectionId: "meta", model: "muse-ember-1.1" });

    const page = await launch(desked);
    expect(control<HTMLSelectElement>(page, "highlights-titling-connection").value).toBe("meta");
    expect(control<HTMLInputElement>(page, "highlights-titling-model").value).toBe("muse-ember-1.1");
  });

  it("enables auto-prepare from the first-open offer, and the next launch keeps it on", async () => {
    const desked = await desk();
    const first = await launch(desked);
    await act(async () => {
      click(first, "highlights-auto-prepare-enable");
    });
    await settle();
    expect(desked.reload()).toMatchObject({ autoPrepare: true, autoPrepareOfferSeen: true });

    const page = await launch(desked);
    expect(page.querySelector('[data-testid="highlights-auto-prepare-offer"]')).toBeNull();
    expect(control<HTMLInputElement>(page, "highlights-auto-prepare").checked).toBe(true);
  });

  it("saves the Recording start lead-in skip, and the next launch shows it", async () => {
    const desked = await desk();
    const first = await launch(desked);
    await act(async () => {
      type(first, "highlights-lead-in-skip", "120");
    });
    await act(async () => {
      leave(first, "highlights-lead-in-skip");
    });
    await settle();
    expect(desked.reload().leadInSkipSec).toBe(120);

    const page = await launch(desked);
    expect(control<HTMLInputElement>(page, "highlights-lead-in-skip").value).toBe("120");
  });

  it("enables auto-prepare while the offer's own seen-flag save is still unanswered", async () => {
    const desked = await desk();
    desked.hold();
    const page = await launch(desked);
    // Opening the page marked the offer seen; that save has not answered.
    const unanswered = desked.pending();
    expect(unanswered).toBeGreaterThan(0);
    await act(async () => {
      click(page, "highlights-auto-prepare-enable");
    });
    expect(desked.pending()).toBe(unanswered + 1);
    await desked.answer("newest-first");
    expect(desked.pending()).toBe(0);

    expect(desked.reload()).toMatchObject({ autoPrepare: true, autoPrepareOfferSeen: true });
    expect(page.querySelector('[data-testid="highlights-auto-prepare-offer"]')).toBeNull();
    expect(control<HTMLInputElement>(page, "highlights-auto-prepare").checked).toBe(true);
  });

  it("keeps the reel offer's seen flag when the folder picker answers after it", async () => {
    const desked = await desk();
    const page = await launch(desked);
    await act(async () => {
      click(page, "highlights-browse");
    });
    // The picker is open when the first reel finishes rendering, so the page
    // marks its auto-prepare offer seen while the picker still has the floor.
    desked.finishFirstReel();
    await until(() => page.querySelector('[data-testid="highlights-reel-offer"]') !== null);
    expect(page.querySelector('[data-testid="highlights-reel-offer"]')).not.toBeNull();
    expect(desked.reload().reelBuildOfferSeen).toBe(true);

    await desked.pick("/recordings");
    expect(desked.reload()).toMatchObject({ sourceFolder: "/recordings", reelBuildOfferSeen: true });
  });

  for (const order of ANSWER_ORDERS) {
    it(`keeps both of two overlapping saves when their answers land ${order}`, async () => {
      const desked = await desk();
      const page = await launch(desked);
      const before = desked.answered.length;
      desked.hold();
      // The Selection connection, then the Titling connection before the first answer returns.
      await act(async () => {
        choose(page, "highlights-selection-connection", "meta");
      });
      await act(async () => {
        choose(page, "highlights-titling-connection", "meta");
      });
      expect(desked.pending()).toBe(2);
      await desked.answer(order);
      expect(desked.answered.slice(before)).toEqual(order === "oldest-first" ? [before, before + 1] : [before + 1, before]);

      expect(desked.reload()).toMatchObject({
        selectionModel: { connectionId: "meta" },
        titlingModel: { connectionId: "meta" },
      });
      expect(control<HTMLSelectElement>(page, "highlights-selection-connection").value).toBe("meta");
      expect(control<HTMLSelectElement>(page, "highlights-titling-connection").value).toBe("meta");
    });

    it(`keeps both of two saves sent in one turn when their answers land ${order}`, async () => {
      const desked = await desk();
      const page = await launch(desked);
      const before = desked.answered.length;
      desked.hold();
      // Both changes reach the desk before it turns the event loop, with no
      // answer in between; the answers then land oldest first or newest first.
      await act(async () => {
        choose(page, "highlights-selection-connection", "meta");
        choose(page, "highlights-titling-connection", "meta");
      });
      expect(desked.pending()).toBe(2);
      await desked.answer(order);
      expect(desked.answered.slice(before)).toEqual(order === "oldest-first" ? [before, before + 1] : [before + 1, before]);

      expect(desked.reload()).toMatchObject({
        selectionModel: { connectionId: "meta" },
        titlingModel: { connectionId: "meta" },
      });
      expect(control<HTMLSelectElement>(page, "highlights-selection-connection").value).toBe("meta");
      expect(control<HTMLSelectElement>(page, "highlights-titling-connection").value).toBe("meta");
    });
  }
});
