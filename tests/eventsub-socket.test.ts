import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventSubSocket } from "../src/main/twitch/eventsub-socket";
import { FakeSocket, welcomeFrame } from "./helpers/fake-socket";

describe("EventSubSocket dispatch", () => {
  beforeEach(() => {
    FakeSocket.reset();
    vi.stubGlobal("WebSocket", FakeSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function start(onMessage: (raw: string) => void | Promise<void>): { errors: string[] } {
    const errors: string[] = [];
    const socket = new EventSubSocket({
      onMessage,
      log: { error: (message) => errors.push(message) },
      socketError: "socket error",
      keepaliveMissed: "keepalive missed",
    });
    socket.start();
    return { errors };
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
