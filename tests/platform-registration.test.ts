import { describe, expect, it, vi } from "vitest";
import { registerDeskPlatforms, type DeskPlatformDeps } from "../src/main/platform-registration";
import type { DeskPlatform } from "../src/shared/platform/desk";
import { PlatformRegistry } from "../src/shared/platform/registry";

function harness(patch: Partial<DeskPlatformDeps> = {}) {
  const calls: string[] = [];
  const deps: DeskPlatformDeps = {
    ircStart: vi.fn(() => calls.push("irc-start")),
    noticesStart: vi.fn(() => calls.push("notices-start")),
    ircStop: vi.fn(() => calls.push("irc-stop")),
    noticesStop: vi.fn(() => calls.push("notices-stop")),
    requireUser: () => ({ login: "caster", userId: "42" }),
    twitchChannel: () => "otherchannel",
    twitchUserId: vi.fn(async (login) => `id-${login}`),
    sendTwitch: vi.fn(async () => undefined),
    listedTwitch: () => [{ name: "Ace", login: "ace" }],
    sessionNames: (platform) => [{ name: platform }],
    twitchOn: () => true,
    youtubeOn: () => true,
    kickOn: () => true,
    sendTwitchChat: () => true,
    sendYoutubeChat: () => true,
    sendKickChat: () => true,
    twitchState: () => "connected",
    youtubeState: () => "live",
    kickState: () => "reconnecting",
    youtubeStart: vi.fn(() => calls.push("youtube-start")),
    youtubeStop: vi.fn(() => calls.push("youtube-stop")),
    youtubeWatchStart: vi.fn(() => calls.push("watch-start")),
    youtubeWatchStop: vi.fn(() => calls.push("watch-stop")),
    sendYoutube: vi.fn(async () => undefined),
    youtubeVideoId: () => "vid-1",
    kickOpen: vi.fn(async () => {
      calls.push("kick-open");
    }),
    kickClose: vi.fn(async () => {
      calls.push("kick-close");
    }),
    sendKick: vi.fn(async () => undefined),
    ...patch,
  };
  const platforms = new PlatformRegistry<DeskPlatform>();
  registerDeskPlatforms(platforms, deps);
  return { platforms, deps, calls };
}

describe("desk platform registration", () => {
  it("registers Twitch, YouTube, and Kick in that order", () => {
    const { platforms } = harness();
    expect(platforms.list().map((platform) => platform.id)).toEqual(["twitch", "youtube", "kick"]);
    expect(platforms.list().map((platform) => platform.label)).toEqual(["Twitch", "YouTube", "Kick"]);
  });

  it("starts and stops each reader in the existing order", () => {
    const { platforms, calls } = harness();
    platforms.get("twitch")?.start();
    platforms.get("twitch")?.stop();
    platforms.get("youtube")?.start();
    platforms.get("youtube")?.stop();
    platforms.get("kick")?.start();
    platforms.get("kick")?.stop();
    expect(calls).toEqual([
      "irc-start",
      "notices-start",
      "irc-stop",
      "notices-stop",
      "youtube-start",
      "watch-start",
      "youtube-stop",
      "watch-stop",
      "kick-open",
      "kick-close",
    ]);
  });

  it("sends Twitch chat as the signed-in user, looking up another channel", async () => {
    const other = harness();
    await expect(other.platforms.get("twitch")?.deliver("hello")).resolves.toBe("ok");
    expect(other.deps.twitchUserId).toHaveBeenCalledWith("otherchannel");
    expect(other.deps.sendTwitch).toHaveBeenCalledWith("id-otherchannel", "42", "hello");

    const own = harness({ twitchChannel: () => "" });
    await own.platforms.get("twitch")?.deliver("hi");
    expect(own.deps.twitchUserId).not.toHaveBeenCalled();
    expect(own.deps.sendTwitch).toHaveBeenCalledWith("42", "42", "hi");
  });

  it("turns a YouTube not-live failure into not-live and lets other failures through", async () => {
    const quiet = harness({
      sendYoutube: vi.fn(async () => {
        throw new Error("This broadcast is not live.");
      }),
    });
    await expect(quiet.platforms.get("youtube")?.deliver("hello")).resolves.toBe("not-live");
    expect(quiet.deps.sendYoutube).toHaveBeenCalledWith("hello", "vid-1");

    const refused = harness({
      sendYoutube: vi.fn(async () => {
        throw new Error("blocked");
      }),
    });
    await expect(refused.platforms.get("youtube")?.deliver("hello")).rejects.toThrow("blocked");
  });

  it("sends a Kick message and keeps mentions closed until that send target is on", async () => {
    const box = harness({ sendKickChat: () => false, kickState: () => "connected" });
    await expect(box.platforms.get("kick")?.deliver("hello")).resolves.toBe("ok");
    expect(box.deps.sendKick).toHaveBeenCalledWith("hello");
    expect(box.platforms.get("kick")?.mentionsOpen?.()).toBe(false);
    expect(box.platforms.get("kick")?.chatters?.()).toEqual({
      id: "kick",
      label: "Kick",
      listed: [],
      session: [{ name: "kick" }],
    });
  });

  it("opens mentions only while that chat is on, selected, and connected", () => {
    const open = harness();
    expect(open.platforms.get("twitch")?.mentionsOpen?.()).toBe(true);
    expect(open.platforms.get("youtube")?.mentionsOpen?.()).toBe(true);
    expect(open.platforms.get("kick")?.mentionsOpen?.()).toBe(true);
    expect(open.platforms.get("twitch")?.chatters?.().listed).toEqual([{ name: "Ace", login: "ace" }]);
    expect(open.platforms.get("youtube")?.chatters?.().listed).toEqual([]);

    const closed = harness({
      twitchState: () => "connecting",
      youtubeOn: () => false,
      sendYoutubeChat: () => true,
      kickOn: () => true,
      sendKickChat: () => false,
    });
    expect(closed.platforms.get("twitch")?.mentionsOpen?.()).toBe(false);
    expect(closed.platforms.get("youtube")?.mentionsOpen?.()).toBe(false);
    expect(closed.platforms.get("kick")?.mentionsOpen?.()).toBe(false);
  });
});
