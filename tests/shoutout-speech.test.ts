// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { installShoutoutPlayer } from "../src/overlay/shoutout";
import { CLIP_SPEECH_WAIT_MS } from "../src/shared/presentation-lock";

afterEach(() => {
  vi.useRealTimers();
  clearBusy();
  document.body.innerHTML = "";
});

describe("overlay shoutout playback", () => {
  it("waits for active speech to finish before the clip starts", async () => {
    vi.useFakeTimers();
    const played = watchPlay();
    window.__scSpeechBusy = true;
    const player = installShoutoutPlayer({
      clipPrefix: "/overlay/shoutout-clip/",
      donePath: "/overlay/shoutout-done",
      onIdle: () => undefined,
    });
    player.handle(playMessage("a"));
    await vi.advanceTimersByTimeAsync(500);
    expect(played.current).toBe(false);
    window.__scSpeechBusy = false;
    await vi.advanceTimersByTimeAsync(150);
    expect(played.current).toBe(true);
  });

  it("plays the raid alert and its speech before the shoutout clip", async () => {
    vi.useFakeTimers();
    const played = watchPlay();
    window.__scStreamAlertBusy = true;
    const player = installShoutoutPlayer({
      clipPrefix: "/overlay/shoutout-clip/",
      donePath: "/overlay/shoutout-done",
      onIdle: () => undefined,
    });
    player.handle(playMessage("b"));
    await vi.advanceTimersByTimeAsync(300);
    expect(played.current).toBe(false);
    window.__scStreamAlertBusy = false;
    window.__scSpeechBusy = true;
    await vi.advanceTimersByTimeAsync(300);
    expect(played.current).toBe(false);
    window.__scSpeechBusy = false;
    await vi.advanceTimersByTimeAsync(150);
    expect(played.current).toBe(true);
  });

  it("starts the clip when speech is off, and when speech stays busy past the wait", async () => {
    const quiet = watchPlay();
    const player = installShoutoutPlayer({
      clipPrefix: "/overlay/shoutout-clip/",
      donePath: "/overlay/shoutout-done",
      onIdle: () => undefined,
    });
    player.handle(playMessage("c"));
    expect(quiet.current).toBe(true);

    document.body.innerHTML = "";
    vi.useFakeTimers();
    const stalled = watchPlay();
    window.__scSpeechBusy = true;
    const later = installShoutoutPlayer({
      clipPrefix: "/overlay/shoutout-clip/",
      donePath: "/overlay/shoutout-done",
      onIdle: () => undefined,
    });
    later.handle(playMessage("d"));
    await vi.advanceTimersByTimeAsync(CLIP_SPEECH_WAIT_MS - 150);
    expect(stalled.current).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(stalled.current).toBe(true);
  });
});

function playMessage(seed: string): { type: string; id: string; mode: string; durationMs: number; normalize: boolean; volume: number } {
  return {
    type: "shoutout-play",
    id: seed.repeat(32),
    mode: "video",
    durationMs: 8000,
    normalize: false,
    volume: 0.4,
  };
}

function watchPlay(): { current: boolean } {
  const played = { current: false };
  HTMLMediaElement.prototype.play = () => {
    played.current = true;
    return Promise.resolve();
  };
  return played;
}

function clearBusy(): void {
  window.__scAlertBusy = false;
  window.__scActionBusy = false;
  window.__scSpeechBusy = false;
  window.__scStreamAlertBusy = false;
  window.__scClipBusy = false;
}
