import { allows, api } from "./api";
import { useCallback, useEffect, useRef, useState } from "react";
import { applyDocumentTheme } from "./appearance";
import type { ChatOverlayFile } from "../shared/chat-overlay";
import { defaultChatOverlayFile, overlayAuthorIdentity } from "../shared/chat-overlay";
import type { RedeemSnapshot } from "../shared/redeems";
import type { KickDeskState } from "../shared/kick/desk-state";
import type { YoutubeDeskState } from "../shared/youtube/desk-state";
import type { ActionsScreen, SettingsPatch } from "../shared/api";
import type { AlertsFile } from "../shared/alerts";
import type { SoundTimersSnapshot } from "../shared/sound-timers";
import type { PollDraft, PollScreen } from "../shared/polls";
import type { UpdateScreen } from "../shared/app-update";
import type { AppEvent, AuthState, ChatMessage, ConnectionStatus, LoginPrompt, ModAction, Settings, StreamInfo } from "../shared/types";
import type { StreamEditRequest, StreamEditResult } from "../shared/stream-edit";
import { defaultOptionalNotices, type OptionalCountNotices } from "../shared/optional-counts";
import { ChatFeed } from "./components/ChatFeed";
import { ChatOverlayView } from "./components/ChatOverlayView";
import { type OverlayFocus } from "./components/OverlayJump";
import { Composer } from "./components/Composer";
import { LoginDialog } from "./components/LoginDialog";
import { EventsView } from "./components/EventsView";
import { plainIpcError } from "../shared/ipc-error";
import { SettingsView } from "./components/SettingsView";
import { DeskProvider } from "./components/DeskContext";
import { VoiceView } from "./components/VoiceView";
import { allowAskLeave } from "./ask-leave";
import { BotView } from "./components/BotView";
import { SafetyRail, type SafetySection } from "./components/SafetyRail";
import { brand } from "../shared/brand";
import { moderationOffer, youtubeModLogConnected, type DeskModerationAction } from "../shared/moderation";
import type { DashboardLayoutSettings } from "../shared/dashboard";
import type { HighlightsPatch } from "../shared/highlights";
import { beginOrRecoverLogin, youtubeLoginPending } from "../shared/login-recovery";
import type { ObsStreamHealth } from "../shared/obs-connection";
import type { HypeTrainView } from "../shared/hype-train";
import { canManageUnbanRequests, type UnbanRequest } from "../shared/unban-requests";
import { canManageChatSettings, canManageShieldMode, type ChatSettingsView, type ShieldModeView } from "../shared/chat-settings";
import { canManageBlockedTerms, type BlockedTerm } from "../shared/blocked-terms";
import { emptyTwitchPinState, type TwitchPinState } from "../shared/twitch-pins";
import { botAnchorFrom, eventsPaneFromView, rememberOnStream, resolveDeskView, voiceTabFromView, type BotPane, type DeskNav, type DeskView, type EventsFilter, type VoiceTab } from "../shared/desk-tabs";
import { confirmPlatformSelection, isPlatformEnabled, platformsNeedingLogin, type PlatformSelection } from "../shared/platform/selection";
import { twitchLoginMissesReadScopes } from "../shared/scopes";
import { kickLink, twitchLink, youtubeLink, type SendTargets } from "../shared/send-targets";
import { chatSetupBanner } from "../shared/setup-copy";
import { overlayNoticeVisible } from "../shared/overlay-notice";
import { defaultChatAlert } from "../shared/chat-alert";
import { playChatChime } from "./chat-sound";
import { playSoundTimerClip, stopSoundTimerClip } from "./sound-timer-audio";
import { DashboardView } from "./components/DashboardView";
import { OverlayKeyNotice } from "./components/OverlayKeyNotice";
import { HighlightsView } from "./components/HighlightsView";
import { BrandMark, Wordmark, GearIcon, PinIcon } from "./components/icons";
import { StatusPill } from "./components/StatusPill";
import { DeskTabs } from "./components/DeskTabs";
import { FirstRunPlatforms } from "./components/PlatformPicker";
import { openExternalOrFallback } from "./external-open";
import type { SettingsFocus } from "./settings-form";

function brandTitle(name: string) {
  const space = name.lastIndexOf(" ");
  if (space <= 0) return name;
  return (
    <>
      <span className="brand-stream">{name.slice(0, space)}</span>{" "}
      <span className="brand-cleric">{name.slice(space + 1)}</span>
    </>
  );
}

export function FileNotice({ notices, onHide }: { notices: string[]; onHide: () => void }) {
  if (notices.length === 0) return null;
  return (
    <div className="file-notice" role="status">
      {notices.map((text) => (
        <p key={text}>{text}</p>
      ))}
      <button type="button" className="ghost" onClick={onHide}>
        Hide
      </button>
    </div>
  );
}

export function App() {
  const [ready, setReady] = useState(false);
  const [bridgeError, setBridgeError] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [status, setStatus] = useState<ConnectionStatus | null>(null);
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [countNotices, setCountNotices] = useState<OptionalCountNotices>(defaultOptionalNotices());
  const [settings, setSettings] = useState<Settings | null>(null);
  const [stream, setStream] = useState<StreamInfo | null>(null);
  const [login, setLogin] = useState<LoginPrompt | null>(null);
  const [view, setView] = useState<DeskView>("dashboard");
  const [nav, setNav] = useState<DeskNav | undefined>(undefined);
  const navRef = useRef<DeskNav | undefined>(undefined);
  /** The open group of Alerts & sounds. `all` is the page's default; a jump to one group picks its chip. */
  const [eventsFilter, setEventsFilter] = useState<EventsFilter>("all");
  /** The section of the Bot page a link names, until the page has put it in view. */
  const [botAnchor, setBotAnchor] = useState<string | null>(null);
  const clearBotAnchor = useCallback(() => setBotAnchor(null), []);
  const [speechAudience, setSpeechAudience] = useState(0);
  const [redeems, setRedeems] = useState<RedeemSnapshot | null>(null);
  const [chatOverlay, setChatOverlay] = useState<ChatOverlayFile>(defaultChatOverlayFile());
  const [toast, setToast] = useState<{ tone: "error" | "ok"; text: string } | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [focusSetupStep, setFocusSetupStep] = useState(false);
  const clearSetupFocus = useCallback(() => setFocusSetupStep(false), []);
  /** Raised by a jump to Stream info; the dashboard puts its panel in view, then clears it. */
  const [focusStreamInfo, setFocusStreamInfo] = useState(false);
  const clearStreamInfoFocus = useCallback(() => setFocusStreamInfo(false), []);
  /** Raised by a jump to Polls; the dashboard puts its panel in view, then clears it. */
  const [focusQuickPoll, setFocusQuickPoll] = useState(false);
  const clearQuickPollFocus = useCallback(() => setFocusQuickPoll(false), []);
  const [version, setVersion] = useState("");
  const [updateScreen, setUpdateScreen] = useState<UpdateScreen | null>(null);
  const [settingsFocus, setSettingsFocus] = useState<SettingsFocus | null>(null);
  const [overlayFocus, setOverlayFocus] = useState<OverlayFocus | null>(null);
  const [fileNotices, setFileNotices] = useState<string[]>([]);
  const [cipherAvailable, setCipherAvailable] = useState(true);
  const [actions, setActions] = useState<ActionsScreen | null>(null);
  const [eventAlerts, setEventAlerts] = useState<AlertsFile | null>(null);
  const [soundTimers, setSoundTimers] = useState<SoundTimersSnapshot | null>(null);
  const [polls, setPolls] = useState<PollScreen | null>(null);
  const [modLog, setModLog] = useState<ModAction[]>([]);
  const [obsHealth, setObsHealth] = useState<ObsStreamHealth | null>(null);
  const [hypeTrain, setHypeTrain] = useState<HypeTrainView | null>(null);
  const [unbanRequests, setUnbanRequests] = useState<UnbanRequest[]>([]);
  const [chatSettings, setChatSettings] = useState<ChatSettingsView | null>(null);
  const [shieldMode, setShieldMode] = useState<ShieldModeView | null>(null);
  const [blockedTerms, setBlockedTerms] = useState<BlockedTerm[]>([]);
  const [twitchPin, setTwitchPin] = useState<TwitchPinState>(emptyTwitchPinState);
  /** The Safety rail beside the Chat feed. It opens with the desk; only the Chat toggle closes it. */
  const [safetyOpen, setSafetyOpen] = useState(true);
  /** Raised by a jump to one section of the Safety rail; the rail puts that section in view, then clears it. */
  const [safetyFocus, setSafetyFocus] = useState<SafetySection | null>(null);
  const clearSafetyFocus = useCallback(() => setSafetyFocus(null), []);
  /**
   * One sequence for every settings save, whatever slice it touches.
   * Each saver used to keep its own counter, so a slow save of one kind
   * resolving after a faster save of another kind put its older
   * full-settings snapshot back into renderer state (audit 01-I2).
   * Sharing the counter makes any newer save supersede an in-flight one.
   */
  const settingsSaveSeq = useRef(0);
  const alertRef = useRef(defaultChatAlert());
  alertRef.current = settings?.chatAlert ?? alertRef.current;
  const [banner, setBanner] = useState(true);
  const [youtubeDesk, setYoutubeDesk] = useState<YoutubeDeskState | null>(null);
  const [kickDesk, setKickDesk] = useState<KickDeskState | null>(null);
  const [kickPreview, setKickPreview] = useState<{ title: string; categoryId: string; categoryName: string; live: boolean } | null>(null);
  const [openFallback, setOpenFallback] = useState<string | null>(null);
  const platformKey = settings?.platforms.enabled.join(",") ?? "";
  const youtubeAccountId = status?.youtube.accountChannelId ?? "";

  useEffect(() => {
    const bridge = api();
    if (!bridge) {
      setBridgeError(true);
      return;
    }
    let seq = 0;
    let live = false;
    const queued: AppEvent[] = [];
    const apply = (event: AppEvent) => {
      if (event.type === "chat") setMessages((current) => [...current, event.message].slice(-500));
      else if (event.type === "chat-replace") {
        setMessages((current) => current.map((message) => (message.id === event.message.id ? event.message : message)));
      } else if (event.type === "chat-alert") {
        const alert = alertRef.current;
        void playChatChime({
          volume: alert.volume,
          soundPath: alert.soundPath,
          outputDeviceId: alert.outputDeviceId,
          readFile: (filePath) => api()?.readChatSound(filePath) ?? Promise.resolve(null),
        });
      } else if (event.type === "mod-log") setModLog((current) => [...current, event.action].slice(-300));
      else if (event.type === "mod-log-clear") setModLog([]);
      else if (event.type === "obs-health") setObsHealth(event.health);
      else if (event.type === "hype-train") setHypeTrain(event.train);
      else if (event.type === "unban-requests") setUnbanRequests(event.requests);
      else if (event.type === "chat-settings") setChatSettings(event.settings);
      else if (event.type === "shield-mode") setShieldMode(event.shield);
      else if (event.type === "blocked-terms") setBlockedTerms(event.terms);
      else if (event.type === "twitch-pin") setTwitchPin(event.pin);
      else if (event.type === "chat-delete") {
        setMessages((current) => current.map((message) => (message.id === event.id ? { ...message, deleted: true } : message)));
      } else if (event.type === "chat-clear") {
        setMessages((current) =>
          current.map((message) => {
            if (message.platform !== event.platform) return message;
            if (event.username && message.username.toLowerCase() !== event.username.toLowerCase()) return message;
            return { ...message, deleted: true };
          }),
        );
      } else if (event.type === "status") setStatus(event.status);
      else if (event.type === "youtube-desk") setYoutubeDesk(event.desk);
      else if (event.type === "auth") setAuth(event.auth);
      else if (event.type === "optional-counts") setCountNotices(event.notices);
      else if (event.type === "login") setLogin(event.login);
      else if (event.type === "stream") setStream(event.stream);
      else if (event.type === "redeems") setRedeems(event.redeems);
      else if (event.type === "toast") setToast({ tone: event.tone, text: event.text });
      else if (event.type === "external-open-failed") setOpenFallback(event.url);
      else if (event.type === "tts-play-local") void playLocalWav(event.wavBase64, event.deviceId);
      else if (event.type === "sound-timers") setSoundTimers(event.soundTimers);
      else if (event.type === "polls") setPolls(event.screen);
      else if (event.type === "event-alerts") setEventAlerts(event.screen);
      else if (event.type === "sound-timer-play") void playSoundTimerClip(event);
      else if (event.type === "sound-timer-stop") stopSoundTimerClip();
      else if (event.type === "app-update") setUpdateScreen(event.screen);
    };
    const unsubscribe = bridge.onEvent((event) => {
      if (!live) queued.push(event);
      else if (event.seq > seq) {
        seq = event.seq;
        apply(event);
      }
    });
    void bridge
      .getSnapshot()
      .then((snap) => {
        seq = snap.seq;
        setMessages(snap.messages);
        setModLog(snap.modLog ?? []);
        setObsHealth(snap.obsHealth ?? null);
        setHypeTrain(snap.hypeTrain ?? null);
        setUnbanRequests(snap.unbanRequests ?? []);
        setChatSettings(snap.chatSettings ?? null);
        setShieldMode(snap.shieldMode ?? null);
        setBlockedTerms(snap.blockedTerms ?? []);
        setTwitchPin(snap.twitchPin ?? emptyTwitchPinState());
        setStatus(snap.status);
        setAuth(snap.auth);
        setCountNotices(snap.optionalCountNotices ?? defaultOptionalNotices());
        setSettings(snap.settings);
        setStream(snap.stream);
        setLogin(snap.login);
        setRedeems(snap.redeems);
        setChatOverlay(snap.chatOverlay);
        setVersion(snap.version);
        setFileNotices(snap.fileNotices ?? []);
        setCipherAvailable(snap.cipherAvailable ?? true);
        setReady(true);
        void bridge.actionsState?.().then(setActions).catch(() => undefined);
        void bridge.eventAlerts?.().then((screen) => { if (screen) setEventAlerts(screen); }).catch(() => undefined);
        void bridge.pollsState().then(setPolls).catch(() => undefined);
        void bridge.updateScreen().then(setUpdateScreen).catch(() => undefined);
        live = true;
        for (const event of queued) {
          if (event.seq > seq) {
            seq = event.seq;
            apply(event);
          }
        }
      })
      .catch(() => setBridgeError(true));
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (view !== "settings") return;
    void api()?.actionsState?.().then(setActions).catch(() => undefined);
    void api()?.youtubeDeskState().then(setYoutubeDesk).catch(() => undefined);
    void api()?.kickDeskState().then(setKickDesk).catch(() => undefined);
  }, [view]);

  useEffect(() => {
    if (!settings) return;
    void api()?.kickDeskState().then(setKickDesk).catch(() => setKickDesk(null));
  }, [settings?.kickRelayUrl]);

  useEffect(() => {
    if (view !== "events") return;
    void api()?.soundTimersState?.().then(setSoundTimers).catch(() => undefined);
  }, [view]);

  useEffect(() => {
    if (!settings) return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => applyDocumentTheme(settings.appearance, media.matches, document.documentElement);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [settings]);

  useEffect(() => {
    if (!settings) return;
    const legacy = eventsPaneFromView(view);
    if (legacy) {
      setEventsFilter(legacy);
      setView("events");
      return;
    }
    // Speech and Ask are tabs of Voice now. A view name from before that opens Voice on that tab.
    const tab = voiceTabFromView(view);
    if (tab) {
      setView("voice");
      const base = nav ?? settings.nav;
      const remembered = rememberOnStream(base, "voice", tab);
      // The same save `keepNav` makes, written out here: the lint rule that guards refs
      // misreads an effect that calls a function touching one, so the effect does it itself.
      if (remembered && remembered !== base) {
        navRef.current = remembered;
        setNav(remembered);
        setSettings((current) => (current ? { ...current, nav: remembered } : current));
        void api()?.updateSettings({ nav: remembered }).catch(() => undefined);
      }
      return;
    }
    const next = resolveDeskView(view, settings.platforms);
    if (next !== view) setView(next);
  }, [view, settings, nav]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4200);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (event.key === "Escape" && view !== "desk" && !login) allowAskLeave(() => setView("desk"));
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, login]);

  useEffect(() => {
    const bridge = api();
    if (!bridge?.onConfirmClose || !bridge.answerClose) return;
    return bridge.onConfirmClose(() => {
      allowAskLeave(
        () => bridge.answerClose("close"),
        () => bridge.answerClose("stay"),
      );
    });
  }, [ready]);

  const searchCategories = useCallback((query: string, platform?: "twitch" | "kick") => {
    const bridge = api();
    if (!bridge) return Promise.reject(new Error(`${brand.displayName} is still starting.`));
    return bridge.searchCategories(query, platform);
  }, []);

  useEffect(() => {
    const bridge = api();
    if (!ready || view !== "dashboard" || !bridge) return;
    const kickOnNow = platformKey.split(",").includes("kick");
    let cancel = false;
    void bridge.youtubeDeskState().then((desk) => {
      if (!cancel) setYoutubeDesk(desk);
    }).catch(() => undefined);
    void bridge.kickDeskState().then((desk) => {
      if (!cancel) setKickDesk(desk);
    }).catch(() => undefined);
    if (kickOnNow) {
      void bridge.kickStream().then((row) => {
        if (!cancel) setKickPreview(row);
      }).catch(() => undefined);
    } else {
      setKickPreview(null);
    }
    return () => {
      cancel = true;
    };
  }, [ready, view, platformKey, youtubeAccountId]);

  /**
   * The one settings-save sequence the desk's savers share: apply the
   * slice optimistically, save, adopt the full Settings main returns —
   * unless a newer save (of any slice) has started since, in which case
   * this save's snapshot is stale and is dropped. On failure, restore
   * the slice's previous value when the saver has one, and toast.
   */
  async function saveSettingsSlice(input: {
    patch: SettingsPatch;
    apply: (current: Settings) => Settings;
    restore?: (current: Settings) => Settings;
    errorText: string;
  }): Promise<void> {
    const seq = ++settingsSaveSeq.current;
    setSettings((current) => (current ? input.apply(current) : current));
    try {
      const saved = await api()!.updateSettings(input.patch);
      if (seq !== settingsSaveSeq.current) return;
      setSettings(saved);
    } catch (err) {
      if (seq !== settingsSaveSeq.current) return;
      if (input.restore) setSettings((current) => (current ? input.restore!(current) : current));
      setToast({ tone: "error", text: err instanceof Error ? err.message : input.errorText });
    }
  }

  async function saveDashboardLayout(next: DashboardLayoutSettings): Promise<void> {
    if (!settings) return;
    const previous = settings.dashboardLayout;
    await saveSettingsSlice({
      patch: { dashboardLayout: next },
      apply: (current) => ({ ...current, dashboardLayout: next }),
      restore: (current) => ({ ...current, dashboardLayout: previous }),
      errorText: "Could not save the dashboard layout.",
    });
  }

  async function saveSendTargets(next: SendTargets): Promise<void> {
    await saveSettingsSlice({
      patch: { sendTargets: next },
      apply: (current) => ({ ...current, sendTargets: next }),
      errorText: "Could not save where chat is sent.",
    });
  }

  /** Dismissing the keyed-URL migration notice is permanent (SA-4). */
  function dismissOverlayNotice(): void {
    const next = { dismissed: true };
    void saveSettingsSlice({
      patch: { overlayNotice: next },
      apply: (current) => ({ ...current, overlayNotice: next }),
      errorText: "Could not save the overlay notice.",
    });
  }

  /**
   * A Highlights control saves the field it changed (`HighlightsPatch`), not
   * the whole block. The patch names only that field, so a save built before
   * another one landed cannot carry that field's older value back and undo
   * it (#455); the store merges whatever fields arrive.
   */
  async function saveHighlightsSettings(patch: HighlightsPatch): Promise<void> {
    const previous = settings?.highlights;
    await saveSettingsSlice({
      patch: { highlights: patch },
      apply: (current) => ({ ...current, highlights: { ...current.highlights, ...patch } }),
      restore: previous ? (current) => ({ ...current, highlights: previous }) : undefined,
      errorText: "Could not save the highlights settings.",
    });
  }

  async function promptPlatformLogins(previous: PlatformSelection, next: PlatformSelection, confirm: boolean, twitchClientId: string): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    const needs = platformsNeedingLogin({
      previous,
      next,
      confirm,
      twitchLoggedIn: auth?.loggedIn === true,
      youtubeLoggedIn: Boolean(status?.youtube.sendAccount),
    });
    if (needs.includes("twitch") && twitchClientId.trim()) void loginFlow();
    if (!needs.includes("youtube")) return;
    try {
      const desk = await bridge.youtubeDeskState();
      if (!desk.connected) await bridge.youtubeConnect();
    } catch (err) {
      const message = err instanceof Error ? err.message : "YouTube login did not start.";
      setToast({ tone: "error", text: message });
    }
  }

  /** Remembers an On stream page in the desk and in the file. */
  function keepNav(remembered: DeskNav): void {
    navRef.current = remembered;
    setNav(remembered);
    setSettings((current) => (current ? { ...current, nav: remembered } : current));
    void api()?.updateSettings({ nav: remembered }).catch(() => undefined);
  }

  /**
   * `preselect` is a jump to one group of Alerts & sounds. Opening the page
   * any other way shows every group, whatever chip was chosen last; a click on
   * its own tab while it is already open keeps the chip in use.
   * `tab` is the tab of Voice to show. Without one, Voice opens the tab that
   * was left.
   */
  function showView(next: DeskView, preselect?: EventsFilter, tab?: VoiceTab): void {
    setView(next);
    if (next === "events" && (preselect !== undefined || view !== "events")) setEventsFilter(preselect ?? "all");
    if (!settings) return;
    const base = navRef.current ?? settings.nav;
    const remembered = rememberOnStream(base, next, next === "voice" ? tab : undefined);
    if (!remembered || remembered === base) return;
    keepNav(remembered);
  }

  function openView(next: DeskView, preselect?: EventsFilter): void {
    if (next === view) {
      showView(next, preselect);
      return;
    }
    allowAskLeave(() => showView(next, preselect));
  }

  /** Opens Voice on a tab, from a link anywhere in the desk. A dirty Ask sheet is asked about first. */
  function openVoice(tab?: VoiceTab): void {
    allowAskLeave(() => showView("voice", undefined, tab));
  }

  /**
   * Switches tabs inside Voice. The Voice page has already asked a dirty Ask
   * sheet, since the sheet is on the tab that is being left.
   */
  function selectVoiceTab(tab: VoiceTab): void {
    showView("voice", undefined, tab);
  }

  function openSettingsField(section: SettingsFocus["section"], elementId: string): void {
    allowAskLeave(() => {
      setSettingsFocus({ section, elementId, token: Date.now() });
      setView("settings");
    });
  }

  function openOverlay(focus: OverlayFocus): void {
    setOverlayFocus(focus);
    openView("chat");
  }

  function noteYoutubeConnectError(err: unknown): void {
    const message = err instanceof Error ? err.message : "YouTube login did not start.";
    setToast({ tone: "error", text: message });
    if (/Google client ID/i.test(message)) openSettingsField("platforms", "settings-google-client-id");
  }

  /** Every connect flow uses the same fallback when the host has no browser to open. */
  async function openExternal(url: string): Promise<void> {
    const bridge = api();
    if (!bridge) {
      setOpenFallback(url);
      return;
    }
    const failed = await openExternalOrFallback((target) => bridge.openExternal(target), url);
    if (failed) setOpenFallback(failed);
  }

  /**
   * A reconnect replaces this channel's own waiting login, so closing the
   * Google page no longer dead-ends. A login for the bot or members purpose
   * belongs to another button and is left alone.
   */
  async function reconnectYoutube(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      const desk = await beginOrRecoverLogin({
        pending: youtubeLoginPending(youtubeDesk, "desk"),
        cancel: () => bridge.youtubeCancel(),
        begin: () => bridge.youtubeConnect(),
      });
      setYoutubeDesk(desk);
      if (desk.login?.verificationUri) await openExternal(desk.login.verificationUri);
    } catch (err) {
      noteYoutubeConnectError(err);
    }
  }

  /** Kick has one login, so a waiting one is always this button's to replace. */
  async function connectKick(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      const desk = await beginOrRecoverLogin({
        pending: kickDesk?.loginWaiting === true,
        cancel: () => bridge.kickCancel(),
        begin: () => bridge.kickConnect(),
      });
      setKickDesk(desk);
      setKickPreview(await bridge.kickStream());
    } catch (err) {
      setToast({ tone: "error", text: err instanceof Error ? err.message : "Kick login did not start." });
    }
  }

  async function allowOptionalCount(which: "twitch" | "youtube"): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      const url = await bridge.allowOptionalCount(which);
      if (url) await openExternal(url);
    } catch (err) {
      setToast({ tone: "error", text: err instanceof Error ? err.message : "That permission did not start." });
    }
  }

  async function loginFlow(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      const next = await bridge.startLogin();
      setAuth(next);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Login failed.";
      if (!/cancelled/i.test(message)) setToast({ tone: "error", text: message });
    }
  }

  if (bridgeError) {
    return (
      <main className="boot">
        <h1>{brand.displayName} could not open its window bridge.</h1>
        <p>Quit and start {brand.displayName} again. If it keeps happening, check the log in the config folder.</p>
      </main>
    );
  }

  if (!ready || !status || !auth || !settings) {
    return (
      <main className="boot">
        <Wordmark className="boot-logo" alt="" />
        <p>Starting {brand.displayName}…</p>
      </main>
    );
  }

  const shownView = resolveDeskView(view, settings.platforms);

  /** Jump to one group of Alerts & sounds: what the dashboard, the overlay, Speech, and the Bot panel link to. */
  function openEvents(filter: EventsFilter): void {
    openView("events", filter);
  }

  /**
   * Stream info is a panel on the dashboard. A jump to it from anywhere in the
   * desk opens the dashboard and asks it to put the panel in view.
   */
  function openStreamInfo(): void {
    openView("dashboard");
    setFocusStreamInfo(true);
  }

  /**
   * Polls is a panel on the dashboard. A jump to it from anywhere in the desk
   * opens the dashboard and asks it to put the panel in view.
   */
  function openPolls(): void {
    openView("dashboard");
    setFocusQuickPoll(true);
  }

  /**
   * Bot is one page. A link that still names one of its old panes lands on the
   * part of the page that pane held: `botAnchorFrom` says which section, the
   * page scrolls there and hands the anchor back (`clearBotAnchor`), and the
   * next link fires again.
   */
  function openBot(pane: BotPane, anchor?: string): void {
    allowAskLeave(() => {
      setBotAnchor(botAnchorFrom(pane, anchor));
      setView("bot");
    });
  }

  /**
   * Safety is a rail on the Chat view. A jump to it from anywhere in the desk
   * (a blocked-words link on Speech or Ask, the dashboard's mod attention
   * panel, Bot's pointer) opens the Chat view with the rail open, and asks
   * the rail to put the named section in view.
   */
  function openSafety(section?: SafetySection): void {
    allowAskLeave(() => {
      setView("desk");
      setSafetyOpen(true);
      setSafetyFocus(section ?? null);
    });
  }

  /** A jump to Who can use !tts. It is on the Speech tab of Voice. */
  function openSpeechAudience(): void {
    setSpeechAudience((current) => current + 1);
    openVoice("speech");
  }
  const twitchOn = isPlatformEnabled(settings.platforms, "twitch");
  const youtubeOn = isPlatformEnabled(settings.platforms, "youtube");
  const kickOn = isPlatformEnabled(settings.platforms, "kick");
  const shownChannel = twitchOn ? settings.twitchChannel || auth.login || "" : "";
  const channelLabel = shownChannel ? `#${shownChannel}` : youtubeOn && settings.youtubeChannelId ? "YouTube" : "Not signed in";
  const youtubeTitle = status.youtube.title ? ` · ${status.youtube.title}` : "";
  const enabledIds = settings.platforms.enabled;

  const offerFor = (message: ChatMessage) =>
    moderationOffer(message, {
      twitch: {
        loggedIn: auth.loggedIn,
        scopes: auth.scopes,
        login: auth.login,
        userId: auth.userId,
        channelLogin: shownChannel,
        broadcasterId: auth.login && shownChannel && auth.login.toLowerCase() === shownChannel.toLowerCase() ? auth.userId : null,
      },
      youtube: {
        canModerate: status.youtube.canSend === true,
        live: status.youtube.state === "live" || Boolean(status.youtube.videoId),
        channelId: settings.youtubeChannelId.trim(),
        accountChannelId: status.youtube.accountChannelId ?? null,
      },
    });

  const handleModerate = async (message: ChatMessage, command: { action: DeskModerationAction; seconds?: number; reason?: string }): Promise<void> => {
    await api()!.moderate({ ...command, messageId: message.id });
  };

  const pinControls = twitchOn && shownChannel && status.twitch.state === "connected"
    ? {
        state: twitchPin,
        onPin: async (message: ChatMessage, durationSeconds: number | null): Promise<void> => {
          const next = await api()!.pinTwitchMessage(message.id, durationSeconds);
          setTwitchPin(next);
          if (!next.canManage && next.reconnect) setToast({ tone: "error", text: next.reconnect });
        },
        onUnpin: async (): Promise<void> => {
          const next = await api()!.unpinTwitchMessage();
          setTwitchPin(next);
          if (!next.canManage && next.reconnect) setToast({ tone: "error", text: next.reconnect });
        },
      }
    : undefined;

  const youtubeStreamCtx = {
    loggedIn: youtubeDesk?.connected === true && !status.youtube.reconnectMessage,
    scopes: youtubeDesk?.scopes ?? [],
    title: status.youtube.title ?? "",
    videoId: status.youtube.videoId,
    channelId: status.youtube.accountChannelId || youtubeDesk?.channelId || settings.youtubeChannelId,
    reconnectMessage: status.youtube.reconnectMessage || youtubeDesk?.reconnect?.message || null,
  };
  const kickStreamCtx = {
    loggedIn: kickDesk?.loggedIn === true,
    scopes: kickDesk?.scopes ?? [],
    title: kickPreview?.title ?? "",
    categoryId: kickPreview?.categoryId ?? "",
    categoryName: kickPreview?.categoryName ?? "",
  };

  async function startPoll(draft: PollDraft): Promise<void> {
    setPolls(await api()!.pollsStart(draft));
  }

  async function endPoll(): Promise<void> {
    setPolls(await api()!.pollsEnd());
  }

  async function cancelPoll(): Promise<void> {
    setPolls(await api()!.pollsCancel());
  }

  async function announcePoll(on: boolean): Promise<void> {
    setPolls(await api()!.pollsAnnounce(on));
  }

  async function showPollGraph(on: boolean): Promise<void> {
    setPolls(await api()!.pollsShowGraph(on));
  }

  async function rerunPoll(id: string): Promise<void> {
    setPolls(await api()!.pollsRerun(id));
  }

  function toggleActions(enabled: boolean): void {
    void api()
      ?.actionsSetEnabled(enabled)
      .then(setActions)
      .catch((err: unknown) => {
        setToast({ tone: "error", text: plainIpcError(err, "Could not change actions.") });
      });
  }

  async function saveStreamInfo(request: StreamEditRequest): Promise<StreamEditResult> {
    const result = await api()!.updateStreams(request);
    if (result.stream) setStream(result.stream);
    if (result.results.some((row) => row.platform === "kick" && row.ok)) {
      setKickPreview(await api()!.kickStream());
    }
    return result;
  }

  const composer = (
    <Composer
      channel={shownChannel}
      targets={settings.sendTargets}
      shown={{ twitch: twitchOn, youtube: youtubeOn, kick: kickOn }}
      onTargets={(next) => void saveSendTargets(next)}
      twitch={twitchLink(status.twitch, auth.loggedIn)}
      youtube={youtubeLink(status.youtube)}
      kick={kickLink(status.kick, Boolean(status.kick.account))}
      canSendYoutube={status.youtube.canSend === true}
      youtubeAccount={status.youtube.sendAccount ?? null}
      sendHint={status.youtube.sendHint}
      sendGap={status.youtube.sendGap ?? null}
      onOpenSettings={() => openSettingsField("platforms", "settings-youtube-channel")}
      onOpenGoogleClient={() => openSettingsField("platforms", "settings-google-client-id")}
      onSend={(text, destinations) => api()!.sendChat(text, destinations)}
      loadMentions={(query) => api()!.mentions(query)}
    />
  );

  const fileNotice = (
    <FileNotice notices={fileNotices} onHide={() => setFileNotices([])} />
  );

  if (!settings.platforms.confirmed) {
    return (
      <>
        {fileNotice}
        <FirstRunPlatforms
        initial={settings.platforms}
        twitchClientId={settings.twitchClientId}
        busy={false}
        error={setupError}
        onContinue={(draft, how) => {
          if (how === "skip") setFocusSetupStep(true);
          setSetupError(null);
          const next = confirmPlatformSelection(draft);
          void api()!.updateSettings({ platforms: next }).then((saved) => {
            setSettings(saved);
            void promptPlatformLogins(settings.platforms, saved.platforms, true, saved.twitchClientId);
          }).catch((err: unknown) => {
            setSetupError(plainIpcError(err, "Could not save that choice."));
          });
        }}
        onSaveTwitch={(draft, clientId) => {
          setSetupError(null);
          const next = confirmPlatformSelection(draft);
          void api()!.updateSettings({ platforms: next, twitchClientId: clientId }).then((saved) => {
            setSettings(saved);
            void promptPlatformLogins(settings.platforms, saved.platforms, true, saved.twitchClientId);
          }).catch((err: unknown) => {
            setSetupError(plainIpcError(err, "Could not save that choice."));
          });
        }}
      />
      </>
    );
  }

  return (
    <DeskProvider value={{ settings, auth, status }}>
    <div className="shell">
      {fileNotice}
      <header className="topbar">
        <DeskTabs
          view={shownView}
          platforms={settings.platforms}
          nav={nav ?? settings.nav}
          onOpen={openView}
          leading={(
            <>
              <div className="brand">
                <BrandMark />
                <div className="brand-copy">
                  <strong className="brand-name">{brandTitle(brand.displayName)}</strong>
                  <span title={channelLabel}>{channelLabel}</span>
                </div>
              </div>
              <div className="pills">
                {twitchOn ? (
                  <StatusPill
                    label="Twitch"
                    state={status.twitch.state}
                    detail={status.twitch.detail}
                    viewers={status.twitch.viewers}
                    channel={shownChannel ? `#${shownChannel}` : ""}
                  />
                ) : null}
                {youtubeOn ? (
                  <StatusPill label="YouTube" state={status.youtube.state} detail={`${status.youtube.detail}${youtubeTitle}`} viewers={status.youtube.viewers} />
                ) : null}
                {kickOn ? <StatusPill label="Kick" state={status.kick.state} detail={status.kick.detail} viewers={status.kick.viewers} /> : null}
              </div>
            </>
          )}
          before={allows(api()?.capabilities, "alwaysOnTop") ? (
            <button
              type="button"
              className={settings.alwaysOnTop ? "icon-button on" : "icon-button"}
              aria-pressed={settings.alwaysOnTop}
              title={`Keep ${brand.displayName} above other windows`}
              onClick={() => {
                const next = !settings.alwaysOnTop;
                setSettings({ ...settings, alwaysOnTop: next });
                void api()?.setAlwaysOnTop(next);
              }}
            >
              <PinIcon />
              <span className="sr">Always on top</span>
            </button>
          ) : null}
          after={(
            <button
              type="button"
              className={shownView === "settings" ? "icon-button on" : "icon-button"}
              aria-pressed={shownView === "settings"}
              title="Settings"
              onClick={() => {
                allowAskLeave(() => {
                  if (shownView === "settings") {
                    setView("desk");
                    return;
                  }
                  setSettingsFocus(null);
                  setView("settings");
                });
              }}
            >
              <GearIcon />
              <span className="sr">Settings</span>
            </button>
          )}
        />
      </header>

      {youtubeOn && status.youtube.reconnectMessage ? (
        <div className="banner" data-testid="youtube-reconnect">
          <p>{status.youtube.reconnectMessage}</p>
          <button type="button" onClick={() => void reconnectYoutube()}>
            Reconnect
          </button>
        </div>
      ) : null}

      {openFallback ? (
        <div className="banner" data-testid="app-open-external-fallback">
          <p>
            A browser could not be opened. Copy this address into one: <code>{openFallback}</code>
          </p>
          <button type="button" onClick={() => setOpenFallback(null)}>
            Dismiss
          </button>
        </div>
      ) : null}

      {banner && twitchOn && !auth.clientIdSet && shownView === "desk" && (
        <div className="banner">
          <p>{chatSetupBanner(settings.twitchChannel)}</p>
          <button type="button" onClick={() => setBanner(false)}>
            Hide
          </button>
        </div>
      )}

      {overlayNoticeVisible(settings) ? (
        <OverlayKeyNotice
          onOpenSettings={() => openSettingsField("integrations", "settings-overlay-key")}
          onDismiss={dismissOverlayNotice}
        />
      ) : null}

      {shownView === "highlights" ? (
        <HighlightsView highlights={settings.highlights} onSaveHighlights={saveHighlightsSettings} />
      ) : shownView === "chat" ? (
        <ChatOverlayView
          file={chatOverlay}
          messages={messages}
          enabledIds={enabledIds}
          overlayUrl={status.overlay.urls.chat}
          onFile={setChatOverlay}
          twitchScopes={auth.scopes}
          youtubeScopes={youtubeDesk?.scopes ?? []}
          countNotices={countNotices}
          onAllowCount={(which) => void allowOptionalCount(which)}
          chatVolume={settings.chatAlert?.volume ?? 0.7}
          alertVolume={redeems?.alertVolume ?? 1}
          onChatVolume={(volume) => {
            const chatAlert = { ...(settings.chatAlert ?? { enabled: false, volume, cooldownMs: 2000, notices: false, soundPath: "", outputDeviceId: "" }), volume };
            setSettings({ ...settings, chatAlert });
            void api()?.updateSettings({ chatAlert });
          }}
          onOpenObsSettings={() => openSettingsField("platforms", "settings-obs-host")}
          authorIdentity={overlayAuthorIdentity({
            twitchUserId: auth.userId,
            youtubeChannelId: settings.youtubeChannelId,
            youtubeAccountChannelId: status.youtube.accountChannelId || youtubeDesk?.channelId,
          })}
          focus={overlayFocus}
          onOpenAlerts={() => openEvents("alerts")}
          overlayListening={status.overlay.listening}
          onOverlayPort={async (port) => {
            const saved = await api()!.updateSettings({ overlayPort: port });
            setSettings(saved);
          }}
        />
      ) : shownView === "voice" ? (
        <VoiceView
          tab={(nav ?? settings.nav)?.voiceTab ?? "speech"}
          onTab={selectVoiceTab}
          enabledIds={enabledIds}
          onOpenOverlay={openOverlay}
          onOpenEvents={() => openEvents("alerts")}
          onOpenSafety={() => openSafety("filters")}
          audienceToken={speechAudience}
        />
      ) : shownView === "bot" ? (
        <BotView
          enabledIds={enabledIds}
          anchor={botAnchor}
          onAnchorHandled={clearBotAnchor}
          onPane={openBot}
          onOpenOverlay={openOverlay}
          onOpenEvents={openEvents}
          onOpenSpeech={openSpeechAudience}
          onOpenAsk={() => openVoice("ask")}
          onOpenSafety={() => openSafety()}
        />
      ) : shownView === "events" ? (
        <EventsView
          filter={eventsFilter}
          twitchOn={twitchOn}
          actionsEnabled={actions?.enabled === true}
          actionsPaused={actions?.paused === true && actions.enabled !== true}
          onFilter={setEventsFilter}
          onActions={toggleActions}
          alerts={eventAlerts}
          missingScopes={auth.missingScopes}
          onAlerts={setEventAlerts}
          redeems={redeems}
          onLogin={() => void loginFlow()}
          actions={actions}
          onActionsChange={setActions}
          overlayCount={redeems?.overlayCount ?? 0}
          overlayUrl={redeems?.overlayUrl || status.overlay.urls.alerts}
          soundTimers={soundTimers}
          onSoundTimers={setSoundTimers}
          onOpenOverlay={openOverlay}
        />
      ) : shownView === "settings" ? (
        <SettingsView
          version={version}
          onSave={async (patch) => {
            const previous = settings.platforms;
            const next = await api()!.updateSettings(patch);
            setSettings(next);
            if (patch.platforms) void promptPlatformLogins(previous, next.platforms, false, next.twitchClientId);
          }}
          onLogin={() => void loginFlow()}
          onLogout={() => {
            void api()?.logout().then(setAuth);
          }}
          onOpenConsole={() => void api()?.openExternal("https://dev.twitch.tv/console/apps")}
          youtubeDesk={youtubeDesk}
          kickDesk={kickDesk}
          onYoutubeDeskChange={setYoutubeDesk}
          onKickDeskChange={setKickDesk}
          updateScreen={updateScreen}
          onUpdateAction={(action, on) => {
            const bridge = api();
            if (!bridge) return;
            const run =
              action === "check"
                ? bridge.updateCheck()
                : action === "download"
                  ? bridge.updateDownload()
                  : action === "restart"
                    ? bridge.updateRestart()
                    : bridge.setUpdateCheck(on === true);
            void run.then(setUpdateScreen).catch((err: unknown) => {
              setToast({ tone: "error", text: plainIpcError(err, "That update step did not finish.") });
            });
          }}
          onOpenRelease={(url) => {
            void api()?.openExternal(url);
          }}
          youtubeScopes={youtubeDesk?.scopes ?? []}
          cipherAvailable={cipherAvailable}
          countNotices={countNotices}
          onAllowCount={(which) => void allowOptionalCount(which)}
          focusTarget={settingsFocus}
          onOpenOverlay={openOverlay}
        />
      ) : shownView === "dashboard" ? (
        <DashboardView
          messages={messages}
          enabledIds={enabledIds}
          offerFor={offerFor}
          onModerate={handleModerate}
          pin={pinControls}
          composer={composer}
          status={status}
          auth={auth}
          eventAlerts={eventAlerts}
          stream={stream}
          youtube={youtubeStreamCtx}
          kick={kickStreamCtx}
          onSaveStream={saveStreamInfo}
          onSearchCategories={searchCategories}
          chatChannel={shownChannel}
          onStreamLogin={() => void loginFlow()}
          onStreamOpenSettings={() => openSettingsField("platforms", "settings-client-id")}
          onOpenExternal={(url) => void api()?.openExternal(url)}
          onYoutubeLogin={() => void reconnectYoutube()}
          onKickLogin={() => void connectKick()}
          onOpenStreamInfo={openStreamInfo}
          focusStreamInfo={focusStreamInfo}
          onStreamInfoFocusHandled={clearStreamInfoFocus}
          onOpenPolls={openPolls}
          focusQuickPoll={focusQuickPoll}
          onQuickPollFocusHandled={clearQuickPollFocus}
          onOpenOverlay={openOverlay}
          actions={actions}
          onToggleActions={toggleActions}
          onAlertsChange={setEventAlerts}
          onOpenView={openView}
          focusSetupStep={focusSetupStep}
          onSetupFocusHandled={clearSetupFocus}
          layout={settings.dashboardLayout}
          onLayoutChange={(next) => void saveDashboardLayout(next)}
          modLog={{
            actions: modLog,
            enabled: settings.feed.modLog,
            enabledIds,
            twitchMissingReadScopes: twitchOn && twitchLoginMissesReadScopes(auth),
            youtubeConnected: youtubeOn && youtubeModLogConnected(status.youtube.state),
          }}
          onOpenModLog={() => openSafety("mod-log")}
          unbanCount={unbanRequests.length}
          obsHealth={obsHealth}
          hypeTrain={hypeTrain}
          polls={polls}
          onPollStart={startPoll}
          onPollEnd={endPoll}
          onPollCancel={cancelPoll}
          onPollAnnounce={announcePoll}
          onPollShowGraph={showPollGraph}
          onPollRerun={rerunPoll}
        />
      ) : (
        <div className={safetyOpen ? "workspace with-safety" : "workspace"}>
          <section className="chat-column">
            <ChatFeed messages={messages} enabledIds={enabledIds} offerFor={offerFor} onModerate={handleModerate} pin={pinControls} />
            <div className="safety-toggle">
              <button
                type="button"
                className={safetyOpen ? "text-button on" : "text-button"}
                data-testid="safety-toggle"
                onClick={() => {
                  // Closing takes the rail's panels away. Leaving Bot → Moderation used to ask before
                  // dropping an unsaved Chat settings edit, so the toggle asks the same way.
                  if (safetyOpen) allowAskLeave(() => setSafetyOpen(false));
                  else setSafetyOpen(true);
                }}
              >
                {safetyOpen ? "Hide Safety" : "Safety"}
              </button>
              <span>Private to {brand.displayName}. Never posted to chat.</span>
            </div>
            {composer}
          </section>
          {safetyOpen ? (
            <SafetyRail
              enabledIds={enabledIds}
              modLog={{
                actions: modLog,
                enabled: settings.feed.modLog,
                enabledIds,
                twitchMissingReadScopes: twitchOn && twitchLoginMissesReadScopes(auth),
                youtubeConnected: youtubeOn && youtubeModLogConnected(status.youtube.state),
              }}
              unbanQueue={{
                requests: unbanRequests,
                canResolve: twitchOn && canManageUnbanRequests(auth.scopes),
              }}
              modSettings={{
                settings: chatSettings,
                shield: shieldMode,
                canManageSettings: twitchOn && canManageChatSettings(auth.scopes),
                canManageShield: twitchOn && canManageShieldMode(auth.scopes),
              }}
              blockedTerms={{
                terms: blockedTerms,
                canManage: twitchOn && canManageBlockedTerms(auth.scopes),
              }}
              focus={safetyFocus}
              onFocusHandled={clearSafetyFocus}
            />
          ) : null}
        </div>
      )}

      {toast && <div className={`toast ${toast.tone}`}>{toast.text}</div>}
      {login && twitchOn && (
        <LoginDialog
          login={login}
          onOpen={() => api()!.openExternal(login.verificationUri)}
          onCancel={() => void api()?.cancelLogin()}
        />
      )}
    </div>
    </DeskProvider>
  );
}

async function playLocalWav(wavBase64: string, deviceId: string): Promise<void> {
  if (!deviceId) return;
  const bytes = Uint8Array.from(atob(wavBase64), (char) => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
  const audio = new Audio(url);
  const withSink = audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
  if (withSink.setSinkId) {
    try {
      await withSink.setSinkId(deviceId);
    } catch {
      // The overlay still plays the line when this device cannot be opened.
    }
  }
  audio.onended = () => URL.revokeObjectURL(url);
  await audio.play().catch(() => URL.revokeObjectURL(url));
}

