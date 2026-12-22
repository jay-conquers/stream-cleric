// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightCandidateCard, HighlightsView } from "../src/renderer/components/HighlightsView";
import type { HighlightsSettings, HighlightsRunView } from "../src/shared/highlights";
import type { HighlightsCandidateView, HighlightsCandidatesView } from "../src/shared/highlights-candidates";
import type { StreamClericApi } from "../src/shared/api";

const HIGHLIGHTS: HighlightsSettings = { sourceFolder: "/recordings", whisperModel: "small", poolExportFolder: "" };

function run(overrides: Partial<HighlightsRunView> = {}): HighlightsRunView {
  return {
    runId: "run-1",
    sourcePath: "/recordings/stream.mp4",
    createdAt: Date.now(),
    step: "scan",
    status: "running",
    heartbeat: Date.now(),
    ...overrides,
  };
}

function candidate(overrides: Partial<HighlightsCandidateView> = {}): HighlightsCandidateView {
  return {
    startSec: 30,
    endSec: 60,
    score: 0.72,
    reasons: { loudness: 0.8, chat: 0, events: 0, keywords: 0 },
    seeds: ["loudness"],
    transcript: "that was huge",
    thumbnail: null,
    ...overrides,
  };
}

function candidates(list: HighlightsCandidateView[]): HighlightsCandidatesView {
  return { runId: "run-1", durationSec: 300, candidates: list };
}

function bridge(overrides: Partial<StreamClericApi>): StreamClericApi {
  return {
    highlightsListRuns: async () => [],
    highlightsSources: async () => ({ folder: "", files: [] }),
    highlightsPickFolder: async () => null,
    highlightsStartRun: async () => run(),
    highlightsCancelRun: async () => run(),
    highlightsRetryRun: async () => run(),
    highlightsCandidates: async () => candidates([]),
    highlightsSelection: async () => ({ version: 1, picks: [], updatedAt: 0 }),
    highlightsSaveSelection: async (_runId: string, input: { picks: { startSec: number; endSec: number }[] }) => ({
      version: 1,
      picks: input.picks,
      updatedAt: 1,
    }),
    highlightsReview: async () => ({
      runId: "run-1",
      state: "draft",
      reelTitleLine: "",
      vodTitleLine: "",
      previews: [],
      outputs: null,
      chosenThumbnail: null,
      thumbnails: { "option-a": null, "option-b": null },
    }),
    highlightsReviewStart: async () => ({ state: "in-review" }),
    highlightsReviewApprove: async () => ({ state: "rendered" }),
    highlightsReviewReject: async () => ({ state: "draft" }),
    highlightsReviewRender: async () => ({ state: "rendered" }),
    highlightsMediaRead: async () => null,
    ...overrides,
  } as unknown as StreamClericApi;
}

describe("Highlights view", () => {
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

  it("asks for a recordings folder before listing anything", async () => {
    window.streamCleric = bridge({});
    const page = await mount(createElement(HighlightsView, {
      highlights: { sourceFolder: "", whisperModel: "small", poolExportFolder: "" },
      onSaveHighlights: async () => undefined,
    }));
    expect(page.querySelector('[data-testid="highlights-no-folder"]')?.textContent).toContain("Choose the folder your recordings are in.");
    expect(page.querySelector('[data-testid="highlights-start"]')).toBeNull();
  });

  it("lists recordings with a session-signals badge and shows a running run", async () => {
    window.streamCleric = bridge({
      highlightsSources: async () => ({
        folder: "/recordings",
        files: [{
          name: "stream.mp4",
          path: "/recordings/stream.mp4",
          sizeBytes: 2_500_000,
          modifiedAt: Date.now(),
          hasSignals: true,
        }],
      }),
      highlightsListRuns: async () => [run()],
    });
    const page = await mount();
    expect(page.textContent).toContain("stream.mp4");
    expect(page.querySelector('[data-testid="highlight-signals-stream.mp4"]')?.textContent).toBe("Session signals");
    expect(page.textContent).toContain("Scanning the audio");
    expect(page.textContent).toContain("Running");
    expect(page.querySelector('[data-testid="highlight-heartbeat-run-1"]')?.textContent).toMatch(/^Heartbeat \d+s ago$/);
    expect(page.querySelector('[data-testid="highlights-running-note"]')?.textContent).toContain("scanning the audio");
  });

  it("reads a stale heartbeat as stalled, not silently running", async () => {
    window.streamCleric = bridge({
      highlightsListRuns: async () => [run({ heartbeat: Date.now() - 45_000 })],
    });
    const page = await mount();
    const heartbeat = page.querySelector('[data-testid="highlight-heartbeat-run-1"]');
    expect(heartbeat?.textContent).toMatch(/^Stalled · no heartbeat for \d+s$/);
    expect(heartbeat?.className).toContain("form-error");
  });

  it("shows a failed run's step and reason, with a working retry control", async () => {
    let retried = "";
    window.streamCleric = bridge({
      highlightsListRuns: async () => [run({
        status: "failed",
        step: "transcribe",
        report: {
          status: "failed",
          summary: "The run failed at the transcribe step.",
          artifacts: {},
          finishedAt: Date.now(),
          failedStep: "transcribe",
          reason: "The recording could not be transcribed.",
        },
      })],
      highlightsRetryRun: async (runId: string) => {
        retried = runId;
        return run({ runId });
      },
    });
    const page = await mount();
    expect(page.querySelector('[data-testid="highlight-failure-run-1"]')?.textContent).toContain("The recording could not be transcribed.");
    expect(page.querySelector('[data-testid="highlights-failed-note"]')?.textContent).toContain("Retry is on the run above.");
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlight-retry-run-1"]')?.click();
    });
    expect(retried).toBe("run-1");
  });

  it("presents a quiet stream as an outcome, not an error", async () => {
    window.streamCleric = bridge({
      highlightsListRuns: async () => [run({
        status: "success",
        report: { status: "success", summary: "The run finished. The stream was quiet, so there are no candidates.", artifacts: {}, finishedAt: Date.now() },
      })],
      highlightsCandidates: async () => candidates([]),
    });
    const page = await mount();
    expect(page.querySelector('[data-testid="highlights-quiet"]')?.textContent).toContain("This stream was quiet.");
    expect(page.querySelector('[data-testid="highlights-error"]')).toBeNull();
  });

  it("saves a pick and a nudge to the run's selection", async () => {
    const saves: { startSec: number; endSec: number }[][] = [];
    window.streamCleric = bridge({
      highlightsListRuns: async () => [run({
        status: "success",
        report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: Date.now() },
      })],
      highlightsCandidates: async () => candidates([candidate()]),
      highlightsSaveSelection: async (_runId: string, input: { picks: { startSec: number; endSec: number }[] }) => {
        saves.push(input.picks);
        return { version: 1, picks: input.picks, updatedAt: 2 };
      },
    });
    const page = await mount();
    const pick = page.querySelector<HTMLButtonElement>('[data-testid="candidate-pick-30"]');
    expect(pick?.textContent).toBe("Pick");
    await act(async () => {
      pick?.click();
    });
    expect(saves.at(-1)).toEqual([{ startSec: 30, endSec: 60 }]);
    expect(page.querySelector('[data-testid="candidate-pick-30"]')?.textContent).toBe("Unpick");

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlight-pick-out-later-0"]')?.click();
    });
    expect(saves.at(-1)).toEqual([{ startSec: 30, endSec: 65 }]);
    expect(page.querySelector('[data-testid="highlight-pick-0"]')?.textContent).toContain("0:30 – 1:05");
  });

  it("renders badges only for the reasons the candidate has, and no image when extraction failed", () => {
    const html = renderToStaticMarkup(createElement(HighlightCandidateCard, {
      candidate: candidate({ reasons: { loudness: 0.8, chat: 0, events: 0.4, keywords: 0 } }),
      picked: false,
      onPick: () => undefined,
      onReject: () => undefined,
    }));
    expect(html).toContain('data-testid="candidate-badge-loudness"');
    expect(html).toContain('data-testid="candidate-badge-events"');
    expect(html).not.toContain('data-testid="candidate-badge-chat"');
    expect(html).not.toContain('data-testid="candidate-badge-keywords"');
    expect(html).not.toContain("<img");
    expect(html).toContain("that was huge");
    expect(html).toContain("Score 0.72");
  });

  it("shows a cached frame as a data URL when extraction worked", () => {
    const html = renderToStaticMarkup(createElement(HighlightCandidateCard, {
      candidate: candidate({ thumbnail: { mime: "image/jpeg", bytes: new Uint8Array([1, 2, 3]) } }),
      picked: true,
      onPick: () => undefined,
      onReject: () => undefined,
    }));
    expect(html).toContain('src="data:image/jpeg;base64,AQID"');
    expect(html).toContain("Unpick");
  });
});
