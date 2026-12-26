// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsView } from "../src/renderer/components/HighlightsView";
import { defaultHighlights, type HighlightsSettings } from "../src/shared/highlights";
import type { StreamClericApi } from "../src/shared/api";

const HIGHLIGHTS: HighlightsSettings = { ...defaultHighlights(), sourceFolder: "/recordings", autoPrepareOfferSeen: true };

function bridge(overrides: Partial<StreamClericApi> = {}): StreamClericApi {
  return {
    highlightsListRuns: async () => [],
    highlightsSources: async () => ({ folder: "", files: [] }),
    highlightsSessions: async () => ({ clipsReady: true, sessions: [] }),
    highlightsPickFolder: async () => null,
    highlightsStartRun: async () => {
      throw new Error("not used");
    },
    highlightsConnections: async () => [],
    highlightsTranscriptionState: async () => ({ hasToken: false, modelPresent: false }),
    obsConnection: async () => null,
    onEvent: () => () => undefined,
    ...overrides,
  } as unknown as StreamClericApi;
}

function sources(count: number): { folder: string; files: { name: string; path: string; sizeBytes: number; modifiedAt: number; hasSignals: boolean }[] } {
  return {
    folder: "/recordings",
    files: Array.from({ length: count }, (_, index) => ({
      name: `recording-${index + 1}.mp4`,
      path: `/recordings/recording-${index + 1}.mp4`,
      sizeBytes: 1_000,
      // The listing arrives newest first; the renderer must keep that order.
      modifiedAt: 10_000 - index,
      hasSignals: false,
    })),
  };
}

describe("Highlights space and layout", () => {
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

  function rows(page: HTMLElement): string[] {
    return [...page.querySelectorAll<HTMLElement>('[data-testid^="highlight-source-"]')]
      .map((node) => node.getAttribute("data-testid")?.replace("highlight-source-", "") ?? "");
  }

  function button(page: HTMLElement, testId: string): HTMLButtonElement | null {
    return page.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
  }

  it("opens the recordings list on the newest five and expands to all", async () => {
    window.streamCleric = bridge({ highlightsSources: async () => sources(8) });
    const page = await mount();

    expect(rows(page)).toEqual([
      "recording-1.mp4",
      "recording-2.mp4",
      "recording-3.mp4",
      "recording-4.mp4",
      "recording-5.mp4",
    ]);
    const toggle = button(page, "highlights-sources-toggle");
    expect(toggle?.textContent).toBe("Show all 8 recordings");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");

    await act(async () => toggle?.click());
    expect(rows(page)).toHaveLength(8);
    expect(button(page, "highlights-sources-toggle")?.textContent).toBe("Show fewer");
    expect(button(page, "highlights-sources-toggle")?.getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps a selection outside the recent five when the list collapses", async () => {
    const started: string[] = [];
    window.streamCleric = bridge({
      highlightsSources: async () => sources(8),
      highlightsStartRun: async (path: string) => {
        started.push(path);
        throw new Error("stop before rendering a run");
      },
    });
    const page = await mount();

    await act(async () => button(page, "highlights-sources-toggle")?.click());
    const seventh = page.querySelector<HTMLButtonElement>('[data-testid="highlight-source-recording-7.mp4"]');
    expect(seventh).not.toBeNull();
    await act(async () => seventh?.click());
    expect(seventh?.getAttribute("aria-pressed")).toBe("true");

    await act(async () => button(page, "highlights-sources-toggle")?.click());
    expect(page.querySelector('[data-testid="highlight-source-recording-7.mp4"]')).toBeNull();
    // The selection is by path, so it survives the row being folded away.
    const start = button(page, "highlights-start");
    expect(start?.disabled).toBe(false);
    await act(async () => start?.click());
    expect(started).toEqual(["/recordings/recording-7.mp4"]);

    await act(async () => button(page, "highlights-sources-toggle")?.click());
    const restored = page.querySelector<HTMLButtonElement>('[data-testid="highlight-source-recording-7.mp4"]');
    expect(restored?.getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps one Advanced options disclosure with the three headed groups", async () => {
    window.streamCleric = bridge({ highlightsSources: async () => sources(1) });
    const page = await mount();
    const settings = page.querySelector('[data-testid="highlights-settings"]');
    expect(settings).not.toBeNull();

    const summaries = [...(settings?.querySelectorAll("summary") ?? [])].map((node) => node.textContent);
    expect(summaries).toContain("Advanced options");
    expect(summaries).not.toContain("Advanced — Transcription");
    expect(summaries).not.toContain("Advanced — Automation");
    expect(summaries).not.toContain("Advanced — Brains and model help");
    expect((settings?.textContent?.match(/Advanced options/g) ?? []).length).toBe(1);

    const advanced = page.querySelector<HTMLDetailsElement>('[data-testid="highlights-advanced"]');
    expect(advanced?.open).toBe(false);
    expect(advanced?.querySelector('[data-testid="highlights-advanced-transcription"] h4')?.textContent).toBe("Transcription");
    expect(advanced?.querySelector('[data-testid="highlights-advanced-automation"] h4')?.textContent).toBe("Automation");
    expect(advanced?.querySelector('[data-testid="highlights-model-help"] h4')?.textContent).toBe("Brains and model help");
    // The controls and their testids stay exactly where they were.
    expect(advanced?.querySelector('[data-testid="highlights-model"]')).not.toBeNull();
    expect(advanced?.querySelector('[data-testid="highlights-auto-prepare"]')).not.toBeNull();
    expect(advanced?.querySelector('[data-testid="highlights-transcription-setup"]')).not.toBeNull();
  });
});
