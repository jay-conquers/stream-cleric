import { api } from "../api";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { BotSnapshot, SettingsPatch } from "../../shared/api";
import type { ObsConnectionPublic } from "../../shared/obs-connection";
import type { YoutubeDeskState } from "../../shared/youtube/desk-state";
import { youtubeScopesCanUpload } from "../../shared/platform/youtube-scope";
import { brand } from "../../shared/brand";
import type { FeedToggles, NoticeKind } from "../../shared/feed-toggles";
import { defaultChatAlert, type ChatAlertSettings } from "../../shared/chat-alert";
import { isPlatformEnabled, enableKick, requestPlatformToggle } from "../../shared/platform/selection";
import type { KickDeskState } from "../../shared/kick/desk-state";
import { beginOrRecoverLogin, youtubeLoginPending } from "../../shared/login-recovery";
import { KickRelayDialog } from "./KickRelayNotice";
import { useDesk } from "./DeskContext";
import { countEditorNote, uploadsPromptNote } from "./OptionalCountPrompt";
import { SETTINGS_SECTIONS, settingsErrorField, settingsFormDirty, settingsFormPatch, type SettingsFocus, type SettingsFormDraft, type SettingsSectionId } from "../settings-form";
import { plainIpcError } from "../../shared/ipc-error";
import {
  TWITCH_SUBS_SCOPE,
  YOUTUBE_MEMBERS_SCOPE,
  defaultOptionalNotices,
  scopeGranted,
  type OptionalCountNotices,
} from "../../shared/optional-counts";
import type { OverlayFocus } from "./OverlayJump";
import { applyDocumentTheme } from "../appearance";
import type { Appearance } from "../../shared/appearance";
import type { UpdateScreen } from "../../shared/app-update";
import type { AuthState, ConnectionStatus, Settings } from "../../shared/types";
import { SettingsProvider, type SettingsViewModel } from "./settings/settings-context";
import { AccountsSection } from "./settings/AccountsSection";
import { AppSection } from "./settings/AppSection";
import { ChatSection } from "./settings/ChatSection";
import { HighlightsSection } from "./settings/HighlightsSection";
import { HostingSection } from "./settings/HostingSection";
import { IntegrationsSection } from "./settings/IntegrationsSection";
import { SupportSection } from "./settings/SupportSection";


export function SettingsView({
  settings: settingsProp,
  auth: authProp,
  status: statusProp,
  version,
  onSave,
  onLogin,
  onLogout,
  onOpenConsole,
  updateScreen = null,
  onUpdateAction,
  onOpenRelease,
  youtubeScopes = [],
  youtubeDesk = null,
  kickDesk = null,
  onYoutubeDeskChange,
  onKickDeskChange,
  cipherAvailable = true,
  countNotices = defaultOptionalNotices(),
  onAllowCount,
  focusTarget = null,
  onOpenOverlay,
}: {
  /** Settings/auth/status normally arrive through DeskContext (see DeskContext.tsx); props remain for direct renders and win when both are present. */
  settings?: Settings;
  auth?: AuthState;
  status?: ConnectionStatus;
  version: string;
  onSave: (patch: SettingsPatch) => Promise<void>;
  onLogin: () => void;
  onLogout: () => void;
  onOpenConsole: () => void;
  updateScreen?: UpdateScreen | null;
  onUpdateAction?: (action: "check" | "download" | "restart" | "auto", on?: boolean) => void;
  onOpenRelease?: (url: string) => void;
  youtubeScopes?: readonly string[];
  /** Desk state lives in App and is passed down; Settings no longer fetches its own copies. */
  youtubeDesk?: YoutubeDeskState | null;
  kickDesk?: KickDeskState | null;
  onYoutubeDeskChange?: (desk: YoutubeDeskState) => void;
  onKickDeskChange?: (desk: KickDeskState) => void;
  cipherAvailable?: boolean;
  countNotices?: OptionalCountNotices;
  onAllowCount?: (which: "twitch" | "youtube") => void;
  focusTarget?: SettingsFocus | null;
  onOpenOverlay?: (focus: OverlayFocus) => void;
}) {
  const desk = useDesk();
  const settings = (settingsProp ?? desk?.settings) as Settings;
  const auth = (authProp ?? desk?.auth) as AuthState;
  const status = (statusProp ?? desk?.status) as ConnectionStatus;
  const [clientId, setClientId] = useState(settings.twitchClientId);
  const [channel, setChannel] = useState(settings.twitchChannel);
  const [youtube, setYoutube] = useState(settings.youtubeChannelId);
  const [kickUrl, setKickUrl] = useState(settings.kickRelayUrl);
  const [kickSecret, setKickSecret] = useState("");
  const [kickClientId, setKickClientId] = useState("");
  const [kickClientSecret, setKickClientSecret] = useState("");
  const [kickNotice, setKickNotice] = useState(false);
  const [port, setPort] = useState(String(settings.overlayPort));
  const [feed, setFeed] = useState<FeedToggles>(settings.feed);
  const [alert, setAlert] = useState<ChatAlertSettings>(settings.chatAlert ?? defaultChatAlert());
  const [error, setError] = useState<string | null>(null);
  // Connect failures render at the account card that owns the button, not in
  // the sidebar status block far from the click.
  const [twitchBotError, setTwitchBotError] = useState<string | null>(null);
  const [youtubeError, setYoutubeError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [botMode, setBotMode] = useState<"embedded" | "server">("embedded");
  const [botUrl, setBotUrl] = useState("");
  const [botToken, setBotToken] = useState("");
  const [botTokenSet, setBotTokenSet] = useState(false);
  const [botUrlSet, setBotUrlSet] = useState(false);
  const [botNote, setBotNote] = useState<string | null>(null);
  const [botSnap, setBotSnap] = useState<BotSnapshot | null>(null);
  const [obs, setObs] = useState<ObsConnectionPublic | null>(null);
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(focusTarget?.section ?? "platforms");
  const [seenFocus, setSeenFocus] = useState(focusTarget?.token ?? 0);
  // A focus asked for inside Settings ("Open the relay address", a connect error)
  // opens a folded credential the same way a deep link from App does.
  const [fieldFocus, setFieldFocus] = useState<SettingsFocus | null>(null);
  if (focusTarget && focusTarget.token !== seenFocus) {
    setSeenFocus(focusTarget.token);
    setActiveSection(focusTarget.section);
    // A new deep link from App supersedes it.
    setFieldFocus(null);
  }
  const rootRef = useRef<HTMLElement>(null);

  function focusField(section: SettingsSectionId, elementId: string): void {
    setActiveSection(section);
    setFieldFocus({ section, elementId, token: Date.now() });
    window.setTimeout(() => {
      const el = document.getElementById(elementId);
      el?.scrollIntoView({ block: "center" });
      if (el instanceof HTMLElement) el.focus();
    }, 0);
  }

  useEffect(() => {
    if (!focusTarget) return;
    const el = document.getElementById(focusTarget.elementId);
    el?.scrollIntoView({ block: "center" });
    if (el instanceof HTMLElement) el.focus();
  }, [focusTarget]);
  const draft: SettingsFormDraft = {
    twitchClientId: clientId,
    twitchChannel: channel,
    youtubeChannelId: youtube,
    kickRelayUrl: kickUrl,
    overlayPort: port,
    feed,
    chatAlert: alert,
  };
  const dirty = settingsFormDirty(settings, draft);
  const settingsRef = useRef(settings);
  const draftRef = useRef(draft);
  const feedRef = useRef(feed);
  const alertRef = useRef(alert);
  const saveQueue = useRef(Promise.resolve());
  settingsRef.current = settings;
  feedRef.current = feed;
  alertRef.current = alert;
  draftRef.current = draft;

  function fieldError(setting: string): string | null {
    return settingsErrorField(error) === setting ? error : null;
  }

  function noteSettingsError(err: unknown): void {
    const message = plainIpcError(err, "Could not save settings.");
    setError(message);
    const field = settingsErrorField(message);
    if (!field) return;
    window.requestAnimationFrame(() => {
      document.querySelector(`[data-setting="${field}"]`)?.scrollIntoView({ block: "center" });
    });
  }

  const alive = useRef(true);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  function scheduleSave(): void {
    saveQueue.current = saveQueue.current
      .then(async () => {
        const next = draftRef.current;
        if (!settingsFormDirty(settingsRef.current, next)) return;
        if (alive.current) {
          setBusy(true);
          setError(null);
          setSaved(false);
        }
        try {
          await onSaveRef.current(settingsFormPatch(next));
          if (alive.current) setSaved(true);
        } catch (err) {
          if (alive.current) noteSettingsError(err);
        } finally {
          if (alive.current) setBusy(false);
        }
      })
      .catch(() => undefined);
  }

  /** Window close cannot wait for a promise. Queue the write before unload returns. */
  function flushForClose(): void {
    const next = draftRef.current;
    if (!settingsFormDirty(settingsRef.current, next)) return;
    const patch = settingsFormPatch(next);
    const bridge = api();
    if (bridge) {
      try {
        bridge.flushSettings(patch);
        return;
      } catch {
        // The async save below still runs if the close is cancelled.
      }
    }
    scheduleSave();
  }

  function stageDraft(patch: Partial<SettingsFormDraft>): void {
    draftRef.current = { ...draftRef.current, ...patch };
    setSaved(false);
  }

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 2200);
    return () => window.clearTimeout(timer);
  }, [saved]);

  useEffect(() => {
    if (dirty) setSaved(false);
  }, [dirty]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onScroll = (): void => {
      const rootTop = root.getBoundingClientRect().top;
      let current: SettingsSectionId = SETTINGS_SECTIONS[0].id;
      for (const section of SETTINGS_SECTIONS) {
        const node = document.getElementById(`settings-section-${section.id}`);
        if (!node) continue;
        if (node.getBoundingClientRect().top - rootTop <= 96) current = section.id;
      }
      // Sections size to their content now, so a short final section may never
      // cross the 96px line before the page runs out of scroll. At the bottom,
      // the last section is what the reader is looking at.
      const atBottom = root.scrollTop + root.clientHeight >= root.scrollHeight - 2;
      if (atBottom && root.scrollHeight > root.clientHeight + 2) {
        current = SETTINGS_SECTIONS[SETTINGS_SECTIONS.length - 1].id;
      }
      setActiveSection((prev) => (prev === current ? prev : current));
    };
    onScroll();
    document.addEventListener("scroll", onScroll, { passive: true, capture: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, []);

  useEffect(() => {
    void api()?.botLink().then((link) => {
      setBotMode(link.mode);
      setBotUrl(link.serverUrl);
      setBotUrlSet(link.serverUrl.trim() !== "");
      setBotTokenSet(link.tokenSet);
    });
  }, []);

  useEffect(() => {
    let stop = false;
    const unsubscribe = api()?.onEvent((event) => {
      if (stop) return;
      if (event.type === "bot") setBotSnap(event.snapshot);
      else if (event.type === "youtube-desk") onYoutubeDeskChange?.(event.desk);
      else if (event.type === "obs-connection") setObs(event.obs);
    });
    void api()?.botState().then((next) => {
      if (!stop) setBotSnap(next);
    }).catch(() => undefined);
    void api()?.obsConnection().then((next) => {
      if (!stop) setObs(next);
    }).catch(() => undefined);
    return () => {
      stop = true;
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    alive.current = true;
    const onPointerDown = (event: PointerEvent): void => {
      const active = document.activeElement;
      const root = rootRef.current;
      if (!(active instanceof HTMLElement) || !root?.contains(active)) return;
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (active === target || active.contains(target)) return;
      if (target instanceof Element && target.contains(active)) return;
      scheduleSave();
    };
    const onClose = (): void => flushForClose();
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("beforeunload", onClose);
    return () => {
      alive.current = false;
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("beforeunload", onClose);
      scheduleSave();
    };
  }, []);

  async function saveBotConnection(): Promise<void> {
    setBusy(true);
    setError(null);
    setBotNote(null);
    try {
      const savedLink = await api()!.saveBotLink({
        mode: botMode,
        serverUrl: botUrl,
        adminToken: botToken.trim() || undefined,
      });
      setBotMode(savedLink.mode);
      setBotUrl(savedLink.serverUrl);
      setBotUrlSet(savedLink.serverUrl.trim() !== "");
      setBotToken("");
      setBotTokenSet(savedLink.tokenSet);
      setBotNote(
        savedLink.mode === "server"
          ? `${brand.displayName} is using the server bot. The local bot is stopped.`
          : `${brand.displayName} is running the bot on this computer again.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the bot connection.");
    } finally {
      setBusy(false);
    }
  }

  async function saveObs(patch: { host?: string; port?: number; password?: string; connect?: boolean; allowRemote?: boolean }): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setError(null);
    try {
      setObs(await bridge.saveObsConnection(patch));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the OBS connection.");
    }
  }

  async function connectTwitchBot(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setBusy(true);
    setTwitchBotError(null);
    try {
      setBotSnap(await bridge.botLogin());
    } catch (err) {
      setTwitchBotError(err instanceof Error ? err.message : "Bot login did not start.");
    } finally {
      setBusy(false);
    }
  }

  async function logoutTwitchBot(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setBusy(true);
    setError(null);
    try {
      setBotSnap(await bridge.botLogout());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not log out the bot.");
    } finally {
      setBusy(false);
    }
  }

  async function connectYoutubeChannel(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setBusy(true);
    setYoutubeError(null);
    try {
      onYoutubeDeskChange?.(await beginOrRecoverLogin({
        pending: youtubeLoginPending(youtubeDesk, "desk"),
        cancel: () => bridge.youtubeCancel(),
        begin: () => bridge.youtubeConnect(),
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : "YouTube login did not start.";
      setYoutubeError(message);
      if (/Google client ID/i.test(message)) focusField("platforms", "settings-google-client-id");
    } finally {
      setBusy(false);
    }
  }

  async function logoutYoutubeChannel(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setBusy(true);
    setError(null);
    try {
      onYoutubeDeskChange?.(await bridge.youtubeLogout());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not log out of YouTube.");
    } finally {
      setBusy(false);
    }
  }

  /**
   * The explicit allow-uploads action (#433). It starts the desk's existing
   * upload-purpose login and opens the browser, the same way the members
   * allow reaches its login. Nothing calls it except the prompt's button.
   */
  async function allowYoutubeUploads(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setBusy(true);
    setYoutubeError(null);
    try {
      const desk = await bridge.youtubeAllowUploads();
      onYoutubeDeskChange?.(desk);
      if (desk.login?.verificationUri) await bridge.openExternal(desk.login.verificationUri);
    } catch (err) {
      const message = err instanceof Error ? err.message : "YouTube upload permission did not start.";
      setYoutubeError(message);
      if (/Google client ID/i.test(message)) focusField("platforms", "settings-google-client-id");
    } finally {
      setBusy(false);
    }
  }

  async function connectYoutubeBot(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setBusy(true);
    setYoutubeError(null);
    const botPending = Boolean(botSnap?.youtubeLogin);
    const deskPending = youtubeLoginPending(youtubeDesk, "bot");
    try {
      setBotSnap(await beginOrRecoverLogin({
        pending: botPending || deskPending,
        cancel: async () => {
          // The embedded bot owns its own desk; a linked server bot signs the
          // desk in through loginForBot, so that waiting attempt is the desk's.
          if (deskPending) await bridge.youtubeCancel();
          if (botPending) await bridge.botYoutubeCancel();
        },
        begin: () => bridge.botYoutubeLogin(),
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : "YouTube bot login did not start.";
      setYoutubeError(message);
      if (/Google client ID/i.test(message)) focusField("platforms", "settings-google-client-id");
    } finally {
      setBusy(false);
    }
  }

  /** Kick has one login, so a waiting one is always this card's to replace. */
  async function connectKick(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setBusy(true);
    setError(null);
    try {
      onKickDeskChange?.(await beginOrRecoverLogin({
        pending: kickDesk?.loginWaiting === true,
        cancel: () => bridge.kickCancel(),
        begin: () => bridge.kickConnect(),
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kick login did not start.");
    } finally {
      setBusy(false);
    }
  }

  async function logoutYoutubeBot(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setBusy(true);
    setError(null);
    try {
      setBotSnap(await bridge.botYoutubeLogout());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not log out the YouTube bot.");
    } finally {
      setBusy(false);
    }
  }

  function setEmote(key: keyof FeedToggles["emotes"], checked: boolean): void {
    const next = { ...feedRef.current, emotes: { ...feedRef.current.emotes, [key]: checked } };
    feedRef.current = next;
    setFeed(next);
    draftRef.current = { ...draftRef.current, feed: next };
    scheduleSave();
  }

  function setNotice(key: NoticeKind, checked: boolean): void {
    const next = { ...feedRef.current, notices: { ...feedRef.current.notices, [key]: checked } };
    feedRef.current = next;
    setFeed(next);
    draftRef.current = { ...draftRef.current, feed: next };
    scheduleSave();
  }

  function stageAlert(patch: Partial<ChatAlertSettings>): void {
    const next = { ...alertRef.current, ...patch };
    alertRef.current = next;
    setAlert(next);
    draftRef.current = { ...draftRef.current, chatAlert: next };
    setSaved(false);
  }

  function updateAlert(patch: Partial<ChatAlertSettings>): void {
    stageAlert(patch);
    scheduleSave();
  }

  function prefersDark(): boolean {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  async function chooseAppearance(value: Appearance): Promise<void> {
    if (value === (settings.appearance ?? "dark")) return;
    applyDocumentTheme(value, prefersDark(), document.documentElement);
    setError(null);
    try {
      await onSave({ appearance: value });
    } catch (err) {
      applyDocumentTheme(settings.appearance ?? "dark", prefersDark(), document.documentElement);
      setError(err instanceof Error ? err.message : "Could not save the appearance.");
    }
  }

  const twitchOn = isPlatformEnabled(settings.platforms, "twitch");
  const youtubeOn = isPlatformEnabled(settings.platforms, "youtube");
  const kickOn = isPlatformEnabled(settings.platforms, "kick");
  const rumbleOn = isPlatformEnabled(settings.platforms, "rumble");

  async function changePlatform(id: string, on: boolean): Promise<void> {
    setError(null);
    setSaved(false);
    try {
      const result = requestPlatformToggle(settings.platforms, id, on);
      if (result.confirmKick) {
        setKickNotice(true);
        return;
      }
      await onSave({ platforms: result.next });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Choose at least one platform.");
    }
  }

  function scrollToSection(id: SettingsSectionId): void {
    const node = document.getElementById(`settings-section-${id}`);
    const scroller = rootRef.current;
    if (!node || !scroller) return;
    const top = node.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTo({ top, behavior: "auto" });
  }

  function showSection(id: SettingsSectionId): void {
    scheduleSave();
    setActiveSection(id);
    scrollToSection(id);
  }

  function onNavKeyDown(event: KeyboardEvent<HTMLElement>): void {
    const ids = SETTINGS_SECTIONS.map((section) => section.id);
    const current = document.activeElement?.id.replace("settings-nav-", "") ?? "";
    const index = ids.indexOf(current as (typeof ids)[number]);
    if (index < 0) return;
    let next = index;
    if (event.key === "ArrowDown") next = (index + 1) % ids.length;
    else if (event.key === "ArrowUp") next = (index - 1 + ids.length) % ids.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = ids.length - 1;
    else return;
    event.preventDefault();
    const id = ids[next] ?? "platforms";
    setActiveSection(id);
    document.getElementById(`settings-nav-${id}`)?.focus();
    scrollToSection(id);
  }

  const twitchCountNote = countEditorNote({
    key: "twitch.subs",
    wanted: twitchOn && settings.optionalCounts.twitchSubs,
    granted: scopeGranted(auth.scopes, TWITCH_SUBS_SCOPE),
    notice: countNotices.twitch,
  });
  const youtubeCountNote = countEditorNote({
    key: "youtube.members",
    wanted: youtubeOn && settings.optionalCounts.youtubeMembers,
    granted: scopeGranted(youtubeScopes, YOUTUBE_MEMBERS_SCOPE),
    notice: countNotices.youtube,
  });
  // The uploads line follows the desk's own saved login (#433): nothing before
  // a connect, the allow prompt while that login cannot upload, and a quiet
  // line once it can. The upload scope is granted only by the explicit
  // allow-uploads action, so a legacy record with no recorded scopes shows
  // uploads as not allowed — the prompt to run allow-uploads.
  const youtubeUploadsNote = uploadsPromptNote({
    connected: youtubeDesk?.connected === true,
    canUpload: youtubeScopesCanUpload(youtubeDesk?.scopes ?? []),
  });

  const viewModel: SettingsViewModel = {
    settings, auth, status, version, updateScreen, onSave, onLogin, onLogout, onOpenConsole,
    onUpdateAction, onOpenRelease, onAllowCount, onOpenOverlay, countNotices, cipherAvailable,
    youtubeDesk, kickDesk, onKickDeskChange, clientId, setClientId, channel, setChannel,
    youtube, setYoutube, kickUrl, setKickUrl, kickSecret, setKickSecret, kickClientId,
    setKickClientId, kickClientSecret, setKickClientSecret, port, setPort, feed, alert,
    error, setError, twitchBotError, youtubeError, saved, busy, botMode, setBotMode, botUrl, setBotUrl, botToken, setBotToken,
    botTokenSet, botUrlSet, botNote, botSnap, setBotSnap, obs, twitchOn, youtubeOn, kickOn, rumbleOn,
    twitchCountNote, youtubeCountNote, youtubeUploadsNote, onAllowUploads: () => void allowYoutubeUploads(), fieldError, focusField, focusTarget: fieldFocus ?? focusTarget, stageDraft, stageAlert,
    updateAlert, setEmote, setNotice, changePlatform, chooseAppearance,
    saveBotConnection, saveObs, connectTwitchBot, logoutTwitchBot, connectYoutubeChannel,
    logoutYoutubeChannel, connectYoutubeBot, logoutYoutubeBot, connectKick,
  };

  return (
    <section ref={rootRef} className="settings" data-testid="settings">
      <div className="settings-inner">
        <header>
          <h2>Settings</h2>
        </header>
        <div className="settings-layout">
          <nav className="settings-nav" aria-label="Settings sections" data-testid="settings-nav" onKeyDown={onNavKeyDown}>
            <ul>
              {SETTINGS_SECTIONS.map((section) => (
                <li key={section.id}>
                  <a
                    id={`settings-nav-${section.id}`}
                    href={`#settings-section-${section.id}`}
                    aria-current={activeSection === section.id ? "true" : undefined}
                    onClick={(event) => {
                      event.preventDefault();
                      showSection(section.id);
                    }}
                  >
                    {section.label}
                  </a>
                </li>
              ))}
            </ul>
            <div className="settings-save" data-testid="settings-status">
              {saved && !dirty ? <p className="saved">Saved</p> : null}
              {error && !settingsErrorField(error) ? <p className="form-error">{error}</p> : null}
            </div>
          </nav>

          <form
            id="settings-form"
            className="settings-form"
            onSubmit={(event) => {
              event.preventDefault();
              scheduleSave();
            }}
            onBlur={() => scheduleSave()}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.target instanceof HTMLTextAreaElement) return;
              if (!(event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement)) return;
              event.preventDefault();
              scheduleSave();
            }}
          >
            <SettingsProvider value={viewModel}>
              <AccountsSection />

              <ChatSection />

              <HighlightsSection />

              <HostingSection />

              <AppSection />

              <IntegrationsSection />

              <SupportSection />
            </SettingsProvider>
          </form>
        </div>
      </div>
      {kickNotice ? (
        <KickRelayDialog
          confirmLabel="Enable"
          onCancel={() => setKickNotice(false)}
          onConfirm={() => {
            setKickNotice(false);
            void onSave({ platforms: enableKick(settings.platforms) }).catch((err: unknown) => {
              setError(err instanceof Error ? err.message : "Could not turn Kick on.");
            });
          }}
          onOpenDocs={(url) => void api()?.openExternal(url)}
        />
      ) : null}
    </section>
  );
}
