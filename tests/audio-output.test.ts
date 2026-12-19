import { describe, expect, it } from "vitest";
import {
  chooseSinkRoute,
  likelyCaptureOutput,
  outputDeviceChoices,
  outputDeviceList,
  resolveOutputDeviceId,
  sanitizeOutputDeviceId,
  speechRoutingView,
} from "../src/shared/audio-output";

describe("alert output devices", () => {
  it("lists real outputs, names unlabeled ones, and skips the system pseudo devices", () => {
    const choices = outputDeviceChoices([
      { kind: "audioinput", deviceId: "mic", label: "Mic" },
      { kind: "audiooutput", deviceId: "default", label: "Default - Speakers" },
      { kind: "audiooutput", deviceId: "communications", label: "Communications" },
      { kind: "audiooutput", deviceId: "", label: "Hidden" },
      { kind: "audiooutput", deviceId: "headphones", label: "Headphones" },
      { kind: "audiooutput", deviceId: "headphones", label: "Headphones again" },
      { kind: "audiooutput", deviceId: "monitor", label: "  " },
    ]);
    expect(choices.map((choice) => choice.deviceId)).toEqual(["headphones", "monitor"]);
    expect(choices[0]).toMatchObject({ label: "Headphones", unlabeled: false });
    expect(choices[1]).toMatchObject({ label: "Audio output 1", unlabeled: true });
    expect(outputDeviceList(choices.map((choice) => ({ kind: "audiooutput", ...choice }))).labelsHidden).toBe(false);
    const hidden = outputDeviceList([{ kind: "audiooutput", deviceId: "monitor", label: "" }]);
    expect(hidden.labelsHidden).toBe(true);
    expect(hidden.ok).toBe(true);
    expect(outputDeviceList(null)).toEqual({ ok: false, choices: [], labelsHidden: false, defaultLabel: "" });
  });

  it("keeps a safe device id and falls back to the default when that device is unplugged", () => {
    expect(sanitizeOutputDeviceId("  headphones  ")).toBe("headphones");
    expect(sanitizeOutputDeviceId("")).toBe("");
    expect(sanitizeOutputDeviceId("bad\nid")).toBe("");
    const list = outputDeviceList([
      { kind: "audiooutput", deviceId: "headphones", label: "Headphones" },
    ]);
    expect(resolveOutputDeviceId("headphones", list)).toBe("headphones");
    expect(resolveOutputDeviceId("unplugged", list)).toBe("");
    expect(resolveOutputDeviceId("  ", list)).toBe("");
    expect(resolveOutputDeviceId("headphones", outputDeviceList(null))).toBe("headphones");
  });

  it("routes the chime through the Web Audio context when that sink can be chosen", () => {
    expect(chooseSinkRoute({ audioContext: true, audioElement: true })).toBe("audio-context");
    expect(chooseSinkRoute({ audioContext: false, audioElement: true })).toBe("audio-element");
    expect(chooseSinkRoute({ audioContext: false, audioElement: false })).toBe("default");
  });
});

describe("speech routing view", () => {
  it("names the system default and its resolved name when one is provided", () => {
    const list = outputDeviceList([
      { kind: "audiooutput", deviceId: "default", label: "MacBook Pro Speakers" },
      { kind: "audiooutput", deviceId: "headphones", label: "Headphones" },
    ]);
    expect(list.defaultLabel).toBe("MacBook Pro Speakers");
    const view = speechRoutingView("", list);
    expect(view.selected).toBe(false);
    expect(view.effectiveLabel).toBe("System default (MacBook Pro Speakers)");
    expect(view.resolvedDefaultName).toBe("MacBook Pro Speakers");
    expect(view.doublePlay).toBe(false);
    expect(view.virtual).toBe(false);
  });

  it("names the selected device and flags the overlay double-play", () => {
    const list = outputDeviceList([{ kind: "audiooutput", deviceId: "headphones", label: "Headphones" }]);
    const view = speechRoutingView("headphones", list);
    expect(view.selected).toBe(true);
    expect(view.effectiveLabel).toBe("Headphones");
    expect(view.doublePlay).toBe(true);
    expect(view.virtual).toBe(false);
  });

  it("flags a likely capture sink conservatively on the resolved default", () => {
    const virtual = outputDeviceList([
      { kind: "audiooutput", deviceId: "default", label: "Desktop-Stream (PipeWire loopback)" },
    ]);
    expect(speechRoutingView("", virtual).virtual).toBe(true);
    const ordinary = outputDeviceList([
      { kind: "audiooutput", deviceId: "default", label: "Realtek Speakers" },
    ]);
    expect(speechRoutingView("", ordinary).virtual).toBe(false);
    expect(likelyCaptureOutput("BlackHole 2ch")).toBe(true);
    expect(likelyCaptureOutput("OBS Virtual Camera")).toBe(true);
    expect(likelyCaptureOutput("MacBook Pro Speakers")).toBe(false);
    expect(likelyCaptureOutput("")).toBe(false);
  });

  it("falls back to the default when the selected device is gone", () => {
    const list = outputDeviceList([{ kind: "audiooutput", deviceId: "default", label: "Speakers" }]);
    const view = speechRoutingView("unplugged", list);
    expect(view.selected).toBe(false);
    expect(view.effectiveLabel).toBe("System default (Speakers)");
  });
});
