import { afterEach, describe, expect, it, vi } from "vitest";
import { playSoundTimerClip, stopSoundTimerClip } from "../src/renderer/sound-timer-audio";

describe("sound timer window audio", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("pauses the sound timer element and leaves it paused when playback is stopped", async () => {
    let releaseRoute: () => void = () => undefined;
    let finishPlay: () => void = () => undefined;
    const elements: FakeAudio[] = [];
    class FakeAudio {
      paused = true;
      src: string;
      volume = 1;
      preload = "";
      constructor(src?: string) {
        this.src = src ?? "";
        elements.push(this);
      }
      pause(): void {
        this.paused = true;
      }
      play(): Promise<void> {
        this.paused = false;
        return new Promise((resolve) => {
          finishPlay = () => resolve();
        });
      }
      setSinkId(): Promise<void> {
        return new Promise((resolve) => {
          releaseRoute = () => resolve();
        });
      }
      addEventListener(): void {}
      removeAttribute(name: string): void {
        if (name === "src") this.src = "";
      }
      load(): void {}
    }
    vi.stubGlobal("Audio", FakeAudio);
    vi.stubGlobal("atob", (value: string) => Buffer.from(value, "base64").toString("binary"));
    vi.stubGlobal("URL", {
      createObjectURL: () => "blob:sound-timer",
      revokeObjectURL: () => undefined,
    });

    const pending = playSoundTimerClip({
      audioBase64: Buffer.from("clip").toString("base64"),
      mime: "audio/wav",
      volume: 0.4,
      deviceId: "desk",
    });
    releaseRoute();
    await Promise.resolve();
    await Promise.resolve();
    const clip = elements[0];
    if (!clip) throw new Error("missing sound timer element");
    expect(clip.paused).toBe(false);
    stopSoundTimerClip();
    expect(clip.paused).toBe(true);
    expect(clip.src).toBe("");
    finishPlay();
    await pending;
    expect(clip.paused).toBe(true);
    expect(elements).toHaveLength(1);
  });
});
