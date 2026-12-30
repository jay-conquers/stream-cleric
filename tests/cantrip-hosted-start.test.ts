// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsView } from "../src/renderer/components/HighlightsView";
import { defaultHighlights, type HighlightsSettings, type HighlightsRunView } from "../src/shared/highlights";
import type { CantripStatus, HostedQuoteView } from "../src/shared/cantrip";
import type { StreamClericApi } from "../src/shared/api";

const HIGHLIGHTS: HighlightsSettings = { ...defaultHighlights(), sourceFolder: "/recordings", autoPrepareOfferSeen: true };

const LINKED: CantripStatus = {
  state: "linked",
  installName: "Studio PC",
  scopes: ["jobs:submit", "subscription:read", "jobs:results"],
  linkedAt: "2026-12-30T12:00:00.000Z",
  subscription: { tier: "max", status: "active", counts: { includedGranted: 10 } },
  hostedJobsEntitled: true,
  reachable: true,
  notice: null,
};

const LINKED_NOT_ENTITLED: CantripStatus = {
  ...LINKED,
  subscription: { tier: "basic", status: "active", counts: { includedGranted: 0 } },
  hostedJobsEntitled: false,
};

const UNLINKED: CantripStatus = { state: "unlinked", notice: null };

function run(overrides: Partial<HighlightsRunView> = {}): HighlightsRunView {
  return {
    runId: "run-1",
    sourcePath: "/recordings/stream.mp4",
    sourceName: "stream.mp4",
    sourceNames: ["stream.mp4"],
    sourceCount: 1,
    sourceKind: "file",
    createdAt: Date.now(),
    step: "shortlist",
    status: "success",
    heartbeat: Date.now(),
    ...overrides,
  };
}

const QUOTE: HostedQuoteView = {
  runId: "run-hosted",
  quoteId: "quote-1",
  countsNeeded: 2,
  sources: [
    { key: "s1", freshOrKept: "fresh", mediaSeconds: 60 },
    { key: "s2", freshOrKept: "kept", mediaSeconds: 30, keptClaimRejected: true },
  ],
  quietSources: [],
  totalUploadBytes: 5_000_000,
  roughUploadMinutes: 1.5,
  expiresAt: null,
};

function bridge(overrides: Partial<StreamClericApi> = {}): StreamClericApi {
  return {
    highlightsListRuns: async () => [],
    highlightsSources: async () => ({
      folder: "/recordings",
      files: [
        { name: "stream.mp4", path: "/recordings/stream.mp4", sizeBytes: 1000, modifiedAt: 1, hasSignals: false },
        { name: "other.mp4", path: "/recordings/other.mp4", sizeBytes: 1000, modifiedAt: 1, hasSignals: false },
      ],
    }),
    highlightsSessions: async () => ({
      clipsReady: true,
      sessions: [
        { sessionId: "session-1", startedAtMs: 1, endedAtMs: 2, state: "bound", title: "Monday", vodId: "vod-1", durationSec: 300 },
      ],
    }),
    highlightsPickFolder: async () => null,
    highlightsStartRun: async () => "run-1",
    highlightsStartSession: async () => "run-1",
    highlightsStartCompilation: async () => "run-1",
    highlightsCancelRun: async () => run(),
    highlightsRetryRun: async () => run(),
    highlightsDiscardRun: async () => undefined,
    highlightsCandidates: async () => ({ runId: "run-1", durationSec: 300, candidates: [] }),
    highlightsSelection: async () => ({ version: 1, picks: [], updatedAt: 0 }),
    highlightsConnections: async () => [],
    highlightsProposal: async () => ({ version: 1 }),
    highlightsReview: async () => ({
      runId: "run-1", state: "draft", reelTitleLine: "", vodTitle: "", vodTitleLine: "", previews: [], outputs: null,
      chosenThumbnail: null, thumbnails: { "option-a": null, "option-b": null },
    }),
    obsConnection: async () => null,
    onEvent: () => () => undefined,
    cantripStatus: async () => LINKED,
    ...overrides,
  } as unknown as StreamClericApi;
}

describe("hosted start area", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  async function mount(element: ReactElement = createElement(HighlightsView, {
    highlights: HIGHLIGHTS,
    onSaveHighlights: async () => undefined,
  })): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(element);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    return host;
  }

  async function click(page: HTMLElement, selector: string): Promise<void> {
    await act(async () => {
      page.querySelector<HTMLElement>(selector)?.click();
    });
  }

  it("hides the destination choice when Cantrip is not linked", async () => {
    window.streamCleric = bridge({ cantripStatus: async () => UNLINKED });
    const page = await mount();
    await click(page, '[data-testid="highlight-source-stream.mp4"]');
    expect(page.querySelector('[data-testid="highlights-destination"]')).toBeNull();
  });

  it("hides the destination choice when the plan is not entitled", async () => {
    window.streamCleric = bridge({ cantripStatus: async () => LINKED_NOT_ENTITLED });
    const page = await mount();
    await click(page, '[data-testid="highlight-source-stream.mp4"]');
    expect(page.querySelector('[data-testid="highlights-destination"]')).toBeNull();
  });

  it("offers This PC and Cantrip for a file selection when linked and entitled", async () => {
    window.streamCleric = bridge();
    const page = await mount();
    await click(page, '[data-testid="highlight-source-stream.mp4"]');
    const choice = page.querySelector('[data-testid="highlights-destination"]');
    expect(choice).not.toBeNull();
    expect(choice?.textContent).toContain("Process on:");
    expect(choice?.textContent).toContain("This PC");
    expect(choice?.textContent).toContain("Cantrip");
  });

  it("offers the choice for a mixed file and past-stream selection", async () => {
    window.streamCleric = bridge();
    const page = await mount();
    await click(page, '[data-testid="highlights-multi-select-toggle"]');
    await click(page, '[data-testid="highlight-source-stream.mp4"] input');
    expect(page.querySelector('[data-testid="highlights-destination"]')).not.toBeNull();
    await click(page, '[data-testid="highlight-session-session-1"] input');
    expect(page.querySelector('[data-testid="highlights-destination"]')).not.toBeNull();
  });

  it("offers the choice for a past-stream-only selection when linked and entitled", async () => {
    window.streamCleric = bridge();
    const page = await mount();
    await click(page, '[data-testid="highlights-multi-select-toggle"]');
    await click(page, '[data-testid="highlight-session-session-1"] input');
    const choice = page.querySelector('[data-testid="highlights-destination"]');
    expect(choice).not.toBeNull();
    expect(choice?.textContent).toContain("Cantrip");
  });

  it("hides the choice for a past-stream selection when unlinked", async () => {
    window.streamCleric = bridge({ cantripStatus: async () => UNLINKED });
    const page = await mount();
    await click(page, '[data-testid="highlights-multi-select-toggle"]');
    await click(page, '[data-testid="highlight-session-session-1"] input');
    expect(page.querySelector('[data-testid="highlights-destination"]')).toBeNull();
  });

  it("hides the choice for a past-stream selection when the plan is not entitled", async () => {
    window.streamCleric = bridge({ cantripStatus: async () => LINKED_NOT_ENTITLED });
    const page = await mount();
    await click(page, '[data-testid="highlights-multi-select-toggle"]');
    await click(page, '[data-testid="highlight-session-session-1"] input');
    expect(page.querySelector('[data-testid="highlights-destination"]')).toBeNull();
  });

  it("renders the hosted stage line on a run card when the block is present", async () => {
    window.streamCleric = bridge({
      cantripStatus: async () => UNLINKED,
      highlightsListRuns: async () => [run({ runId: "run-hosted", hosted: { jobId: "job-1", stage: "transcribing", detail: "Cantrip is transcribing" } })],
    });
    const page = await mount();
    const line = page.querySelector('[data-testid="highlight-hosted-run-hosted"]');
    expect(line?.textContent).toContain("Cantrip is transcribing");
  });

  it("shows the fetching-clips stage label while the local clip pull runs", async () => {
    window.streamCleric = bridge({
      cantripStatus: async () => UNLINKED,
      highlightsListRuns: async () => [run({
        runId: "run-vod",
        sourceKind: "twitch-vod",
        hosted: { jobId: "", stage: "fetching-clips", detail: "Fetching clips from Twitch" },
      })],
    });
    const page = await mount();
    const line = page.querySelector('[data-testid="highlight-hosted-run-vod"]');
    expect(line?.textContent).toContain("Fetching clips from Twitch");
  });

  it("shows the quote's counts, size, and rough time, then starts the hosted run", async () => {
    const confirmCalls: string[] = [];
    window.streamCleric = bridge({
      cantripPrepareHosted: async () => QUOTE,
      cantripConfirmHosted: async (runId: string) => {
        confirmCalls.push(runId);
        return run({ runId: "run-hosted", hosted: { jobId: "job-1", stage: "uploading", detail: "Uploading 1 of 2 sources" } });
      },
    });
    const page = await mount();
    await click(page, '[data-testid="highlight-source-stream.mp4"]');
    await click(page, '[data-testid="highlights-destination"] input[value="cantrip"]');
    await click(page, '[data-testid="highlights-start"]');

    const panel = page.querySelector('[data-testid="hosted-quote"]');
    expect(panel).not.toBeNull();
    expect(panel?.textContent).toContain("Process on Cantrip?");
    expect(panel?.textContent).toContain("2 counts needed");
    expect(panel?.textContent).toContain("Upload size: 5.0 MB");
    expect(panel?.textContent).toContain("Rough upload time: about 1.5 minutes");
    expect(panel?.textContent).toContain("fresh");
    expect(panel?.textContent).toContain("kept");
    expect(panel?.textContent).toContain("kept claim rejected");

    await click(page, '[data-testid="hosted-quote-start"]');
    expect(confirmCalls).toEqual(["run-hosted"]);
    expect(page.querySelector('[data-testid="hosted-quote"]')).toBeNull();
  });
});
