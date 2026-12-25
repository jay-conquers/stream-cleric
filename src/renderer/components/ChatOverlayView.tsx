import { api } from "../api";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  CHAT_BOX_PRESETS,
  chatBoxRect,
  chatFlow,
  DEFAULT_FONT,
  defaultPreset,
  hexToRgba,
  overlayTextShadow,
  projectChatOverlay,
  type ChatBox,
  type ChatBoxPreset,
  type ChatOverlayFile,
  type ChatOverlayStyle,
  type OverlayAuthorIdentity,
} from "../../shared/chat-overlay";
import { cssFamily } from "../../shared/font-file";
import { overlayLinks, type OverlayKeyedPages } from "../../shared/overlay-address";
import { LIVE_DRAG_DEFAULT } from "../../shared/overlay-editor";
import type { ObsConnectionPublic } from "../../shared/obs-connection";
import { sameOverlayScreen, type OverlayCanvasPatch, type OverlayLayoutScreen, type ResolvedLayout, type ResolvedWidget, type SceneMap, type WidgetTransform } from "../../shared/overlay-layout";
import type { StackRow } from "../../shared/overlay-editor";
import { OverlayScenePanel } from "./OverlayScenePanel";
import { OverlayCanvas } from "./OverlayCanvas";
import { LayoutFontExport } from "./LayoutFontExport";
import { OverlayPackageConfirm } from "./OverlayPackageConfirm";
import type { PackageConfirmView } from "../../shared/widget-package";
import type { RegistryUpdate } from "../../shared/widget-registry";
import { visiblePlatforms } from "../../shared/platform/selection";
import type { ChatMessage } from "../../shared/types";
import { CheckRow } from "./CheckRow";
import { SliderField } from "./SliderField";
import { FontPicker, useFontChoices, type FontChoice } from "./FontPicker";
import { OptionalCountLayoutNotes } from "./OptionalCountPrompt";
import { defaultOptionalNotices, type OptionalCountNotices } from "../../shared/optional-counts";
import { ColorField } from "./ColorField";
import { OverlayAddress } from "./OverlayAddress";
import { VolumeMixer } from "./VolumeMixer";
import { OVERLAY_PANES, type OverlayFocus, type OverlayPane } from "./OverlayJump";
import { TwitchMark, YouTubeMark } from "./icons";

const SAMPLES: ChatMessage[] = [
  {
    id: "sample-ace",
    platform: "twitch",
    channel: "examplechannel",
    username: "ace",
    displayName: "Ace",
    color: "#bf94ff",
    badges: [
      {
        kind: "sub",
        label: "SUB",
        detail: "12",
        set: "subscriber",
        version: "12",
        imageUrl: "https://static-cdn.jtvnw.net/badges/v1/5d9f2208-5dd8-11e7-8513-2ff4adfae661/2",
      },
    ],
    segments: [{ type: "text", text: "Hello" }],
    plainText: "Hello",
    timestamp: Date.now(),
    kind: "chat",
  },
  {
    id: "sample-owner",
    platform: "youtube",
    channel: "examplechannel",
    username: "owner",
    displayName: "Owner",
    color: "#7dcea0",
    badges: [],
    segments: [{ type: "text", text: "Hello" }],
    plainText: "Hello",
    timestamp: Date.now(),
    kind: "chat",
  },
  {
    id: "sample-bot",
    platform: "twitch",
    channel: "examplechannel",
    username: "nightbot",
    displayName: "Nightbot",
    color: "#ffffff",
    badges: [],
    segments: [{ type: "text", text: "this bot line should be hidden" }],
    plainText: "this bot line should be hidden",
    timestamp: Date.now(),
    kind: "chat",
  },
  {
    id: "sample-cmd",
    platform: "twitch",
    channel: "examplechannel",
    username: "viewer",
    displayName: "viewer",
    color: "#7dd3fc",
    badges: [],
    segments: [{ type: "text", text: "!play" }],
    plainText: "!play",
    timestamp: Date.now(),
    kind: "chat",
  },
  {
    id: "sample-long",
    platform: "youtube",
    channel: "examplechannel",
    username: "moderator",
    displayName: "Moderator",
    color: "#fbbf24",
    badges: [],
    segments: [{ type: "text", text: "That last clip was perfect — the timing on the drop and the reaction right after it made the whole moment." }],
    plainText: "That last clip was perfect — the timing on the drop and the reaction right after it made the whole moment.",
    timestamp: Date.now(),
    kind: "chat",
  },
  {
    id: "sample-emote",
    platform: "twitch",
    channel: "examplechannel",
    username: "pixel",
    displayName: "Pixel",
    color: "#f472b6",
    badges: [],
    segments: [
      { type: "text", text: "nice " },
      { type: "emote", text: "Kappa", url: "https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0", source: "twitch" },
    ],
    plainText: "nice Kappa",
    timestamp: Date.now(),
    kind: "chat",
  },
];

export function ChatOverlayView({
  file,
  messages,
  enabledIds,
  overlayUrl,
  onFile,
  twitchScopes = [],
  youtubeScopes = [],
  countNotices = defaultOptionalNotices(),
  onAllowCount,
  fonts,
  chatVolume = 0.7,
  alertVolume = 1,
  onChatVolume,
  onOpenObsSettings,
  authorIdentity,
  focus = null,
  onOpenAlerts,
  overlayListening,
  onOverlayPort,
}: {
  file: ChatOverlayFile;
  messages: ChatMessage[];
  enabledIds?: readonly string[];
  overlayUrl: string;
  onFile: (file: ChatOverlayFile) => void;
  twitchScopes?: readonly string[];
  youtubeScopes?: readonly string[];
  countNotices?: OptionalCountNotices;
  onAllowCount?: (which: "twitch" | "youtube") => void;
  fonts?: readonly FontChoice[];
  chatVolume?: number;
  alertVolume?: number;
  onChatVolume?: (volume: number) => void;
  /** Opens Settings → Accounts & connections on the OBS card. */
  onOpenObsSettings?: () => void;
  /** Connected Twitch and YouTube account ids. Badges still match when this is empty. */
  authorIdentity?: OverlayAuthorIdentity;
  focus?: OverlayFocus | null;
  onOpenAlerts?: () => void;
  /** Whether the overlay server is up. Undefined hides the listening line. */
  overlayListening?: boolean;
  onOverlayPort?: (port: number) => Promise<void>;
}) {
  const installed = useFontChoices(fonts);
  const initial = file.presets[0] ?? defaultPreset();
  const [selected, setSelected] = useState(initial.id);
  const [draft, setDraft] = useState<ChatOverlayStyle>(initial);
  const [usersText, setUsersText] = useState(initial.hiddenUsers.join("\n"));
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [layoutOn, setLayoutOn] = useState(false);
  const [layoutAsk, setLayoutAsk] = useState(false);
  const [layoutPreset, setLayoutPreset] = useState(initial.id);
  const [layoutScreen, setLayoutScreen] = useState<OverlayLayoutScreen | null>(null);
  const [obs, setObs] = useState<ObsConnectionPublic | null>(null);
  const [liveDrag, setLiveDrag] = useState(LIVE_DRAG_DEFAULT);
  const [packageConfirm, setPackageConfirm] = useState<PackageConfirmView | null>(null);
  const [fontExport, setFontExport] = useState<string[] | null>(null);
  const [registryUpdates, setRegistryUpdates] = useState<RegistryUpdate[]>([]);
  const [registryNotice, setRegistryNotice] = useState("");
  const [pane, setPane] = useState<OverlayPane>(focus?.pane ?? "layout");
  const [seenFocus, setSeenFocus] = useState(focus?.token ?? 0);
  if (focus && focus.token !== seenFocus) {
    setSeenFocus(focus.token);
    setPane(focus.pane);
  }
  const [widgetLogs, setWidgetLogs] = useState<{ id: string; level: string; message: string }[]>([]);
  const [keyedPages, setKeyedPages] = useState<OverlayKeyedPages | null>(null);
  const draftRef = useRef(draft);
  const timer = useRef<number | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const [previewScale, setPreviewScale] = useState(1);
  draftRef.current = draft;

  useEffect(() => {
    const bridge = api();
    if (bridge) void bridge.overlayLayoutState().then((state) => setLayoutOn(state.active)).catch(() => undefined);
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => {
    const bridge = api();
    if (!bridge || typeof bridge.overlayKeyedUrls !== "function") return;
    let live = true;
    void bridge.overlayKeyedUrls().then((urls) => {
      if (live) setKeyedPages(urls);
    }).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [overlayUrl]);

  useEffect(() => {
    if (!layoutOn) return;
    const bridge = api();
    if (!bridge) return;
    let stop = false;
    let screenToken = 0;
    let obsToken = 0;
    let logToken = 0;
    let liveToken = 0;
    let latestLive: OverlayLayoutScreen["liveValues"];
    const applyScreen = (screen: OverlayLayoutScreen) => {
      setLayoutScreen((current) => (sameOverlayScreen(current, screen) ? current : screen));
    };
    const screenAt = ++screenToken;
    const obsAt = ++obsToken;
    const logAt = ++logToken;
    const liveAt = liveToken;
    void bridge.overlayLayoutScreen().then((screen) => {
      if (stop || screenAt !== screenToken) return;
      const next = liveToken === liveAt || !latestLive ? screen : { ...screen, liveValues: latestLive };
      applyScreen(next);
    }).catch(() => undefined);
    void bridge.obsConnection().then((status) => {
      if (!stop && obsAt === obsToken) setObs(status);
    }).catch(() => undefined);
    void bridge.overlayWidgetLogs().then((rows) => {
      if (!stop && logAt === logToken) setWidgetLogs(rows);
    }).catch(() => undefined);
    const unsubscribe = bridge.onEvent((event) => {
      if (stop) return;
      if (event.type === "overlay-screen") {
        screenToken += 1;
        liveToken += 1;
        latestLive = event.screen.liveValues;
        applyScreen(event.screen);
      } else if (event.type === "overlay-live") {
        liveToken += 1;
        latestLive = event.liveValues;
        setLayoutScreen((current) => {
          if (!current) return current;
          const next = { ...current, liveValues: event.liveValues };
          return sameOverlayScreen(current, next) ? current : next;
        });
      } else if (event.type === "obs-connection") {
        obsToken += 1;
        setObs(event.obs);
      } else if (event.type === "widget-logs") {
        logToken += 1;
        setWidgetLogs(event.logs);
      }
    });
    return () => {
      stop = true;
      unsubscribe();
    };
  }, [layoutOn]);

  const links = overlayLinks(overlayUrl);
  const combinedUrl = keyedPages?.combined ?? links.combined;
  const previewUrl = withEditor(combinedUrl);
  const rect = chatBoxRect(draft.box);
  const allowed = enabledIds ?? visiblePlatforms().map((entry) => entry.id);
  const visibleMessages = messages.filter((message) => allowed.includes(message.platform));
  const samples = SAMPLES.filter((message) => allowed.includes(message.platform)).map((message) => ({ ...message, timestamp: Date.now() }));
  const source = visibleMessages.length > 0 ? visibleMessages : samples;
  const lines = projectChatOverlay(source, draft, Date.now(), undefined, undefined, authorIdentity);
  const flow = chatFlow(draft.direction);

  useLayoutEffect(() => {
    const log = logRef.current;
    if (!log) return;
    log.scrollTop = flow.scrollToEnd ? log.scrollHeight : 0;
  }, [flow.scrollToEnd, lines, rect.left, rect.top, rect.width, rect.height]);

  useLayoutEffect(() => {
    const node = previewRef.current;
    if (!node) return;
    const apply = () => {
      const width = node.clientWidth;
      if (width > 0) setPreviewScale(width / 1920);
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(node);
    return () => observer.disconnect();
  }, [layoutOn]);

  function edit(patch: Partial<ChatOverlayStyle>, users?: string) {
    const next = { ...draftRef.current, ...patch };
    setDraft(next);
    if (users !== undefined) setUsersText(users);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      void persist(next);
    }, 200);
  }

  async function persist(next: ChatOverlayStyle): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      const saved = await bridge.saveChatPreset(next);
      const live = draftRef.current;
      onFile({
        ...saved,
        presets: saved.presets.map((item) => (item.id === live.id ? live : item)),
      });
      setError(null);
      if (layoutOn) setLayoutScreen(await bridge.overlayLayoutScreen());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the overlay.");
    }
  }

  async function commitWidget(widgetId: string, transform: WidgetTransform): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      const next = await bridge.commitOverlayWidget(widgetId, transform);
      setLayoutScreen(next);
      setLayoutOn(next.active);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not move that widget.");
      throw err;
    }
  }

  function previewWidget(widgetId: string, transform: WidgetTransform): void {
    const bridge = api();
    if (!bridge) return;
    void bridge.previewOverlayWidget(widgetId, transform, liveDrag).catch(() => undefined);
  }

  function showScreen(next: OverlayLayoutScreen): void {
    setLayoutScreen(next);
    setLayoutOn(next.active);
    setError(null);
  }

  async function patchWidget(widgetId: string, patch: { locked?: boolean; hidden?: boolean }): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      showScreen(await bridge.patchOverlayWidget(widgetId, patch));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update that widget.");
      throw err;
    }
  }

  async function saveStack(order: StackRow[]): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      showScreen(await bridge.saveOverlayStack(order));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reorder the layers.");
      throw err;
    }
  }

  async function saveCanvas(patch: OverlayCanvasPatch): Promise<ResolvedLayout | null> {
    const bridge = api();
    if (!bridge) return null;
    try {
      const next = await bridge.setOverlayCanvas(patch);
      showScreen(next);
      return next.layout;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the canvas.");
      return null;
    }
  }

  async function useEverywhere(widgetId: string): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      showScreen(await bridge.useOverlayPositionEverywhere(widgetId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not use that position on every layout.");
      throw err;
    }
  }

  async function showLayout(layoutId: string): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      showScreen(await bridge.showOverlayLayout(layoutId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not show that layout.");
    }
  }

  async function copyLayout(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      showScreen(await bridge.copyOverlayLayout());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not duplicate that layout.");
    }
  }

  async function savePrimary(platform: "twitch" | "youtube" | "kick" | "rumble"): Promise<void> {
    const bridge = api();
    const layoutId = layoutScreen?.layout?.id;
    if (!bridge || !layoutId) return;
    try {
      showScreen(await bridge.setOverlayPrimary(layoutId, platform));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the primary platform.");
    }
  }

  async function saveScenes(patch: { defaultLayoutId?: string; transition?: "cut" | "fade"; fadeMs?: number; map?: SceneMap["map"] }): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      showScreen(await bridge.saveOverlayScenes(patch));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the scene map.");
    }
  }

  async function duplicateWidget(widgetId: string): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      showScreen(await bridge.duplicateOverlayWidget(widgetId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not duplicate that widget.");
    }
  }

  async function addWidget(type: string): Promise<ResolvedWidget | null> {
    const bridge = api();
    if (!bridge) return null;
    try {
      const before = new Set(layoutScreen?.layout?.widgets.map((item) => item.id) ?? []);
      const next = await bridge.addOverlayWidget(type);
      showScreen(next);
      return next.layout?.widgets.find((item) => !before.has(item.id)) ?? null;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add that widget.");
      return null;
    }
  }

  async function removeWidget(widgetId: string): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      showScreen(await bridge.removeOverlayWidget(widgetId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete that widget.");
      throw err;
    }
  }

  async function restoreWidget(widget: ResolvedWidget): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      showScreen(await bridge.restoreOverlayWidget(widget));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not restore that widget.");
      throw err;
    }
  }

  async function saveWidgetSettings(widgetId: string, settings: Record<string, unknown>): Promise<Record<string, unknown> | void> {
    const bridge = api();
    if (!bridge) return;
    try {
      const next = await bridge.saveOverlayWidgetSettings(widgetId, settings);
      showScreen(next);
      return next.layout?.widgets.find((item) => item.id === widgetId)?.settings;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save those settings.");
      throw err;
    }
  }

  async function resetGoal(widgetId: string): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      showScreen(await bridge.resetOverlayGoal(widgetId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reset that goal.");
      throw err;
    }
  }

  async function commandTimer(widgetId: string, command: "start" | "pause" | "reset"): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      await bridge.commandOverlayTimer(widgetId, command);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update that timer.");
      throw err;
    }
  }

  async function pickMedia(kind: "image" | "video" | "sound"): Promise<string | null> {
    const bridge = api();
    if (!bridge) return null;
    try {
      const picked = await bridge.pickOverlayMedia(kind);
      setError(null);
      return picked?.mediaId ?? null;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not use that file.");
      return null;
    }
  }

  async function addPackage(packageId: string, version: string): Promise<ResolvedWidget | null> {
    const bridge = api();
    if (!bridge) return null;
    try {
      const before = new Set(layoutScreen?.layout?.widgets.map((item) => item.id) ?? []);
      const next = await bridge.addOverlayPackage(packageId, version);
      showScreen(next);
      setError(null);
      return next.layout?.widgets.find((item) => item.packageId === packageId && !before.has(item.id)) ?? null;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add that package.");
      return null;
    }
  }

  async function checkRegistries(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      const result = await bridge.checkOverlayRegistries();
      setRegistryUpdates(result.updates);
      setRegistryNotice(result.notice);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not check for updates.");
    }
  }

  async function inspectPackage(load: () => Promise<PackageConfirmView | null>): Promise<void> {
    try {
      const view = await load();
      setPackageConfirm(view);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That package was refused.");
    }
  }

  async function acceptPackage(acknowledged: boolean): Promise<void> {
    const bridge = api();
    if (!bridge || !packageConfirm) return;
    try {
      showScreen(await bridge.acceptOverlayPackage(packageConfirm.token, acknowledged));
      setRegistryUpdates((current) => current.filter((item) => item.id !== packageConfirm.id));
      setPackageConfirm(null);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That package was refused.");
    }
  }

  async function cancelPackage(): Promise<void> {
    const bridge = api();
    const token = packageConfirm?.token;
    setPackageConfirm(null);
    if (!bridge || !token) return;
    try {
      await bridge.cancelOverlayPackage(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel that package.");
    }
  }

  async function previewTest(kind: string, onStream: boolean): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      await bridge.previewOverlayTest(kind, onStream);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send that preview.");
    }
  }

  function choose(id: string): void {
    const preset = file.presets.find((item) => item.id === id) ?? file.presets.find((item) => item.id === draft.id);
    if (!preset) return;
    if (timer.current) window.clearTimeout(timer.current);
    void persist(draftRef.current);
    setSelected(preset.id);
    setDraft(preset);
    setUsersText(preset.hiddenUsers.join("\n"));
  }

  async function addPreset(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      const saved = await bridge.createChatPreset(newName, draft.id);
      onFile(saved);
      const created = saved.presets[saved.presets.length - 1];
      if (created) {
        setSelected(created.id);
        setDraft(created);
        setUsersText(created.hiddenUsers.join("\n"));
      }
      setNewName("");
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add that preset.");
    }
  }

  async function removePreset(): Promise<void> {
    const bridge = api();
    if (!bridge || draft.id === "default") return;
    try {
      const saved = await bridge.deleteChatPreset(draft.id);
      onFile(saved);
      const next = saved.presets[0];
      if (next) {
        setSelected(next.id);
        setDraft(next);
        setUsersText(next.hiddenUsers.join("\n"));
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete that preset.");
    }
  }

  async function confirmAdopt(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      await bridge.adoptOverlayLayout(layoutPreset);
      setLayoutOn(true);
      setLayoutAsk(false);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not turn on the layout editor.");
    }
  }

  return (
    <section className="overlay-page">
      <header className="redeem-bar">
        <div>
          <h2>Overlay</h2>
        </div>
      </header>
      <nav className="overlay-nav" aria-label="Overlay sections" data-testid="overlay-nav">
        {OVERLAY_PANES.map((item) => (
          <button
            key={item.id}
            type="button"
            className={pane === item.id ? "text-button on" : "text-button"}
            aria-current={pane === item.id ? "page" : undefined}
            data-testid={`overlay-tab-${item.id}`}
            onClick={() => setPane(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>
      {error ? <p className="form-error">{error}</p> : null}

      <div className="overlay-pane" hidden={pane !== "layout"} data-testid="overlay-pane-layout">
        <div className="overlay-top">
          <OverlayAddress url={combinedUrl} keyed={keyedPages} listening={overlayListening} onPort={onOverlayPort} />
          {layoutOn && layoutScreen?.scenes ? (
            <OverlayScenePanel
              url={combinedUrl}
              layouts={layoutScreen.layouts}
              activeId={layoutScreen.layout?.id ?? ""}
              primaryPlatform={layoutScreen.layout?.primaryPlatform ?? "twitch"}
              scenes={layoutScreen.scenes}
              obs={obs}
              onShowLayout={showLayout}
              onPrimary={savePrimary}
              onCopyLayout={copyLayout}
              onScenes={saveScenes}
              onOpenObsSettings={onOpenObsSettings}
            />
          ) : null}
        </div>
          {layoutOn ? (
            <p>Layout editor is on. Refresh the browser source once in OBS.</p>
          ) : layoutAsk ? (
            <div className="layout-adopt" data-testid="layout-adopt">
              <label>
                Preset
                <select value={layoutPreset} onChange={(event) => setLayoutPreset(event.target.value)}>
                  {file.presets.map((preset) => (
                    <option key={preset.id} value={preset.id}>{preset.name}</option>
                  ))}
                </select>
              </label>
              <div className="form-actions">
                <button type="button" onClick={() => void confirmAdopt()}>Move things around</button>
                <button type="button" className="ghost" onClick={() => setLayoutAsk(false)}>Cancel</button>
              </div>
              <AdoptConfirm url={combinedUrl} />
            </div>
          ) : (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setLayoutPreset(draft.id);
                setLayoutAsk(true);
              }}
            >
              Move things around
            </button>
          )}


        {layoutOn && layoutScreen?.layout ? (
          <>
          {packageConfirm ? null : (
            <OptionalCountLayoutNotes
              widgets={layoutScreen.layout.widgets}
              packagePermissions={(layoutScreen.packages ?? []).map((item) => item.permissions)}
              twitchScopes={twitchScopes}
              youtubeScopes={youtubeScopes}
              notices={countNotices}
              onAllow={onAllowCount}
            />
          )}
          <OverlayCanvas
            fonts={installed}
            onOpenAlerts={onOpenAlerts}
            selectType={focus?.pane === "layout" ? focus.widgetType ?? null : null}
            selectToken={focus?.token ?? 0}
            layout={layoutScreen.layout}
            previewUrl={previewUrl}
            liveDrag={liveDrag}
            onLiveDrag={setLiveDrag}
            onCommit={commitWidget}
            onPreview={previewWidget}
            onSettle={() => {
              const bridge = api();
              if (bridge) void bridge.settleOverlayDrag();
            }}
            onPresence={patchWidget}
            onStack={saveStack}
            onCanvas={saveCanvas}
            onDuplicate={duplicateWidget}
            onUseEverywhere={useEverywhere}
            onAdd={addWidget}
            onRemove={removeWidget}
            onRestore={restoreWidget}
            liveValues={layoutScreen.liveValues}
            onSettings={saveWidgetSettings}
            onGoalReset={resetGoal}
            onTimer={commandTimer}
            onPickMedia={pickMedia}
            onPreviewTest={previewTest}
            onPreviewAudio={(on) => {
              const bridge = api();
              if (!bridge) return;
              void bridge.previewOverlayAudio(on).catch((err: unknown) => {
                setError(err instanceof Error ? err.message : "Could not change preview audio.");
              });
            }}
            onWidgetButton={(widgetId, fieldId) => {
              const bridge = api();
              if (!bridge) return;
              void bridge.pressOverlayWidgetButton(widgetId, fieldId).catch((err: unknown) => {
                setError(err instanceof Error ? err.message : "Could not press that button.");
              });
            }}
            widgetLogs={widgetLogs}
            packages={layoutScreen.packages ?? []}
            onAddPackage={addPackage}
            onImportFile={() => {
              const bridge = api();
              return bridge ? inspectPackage(() => bridge.inspectOverlayPackageFile()) : Promise.resolve();
            }}
            onImportFolder={() => {
              const bridge = api();
              return bridge ? inspectPackage(() => bridge.inspectOverlayPackageFolder()) : Promise.resolve();
            }}
            onImportUrl={(url, digest) => {
              const bridge = api();
              return bridge ? inspectPackage(async () => bridge.inspectOverlayPackageUrl(url, digest)) : Promise.resolve();
            }}
            registryUpdates={registryUpdates}
            registryNotice={registryNotice}
            onCheckRegistries={checkRegistries}
            onReviewUpdate={(packageId) => {
              const bridge = api();
              return bridge ? inspectPackage(async () => bridge.reviewOverlayRegistryPackage(packageId)) : Promise.resolve();
            }}
            onExportLayout={async () => {
              const bridge = api();
              if (!bridge) return;
              try {
                const fonts = await bridge.layoutExportFonts();
                if (fonts.length === 0) {
                  await bridge.exportOverlayLayoutPackage(false);
                  setFontExport(null);
                } else {
                  setFontExport(fonts.map((font) => font.family));
                }
                setError(null);
              } catch (err) {
                setError(err instanceof Error ? err.message : "Could not export that layout.");
              }
            }}
            onExportWidget={async (widgetId) => {
              const bridge = api();
              if (!bridge) return;
              try {
                await bridge.exportOverlayWidgetPackage(widgetId);
                setError(null);
              } catch (err) {
                setError(err instanceof Error ? err.message : "Could not export that widget.");
              }
            }}
          />
          </>
        ) : (
          <p className="form-note">Move things around to place widgets on the canvas. Chat look still edits the preset.</p>
        )}
        {packageConfirm ? (
          <OverlayPackageConfirm view={packageConfirm} onAccept={acceptPackage} onCancel={() => void cancelPackage()} />
        ) : null}
        {fontExport ? (
          <LayoutFontExport
            families={fontExport}
            onExport={(includeFonts) => {
              const families = fontExport;
              setFontExport(null);
              const bridge = api();
              if (!bridge) return;
              void bridge.exportOverlayLayoutPackage(includeFonts).then(() => {
                setError(null);
              }).catch((err: unknown) => {
                setFontExport(families);
                setError(err instanceof Error ? err.message : "Could not export that layout.");
              });
            }}
            onCancel={() => setFontExport(null)}
          />
        ) : null}
      </div>

      <div className="overlay-pane" hidden={pane !== "look"} data-testid="overlay-pane-look">
        <div className="overlay-layout">
        <form
          className="overlay-form"
          onSubmit={(event) => {
            event.preventDefault();
            void persist(draft);
          }}
        >
          <label>
            Preset
            <select value={selected} onChange={(event) => choose(event.target.value)}>
              {file.presets.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {presetOptionLabel(preset.name, preset.id)}
                </option>
              ))}
            </select>
          </label>
          <div className="file-row">
            <input
              value={newName}
              placeholder="New preset name"
              onChange={(event) => setNewName(event.target.value)}
            />
            <button type="button" className="ghost" onClick={() => void addPreset()}>
              Add
            </button>
            <button type="button" className="ghost" disabled={draft.id === "default"} onClick={() => void removePreset()}>
              Delete
            </button>
          </div>
          <label>
            Name
            <input value={draft.name} onChange={(event) => edit({ name: event.target.value })} />
          </label>
          <FontPicker
            fonts={installed}
            value={draft.fontId}
            smoothing={draft.smoothing !== false}
            onFont={(fontId) => edit({ fontId })}
            onSmoothing={(smoothing) => edit({ smoothing })}
          />
          <SliderField label={`Font size (${draft.fontSize}px)`} min={12} max={72} testId="chat-look-font-size" value={String(draft.fontSize)} showValue={false} onDraft={(next) => edit({ fontSize: Number(next) })} />
          <div className="color-row">
            <ColorField label="Text" value={draft.textColor} onChange={(textColor) => edit({ textColor })} />
            <ColorField label="Name" value={draft.nameColor} onChange={(nameColor) => edit({ nameColor })} />
            <ColorField label="Pill" value={draft.backgroundColor} onChange={(backgroundColor) => edit({ backgroundColor })} />
          </div>
          <CheckRow checked={draft.useAuthorColor} onChange={(useAuthorColor) => edit({ useAuthorColor })}>
            Use each chatter's own name color
          </CheckRow>
          <label>
            Background
            <select value={draft.background} onChange={(event) => edit({ background: event.target.value === "none" ? "none" : "pill" })}>
              <option value="none">None</option>
              <option value="pill">Per-message pill</option>
            </select>
          </label>
          <SliderField label={`Pill opacity (${Math.round(draft.backgroundOpacity * 100)}%)`} min={0} max={100} value={String(Math.round(draft.backgroundOpacity * 100))} showValue={false} onDraft={(next) => edit({ backgroundOpacity: Number(next) / 100 })} />
          <CheckRow checked={draft.outline} onChange={(outline) => edit({ outline })}>
            Text outline
          </CheckRow>
          <CheckRow checked={draft.shadow} onChange={(shadow) => edit({ shadow })}>
            Text shadow
          </CheckRow>
          <div className="field-pair">
            <label>
              <span>Max messages</span>
              <span className="field-help">Shown at once</span>
              <input type="number" min={1} max={40} value={draft.maxMessages} onChange={(event) => edit({ maxMessages: Number(event.target.value) })} />
            </label>
            <label>
              <span>Lifetime</span>
              <span className="field-help">0 means a message stays.</span>
              <input type="number" min={0} max={600} value={draft.lifetimeSeconds} onChange={(event) => edit({ lifetimeSeconds: Number(event.target.value) })} />
            </label>
          </div>
          <label>
            Message anchor
            <select
              value={draft.direction}
              onChange={(event) => {
                const value = event.target.value;
                edit({ direction: value === "top" || value === "down" ? value : "bottom" });
              }}
            >
              <option value="bottom">Newest at the bottom</option>
              <option value="down">Newest at the bottom, filling down</option>
              <option value="top">Newest at the top</option>
            </select>
          </label>
          {layoutOn ? (
            <p className="form-note">The canvas sets this preset's box. Font, colors, and filters still save here.</p>
          ) : (
            <ChatBoxControls box={draft.box} onChange={(box) => edit({ box })} />
          )}
          <CheckRow checked={draft.showPlatformIcons} onChange={(showPlatformIcons) => edit({ showPlatformIcons })}>
            Platform icons
          </CheckRow>
          <CheckRow checked={draft.showBadges} onChange={(showBadges) => edit({ showBadges })}>
            Badges
          </CheckRow>
          <CheckRow checked={draft.hideCommands} onChange={(hideCommands) => edit({ hideCommands })}>
            Hide messages starting with !
          </CheckRow>
          <CheckRow
            id="overlay-hide-own"
            checked={draft.hideOwnMessages === true}
            title="Hides your Twitch and YouTube messages on this overlay, including bot posts from those channel accounts. The match uses the account and the broadcaster or owner badge, so a handle change still hides them. The chat boxes in the app keep showing them."
            onChange={(hideOwnMessages) => edit({ hideOwnMessages })}
          >
            Hide my own messages
          </CheckRow>
          <p className="form-note">Hides your own messages on this overlay.</p>
          <label>
            Hidden users, one per line
            <textarea
              rows={6}
              value={usersText}
              onChange={(event) => {
                const text = event.target.value;
                edit(
                  { hiddenUsers: text.split(/\n+/).map((line) => line.trim()).filter(Boolean) },
                  text,
                );
              }}
            />
          </label>
          <p className="form-note">Nightbot and StreamElements are already hidden. Add a speech bot’s name if it posts in chat.</p>
        </form>
          {layoutOn ? (
            <p className="form-note">The canvas on Layout sets this preset's box.</p>
          ) : (
        <div className="overlay-preview-wrap">
          <p className="form-note" data-testid="chat-look-preview-caption" title={messages.length > 0 ? undefined : "Nightbot and !play are in the sample so you can see them drop out."}>Preview. {messages.length > 0 ? "Your live chat, with this preset's filters." : "Sample lines until chat arrives."}</p>
          <div
            ref={previewRef}
            className="overlay-preview"
            data-testid="chat-look-preview"
            aria-label="Chat overlay preview"
            style={{ ["--preview-scale" as string]: String(previewScale) }}
          >
            <div
              ref={logRef}
              className="overlay-log"
              style={{
                fontFamily: cssFamily(draft.fontId, installed, DEFAULT_FONT),
                fontSize: draft.fontSize * previewScale,
                color: draft.textColor,
                left: `${(rect.left / 1920) * 100}%`,
                top: `${(rect.top / 1080) * 100}%`,
                width: `${(rect.width / 1920) * 100}%`,
                height: `${(rect.height / 1080) * 100}%`,
                textAlign: "left",
                alignItems: rect.left + rect.width / 2 > 960 ? "flex-end" : "flex-start",
                justifyContent: flow.anchor === "end" ? "flex-end" : "flex-start",
                textShadow: overlayTextShadow(draft),
              }}
            >
              {lines.length === 0 ? <p className="overlay-empty">Nothing to show with these filters.</p> : null}
              {lines.map((line) => (
                <div
                  key={line.id}
                  className="overlay-row"
                  style={{
                    opacity: line.opacity,
                    justifyContent: "flex-start",
                    background: draft.background === "pill" ? hexToRgba(draft.backgroundColor, draft.backgroundOpacity) : "transparent",
                  }}
                >
                  {draft.showPlatformIcons ? (
                    <span className={`platform ${line.platform}`} title={line.platform === "twitch" ? "Twitch" : line.platform === "kick" ? "Kick" : line.platform === "rumble" ? "Rumble" : "YouTube"}>
                      {line.platform === "twitch" ? <TwitchMark /> : line.platform === "youtube" ? <YouTubeMark /> : line.platform === "rumble" ? "R" : "K"}
                    </span>
                  ) : null}
                  <div>
                    {line.notice ? <span className="notice">{line.notice}</span> : null}
                    {line.name ? (
                      <span className="name" style={{ color: line.nameColor }}>
                        {line.name}
                      </span>
                    ) : null}
                    {line.badges.map((badge) => (
                      <img
                        key={`${line.id}-${badge.url}`}
                        className="badge"
                        alt=""
                        src={badge.url}
                        onError={(event) => event.currentTarget.remove()}
                      />
                    ))}
                    {line.amount ? <span className="amount">{line.amount}</span> : null}
                    <span className={line.action ? "action" : undefined}>
                      {line.parts.map((part, index) =>
                        part.type === "emote" && part.url ? (
                          <img
                            key={`${line.id}-${index}`}
                            className="emote"
                            alt={part.text}
                            src={part.url}
                            onError={(event) => {
                              event.currentTarget.replaceWith(document.createTextNode(part.text));
                            }}
                          />
                        ) : (
                          <span key={`${line.id}-${index}`}>{part.text}</span>
                        ),
                      )}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
          )}
        </div>
      </div>

      <div className="overlay-pane" hidden={pane !== "audio"} data-testid="overlay-pane-audio">
        <VolumeMixer chatVolume={chatVolume} alertVolume={alertVolume} onChatVolume={(volume) => onChatVolume?.(volume)} />
      </div>
    </section>
  );
}

export function AdoptConfirm({ url }: { url: string }) {
  return (
    <p className="form-note" data-testid="layout-adopt-note">
      This writes chat, alerts, and speech into a layout at {url}, and Cancel writes nothing.
    </p>
  );
}

function presetOptionLabel(name: string, id: string): string {
  const label = name.trim();
  const key = id.trim();
  if (!key || key === "default" || label.toLowerCase() === key.toLowerCase() || label.toLowerCase().includes(key.toLowerCase())) return label;
  return `${label} (${key})`;
}

function boxSentence(box: ChatBox): string {
  const where =
    box.preset === "custom"
      ? "Chat uses a custom box."
      : box.preset === "full"
        ? "Chat fills the frame."
        : `Chat sits in the ${BOX_LABELS[box.preset].toLowerCase()}.`;
  return `${where} Messages stay left-aligned inside the box.`;
}

const BOX_LABELS: Record<ChatBoxPreset, string> = {
  "right-column": "Right column",
  "left-column": "Left column",
  "bottom-strip": "Bottom strip",
  full: "Full frame",
  custom: "Custom",
};

function ChatBoxControls({ box, onChange }: { box: ChatBox; onChange: (box: ChatBox) => void }) {
  const rect = chatBoxRect(box);
  return (
    <div className="placement">
      <label>
        Chat box
        <select
          value={box.preset}
          onChange={(event) => {
            const preset = event.target.value as ChatBoxPreset;
            if (preset === "custom") {
              onChange({
                ...box,
                preset,
                unit: "percent",
                x: Math.round((rect.left / 1920) * 1000) / 10,
                y: Math.round((rect.top / 1080) * 1000) / 10,
                width: Math.round((rect.width / 1920) * 1000) / 10,
                height: Math.round((rect.height / 1080) * 1000) / 10,
              });
              return;
            }
            onChange({ ...box, preset });
          }}
        >
          {CHAT_BOX_PRESETS.map((preset) => (
            <option key={preset} value={preset}>
              {BOX_LABELS[preset]}
            </option>
          ))}
        </select>
      </label>
      {box.preset !== "custom" && box.preset !== "full" && (
        <SliderField label={`Size ${box.sizePercent}%`} min={5} max={100} value={String(box.sizePercent)} showValue={false} onDraft={(next) => onChange({ ...box, sizePercent: Number(next) })} />
      )}
      {box.preset !== "custom" && (
        <SliderField label={`Edge margin ${box.marginPercent}%`} min={0} max={20} step={0.5} value={String(box.marginPercent)} showValue={false} onDraft={(next) => onChange({ ...box, marginPercent: Number(next) })} />
      )}
      {box.preset === "custom" && (
        <div className="custom-offset">
          <label>
            X
            <input value={String(box.x)} onChange={(event) => onChange({ ...box, x: Number(event.target.value) || 0 })} />
          </label>
          <label>
            Y
            <input value={String(box.y)} onChange={(event) => onChange({ ...box, y: Number(event.target.value) || 0 })} />
          </label>
          <label>
            Width
            <input value={String(box.width)} onChange={(event) => onChange({ ...box, width: Number(event.target.value) || 0 })} />
          </label>
          <label>
            Height
            <input value={String(box.height)} onChange={(event) => onChange({ ...box, height: Number(event.target.value) || 0 })} />
          </label>
          <label>
            Units
            <select value={box.unit} onChange={(event) => onChange({ ...box, unit: event.target.value === "px" ? "px" : "percent" })}>
              <option value="percent">Percent</option>
              <option value="px">Pixels</option>
            </select>
          </label>
        </div>
      )}
      <p className="count">{boxSentence(box)}</p>
    </div>
  );
}

/** The editor preview is the same keyed URL with one URL-API parameter added. */
function withEditor(url: string): string {
  try {
    const next = new URL(url);
    next.searchParams.set("editor", "1");
    return next.toString();
  } catch {
    return url;
  }
}
