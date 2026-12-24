import { describe, expect, it } from "vitest";
import {
  TTS_SOCKET_CONNECT_TIMEOUT_MS,
  TTS_SOCKET_SILENCE_MS,
  ttsSocketRetryDelay,
  ttsSocketShouldDrop,
} from "../src/overlay/tts-socket";
import { isTtsPing } from "../src/shared/alert-overlay";

describe("speech socket reconnect", () => {
  it("backs off and drops a socket OBS left open or stuck connecting", () => {
    expect(ttsSocketRetryDelay(1)).toBe(500);
    expect(ttsSocketRetryDelay(2)).toBe(1_000);
    expect(ttsSocketRetryDelay(3)).toBe(2_000);
    expect(ttsSocketRetryDelay(6)).toBe(15_000);
    expect(ttsSocketRetryDelay(0)).toBe(500);
    expect(ttsSocketShouldDrop({ phase: "connecting", ageMs: TTS_SOCKET_CONNECT_TIMEOUT_MS - 1, silentMs: 0 })).toBe("");
    expect(ttsSocketShouldDrop({ phase: "connecting", ageMs: TTS_SOCKET_CONNECT_TIMEOUT_MS, silentMs: 0 })).toBe("connect-timeout");
    expect(ttsSocketShouldDrop({ phase: "open", ageMs: 60_000, silentMs: TTS_SOCKET_SILENCE_MS - 1 })).toBe("");
    expect(ttsSocketShouldDrop({ phase: "open", ageMs: 60_000, silentMs: TTS_SOCKET_SILENCE_MS })).toBe("silence");
    expect(ttsSocketShouldDrop({ phase: "idle", ageMs: 60_000, silentMs: 60_000 })).toBe("");
  });

  it("recognises only the speech application ping", () => {
    expect(isTtsPing(JSON.stringify({ type: "tts-ping" }))).toBe(true);
    expect(isTtsPing(JSON.stringify({ type: "alert-ping" }))).toBe(false);
    expect(isTtsPing("not json")).toBe(false);
  });
});
