/**
 * Account settings, Twitch login, the YouTube and Kick cards, the bot link, and bot operations.
 * The window still calls these through Runtime, so the account and bot IPC modules stay put.
 */

import { isPlatformEnabled, sendTargetsForSelection, type PlatformSelection } from "../shared/platform/selection";
import { redactError } from "../shared/redact";
import type { KickDeskState } from "../shared/kick/desk-state";
import { overlayEndpoint } from "../shared/overlay-address";
import { asRecord } from "../shared/record";
import type { SettingsPatch } from "../shared/api";
import type { AppEvent, AuthState, ConnectionStatus, Settings, WithoutSeq } from "../shared/types";
import type { BotSnapshot } from "../shared/bot-snapshot.ts";
import type { BotInvokeInput, BotInvokeResult } from "../shared/bot-invoke.ts";
import type { RedeemSnapshot } from "../shared/redeems";
import type { LiveFact } from "../shared/live-feed";
import { botLinkView, loadBotLink, saveBotLink, type BotLinkView } from "./bot-link";
import { RemoteBot } from "./bot-remote";
import type { BotHandle } from "../../packages/bot/src/index.ts";
import { loadKickClient, loadKickRelay, saveKickClient, saveKickRelay } from "./kick/files";
import type { RumbleDeskState } from "../shared/rumble/desk-state";
import { clearRumbleApi, loadRumbleApi, saveRumbleApi } from "./rumble/files";
import type { SettingsChangeSource } from "./settings-history";
import type { YoutubeDeskState } from "./youtube/desk";
import type { ConfigGuard } from "../shared/config-guard";
import type { Appearance } from "../shared/appearance";

export interface AccountDeskDeps {
  dir: () => string;
  files: ConfigGuard;
  load: () => Settings;
  update: (patch: SettingsPatch, options?: { commit?: boolean; source?: SettingsChangeSource }) => Promise<Settings>;
  authState: () => AuthState;
  login: (options?: { subscriptions?: boolean }) => Promise<void>;
  cancelLogin: () => void;
  logout: () => void;
  forgetStream: () => void;
  clearSession: (platform: "twitch" | "youtube") => void;
  clearListed: () => void;
  clearBroadcaster: () => void;
  chatterPollOn: () => boolean;
  refreshChatters: () => Promise<void> | void;
  setBotIdentity: (patch: { channelLogin?: string; youtubeChannelId?: string }) => Promise<void> | undefined;
  reconnectBot: (platform: "kick") => Promise<void> | undefined;
  setYoutubeChannel: (channelId: string) => void;
  restartOverlay: (port: number) => Promise<number>;
  overlayHost: () => string;
  status: () => ConnectionStatus;
  setStatus: (status: ConnectionStatus) => void;
  emit: (event: WithoutSeq<AppEvent>) => void;
  redeemSnapshot: () => RedeemSnapshot | undefined;
  publishSoundTimers: () => void;
  alwaysOnTop: (value: boolean) => void;
  appearance: (value: Appearance) => void;
  setEmotes: (emotes: Settings["feed"]["emotes"]) => void;
  clearModLog: () => void;
  twitchOn: () => boolean;
  youtubeOn: () => boolean;
  kickOn: () => boolean;
  retargetNotices: () => void;
  openKick: () => Promise<void> | void;
  syncTips: () => void;
  syncEnabledPlatforms: (previous: PlatformSelection) => void;
  syncOptionalCounts: () => void;
  resetYoutubeMembers: () => void;
  refreshStream: (quiet: boolean) => Promise<void>;
  armStreamPoll: () => void;
  log: { error: (message: string, fields?: Record<string, unknown>) => void };
  bot: () => BotHandle | null;
  stopEmbedded: () => Promise<void>;
  useEmbedded: () => Promise<void>;
  youtubeState: () => YoutubeDeskState;
  youtubeReady: () => { canSend: boolean; hint: string; gap?: "client" | "account" | "permission" | null };
  youtubeConnect: () => Promise<void>;
  youtubeCancel: () => void;
  youtubeLogout: () => void;
  youtubeAllowMembers: () => Promise<void>;
  youtubeAllowUploads: () => Promise<void>;
  youtubeLoginForBot: () => Promise<unknown>;
  enabledPlatforms: () => readonly string[];
  ircSetChannel: (channel: string, options?: { connect?: boolean }) => void;
  ircStop: () => void;
  noticesStop: () => void;
  refreshViewers: () => Promise<void> | void;
  kickSnapshot: () => { userId: string | null; account: string | null; detail: string };
  kickScopes: () => string[];
  kickDetail: () => string;
  kickBeginLogin: () => Promise<void>;
  kickCancelLogin: () => void;
  kickLoginWaiting: () => boolean;
  kickLogout: () => void;
  pushLive: (fact: LiveFact) => void;
}

export class AccountDeskService {
  constructor(private readonly deps: AccountDeskDeps) {}

  /** `source` is where the change came from, and the settings history keeps it (#482). The follow-on save below carries the same one. */
  async updateSettings(patch: SettingsPatch, source?: SettingsChangeSource): Promise<Settings> {
    const prev = this.deps.load();
    const next = await this.deps.update(patch, { commit: true, source });
    if (next.twitchClientId !== prev.twitchClientId) {
      this.deps.logout();
      this.deps.forgetStream();
    }
    if (next.twitchChannel !== prev.twitchChannel) {
      this.deps.clearSession("twitch");
      this.deps.clearListed();
      this.deps.clearBroadcaster();
      this.applyChannel();
      if (this.deps.chatterPollOn()) void this.deps.refreshChatters();
      if (loadBotLink(this.deps.dir(), this.deps.files).mode === "embedded") {
        const login = this.deps.authState().loggedIn ? this.deps.authState().login ?? "" : "";
        await this.deps.setBotIdentity({ channelLogin: next.twitchChannel || login });
      }
    }
    if (next.youtubeChannelId !== prev.youtubeChannelId) {
      this.deps.clearSession("youtube");
      this.deps.setYoutubeChannel(next.youtubeChannelId);
      if (loadBotLink(this.deps.dir(), this.deps.files).mode === "embedded") {
        await this.deps.setBotIdentity({ youtubeChannelId: next.youtubeChannelId });
      }
    }
    if (next.overlayPort !== prev.overlayPort) {
      const port = await this.deps.restartOverlay(next.overlayPort);
      this.deps.setStatus({ ...this.deps.status(), overlay: overlayEndpoint(true, this.deps.overlayHost(), port) });
      this.deps.emit({ type: "status", status: this.deps.status() });
      const redeems = this.deps.redeemSnapshot();
      if (redeems) this.deps.emit({ type: "redeems", redeems });
      this.deps.publishSoundTimers();
    }
    if (next.alwaysOnTop !== prev.alwaysOnTop) this.deps.alwaysOnTop(next.alwaysOnTop);
    if (next.appearance !== prev.appearance) this.deps.appearance(next.appearance);
    this.deps.setEmotes(next.feed.emotes);
    if (!next.feed.modLog && prev.feed.modLog) {
      this.deps.clearModLog();
      this.deps.emit({ type: "mod-log-clear" });
    }
    if (next.twitchChannel !== prev.twitchChannel && this.deps.twitchOn()) this.deps.retargetNotices();
    const platformsChanged =
      prev.platforms.confirmed !== next.platforms.confirmed ||
      prev.platforms.enabled.length !== next.platforms.enabled.length ||
      prev.platforms.enabled.some((id, index) => id !== next.platforms.enabled[index]);
    if (next.kickRelayUrl !== prev.kickRelayUrl && isPlatformEnabled(next.platforms, "kick")) {
      void this.deps.openKick();
      void this.deps.reconnectBot("kick");
    }
    this.deps.syncTips();
    if (platformsChanged) {
      const sendTargets = sendTargetsForSelection(next.platforms, next.sendTargets);
      if (
        sendTargets.twitch !== next.sendTargets.twitch ||
        sendTargets.youtube !== next.sendTargets.youtube ||
        sendTargets.kick !== next.sendTargets.kick
      ) {
        await this.deps.update({ sendTargets }, { source });
      }
      this.deps.syncEnabledPlatforms(prev.platforms);
      await this.syncPlatforms();
    }
    this.deps.syncOptionalCounts();
    this.deps.emit({ type: "auth", auth: this.deps.authState() });
    return this.deps.load();
  }

  /**
   * The extra-scope login. Only the Allow button reaches this.
   * Twitch opens the browser itself. YouTube returns the consent URL for the caller to open.
   */
  async allowOptionalCount(which: "twitch" | "youtube"): Promise<string | null> {
    if (which === "twitch") {
      await this.deps.login({ subscriptions: true });
      this.deps.syncOptionalCounts();
      return null;
    }
    this.deps.resetYoutubeMembers();
    await this.deps.youtubeAllowMembers();
    return this.deps.youtubeState().login?.verificationUri ?? null;
  }

  async startLogin(): Promise<AuthState> {
    await this.deps.login();
    try {
      await this.deps.refreshStream(true);
    } catch (err) {
      this.deps.log.error("stream info after login failed", { message: redactError(err) });
    }
    this.deps.armStreamPoll();
    return this.deps.authState();
  }

  cancelLogin(): void {
    this.deps.cancelLogin();
  }

  /** Saved channel wins. Otherwise follow the signed-in login, or nobody. */
  applyChannel(): void {
    const configured = this.deps.load().twitchChannel;
    const login = this.deps.authState().loggedIn ? this.deps.authState().login ?? "" : "";
    const channel = configured || login;
    if (!this.deps.twitchOn()) {
      this.deps.ircSetChannel(channel, { connect: false });
      this.deps.ircStop();
      this.deps.noticesStop();
      return;
    }
    this.deps.ircSetChannel(channel);
    this.deps.retargetNotices();
    void this.deps.refreshViewers();
  }

  logout(): AuthState {
    this.deps.logout();
    this.deps.forgetStream();
    return this.deps.authState();
  }

  botLink(): BotLinkView {
    return botLinkView(loadBotLink(this.deps.dir(), this.deps.files));
  }

  async saveBotLink(patch: unknown): Promise<BotLinkView> {
    const row = patch && typeof patch === "object" ? (patch as { mode?: unknown; serverUrl?: unknown; adminToken?: unknown }) : {};
    const mode = row.mode === "server" ? "server" : "embedded";
    const saved = await saveBotLink(
      this.deps.dir(),
      {
        mode,
        serverUrl: typeof row.serverUrl === "string" ? row.serverUrl : "",
        adminToken: typeof row.adminToken === "string" ? row.adminToken : undefined,
      },
      this.deps.files,
    );
    if (saved.mode === "server") await this.deps.stopEmbedded();
    else await this.deps.useEmbedded();
    await this.syncPlatforms();
    return botLinkView(saved);
  }

  youtubeDeskState(): YoutubeDeskState {
    return this.deps.youtubeState();
  }

  async youtubeConnect(): Promise<YoutubeDeskState> {
    await this.deps.youtubeConnect();
    this.publishYoutube();
    return this.deps.youtubeState();
  }

  youtubeCancel(): YoutubeDeskState {
    this.deps.youtubeCancel();
    this.publishYoutube();
    return this.deps.youtubeState();
  }

  youtubeLogout(): YoutubeDeskState {
    this.deps.youtubeLogout();
    this.publishYoutube();
    return this.deps.youtubeState();
  }

  /** The explicit allow-uploads connect (#433). Only this action requests the upload scope. */
  async youtubeAllowUploads(): Promise<YoutubeDeskState> {
    await this.deps.youtubeAllowUploads();
    this.publishYoutube();
    return this.deps.youtubeState();
  }

  botState(): Promise<BotSnapshot> {
    return this.botOps().state();
  }

  botLogin(): Promise<BotSnapshot> {
    return this.botOps().login();
  }

  botLogout(): Promise<BotSnapshot> {
    return this.botOps().logout();
  }

  botSaveCommand(input: unknown): Promise<BotSnapshot> {
    return this.botOps().saveCommand(input);
  }

  botDeleteCommand(id: string): Promise<BotSnapshot> {
    return this.botOps().deleteCommand(id);
  }

  botSaveTimer(input: unknown): Promise<BotSnapshot> {
    return this.botOps().saveTimer(input);
  }

  botDeleteTimer(id: string): Promise<BotSnapshot> {
    return this.botOps().deleteTimer(id);
  }

  botSaveFilters(input: unknown): Promise<BotSnapshot> {
    return this.botOps().saveFilters(input);
  }

  botSaveRegulars(input: unknown): Promise<BotSnapshot> {
    return this.botOps().saveRegulars(input);
  }

  botSaveExtras(input: unknown): Promise<BotSnapshot> {
    return this.botOps().saveExtras(input);
  }

  botSaveHook(input: unknown): Promise<BotSnapshot> {
    return this.botOps().saveHook(input);
  }

  botDeleteHook(id: string): Promise<BotSnapshot> {
    return this.botOps().deleteHook(id);
  }

  botTestHook(id: string): Promise<{ ok: boolean; status: number; ms: number; detail: string }> {
    return this.botOps().testHook(id);
  }

  /** Run one bot command through the bot engine (#580), embedded or linked, and answer with what became of it. */
  botInvokeCommand(input: BotInvokeInput): Promise<BotInvokeResult> {
    return this.botOps().invokeCommand(input);
  }

  botImportSe(jwt = ""): Promise<BotSnapshot> {
    return this.botOps().importSe(jwt);
  }

  botImportJson(payload: unknown): Promise<BotSnapshot> {
    return this.botOps().importJson(payload);
  }

  botExport(): Promise<unknown> {
    return this.botOps().exportConfig();
  }

  /** The canonical export (#713), ready to download: JSON plus a Markdown summary. */
  botExportCanonical(): Promise<{ json: string; summary: string }> {
    return this.botOps().exportCanonical();
  }

  botYoutubeLogin(): Promise<BotSnapshot> {
    return this.botOps().youtubeLogin();
  }

  botYoutubeLogout(): Promise<BotSnapshot> {
    return this.botOps().youtubeLogout();
  }

  botYoutubeCancel(): Promise<BotSnapshot> {
    return this.botOps().youtubeCancel();
  }

  botSaveAccounts(patch: unknown): Promise<BotSnapshot> {
    return this.botOps().saveAccounts(patch);
  }

  botSaveGoogleClient(patch: unknown): Promise<BotSnapshot> {
    return this.botOps().saveGoogleClient(patch);
  }

  botOps() {
    const link = loadBotLink(this.deps.dir(), this.deps.files);
    if (link.mode === "server") {
      const remote = new RemoteBot(link.serverUrl, link.adminToken);
      return {
        state: () => remote.state(),
        login: () => remote.login(),
        logout: () => remote.logout(),
        saveCommand: (input: unknown) => remote.saveCommand(input),
        deleteCommand: (id: string) => remote.deleteCommand(id),
        saveTimer: (input: unknown) => remote.saveTimer(input),
        deleteTimer: (id: string) => remote.deleteTimer(id),
        saveFilters: (input: unknown) => remote.saveFilters(input),
        saveRegulars: (input: unknown) => remote.saveRegulars(input),
        saveExtras: (input: unknown) => remote.saveExtras(input),
        saveHook: (input: unknown) => remote.saveHook(input),
        deleteHook: (id: string) => remote.deleteHook(id),
        testHook: (id: string) => remote.testHook(id),
        invokeCommand: (input: BotInvokeInput) => remote.invokeCommand(input),
        importSe: (jwt: string) => remote.importSe(jwt),
        importJson: (payload: unknown) => remote.importJson(payload),
        addImported: (payload: unknown) => remote.addImported(payload),
        exportConfig: () => remote.exportConfig(),
        exportCanonical: () => remote.exportCanonical(),
        youtubeLogin: () => this.deps.youtubeLoginForBot().then((tokens) => remote.importYoutubeTokens(tokens)),
        youtubeLogout: () => remote.youtubeLogout(),
        youtubeCancel: () => remote.youtubeCancel(),
        saveAccounts: (patch: unknown) => remote.saveAccounts(patch),
        saveGoogleClient: (patch: unknown) => remote.saveGoogleClient(patch),
      };
    }
    const bot = this.deps.bot();
    if (!bot) throw new Error("The local bot is not running. Switch back to embedded mode.");
    const snap = () => bot.snapshot();
    return {
      state: async () => snap(),
      login: async () => {
        await bot.service.startLogin();
        return snap();
      },
      logout: async () => {
        bot.service.logout();
        return snap();
      },
      saveCommand: async (input: unknown) => {
        await bot.service.saveCommand(input);
        return snap();
      },
      deleteCommand: async (id: string) => {
        await bot.service.deleteCommand(id);
        return snap();
      },
      saveTimer: async (input: unknown) => {
        await bot.service.saveTimer(input);
        return snap();
      },
      deleteTimer: async (id: string) => {
        await bot.service.deleteTimer(id);
        return snap();
      },
      saveFilters: async (input: unknown) => {
        await bot.service.saveFilters(input);
        return snap();
      },
      saveRegulars: async (input: unknown) => {
        await bot.service.saveRegulars(input);
        return snap();
      },
      saveExtras: async (input: unknown) => {
        await bot.service.saveExtras(input);
        return snap();
      },
      saveHook: async (input: unknown) => {
        await bot.service.saveHook(input);
        return snap();
      },
      deleteHook: async (id: string) => {
        await bot.service.deleteHook(id);
        return snap();
      },
      testHook: async (id: string) => bot.service.testHook(id),
      invokeCommand: (input: BotInvokeInput) => bot.service.invokeCommand(input),
      importSe: async (jwt: string) => {
        await bot.service.importSe(jwt);
        return snap();
      },
      importJson: async (payload: unknown) => {
        await bot.service.importJson(payload);
        return snap();
      },
      addImported: async (payload: unknown) => bot.service.addImported(payload),
      exportConfig: async () => bot.service.exportConfig(),
      exportCanonical: async () => bot.service.exportCanonical(),
      youtubeLogin: async () => {
        await bot.service.startYoutubeLogin();
        return snap();
      },
      youtubeLogout: async () => {
        bot.service.logoutYoutube();
        return snap();
      },
      youtubeCancel: async () => {
        bot.service.cancelYoutubeLogin();
        return snap();
      },
      saveAccounts: async (patch: unknown) => {
        const row = patch && typeof patch === "object" ? (patch as { twitch?: unknown; youtube?: unknown }) : {};
        await bot.service.setAccounts(row);
        return snap();
      },
      saveGoogleClient: async (patch: unknown) => {
        await bot.service.saveGoogleClient(patch);
        return snap();
      },
    };
  }

  publishYoutube(): void {
    const desk = this.deps.youtubeState();
    const ready = this.deps.youtubeReady();
    const off = !this.deps.youtubeOn();
    const current = this.deps.status();
    this.deps.setStatus({
      ...current,
      youtube: {
        ...current.youtube,
        ...(off ? { state: "idle" as const, detail: "YouTube is off.", viewers: null } : {}),
        canSend: ready.canSend,
        sendAccount: desk.account,
        sendHint: ready.hint,
        sendGap: ready.gap,
        accountChannelId: desk.channelId,
        reconnectMessage: desk.reconnect?.message ?? null,
      },
    });
    this.deps.emit({ type: "status", status: this.deps.status() });
    this.deps.emit({ type: "youtube-desk", desk });
    this.deps.syncOptionalCounts();
  }

  /** Tell the embedded bot, or the server the desk is linked to, which platforms may connect. */
  async syncPlatforms(): Promise<void> {
    const enabled = this.deps.enabledPlatforms();
    const link = loadBotLink(this.deps.dir(), this.deps.files);
    if (link.mode === "server") {
      if (!link.serverUrl || link.adminToken.length < 16) return;
      try {
        await new RemoteBot(link.serverUrl, link.adminToken).setEnabledPlatforms(enabled);
      } catch (err) {
        this.deps.log.error("could not update server bot platforms", { message: redactError(err) });
      }
      return;
    }
    const bot = this.deps.bot();
    if (!bot) return;
    await bot.service.setEnabledPlatforms(enabled);
  }

  kickDeskState(): KickDeskState {
    const dir = this.deps.dir();
    const client = loadKickClient(dir, this.deps.files);
    const relay = loadKickRelay(dir, this.deps.files);
    const snap = this.deps.kickSnapshot();
    return {
      loggedIn: Boolean(snap.userId),
      account: snap.account,
      userId: snap.userId,
      clientId: client.clientId,
      clientSecretSet: client.clientSecret.length > 0,
      relaySecretSet: relay.secret.length >= 16,
      scopes: this.deps.kickScopes(),
      status: this.deps.kickOn() ? this.deps.kickDetail() || snap.detail : "Kick is off.",
      loginWaiting: this.deps.kickLoginWaiting(),
    };
  }

  async kickConnect(): Promise<KickDeskState> {
    if (!this.deps.kickOn()) throw new Error("Turn Kick on before logging in.");
    await this.deps.kickBeginLogin();
    await this.deps.reconnectBot("kick");
    return this.kickDeskState();
  }

  kickCancel(): void {
    this.deps.kickCancelLogin();
  }

  async kickLogout(): Promise<KickDeskState> {
    this.deps.kickLogout();
    this.deps.pushLive({ type: "kick-logout" });
    await this.deps.reconnectBot("kick");
    return this.kickDeskState();
  }

  async kickSaveClient(patch: unknown): Promise<KickDeskState> {
    const row = asRecord(patch);
    await saveKickClient(
      this.deps.dir(),
      {
        clientId: typeof row?.clientId === "string" ? row.clientId : "",
        clientSecret: typeof row?.clientSecret === "string" ? row.clientSecret : "",
      },
      this.deps.files,
    );
    return this.kickDeskState();
  }

  async kickSaveRelay(patch: unknown): Promise<KickDeskState> {
    const row = asRecord(patch);
    const dir = this.deps.dir();
    if (typeof row?.secret === "string" && row.secret.trim()) await saveKickRelay(dir, row.secret, this.deps.files);
    if (this.deps.kickOn()) {
      void this.deps.openKick();
      void this.deps.reconnectBot("kick");
    }
    this.deps.syncTips();
    return this.kickDeskState();
  }

  /** All Settings may know about the Rumble secret is whether one is saved. */
  rumbleDeskState(): RumbleDeskState {
    return { apiUrlSet: loadRumbleApi(this.deps.dir(), this.deps.files).url !== "" };
  }

  async rumbleSaveApi(patch: unknown): Promise<RumbleDeskState> {
    const row = asRecord(patch);
    await saveRumbleApi(this.deps.dir(), typeof row?.url === "string" ? row.url : "", this.deps.files);
    return this.rumbleDeskState();
  }

  async rumbleClearApi(): Promise<RumbleDeskState> {
    clearRumbleApi(this.deps.dir(), this.deps.files);
    return this.rumbleDeskState();
  }
}
