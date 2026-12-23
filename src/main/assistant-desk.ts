/**
 * The assistant's view of the desk. Reads are taken when a tool runs.
 * Writes call the same desk methods the window uses.
 * A speech skip still refuses while the overlay is starting.
 */

import type { ActionSayPlatform } from "../shared/action-say";
import type { ShieldModeView } from "../shared/chat-settings";
import type { ConfigGuard } from "../shared/config-guard";
import type { McpStatus } from "../shared/mcp";
import { isPlatformEnabled } from "../shared/platform/selection";
import type { RewardRow } from "../shared/redeems";
import type { StreamEditRequest } from "../shared/stream-edit";
import type { AuthState, ChatMessage, Settings } from "../shared/types";
import type { KickDeskState } from "../shared/kick/desk-state";
import type { YoutubeDeskState } from "../shared/youtube/desk-state";
import { readOverlayLayout } from "./overlay-layout";
import type { McpReadDesk } from "./mcp-server";

export interface AssistantChat {
  liveValues(): Partial<Record<string, string>>;
  obsConnection(): { connected: boolean };
  command(name: string, id?: string): Promise<unknown>;
  /** A marker in the live highlights signals, as the chat stage's recorder sees it. */
  markHighlight(): { recording: boolean; startedAt: number | null };
}

export interface AssistantDeskDeps {
  configDir: () => string;
  files: () => ConfigGuard;
  chat: () => AssistantChat | null;
  events: () => readonly unknown[];
  messages: () => readonly ChatMessage[];
  actions: () => unknown;
  rewards: () => readonly RewardRow[];
  soundTimers: () => readonly unknown[];
  ttsPanel: () => Promise<unknown>;
  botState: () => Promise<unknown>;
  soundTimerTest: (id: string) => Promise<void>;
  alertSkip: () => unknown;
  alertClear: () => unknown;
  postBotChat: (text: string, platforms: ActionSayPlatform[]) => Promise<unknown>;
  showOverlayLayout: (layoutId: string) => Promise<unknown>;
  testRedeem: (rewardId: string) => Promise<void>;
  triggerAction: (ruleId: string) => Promise<unknown>;
  moderate: (command: unknown) => Promise<void>;
  shieldMode: () => ShieldModeView | null;
  setShieldMode: (active: boolean) => Promise<void>;
  updateStreams: (request: StreamEditRequest) => Promise<unknown>;
  deleteReward: (rewardId: string, title: string) => Promise<unknown>;
  deleteCommand: (id: string) => Promise<unknown>;
  deleteTimer: (id: string) => Promise<unknown>;
  messageTarget: (messageId: string) => string;
  settings: () => Settings;
  auth: () => AuthState;
  youtubeDesk: () => YoutubeDeskState;
  kickDesk: () => KickDeskState;
  kickLive: () => boolean;
  streamLive: () => boolean;
  youtubeState: () => string;
  botRemote: () => boolean;
}

export class AssistantDesk {
  constructor(private readonly deps: AssistantDeskDeps) {}

  desk(): McpReadDesk {
    return {
      status: () => this.status(),
      liveValues: () => this.deps.chat()?.liveValues() ?? {},
      events: () => this.deps.events(),
      chat: () => this.deps.messages(),
      layouts: () => readOverlayLayout(this.deps.configDir(), this.deps.files()),
      actions: () => this.deps.actions(),
      redeems: () => this.deps.rewards(),
      soundTimers: () => this.deps.soundTimers(),
      tts: () => this.deps.chat() ? this.deps.ttsPanel() : { mode: "builtin", paused: false, queueLength: 0 },
      bot: () => this.deps.botState(),
      audit: () => [],
      soundTimerTest: (id) => this.deps.soundTimerTest(id),
      ttsSkip: async () => {
        const chat = this.deps.chat();
        if (!chat) throw new Error("Speech is still starting.");
        await chat.command("skip");
      },
      alertSkip: async () => this.deps.alertSkip(),
      alertClear: async () => this.deps.alertClear(),
      highlightsMarker: async () => {
        const chat = this.deps.chat();
        return chat ? chat.markHighlight() : { recording: false, startedAt: null };
      },
      chatSend: (text, platforms) => this.deps.postBotChat(text, platforms.filter((id): id is ActionSayPlatform => id === "twitch" || id === "youtube" || id === "kick")),
      layoutShow: (layoutId) => this.deps.showOverlayLayout(layoutId),
      redeemTest: (rewardId) => this.deps.testRedeem(rewardId),
      actionTrigger: (ruleId) => this.deps.triggerAction(ruleId),
      moderate: (command) => this.deps.moderate(command),
      shieldMode: () => this.deps.shieldMode(),
      shieldSet: async (active) => {
        await this.deps.setShieldMode(active);
        return this.deps.shieldMode();
      },
      streamUpdate: (request) => this.deps.updateStreams(request as StreamEditRequest),
      redeemDelete: async (rewardId) => {
        const reward = this.deps.rewards().find((item) => item.id === rewardId);
        await this.deps.deleteReward(rewardId, reward?.title ?? "");
      },
      commandDelete: (id) => this.deps.deleteCommand(id),
      timerDelete: (id) => this.deps.deleteTimer(id),
      messageTarget: (messageId) => this.deps.messageTarget(messageId),
    };
  }

  status(): McpStatus {
    const settings = this.deps.settings();
    const auth = this.deps.auth();
    const youtube = this.deps.youtubeDesk();
    const kickDesk = this.deps.kickDesk();
    return {
      platforms: {
        twitch: {
          enabled: isPlatformEnabled(settings.platforms, "twitch"),
          loggedIn: auth.loggedIn,
          login: auth.login,
          live: this.deps.streamLive(),
        },
        youtube: {
          enabled: isPlatformEnabled(settings.platforms, "youtube"),
          loggedIn: youtube.connected,
          login: youtube.account,
          live: this.deps.youtubeState() === "live",
        },
        kick: {
          enabled: isPlatformEnabled(settings.platforms, "kick"),
          loggedIn: kickDesk.loggedIn,
          login: kickDesk.account,
          live: this.deps.kickLive(),
        },
      },
      obs: { connected: this.deps.chat()?.obsConnection().connected === true },
      bot: { placement: this.deps.botRemote() ? "remote" : "in-process" },
    };
  }
}
