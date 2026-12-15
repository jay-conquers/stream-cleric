import { describe, expect, it, vi } from "vitest";
import { askToClose, bindWindowClose, createClosePrompt, type ClosableWindow } from "../src/main/close-prompt";

describe("close prompt", () => {
  it("asks once while a prompt is open, then allows the close", async () => {
    let asks = 0;
    let answer: (ok: boolean) => void = () => undefined;
    const prompt = createClosePrompt(() => {
      asks += 1;
      return new Promise((resolve) => {
        answer = resolve;
      });
    });
    const first = prompt.request();
    const second = prompt.request();
    expect(asks).toBe(1);
    expect(prompt.allowed()).toBe(false);
    answer(true);
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(prompt.allowed()).toBe(true);
    await expect(prompt.request()).resolves.toBe(true);
    expect(asks).toBe(1);
  });

  it("asks again after the user stays", async () => {
    const answers = [false, true];
    let asks = 0;
    const prompt = createClosePrompt(async () => {
      asks += 1;
      return answers.shift() ?? false;
    });
    await expect(prompt.request()).resolves.toBe(false);
    expect(prompt.allowed()).toBe(false);
    await expect(prompt.request()).resolves.toBe(true);
    expect(asks).toBe(2);
    expect(prompt.allowed()).toBe(true);
  });

  it("holds the window close until the prompt says yes", async () => {
    let answer: (ok: boolean) => void = () => undefined;
    const prompt = createClosePrompt(() => new Promise((resolve) => {
      answer = resolve;
    }));
    const listeners: Array<(event: { preventDefault(): void }) => void> = [];
    let destroyed = false;
    const win: ClosableWindow = {
      on(_event, listener) {
        listeners.push(listener);
      },
      close() {
        let prevented = false;
        const event = {
          preventDefault() {
            prevented = true;
          },
        };
        for (const listener of listeners) listener(event);
        if (!prevented) destroyed = true;
      },
      isDestroyed: () => destroyed,
    };
    bindWindowClose(win, prompt);
    win.close();
    expect(destroyed).toBe(false);
    answer(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(destroyed).toBe(false);
    win.close();
    answer(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(destroyed).toBe(true);
  });
});

describe("renderer close answer", () => {
  it("ignores a sender that is not the desk, and stays open when nobody answers", async () => {
    vi.useFakeTimers();
    const slot: { current: ((answer: unknown, fromDesk: boolean) => void) | null } = { current: null };
    const pending = askToClose({
      send() {
        return undefined;
      },
      listen(handler) {
        slot.current = handler;
        return () => {
          slot.current = null;
        };
      },
    }, 1_000);
    slot.current?.("close", false);
    await vi.advanceTimersByTimeAsync(999);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toBe(false);
    vi.useRealTimers();
  });

  it("closes when the desk answers close, and stays when it answers stay", async () => {
    const answers: unknown[] = [];
    const channel = (answer: unknown) => askToClose({
      send() {
        answers.push(answer);
      },
      listen(handler) {
        handler(answer, true);
        return () => undefined;
      },
    });
    await expect(channel("close")).resolves.toBe(true);
    await expect(channel("stay")).resolves.toBe(false);
  });

  it("allows the close when the window is already gone", async () => {
    await expect(askToClose({
      send() {
        throw new Error("The window is already closed.");
      },
      listen() {
        return () => undefined;
      },
    })).resolves.toBe(true);
  });
});
