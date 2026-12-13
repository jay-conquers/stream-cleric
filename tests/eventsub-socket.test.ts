import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventSubSocket } from "../src/main/twitch/eventsub-socket";
import { TWITCH_EVENTSUB_URL } from "../src/shared/eventsub-url";
import { FakeSocket, welcomeFrame } from "./helpers/fake-socket";

describe("EventSubSocket dispatch", () => {
  beforeEach(() => {
    FakeSocket.reset();
    vi.stubGlobal("WebSocket", FakeSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function start(onMessage: (raw: string) => void | Promise<void>): { errors: string[]; socket: EventSubSocket } {
    const errors: string[] = [];
    const socket = new EventSubSocket({
      onMessage,
      log: { error: (message) => errors.push(message) },
      socketError: "socket error",
      keepaliveMissed: "keepalive missed",
      welcomeMissed: "welcome missed",
    });
    socket.start();
    return { errors, socket };
  }

  it("logs a throwing handler and keeps delivering frames", async () => {
    const received: string[] = [];
    let calls = 0;
    const { errors } = start((raw) => {
      calls += 1;
      if (calls === 1) throw new Error("boom");
      received.push(raw);
    });
    const ws = FakeSocket.latest();
    ws.receive(welcomeFrame("sess-1"));
    await vi.waitFor(() => expect(errors).toEqual(["eventsub message handler failed"]));
    ws.receive({ metadata: { message_type: "session_keepalive" }, payload: {} });
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(errors).toHaveLength(1);
  });

  it("logs a rejecting handler and keeps delivering frames", async () => {
    const received: string[] = [];
    let calls = 0;
    const { errors } = start(async (raw) => {
      calls += 1;
      if (calls === 1) throw new Error("async boom");
      received.push(raw);
    });
    const ws = FakeSocket.latest();
    ws.receive(welcomeFrame("sess-1"));
    await vi.waitFor(() => expect(errors).toEqual(["eventsub message handler failed"]));
    ws.receive({ metadata: { message_type: "session_keepalive" }, payload: {} });
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(errors).toHaveLength(1);
  });
});

describe("EventSubSocket welcome deadline", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.reset();
    vi.stubGlobal("WebSocket", FakeSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function start(): { errors: number[]; retries: number[]; socket: EventSubSocket } {
    const errors: number[] = [];
    const retries: number[] = [];
    const socket = new EventSubSocket({
      onMessage: () => undefined,
      log: {
        error: (message) => {
          if (message === "welcome missed") errors.push(1);
        },
      },
      socketError: "socket error",
      keepaliveMissed: "keepalive missed",
      welcomeMissed: "welcome missed",
      onRetry: (wait) => retries.push(wait),
    });
    socket.start();
    return { errors, retries, socket };
  }

  it("closes a socket whose welcome never arrives and retries on the default URL", async () => {
    const { errors, retries, socket } = start();
    const ws = FakeSocket.latest();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(ws.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(errors).toHaveLength(1);
    expect(ws.closed).toBe(true);
    // The close drops into the normal retry path, which reopens the
    // default URL rather than the one that never answered.
    ws.drop();
    expect(retries).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(FakeSocket.instances).toHaveLength(2);
    expect(FakeSocket.latest().url).toBe(TWITCH_EVENTSUB_URL);
    socket.stop();
  });

  it("applies the deadline to a reconnect-URL migration socket too", async () => {
    const { errors, socket } = start();
    const first = FakeSocket.latest();
    first.receive(welcomeFrame("sess-1"));
    await vi.advanceTimersByTimeAsync(1);
    socket.open("wss://eventsub.wss.twitch.tv/ws?cluster=migration");
    const migrated = FakeSocket.latest();
    expect(migrated).not.toBe(first);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(errors).toHaveLength(1);
    expect(migrated.closed).toBe(true);
    socket.stop();
  });

  it("disarms the deadline when the welcome arrives", async () => {
    const { errors, socket } = start();
    const ws = FakeSocket.latest();
    ws.receive(welcomeFrame("sess-1"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(errors).toHaveLength(0);
    expect(ws.closed).toBe(false);
    expect(FakeSocket.instances).toHaveLength(1);
    socket.stop();
  });
});
