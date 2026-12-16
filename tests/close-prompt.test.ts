import { describe, expect, it, vi } from "vitest";
import { askToClose, bindWindowClose, createCloseAsker, createClosePrompt, type ClosableWindow, type CloseAskChannel } from "../src/main/close-prompt";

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

describe("late close answers", () => {
  function channel() {
    const slot: { current: ((answer: unknown, fromDesk: boolean) => void) | null } = { current: null };
    const askChannel: CloseAskChannel = {
      send() {
        return undefined;
      },
      listen(handler) {
        slot.current = handler;
        return () => {
          slot.current = null;
        };
      },
    };
    return { slot, channel: askChannel };
  }

  it("reports a close answer that arrives after the timeout, once", async () => {
    vi.useFakeTimers();
    const box = channel();
    let late = 0;
    const asker = createCloseAsker(box.channel, {
      timeoutMs: 1_000,
      onLateClose: () => {
        late += 1;
      },
    });
    const pending = asker.ask();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(pending).resolves.toBe(false);
    box.slot.current?.("close", true);
    expect(late).toBe(1);
    box.slot.current?.("close", true);
    expect(late).toBe(1);
    vi.useRealTimers();
  });

  it("a late stay disarms the late close, and a non-desk answer does not", async () => {
    vi.useFakeTimers();
    const box = channel();
    let late = 0;
    const asker = createCloseAsker(box.channel, {
      timeoutMs: 1_000,
      onLateClose: () => {
        late += 1;
      },
    });
    const first = asker.ask();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(first).resolves.toBe(false);
    box.slot.current?.("close", false);
    box.slot.current?.("stay", true);
    box.slot.current?.("close", true);
    expect(late).toBe(0);
    const second = asker.ask();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(second).resolves.toBe(false);
    box.slot.current?.("close", true);
    expect(late).toBe(1);
    vi.useRealTimers();
  });

  it("answers inside the window behave as before and arm nothing late", async () => {
    vi.useFakeTimers();
    const box = channel();
    let late = 0;
    const asker = createCloseAsker(box.channel, {
      timeoutMs: 1_000,
      onLateClose: () => {
        late += 1;
      },
    });
    const closing = asker.ask();
    box.slot.current?.("close", true);
    await expect(closing).resolves.toBe(true);
    box.slot.current?.("close", true);
    expect(late).toBe(0);
    const staying = asker.ask();
    box.slot.current?.("stay", true);
    await expect(staying).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    box.slot.current?.("close", true);
    expect(late).toBe(0);
    vi.useRealTimers();
  });

  it("dispose unregisters the listener, so a timed-out asker cannot fire a late close", async () => {
    vi.useFakeTimers();
    const box = channel();
    let late = 0;
    const asker = createCloseAsker(box.channel, {
      timeoutMs: 1_000,
      onLateClose: () => {
        late += 1;
      },
    });
    const pending = asker.ask();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(pending).resolves.toBe(false);
    asker.dispose();
    expect(box.slot.current).toBeNull();
    box.slot.current?.("close", true);
    expect(late).toBe(0);
    vi.useRealTimers();
  });

  it("dispose settles a pending ask as allowed and is idempotent", async () => {
    const box = channel();
    const asker = createCloseAsker(box.channel, { timeoutMs: 1_000 });
    const pending = asker.ask();
    asker.dispose();
    await expect(pending).resolves.toBe(true);
    expect(box.slot.current).toBeNull();
    asker.dispose();
    expect(box.slot.current).toBeNull();
  });

  it("a replacement asker hears the answer, not the disposed one it replaced", async () => {
    vi.useFakeTimers();
    const box = channel();
    let late = 0;
    const first = createCloseAsker(box.channel, {
      timeoutMs: 1_000,
      onLateClose: () => {
        late += 1;
      },
    });
    const firstAsk = first.ask();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(firstAsk).resolves.toBe(false);
    first.dispose();
    const second = createCloseAsker(box.channel, { timeoutMs: 1_000 });
    const secondAsk = second.ask();
    box.slot.current?.("close", true);
    await expect(secondAsk).resolves.toBe(true);
    expect(late).toBe(0);
    vi.useRealTimers();
  });

  it("a late close answer closes the window through the prompt latch", async () => {
    vi.useFakeTimers();
    const box = channel();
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
    let prompt!: ReturnType<typeof createClosePrompt>;
    const asker = createCloseAsker(box.channel, {
      timeoutMs: 1_000,
      onLateClose: () => {
        prompt.allow();
        win.close();
      },
    });
    prompt = createClosePrompt(() => asker.ask());
    bindWindowClose(win, prompt);
    win.close();
    expect(destroyed).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(destroyed).toBe(false);
    box.slot.current?.("close", true);
    expect(destroyed).toBe(true);
    vi.useRealTimers();
  });
});
