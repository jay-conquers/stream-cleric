/**
 * Twitch, YouTube, and Kick adapters the desk starts, stops, and posts through.
 * Chat send and @ mentions read this registry. The runtime registers them once.
 */

import { chatFeedConnected, type ChatterName } from "../shared/mentions";
import type { DeskPlatform } from "../shared/platform/desk";
import type { PlatformRegistry } from "../shared/platform/registry";

export interface DeskPlatformDeps {
  ircStart: () => void;
  noticesStart: () => void;
  ircStop: () => void;
  noticesStop: () => void;
  requireUser: () => { login: string; userId: string };
  twitchChannel: () => string;
  twitchUserId: (login: string) => Promise<string>;
  sendTwitch: (broadcasterId: string, senderId: string, text: string) => Promise<void>;
  listedTwitch: () => readonly ChatterName[];
  sessionNames: (platform: "twitch" | "youtube" | "kick") => readonly ChatterName[];
  twitchOn: () => boolean;
  youtubeOn: () => boolean;
  kickOn: () => boolean;
  sendTwitchChat: () => boolean;
  sendYoutubeChat: () => boolean;
  sendKickChat: () => boolean;
  twitchState: () => string;
  youtubeState: () => string;
  kickState: () => string;
  youtubeStart: () => void;
  youtubeStop: () => void;
  youtubeWatchStart: () => void;
  youtubeWatchStop: () => void;
  sendYoutube: (text: string, videoId: string | undefined) => Promise<void>;
  youtubeVideoId: () => string | undefined;
  kickOpen: () => Promise<void>;
  kickClose: () => Promise<void>;
  sendKick: (text: string) => Promise<void>;
}

export function registerDeskPlatforms(platforms: PlatformRegistry<DeskPlatform>, deps: DeskPlatformDeps): void {
  platforms.register({
    id: "twitch",
    label: "Twitch",
    start: () => {
      deps.ircStart();
      deps.noticesStart();
    },
    stop: () => {
      deps.ircStop();
      deps.noticesStop();
    },
    deliver: async (text) => {
      const user = deps.requireUser();
      const channel = deps.twitchChannel() || user.login;
      const broadcasterId = user.login.toLowerCase() === channel ? user.userId : await deps.twitchUserId(channel);
      await deps.sendTwitch(broadcasterId, user.userId, text);
      return "ok";
    },
    chatters: () => ({
      id: "twitch",
      label: "Twitch",
      listed: deps.listedTwitch(),
      session: deps.sessionNames("twitch"),
    }),
    mentionsOpen: () => deps.twitchOn() && deps.sendTwitchChat() && chatFeedConnected(deps.twitchState()),
  });
  platforms.register({
    id: "youtube",
    label: "YouTube",
    start: () => {
      deps.youtubeStart();
      deps.youtubeWatchStart();
    },
    stop: () => {
      deps.youtubeStop();
      deps.youtubeWatchStop();
    },
    deliver: async (text) => {
      try {
        await deps.sendYoutube(text, deps.youtubeVideoId());
        return "ok";
      } catch (err) {
        const detail = err instanceof Error ? err.message : "YouTube did not accept that message.";
        if (/not live/i.test(detail)) return "not-live";
        throw err;
      }
    },
    chatters: () => ({
      id: "youtube",
      label: "YouTube",
      listed: [],
      session: deps.sessionNames("youtube"),
    }),
    mentionsOpen: () => deps.youtubeOn() && deps.sendYoutubeChat() && chatFeedConnected(deps.youtubeState()),
  });
  platforms.register({
    id: "kick",
    label: "Kick",
    start: () => {
      void deps.kickOpen();
    },
    stop: () => {
      void deps.kickClose();
    },
    deliver: async (text) => {
      await deps.sendKick(text);
      return "ok";
    },
    chatters: () => ({
      id: "kick",
      label: "Kick",
      listed: [],
      session: deps.sessionNames("kick"),
    }),
    mentionsOpen: () => deps.kickOn() && deps.sendKickChat() && chatFeedConnected(deps.kickState()),
  });
}
