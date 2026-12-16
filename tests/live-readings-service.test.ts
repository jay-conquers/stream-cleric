import { afterEach, describe, expect, it, vi } from "vitest";
import { FOLLOWER_REFRESH_MS } from "../src/shared/live-feed";
import type { AuthState, ConnectionStatus, StreamInfo } from "../src/shared/types";
import { LiveReadingsService, OBS_HEALTH_STALE_MS, type LiveReadingsDeps } from "../src/main/live-readings-service";
import type { ObsStreamSample } from "../src/shared/obs-connection";

const LOGGED_OUT: AuthState = {
  loggedIn: false,
  login: null,
  userId: null,
  scopes: [],
  missingScopes: [],
  clientIdSet: true,
};

const STREAM = { title: "Evening", live: true, viewerCount: 3 } as StreamInfo;

function status(): ConnectionStatus {
  return {
    twitch: { state: "connected", detail: "", viewers: null },
    youtube: { state: "offline", detail: "", viewers: null },
    kick: { state: "idle", detail: "" },
    overlay: { listening: false, host: "127.0.0.1", port: 0, urls: { combined: "", alerts: "", chat: "" } },
  } as ConnectionStatus;
}

function harness(patch: Partial<LiveReadingsDeps> = {}) {
  const live: unknown[] = [];
  const log = { error: vi.fn() };
  const onLive = vi.fn();
  let current = status();
  let followers: number | null = null;
  const deps: LiveReadingsDeps = {
    twitchOn: () => true,
    youtubeOn: () => true,
    auth: () => ({ ...LOGGED_OUT, loggedIn: true, userId: "42", login: "caster" }),
    chatChannel: () => "caster",
    broadcasterId: async () => "99",
    viewerCount: vi.fn(async () => 8),
    followerTotal: vi.fn(async () => 6),
    listChatters: vi.fn(async () => [{ name: "Ace", login: "ace" }]),
    channelSubscribers: vi.fn(async () => ({ status: "ok" as const, count: 11 })),
    stream: () => null,
    setFollowers: (total) => {
      followers = total;
    },
    status: () => current,
    setStatus: (next) => {
      current = next;
    },
    emitStatus: (next) => live.push({ type: "status", viewers: next.twitch.viewers, youtube: next.youtube.viewers }),
    pushTwitch: (stream, now) => live.push({ type: "twitch", stream, now }),
    pushLive: (fact) => live.push(fact),
    log,
    twitchLive: () => true,
    youtubeState: () => "live",
    kickLive: () => false,
    onLive,
    ...patch,
  };
  return { service: new LiveReadingsService(deps), deps, live, log, onLive, followers: () => followers, status: () => current };
}

describe("live readings", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("collapses a burst of follows into one follower read", async () => {
    const { service, deps, live, followers } = harness();
    const start = Date.now();
    service.noteFollow(start);
    service.noteFollow(start + FOLLOWER_REFRESH_MS - 1);
    await Promise.resolve();
    await Promise.resolve();
    expect(deps.followerTotal).toHaveBeenCalledTimes(1);
    service.noteFollow(Date.now() + FOLLOWER_REFRESH_MS);
    await Promise.resolve();
    await Promise.resolve();
    expect(deps.followerTotal).toHaveBeenCalledTimes(2);
    expect(followers()).toBe(6);
    expect(live).toContainEqual({ type: "twitch-followers", count: 6 });
  });

  it("does not read followers when Twitch is signed out, and logs a failed read", async () => {
    const signedOut = harness({ auth: () => LOGGED_OUT });
    signedOut.service.noteFollow(1_000);
    await Promise.resolve();
    expect(signedOut.deps.followerTotal).not.toHaveBeenCalled();

    const failed = harness({
      followerTotal: vi.fn(async () => {
        throw new Error("slow");
      }),
    });
    await failed.service.refreshFollowers();
    expect(failed.log.error).toHaveBeenCalledWith("follower total failed", { message: "slow" });
    expect(failed.live).toEqual([]);
    expect(failed.followers()).toBeNull();
  });

  it("replays a follower total on the channel when that channel is already known", async () => {
    const { service, live } = harness({ stream: () => STREAM });
    await service.refreshFollowers();
    expect(live[0]).toEqual(expect.objectContaining({ type: "twitch", stream: STREAM }));
  });

  it("reads YouTube subscribers at most hourly and stops after a 403", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { service, deps, live } = harness();
    service.armSubscribers();
    service.armSubscribers();
    await Promise.resolve();
    await Promise.resolve();
    expect(deps.channelSubscribers).toHaveBeenCalledTimes(1);
    expect(service.subscribersHeldCount()).toBe(11);
    expect(live).toContainEqual({ type: "youtube-subscribers", count: 11 });
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    await Promise.resolve();
    expect(deps.channelSubscribers).toHaveBeenCalledTimes(2);

    const refused = harness({
      channelSubscribers: vi.fn(async () => ({ status: "refused" as const })),
    });
    refused.service.armSubscribers();
    await Promise.resolve();
    await Promise.resolve();
    expect(refused.deps.channelSubscribers).toHaveBeenCalledTimes(1);
    expect(refused.service.subscribersHeldCount()).toBeNull();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(refused.deps.channelSubscribers).toHaveBeenCalledTimes(1);
    refused.service.clearSubscribers();
    refused.service.armSubscribers();
    expect(refused.deps.channelSubscribers).toHaveBeenCalledTimes(1);
    refused.service.disarmSubscribers();
    refused.service.armSubscribers();
    await Promise.resolve();
    expect(refused.deps.channelSubscribers).toHaveBeenCalledTimes(2);
  });

  it("drops a subscriber result that arrives after the poll is stopped", async () => {
    let release: (read: { status: "ok"; count: number }) => void = () => undefined;
    const { service, live } = harness({
      channelSubscribers: () => new Promise((resolve) => {
        release = resolve;
      }),
    });
    service.armSubscribers();
    await Promise.resolve();
    service.disarmSubscribers();
    release({ status: "ok", count: 4 });
    await Promise.resolve();
    await Promise.resolve();
    expect(live).toEqual([]);
    expect(service.subscribersHeldCount()).toBeNull();
  });

  it("polls Twitch viewers every 60 seconds and clears a count when nobody is signed in", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { service, deps } = harness();
    service.armViewers();
    service.armViewers();
    expect(deps.viewerCount).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(deps.viewerCount).toHaveBeenCalledTimes(1);
    expect(deps.viewerCount).toHaveBeenCalledWith("caster");
    service.disarmViewers();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(deps.viewerCount).toHaveBeenCalledTimes(1);

    const signedOut = harness({ auth: () => LOGGED_OUT });
    await signedOut.service.refreshViewers();
    expect(signedOut.deps.viewerCount).not.toHaveBeenCalled();
    expect(signedOut.status().twitch.viewers).toBeNull();
    expect(signedOut.live).toEqual([]);
  });

  it("lists chatters only with the chatter scope and clears them when the poll stops", async () => {
    const missing = harness();
    missing.service.armChatters();
    await Promise.resolve();
    expect(missing.deps.listChatters).not.toHaveBeenCalled();
    expect(missing.service.chatterPollOn()).toBe(true);

    const ready = harness({
      auth: () => ({ ...LOGGED_OUT, loggedIn: true, userId: "42", login: "caster", scopes: ["moderator:read:chatters"] }),
    });
    await ready.service.refreshChatters();
    expect(ready.deps.listChatters).toHaveBeenCalledWith("99", "42");
    expect(ready.service.listed()).toEqual([{ name: "Ace", login: "ace" }]);
    ready.service.disarmChatters();
    expect(ready.service.listed()).toEqual([]);
    expect(ready.service.chatterPollOn()).toBe(false);
  });

  it("reports OBS output only when the socket flags change", () => {
    const { service, live, onLive } = harness();
    expect(service.flags()).toEqual({
      twitchLive: true,
      youtubeLive: true,
      kickLive: false,
      obs: null,
    });
    service.noteObs(null);
    expect(live).toEqual([{ type: "obs-clear" }]);
    expect(onLive).not.toHaveBeenCalled();
    service.noteObs({ streaming: true, recording: false });
    expect(live).toContainEqual({ type: "obs-output", streaming: true, recording: false });
    expect(onLive).toHaveBeenCalledTimes(1);
    service.noteObs({ streaming: true, recording: false });
    expect(onLive).toHaveBeenCalledTimes(1);
    expect(service.obs()).toEqual({ streaming: true, recording: false });
    expect(service.flags().obs).toEqual({ streaming: true, recording: false });
  });
});

describe("obs stream health", () => {
  const sample = (patch: Partial<ObsStreamSample> = {}): ObsStreamSample => ({
    at: 1_000,
    active: true,
    reconnecting: false,
    durationMs: 60_000,
    bytes: 0,
    skippedFrames: 10,
    totalFrames: 1_800,
    ...patch,
  });

  it("derives a smoothed bitrate from byte deltas between samples", () => {
    const { service } = harness();
    expect(service.noteObsHealth(sample())).toBe(true);
    expect(service.obsHealth()).toMatchObject({ streaming: true, bitrateKbps: null, durationMs: 60_000 });
    // 3,750,000 bytes in 5s is exactly 6,000 kbps; the first computed read is the raw rate.
    expect(service.noteObsHealth(sample({ at: 6_000, bytes: 3_750_000, durationMs: 65_000 }))).toBe(true);
    expect(service.obsHealth()?.bitrateKbps).toBe(6000);
    // The same rate again holds the smoothed read steady.
    service.noteObsHealth(sample({ at: 11_000, bytes: 7_500_000, durationMs: 70_000 }));
    expect(service.obsHealth()?.bitrateKbps).toBe(6000);
  });

  it("goes quiet while idle and clears when the socket drops", () => {
    const { service } = harness();
    service.noteObsHealth(sample());
    expect(service.noteObsHealth(sample({ at: 6_000, active: false, durationMs: null }))).toBe(true);
    expect(service.obsHealth()).toMatchObject({ streaming: false, bitrateKbps: null, durationMs: null });
    expect(service.noteObsHealth(null)).toBe(true);
    expect(service.obsHealth()).toBeNull();
    expect(service.noteObsHealth(null)).toBe(false);
  });

  it("clears the health when no fresh sample arrives within the staleness bound", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const onObsHealthStale = vi.fn();
    const { service } = harness({ onObsHealthStale });
    service.noteObsHealth(sample());
    expect(service.obsHealth()).not.toBeNull();
    vi.advanceTimersByTime(OBS_HEALTH_STALE_MS - 1);
    expect(service.obsHealth()).not.toBeNull();
    expect(onObsHealthStale).not.toHaveBeenCalled();
    // A fresh sample re-arms the watchdog instead of inheriting the old deadline.
    service.noteObsHealth(sample({ at: 6_000, bytes: 3_750_000 }));
    vi.advanceTimersByTime(OBS_HEALTH_STALE_MS - 1);
    expect(service.obsHealth()).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(service.obsHealth()).toBeNull();
    expect(onObsHealthStale).toHaveBeenCalledTimes(1);
    // The watchdog fires once; it does not keep clearing an already-clear read.
    vi.advanceTimersByTime(OBS_HEALTH_STALE_MS * 2);
    expect(onObsHealthStale).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("restarts the bitrate read when the byte counter goes backwards", () => {
    const { service } = harness();
    service.noteObsHealth(sample({ bytes: 5_000_000 }));
    service.noteObsHealth(sample({ at: 6_000, bytes: 1_000 }));
    expect(service.obsHealth()?.bitrateKbps).toBeNull();
  });
});
