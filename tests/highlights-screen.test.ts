// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HighlightCandidateCard, HighlightsView } from "../src/renderer/components/HighlightsView";
import { defaultHighlights, type HighlightsPatch, type HighlightsSettings, type HighlightsRunView } from "../src/shared/highlights";
import type { HighlightsCandidateView, HighlightsCandidatesView } from "../src/shared/highlights-candidates";
import type { HighlightsReviewView } from "../src/shared/highlights-review";
import type { ObsConnectionPublic } from "../src/shared/obs-connection";
import type { StreamClericApi } from "../src/shared/api";

const HIGHLIGHTS: HighlightsSettings = { ...defaultHighlights(), sourceFolder: "/recordings" };

/** The auto-delete tests start past the first-open offers, so saves are their own. */
const AUTO_DELETE_HIGHLIGHTS: HighlightsSettings = { ...HIGHLIGHTS, autoPrepareOfferSeen: true };

const OBS_CONNECTED: ObsConnectionPublic = {
  host: "127.0.0.1",
  port: 4455,
  connect: true,
  allowRemote: false,
  hasPassword: true,
  connected: true,
  studioMode: false,
  scenes: [],
  notice: "",
};

function run(overrides: Partial<HighlightsRunView> = {}): HighlightsRunView {
  return {
    runId: "run-1",
    sourcePath: "/recordings/stream.mp4",
    sourceName: "stream.mp4",
    sourceNames: ["stream.mp4"],
    sourceCount: 1,
    sourceKind: "file",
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
    frameFile: null,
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
    highlightsSessions: async () => ({ clipsReady: true, sessions: [] }),
    highlightsPickFolder: async () => null,
    highlightsStartRun: async () => "run-1",
    highlightsStartSession: async () => "run-1",
    highlightsCancelRun: async () => run(),
    highlightsRetryRun: async () => run(),
    highlightsDiscardRun: async () => undefined,
    highlightsCandidates: async () => candidates([]),
    highlightsSelection: async () => ({ version: 1, picks: [], updatedAt: 0 }),
    highlightsSaveSelection: async (_runId: string, input: { picks: { startSec: number; endSec: number }[] }) => ({
      version: 1,
      picks: input.picks,
      updatedAt: 1,
    }),
    highlightsConnections: async () => [],
    highlightsProposal: async () => ({ version: 1 }),
    highlightsProposeSelection: async () => ({
      selection: { version: 1, picks: [], updatedAt: 1 },
      proposal: { version: 1 },
    }),
    highlightsDraftTitles: async () => ({ version: 1 }),
    highlightsReview: async () => ({
      runId: "run-1",
      state: "draft",
      reelTitleLine: "",
      vodTitle: "",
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
    obsConnection: async () => OBS_CONNECTED,
    onEvent: () => () => undefined,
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

  async function choose(page: HTMLElement, testId: string, value: string): Promise<void> {
    await act(async () => {
      const select = page.querySelector<HTMLSelectElement>(`[data-testid="${testId}"]`);
      if (!select) return;
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  /** Type into a field, then leave it, which is what saves it. */
  async function typeAndLeave(page: HTMLElement, testId: string, value: string): Promise<void> {
    const input = page.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`);
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      if (!input) return;
      setValue?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input?.dispatchEvent(new Event("focusout", { bubbles: true }));
    });
  }

  /** Click a checkbox, which is how the settings toggles save. */
  async function toggle(page: HTMLElement, testId: string): Promise<void> {
    await act(async () => {
      page.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)?.click();
    });
  }

  /** The dialog's Cancel button, which has no test id of its own. */
  function dialogCancel(page: HTMLElement): HTMLButtonElement | undefined {
    return [...page.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find((button) => button.textContent === "Cancel");
  }

  function suggestions(page: HTMLElement, testId: string): string[] {
    return [...page.querySelectorAll<HTMLOptionElement>(`[data-testid="${testId}"] option`)].map((option) => option.value);
  }

  it("asks for a recordings folder before listing anything", async () => {
    window.streamCleric = bridge({});
    const page = await mount(createElement(HighlightsView, {
      highlights: defaultHighlights(),
      onSaveHighlights: async () => undefined,
    }));
    expect(page.querySelector('[data-testid="highlights-no-folder"]')?.textContent).toContain("Choose the folder your recordings are in.");
    expect(page.querySelector('[data-testid="highlights-start"]')).toBeNull();
  });

  it("puts Runs above Recordings, so a failed run is visible at the top", async () => {
    window.streamCleric = bridge({});
    const page = await mount();
    const settings = page.querySelector('[data-testid="highlights-settings"]');
    const runs = page.querySelector('[data-testid="highlights-runs"]');
    const sources = page.querySelector('[data-testid="highlights-sources"]');
    expect(settings).not.toBeNull();
    expect(runs).not.toBeNull();
    expect(sources).not.toBeNull();
    // The settings card, then Runs, then Recordings.
    expect(settings!.compareDocumentPosition(runs!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(runs!.compareDocumentPosition(sources!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("explains the automatic half needs OBS while it is disconnected", async () => {
    window.streamCleric = bridge({
      obsConnection: async () => ({ ...OBS_CONNECTED, connected: false }),
    });
    const page = await mount();
    const notice = page.querySelector('[data-testid="highlights-obs-notice"]');
    expect(notice?.textContent).toContain("Not connected to OBS, so recordings will not be prepared automatically");
    // Manual analysis of a recording still works, so the page is not blocked.
    expect(page.querySelector('[data-testid="highlights-folder"]')).not.toBeNull();
  });

  it("hides the OBS notice when OBS is connected", async () => {
    window.streamCleric = bridge({});
    const page = await mount();
    expect(page.querySelector('[data-testid="highlights-obs-notice"]')).toBeNull();
  });

  it("offers auto-prepare on first open and dismiss marks it seen", async () => {
    const saved: HighlightsPatch[] = [];
    const save = async (next: HighlightsPatch) => {
      saved.push(next);
    };
    window.streamCleric = bridge({});
    const page = await mount(createElement(HighlightsView, {
      highlights: HIGHLIGHTS,
      onSaveHighlights: save,
    }));
    expect(page.querySelector('[data-testid="highlights-auto-prepare-offer"]')).not.toBeNull();

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlights-auto-prepare-dismiss"]')?.click();
    });

    expect(saved.at(-1)).toEqual({ autoPrepareOfferSeen: true });
    expect(page.querySelector('[data-testid="highlights-auto-prepare-offer"]')).toBeNull();
  });

  it("enables auto-prepare from the first-open offer", async () => {
    const saved: HighlightsPatch[] = [];
    window.streamCleric = bridge({});
    const page = await mount(createElement(HighlightsView, {
      highlights: HIGHLIGHTS,
      onSaveHighlights: async (next) => {
        saved.push(next);
      },
    }));

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlights-auto-prepare-enable"]')?.click();
    });

    expect(saved.at(-1)?.autoPrepare).toBe(true);
    expect(saved.at(-1)?.autoPrepareOfferSeen).toBe(true);
    expect(page.querySelector('[data-testid="highlights-auto-prepare-offer"]')).toBeNull();
  });

  it("never shows the first-open offer after it is seen or when the flag is on", async () => {
    window.streamCleric = bridge({});
    const seen = await mount(createElement(HighlightsView, {
      highlights: { ...defaultHighlights(), sourceFolder: "/recordings", autoPrepareOfferSeen: true },
      onSaveHighlights: async () => undefined,
    }));
    expect(seen.querySelector('[data-testid="highlights-auto-prepare-offer"]')).toBeNull();

    act(() => root?.unmount());
    host?.remove();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(HighlightsView, {
        highlights: { ...defaultHighlights(), sourceFolder: "/recordings", autoPrepare: true },
        onSaveHighlights: async () => undefined,
      }));
    });
    expect(host.querySelector('[data-testid="highlights-auto-prepare-offer"]')).toBeNull();
  });

  it("offers auto-prepare after the first rendered reel and marks it seen", async () => {
    const saved: HighlightsPatch[] = [];
    window.streamCleric = bridge({
      highlightsListRuns: async () => [run({
        status: "success",
        report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: Date.now() },
      })],
      highlightsCandidates: async () => candidates([candidate()]),
      highlightsSelection: async () => ({ version: 1, picks: [{ startSec: 30, endSec: 60 }], updatedAt: 1 }),
      highlightsReview: async () => ({
        runId: "run-1",
        state: "rendered",
        reelTitleLine: "",
        vodTitle: "",
        vodTitleLine: "",
        previews: [],
        outputs: { reel: "/runs/run-1/reel.mp4" },
        chosenThumbnail: null,
        thumbnails: { "option-a": null, "option-b": null },
      }),
    });
    const page = await mount(createElement(HighlightsView, {
      highlights: { ...defaultHighlights(), sourceFolder: "/recordings", autoPrepareOfferSeen: true },
      onSaveHighlights: async (next) => {
        saved.push(next);
      },
    }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(page.querySelector('[data-testid="highlights-reel-offer"]')).not.toBeNull();

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlights-reel-dismiss"]')?.click();
    });

    expect(saved.at(-1)).toEqual({ reelBuildOfferSeen: true });
    expect(page.querySelector('[data-testid="highlights-reel-offer"]')).toBeNull();
  });

  it("disables export with a clear reason when no export folder is saved", async () => {
    window.streamCleric = bridge({
      highlightsListRuns: async () => [run({
        status: "success",
        report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: Date.now() },
      })],
      highlightsCandidates: async () => candidates([candidate()]),
      highlightsSelection: async () => ({ version: 1, picks: [{ startSec: 30, endSec: 60 }], updatedAt: 1 }),
      highlightsReview: async () => ({
        runId: "run-1",
        state: "rendered",
        reelTitleLine: "",
        vodTitle: "",
        vodTitleLine: "",
        previews: [],
        outputs: { reel: "/runs/run-1/reel.mp4" },
        chosenThumbnail: null,
        thumbnails: { "option-a": null, "option-b": null },
      }),
    });
    const page = await mount(createElement(HighlightsView, {
      highlights: { ...defaultHighlights(), sourceFolder: "/recordings", autoPrepareOfferSeen: true, reelBuildOfferSeen: true },
      onSaveHighlights: async () => undefined,
    }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(page.querySelector<HTMLButtonElement>('[data-testid="highlights-export"]')?.disabled).toBe(true);
    expect(page.querySelector('[data-testid="highlights-export-needs-folder"]')?.textContent).toContain("Choose an export folder");
  });

  it("exports a rendered run and reveals the bundle in its folder", async () => {
    const exported: string[] = [];
    const revealed: string[] = [];
    window.streamCleric = bridge({
      highlightsListRuns: async () => [run({
        status: "success",
        report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: Date.now() },
      })],
      highlightsCandidates: async () => candidates([candidate()]),
      highlightsSelection: async () => ({ version: 1, picks: [{ startSec: 30, endSec: 60 }], updatedAt: 1 }),
      highlightsReview: async () => ({
        runId: "run-1",
        state: "rendered",
        reelTitleLine: "",
        vodTitle: "",
        vodTitleLine: "",
        previews: [],
        outputs: { reel: "/runs/run-1/reel.mp4" },
        chosenThumbnail: null,
        thumbnails: { "option-a": null, "option-b": null },
      }),
      highlightsExport: async (runId: string) => {
        exported.push(runId);
        return { bundleName: "2026-12-22-stream", folder: "/exports/2026-12-22-stream" };
      },
      highlightsReveal: async (_runId: string, bundleName: string) => {
        revealed.push(bundleName);
      },
    });
    const page = await mount(createElement(HighlightsView, {
      highlights: { ...defaultHighlights(), sourceFolder: "/recordings", exportFolder: "/exports", autoPrepareOfferSeen: true, reelBuildOfferSeen: true },
      onSaveHighlights: async () => undefined,
    }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    const button = page.querySelector<HTMLButtonElement>('[data-testid="highlights-export"]');
    expect(button?.disabled).toBe(false);
    expect(button?.textContent).toContain("Export bundle");
    await act(async () => {
      button?.click();
    });
    expect(exported).toEqual(["run-1"]);
    expect(page.querySelector('[data-testid="highlights-export-result"]')?.textContent).toContain("/exports/2026-12-22-stream");
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlights-reveal"]')?.click();
    });
    expect(revealed).toEqual(["2026-12-22-stream"]);
  });

  it("browses for the export folder through the existing folder picker", async () => {
    const purposes: Array<"source" | "export" | undefined> = [];
    const saved: HighlightsPatch[] = [];
    window.streamCleric = bridge({
      highlightsPickFolder: async (purpose?: "source" | "export") => {
        purposes.push(purpose);
        return "/exports";
      },
    });
    const page = await mount(createElement(HighlightsView, {
      highlights: { ...HIGHLIGHTS, autoPrepareOfferSeen: true },
      onSaveHighlights: async (patch) => {
        saved.push(patch);
      },
    }));
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlights-export-browse"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(purposes).toEqual(["export"]);
    expect(saved).toContainEqual({ exportFolder: "/exports" });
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

  it("marks a signals-only run with a visible no-transcript badge", async () => {
    window.streamCleric = bridge({
      highlightsListRuns: async () => [run({
        status: "success",
        step: "shortlist",
        noTranscript: true,
        report: {
          status: "success",
          summary: "The run finished without a transcript (transcription was unavailable), so candidates were built from activity signals alone.",
          artifacts: {},
          finishedAt: Date.now(),
        },
      })],
    });
    const page = await mount();
    expect(page.querySelector('[data-testid="highlight-no-transcript-run-1"]')?.textContent).toBe("No transcript — built from activity signals");
  });

  it("carries the no-transcript badge into the review header", async () => {
    window.streamCleric = bridge({
      highlightsListRuns: async () => [run({
        status: "success",
        step: "shortlist",
        noTranscript: true,
        report: {
          status: "success",
          summary: "The run finished without a transcript (transcription was unavailable), so candidates were built from activity signals alone.",
          artifacts: {},
          finishedAt: Date.now(),
        },
      })],
      highlightsCandidates: async () => candidates([candidate()]),
      highlightsSelection: async () => ({ version: 1, picks: [{ startSec: 30, endSec: 60 }], updatedAt: 1 }),
    });
    const page = await mount();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(page.querySelector('[data-testid="highlight-review-no-transcript"]')?.textContent).toBe("No transcript — built from activity signals");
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
    const note = page.querySelector('[data-testid="highlights-failed-note"]')?.textContent ?? "";
    expect(note).toContain("Moments are the clips a finished run picks out.");
    expect(note).toContain("the failure and Retry are on the run above");
    // The note explains what Moments is; it does not repeat the run's error.
    expect(note).not.toContain("The recording could not be transcribed.");
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlight-retry-run-1"]')?.click();
    });
    expect(retried).toBe("run-1");
  });

  it("offers Retry for an interrupted run and shows its resume note", async () => {
    let retried = "";
    window.streamCleric = bridge({
      highlightsListRuns: async () => [run({
        status: "interrupted",
        step: "transcribe",
        report: {
          status: "interrupted",
          summary: "This run was interrupted before it finished.",
          artifacts: {},
          finishedAt: Date.now(),
          failedStep: "transcribe",
          reason: "The app stopped while the transcribe step was running.",
        },
      })],
      highlightsRetryRun: async (runId: string) => {
        retried = runId;
        return run({ runId });
      },
    });
    const page = await mount();
    const retry = page.querySelector<HTMLButtonElement>('[data-testid="highlight-retry-run-1"]');
    expect(retry?.textContent).toBe("Retry");
    const note = page.querySelector('[data-testid="highlights-stopped-note"]')?.textContent ?? "";
    expect(note).toContain("Moments are the clips a finished run picks out.");
    expect(note).toContain("This run was interrupted before it finished, so there are none yet — Retry is on the run above.");
    // The note no longer repeats the report's reason verbatim.
    expect(note).not.toContain("The app stopped while the transcribe step was running.");
    await act(async () => {
      retry?.click();
    });
    expect(retried).toBe("run-1");
  });

  it("shows a running run's current step detail", async () => {
    window.streamCleric = bridge({
      highlightsListRuns: async () => [run({
        step: "transcribe",
        status: "running",
        stepDetail: "Transcribing chunk 2 of 3",
      })],
    });
    const page = await mount();
    expect(page.querySelector('[data-testid="highlight-detail-run-1"]')?.textContent).toBe("Transcribing chunk 2 of 3");
  });

  it("asks before discarding a terminal run and removes it from the list", async () => {
    let discarded = "";
    window.streamCleric = bridge({
      highlightsListRuns: async () => [run({
        status: "success",
        report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: Date.now() },
      })],
      highlightsDiscardRun: async (runId: string) => {
        discarded = runId;
      },
    });
    const page = await mount();
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlight-discard-run-1"]')?.click();
    });
    expect(page.textContent).toContain("Discard this run?");
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="confirm-dialog-confirm"]')?.click();
    });
    expect(discarded).toBe("run-1");
    expect(page.querySelector('[data-testid="highlight-discard-run-1"]')).toBeNull();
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
    // #933: the footer keeps the save promise and drops the stale length claim.
    expect(page.textContent).toContain("Picks save as you change them.");
    expect(page.textContent).not.toContain("10 and 90 seconds");
  });

  it("offers Remove on every pick row and saves exactly that pick's removal", async () => {
    const saves: { startSec: number; endSec: number }[][] = [];
    window.streamCleric = bridge({
      highlightsListRuns: async () => [run({
        status: "success",
        report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: Date.now() },
      })],
      highlightsCandidates: async () => candidates([
        candidate({ startSec: 30, endSec: 60 }),
        candidate({ startSec: 100, endSec: 140 }),
      ]),
      highlightsSaveSelection: async (_runId: string, input: { picks: { startSec: number; endSec: number }[] }) => {
        saves.push(input.picks);
        return { version: 1, picks: input.picks, updatedAt: 2 };
      },
    });
    const page = await mount();
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="candidate-pick-30"]')?.click();
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="candidate-pick-100"]')?.click();
    });
    expect(saves.at(-1)).toEqual([{ startSec: 30, endSec: 60 }, { startSec: 100, endSec: 140 }]);
    expect(page.querySelector('[data-testid="highlight-pick-remove-0"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="highlight-pick-remove-1"]')).not.toBeNull();
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlight-pick-remove-0"]')?.click();
    });
    // Exactly the first pick goes, even though its candidate overlaps it.
    expect(saves.at(-1)).toEqual([{ startSec: 100, endSec: 140 }]);
    expect(page.querySelector('[data-testid="highlight-pick-0"]')?.textContent).toContain("1:40 – 2:20");
    expect(page.querySelector('[data-testid="highlight-pick-1"]')).toBeNull();
    // The candidate-card control keeps its own overlap-based Unpick behavior.
    expect(page.querySelector('[data-testid="candidate-pick-30"]')?.textContent).toBe("Pick");
    expect(page.querySelector('[data-testid="candidate-pick-100"]')?.textContent).toBe("Unpick");
  });

  it("states plainly when no model connection exists, with no propose button", async () => {
    window.streamCleric = bridge({});
    const page = await mount();
    expect(page.querySelector('[data-testid="highlights-model-note"]')?.textContent).toContain("No model connection is set up yet.");
    expect(page.querySelector('[data-testid="highlights-model-help"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="highlights-propose-picks"]')).toBeNull();
  });

  it("shows each proposed pick's reason after a successful model call", async () => {
    const proposal = {
      version: 1 as const,
      selection: {
        connectionLabel: "meta",
        model: "Ember 1.1",
        createdAt: 2,
        picks: [{ startSec: 30, endSec: 60, reason: "the joke lands" }],
      },
    };
    window.streamCleric = bridge({
      highlightsConnections: async () => [{ id: "meta", label: "meta", model: "profile-model", hasKey: true }],
      highlightsListRuns: async () => [run({
        status: "success",
        report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: Date.now() },
      })],
      highlightsCandidates: async () => candidates([candidate()]),
      highlightsProposeSelection: async () => ({
        selection: { version: 1, picks: [{ startSec: 30, endSec: 60 }], updatedAt: 2 },
        proposal,
      }),
    });
    const page = await mount(createElement(HighlightsView, {
      highlights: { ...HIGHLIGHTS, selectionModel: { connectionId: "meta", model: "Ember 1.1" } },
      onSaveHighlights: async () => undefined,
    }));
    const button = page.querySelector<HTMLButtonElement>('[data-testid="highlights-propose-picks"]');
    expect(button?.textContent).toContain("Propose picks with model");
    await act(async () => {
      button?.click();
    });
    expect(page.querySelector('[data-testid="highlight-pick-0"]')?.textContent).toContain("the joke lands");
    expect(page.querySelector('[data-testid="highlights-proposal-source"]')?.textContent).toContain("meta");
  });

  it("saves a chosen connection and model through the existing highlights settings flow", async () => {
    const saves: HighlightsPatch[] = [];
    window.streamCleric = bridge({
      highlightsConnections: async () => [{ id: "meta", label: "meta", model: "profile-model", hasKey: true }],
    });
    const page = await mount(createElement(HighlightsView, {
      highlights: HIGHLIGHTS,
      onSaveHighlights: async (next) => {
        saves.push(next);
      },
    }));
    const select = page.querySelector<HTMLSelectElement>('[data-testid="highlights-selection-connection"]');
    expect(select?.options[0]?.textContent).toContain("Shared connection — meta");
    if (select) {
      await act(async () => {
        select.value = "meta";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
    expect(saves.at(-1)?.selectionModel).toEqual({ connectionId: "meta", model: "" });

    const input = page.querySelector<HTMLInputElement>('[data-testid="highlights-selection-model"]');
    if (input) {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      await act(async () => {
        setValue?.call(input, "Ember 1.1");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => {
        input.dispatchEvent(new Event("focusout", { bubbles: true }));
      });
    }
    expect(saves.at(-1)?.selectionModel).toEqual({ connectionId: "meta", model: "Ember 1.1" });
  });

  it("edits the AI preferences, counts characters, and saves on blur (#633)", async () => {
    const saves: HighlightsPatch[] = [];
    window.streamCleric = bridge({});
    const page = await mount(createElement(HighlightsView, {
      highlights: { ...HIGHLIGHTS, aiPreferences: "Old" },
      onSaveHighlights: async (next) => {
        saves.push(next);
      },
    }));
    const area = page.querySelector<HTMLTextAreaElement>('[data-testid="highlights-ai-preferences"]');
    expect(area?.value).toBe("Old");
    expect(page.querySelector('[data-testid="highlights-ai-preferences-count"]')?.textContent).toContain("3 / 10,000");

    const next = "Title every episode as 'Game — Moment'.";
    if (area) {
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      await act(async () => {
        setValue?.call(area, next);
        area.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(page.querySelector('[data-testid="highlights-ai-preferences-count"]')?.textContent).toContain(`${next.length} / 10,000`);
      await act(async () => {
        area.dispatchEvent(new Event("focusout", { bubbles: true }));
      });
    }
    expect(saves.at(-1)).toEqual({ aiPreferences: next });
  });

  // #444 batch B: the two cleanup settings and the source-recording confirm.
  it("renders both auto-delete toggles from saved settings, off by default", async () => {
    window.streamCleric = bridge({});
    let page = await mount(createElement(HighlightsView, {
      highlights: AUTO_DELETE_HIGHLIGHTS,
      onSaveHighlights: async () => undefined,
    }));
    expect(page.querySelector<HTMLInputElement>('[data-testid="highlights-auto-delete-intermediates"]')?.checked).toBe(false);
    expect(page.querySelector<HTMLInputElement>('[data-testid="highlights-auto-delete-source"]')?.checked).toBe(false);
    expect(page.querySelector<HTMLInputElement>('[data-testid="highlights-auto-delete-retention"]')?.value).toBe("7");

    act(() => root?.unmount());
    page = await mount(createElement(HighlightsView, {
      highlights: { ...AUTO_DELETE_HIGHLIGHTS, autoDeleteIntermediates: true, autoDeleteSource: true, autoDeleteSourceRetentionDays: 30 },
      onSaveHighlights: async () => undefined,
    }));
    expect(page.querySelector<HTMLInputElement>('[data-testid="highlights-auto-delete-intermediates"]')?.checked).toBe(true);
    expect(page.querySelector<HTMLInputElement>('[data-testid="highlights-auto-delete-source"]')?.checked).toBe(true);
    expect(page.querySelector<HTMLInputElement>('[data-testid="highlights-auto-delete-retention"]')?.value).toBe("30");
  });

  it("saves only the preview cleanup toggle and never asks", async () => {
    const saves: HighlightsPatch[] = [];
    window.streamCleric = bridge({});
    const page = await mount(createElement(HighlightsView, {
      highlights: AUTO_DELETE_HIGHLIGHTS,
      onSaveHighlights: async (next) => {
        saves.push(next);
      },
    }));

    await toggle(page, "highlights-auto-delete-intermediates");
    expect(saves).toEqual([{ autoDeleteIntermediates: true }]);
    expect(page.querySelector('[role="dialog"]')).toBeNull();
  });

  it("asks before enabling recording deletion and saves nothing on cancel", async () => {
    const saves: HighlightsPatch[] = [];
    window.streamCleric = bridge({});
    const page = await mount(createElement(HighlightsView, {
      highlights: AUTO_DELETE_HIGHLIGHTS,
      onSaveHighlights: async (next) => {
        saves.push(next);
      },
    }));

    await toggle(page, "highlights-auto-delete-source");
    expect(page.querySelector('[role="dialog"]')?.textContent).toContain("Delete the source recording after export?");
    expect(page.querySelector('[role="dialog"]')?.textContent).toContain("only full copy");
    expect(saves).toEqual([]);

    await act(async () => dialogCancel(page)?.click());
    expect(saves).toEqual([]);
    expect(page.querySelector('[role="dialog"]')).toBeNull();
    expect(page.querySelector<HTMLInputElement>('[data-testid="highlights-auto-delete-source"]')?.checked).toBe(false);
  });

  it("enables recording deletion only after the confirm", async () => {
    const saves: HighlightsPatch[] = [];
    window.streamCleric = bridge({});
    const page = await mount(createElement(HighlightsView, {
      highlights: AUTO_DELETE_HIGHLIGHTS,
      onSaveHighlights: async (next) => {
        saves.push(next);
      },
    }));

    await toggle(page, "highlights-auto-delete-source");
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="confirm-dialog-confirm"]')?.click();
    });
    expect(saves).toEqual([{ autoDeleteSource: true }]);
    expect(page.querySelector('[role="dialog"]')).toBeNull();
  });

  it("turns recording deletion off without a confirm", async () => {
    const saves: HighlightsPatch[] = [];
    window.streamCleric = bridge({});
    const page = await mount(createElement(HighlightsView, {
      highlights: { ...AUTO_DELETE_HIGHLIGHTS, autoDeleteSource: true },
      onSaveHighlights: async (next) => {
        saves.push(next);
      },
    }));

    await toggle(page, "highlights-auto-delete-source");
    expect(saves).toEqual([{ autoDeleteSource: false }]);
    expect(page.querySelector('[role="dialog"]')).toBeNull();
  });

  it("saves the retention input as a whole number clamped to 0..365", async () => {
    const saves: HighlightsPatch[] = [];
    window.streamCleric = bridge({});
    const page = await mount(createElement(HighlightsView, {
      highlights: AUTO_DELETE_HIGHLIGHTS,
      onSaveHighlights: async (next) => {
        saves.push(next);
      },
    }));
    const input = () => page.querySelector<HTMLInputElement>('[data-testid="highlights-auto-delete-retention"]');

    await typeAndLeave(page, "highlights-auto-delete-retention", "400");
    expect(saves.at(-1)).toEqual({ autoDeleteSourceRetentionDays: 365 });
    expect(input()?.value).toBe("365");

    await typeAndLeave(page, "highlights-auto-delete-retention", "-4");
    expect(saves.at(-1)).toEqual({ autoDeleteSourceRetentionDays: 0 });
    expect(input()?.value).toBe("0");
  });

  it("shows what the cleanup sweep deleted and skipped under the run report", async () => {
    window.streamCleric = bridge({
      highlightsListRuns: async () => [run({
        status: "success",
        report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: Date.now() },
        cleanup: [{
          at: 900,
          deleted: [
            { path: "/runs/run-1/previews/preview-0.mp4", sizeBytes: 2_500_000, rule: "intermediates" },
            { path: "/recordings/stream.mp4", sizeBytes: 1_200_000_000, rule: "source" },
          ],
          skipped: [{ path: "/recordings/stream-copy.mp4", reason: "Another run for this recording is still going (run-2)." }],
        }],
      })],
    });
    const page = await mount(createElement(HighlightsView, {
      highlights: AUTO_DELETE_HIGHLIGHTS,
      onSaveHighlights: async () => undefined,
    }));
    const report = page.querySelector('[data-testid="highlight-report-run-1"]');
    const cleanup = page.querySelector('[data-testid="highlights-cleanup-run-1"]');
    expect(report).not.toBeNull();
    expect(cleanup).not.toBeNull();
    expect(report!.compareDocumentPosition(cleanup!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const text = cleanup?.textContent ?? "";
    expect(text).toContain("preview-0.mp4");
    expect(text).toContain("2.5 MB");
    expect(text).toContain("preview cleanup");
    expect(text).toContain("stream.mp4");
    expect(text).toContain("1.2 GB");
    expect(text).toContain("source recording");
    expect(text).toContain("Kept stream-copy.mp4");
    expect(text).toContain("Another run for this recording is still going (run-2).");
  });

  it("says a local recording is the best source and can be deleted after the reel", async () => {
    window.streamCleric = bridge({
      highlightsListRuns: async () => [run({
        status: "success",
        report: { status: "success", summary: "The run finished. The stream was quiet, so there are no candidates.", artifacts: {}, finishedAt: Date.now() },
      })],
      highlightsCandidates: async () => candidates([]),
    });
    const page = await mount(createElement(HighlightsView, {
      highlights: AUTO_DELETE_HIGHLIGHTS,
      onSaveHighlights: async () => undefined,
    }));
    expect(page.querySelector('[data-testid="highlights-quiet"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="highlights-guidance-recording"]')?.textContent).toContain("best-quality source for reels");
    expect(page.querySelector('[data-testid="highlights-guidance-delete"]')?.textContent).toContain("deleted once the reel is made");
    expect(page.querySelector('[data-testid="highlights-guidance-delete"]')?.textContent).toContain("Auto-delete setting in Advanced options");
  });

  // #456: the Model field offers the connection's own model IDs and still takes free text.
  it("offers the connection's model IDs as suggestions, and fetches again when the connection changes", async () => {
    const asked: string[] = [];
    window.streamCleric = bridge({
      highlightsConnections: async () => [
        { id: "meta", label: "api.meta.example", model: "muse-ember-1.1", hasKey: true },
        { id: "local", label: "localhost:11434", model: "llama3", hasKey: true },
      ],
      highlightsModels: async (connectionId: string) => {
        asked.push(connectionId);
        return connectionId === "local" ? ["llama3", "llama3.1"] : ["muse-ember-1.1", "muse-ember-1.1-pro"];
      },
    });
    const page = await mount(createElement(HighlightsView, {
      highlights: HIGHLIGHTS,
      onSaveHighlights: async () => undefined,
    }));

    // Both fields follow the shared connection to start, and each asks for its list once.
    expect(asked).toEqual(["meta", "meta"]);
    expect(suggestions(page, "highlights-selection-model-options")).toEqual(["muse-ember-1.1", "muse-ember-1.1-pro"]);
    expect(suggestions(page, "highlights-titling-model-options")).toEqual(["muse-ember-1.1", "muse-ember-1.1-pro"]);

    await choose(page, "highlights-selection-connection", "local");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(asked).toEqual(["meta", "meta", "local"]);
    expect(suggestions(page, "highlights-selection-model-options")).toEqual(["llama3", "llama3.1"]);
    // The other field follows the other connection and keeps its own list.
    expect(suggestions(page, "highlights-titling-model-options")).toEqual(["muse-ember-1.1", "muse-ember-1.1-pro"]);
  });

  it("saves free text that is not one of the suggestions, exactly as typed", async () => {
    const saves: HighlightsPatch[] = [];
    window.streamCleric = bridge({
      highlightsConnections: async () => [{ id: "meta", label: "api.meta.example", model: "muse-ember-1.1", hasKey: true }],
      highlightsModels: async () => ["muse-ember-1.1", "muse-ember-1.1-pro"],
    });
    const page = await mount(createElement(HighlightsView, {
      highlights: HIGHLIGHTS,
      onSaveHighlights: async (patch) => {
        saves.push(patch);
      },
    }));
    expect(suggestions(page, "highlights-selection-model-options")).toEqual(["muse-ember-1.1", "muse-ember-1.1-pro"]);

    await typeAndLeave(page, "highlights-selection-model", "muse-ember-2.0-rc1");
    expect(saves.at(-1)).toEqual({ selectionModel: { connectionId: "meta", model: "muse-ember-2.0-rc1" } });
    expect(page.querySelector<HTMLInputElement>('[data-testid="highlights-selection-model"]')?.value).toBe("muse-ember-2.0-rc1");
  });

  const MODEL_FIELD_CASES: ReadonlyArray<[string, () => Promise<string[]>]> = [
    ["while the list loads", () => new Promise<string[]>(() => undefined)],
    ["after a failed fetch", async () => []],
  ];
  for (const [when, answer] of MODEL_FIELD_CASES) {
    it(`leaves the Model field as it was ${when}`, async () => {
      window.streamCleric = bridge({
        highlightsConnections: async () => [{ id: "meta", label: "api.meta.example", model: "muse-ember-1.1", hasKey: true }],
        highlightsModels: answer,
      });
      const saves: HighlightsPatch[] = [];
      const page = await mount(createElement(HighlightsView, {
        highlights: HIGHLIGHTS,
        onSaveHighlights: async (patch) => {
          saves.push(patch);
        },
      }));
      const field = page.querySelector<HTMLInputElement>('[data-testid="highlights-selection-model"]');
      // The connection's own model stays the placeholder, there is nothing to suggest, and free text saves.
      expect(field?.placeholder).toBe("muse-ember-1.1");
      expect(page.querySelector('[data-testid="highlights-selection-model-options"]')).not.toBeNull();
      expect(suggestions(page, "highlights-selection-model-options")).toEqual([]);

      await typeAndLeave(page, "highlights-selection-model", "muse-ember-1.1-pro");
      expect(saves.at(-1)).toEqual({ selectionModel: { connectionId: "meta", model: "muse-ember-1.1-pro" } });
    });
  }

  it("drafts title options and fills the VOD title field when one is chosen", async () => {
    const proposal = {
      version: 1 as const,
      titling: {
        connectionLabel: "meta",
        model: "Ember 1.1",
        createdAt: 3,
        titles: ["The Run"],
        reelThumbnailLines: ["Big finish"],
        vodThumbnailLines: ["Full VOD"],
      },
    };
    window.streamCleric = bridge({
      highlightsConnections: async () => [{ id: "meta", label: "meta", model: "profile-model", hasKey: true }],
      highlightsListRuns: async () => [run({
        status: "success",
        report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: Date.now() },
      })],
      highlightsCandidates: async () => candidates([candidate()]),
      highlightsSelection: async () => ({ version: 1, picks: [{ startSec: 30, endSec: 60 }], updatedAt: 1 }),
      highlightsDraftTitles: async () => proposal,
    });
    const page = await mount(createElement(HighlightsView, {
      highlights: { ...HIGHLIGHTS, titlingModel: { connectionId: "meta", model: "Ember 1.1" } },
      onSaveHighlights: async () => undefined,
    }));
    const button = page.querySelector<HTMLButtonElement>('[data-testid="highlights-draft-titles"]');
    expect(button?.textContent).toContain("Draft titles with model");
    await act(async () => {
      button?.click();
    });
    // #939: the one draft call's results land in their own sections, not a shared block.
    const reelSection = page.querySelector('[data-testid="highlight-thumbnails-reel"]');
    const vodSection = await openVod(page);
    expect(reelSection?.querySelector('[data-testid="highlights-reel-line-option-0"]')).not.toBeNull();
    expect(vodSection?.querySelector('[data-testid="highlights-title-option-0"]')).not.toBeNull();
    expect(vodSection?.querySelector('[data-testid="highlights-vod-line-option-0"]')).not.toBeNull();
    const title = vodSection?.querySelector<HTMLButtonElement>('[data-testid="highlights-title-option-0"]');
    expect(title?.textContent).toBe("The Run");
    await act(async () => {
      title?.click();
    });
    expect(page.querySelector<HTMLInputElement>('[data-testid="highlight-thumbnail-title-vod"]')?.value).toBe("The Run");
    // #914: a title option never fills the VOD thumbnail line field.
    expect(page.querySelector<HTMLInputElement>('[data-testid="highlight-thumbnail-line-vod"]')?.value).toBe("");
    const reel = reelSection?.querySelector<HTMLButtonElement>('[data-testid="highlights-reel-line-option-0"]');
    await act(async () => {
      reel?.click();
    });
    expect(page.querySelector<HTMLInputElement>('[data-testid="highlight-thumbnail-title-reel"]')?.value).toBe("Big finish");
  });

  it("keeps the VOD title and the VOD thumbnail line independent (#914)", async () => {
    const proposal = {
      version: 1 as const,
      titling: {
        connectionLabel: "meta",
        model: "Ember 1.1",
        createdAt: 3,
        titles: ["The Run", "Second Title"],
        reelThumbnailLines: ["Big finish"],
        vodThumbnailLines: ["Full VOD", "Clip line"],
      },
    };
    window.streamCleric = bridge({
      highlightsConnections: async () => [{ id: "meta", label: "meta", model: "profile-model", hasKey: true }],
      highlightsListRuns: async () => [run({
        status: "success",
        report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: Date.now() },
      })],
      highlightsCandidates: async () => candidates([candidate()]),
      highlightsSelection: async () => ({ version: 1, picks: [{ startSec: 30, endSec: 60 }], updatedAt: 1 }),
      highlightsDraftTitles: async () => proposal,
    });
    const page = await mount(createElement(HighlightsView, {
      highlights: { ...HIGHLIGHTS, titlingModel: { connectionId: "meta", model: "Ember 1.1" } },
      onSaveHighlights: async () => undefined,
    }));
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlights-draft-titles"]')?.click();
    });

    // #939: both the title chips and the VOD line chips live in the VOD section.
    const vodSection = await openVod(page);
    const titleOne = vodSection?.querySelector<HTMLButtonElement>('[data-testid="highlights-title-option-1"]');
    const vodLineOne = vodSection?.querySelector<HTMLButtonElement>('[data-testid="highlights-vod-line-option-1"]');
    expect(titleOne?.getAttribute("aria-pressed")).toBe("false");
    expect(vodLineOne?.getAttribute("aria-pressed")).toBe("false");

    // Choosing a title sets only the VOD title.
    await act(async () => {
      titleOne?.click();
    });
    expect(page.querySelector<HTMLInputElement>('[data-testid="highlight-thumbnail-title-vod"]')?.value).toBe("Second Title");
    expect(page.querySelector<HTMLInputElement>('[data-testid="highlight-thumbnail-line-vod"]')?.value).toBe("");
    expect(titleOne?.getAttribute("aria-pressed")).toBe("true");
    expect(vodLineOne?.getAttribute("aria-pressed")).toBe("false");

    // Choosing a VOD thumbnail line sets only the thumbnail line.
    await act(async () => {
      vodLineOne?.click();
    });
    expect(page.querySelector<HTMLInputElement>('[data-testid="highlight-thumbnail-line-vod"]')?.value).toBe("Clip line");
    expect(page.querySelector<HTMLInputElement>('[data-testid="highlight-thumbnail-title-vod"]')?.value).toBe("Second Title");
    expect(titleOne?.getAttribute("aria-pressed")).toBe("true");
    expect(vodLineOne?.getAttribute("aria-pressed")).toBe("true");
  });

  it("sends the VOD title and VOD thumbnail line to thumbnail generation as separate fields (#914)", async () => {
    const inputs: Array<{ reelTitleLine: string; vodTitleLine: string; vodTitle?: string; logoPath?: string }> = [];
    const review = reviewView({ vodTitleLine: "Thumbnail line", vodTitle: "Published title" });
    window.streamCleric = reviewBridge(() => review, {
      highlightsThumbnailGenerate: async (_runId: string, input: { reelTitleLine: string; vodTitleLine: string; vodTitle?: string; logoPath?: string }) => {
        inputs.push(input);
        return review;
      },
    });
    const page = await mountReview();
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlight-thumbnail-generate"]')?.click();
    });
    expect(inputs).toEqual([{ reelTitleLine: "", vodTitleLine: "Thumbnail line", vodTitle: "Published title", logoPath: "" }]);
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

  it("draws an event candidate's span bar with a tick at each part boundary and a Split button", () => {
    const html = renderToStaticMarkup(createElement(HighlightCandidateCard, {
      candidate: candidate({
        startSec: 30,
        endSec: 120,
        parts: [{ startSec: 35, endSec: 50 }, { startSec: 70, endSec: 100 }],
      }),
      picked: false,
      durationSec: 300,
      onPick: () => undefined,
      onReject: () => undefined,
      onSplit: () => undefined,
    }));
    expect(html).toContain('data-testid="candidate-span-bar"');
    expect(html).toContain('data-testid="candidate-span-part-0"');
    expect(html).toContain('data-testid="candidate-span-part-1"');
    for (const index of [0, 1, 2, 3]) {
      expect(html).toContain(`data-testid="candidate-span-tick-${index}"`);
    }
    expect(html).toContain('data-testid="candidate-split"');
    expect(html).toContain("Split");
  });

  it("leaves a plain candidate without a span bar or Split button", () => {
    const html = renderToStaticMarkup(createElement(HighlightCandidateCard, {
      candidate: candidate(),
      picked: false,
      onPick: () => undefined,
      onReject: () => undefined,
    }));
    expect(html).not.toContain('data-testid="candidate-span-bar"');
    expect(html).not.toContain('data-testid="candidate-split"');
    expect(html).toContain('data-testid="candidate-pick-30"');
  });

  it("splits an event candidate into its parts in the review's working list", async () => {
    window.streamCleric = bridge({
      highlightsListRuns: async () => [run({
        status: "success",
        report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: Date.now() },
      })],
      highlightsCandidates: async () => candidates([candidate({
        startSec: 30,
        endSec: 120,
        parts: [{ startSec: 35, endSec: 50 }, { startSec: 70, endSec: 100 }],
      })]),
    });
    const page = await mount();
    const split = page.querySelector<HTMLButtonElement>('[data-testid="candidate-split"]');
    expect(split).not.toBeNull();
    await act(async () => {
      split?.click();
    });
    expect(page.querySelector('[data-testid="candidate-split"]')).toBeNull();
    expect(page.querySelector('[data-testid="candidate-pick-35"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="candidate-pick-70"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="candidate-pick-30"]')).toBeNull();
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

  it("shows each step's brain, and for a step never set the one its model link already implied", async () => {
    // An install from before agent mode with a connection: the untouched link follows the shared default, and the model was used.
    const connected = bridge({ highlightsConnections: async () => [{ id: "meta", label: "meta", model: "profile-model", hasKey: true }] });
    window.streamCleric = connected;
    let page = await mount();
    expect(page.querySelector<HTMLSelectElement>('[data-testid="highlights-selection-brain-select"]')?.value).toBe("model");
    expect(page.querySelector<HTMLSelectElement>('[data-testid="highlights-titling-brain-select"]')?.value).toBe("model");

    // No connection at all: the shortlist was the whole of the step, and that is none.
    window.streamCleric = bridge({});
    act(() => root?.unmount());
    page = await mount();
    expect(page.querySelector<HTMLSelectElement>('[data-testid="highlights-selection-brain-select"]')?.value).toBe("none");
    expect(page.querySelector('[data-testid="highlights-model-note"]')).not.toBeNull();

    // A brain the person chose stands on its own.
    act(() => root?.unmount());
    page = await mount(createElement(HighlightsView, {
      highlights: { ...HIGHLIGHTS, selectionBrain: "agent" },
      onSaveHighlights: async () => undefined,
    }));
    expect(page.querySelector<HTMLSelectElement>('[data-testid="highlights-selection-brain-select"]')?.value).toBe("agent");
    expect(page.querySelector<HTMLSelectElement>('[data-testid="highlights-titling-brain-select"]')?.value).toBe("none");
  });

  it("saves a chosen brain through the highlights settings flow, one step at a time", async () => {
    const saves: HighlightsPatch[] = [];
    window.streamCleric = bridge({ highlightsConnections: async () => [{ id: "meta", label: "meta", model: "profile-model", hasKey: true }] });
    const page = await mount(createElement(HighlightsView, {
      highlights: HIGHLIGHTS,
      onSaveHighlights: async (next) => {
        saves.push(next);
      },
    }));
    await choose(page, "highlights-selection-brain-select", "agent");
    expect(saves.at(-1)).toEqual({ selectionBrain: "agent" });
    await choose(page, "highlights-titling-brain-select", "none");
    expect(saves.at(-1)).toEqual({ titlingBrain: "none" });
  });

  it("hands a step to the agent from the page, calls no model, and shows the wait on the run", async () => {
    const propose = vi.fn(async () => ({ parked: { step: "selection" as const, since: 7 } }));
    window.streamCleric = bridge({
      highlightsConnections: async () => [{ id: "meta", label: "meta", model: "profile-model", hasKey: true }],
      highlightsListRuns: async () => [run({ status: "success", awaitingAgent: [{ step: "selection", since: 7 }] })],
      highlightsCandidates: async () => candidates([candidate()]),
      highlightsProposeSelection: propose,
    });
    const page = await mount(createElement(HighlightsView, {
      highlights: { ...HIGHLIGHTS, selectionBrain: "agent" },
      onSaveHighlights: async () => undefined,
    }));
    // The model's button is gone for a step the agent owns, and the agent's is here.
    expect(page.querySelector('[data-testid="highlights-propose-picks"]')).toBeNull();
    expect(page.querySelector('[data-testid="highlights-propose-picks-with-agent"]')?.textContent).toContain("Propose picks with agent");
    expect(page.querySelector('[data-testid="highlight-awaiting-selection-run-1"]')?.textContent).toContain("Waiting for your agent to choose the picks");
    expect(page.querySelector('[data-testid="highlights-awaiting-selection"]')?.textContent).toContain("Waiting for your agent to choose the picks since");

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlights-propose-picks-with-agent"]')?.click();
    });
    expect(propose).toHaveBeenCalledWith("run-1");
    expect(page.querySelector('[data-testid="highlights-proposal-source"]')).toBeNull();
    expect(page.querySelector('[data-testid="highlights-propose-error"]')).toBeNull();
  });

  it("shows the transcription setup state and runs setup from the row", async () => {
    let ready = false;
    let stateCalls = 0;
    window.streamCleric = bridge({
      highlightsTranscriptionState: async () => {
        stateCalls += 1;
        return { envInstalled: ready, model: "small" as const, modelPresent: ready, hasToken: false };
      },
      highlightsTranscriptionSetup: async () => {
        ready = true;
        return { ok: true as const, alreadySetUp: false };
      },
      highlightsTranscriptionProgress: async () => ({ running: false, message: "" }),
    });
    const page = await mount();
    const status = () => page.querySelector('[data-testid="highlights-transcription-state"]')?.textContent;
    expect(status()).toBe("Not set up");
    expect(page.querySelector<HTMLButtonElement>('[data-testid="highlights-transcription-run"]')?.textContent).toContain("Set up transcription");

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlights-transcription-run"]')?.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(status()).toBe("Setup complete — transcription is ready.");
    expect(stateCalls).toBeGreaterThanOrEqual(2);
  });

  it("says already set up when the click found the environment and model present", async () => {
    window.streamCleric = bridge({
      highlightsTranscriptionState: async () => ({ envInstalled: true, model: "small" as const, modelPresent: true, hasToken: false }),
      highlightsTranscriptionSetup: async () => ({ ok: true as const, alreadySetUp: true }),
      highlightsTranscriptionProgress: async () => ({ running: false, message: "" }),
    });
    const page = await mount();
    const status = () => page.querySelector('[data-testid="highlights-transcription-state"]')?.textContent;
    expect(status()).toBe("Ready");

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlights-transcription-run"]')?.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(status()).toBe("Already set up — the transcription environment and model are on this computer.");
  });

  it("shows a failed setup reason without marking the row ready", async () => {
    window.streamCleric = bridge({
      highlightsTranscriptionState: async () => ({ envInstalled: true, model: "small" as const, modelPresent: false, hasToken: false }),
      highlightsTranscriptionSetup: async () => ({
        ok: false as const,
        code: "model" as const,
        message: "The transcription model could not be downloaded. Check the connection and try again.",
      }),
      highlightsTranscriptionProgress: async () => ({ running: false, message: "" }),
    });
    const page = await mount();
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlights-transcription-run"]')?.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    const status = page.querySelector('[data-testid="highlights-transcription-state"]')?.textContent ?? "";
    expect(status).toContain("Failed:");
    expect(status).toContain("could not be downloaded");
  });

  it("saves and clears the HF token without ever rendering the value back", async () => {
    const TOKEN = "hf_SCREEN_SENTINEL_0123456789";
    const saved: string[] = [];
    let hasToken = false;
    window.streamCleric = bridge({
      highlightsTranscriptionState: async () => ({ envInstalled: true, model: "small" as const, modelPresent: true, hasToken }),
      highlightsTranscriptionToken: async (token: string) => {
        saved.push(token);
        hasToken = token !== "";
        return { envInstalled: true, model: "small" as const, modelPresent: true, hasToken };
      },
      highlightsTranscriptionProgress: async () => ({ running: false, message: "" }),
    });
    const page = await mount();
    const field = page.querySelector<HTMLInputElement>('[data-testid="highlights-hf-token"]');
    expect(field?.type).toBe("password");
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      if (!field) return;
      setValue?.call(field, TOKEN);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlights-hf-token-save"]')?.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(saved.at(-1)).toBe(TOKEN);
    expect(page.querySelector<HTMLInputElement>('[data-testid="highlights-hf-token"]')?.value).toBe("");
    expect(page.textContent).not.toContain(TOKEN);
    expect(page.querySelector('[data-testid="highlights-hf-token-note"]')?.textContent).toContain("Token saved.");

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlights-hf-token-clear"]')?.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(saved.at(-1)).toBe("");
    expect(page.querySelector('[data-testid="highlights-hf-token-note"]')?.textContent).toContain("Token cleared.");
  });

  // #443 CP-6: the "Past streams" group.
  it("renders bound, missing, and ambiguous past streams with their states and the hard limits", async () => {
    const base = Date.parse("2026-12-20T18:00:00Z");
    window.streamCleric = bridge({
      highlightsSessions: async () => ({
        clipsReady: true,
        sessions: [
          { sessionId: "s-bound", startedAtMs: base, endedAtMs: base + 3_600_000, state: "bound", title: "Holiday stream", vodCreatedAtMs: base },
          { sessionId: "s-missing", startedAtMs: base, endedAtMs: base + 3_600_000, state: "vod-missing", reason: "No VOD found — it may have expired, still be processing, or VOD storage is off for the channel" },
          { sessionId: "s-ambiguous", startedAtMs: base, endedAtMs: base + 3_600_000, state: "ambiguous", candidateCount: 2 },
        ],
      }),
    });
    const page = await mount();
    expect(page.querySelector('[data-testid="highlight-session-s-bound"]')?.textContent).toContain("Holiday stream");
    expect(page.querySelector('[data-testid="highlight-session-state-s-missing"]')?.textContent).toContain("No VOD found");
    expect(page.querySelector('[data-testid="highlight-session-state-s-ambiguous"]')?.textContent).toContain("Several VODs match");
    expect(page.querySelector('[data-testid="highlight-session-start-s-missing"]')).toBeNull();
    expect(page.querySelector('[data-testid="highlight-session-start-s-ambiguous"]')).toBeNull();
    // All three hard-limit facts are readable without hovering.
    const limits = page.querySelector('[data-testid="highlights-past-streams-limits"]')?.textContent ?? "";
    expect(limits).toContain("public clips");
    expect(limits).toContain("stay on your channel");
    expect(limits).toContain("delete");
    expect(limits).toContain("landscape");
  });

  it("starts a bound past stream through the session action and lands on the new run", async () => {
    const started: string[] = [];
    window.streamCleric = bridge({
      highlightsListRuns: async () => [
        run({ runId: "run-1" }),
        run({ runId: "run-9", sourceKind: "twitch-vod", sourceName: "vod-9" }),
      ],
      highlightsSessions: async () => ({
        clipsReady: true,
        sessions: [{ sessionId: "s1", startedAtMs: Date.now(), endedAtMs: Date.now(), state: "bound", title: "Stream one" }],
      }),
      highlightsStartSession: async (sessionId: string) => {
        started.push(sessionId);
        return "run-9";
      },
      highlightsCandidates: async () => candidates([]),
      highlightsSelection: async () => ({ version: 1, picks: [], updatedAt: 0 }),
    });
    const page = await mount();
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlight-session-start-s1"]')?.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(started).toEqual(["s1"]);
    expect(page.querySelector('[data-testid="highlight-run-run-9"]')?.getAttribute("aria-pressed")).toBe("true");
  });

  it("opens an already-started past stream instead of starting a new run", async () => {
    let startCalls = 0;
    window.streamCleric = bridge({
      highlightsListRuns: async () => [
        run({ runId: "run-1" }),
        run({ runId: "run-7", sourceKind: "twitch-vod", sourceName: "vod-7" }),
      ],
      highlightsSessions: async () => ({
        clipsReady: true,
        sessions: [{ sessionId: "s7", startedAtMs: Date.now(), endedAtMs: Date.now(), state: "bound", title: "Old stream", runId: "run-7" }],
      }),
      highlightsStartSession: async () => {
        startCalls += 1;
        return "new";
      },
      highlightsCandidates: async () => candidates([]),
      highlightsSelection: async () => ({ version: 1, picks: [], updatedAt: 0 }),
    });
    const page = await mount();
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlight-session-open-s7"]')?.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(startCalls).toBe(0);
    expect(page.querySelector('[data-testid="highlight-run-run-7"]')?.getAttribute("aria-pressed")).toBe("true");
  });

  it("shows the reconnect state instead of dead rows when clips cannot be made", async () => {
    window.streamCleric = bridge({
      highlightsSessions: async () => ({
        clipsReady: false,
        sessions: [{ sessionId: "s1", startedAtMs: Date.now(), endedAtMs: Date.now(), state: "bound", title: "Stream one" }],
      }),
    });
    const page = await mount();
    expect(page.querySelector('[data-testid="highlights-past-streams-reconnect"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="highlight-session-s1"]')).toBeNull();
    expect(page.querySelector('[data-testid="highlight-session-start-s1"]')).toBeNull();
  });

  it("shows a clip run's preview, muted badge, transcript, and not-ready reason per pick", async () => {
    window.streamCleric = bridge({
      highlightsListRuns: async () => [
        run({ runId: "run-1", sourceKind: "twitch-vod", sourceName: "vod-1", status: "success", step: "shortlist" }),
      ],
      highlightsCandidates: async () => candidates([candidate({ startSec: 30, endSec: 60 })]),
      highlightsSelection: async () => ({
        version: 1,
        picks: [{ startSec: 30, endSec: 60 }, { startSec: 70, endSec: 90 }],
        updatedAt: 1,
      }),
      highlightsReview: async () => ({
        runId: "run-1",
        state: "in-review",
        reelTitleLine: "",
        vodTitle: "",
        vodTitleLine: "",
        previews: ["preview-0.mp4"],
        outputs: null,
        chosenThumbnail: null,
        thumbnails: { "option-a": null, "option-b": null },
        picks: [
          { index: 0, startSec: 30, endSec: 60, ready: true, muted: true, preview: "preview-0.mp4", transcript: "that was huge" },
          { index: 1, startSec: 70, endSec: 90, ready: false, muted: false, reason: "The clip is still processing.", preview: null, transcript: "" },
        ],
      }),
      highlightsMediaRead: async () => null,
    });
    const page = await mount();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(page.querySelector('[data-testid="highlight-clip-picks"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="highlight-clip-pick-muted-0"]')?.textContent).toContain("Muted");
    expect(page.querySelector('[data-testid="highlight-clip-pick-transcript-0"]')?.textContent).toContain("that was huge");
    expect(page.querySelector('[data-testid="highlight-clip-pick-not-ready-1"]')?.textContent).toContain("The clip is still processing.");
    expect(page.querySelectorAll('[data-testid="highlight-preview"]').length).toBe(1);
  });

  // #433 Batch 2: the publish UI, the two thumbnail picks, and the published state.
  const THUMBNAILS: HighlightsReviewView["thumbnails"] = {
    "option-a": "/runs/run-1/thumbnails/option-a.jpg",
    "option-b": "/runs/run-1/thumbnails/option-b.jpg",
  };

  function finishedRun(): HighlightsRunView {
    return run({
      status: "success",
      report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: Date.now() },
    });
  }

  function reviewView(patch: Partial<HighlightsReviewView> = {}): HighlightsReviewView {
    return {
      runId: "run-1",
      state: "in-review",
      reelTitleLine: "",
      vodTitle: "",
      vodTitleLine: "",
      previews: [],
      outputs: null,
      chosenThumbnail: null,
      thumbnails: THUMBNAILS,
      ...patch,
    };
  }

  function reviewBridge(review: () => HighlightsReviewView, overrides: Partial<StreamClericApi> = {}): StreamClericApi {
    return bridge({
      highlightsListRuns: async () => [finishedRun()],
      highlightsCandidates: async () => candidates([candidate()]),
      highlightsSelection: async () => ({ version: 1, picks: [{ startSec: 30, endSec: 60 }], updatedAt: 1 }),
      highlightsReview: async () => review(),
      highlightsMediaRead: async () => null,
      ...overrides,
    });
  }

  async function mountReview(): Promise<HTMLDivElement> {
    const page = await mount(createElement(HighlightsView, {
      highlights: { ...defaultHighlights(), sourceFolder: "/recordings", exportFolder: "/exports", autoPrepareOfferSeen: true, reelBuildOfferSeen: true },
      onSaveHighlights: async () => undefined,
    }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    return page;
  }

  /** The VOD section is collapsed by default (#939); open it before using its controls. */
  async function openVod(page: HTMLElement): Promise<HTMLDetailsElement | null> {
    const details = page.querySelector<HTMLDetailsElement>('[data-testid="highlight-thumbnails-vod"]');
    if (details && !details.open) {
      await act(async () => {
        details.querySelector("summary")?.click();
      });
    }
    return details;
  }

  it("puts Start review after the Thumbnails section, and labels thumbnails optional (#915)", async () => {
    window.streamCleric = reviewBridge(() => reviewView({ state: "draft", thumbnails: { "option-a": null, "option-b": null } }));
    const page = await mountReview();

    const thumbnails = page.querySelector('[data-testid="highlight-thumbnails"]');
    const start = page.querySelector('[data-testid="highlight-review-start"]');
    expect(thumbnails).not.toBeNull();
    expect(start).not.toBeNull();
    // The committing action comes after every section it commits, including Thumbnails.
    expect(thumbnails!.compareDocumentPosition(start!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(page.querySelector('[data-testid="highlight-thumbnails-optional"]')?.textContent).toBe("Optional");
  });

  it("offers a quiet Customize thumbnail style shortcut to Settings (#913 PR 2)", async () => {
    let opened = 0;
    window.streamCleric = reviewBridge(() => reviewView({ state: "draft" }));
    const page = await mount(createElement(HighlightsView, {
      highlights: { ...defaultHighlights(), sourceFolder: "/recordings", exportFolder: "/exports", autoPrepareOfferSeen: true, reelBuildOfferSeen: true },
      onSaveHighlights: async () => undefined,
      onOpenThumbnailStyle: () => {
        opened += 1;
      },
      thumbnailStyleActive: { reel: true, vod: false },
    }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const row = page.querySelector('[data-testid="highlight-thumbnail-style"]');
    expect(row).not.toBeNull();
    expect(page.querySelector('[data-testid="highlight-thumbnail-style-open"]')?.textContent).toBe("Customize thumbnail style in Settings");
    expect(page.querySelector('[data-testid="highlight-thumbnail-style-note"]')?.textContent).toContain("applies to thumbnails you generate");

    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlight-thumbnail-style-open"]')?.click();
    });
    expect(opened).toBe(1);
  });

  it("labels the two thumbnail picks and keeps the VOD pick separate from the reel pick", async () => {
    const reelChoices: string[] = [];
    const vodChoices: string[] = [];
    const initial = reviewView({ chosenThumbnail: "option-a" });
    window.streamCleric = reviewBridge(() => initial, {
      highlightsThumbnailChoose: async (_runId: string, option: "option-a" | "option-b") => {
        reelChoices.push(option);
        return { ...initial, chosenThumbnail: option };
      },
      highlightsThumbnailChooseVod: async (_runId: string, option: "option-a" | "option-b") => {
        vodChoices.push(option);
        return { ...initial, chosenVodThumbnail: option };
      },
    });
    const page = await mountReview();

    const reelSection = page.querySelector('[data-testid="highlight-thumbnails-reel"]');
    const vodSection = await openVod(page);
    expect(reelSection?.querySelector('[data-testid="highlight-thumbnail-reel-row"]')?.textContent).toContain("Reel thumbnail");
    const vodRow = vodSection?.querySelector('[data-testid="highlight-vod-thumbnail-row"]');
    expect(vodRow?.textContent).toContain("VOD thumbnail");
    expect(vodRow?.textContent).toContain("The thumbnail for the full stream VOD. If you don't pick one, the VOD keeps the thumbnail YouTube gives it.");
    expect(vodSection?.querySelector('[data-testid="highlight-vod-thumbnail-choose-option-a"]')).not.toBeNull();
    expect(vodSection?.querySelector('[data-testid="highlight-vod-thumbnail-choose-option-b"]')).not.toBeNull();
    // The reel pick is option-a; the VOD pick starts empty and stays independent.
    expect(reelSection?.querySelector('[data-testid="highlight-thumbnail-choose-option-a"]')?.textContent).toBe("Chosen");
    expect(vodSection?.querySelector('[data-testid="highlight-vod-thumbnail-choose-option-a"]')?.textContent).toBe("Choose");

    await act(async () => {
      vodSection?.querySelector<HTMLButtonElement>('[data-testid="highlight-vod-thumbnail-choose-option-b"]')?.click();
    });

    expect(vodChoices).toEqual(["option-b"]);
    expect(reelChoices).toEqual([]);
    expect(vodSection?.querySelector('[data-testid="highlight-vod-thumbnail-choose-option-b"]')?.textContent).toBe("Chosen");
    expect(reelSection?.querySelector('[data-testid="highlight-thumbnail-choose-option-a"]')?.textContent).toBe("Chosen");
    expect(reelSection?.querySelector('[data-testid="highlight-thumbnail-choose-option-b"]')?.textContent).toBe("Choose");
  });

  it("keeps each format's fields, chips, and generated options in self-contained Reel and VOD sections (#939)", async () => {
    const proposal = {
      version: 1 as const,
      titling: {
        connectionLabel: "meta",
        model: "Ember 1.1",
        createdAt: 3,
        titles: ["The Run"],
        reelThumbnailLines: ["Big finish"],
        vodThumbnailLines: ["Full VOD"],
      },
    };
    window.streamCleric = reviewBridge(() => reviewView({ state: "in-review", thumbnails: THUMBNAILS }), {
      highlightsConnections: async () => [{ id: "meta", label: "meta", model: "profile-model", hasKey: true }],
      highlightsDraftTitles: async () => proposal,
    });
    const page = await mount(createElement(HighlightsView, {
      highlights: { ...defaultHighlights(), sourceFolder: "/recordings", exportFolder: "/exports", autoPrepareOfferSeen: true, reelBuildOfferSeen: true, titlingModel: { connectionId: "meta", model: "Ember 1.1" } },
      onSaveHighlights: async () => undefined,
    }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlights-draft-titles"]')?.click();
    });

    const reel = page.querySelector('[data-testid="highlight-thumbnails-reel"]');
    const vod = page.querySelector<HTMLDetailsElement>('[data-testid="highlight-thumbnails-vod"]');
    expect(reel).not.toBeNull();
    expect(vod).not.toBeNull();
    // Reel sits on top; VOD sits underneath.
    expect(reel!.compareDocumentPosition(vod!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Reel owns the reel line, its draft chips, and its generated picker.
    expect(reel!.querySelector('[data-testid="highlight-thumbnail-title-reel"]')).not.toBeNull();
    expect(reel!.querySelector('[data-testid="highlights-reel-line-option-0"]')).not.toBeNull();
    expect(reel!.querySelector('[data-testid="highlight-thumbnail-reel-row"]')).not.toBeNull();
    expect(reel!.querySelector('[data-testid="highlight-thumbnail-title-vod"]')).toBeNull();

    // VOD owns the title, its chips, the thumbnail line and its chips, and its picker.
    expect(vod!.querySelector('[data-testid="highlight-thumbnail-title-vod"]')).not.toBeNull();
    expect(vod!.querySelector('[data-testid="highlights-title-option-0"]')).not.toBeNull();
    expect(vod!.querySelector('[data-testid="highlight-thumbnail-line-vod"]')).not.toBeNull();
    expect(vod!.querySelector('[data-testid="highlights-vod-line-option-0"]')).not.toBeNull();
    expect(vod!.querySelector('[data-testid="highlight-vod-thumbnail-row"]')).not.toBeNull();
    expect(vod!.querySelector('[data-testid="highlight-thumbnail-title-reel"]')).toBeNull();

    // The shared "Model drafts" block is gone; the chip groups are section-owned.
    expect(vod!.querySelector('[data-testid="highlights-title-options"]')).not.toBeNull();
    expect(page.textContent).not.toContain("Model drafts");
  });

  it("starts the VOD section collapsed so a reel-only user never has to open it (#939)", async () => {
    window.streamCleric = reviewBridge(() => reviewView({ state: "in-review", thumbnails: THUMBNAILS }));
    const page = await mountReview();

    const reel = page.querySelector('[data-testid="highlight-thumbnails-reel"]');
    const vod = page.querySelector<HTMLDetailsElement>('[data-testid="highlight-thumbnails-vod"]');
    expect(reel).not.toBeNull();
    expect(reel!.tagName).toBe("SECTION");
    expect(vod).not.toBeNull();
    expect(vod!.tagName).toBe("DETAILS");
    expect(vod!.open).toBe(false);
    expect(vod!.querySelector("summary")?.textContent).toBe("VOD (optional)");
    expect(vod!.querySelector('[data-testid="highlight-thumbnails-vod-note"]')?.textContent).toContain("Nothing here is required");

    // Session-local: the native disclosure opens and closes in place, with no persistence.
    await act(async () => {
      vod!.querySelector("summary")?.click();
    });
    expect(vod!.open).toBe(true);
    await act(async () => {
      vod!.querySelector("summary")?.click();
    });
    expect(vod!.open).toBe(false);

    // Nothing inside the VOD section is required for the reel flow.
    for (const field of vod!.querySelectorAll("input")) {
      expect(field.hasAttribute("required")).toBe(false);
    }
  });

  it("publishes a rendered reel from Final outputs and shows a thumbnail failure after the video lands", async () => {
    const published: string[] = [];
    const rendered = reviewView({ state: "rendered", outputs: { reel: "/runs/run-1/reel.mp4" } });
    window.streamCleric = reviewBridge(() => rendered, {
      highlightsPublish: async (runId: string) => {
        published.push(runId);
        return {
          review: {
            ...rendered,
            state: "published",
            publishedAt: 9,
            publishedVideoId: "vid-123",
            reelThumbnail: "set",
            vodThumbnail: "failed",
            vodThumbnailNote: "Thumbnails.set returned 403.",
          },
          thumbnailError: "The VOD thumbnail could not be set: Thumbnails.set returned 403.",
        };
      },
    });
    const page = await mountReview();

    const button = page.querySelector<HTMLButtonElement>('[data-testid="highlights-publish"]');
    expect(button?.textContent).toBe("Publish to YouTube");
    expect(page.querySelector('[data-testid="highlights-publish-note"]')?.textContent).toContain("Uploads the reel to your YouTube channel and sets the thumbnails you picked.");

    await act(async () => {
      button?.click();
    });

    expect(published).toEqual(["run-1"]);
    expect(page.querySelector('[data-testid="highlight-review-state"]')?.textContent).toBe("Published.");
    expect(page.querySelector('[data-testid="highlights-publish-thumbnail-error"]')?.textContent).toContain("The VOD thumbnail could not be set");
    expect(page.querySelector('[data-testid="highlights-published-id"]')?.textContent).toContain("vid-123");
  });

  it("links a completed VOD run's created clips in the publish/completion flow (#443 GAP 2)", async () => {
    const rendered = reviewView({
      state: "rendered",
      outputs: { reel: "/runs/run-1/reel.mp4" },
      createdClips: [
        { url: "https://clips.twitch.tv/clip-1", title: "Holiday highlight · 2026-12-25 · 0:05–0:35", startSec: 5, endSec: 35 },
      ],
    });
    window.streamCleric = reviewBridge(() => rendered);
    const page = await mountReview();

    const block = page.querySelector('[data-testid="highlight-created-clips"]');
    expect(block?.textContent).toContain("Clips on your channel");
    expect(block?.textContent).toContain("These clips are public on your Twitch channel and stay there.");
    const link = block?.querySelector("a");
    expect(link?.getAttribute("href")).toBe("https://clips.twitch.tv/clip-1");
    expect(link?.textContent).toContain("Holiday highlight");
    expect(block?.textContent).toContain("0:05–0:35");
  });

  it("does not show the created-clips block until the clips phase has created one (#443 GAP 2)", async () => {
    window.streamCleric = reviewBridge(() => reviewView({ state: "in-review" }));
    const page = await mountReview();
    expect(page.querySelector('[data-testid="highlight-created-clips"]')).toBeNull();
  });

  it("surfaces a typed publish refusal through the error line unchanged", async () => {
    const rendered = reviewView({ state: "rendered", outputs: { reel: "/runs/run-1/reel.mp4" } });
    window.streamCleric = reviewBridge(() => rendered, {
      highlightsPublish: async () => {
        throw new Error("Allow YouTube uploads on your account before publishing.");
      },
    });
    const page = await mountReview();
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlights-publish"]')?.click();
    });
    expect(page.querySelector('[data-testid="highlights-publish-error"]')?.textContent).toBe("Allow YouTube uploads on your account before publishing.");
    expect(page.querySelector('[data-testid="highlight-review-state"]')?.textContent).toBe("Rendered.");
  });

  it("describes each published thumbnail outcome in plain words, including an unpicked VOD", async () => {
    const cases: ReadonlyArray<[Partial<HighlightsReviewView>, string[]]> = [
      [
        { reelThumbnail: "set", vodThumbnail: "set" },
        ["Reel thumbnail set.", "VOD thumbnail set."],
      ],
      [
        { reelThumbnail: "skipped-no-pick", vodThumbnail: "skipped-no-pick" },
        ["Reel thumbnail: none was picked, so none was set.", "VOD thumbnail: none was picked, so the VOD kept YouTube's thumbnail."],
      ],
      [
        { reelThumbnail: "failed", vodThumbnail: "skipped-not-identified", vodThumbnailNote: "No upload matched the stream." },
        ["Reel thumbnail could not be set.", "VOD thumbnail: the stream's VOD could not be identified — No upload matched the stream."],
      ],
      [
        { reelThumbnail: "failed", vodThumbnail: "failed", vodThumbnailNote: "Thumbnails.set returned 403." },
        ["Reel thumbnail could not be set.", "VOD thumbnail could not be set — Thumbnails.set returned 403."],
      ],
    ];

    for (const [outcomes, lines] of cases) {
      window.streamCleric = reviewBridge(() => reviewView({
        state: "published",
        outputs: { reel: "/runs/run-1/reel.mp4" },
        publishedAt: 9,
        publishedVideoId: "vid-42",
        ...outcomes,
      }));
      const page = await mountReview();
      expect(page.querySelector('[data-testid="highlights-published-id"]')?.textContent).toContain("vid-42");
      const block = page.querySelector('[data-testid="highlights-published-thumbnails"]');
      for (const line of lines) expect(block?.textContent).toContain(line);

      act(() => root?.unmount());
      host?.remove();
      root = null;
      host = null;
    }
  });

  // #753 MS-6: the picker footer count and the Door A checkbox states.
  it("counts selected streams and their footage in the multi-select footer", async () => {
    window.streamCleric = bridge({
      highlightsSources: async () => ({
        folder: "/recordings",
        files: [
          { name: "a.mp4", path: "/recordings/a.mp4", sizeBytes: 10, modifiedAt: Date.now(), hasSignals: false },
          { name: "b.mp4", path: "/recordings/b.mp4", sizeBytes: 10, modifiedAt: Date.now(), hasSignals: false },
        ],
      }),
      highlightsSourceDurations: async () => ({ "/recordings/a.mp4": 60, "/recordings/b.mp4": 60 }),
      highlightsSessions: async () => ({
        clipsReady: true,
        sessions: [{ sessionId: "s1", startedAtMs: Date.now(), endedAtMs: Date.now(), state: "bound", title: "Stream one", durationSec: 60 }],
      }),
      highlightsListRuns: async () => [],
    });
    const page = await mount();
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlights-multi-select-toggle"]')?.click();
    });
    await act(async () => {
      page.querySelector<HTMLInputElement>('[data-testid="highlight-source-a.mp4"] input')?.click();
      page.querySelector<HTMLInputElement>('[data-testid="highlight-session-s1"] input')?.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const footer = page.querySelector('[data-testid="highlights-picker-footer"]')?.textContent ?? "";
    expect(footer).toContain("2 streams selected");
    expect(footer).toContain("about 0:02 of footage");
    expect(page.querySelector('[data-testid="highlights-start-compilation"]')).not.toBeNull();
  });

  it("states the clip deliverable plainly in the compilation start confirmation (#443 GAP 3)", async () => {
    window.streamCleric = bridge({
      highlightsListRuns: async () => [],
      highlightsSessions: async () => ({
        clipsReady: true,
        sessions: [{ sessionId: "s1", startedAtMs: Date.now(), endedAtMs: Date.now(), state: "bound", title: "Stream one", durationSec: 600 }],
      }),
    });
    const page = await mount();
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlights-multi-select-toggle"]')?.click();
    });
    await act(async () => {
      page.querySelector<HTMLInputElement>('[data-testid="highlight-session-s1"] input')?.click();
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="highlights-start-compilation"]')?.click();
    });
    const dialog = page.querySelector('[role="dialog"]')?.textContent ?? "";
    expect(dialog).toContain("Start this compilation?");
    expect(dialog).toContain("create public clips on your Twitch channel");
    expect(dialog).toContain("They stay there");
    expect(dialog).toContain("can't delete them");
    expect(dialog).toContain("only landscape streams work");
  });

  it("shows the Door A checkbox, Save again, and asks before removing copied media", async () => {
    const saves: { runId: string; collectionIds?: string[] }[] = [];
    const removes: string[] = [];
    let poolState = { saved: false, entryCount: 0, picksChanged: false, hasCopiedMedia: false };
    window.streamCleric = bridge({
      highlightsListRuns: async () => [run({ runId: "run-1", status: "success", step: "shortlist" })],
      highlightsCandidates: async () => candidates([candidate()]),
      highlightsSelection: async () => ({ version: 1, picks: [{ startSec: 30, endSec: 60 }], updatedAt: 1 }),
      highlightsPoolState: async () => poolState,
      highlightsPoolMaterial: async () => ({ entries: [], collections: [], runs: [], sessions: [] }),
      highlightsPoolSave: async (runId: string, collectionIds?: string[]) => {
        saves.push({ runId, collectionIds });
        poolState = { saved: true, entryCount: 1, picksChanged: false, hasCopiedMedia: false };
        return { saved: 1 };
      },
      highlightsPoolRemoveRun: async (runId: string) => {
        removes.push(runId);
        poolState = { saved: false, entryCount: 0, picksChanged: false, hasCopiedMedia: false };
      },
      highlightsReview: async () => ({
        runId: "run-1",
        state: "draft",
        reelTitleLine: "",
        vodTitle: "",
        vodTitleLine: "",
        previews: [],
        outputs: null,
        chosenThumbnail: null,
        thumbnails: { "option-a": null, "option-b": null },
      }),
    });
    let page = await mount();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const checkbox = page.querySelector<HTMLInputElement>('[data-testid="highlight-pool-save"]');
    expect(checkbox).not.toBeNull();
    expect(checkbox?.checked).toBe(false);
    await act(async () => {
      checkbox?.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(saves).toEqual([{ runId: "run-1", collectionIds: [] }]);

    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    poolState = { saved: true, entryCount: 1, picksChanged: true, hasCopiedMedia: true };
    page = await mount();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(page.querySelector<HTMLInputElement>('[data-testid="highlight-pool-save"]')?.checked).toBe(true);
    expect(page.querySelector('[data-testid="highlight-pool-save-again"]')?.textContent).toContain("Picks changed");
    await act(async () => {
      page.querySelector<HTMLInputElement>('[data-testid="highlight-pool-save"]')?.click();
    });
    expect(page.querySelector('[role="dialog"]')?.textContent).toContain("copied");
    expect(removes).toEqual([]);
  });
});
