// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { installShoutoutPlayer } from "../src/overlay/shoutout";

describe("shoutout name card", () => {
  it("stays under a silent clean video", async () => {
    const page = buildAlertsPage("test").html;
    expect(page).toContain("highshelf");
    expect(page).toContain("__scPlaceShoutoutStage");
    document.documentElement.innerHTML = page.replace(/<script[\s\S]*?<\/script>/gi, "");
    const rule = page.match(/#shoutout-stage video, #shoutout-stage iframe \{[^}]+\}/)?.[0] ?? "";
    expect(rule).toContain("position: relative");
    expect(page).toContain("video, img { position: absolute;");

    HTMLMediaElement.prototype.play = () => Promise.resolve();
    const player = installShoutoutPlayer({
      clipPrefix: "/overlay/shoutout-clip/",
      donePath: "/overlay/shoutout-done",
      onIdle: () => undefined,
    });
    player.setVolume(0);
    player.handle({
      type: "shoutout-play",
      id: "a".repeat(32),
      mode: "video",
      displayName: "Gaules",
      login: "gaules",
      title: "A clean clip",
      volume: 0,
      normalize: false,
      durationMs: 8000,
    });
    await Promise.resolve();

    const video = document.querySelector("#shoutout-stage video");
    const card = document.querySelector(".shoutout-card");
    if (!(video instanceof HTMLVideoElement) || !(card instanceof HTMLElement)) throw new Error("missing shoutout stage");
    expect(video.volume).toBe(0);
    expect(getComputedStyle(video).position).toBe("relative");
    expect(card.textContent).toContain("Gaules");
    expect(card.textContent).toContain("@gaules");
    expect(card.textContent).toContain("A clean clip");
    expect(video.style.display).not.toBe("none");
    expect(document.querySelector("#shoutout-stage")?.contains(card)).toBe(true);
  });

  it("applies a chosen box and leaves the default spot on the CSS", () => {
    document.body.innerHTML = "";
    const player = installShoutoutPlayer({
      clipPrefix: "/overlay/shoutout-clip/",
      donePath: "/overlay/shoutout-done",
      onIdle: () => undefined,
    });
    player.handle({
      type: "shoutout-look",
      placement: { kind: "box", x: 10, y: 20, width: 800, height: 500 },
    });
    const stage = document.getElementById("shoutout-stage");
    if (!(stage instanceof HTMLElement)) throw new Error("missing shoutout stage");
    expect(stage.style.left).toBe("10px");
    expect(stage.style.top).toBe("20px");
    expect(stage.style.width).toBe("800px");
    expect(stage.style.height).toBe("500px");
    expect(stage.style.transform).toBe("none");

    const frame = document.createElement("div");
    frame.id = "shoutout-frame";
    document.body.append(frame);
    frame.append(stage);
    stage.style.left = "0px";
    player.handle({ type: "shoutout-look", placement: { kind: "box", x: 40, y: 50, width: 900, height: 600 } });
    expect(stage.style.left).toBe("0px");
    document.body.append(stage);
    window.__scPlaceShoutoutStage?.();
    expect(stage.style.left).toBe("40px");

    player.handle({ type: "shoutout-look", placement: { kind: "default" } });
    expect(stage.style.left).toBe("");
    expect(stage.style.width).toBe("");
  });

  it("starts a clip at the slider volume when loudness cannot run", async () => {
    document.body.innerHTML = "";
    const previous = window.AudioContext;
    window.AudioContext = class {
      constructor() {
        throw new Error("no audio");
      }
    } as unknown as typeof AudioContext;
    let played = false;
    HTMLMediaElement.prototype.play = () => {
      played = true;
      return Promise.resolve();
    };
    try {
      const player = installShoutoutPlayer({
        clipPrefix: "/overlay/shoutout-clip/",
        donePath: "/overlay/shoutout-done",
        onIdle: () => undefined,
      });
      player.handle({
        type: "shoutout-play",
        id: "b".repeat(32),
        mode: "video",
        normalize: true,
        volume: 0.4,
        durationMs: 8000,
      });
      await Promise.resolve();
      const video = document.querySelector("#shoutout-stage video");
      if (!(video instanceof HTMLVideoElement)) throw new Error("missing video");
      expect(played).toBe(true);
      expect(video.volume).toBeCloseTo(0.4);
    } finally {
      window.AudioContext = previous;
    }
  });

  it("levels a running audio context without delaying playback", async () => {
    document.body.innerHTML = "";
    const previous = window.AudioContext;
    const gains: { value: number }[] = [];
    function param(value = 0): { value: number } {
      return { value };
    }
    function node(): { connect: () => unknown; disconnect: () => void } {
      return { connect() { return this; }, disconnect() {} };
    }
    class RunningContext {
      state = "running";
      destination = node();
      createMediaElementSource(): ReturnType<typeof node> { return node(); }
      createBiquadFilter(): ReturnType<typeof node> & { type: string; frequency: { value: number }; gain: { value: number }; Q: { value: number } } {
        return { ...node(), type: "highpass", frequency: param(), gain: param(), Q: param() };
      }
      createAnalyser(): ReturnType<typeof node> & { fftSize: number; smoothingTimeConstant: number; getFloatTimeDomainData: (buffer: Float32Array) => void } {
        return {
          ...node(),
          fftSize: 2048,
          smoothingTimeConstant: 0,
          getFloatTimeDomainData(buffer: Float32Array) { buffer.fill(0.5); },
        };
      }
      createGain(): ReturnType<typeof node> & { gain: { value: number } } {
        const gain = param(1);
        gains.push(gain);
        return { ...node(), gain };
      }
      createDynamicsCompressor(): ReturnType<typeof node> & { threshold: { value: number }; knee: { value: number }; ratio: { value: number }; attack: { value: number }; release: { value: number } } {
        return { ...node(), threshold: param(), knee: param(), ratio: param(1), attack: param(), release: param() };
      }
      resume(): Promise<void> { return Promise.resolve(); }
      close(): Promise<void> { return Promise.resolve(); }
    }
    window.AudioContext = RunningContext as unknown as typeof AudioContext;
    const frames: FrameRequestCallback[] = [];
    const previousFrame = window.requestAnimationFrame;
    window.requestAnimationFrame = (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    };
    let played = false;
    HTMLMediaElement.prototype.play = () => {
      played = true;
      return Promise.resolve();
    };
    try {
      const player = installShoutoutPlayer({
        clipPrefix: "/overlay/shoutout-clip/",
        donePath: "/overlay/shoutout-done",
        onIdle: () => undefined,
      });
      player.handle({
        type: "shoutout-play",
        id: "c".repeat(32),
        mode: "video",
        normalize: true,
        volume: 0.4,
        durationMs: 8000,
      });
      const video = document.querySelector("#shoutout-stage video");
      if (!(video instanceof HTMLVideoElement)) throw new Error("missing video");
      expect(played).toBe(true);
      expect(video.volume).toBe(1);
      expect(gains.some((gain) => gain.value === 0.4)).toBe(true);
      const level = gains.find((gain) => gain.value === 1);
      let now = 0;
      for (let step = 0; step < 25 && frames.length > 0; step += 1) {
        const callback = frames.shift();
        now += 50;
        callback?.(now);
      }
      expect(level?.value).toBeLessThan(1);
    } finally {
      window.AudioContext = previous;
      window.requestAnimationFrame = previousFrame;
    }
  });

  it("keeps the slider volume when the audio context stays suspended", async () => {
    document.body.innerHTML = "";
    const previous = window.AudioContext;
    class SuspendedContext {
      state = "suspended";
      resume(): Promise<void> { return Promise.resolve(); }
      close(): Promise<void> { return Promise.resolve(); }
    }
    window.AudioContext = SuspendedContext as unknown as typeof AudioContext;
    let played = false;
    HTMLMediaElement.prototype.play = () => {
      played = true;
      return Promise.resolve();
    };
    try {
      const player = installShoutoutPlayer({
        clipPrefix: "/overlay/shoutout-clip/",
        donePath: "/overlay/shoutout-done",
        onIdle: () => undefined,
      });
      player.handle({
        type: "shoutout-play",
        id: "d".repeat(32),
        mode: "video",
        normalize: true,
        volume: 0.4,
        durationMs: 8000,
      });
      await Promise.resolve();
      await Promise.resolve();
      const video = document.querySelector("#shoutout-stage video");
      if (!(video instanceof HTMLVideoElement)) throw new Error("missing video");
      expect(played).toBe(true);
      expect(video.volume).toBeCloseTo(0.4);
    } finally {
      window.AudioContext = previous;
    }
  });
});
