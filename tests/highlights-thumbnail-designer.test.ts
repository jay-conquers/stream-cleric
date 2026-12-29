// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import fs from "node:fs";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { asSettingsPatch } from "../src/main/ipc-args";
import { SettingsStore } from "../src/main/settings";
import type { SettingsPatch, StreamClericApi } from "../src/shared/api";
import type { HighlightsCandidateView, HighlightsCandidatesView } from "../src/shared/highlights-candidates";
import type { HighlightsRunView } from "../src/shared/highlights";
import type { Settings } from "../src/shared/types";
import { sanitizeThumbnailStyleProfile, thumbnailStylePresets } from "../src/shared/thumbnail-style";
import { flushDurableWrites } from "../src/shared/durable-write";
import { HighlightsSection } from "../src/renderer/components/settings/HighlightsSection";
import { SettingsProvider, type SettingsViewModel } from "../src/renderer/components/settings/settings-context";
import { transparentPng } from "./helpers/png";
import { tempDir as makeTemp } from "./helpers/tmp";

const tempDirs: string[] = [];

afterEach(async () => {
  // A settings write's history file is durable and async; let it land before
  // the temp folder goes away so cleanup cannot race the write.
  await flushDurableWrites();
  delete window.streamCleric;
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

function tempDir(): string {
  const dir = makeTemp("cleric-thumb-designer-");
  tempDirs.push(dir);
  return dir;
}

async function settingsWith(thumbnailStyle: Settings["thumbnailStyle"]): Promise<Settings> {
  const store = new SettingsStore(tempDir());
  return store.update({ thumbnailStyle });
}

const RUN: HighlightsRunView = {
  runId: "run-1",
  sourcePath: "/recordings/stream.mp4",
  sourceName: "stream.mp4",
  sourceNames: ["stream.mp4"],
  sourceCount: 1,
  sourceKind: "file",
  createdAt: 1_000,
  step: "shortlist",
  status: "success",
  heartbeat: 1_000,
  report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 1_000 },
};

function candidate(overrides: Partial<HighlightsCandidateView> = {}): HighlightsCandidateView {
  return {
    startSec: 30,
    endSec: 60,
    score: 0.7,
    reasons: { loudness: 0.7, chat: 0, events: 0, keywords: 0 },
    seeds: ["loudness"],
    transcript: "that was huge",
    thumbnail: { mime: "image/png", bytes: transparentPng(320, 180) },
    frameFile: "frame-10000.jpg",
    ...overrides,
  };
}

function candidates(list: HighlightsCandidateView[]): HighlightsCandidatesView {
  return { runId: "run-1", durationSec: 300, candidates: list };
}

function bridge(options: { runs?: HighlightsRunView[]; candidates?: HighlightsCandidatesView } = {}): StreamClericApi {
  return {
    highlightsListRuns: async () => options.runs ?? [],
    highlightsCandidates: async () => options.candidates ?? candidates([]),
    highlightsThumbnailPreview: async () => ({ mime: "image/png", bytes: transparentPng(1280, 720) }),
    pickMediaFile: async () => null,
  } as unknown as StreamClericApi;
}

describe("thumbnail style designer (#913 PR 2)", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  let saved: SettingsPatch[] = [];

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    host?.remove();
    root = null;
    host = null;
    saved = [];
  });

  async function settle(ms = 10): Promise<void> {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
    });
  }

  async function mount(settings: Settings): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const viewModel = {
      settings,
      onSave: async (patch: SettingsPatch) => {
        saved.push(patch);
      },
      setError: () => undefined,
    } as unknown as SettingsViewModel;
    await act(async () => {
      root?.render(createElement(SettingsProvider, { value: viewModel }, createElement(HighlightsSection)));
    });
    await settle();
    return host;
  }

  function button(page: HTMLElement, testId: string): HTMLButtonElement {
    const found = page.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
    if (!found) throw new Error(`missing ${testId}`);
    return found;
  }

  function checkbox(page: HTMLElement, testId: string): HTMLInputElement {
    const found = page.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`);
    if (!found) throw new Error(`missing ${testId}`);
    return found;
  }

  it("renders every control group with a saved profile", async () => {
    const preset = thumbnailStylePresets()[0]?.profile;
    if (!preset) throw new Error("expected a preset");
    window.streamCleric = bridge();
    const page = await mount(await settingsWith(preset));

    for (const group of [
      "thumbnail-enable",
      "thumbnail-font",
      "thumbnail-text-treatment",
      "thumbnail-lines",
      "thumbnail-logo",
      "thumbnail-format-panel",
      "thumbnail-preview",
    ]) {
      expect(page.querySelector(`[data-testid="${group}"]`), group).not.toBeNull();
    }
    expect(page.querySelector('[data-testid="thumbnail-logo"]')?.textContent).toContain("Logo / watermark");
    expect(page.querySelector('[data-testid="thumbnail-font-picker"]')?.textContent).toContain("Montserrat ExtraBold");
    expect(checkbox(page, "thumbnail-enable-toggle").checked).toBe(true);
  });

  it("applying a preset updates the draft without saving", async () => {
    const clean = thumbnailStylePresets()[0]?.profile;
    if (!clean) throw new Error("expected a preset");
    window.streamCleric = bridge();
    const page = await mount(await settingsWith(clean));

    await act(async () => {
      button(page, "thumbnail-preset-panel").click();
    });

    expect(saved).toHaveLength(0);
    expect(checkbox(page, "thumbnail-font-archivo-black").checked).toBe(true);
    expect(checkbox(page, "thumbnail-panel-enabled").checked).toBe(true);
    expect(page.querySelector('[data-testid="unsaved-status"]')?.textContent).toBe("Unsaved changes");
  });

  it("toggling the style off saves null", async () => {
    const preset = thumbnailStylePresets()[0]?.profile;
    if (!preset) throw new Error("expected a preset");
    window.streamCleric = bridge();
    const page = await mount(await settingsWith(preset));

    await act(async () => {
      checkbox(page, "thumbnail-enable-toggle").click();
    });
    await settle();
    await act(async () => {
      button(page, "unsaved-save").click();
    });
    await settle();

    expect(saved).toEqual([{ thumbnailStyle: null }]);
  });

  it("sends the sanitized draft profile through the settings save path", async () => {
    window.streamCleric = bridge();
    const page = await mount(await settingsWith(null));
    const bold = thumbnailStylePresets()[2]?.profile;
    if (!bold) throw new Error("expected a preset");

    await act(async () => {
      button(page, "thumbnail-preset-full-bleed-bold").click();
    });
    await settle();
    await act(async () => {
      button(page, "unsaved-save").click();
    });
    await settle();

    expect(saved).toHaveLength(1);
    const patch = asSettingsPatch(saved[0]);
    const expected = sanitizeThumbnailStyleProfile(bold);
    expect(patch.thumbnailStyle).toEqual(expected);
    // The real main-process path: the allowlist accepts the slice and the
    // settings store rebuilds it through PR 1's sanitizer.
    const persisted = await new SettingsStore(tempDir()).update(patch, { commit: true });
    expect(persisted.thumbnailStyle).toEqual(expected);
  });

  it("locks Save until a preview renders when a real frame is available", async () => {
    const preset = thumbnailStylePresets()[0]?.profile;
    if (!preset) throw new Error("expected a preset");
    window.streamCleric = bridge({ runs: [RUN], candidates: candidates([candidate()]) });
    const page = await mount(await settingsWith(preset));
    await settle(20);

    expect(page.querySelector('[data-testid="thumbnail-preview-label"]')?.textContent).toBe("Preview");

    await act(async () => {
      checkbox(page, "thumbnail-font-anton").click();
    });
    await settle();

    expect(page.querySelector('[data-testid="thumbnail-preview-label"]')?.textContent).toBe("Preview — unsaved");
    expect(button(page, "unsaved-save").disabled).toBe(true);
    expect(page.querySelector('[data-testid="unsaved-hint"]')?.textContent).toContain("preview");

    await settle(500);
    expect(button(page, "unsaved-save").disabled).toBe(false);
    expect(page.querySelector('[data-testid="thumbnail-preview-image"]')).not.toBeNull();
  });

  it("shows the plain-words empty state and allows saving with no run frame", async () => {
    const preset = thumbnailStylePresets()[0]?.profile;
    if (!preset) throw new Error("expected a preset");
    window.streamCleric = bridge();
    const page = await mount(await settingsWith(preset));

    expect(page.querySelector('[data-testid="thumbnail-preview-empty"]')?.textContent)
      .toContain("Run highlights on a stream first — the preview needs a real frame from one of your streams.");
    expect(page.querySelector('[data-testid="thumbnail-preview-image"]')).toBeNull();

    await act(async () => {
      checkbox(page, "thumbnail-shadow").click();
    });
    await settle();
    expect(button(page, "unsaved-save").disabled).toBe(false);
  });
});
