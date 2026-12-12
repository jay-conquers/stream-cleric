// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { installShoutoutPlayer } from "../src/overlay/shoutout";
import { CLIP_LIMITER_CEILING_DB, forgetClipGains, integratedClipGain } from "../src/shared/clip-loudness";

describe("shoutout name card", () => {
  it("stays under a silent clean video", async () => {
    const page = buildAlertsPage("test").html;
    expect(page).toContain("decodeAudioData");
    expect(page).not.toContain("getFloatTimeDomainData");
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

  it("sets one gain for the whole clip and reuses it for the same clip", async () => {
    document.body.innerHTML = "";
    forgetClipGains();
    const previous = window.AudioContext;
    const previousFetch = globalThis.fetch;
    const previousFrame = window.requestAnimationFrame;
    const frames: FrameRequestCallback[] = [];
    const levelWrites: number[] = [];
    const gains: { value: number }[] = [];
    const links: string[] = [];
    let fetches = 0;
    const sampleRate = 48000;
    const loud = new Float32Array(sampleRate);
    for (let index = 0; index < loud.length; index += 1) {
      loud[index] = 0.5 * Math.sin((2 * Math.PI * 1000 * index) / sampleRate);
    }
    const expected = integratedClipGain([loud], sampleRate);
    function param(value = 0): { value: number } {
      return { value };
    }
    function node(name: string): { name: string; connect: (to?: { name?: string }) => unknown; disconnect: () => void } {
      return {
        name,
        connect(to) {
          links.push(`${name}->${to?.name ?? "?"}`);
          return this;
        },
        disconnect() {},
      };
    }
    const limiter = {
      ...node("limiter"),
      threshold: param(),
      knee: param(),
      ratio: param(1),
      attack: param(),
      release: param(),
    };
    class RunningContext {
      state = "running";
      destination = node("destination");
      sampleRate = 48000;
      createMediaElementSource(): ReturnType<typeof node> { return node("source"); }
      decodeAudioData(): Promise<AudioBuffer> {
        return Promise.resolve({
          sampleRate,
          numberOfChannels: 1,
          length: loud.length,
          duration: 1,
          getChannelData: () => loud,
          copyFromChannel() {},
          copyToChannel() {},
        } as unknown as AudioBuffer);
      }
      createGain(): ReturnType<typeof node> & { gain: { value: number } } {
        const writes = levelWrites.length === 0 ? levelWrites : null;
        let current = 1;
        const gain = {
          get value() { return current; },
          set value(next: number) {
            current = next;
            writes?.push(next);
          },
        };
        gains.push(gain);
        return { ...node(gains.length === 1 ? "level" : "user"), gain };
      }
      createDynamicsCompressor(): typeof limiter { return limiter; }
      resume(): Promise<void> { return Promise.resolve(); }
      close(): Promise<void> { return Promise.resolve(); }
    }
    window.AudioContext = RunningContext as unknown as typeof AudioContext;
    window.requestAnimationFrame = (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    };
    globalThis.fetch = (async () => {
      fetches += 1;
      return new Response(new Uint8Array([1, 2, 3, 4]));
    }) as typeof fetch;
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
        slug: "FunnyMoment",
        mode: "video",
        normalize: true,
        volume: 0.4,
        durationMs: 8000,
      });
      const video = document.querySelector("#shoutout-stage video");
      if (!(video instanceof HTMLVideoElement)) throw new Error("missing video");
      expect(played).toBe(true);
      expect(video.volume).toBe(1);
      expect(gains[1]?.value).toBeCloseTo(0.4, 5);
      expect(frames).toHaveLength(0);
      expect(limiter.threshold.value).toBe(CLIP_LIMITER_CEILING_DB);
      expect(links).toContain("user->limiter");
      expect(links).toContain("limiter->destination");
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(fetches).toBe(1);
      expect(levelWrites.at(-1)).toBeCloseTo(expected, 5);
      expect(levelWrites.filter((value) => value !== 1)).toEqual([expected]);
      const settled = levelWrites.length;
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(levelWrites).toHaveLength(settled);
      expect(frames).toHaveLength(0);

      player.handle({ type: "shoutout-stop" });
      player.handle({
        type: "shoutout-play",
        id: "e".repeat(32),
        slug: "FunnyMoment",
        mode: "video",
        normalize: true,
        volume: 0.4,
        durationMs: 8000,
      });
      expect(fetches).toBe(1);
      expect(levelWrites.at(-1)).toBeCloseTo(expected, 5);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(fetches).toBe(1);
      expect(levelWrites.at(-1)).toBeCloseTo(expected, 5);
    } finally {
      window.AudioContext = previous;
      globalThis.fetch = previousFetch;
      window.requestAnimationFrame = previousFrame;
      forgetClipGains();
    }
  });

  it("plays at unity gain with the limiter when the clip cannot be decoded", async () => {
    document.body.innerHTML = "";
    forgetClipGains();
    const previous = window.AudioContext;
    const previousFetch = globalThis.fetch;
    const levelWrites: number[] = [];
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
      decodeAudioData(): Promise<AudioBuffer> {
        return Promise.reject(new DOMException("Unable to decode audio data"));
      }
      createGain(): ReturnType<typeof node> & { gain: { value: number } } {
        const record = levelWrites.length === 0;
        let current = 1;
        const gain = {
          get value() { return current; },
          set value(next: number) {
            current = next;
            if (record) levelWrites.push(next);
          },
        };
        return { ...node(), gain };
      }
      createDynamicsCompressor(): ReturnType<typeof node> & { threshold: { value: number }; knee: { value: number }; ratio: { value: number }; attack: { value: number }; release: { value: number } } {
        return { ...node(), threshold: param(), knee: param(), ratio: param(1), attack: param(), release: param() };
      }
      resume(): Promise<void> { return Promise.resolve(); }
      close(): Promise<void> { return Promise.resolve(); }
    }
    window.AudioContext = RunningContext as unknown as typeof AudioContext;
    globalThis.fetch = (() => Promise.reject(new TypeError("Failed to fetch"))) as typeof fetch;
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
        id: "f".repeat(32),
        slug: "BrokenClip",
        mode: "video",
        normalize: true,
        volume: 0.4,
        durationMs: 8000,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      const video = document.querySelector("#shoutout-stage video");
      if (!(video instanceof HTMLVideoElement)) throw new Error("missing video");
      expect(played).toBe(true);
      expect(video.volume).toBe(1);
      expect(video.style.display).not.toBe("none");
      expect(levelWrites.every((value) => value === 1)).toBe(true);
      expect(levelWrites.at(-1)).toBe(1);
    } finally {
      window.AudioContext = previous;
      globalThis.fetch = previousFetch;
      forgetClipGains();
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
