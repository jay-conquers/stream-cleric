import { describe, expect, it } from "vitest";
import { HighlightsAutoPrepare } from "../src/main/highlights/auto-prepare";
import { defaultHighlights, highlightsFromPatch, type HighlightsRunView, type HighlightsSettings } from "../src/shared/highlights";

function run(overrides: Partial<HighlightsRunView> = {}): HighlightsRunView {
  return {
    runId: "run-1",
    sourcePath: "/recordings/stream.mp4",
    sourceName: "stream.mp4",
    sourceNames: ["stream.mp4"],
    sourceCount: 1,
    sourceKind: "file",
    createdAt: 1_000,
    step: "source",
    status: "running",
    heartbeat: 1_000,
    ...overrides,
  };
}

function harness(settings: HighlightsSettings, runs: HighlightsRunView[] = []) {
  const started: string[] = [];
  const logs: string[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const service = {
    listRuns: () => runs,
    startRun: async (sourcePath: string) => {
      started.push(sourcePath);
      await gate;
      return run({ sourcePath });
    },
  };
  const auto = new HighlightsAutoPrepare({
    settings: () => settings,
    service,
    log: (message) => logs.push(message),
  });
  return { auto, started, logs, release };
}

describe("auto-prepare on recording stop", () => {
  it("starts nothing while the setting is off, even with a known path", () => {
    const { auto, started } = harness(defaultHighlights());
    auto.onRecordStopped("/recordings/stream.mp4");
    expect(started).toEqual([]);
  });

  it("starts one prep run when enabled and the path is known", () => {
    const { auto, started, release } = harness({ ...defaultHighlights(), autoPrepare: true });
    auto.onRecordStopped("/recordings/stream.mp4");
    expect(started).toEqual(["/recordings/stream.mp4"]);
    release();
  });

  it("does nothing and logs when the stop has no recording path", () => {
    const { auto, started, logs } = harness({ ...defaultHighlights(), autoPrepare: true });
    auto.onRecordStopped(null);
    expect(started).toEqual([]);
    expect(logs[0]).toMatch(/without a file path/i);
  });

  it("does not double-enqueue a duplicate stop edge", () => {
    const { auto, started, logs, release } = harness({ ...defaultHighlights(), autoPrepare: true });
    auto.onRecordStopped("/recordings/stream.mp4");
    auto.onRecordStopped("/recordings/stream.mp4");
    expect(started).toEqual(["/recordings/stream.mp4"]);
    expect(logs[0]).toMatch(/already starting/i);
    release();
  });

  it("skips when a non-terminal run already exists for that source", () => {
    const settings = { ...defaultHighlights(), autoPrepare: true };
    const { auto, started, logs } = harness(settings, [run({ status: "running" })]);
    auto.onRecordStopped("/recordings/stream.mp4");
    expect(started).toEqual([]);
    expect(logs[0]).toMatch(/already active/i);
  });

  it("still starts after the earlier run for the source is terminal", () => {
    const settings = { ...defaultHighlights(), autoPrepare: true };
    const { auto, started, release } = harness(settings, [run({ status: "success" })]);
    auto.onRecordStopped("/recordings/stream.mp4");
    expect(started).toEqual(["/recordings/stream.mp4"]);
    release();
  });
});

describe("auto-prepare settings", () => {
  it("defaults every new flag off", () => {
    expect(defaultHighlights()).toEqual({
      sourceFolder: "",
      exportFolder: "",
      whisperModel: "small",
      autoPrepare: false,
      autoPrepareOfferSeen: false,
      reelBuildOfferSeen: false,
      selectionModel: { connectionId: "", model: "" },
      titlingModel: { connectionId: "", model: "" },
      aiPreferences: "",
      autoDeleteIntermediates: false,
      autoDeleteSource: false,
      autoDeleteSourceRetentionDays: 7,
      targetDurationMinutes: 0,
      leadInSkipSec: 0,
    });
  });

  it("keeps the flag off when an older settings object has no new keys", () => {
    const legacy = { sourceFolder: "/recordings", whisperModel: "small" } as unknown as HighlightsSettings;
    const merged = highlightsFromPatch(legacy, { sourceFolder: "/new" });
    expect(merged.autoPrepare).toBe(false);
    expect(merged.autoPrepareOfferSeen).toBe(false);
    expect(merged.reelBuildOfferSeen).toBe(false);
  });

  it("accepts boolean patches and ignores non-booleans", () => {
    expect(highlightsFromPatch(defaultHighlights(), { autoPrepare: true }).autoPrepare).toBe(true);
    expect(highlightsFromPatch(defaultHighlights(), { autoPrepare: "yes" }).autoPrepare).toBe(false);
    const seen = highlightsFromPatch(defaultHighlights(), { autoPrepareOfferSeen: true, reelBuildOfferSeen: true });
    expect(seen.autoPrepareOfferSeen).toBe(true);
    expect(seen.reelBuildOfferSeen).toBe(true);
  });
});
