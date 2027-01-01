import path from "node:path";
import type { SettingsPatch } from "../shared/api";
import type { KickDeskState } from "../shared/kick/desk-state";
import type { RumbleDeskState } from "../shared/rumble/desk-state";
import type { AuthState, Settings } from "../shared/types";
import type { BotSnapshot } from "../shared/bot-snapshot.ts";
import type { BotInvokeInput, BotInvokeResult } from "../shared/bot-invoke.ts";
import { sharedBlockedFromInput, type SharedBlockedWords } from "../shared/blocked-words.ts";
import { redactError } from "../shared/redact.ts";
import type { BotLinkView } from "./bot-link";
import { saveSharedBlockedWords, syncBlockedWords, replaceBotBlockedWords } from "./blocked-words";
import type { FilterWord } from "../shared/bot-model";
import { AccountDeskService } from "./account-desk-service";
import { BotStore } from "../../packages/bot/src/index.ts";
import { stopEmbeddedBot, useEmbeddedBot } from "./stages/bot";
import type { YoutubeDeskState } from "./youtube/desk";
import type { SettingsChangeSource } from "./settings-history";
import { RuntimeChat } from "./runtime-chat";

/**
 * The bot state after a lifecycle call. A live bot answers with its snapshot.
 * A stopped embedded bot has no live snapshot, so the saved state (its
 * commands and timers) is the honest answer; a saved read that also fails
 * leaves the two lists empty rather than turning a successful stop into an
 * error.
 */
export async function botLifecycleState(
  live: () => Promise<unknown>,
  saved: () => { commands: unknown[]; timers: unknown[] },
): Promise<unknown> {
  try {
    return await live();
  } catch {
    try {
      return saved();
    } catch {
      return { commands: [], timers: [] };
    }
  }
}

export class RuntimeBot extends RuntimeChat {
  constructor(deps: ConstructorParameters<typeof RuntimeChat>[0]) {
    super(deps);
    this.resyncBlockedWords = () => this.syncBlockedWords().then(() => undefined);
  }

  private readonly accounts = new AccountDeskService({
    dir: () => path.dirname(this.settings.file),
    files: this.host.files,
    load: () => this.settings.load(),
    update: (patch, options) => this.settings.update(patch, options),
    authState: () => this.auth.state(),
    login: (options) => this.auth.login(options),
    cancelLogin: () => this.auth.cancel(),
    logout: () => this.auth.logout(),
    forgetStream: () => this.forgetStream(),
    clearSession: (platform) => this.session.clear(platform),
    clearListed: () => this.readings().clearListed(),
    clearBroadcaster: () => {
      this.broadcasterCache = null;
    },
    chatterPollOn: () => this.readings().chatterPollOn(),
    refreshChatters: () => this.refreshChatters(),
    setBotIdentity: (patch) => this.host.bot?.service.setIdentity(patch),
    reconnectBot: (platform) => this.host.bot?.service.reconnectPlatform(platform),
    setYoutubeChannel: (channelId) => this.youtube.setChannel(channelId),
    restartOverlay: (port) => this.server.start(port),
    overlayHost: () => this.server.host,
    status: () => this.status,
    setStatus: (status) => {
      this.status = status;
    },
    emit: (event) => this.emit(event),
    redeemSnapshot: () => this.host.redeems?.snapshot(),
    publishSoundTimers: () => {
      this.host.soundTimers?.publish();
    },
    alwaysOnTop: (value) => this.hooks.alwaysOnTop?.(value),
    appearance: (value) => this.hooks.appearance?.(value),
    setEmotes: (emotes) => this.emotes.setFlags(emotes),
    clearModLog: () => {
      this.modLog.splice(0, this.modLog.length);
    },
    twitchOn: () => this.twitchOn(),
    youtubeOn: () => this.youtubeOn(),
    kickOn: () => this.kickOn(),
    retargetNotices: () => this.notices.retarget(),
    openKick: () => this.kick.open(),
    syncTips: () => this.syncTips(),
    syncEnabledPlatforms: (previous) => this.syncEnabledPlatforms(previous),
    syncOptionalCounts: () => this.syncOptionalCounts(),
    resetYoutubeMembers: () => this.resetYoutubeMembersRefusal(),
    refreshStream: (quiet) => this.refreshStream(quiet),
    armStreamPoll: () => this.armStreamPoll(),
    log: this.log,
    bot: () => this.host.bot,
    stopEmbedded: () => stopEmbeddedBot(this.stageContext()),
    useEmbedded: () => useEmbeddedBot(this.stageContext()),
    youtubeState: () => this.youtubeSend.state(),
    youtubeReady: () => this.youtubeSend.sendReadiness(),
    youtubeConnect: () => this.youtubeSend.connectDesk(),
    youtubeCancel: () => this.youtubeSend.cancel(),
    youtubeLogout: () => this.youtubeSend.logout(),
    youtubeAllowMembers: () => this.youtubeSend.allowMembers(),
    youtubeAllowUploads: () => this.youtubeSend.allowUploads(),
    youtubeLoginForBot: () => this.youtubeSend.loginForBot(),
    enabledPlatforms: () => this.settings.load().platforms.enabled,
    ircSetChannel: (channel, options) => this.irc.setChannel(channel, options),
    ircStop: () => this.irc.stop(),
    noticesStop: () => this.notices.stop(),
    refreshViewers: () => this.refreshViewers(),
    kickSnapshot: () => this.kick.snapshot(),
    kickScopes: () => this.kick.scopes(),
    kickDetail: () => this.status.kick.detail,
    kickBeginLogin: () => this.kick.beginLogin(),
    kickCancelLogin: () => this.kick.cancelLogin(),
    kickLoginWaiting: () => this.kick.loginWaiting(),
    kickLogout: () => this.kick.logout(),
    pushLive: (fact) => this.pushLive(fact),
  });

  updateSettings(patch: SettingsPatch, source?: SettingsChangeSource): Promise<Settings> {
    return this.accounts.updateSettings(patch, source);
  }

  allowOptionalCount(which: "twitch" | "youtube"): Promise<string | null> {
    return this.accounts.allowOptionalCount(which);
  }

  startLogin(): Promise<AuthState> {
    return this.accounts.startLogin();
  }

  cancelLogin(): void {
    this.accounts.cancelLogin();
  }

  /** Saved channel wins. Otherwise follow the signed-in login, or nobody. */
  protected applyTwitchChannel(): void {
    this.accounts.applyChannel();
  }

  logout(): AuthState {
    return this.accounts.logout();
  }

  setAlwaysOnTop(value: boolean): Promise<void> {
    return this.settings.update({ alwaysOnTop: value }, { source: "ui" }).then(() => {
      this.hooks.alwaysOnTop?.(value);
    });
  }

  botLink(): BotLinkView {
    return this.accounts.botLink();
  }

  saveBotLink(patch: unknown): Promise<BotLinkView> {
    return this.accounts.saveBotLink(patch);
  }

  youtubeDeskState(): YoutubeDeskState {
    return this.accounts.youtubeDeskState();
  }

  youtubeConnect(): Promise<YoutubeDeskState> {
    return this.accounts.youtubeConnect();
  }

  youtubeCancel(): YoutubeDeskState {
    return this.accounts.youtubeCancel();
  }

  youtubeLogout(): YoutubeDeskState {
    return this.accounts.youtubeLogout();
  }

  youtubeAllowUploads(): Promise<YoutubeDeskState> {
    return this.accounts.youtubeAllowUploads();
  }

  botState(): Promise<BotSnapshot> {
    return this.accounts.botState();
  }

  /**
   * The bot state after a start or stop. A live bot answers with its snapshot.
   * A stopped embedded bot has no live snapshot, so the saved `bot.json` is the
   * honest state: its commands and timers are what `redactBot` reports, and the
   * bot itself is not running. A failed read leaves the two lists empty rather
   * than turning a successful stop into an error.
   */
  botLifecycleState(): Promise<unknown> {
    return botLifecycleState(
      () => this.botState(),
      () => {
        const file = new BotStore(path.dirname(this.settings.file), this.host.files).loadConfig();
        return { commands: file.commands, timers: file.timers };
      },
    );
  }

  botLogin(): Promise<BotSnapshot> {
    return this.accounts.botLogin();
  }

  botLogout(): Promise<BotSnapshot> {
    return this.accounts.botLogout();
  }

  botSaveCommand(input: unknown): Promise<BotSnapshot> {
    return this.accounts.botSaveCommand(input);
  }

  botDeleteCommand(id: string): Promise<BotSnapshot> {
    return this.accounts.botDeleteCommand(id);
  }

  botSaveTimer(input: unknown): Promise<BotSnapshot> {
    return this.accounts.botSaveTimer(input);
  }

  botDeleteTimer(id: string): Promise<BotSnapshot> {
    return this.accounts.botDeleteTimer(id);
  }

  botSaveFilters(input: unknown): Promise<BotSnapshot> {
    return this.accounts.botSaveFilters(input);
  }

  botSaveRegulars(input: unknown): Promise<BotSnapshot> {
    return this.accounts.botSaveRegulars(input);
  }

  /** Fold Bot, Speech, and Ask word lists into one, then copy it back to each switch that is on. */
  syncBlockedWords(): Promise<SharedBlockedWords> {
    return this.withBlockedWords((dir, apply) => syncBlockedWords(dir, apply));
  }

  saveBlockedWords(input: unknown): Promise<SharedBlockedWords> {
    return this.withBlockedWords(async (dir, apply) => {
      const current = await syncBlockedWords(dir, apply);
      const next = sharedBlockedFromInput(input, current);
      return saveSharedBlockedWords(dir, next, apply);
    });
  }

  /** An import replaced the bot's filters: replace its contribution to the shared blocked-word list too. */
  replaceImportedBlockedWords(before: readonly FilterWord[], after: readonly FilterWord[]): Promise<void> {
    return this.withBlockedWords(async (dir, apply) => {
      await replaceBotBlockedWords(dir, before, after, apply);
      return syncBlockedWords(dir, apply);
    }).then(() => undefined);
  }

  private async withBlockedWords(
    run: (dir: string, apply: Parameters<typeof syncBlockedWords>[1]) => Promise<SharedBlockedWords>,
  ): Promise<SharedBlockedWords> {
    const dir = path.dirname(this.settings.file);
    let botWords: SharedBlockedWords["words"] | undefined;
    try {
      botWords = (await this.botState()).filters.blacklist;
    } catch {
      botWords = undefined;
    }
    const apply = {
      botWords,
      log: (message: string, extra?: Record<string, unknown>) => this.log.warn(message, extra),
      /**
       * Always push. The shared store decides whether this runs by comparing its
       * copy on disk; a live list that disagreed with that copy used to skip the
       * write, which is how a cleared word stayed behind in bot.json.
       */
      bot: async (blacklist: SharedBlockedWords["words"]) => {
        await this.botSaveFilters({ blacklist });
      },
      speech: async (words: string[]) => {
        const chat = this.host.chat;
        if (!chat) throw new Error("Speech is not running.");
        await chat.saveSpeechBlockedWords(words);
      },
      ask: (words: string[]) => this.applyAskBlockedWords(words),
    };
    try {
      return await run(dir, apply);
    } catch (err) {
      this.log.error("blocked words were not saved", { message: redactError(err) });
      throw err;
    }
  }

  botSaveExtras(input: unknown): Promise<BotSnapshot> {
    return this.accounts.botSaveExtras(input);
  }

  botSaveHook(input: unknown): Promise<BotSnapshot> {
    return this.accounts.botSaveHook(input);
  }

  botDeleteHook(id: string): Promise<BotSnapshot> {
    return this.accounts.botDeleteHook(id);
  }

  botTestHook(id: string): Promise<{ ok: boolean; status: number; ms: number; detail: string }> {
    return this.accounts.botTestHook(id);
  }

  botInvokeCommand(input: BotInvokeInput): Promise<BotInvokeResult> {
    return this.accounts.botInvokeCommand(input);
  }

  botExport(): Promise<unknown> {
    return this.accounts.botExport();
  }

  botExportCanonical(): Promise<{ json: string; summary: string }> {
    return this.accounts.botExportCanonical();
  }

  botYoutubeLogin(): Promise<BotSnapshot> {
    return this.accounts.botYoutubeLogin();
  }

  botYoutubeLogout(): Promise<BotSnapshot> {
    return this.accounts.botYoutubeLogout();
  }

  botYoutubeCancel(): Promise<BotSnapshot> {
    return this.accounts.botYoutubeCancel();
  }

  botSaveAccounts(patch: unknown): Promise<BotSnapshot> {
    return this.accounts.botSaveAccounts(patch);
  }

  botSaveGoogleClient(patch: unknown): Promise<BotSnapshot> {
    return this.accounts.botSaveGoogleClient(patch);
  }

  protected botOps() {
    return this.accounts.botOps();
  }

  protected publishYoutubeSend(): void {
    this.accounts.publishYoutube();
  }

  /** Tell the embedded bot, or the server the desk is linked to, which platforms may connect. */
  protected async syncBotPlatforms(): Promise<void> {
    await this.accounts.syncPlatforms();
  }

  kickDeskState(): KickDeskState {
    return this.accounts.kickDeskState();
  }

  kickConnect(): Promise<KickDeskState> {
    return this.accounts.kickConnect();
  }

  kickCancel(): void {
    this.accounts.kickCancel();
  }

  kickLogout(): Promise<KickDeskState> {
    return this.accounts.kickLogout();
  }

  kickSaveClient(patch: unknown): Promise<KickDeskState> {
    return this.accounts.kickSaveClient(patch);
  }

  kickSaveRelay(patch: unknown): Promise<KickDeskState> {
    return this.accounts.kickSaveRelay(patch);
  }

  rumbleDeskState(): RumbleDeskState {
    return this.accounts.rumbleDeskState();
  }

  async rumbleSaveApi(patch: unknown): Promise<RumbleDeskState> {
    const state = await this.accounts.rumbleSaveApi(patch);
    this.rumble.restart();
    return state;
  }

  async rumbleClearApi(): Promise<RumbleDeskState> {
    const state = await this.accounts.rumbleClearApi();
    this.rumble.restart();
    return state;
  }
}
