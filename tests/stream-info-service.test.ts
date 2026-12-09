import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthState, StreamInfo } from "../src/shared/types";
import { StreamInfoService, type StreamInfoDeps } from "../src/main/stream-info-service";

const LOGGED_OUT: AuthState = {
  loggedIn: false,
  login: null,
  userId: null,
  scopes: [],
  missingScopes: [],
  clientIdSet: true,
};

const STREAM: StreamInfo = {
  title: "Evening",
  gameId: "509658",
  gameName: "Just Chatting",
  tags: ["English"],
  language: "en",
  live: true,
  viewerCount: 12,
  startedAt: "2026-12-09T00:00:00Z",
};

function harness(patch: Partial<StreamInfoDeps> = {}) {
  let stream: StreamInfo | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let followers: number | null = null;
  const events: unknown[] = [];
  const live: unknown[] = [];
  const log = { error: vi.fn() };
  const noteSoundTimers = vi.fn();
  const deps: StreamInfoDeps = {
    twitchOn: () => true,
    youtubeOn: () => true,
    kickOn: () => true,
    enabledPlatforms: () => ["twitch"],
    auth: () => LOGGED_OUT,
    requireUser: () => {
      throw new Error("Log in with Twitch first.");
    },
    searchTwitch: vi.fn(async () => []),
    searchKick: vi.fn(async () => []),
    updateTwitch: vi.fn(async () => undefined),
    streamInfo: vi.fn(async () => STREAM),
    followerTotal: vi.fn(async () => 4),
    stream: () => stream,
    setStream: (next) => {
      stream = next;
    },
    noteFollowers: (total) => {
      followers = total;
    },
    emit: (event) => events.push(event),
    pushTwitch: (info, now) => live.push({ type: "twitch", info, now }),
    pushLive: (fact) => live.push(fact),
    noteSoundTimers,
    log,
    timer: () => timer,
    setTimer: (next) => {
      timer = next;
    },
    kickSnapshot: () => ({ userId: null }),
    kickScopes: () => [],
    readKickChannel: vi.fn(async () => ({ title: "Kick night", categoryId: "15", category: "Minecraft", live: false })),
    updateKick: vi.fn(async () => undefined),
    youtubeLoggedIn: () => false,
    youtubeScopes: () => [],
    youtubeVideoId: () => undefined,
    updateYoutubeTitle: vi.fn(async () => undefined),
    ...patch,
  };
  return { service: new StreamInfoService(deps), deps, events, live, log, noteSoundTimers, followers: () => followers, timer: () => timer };
}

describe("stream info service", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("refuses category search while that platform is off", async () => {
    const twitchOff = harness({ twitchOn: () => false });
    expect(() => twitchOff.service.searchCategories("chat")).toThrow("Turn Twitch on in Settings to edit stream info.");
    expect(twitchOff.deps.searchTwitch).not.toHaveBeenCalled();
    const kickOff = harness({ kickOn: () => false });
    expect(() => kickOff.service.searchCategories("chat", "kick")).toThrow("Turn Kick on in Settings to edit stream info.");
    expect(kickOff.deps.searchKick).not.toHaveBeenCalled();
  });

  it("asks for a Twitch login before searching categories", async () => {
    const { service, deps } = harness();
    expect(() => service.searchCategories("chat")).toThrow("Log in with Twitch first.");
    expect(deps.searchTwitch).not.toHaveBeenCalled();
  });

  it("reads the Kick card once and does not poll", async () => {
    const off = harness({ kickOn: () => false });
    await expect(off.service.kickStream()).resolves.toBeNull();
    expect(off.deps.readKickChannel).not.toHaveBeenCalled();

    const signedOut = harness();
    await expect(signedOut.service.kickStream()).resolves.toBeNull();

    const ready = harness({
      kickSnapshot: () => ({ userId: "9" }),
    });
    await expect(ready.service.kickStream()).resolves.toEqual({
      title: "Kick night",
      categoryId: "15",
      categoryName: "Minecraft",
      live: false,
    });

    const failed = harness({
      kickSnapshot: () => ({ userId: "9" }),
      readKickChannel: vi.fn(async () => {
        throw new Error("oauth:secretvalue");
      }),
    });
    await expect(failed.service.kickStream()).resolves.toBeNull();
    expect(failed.log.error).toHaveBeenCalledWith("kick stream info failed", { message: "oauth:[redacted]" });
  });

  it("polls Helix every 60 seconds and stops when the timer is cleared", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { service, deps, noteSoundTimers } = harness({
      auth: () => ({ ...LOGGED_OUT, loggedIn: true, userId: "42", login: "caster" }),
    });
    service.armPoll();
    service.armPoll();
    expect(deps.streamInfo).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(deps.streamInfo).toHaveBeenCalledTimes(1);
    expect(deps.streamInfo).toHaveBeenCalledWith("42");
    expect(noteSoundTimers).toHaveBeenCalledTimes(1);
    service.disarmPoll();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(deps.streamInfo).toHaveBeenCalledTimes(1);
  });

  it("keeps the last follower total when that read fails, and still marks sound timers", async () => {
    const { service, events, live, log, noteSoundTimers, followers } = harness({
      auth: () => ({ ...LOGGED_OUT, loggedIn: true, userId: "42", login: "caster" }),
      followerTotal: vi.fn(async () => {
        throw new Error("slow");
      }),
    });
    await service.refresh(true);
    expect(events).toEqual([{ type: "stream", stream: STREAM }]);
    expect(followers()).toBeNull();
    expect(log.error).toHaveBeenCalledWith("follower total failed", { message: "slow" });
    expect(live.some((fact) => fact && typeof fact === "object" && "type" in fact && fact.type === "twitch")).toBe(true);
    expect(noteSoundTimers).toHaveBeenCalledOnce();
  });

  it("does not call Helix or sound timers when Twitch is off or signed out", async () => {
    const off = harness({ twitchOn: () => false });
    await off.service.refresh(false);
    expect(off.deps.streamInfo).not.toHaveBeenCalled();
    expect(off.noteSoundTimers).not.toHaveBeenCalled();

    const signedOut = harness();
    await signedOut.service.refresh(true);
    expect(signedOut.deps.streamInfo).not.toHaveBeenCalled();
    expect(signedOut.noteSoundTimers).not.toHaveBeenCalled();
  });

  it("rethrows a loud stream failure and swallows a quiet one", async () => {
    const loud = harness({
      auth: () => ({ ...LOGGED_OUT, loggedIn: true, userId: "42", login: "caster" }),
      streamInfo: vi.fn(async () => {
        throw new Error("helix down");
      }),
    });
    await expect(loud.service.refresh(false)).rejects.toThrow("helix down");
    expect(loud.live).toContainEqual(expect.objectContaining({ type: "twitch-poll", ok: false }));
    expect(loud.noteSoundTimers).toHaveBeenCalledOnce();

    const quiet = harness({
      auth: () => ({ ...LOGGED_OUT, loggedIn: true, userId: "42", login: "caster" }),
      streamInfo: vi.fn(async () => {
        throw new Error("helix down");
      }),
    });
    await expect(quiet.service.refresh(true)).resolves.toBeUndefined();
    expect(quiet.noteSoundTimers).toHaveBeenCalledOnce();
  });

  it("saves a Twitch title only after the manage scope is present", async () => {
    const request = {
      applyAll: false,
      title: "",
      edits: [{ platform: "twitch" as const, title: "New" }],
    };
    const missing = harness({
      auth: () => ({ ...LOGGED_OUT, loggedIn: true, userId: "42", login: "caster", missingScopes: ["channel:manage:broadcast"] }),
      requireUser: () => ({ login: "caster", userId: "42" }),
    });
    const refused = await missing.service.updateStreams(request);
    expect(refused.results).toEqual([
      expect.objectContaining({ platform: "twitch", ok: false, message: expect.stringMatching(/channel:manage:broadcast/) }),
    ]);
    expect(missing.deps.updateTwitch).not.toHaveBeenCalled();
    expect(missing.events).not.toContainEqual({ type: "toast", tone: "ok", text: "Stream info saved." });

    const none = harness({ enabledPlatforms: () => [] });
    await expect(none.service.updateStreams(request)).rejects.toThrow("Turn a platform on in Settings to edit stream info.");

    const saved = harness({
      auth: () => ({ ...LOGGED_OUT, loggedIn: true, userId: "42", login: "caster" }),
      requireUser: () => ({ login: "caster", userId: "42" }),
    });
    const result = await saved.service.updateStream({ title: "New", gameId: "1", tags: ["a"] });
    expect(saved.deps.updateTwitch).toHaveBeenCalledWith("42", { title: "New", gameId: "1", tags: ["a"] });
    expect(result).toEqual(STREAM);
    expect(saved.events).toContainEqual({ type: "toast", tone: "ok", text: "Stream info saved." });
  });
});
