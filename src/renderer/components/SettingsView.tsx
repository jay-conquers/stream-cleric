import { allows, api } from "../api";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { BotSnapshot, SettingsPatch } from "../../shared/api";
import type { ObsConnectionPublic } from "../../shared/obs-connection";
import type { YoutubeDeskState } from "../../shared/youtube/desk-state";
import { brand } from "../../shared/brand";
import { NOTICE_LABELS, type FeedToggles, type NoticeKind } from "../../shared/feed-toggles";
import { defaultChatAlert, type ChatAlertSettings } from "../../shared/chat-alert";
import { TABS_SUMMARY, setTabShown } from "../../shared/desk-tabs";
import { isPlatformEnabled, enableKick, requestPlatformToggle } from "../../shared/platform/selection";
import { donationWebhookUrls, kickRelayStatus } from "../../shared/kick/protocol";
import { KICK_RELAY_DOCS_URL } from "../../shared/kick/docs";
import type { KickDeskState } from "../../shared/kick/desk-state";
import { KickRelayDialog } from "./KickRelayNotice";
import { playChatChime } from "../chat-sound";
import { SETTINGS_SECTIONS, TWITCH_SCOPE_REASONS, settingsErrorField, settingsFormDirty, settingsFormPatch, settingsSectionLabel, youtubeChannelIdFromInput, type SettingsFocus, type SettingsFormDraft, type SettingsSectionId } from "../settings-form";
import { plainIpcError } from "../../shared/ipc-error";
import { AlertOutputPicker } from "./AlertOutputPicker";
import { ImportPanel } from "./ImportPanel";
import { CheckRow } from "./CheckRow";
import { QuotaMeter } from "./bot-editors";
import { OptionalCountPrompt, countEditorNote } from "./OptionalCountPrompt";
import {
  TWITCH_SUBS_SCOPE,
  YOUTUBE_MEMBERS_SCOPE,
  defaultOptionalNotices,
  scopeGranted,
  type OptionalCountNotices,
} from "../../shared/optional-counts";
import { TabPicker } from "./DeskTabs";
import { OverlayJump, type OverlayFocus } from "./OverlayJump";
import { PlatformPicker } from "./PlatformPicker";
import { applyDocumentTheme } from "../appearance";
import type { Appearance } from "../../shared/appearance";
import type { UpdateScreen } from "../../shared/app-update";
import type { AuthState, ConnectionStatus, Settings } from "../../shared/types";
import { UpdateSettings } from "./UpdateSettings";
import { McpSettings } from "./McpSettings";
import { ObsConnectionForm } from "./ObsConnectionForm";

function blockEnter(event: KeyboardEvent<HTMLInputElement | HTMLSelectElement>): void {
  if (event.key === "Enter") event.preventDefault();
}

function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: ReactNode; error?: string | null; children: ReactNode }) {
  return (
    <label htmlFor={id}>
      {label}
      {children}
      {error ? <span className="form-error" role="alert">{error}</span> : null}
      {hint ? <span className="count">{hint}</span> : null}
    </label>
  );
}

const TWITCH_NOTICES = ["sub", "resub", "subgift", "raid", "cheer", "follow", "watch-streak", "mod-anniversary", "redemption"] as const;
const YOUTUBE_NOTICES = ["superchat", "supersticker", "membership", "gifted-membership", "milestone"] as const;
const EITHER_NOTICES = ["stream-online", "stream-offline"] as const;

function noticeGroups(twitchOn: boolean, youtubeOn: boolean): { label: string; items: { key: NoticeKind; label: string }[] }[] {
  const byKey = new Map(NOTICE_LABELS.map((item) => [item.key, item]));
  const take = (keys: readonly NoticeKind[]) => keys.flatMap((key) => {
    const item = byKey.get(key);
    return item ? [item] : [];
  });
  const groups = [
    twitchOn ? { label: "Twitch", items: take(TWITCH_NOTICES) } : null,
    youtubeOn ? { label: "YouTube", items: take(YOUTUBE_NOTICES) } : null,
    { label: "Either", items: take(EITHER_NOTICES) },
  ];
  return groups.filter((group): group is { label: string; items: { key: NoticeKind; label: string }[] } => group !== null && group.items.length > 0);
}

function YoutubeGoogleClient() {
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [secretSet, setSecretSet] = useState(false);
  const [fromEnv, setFromEnv] = useState(false);
  const [poll, setPoll] = useState(false);
  const [quota, setQuota] = useState<{ usedUnits: number; dailyLimit: number; state: string; detail: string } | null>(null);
  const [note, setNote] = useState("");
  useEffect(() => {
    void api()?.botState().then((state) => {
      setClientId(state.googleClientId);
      setSecretSet(state.googleClientSecretSet);
      setFromEnv(state.googleClientFromEnv);
      setPoll(state.youtubeApiPoll);
      setQuota(state.platforms.find((item) => item.id === "youtube")?.quota ?? null);
    }).catch(() => undefined);
  }, []);
  return (
    <div data-testid="youtube-google-client">
      <h4>Google</h4>
      <p className="count">Copy this redirect into Google: http://127.0.0.1:4799/youtube/callback</p>
      <Field id="settings-google-client-id" label="Google client ID">
        <input
          id="settings-google-client-id"
          value={clientId}
          spellCheck={false}
          autoComplete="off"
          placeholder={fromEnv ? "Using the client ID from the environment." : "apps.googleusercontent.com"}
          onChange={(event) => setClientId(event.target.value)}
        />
      </Field>
      <Field id="settings-google-client-secret" label="Google client secret">
        <input
          id="settings-google-client-secret"
          type="password"
          value={secret}
          autoComplete="off"
          placeholder={secretSet ? "A secret is already stored" : "Paste the client secret"}
          onChange={(event) => setSecret(event.target.value)}
        />
      </Field>
      <button
        type="button"
        className="ghost"
        onClick={() => {
          void api()?.botSaveGoogleClient({ clientId, clientSecret: secret }).then(() => {
            setSecret("");
            setSecretSet(true);
            setNote("Saved");
          }).catch((err: unknown) => setNote(err instanceof Error ? err.message : "Could not save the Google client."));
        }}
      >
        Save Google client
      </button>
      {note ? <p className="count">{note}</p> : null}
      <details className="more-disclosure">
        <summary>More</summary>
        <CheckRow id="settings-youtube-api-poll" checked={poll} onChange={(checked) => {
          setPoll(checked);
          void api()?.botSaveAccounts({ youtubeApiPoll: checked });
        }}>
          Also read chat through the YouTube API
        </CheckRow>
        <p className="count">Leave this off. It can use up YouTube’s daily limit. It turns on by itself only if normal reading fails three times.</p>
        <QuotaMeter quota={quota} />
      </details>
    </div>
  );
}

function TipsSetup({ relayUrl }: { relayUrl: string }) {
  const urls = donationWebhookUrls(relayUrl);
  return (
    <>
      <h4>Donations</h4>
      <p className="count">Ko-fi and Fourthwall can trigger actions. Their secrets stay on the relay.</p>
      <details className="more-disclosure">
        <summary>Ko-fi</summary>
        <p>1. Put Ko-fi’s token on the relay, not here. The relay setting is KOFI_VERIFICATION_TOKEN.</p>
        <p>2. In Ko-fi, set the webhook URL to {urls.kofi || "https://<your relay host>/webhooks/kofi"}.</p>
        <p>3. Donations are kept. A first subscription payment is kept. Shop orders and commissions are ignored.</p>
      </details>
      <details className="more-disclosure">
        <summary>Fourthwall</summary>
        <p>1. Put the shop secret on the relay, not here. The relay setting is FOURTHWALL_WEBHOOK_SECRET.</p>
        <p>2. In Fourthwall, add a donation webhook to {urls.fourthwall || "https://<your relay host>/webhooks/fourthwall"}.</p>
        <p>3. Only a completed donation is kept. The email is not kept.</p>
      </details>
      <p className="count">Repeats within two days are ignored.</p>
    </>
  );
}

function TwitchBotAccount({
  login,
  botLogin,
  busy,
  onConnect,
  onLogout,
}: {
  login: { userCode: string; verificationUri: string } | null;
  botLogin: string | null;
  busy: boolean;
  onConnect: () => void;
  onLogout: () => void;
}) {
  return (
    <div data-testid="twitch-bot-account">
      <h4>Bot account</h4>
      <p className="count" data-testid="twitch-bot-status">
        {botLogin ? `Bot account: ${botLogin}` : "Bot account: not connected."}
      </p>
      {login ? (
        <div className="banner">
          <p>
            Approve <strong>{login.userCode}</strong>. Use the bot account, not your channel account.
          </p>
          <button type="button" className="primary" onClick={() => void api()?.openExternal(login.verificationUri)}>
            Open Twitch
          </button>
        </div>
      ) : null}
      <div className="tts-actions">
        <button type="button" className="primary" disabled={busy} aria-label="Connect Twitch bot account" onClick={onConnect}>
          Connect bot account
        </button>
        <button type="button" className="ghost" disabled={busy || !botLogin} aria-label="Log out of the Twitch bot" onClick={onLogout}>
          Log out bot
        </button>
      </div>
    </div>
  );
}

function YoutubeAccounts({
  desk,
  botAccount,
  botLogin,
  busy,
  onConnect,
  onLogout,
  onConnectBot,
  onLogoutBot,
}: {
  desk: YoutubeDeskState | null;
  botAccount: string | null;
  botLogin: { verificationUri: string } | null;
  busy: boolean;
  onConnect: () => void;
  onLogout: () => void;
  onConnectBot: () => void;
  onLogoutBot: () => void;
}) {
  return (
    <div data-testid="youtube-accounts">
      <h4>Channel account</h4>
      <p className="count" data-testid="youtube-channel-status">
        {desk?.connected ? `Channel account: ${desk.account || "connected"}.` : "Channel account: not connected."}
        {desk?.status ? ` ${desk.status}` : ""}
      </p>
      {desk?.login && desk.purpose === "desk" ? (
        <div className="banner">
          <p>Approve YouTube for the channel account in the browser.</p>
          <button type="button" className="primary" onClick={() => void api()?.openExternal(desk.login!.verificationUri)}>
            Open Google
          </button>
        </div>
      ) : null}
      {botLogin ? (
        <div className="banner">
          <p>Approve YouTube for the bot account in the browser.</p>
          <button type="button" className="primary" onClick={() => void api()?.openExternal(botLogin.verificationUri)}>
            Open Google
          </button>
        </div>
      ) : null}
      <div className="tts-actions">
        <button type="button" className="primary" disabled={busy} aria-label="Connect YouTube channel account" onClick={onConnect}>
          {desk?.reconnect ? "Reconnect" : "Connect channel account"}
        </button>
        <button type="button" className="ghost" disabled={busy || !desk?.connected} aria-label="Log out of YouTube" onClick={onLogout}>
          Log out channel
        </button>
        <button type="button" className="primary" disabled={busy} aria-label="Connect YouTube bot account" onClick={onConnectBot}>
          Connect bot account
        </button>
        <button type="button" className="ghost" disabled={busy || !botAccount} aria-label="Log out of the YouTube bot" onClick={onLogoutBot}>
          Log out bot account
        </button>
      </div>
      <p className="count" data-testid="youtube-bot-status">
        {botAccount ? `Bot account: ${botAccount}` : "Bot account: not connected."}
      </p>
    </div>
  );
}

function WhoPosts({
  name,
  mode,
  busy,
  onMode,
}: {
  name: string;
  mode: "channel" | "bot";
  busy: boolean;
  onMode: (mode: "channel" | "bot") => void;
}) {
  return (
    <fieldset className="composer-targets" data-testid={`${name}-who-posts`}>
      <legend>Who posts</legend>
      <label>
        <input type="radio" name={`${name}-who-posts`} checked={mode === "bot"} disabled={busy} onChange={() => onMode("bot")} />
        Separate bot account
      </label>
      <label>
        <input type="radio" name={`${name}-who-posts`} checked={mode === "channel"} disabled={busy} onChange={() => onMode("channel")} />
        Post as me
      </label>
    </fieldset>
  );
}

function SettingsSection({ id, children }: { id: SettingsSectionId; children: ReactNode }) {
  const headingId = `settings-${id}-title`;
  return (
    <section
      id={`settings-section-${id}`}
      className="settings-section"
      aria-labelledby={headingId}
      tabIndex={-1}
      data-testid={`settings-section-${id}`}
    >
      <h3 id={headingId}>{settingsSectionLabel(id)}</h3>
      {children}
    </section>
  );
}

export function SettingsView({
  settings,
  auth,
  status,
  version,
  onSave,
  onLogin,
  onLogout,
  onOpenConsole,
  updateScreen = null,
  onUpdateAction,
  onOpenRelease,
  youtubeScopes = [],
  countNotices = defaultOptionalNotices(),
  onAllowCount,
  focusTarget = null,
  onOpenOverlay,
}: {
  settings: Settings;
  auth: AuthState;
  status: ConnectionStatus;
  version: string;
  onSave: (patch: SettingsPatch) => Promise<void>;
  onLogin: () => void;
  onLogout: () => void;
  onOpenConsole: () => void;
  updateScreen?: UpdateScreen | null;
  onUpdateAction?: (action: "check" | "download" | "restart" | "auto", on?: boolean) => void;
  onOpenRelease?: (url: string) => void;
  youtubeScopes?: readonly string[];
  countNotices?: OptionalCountNotices;
  onAllowCount?: (which: "twitch" | "youtube") => void;
  focusTarget?: SettingsFocus | null;
  onOpenOverlay?: (focus: OverlayFocus) => void;
}) {
  const [clientId, setClientId] = useState(settings.twitchClientId);
  const [channel, setChannel] = useState(settings.twitchChannel);
  const [youtube, setYoutube] = useState(settings.youtubeChannelId);
  const [kickUrl, setKickUrl] = useState(settings.kickRelayUrl);
  const [kickSecret, setKickSecret] = useState("");
  const [kickClientId, setKickClientId] = useState("");
  const [kickClientSecret, setKickClientSecret] = useState("");
  const [kickDesk, setKickDesk] = useState<KickDeskState | null>(null);
  const [kickNotice, setKickNotice] = useState(false);
  const [port, setPort] = useState(String(settings.overlayPort));
  const [feed, setFeed] = useState<FeedToggles>(settings.feed);
  const [alert, setAlert] = useState<ChatAlertSettings>(settings.chatAlert ?? defaultChatAlert());
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [botMode, setBotMode] = useState<"embedded" | "server">("embedded");
  const [botUrl, setBotUrl] = useState("");
  const [botToken, setBotToken] = useState("");
  const [botTokenSet, setBotTokenSet] = useState(false);
  const [botNote, setBotNote] = useState<string | null>(null);
  const [botSnap, setBotSnap] = useState<BotSnapshot | null>(null);
  const [youtubeDesk, setYoutubeDesk] = useState<YoutubeDeskState | null>(null);
  const [obs, setObs] = useState<ObsConnectionPublic | null>(null);
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(focusTarget?.section ?? "platforms");
  const [seenFocus, setSeenFocus] = useState(focusTarget?.token ?? 0);
  if (focusTarget && focusTarget.token !== seenFocus) {
    setSeenFocus(focusTarget.token);
    setActiveSection(focusTarget.section);
  }
  const rootRef = useRef<HTMLElement>(null);

  function focusField(section: SettingsSectionId, elementId: string): void {
    setActiveSection(section);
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
      setBotTokenSet(link.tokenSet);
    });
  }, []);

  useEffect(() => {
    let stop = false;
    const unsubscribe = api()?.onEvent((event) => {
      if (stop) return;
      if (event.type === "bot") setBotSnap(event.snapshot);
      else if (event.type === "youtube-desk") setYoutubeDesk(event.desk);
      else if (event.type === "obs-connection") setObs(event.obs);
    });
    void api()?.botState().then((next) => {
      if (!stop) setBotSnap(next);
    }).catch(() => undefined);
    void api()?.youtubeDeskState().then((next) => {
      if (!stop) setYoutubeDesk(next);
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
    setError(null);
    try {
      setBotSnap(await bridge.botLogin());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Bot login did not start.");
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
    setError(null);
    try {
      setYoutubeDesk(await bridge.youtubeConnect());
    } catch (err) {
      const message = err instanceof Error ? err.message : "YouTube login did not start.";
      setError(message);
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
      setYoutubeDesk(await bridge.youtubeLogout());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not log out of YouTube.");
    } finally {
      setBusy(false);
    }
  }

  async function connectYoutubeBot(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setBusy(true);
    setError(null);
    try {
      setBotSnap(await bridge.botYoutubeLogin());
    } catch (err) {
      const message = err instanceof Error ? err.message : "YouTube bot login did not start.";
      setError(message);
      if (/Google client ID/i.test(message)) focusField("platforms", "settings-google-client-id");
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

  function patchFeed(patch: Partial<FeedToggles>): void {
    const next = { ...feedRef.current, ...patch };
    feedRef.current = next;
    setFeed(next);
    draftRef.current = { ...draftRef.current, feed: next };
    scheduleSave();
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

  useEffect(() => {
    const bridge = api();
    if (!bridge) return;
    void bridge.kickDeskState().then(setKickDesk).catch(() => setKickDesk(null));
  }, [settings.kickRelayUrl]);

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

  async function changeTab(id: string, shown: boolean): Promise<void> {
    setError(null);
    setSaved(false);
    try {
      await onSave({ tabs: setTabShown(settings.tabs, id, shown) });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save that tab.");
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
            <SettingsSection id="platforms">
              <p className="count">
                At least one stays on. Turning one off stops its connection. Logins stay saved.
              </p>
              <div data-setting="platforms">
                <PlatformPicker selection={settings.platforms} onToggle={(id, on) => void changePlatform(id, on)} />
              </div>

              {twitchOn ? (
                <div className="settings-block">
                  <h4>Twitch</h4>
                  <Field id="settings-twitch-channel" label="Chat channel" error={fieldError("twitchChannel")}>
                    <input
                      id="settings-twitch-channel"
                      data-setting="twitchChannel"
                      value={channel}
                      spellCheck={false}
                      placeholder="Blank uses the account you logged in with"
                      onChange={(event) => {
                        setChannel(event.target.value);
                        stageDraft({ twitchChannel: event.target.value });
                      }}
                    />
                  </Field>
                  <div className="account">
                    <h4>Account</h4>
                    {auth.loggedIn ? (
                      <>
                        <p>
                          Logged in as <strong>{auth.login}</strong>
                        </p>
                        {auth.missingScopes.includes("bits:read") && (
                          <p className="form-error" data-testid="twitch-cheer-scope">
                            Log in again to show cheers. Chat still works.
                          </p>
                        )}
                        {auth.missingScopes.some((scope) => scope === "channel:read:hype_train" || scope === "channel:read:goals" || scope === "channel:read:charity") && (
                          <p className="form-error" data-testid="twitch-alert-scope">
                            Log in again to show Hype Train, goal, and charity alerts. Chat still works.
                          </p>
                        )}
                        {auth.missingScopes.includes("channel:read:redemptions") && (
                          <p className="form-error" data-testid="twitch-redeem-scope">
                            Log in again to read channel points. Chat still works.
                          </p>
                        )}
                        {auth.missingScopes.some((scope) => scope !== "bits:read" && scope !== "channel:read:redemptions" && scope !== "channel:read:hype_train" && scope !== "channel:read:goals" && scope !== "channel:read:charity") && (
                          <p className="form-error">Log in again to allow the missing permission.</p>
                        )}
                        <button type="button" className="ghost" aria-label="Log out of Twitch" onClick={onLogout}>
                          Log out
                        </button>
                      </>
                    ) : (
                      <>
                        <p>Not signed in.</p>
                        {!clientId.trim() ? <p className="count">Log in stays off until the client ID below is saved.</p> : null}
                        <button type="button" className="primary" aria-label="Log in to Twitch" onClick={onLogin} disabled={!clientId.trim()}>
                          Log in
                        </button>
                      </>
                    )}
                  </div>
                  <CheckRow
                    id="settings-twitch-subs"
                    setting="optionalCounts.twitchSubs"
                    checked={settings.optionalCounts.twitchSubs}
                    onChange={(on) => {
                      void onSave({ optionalCounts: { ...settings.optionalCounts, twitchSubs: on } });
                    }}
                  >
                    Show subscriber count
                  </CheckRow>
                  {twitchCountNote ? <OptionalCountPrompt note={twitchCountNote} onAllow={onAllowCount} /> : null}
                  <TwitchBotAccount
                    login={botSnap?.login ?? null}
                    botLogin={botSnap?.botLogin ?? null}
                    busy={busy}
                    onConnect={() => void connectTwitchBot()}
                    onLogout={() => void logoutTwitchBot()}
                  />
                  <WhoPosts
                    name="twitch"
                    mode={botSnap?.platforms.find((item) => item.id === "twitch")?.accountMode ?? "bot"}
                    busy={busy}
                    onMode={(mode) => {
                      void api()?.botSaveAccounts({ twitch: mode }).then((next) => setBotSnap(next)).catch((err: unknown) => {
                        setError(err instanceof Error ? err.message : "Could not choose who posts.");
                      });
                    }}
                  />
                  <div className="register">
                    <h4>Twitch app</h4>
                    <Field id="settings-client-id" label="Twitch client ID" error={fieldError("twitchClientId")}>
                      <input
                        id="settings-client-id"
                        data-testid="settings-client-id"
                        data-setting="twitchClientId"
                        value={clientId}
                        spellCheck={false}
                        autoCapitalize="off"
                        placeholder="From the Twitch developer console"
                        onChange={(event) => {
                          setClientId(event.target.value);
                          stageDraft({ twitchClientId: event.target.value });
                        }}
                      />
                    </Field>
                    <h4>Register the Twitch app</h4>
                    <p>Do this once, as the channel account, at the Twitch developer console. Create a new app. Do not reuse a Firebot client.</p>
                    <ol>
                      <li>Name: {brand.displayName} (optional if this app is already registered; the client ID stays the same)</li>
                      <li>
                        OAuth Redirect URLs: <code>http://localhost</code>
                      </li>
                      <li>
                        Bot account redirect: <code>http://localhost:{brand.portalPort}/portal/callback</code>
                      </li>
                      <li>Category: Application Integration</li>
                      <li>Client type: Public</li>
                      <li>Create, then copy the Client ID into the field above</li>
                    </ol>
                    <button type="button" className="ghost" onClick={onOpenConsole}>
                      Open Twitch developer console
                    </button>
                    <p className="count">{brand.displayName} never asks for a Twitch client secret.</p>
                    <details className="more-disclosure">
                      <summary>What Twitch will ask you to allow</summary>
                      <ul className="scope-list">
                        {TWITCH_SCOPE_REASONS.map(([scope, reason]) => (
                          <li key={scope}>
                            <code>{scope}</code>
                            <span>{reason}</span>
                          </li>
                        ))}
                      </ul>
                    </details>
                    <p className="count">
                      An older login can be missing the moderator read scopes, user:read:chat, moderator:read:followers, bits:read, or channel:read:redemptions. Log in again and approve the new prompt. Chat and moderation keep working before you do. Redeems wait until channel:read:redemptions is granted. Twitch only lets an app manage rewards it created. Listing rewards also accepts channel:manage:redemptions.
                    </p>
                  </div>
                </div>
              ) : null}

              {youtubeOn ? (
                <div className="settings-block">
                  <h4>YouTube</h4>
                  <Field
                    id="settings-youtube-channel"
                    label="YouTube channel ID"
                    hint="Paste a channel link or ID. Reading chat works before you connect Google."
                    error={fieldError("youtubeChannelId")}
                  >
                    <input
                      id="settings-youtube-channel"
                      data-setting="youtubeChannelId"
                      value={youtube}
                      spellCheck={false}
                      placeholder="Channel link or ID"
                      onBlur={(event) => {
                        const id = youtubeChannelIdFromInput(event.currentTarget.value);
                        setYoutube(id);
                        stageDraft({ youtubeChannelId: id });
                      }}
                      onChange={(event) => {
                        setYoutube(event.target.value);
                        stageDraft({ youtubeChannelId: event.target.value });
                      }}
                    />
                  </Field>
                  <CheckRow
                    id="settings-youtube-members"
                    setting="optionalCounts.youtubeMembers"
                    checked={settings.optionalCounts.youtubeMembers}
                    onChange={(on) => {
                      void onSave({ optionalCounts: { ...settings.optionalCounts, youtubeMembers: on } });
                    }}
                  >
                    Show member count
                  </CheckRow>
                  {youtubeCountNote ? <OptionalCountPrompt note={youtubeCountNote} onAllow={onAllowCount} /> : null}
                  <YoutubeAccounts
                    desk={youtubeDesk}
                    botAccount={botSnap?.platforms.find((item) => item.id === "youtube")?.separateAccount ?? null}
                    botLogin={botSnap?.youtubeLogin ?? (youtubeDesk?.purpose === "bot" ? youtubeDesk.login : null)}
                    busy={busy}
                    onConnect={() => void connectYoutubeChannel()}
                    onLogout={() => void logoutYoutubeChannel()}
                    onConnectBot={() => void connectYoutubeBot()}
                    onLogoutBot={() => void logoutYoutubeBot()}
                  />
                  <WhoPosts
                    name="youtube"
                    mode={botSnap?.platforms.find((item) => item.id === "youtube")?.accountMode ?? "bot"}
                    busy={busy}
                    onMode={(mode) => {
                      void api()?.botSaveAccounts({ youtube: mode }).then((next) => setBotSnap(next)).catch((err: unknown) => {
                        setError(err instanceof Error ? err.message : "Could not choose who posts.");
                      });
                    }}
                  />
                  <YoutubeGoogleClient />
                </div>
              ) : null}

              {kickOn ? (
                <div className="settings-block kick-settings" data-testid="kick-settings">
                  <h4>Kick</h4>
                  <p className="count">
                    Kick chat uses the relay on the Tips relay card. Donations use that same address and secret.
                  </p>
                  <button type="button" className="text-button" data-testid="open-tips-relay" onClick={() => focusField("platforms", "settings-kick-relay-url")}>
                    Open the relay address
                  </button>
                  <h4>Kick app</h4>
                  <Field id="settings-kick-client-id" label="Kick client ID">
                    <input
                      id="settings-kick-client-id"
                      data-setting="kickClient.clientId"
                      value={kickClientId || kickDesk?.clientId || ""}
                      spellCheck={false}
                      placeholder="From your Kick developer app"
                      onKeyDown={blockEnter}
                      onChange={(event) => setKickClientId(event.target.value)}
                    />
                  </Field>
                  <Field id="settings-kick-client-secret" label="Kick client secret">
                    <input
                      id="settings-kick-client-secret"
                      data-setting="kickClient.clientSecret"
                      type="password"
                      value={kickClientSecret}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder={kickDesk?.clientSecretSet ? "Saved. Leave blank to keep it." : "From your Kick developer app"}
                      onKeyDown={blockEnter}
                      onChange={(event) => setKickClientSecret(event.target.value)}
                    />
                  </Field>
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy}
                    onClick={() => {
                      void api()
                        ?.kickSaveClient({ clientId: kickClientId || kickDesk?.clientId || "", clientSecret: kickClientSecret })
                        .then((next) => {
                          setKickDesk(next);
                          setKickClientId(next.clientId);
                          setKickClientSecret("");
                        })
                        .catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not save the Kick app."));
                    }}
                  >
                    Save Kick app
                  </button>
                  <div className="tts-actions">
                    {kickDesk?.loggedIn ? (
                      <button
                        type="button"
                        className="ghost"
                        disabled={busy}
                        aria-label="Log out of Kick"
                        onClick={() => void api()?.kickLogout().then(setKickDesk)}
                      >
                        Log out
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="primary"
                        disabled={busy}
                        aria-label="Log in to Kick"
                        onClick={() =>
                          void api()
                            ?.kickConnect()
                            .then(setKickDesk)
                            .catch((err: unknown) => setError(err instanceof Error ? err.message : "Kick login failed."))
                        }
                      >
                        Log in
                      </button>
                    )}
                  </div>
                  <div className="count">
                    {kickDesk?.loggedIn ? `Signed in as ${kickDesk.account || "your Kick account"}.` : "Not signed in."}{" "}
                    <details className="more-disclosure">
                      <summary>What Kick can do</summary>
                      <p>Kick posts as this account. A separate bot account, channel points, follow age, and shoutouts are not available on Kick.</p>
                    </details>
                  </div>
                  {kickDesk?.loggedIn && !kickDesk.scopes.includes("channel:write") ? (
                    <p className="form-error">Log in again to edit the Kick title. Chat still works.</p>
                  ) : null}
                </div>
              ) : null}

              <div className="settings-block" data-testid="tips-relay">
                <h4>Tips relay</h4>
                <p className="count">
                  Ko-fi, Fourthwall, and Kick chat share this relay. Kick can stay off.
                </p>
                <p className="count" data-testid="kick-relay-status">
                  {kickRelayStatus({
                    relayUrl: settings.kickRelayUrl,
                    secretSet: kickDesk?.relaySecretSet === true,
                    detail: kickOn ? status.kick.detail : "",
                  })}
                </p>
                <p className="count">
                  You run the relay yourself for now.{" "}
                  <a
                    href={KICK_RELAY_DOCS_URL}
                    onClick={(event) => {
                      event.preventDefault();
                      void api()?.openExternal(KICK_RELAY_DOCS_URL);
                    }}
                  >
                    Self-hosting instructions
                  </a>
                </p>
                <Field id="settings-kick-relay-url" label="Relay address" error={fieldError("kickRelayUrl")}>
                  <input
                    id="settings-kick-relay-url"
                    data-setting="kickRelayUrl"
                    value={kickUrl}
                    spellCheck={false}
                    placeholder="wss://relay.example.com/v1/events"
                    onChange={(event) => {
                      setKickUrl(event.target.value);
                      stageDraft({ kickRelayUrl: event.target.value });
                    }}
                  />
                </Field>
                <Field id="settings-kick-relay-secret" label="Relay secret">
                  <input
                    id="settings-kick-relay-secret"
                    data-setting="kickRelay.secret"
                    type="password"
                    value={kickSecret}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder={kickDesk?.relaySecretSet ? "Saved. Leave blank to keep it." : "At least 16 characters"}
                    onKeyDown={blockEnter}
                    onChange={(event) => setKickSecret(event.target.value)}
                  />
                </Field>
                <button
                  type="button"
                  className="ghost"
                  disabled={busy}
                  onClick={() => {
                    void api()
                      ?.kickSaveRelay({ secret: kickSecret })
                      .then((next) => {
                        setKickDesk(next);
                        setKickSecret("");
                      })
                      .catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not save the relay secret."));
                  }}
                >
                  Save relay secret
                </button>
              </div>

              <div className="settings-block" data-testid="obs-connection">
                <h4>OBS</h4>
                <p className="count">OBS WebSocket. Scene changes stay on the Overlay tab.</p>
                <ObsConnectionForm obs={obs} onSave={saveObs} />
              </div>

              <div className="settings-block" data-testid="settings-block-bot">
                <h4>Bot</h4>
                {allows(api()?.capabilities, "botLink") ? (
                  <>
                    <p className="count">
                      On a server I run uses a bot you host. It does not start a second bot here.
                    </p>
                    <Field id="settings-bot-mode" label="Mode">
                      <select
                        id="settings-bot-mode"
                        data-setting="botLink.mode"
                        value={botMode}
                        onKeyDown={blockEnter}
                        onChange={(event) => setBotMode(event.target.value === "server" ? "server" : "embedded")}
                      >
                        <option value="embedded">On this computer</option>
                        <option value="server">On a server I run</option>
                      </select>
                    </Field>
                    <Field id="settings-bot-url" label="Server URL">
                      <input
                        id="settings-bot-url"
                        data-setting="botLink.serverUrl"
                        value={botUrl}
                        onKeyDown={blockEnter}
                        onChange={(event) => setBotUrl(event.target.value)}
                        placeholder="https://bot.example.com"
                        spellCheck={false}
                      />
                    </Field>
                    <Field id="settings-bot-token" label="Admin token">
                      <input
                        id="settings-bot-token"
                        data-setting="botLink.adminToken"
                        type="password"
                        value={botToken}
                        autoComplete="off"
                        onKeyDown={blockEnter}
                        onChange={(event) => setBotToken(event.target.value)}
                        placeholder={botTokenSet ? "Saved. Type a new one to replace it." : "Admin token"}
                        spellCheck={false}
                      />
                    </Field>
                    <button type="button" className="primary" disabled={busy} onClick={() => void saveBotConnection()}>
                      Save bot connection
                    </button>
                    {botNote ? <p className="saved">{botNote}</p> : null}
                  </>
                ) : null}
                <p className="count">If you run the bot on a server, the admin token is the same value as {brand.envPrefix}_BOT_API_KEY.</p>
              </div>
            </SettingsSection>

            <SettingsSection id="chat">
              <h4>Emotes</h4>
              <CheckRow
                id="settings-emote-extra"
                checked={feed.emotes.bttv && feed.emotes.ffz && feed.emotes.seventv}
                onChange={(checked) => {
                  setEmote("bttv", checked);
                  setEmote("ffz", checked);
                  setEmote("seventv", checked);
                }}
              >
                Extra emotes
              </CheckRow>
              <details className="more-disclosure">
                <summary>Choose which</summary>
                <CheckRow id="settings-emote-bttv" setting="feed.emotes.bttv" checked={feed.emotes.bttv} onChange={(checked) => setEmote("bttv", checked)}>
                  BetterTTV
                </CheckRow>
                <CheckRow id="settings-emote-ffz" setting="feed.emotes.ffz" checked={feed.emotes.ffz} onChange={(checked) => setEmote("ffz", checked)}>
                  FrankerFaceZ
                </CheckRow>
                <CheckRow id="settings-emote-seventv" setting="feed.emotes.seventv" checked={feed.emotes.seventv} onChange={(checked) => setEmote("seventv", checked)}>
                  7TV
                </CheckRow>
              </details>

              <h4>Notices</h4>
              {noticeGroups(twitchOn, youtubeOn).map((group) => (
                <div key={group.label} className="toggle-grid" data-notice-group={group.label}>
                  <h4>{group.label}</h4>
                  {group.items.map((item) => (
                    <CheckRow
                      key={item.key}
                      id={`settings-notice-${item.key}`}
                      setting={`feed.notices.${item.key}`}
                      checked={feed.notices[item.key]}
                      onChange={(checked) => setNotice(item.key, checked)}
                    >
                      {item.label}
                    </CheckRow>
                  ))}
                </div>
              ))}

              <div data-testid="settings-block-alerts">
              <h4>Message sound</h4>
              <p className="count" data-setting="chatAlert.soundPath" data-testid="settings-sound-path">
                {alert.soundPath ? alert.soundPath : "Using the built-in chime."}
              </p>
              <CheckRow
                id="settings-alert-enabled"
                setting="chatAlert.enabled"
                checked={alert.enabled}
                onChange={(checked) => updateAlert({ enabled: checked })}
              >
                Play a sound for new messages
              </CheckRow>
              {alert.enabled ? (
              <>
              <CheckRow
                id="settings-alert-notices"
                setting="chatAlert.notices"
                checked={alert.notices}
                onChange={(checked) => updateAlert({ notices: checked })}
              >
                Also play for follows, subs, and raids
              </CheckRow>
              <p className="form-note">Chat beep volume is on Overlay → Audio.</p>
              <OverlayJump pane="audio" testId="open-overlay-audio" onOpen={onOpenOverlay}>
                Open Overlay → Audio
              </OverlayJump>
              <Field id="settings-alert-cooldown" label="Cooldown (seconds)">
                <input
                  id="settings-alert-cooldown"
                  data-setting="chatAlert.cooldownMs"
                  inputMode="decimal"
                  value={String(alert.cooldownMs / 1000)}
                  onChange={(event) => {
                    const seconds = Number(event.target.value);
                    if (!Number.isFinite(seconds)) return;
                    stageAlert({ cooldownMs: Math.round(seconds * 1000) });
                  }}
                />
              </Field>
              <AlertOutputPicker
                deviceId={alert.outputDeviceId}
                onDeviceId={(outputDeviceId) => updateAlert({ outputDeviceId })}
                onTest={(outputDeviceId) => {
                  void playChatChime({
                    volume: alert.volume,
                    soundPath: alert.soundPath,
                    outputDeviceId,
                    readFile: (filePath) => api()?.readChatSound(filePath) ?? Promise.resolve(null),
                  });
                }}
              />
              <p className="count">{alert.soundPath ? "Custom sound selected." : "Using the built-in chime."}</p>
              <div className="form-actions">
                {allows(api()?.capabilities, "filePicker") ? (
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      void api()
                        ?.pickChatSound()
                        .then((file) => {
                          if (file) updateAlert({ soundPath: file });
                        })
                        .catch((err: unknown) => {
                          setError(err instanceof Error ? err.message : "That sound could not be used.");
                        });
                    }}
                  >
                    Choose sound
                  </button>
                ) : null}
                {alert.soundPath ? (
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => updateAlert({ soundPath: "" })}
                  >
                    Use built-in chime
                  </button>
                ) : null}
              </div>
              </>
              ) : null}
              </div>
              <div data-testid="settings-block-moderation">
                <h4>Mod log</h4>
              <p className="count">Saved on this computer only. Never posted to chat or shown on stream.</p>
              <CheckRow id="settings-mod-log" setting="feed.modLog" checked={feed.modLog} onChange={(checked) => patchFeed({ modLog: checked })}>
                Mod log
              </CheckRow>
              </div>
            </SettingsSection>

            <SettingsSection id="app">
              <fieldset className="appearance-picker">
                <legend>Appearance</legend>
                {(
                  [
                    ["dark", "Dark"],
                    ["light", "Light"],
                    ["system", "Match system"],
                  ] as const
                ).map(([value, label]) => (
                  <label key={value} className="check-row">
                    <input
                      type="radio"
                      name="appearance"
                      value={value}
                      data-setting="appearance"
                      checked={(settings.appearance ?? "dark") === value}
                      onChange={() => {
                        void chooseAppearance(value);
                      }}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </fieldset>
              <h4>Updates</h4>
              <UpdateSettings version={version} screen={updateScreen} onAction={onUpdateAction} onOpenRelease={onOpenRelease} />
              <div data-testid="settings-block-tabs">
                <h4>Panels</h4>
                <p className="count">{TABS_SUMMARY}</p>
                <div data-setting="tabs">
                  <TabPicker tabs={settings.tabs} platforms={settings.platforms} onToggle={(id, shown) => void changeTab(id, shown)} />
                </div>
              </div>
            </SettingsSection>

            <SettingsSection id="integrations">
              <div data-testid="settings-block-assistants">
                <h4>Assistants</h4>
                <McpSettings overlayPort={status.overlay.listening ? status.overlay.port : Number(port) || settings.overlayPort} />
              </div>
              <div data-testid="settings-block-import">
                <ImportPanel twitchOn={twitchOn} onLogin={onLogin} />
              </div>
              <div data-testid="settings-block-tips">
                <TipsSetup relayUrl={settings.kickRelayUrl} />
              </div>
              <div className="settings-block" data-testid="settings-block-overlay">
                <Field
                  id="settings-overlay-port"
                  label="Overlay port"
                  hint={status.overlay.listening ? `Listening on ${status.overlay.host}:${status.overlay.port}` : "Overlay server is not listening"}
                  error={fieldError("overlayPort")}
                >
                  <input
                    id="settings-overlay-port"
                    data-setting="overlayPort"
                    value={port}
                    inputMode="numeric"
                    onChange={(event) => {
                      const next = event.target.value.replace(/[^\d]/g, "");
                      setPort(next);
                      stageDraft({ overlayPort: next });
                    }}
                  />
                </Field>
              </div>
            </SettingsSection>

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
