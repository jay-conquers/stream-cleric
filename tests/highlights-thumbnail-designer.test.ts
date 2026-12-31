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
import { recreationProfile } from "./helpers/thumbnail-profiles";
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

async function settingsWith(reelThumbnailStyle: Settings["reelThumbnailStyle"], vodThumbnailStyle: Settings["vodThumbnailStyle"] = null): Promise<Settings> {
  const store = new SettingsStore(tempDir());
  return store.update({ reelThumbnailStyle, vodThumbnailStyle });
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

function bridge(options: {
  runs?: HighlightsRunView[];
  candidates?: HighlightsCandidatesView;
  preview?: () => Promise<{ mime: string; bytes: Uint8Array }>;
  pickMediaFile?: () => Promise<string | null>;
} = {}): StreamClericApi {
  return {
    highlightsListRuns: async () => options.runs ?? [],
    highlightsCandidates: async () => options.candidates ?? candidates([]),
    highlightsThumbnailPreview: async () => (options.preview
      ? options.preview()
      : { mime: "image/png", bytes: transparentPng(1280, 720) }),
    pickMediaFile: options.pickMediaFile ?? (async () => null),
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

  function select(page: HTMLElement, testId: string): HTMLSelectElement {
    const found = page.querySelector<HTMLSelectElement>(`[data-testid="${testId}"]`);
    if (!found) throw new Error(`missing ${testId}`);
    return found;
  }

  function setSelect(element: HTMLSelectElement, value: string): void {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(element, value);
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function numberInput(page: HTMLElement, testId: string): HTMLInputElement {
    const found = page.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`);
    if (!found) throw new Error(`missing ${testId}`);
    return found;
  }

  function setInput(element: HTMLInputElement, value: string): void {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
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
    // The per-format corner lives with the shared corner, not in the panel group.
    expect(page.querySelector('[data-testid="thumbnail-logo"] [data-testid="thumbnail-format-logo-corner"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="thumbnail-format-panel"] [data-testid="thumbnail-format-logo-corner"]')).toBeNull();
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

    expect(saved).toEqual([{ reelThumbnailStyle: null }]);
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
    expect(patch.reelThumbnailStyle).toEqual(expected);
    // The real main-process path: the allowlist accepts the slice and the
    // settings store rebuilds it through PR 1's sanitizer.
    const persisted = await new SettingsStore(tempDir()).update(patch, { commit: true });
    expect(persisted.reelThumbnailStyle).toEqual(expected);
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

  it("holds Save while a post-edit preview is in flight, before the debounce fires", async () => {
    const preset = thumbnailStylePresets()[0]?.profile;
    if (!preset) throw new Error("expected a preset");
    let calls = 0;
    let release: (() => void) | undefined;
    window.streamCleric = bridge({
      runs: [RUN],
      candidates: candidates([candidate()]),
      preview: async () => {
        calls += 1;
        if (calls > 2) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return { mime: "image/png", bytes: transparentPng(1280, 720) };
      },
    });
    const page = await mount(await settingsWith(preset));
    await settle(500);

    // First edit: its own preview settles, so the bar becomes visible with Save enabled.
    await act(async () => {
      checkbox(page, "thumbnail-font-anton").click();
    });
    await settle(500);
    expect(calls).toBe(2);
    expect(button(page, "unsaved-save").disabled).toBe(false);

    // Second edit: the preview for this draft is held before the debounce fires.
    await act(async () => {
      checkbox(page, "thumbnail-shadow").click();
    });
    expect(calls).toBe(2);
    expect(button(page, "unsaved-save").disabled).toBe(true);
    expect(page.querySelector('[data-testid="unsaved-hint"]')?.textContent)
      .toContain("Waiting for the preview to render");

    await settle(400);
    expect(calls).toBe(3);
    expect(button(page, "unsaved-save").disabled).toBe(true);

    await act(async () => {
      release?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle();
    expect(button(page, "unsaved-save").disabled).toBe(false);
  });

  it("keeps Save disabled after a preview error and re-enables it after a successful re-render", async () => {
    const preset = thumbnailStylePresets()[0]?.profile;
    if (!preset) throw new Error("expected a preset");
    let calls = 0;
    window.streamCleric = bridge({
      runs: [RUN],
      candidates: candidates([candidate()]),
      preview: async () => {
        calls += 1;
        if (calls === 2) throw new Error("That frame would not render.");
        return { mime: "image/png", bytes: transparentPng(1280, 720) };
      },
    });
    const page = await mount(await settingsWith(preset));
    await settle(500);

    await act(async () => {
      checkbox(page, "thumbnail-font-anton").click();
    });
    await settle(500);
    expect(calls).toBe(2);
    expect(button(page, "unsaved-save").disabled).toBe(true);
    expect(page.querySelector('[data-testid="thumbnail-preview-error"]')?.textContent)
      .toContain("That frame would not render.");
    expect(page.querySelector('[data-testid="unsaved-hint"]')?.textContent)
      .toContain("could not be rendered");

    await act(async () => {
      checkbox(page, "thumbnail-shadow").click();
    });
    await settle(500);
    expect(calls).toBe(3);
    expect(page.querySelector('[data-testid="thumbnail-preview-error"]')).toBeNull();
    expect(button(page, "unsaved-save").disabled).toBe(false);
  });

  it("switching format reconfigures the per-format groups", async () => {
    const preset = thumbnailStylePresets()[1]?.profile;
    if (!preset) throw new Error("expected a panel preset");
    window.streamCleric = bridge();
    const page = await mount(await settingsWith(preset));

    expect(page.querySelector('[data-testid="thumbnail-format-panel"] h4')?.textContent).toBe("Reel panel");
    expect(page.querySelector('[data-testid="thumbnail-lines"] h4')?.textContent).toContain("Reel");
    expect(checkbox(page, "thumbnail-panel-enabled").checked).toBe(true);

    await act(async () => {
      button(page, "thumbnail-format-vod").click();
    });
    expect(page.querySelector('[data-testid="thumbnail-format-panel"] h4')?.textContent).toBe("VOD panel");
    expect(page.querySelector('[data-testid="thumbnail-lines"] h4')?.textContent).toContain("VOD");
    expect(checkbox(page, "thumbnail-panel-enabled").checked).toBe(true);

    await act(async () => {
      checkbox(page, "thumbnail-panel-enabled").click();
    });
    await settle();
    expect(checkbox(page, "thumbnail-panel-enabled").checked).toBe(false);

    await act(async () => {
      button(page, "thumbnail-format-reel").click();
    });
    expect(page.querySelector('[data-testid="thumbnail-format-panel"] h4')?.textContent).toBe("Reel panel");
    expect(checkbox(page, "thumbnail-panel-enabled").checked).toBe(true);

    await act(async () => {
      button(page, "thumbnail-format-vod").click();
    });
    expect(checkbox(page, "thumbnail-panel-enabled").checked).toBe(false);
  });

  it("reports a frame lookup failure as a preview error and keeps Save locked", async () => {
    const preset = thumbnailStylePresets()[0]?.profile;
    if (!preset) throw new Error("expected a preset");
    // A finished run exists, but none of its candidates carries a cached frame.
    window.streamCleric = bridge({ runs: [RUN], candidates: candidates([]) });
    const page = await mount(await settingsWith(preset));
    await settle(20);

    expect(page.querySelector('[data-testid="thumbnail-preview-empty"]')).toBeNull();
    expect(page.querySelector('[data-testid="thumbnail-preview-error"]')?.textContent)
      .toContain("No frame could be loaded from your runs.");

    await act(async () => {
      checkbox(page, "thumbnail-shadow").click();
    });
    await settle();
    expect(button(page, "unsaved-save").disabled).toBe(true);
    expect(page.querySelector('[data-testid="unsaved-hint"]')?.textContent)
      .toContain("No frame could be loaded from your runs");
  });

  it("reveals the panel image button without opening the picker", async () => {
    const preset = thumbnailStylePresets()[1]?.profile;
    if (!preset) throw new Error("expected a panel preset");
    let pickerCalls = 0;
    window.streamCleric = bridge({
      pickMediaFile: async () => {
        pickerCalls += 1;
        return null;
      },
    });
    const page = await mount(await settingsWith(preset));

    await act(async () => {
      setSelect(select(page, "thumbnail-panel-fill-kind"), "image");
    });
    await settle();
    expect(pickerCalls).toBe(0);
    expect(page.querySelector('[data-testid="thumbnail-panel-image-pending"]')?.textContent).toBe("No image chosen yet.");
    const choose = button(page, "thumbnail-panel-image");

    await act(async () => {
      choose.click();
    });
    await settle();
    expect(pickerCalls).toBe(1);
    // Cancelling leaves the button in place; nothing snapped back to a colour.
    expect(page.querySelector('[data-testid="thumbnail-panel-image-pending"]')).not.toBeNull();
  });

  it("disables dependent controls while their parent is off or empty", async () => {
    const preset = thumbnailStylePresets()[0]?.profile;
    if (!preset) throw new Error("expected a preset");
    window.streamCleric = bridge({ pickMediaFile: async () => "/tmp/logo.png" });
    const page = await mount(await settingsWith(preset));

    expect(select(page, "thumbnail-panel-side").disabled).toBe(true);
    expect(select(page, "thumbnail-panel-fill-kind").disabled).toBe(true);
    expect(checkbox(page, "thumbnail-divider").disabled).toBe(true);
    expect(select(page, "thumbnail-logo-corner").disabled).toBe(true);
    expect(select(page, "thumbnail-format-logo-corner").disabled).toBe(true);
    expect(page.querySelector<HTMLInputElement>('[data-testid="thumbnail-logo-size"]')?.disabled).toBe(true);
    expect(page.querySelector<HTMLInputElement>('[aria-label="Outline colour hex"]')?.disabled).toBe(true);
    expect(select(page, "thumbnail-title-position").querySelector<HTMLOptionElement>('option[value="panel"]')?.disabled).toBe(true);

    await act(async () => {
      checkbox(page, "thumbnail-title-show").click();
    });
    expect(select(page, "thumbnail-title-position").disabled).toBe(true);
    expect(page.querySelector<HTMLInputElement>('[data-testid="thumbnail-title-size"]')?.disabled).toBe(true);
    expect(page.querySelector<HTMLInputElement>('[data-testid="thumbnail-sample-title"]')?.disabled).toBe(true);

    await act(async () => {
      checkbox(page, "thumbnail-panel-enabled").click();
    });
    expect(select(page, "thumbnail-panel-side").disabled).toBe(false);
    expect(select(page, "thumbnail-panel-fill-kind").disabled).toBe(false);
    expect(select(page, "thumbnail-title-position").querySelector<HTMLOptionElement>('option[value="panel"]')?.disabled).toBe(false);

    const outlineWidth = page.querySelector<HTMLInputElement>('[data-testid="thumbnail-outline-width"]');
    if (!outlineWidth) throw new Error("missing outline width");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(outlineWidth, "4");
      outlineWidth.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(page.querySelector<HTMLInputElement>('[aria-label="Outline colour hex"]')?.disabled).toBe(false);

    await act(async () => {
      button(page, "thumbnail-logo-file").click();
    });
    await settle();
    expect(select(page, "thumbnail-logo-corner").disabled).toBe(false);
    expect(select(page, "thumbnail-format-logo-corner").disabled).toBe(false);
    expect(page.querySelector<HTMLInputElement>('[data-testid="thumbnail-logo-size"]')?.disabled).toBe(false);
  });

  it("offers the top panel side and saves it (#930)", async () => {
    const preset = thumbnailStylePresets()[1]?.profile;
    if (!preset) throw new Error("expected a panel preset");
    window.streamCleric = bridge();
    const page = await mount(await settingsWith(preset));

    expect([...select(page, "thumbnail-panel-side").options].map((option) => option.value))
      .toEqual(["left", "right", "top", "bottom"]);

    await act(async () => {
      setSelect(select(page, "thumbnail-panel-side"), "top");
    });
    await settle();
    await act(async () => {
      button(page, "unsaved-save").click();
    });
    await settle();

    expect(saved).toHaveLength(1);
    const patch = asSettingsPatch(saved[0]);
    const style = patch.reelThumbnailStyle;
    if (!style) throw new Error("expected a profile in the patch");
    expect(style.reel.panel.side).toBe("top");
    const persisted = await new SettingsStore(tempDir()).update(patch, { commit: true });
    expect(persisted.reelThumbnailStyle?.reel.panel.side).toBe("top");
  });

  it("offers panel anchors and x/y nudges for the logo and lines (#929)", async () => {
    const clean = thumbnailStylePresets()[0]?.profile;
    if (!clean) throw new Error("expected a preset");
    window.streamCleric = bridge({ pickMediaFile: async () => "/tmp/logo.png" });
    const page = await mount(await settingsWith(clean));

    await act(async () => {
      button(page, "thumbnail-logo-file").click();
    });
    await settle();
    const anchor = select(page, "thumbnail-logo-anchor");
    expect(anchor.disabled).toBe(false);
    expect([...anchor.options].map((option) => option.value)).toContain("panel-top-center");

    await act(async () => {
      setSelect(anchor, "panel-top-center");
    });
    await act(async () => {
      checkbox(page, "thumbnail-logo-always").click();
    });
    await act(async () => {
      checkbox(page, "thumbnail-panel-enabled").click();
    });
    await act(async () => {
      setSelect(select(page, "thumbnail-panel-side"), "top");
    });
    await act(async () => {
      setInput(numberInput(page, "thumbnail-logo-offset-x"), "40");
    });
    await act(async () => {
      setInput(numberInput(page, "thumbnail-logo-offset-y"), "-10");
    });
    await act(async () => {
      setInput(numberInput(page, "thumbnail-title-offset-y"), "-5");
    });
    await settle();
    await act(async () => {
      button(page, "unsaved-save").click();
    });
    await settle();

    expect(saved).toHaveLength(1);
    const patch = asSettingsPatch(saved[0]);
    const style = patch.reelThumbnailStyle;
    if (!style) throw new Error("expected a profile in the patch");
    expect(style.logo.anchor).toBe("panel-top-center");
    expect(style.logo.offsetX).toBe(40);
    expect(style.logo.offsetY).toBe(-10);
    expect(style.reel.panel.side).toBe("top");
    expect(style.reel.lines.title.offsetY).toBe(-5);
  });

  it("re-renders the live preview when only an offset changes (#929)", async () => {
    let calls = 0;
    window.streamCleric = bridge({
      runs: [RUN],
      candidates: candidates([candidate()]),
      preview: async () => {
        calls += 1;
        return { mime: "image/png", bytes: transparentPng(1280, 720) };
      },
    });
    const profile = recreationProfile();
    const page = await mount(await settingsWith(profile));
    await settle(500);
    expect(calls).toBe(1);

    await act(async () => {
      setInput(numberInput(page, "thumbnail-logo-offset-x"), "25");
    });
    await settle(500);

    expect(calls).toBe(2);
    expect(page.querySelector('[data-testid="thumbnail-preview-label"]')?.textContent).toBe("Preview — unsaved");
    expect(page.querySelector('[data-testid="thumbnail-preview-image"]')).not.toBeNull();
  });

  it("edits and saves the Reel and VOD profiles independently (#965)", async () => {
    const reel = thumbnailStylePresets()[0]?.profile;
    const vod = thumbnailStylePresets()[2]?.profile;
    if (!reel || !vod) throw new Error("expected two presets");
    window.streamCleric = bridge();
    const page = await mount(await settingsWith(reel, vod));

    expect(button(page, "thumbnail-profile-reel").textContent).toBe("Reel thumbnail style");
    expect(button(page, "thumbnail-profile-vod").textContent).toBe("VOD thumbnail style");
    const reelSection = page.querySelector<HTMLElement>('[data-testid="thumbnail-profile-section-reel"]');
    const vodSection = page.querySelector<HTMLElement>('[data-testid="thumbnail-profile-section-vod"]');
    expect(reelSection?.hidden).toBe(false);
    expect(vodSection?.hidden).toBe(true);

    await act(async () => {
      button(page, "thumbnail-profile-vod").click();
    });
    expect(reelSection?.hidden).toBe(true);
    expect(vodSection?.hidden).toBe(false);

    const vodToggle = vodSection?.querySelector<HTMLInputElement>('[data-testid="thumbnail-enable-toggle"]');
    if (!vodToggle) throw new Error("missing the VOD enable toggle");
    await act(async () => {
      vodToggle.click();
    });
    await settle();
    const vodSave = vodSection?.querySelector<HTMLButtonElement>('[data-testid="unsaved-save"]');
    if (!vodSave) throw new Error("missing the VOD save button");
    await act(async () => {
      vodSave.click();
    });
    await settle();

    // Saving the VOD clear carries only its own key; the Reel profile is untouched.
    expect(saved).toEqual([{ vodThumbnailStyle: null }]);
  });
});
