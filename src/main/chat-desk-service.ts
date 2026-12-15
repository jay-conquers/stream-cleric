/**
 * Desk chat send, @ mention suggestions, and moderation of one message.
 * The window still calls these through Runtime, so the chat IPC module stays put.
 */

import { TWITCH_MESSAGE_MAX } from "../shared/defaults";
import { KICK_CHAT_MAX } from "../shared/kick/events";
import { mentionSuggestions, type MentionRoster } from "../shared/mentions";
import {
  describeDeskMod,
  moderationOffer,
  parseModerationCommand,
  type ModerationCommand,
  type ModerationContext,
} from "../shared/moderation";
import type { DeskPlatform } from "../shared/platform/desk";
import { isPlatformEnabled, type PlatformSelection } from "../shared/platform/selection";
import type { AuthState, ChatMessage, ModAction } from "../shared/types";

export interface ChatDeskDeps {
  now: () => number;
  settings: () => { platforms: PlatformSelection; youtubeChannelId: string };
  auth: () => AuthState;
  youtubeStatus: () => { state: string; canSend?: boolean; videoId?: string };
  platforms: () => Pick<DeskPlatform, "chatters" | "mentionsOpen">[];
  deliver: (id: "twitch" | "youtube" | "kick", text: string) => Promise<"ok" | "not-live"> | undefined;
  kickSnapshot: () => { userId: string | null; account: string | null };
  kickScopes: () => readonly string[];
  kickBroadcasterUserId: () => string;
  kickDeleteMessage: (messageId: string) => Promise<void>;
  kickBanUser: (userId: string, reason: string) => Promise<void>;
  kickTimeoutUser: (userId: string, seconds: number, reason: string) => Promise<void>;
  kickUnbanUser: (userId: string) => Promise<void>;
  youtubeDesk: () => { connected: boolean; channelId: string | null; account: string | null };
  youtubeReady: () => { canSend: boolean };
  youtubeDeleteMessage: (messageId: string) => Promise<void>;
  youtubeBanUser: (userId: string, seconds: number | null, videoId: string | undefined) => Promise<void>;
  youtubeUnbanUser: (userId: string) => Promise<void>;
  requireUser: () => { userId: string };
  chatChannel: () => string;
  broadcasterId: () => Promise<string>;
  roomId: () => string | null;
  findMessage: (id: string) => ChatMessage | undefined;
  forgetMessage: (id: string) => void;
  deleteChatMessage: (broadcasterId: string, moderatorId: string, messageId: string) => Promise<void>;
  banUser: (
    broadcasterId: string,
    moderatorId: string,
    userId: string,
    seconds: number | null,
    reason: string,
  ) => Promise<void>;
  unbanUser: (broadcasterId: string, moderatorId: string, userId: string) => Promise<void>;
  warnUser: (broadcasterId: string, moderatorId: string, userId: string, reason: string) => Promise<void>;
  pushMod: (action: ModAction) => void;
}

export class ChatDeskService {
  private lastSend = 0;
  private modSeq = 0;

  constructor(private readonly deps: ChatDeskDeps) {}

  async sendChat(text: string, destinations?: { twitch?: boolean; youtube?: boolean; kick?: boolean }): Promise<void> {
    const message = text.replace(/\r/g, "").trim();
    if (!message) throw new Error("Message is empty.");
    const selection = this.deps.settings().platforms;
    const askedTwitch = destinations ? destinations.twitch === true : true;
    const askedYoutube = destinations?.youtube === true;
    const askedKick = destinations?.kick === true;
    if (!askedTwitch && !askedYoutube && !askedKick) throw new Error("Pick a platform.");
    const twitch = askedTwitch && isPlatformEnabled(selection, "twitch");
    const youtube = askedYoutube && isPlatformEnabled(selection, "youtube");
    const kick = askedKick && isPlatformEnabled(selection, "kick");
    if (!twitch && !youtube && !kick) return;
    const youtubeStatus = this.deps.youtubeStatus();
    const youtubeLive = youtubeStatus.state === "live" && youtubeStatus.canSend === true && Boolean(youtubeStatus.videoId);
    const sendYoutube = youtube && youtubeLive;
    const sendTwitch = twitch && this.deps.auth().loggedIn;
    const sendKick = kick && Boolean(this.deps.kickSnapshot().userId);
    if (!sendTwitch && !sendYoutube && !sendKick) return;
    if (sendTwitch && message.length > TWITCH_MESSAGE_MAX) throw new Error("Twitch messages stop at 500 characters.");
    if (sendKick && [...message].length > KICK_CHAT_MAX) throw new Error(`Kick messages stop at ${KICK_CHAT_MAX} characters.`);
    if (sendYoutube && message.length > 200) throw new Error("YouTube live chat stops at 200 characters.");
    if (this.deps.now() - this.lastSend < 800) throw new Error("Wait a moment before sending another message.");
    if (sendTwitch) await this.deps.deliver("twitch", message);
    if (sendKick) {
      try {
        await this.deps.deliver("kick", message);
      } catch (err) {
        const detail = err instanceof Error ? err.message : "Kick did not accept that message.";
        if (sendTwitch || sendYoutube) throw new Error(`Sent on the other chats. ${detail}`);
        throw err;
      }
    }
    if (sendYoutube) {
      try {
        const result = await this.deps.deliver("youtube", message);
        if (result === "not-live") return;
      } catch (err) {
        const detail = err instanceof Error ? err.message : "YouTube did not accept that message.";
        if (sendTwitch) throw new Error(`Sent on Twitch. ${detail}`);
        throw err;
      }
    }
    this.lastSend = this.deps.now();
  }

  mentions(query: string): MentionRoster {
    const directories = this.deps.platforms().flatMap((platform) => {
      if (!platform.chatters || platform.mentionsOpen?.() !== true) return [];
      return [platform.chatters()];
    });
    return {
      active: directories.map((directory) => ({ id: directory.id, label: directory.label })),
      suggestions: mentionSuggestions(directories, query, 8),
    };
  }

  async moderate(input: unknown): Promise<void> {
    const command = parseModerationCommand(input);
    const message = this.deps.findMessage(command.messageId);
    if (!message) throw new Error("That message is no longer in the chat.");
    if (!isPlatformEnabled(this.deps.settings().platforms, message.platform)) throw new Error("That platform is turned off.");
    const offer = moderationOffer(message, this.moderationContext());
    if (command.action === "delete") {
      if (!offer.delete.enabled) throw new Error(offer.delete.reason);
      await this.deleteMessage(message);
      this.recordMod(message, command);
      this.deps.forgetMessage(message.id);
      return;
    }
    if (command.action === "timeout") {
      if (!offer.timeout.enabled) throw new Error(offer.timeout.reason);
      await this.banMessageUser(message, command.seconds ?? null);
      this.recordMod(message, command);
      return;
    }
    if (command.action === "ban") {
      if (!offer.ban.enabled) throw new Error(offer.ban.reason);
      await this.banMessageUser(message, null);
      this.recordMod(message, command);
      return;
    }
    if (command.action === "warn") {
      if (!offer.warn.enabled) throw new Error(offer.warn.reason);
      await this.warnMessageUser(message, command.reason ?? "");
      this.recordMod(message, command);
      return;
    }
    if (!offer.unban.enabled) throw new Error(offer.unban.reason);
    await this.unbanMessageUser(message);
    this.recordMod(message, command);
  }

  private moderationContext(): ModerationContext {
    const auth = this.deps.auth();
    const settings = this.deps.settings();
    const selection = settings.platforms;
    const desk = this.deps.youtubeDesk();
    const ready = this.deps.youtubeReady();
    const channel = this.deps.chatChannel();
    const sameLogin = Boolean(auth.login && channel && auth.login.toLowerCase() === channel);
    const roomId = this.deps.roomId();
    const twitch = isPlatformEnabled(selection, "twitch");
    const youtube = isPlatformEnabled(selection, "youtube");
    const kick = isPlatformEnabled(selection, "kick");
    const kickTokens = this.deps.kickSnapshot();
    const youtubeStatus = this.deps.youtubeStatus();
    return {
      twitch: {
        loggedIn: twitch && auth.loggedIn,
        scopes: auth.scopes,
        login: auth.login,
        userId: auth.userId,
        channelLogin: channel,
        broadcasterId: roomId && /^\d+$/.test(roomId) ? roomId : sameLogin ? auth.userId : null,
      },
      youtube: {
        canModerate: youtube && ready.canSend && desk.connected,
        live: youtube && (youtubeStatus.state === "live" || Boolean(youtubeStatus.videoId)),
        channelId: settings.youtubeChannelId.trim(),
        accountChannelId: desk.channelId,
      },
      kick: {
        loggedIn: kick && Boolean(kickTokens.userId),
        scopes: this.deps.kickScopes(),
        userId: kickTokens.userId,
        broadcasterUserId: this.deps.kickBroadcasterUserId() || kickTokens.userId,
      },
    };
  }

  private async deleteMessage(message: ChatMessage): Promise<void> {
    if (message.platform === "twitch") {
      const user = this.deps.requireUser();
      await this.deps.deleteChatMessage(await this.deps.broadcasterId(), user.userId, message.id);
      return;
    }
    if (message.platform === "kick") {
      await this.deps.kickDeleteMessage(message.id);
      return;
    }
    await this.deps.youtubeDeleteMessage(message.id);
  }

  private async banMessageUser(message: ChatMessage, seconds: number | null): Promise<void> {
    if (!message.authorId) throw new Error("This message has no user id.");
    if (message.platform === "twitch") {
      const user = this.deps.requireUser();
      await this.deps.banUser(await this.deps.broadcasterId(), user.userId, message.authorId, seconds, "");
      return;
    }
    if (message.platform === "kick") {
      if (seconds === null) await this.deps.kickBanUser(message.authorId, "");
      else await this.deps.kickTimeoutUser(message.authorId, seconds, "");
      return;
    }
    await this.deps.youtubeBanUser(message.authorId, seconds, this.deps.youtubeStatus().videoId);
  }

  /** Warnings are Twitch-only; the offer already refuses the other platforms. */
  private async warnMessageUser(message: ChatMessage, reason: string): Promise<void> {
    if (!message.authorId) throw new Error("This message has no user id.");
    if (message.platform !== "twitch") throw new Error("Warnings only exist on Twitch.");
    const user = this.deps.requireUser();
    await this.deps.warnUser(await this.deps.broadcasterId(), user.userId, message.authorId, reason);
  }

  private async unbanMessageUser(message: ChatMessage): Promise<void> {
    if (!message.authorId) throw new Error("This message has no user id.");
    if (message.platform === "twitch") {
      const user = this.deps.requireUser();
      await this.deps.unbanUser(await this.deps.broadcasterId(), user.userId, message.authorId);
      return;
    }
    if (message.platform === "kick") {
      await this.deps.kickUnbanUser(message.authorId);
      return;
    }
    await this.deps.youtubeUnbanUser(message.authorId);
  }

  private recordMod(message: ChatMessage, command: ModerationCommand): void {
    const action = command.action;
    const durationSeconds = action === "timeout" ? command.seconds ?? null : null;
    const reason = action === "warn" ? command.reason ?? "" : "";
    const actor = message.platform === "twitch"
      ? this.deps.auth().login || "A moderator"
      : message.platform === "kick"
        ? this.deps.kickSnapshot().account || "A moderator"
        : this.deps.youtubeDesk().account || "A moderator";
    const target = message.displayName || message.username;
    this.deps.pushMod({
      id: `desk-${action}-${message.id}-${this.deps.now()}-${this.modSeq++}`,
      platform: message.platform,
      channel: message.channel,
      timestamp: this.deps.now(),
      action,
      actor,
      target,
      durationSeconds,
      reason,
      summary: describeDeskMod({ platform: message.platform, actor, target, action, durationSeconds, reason }),
    });
  }
}
