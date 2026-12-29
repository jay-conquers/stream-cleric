import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import type { AlertsFile } from "../../shared/alerts";
import type { ActionsScreen, BotSnapshot } from "../../shared/api";
import {
  DASHBOARD_PANELS,
  dashboardChatSide,
  dashboardPanelShown,
  dashboardPanelSize,
  dashboardReadiness,
  dashboardSetup,
  dashboardSetupTitles,
  defaultDashboardLayout,
  moveDashboardPanel,
  platformConnectionLabel,
  readinessSummary,
  resolveDashboardOrder,
  setDashboardChatSide,
  setDashboardPanelShown,
  setDashboardPanelSize,
  swapDashboardPanels,
  visibleDashboardPanels,
  type DashboardLayoutSettings,
  type DashboardPanelId,
  type DashboardPanelSize,
} from "../../shared/dashboard";
import type { ObsStreamHealth } from "../../shared/obs-connection";
import type { HypeTrainView } from "../../shared/hype-train";
import type { DeskView } from "../../shared/desk-tabs";
import type { PollDraft, PollScreen } from "../../shared/polls";
import { plainIpcError } from "../../shared/ipc-error";
import { platformLabel } from "../../shared/platform/selection";
import type { StreamEditRequest, StreamEditResult } from "../../shared/stream-edit";
import type { AuthState, CategoryHit, ChatMessage, ConnectionStatus, ModAction, StreamInfo } from "../../shared/types";
import { api } from "../api";
import type { TtsPanel } from "../../shared/tts";
import type { AskScreen } from "../../shared/ask-desk";
import { AskActivityPanel } from "./AskActivityPanel";
import { ChatFeed, type ChatPinControls } from "./ChatFeed";
import { EventsPanel } from "./EventsPanel";
import { ModAttentionPanel } from "./ModAttentionPanel";
import type { OverlayFocus } from "./OverlayJump";
import { PollsView } from "./PollsView";
import { SetupGuide } from "./SetupGuide";
import { StreamHealthPanel } from "./StreamHealthPanel";
import { RumbleStreamCard } from "./StreamInfoCards";
import { TonightStrip } from "./TonightStrip";
import { StreamInfoView, type KickStreamContext, type YoutubeStreamContext } from "./StreamInfoView";
import type { DeskModerationAction, ModerationOffer } from "../../shared/moderation";

const PLATFORM_IDS = ["twitch", "youtube", "kick", "rumble"] as const;

/**
 * One band of the panel area: either a single wide panel (full width) or
 * a run of square panels split across the two independent columns.
 */
type DashboardBand =
  | { kind: "wide"; id: DashboardPanelId }
  | { kind: "columns"; left: DashboardPanelId[]; right: DashboardPanelId[] };

/**
 * Split the resolved panel order into bands for the two-column stack
 * (#905). A wide panel is a band of its own and spans the full width. A
 * run of square panels between wide panels is split in half by position —
 * not by measured height, so placement is deterministic and a panel only
 * changes column when the panels around it change: the first half stacks
 * down the left column, the second half down the right. The columns are
 * independent, so a short card never inherits its neighbour's height.
 * When the narrow media query folds to one column, the halves concatenate
 * back into exactly the resolved order.
 */
function dashboardBands(
  ids: readonly DashboardPanelId[],
  sizeOf: (id: DashboardPanelId) => DashboardPanelSize,
): DashboardBand[] {
  const bands: DashboardBand[] = [];
  let run: DashboardPanelId[] = [];
  const flush = (): void => {
    if (run.length === 0) return;
    const half = Math.ceil(run.length / 2);
    bands.push({ kind: "columns", left: run.slice(0, half), right: run.slice(half) });
    run = [];
  };
  for (const id of ids) {
    if (sizeOf(id) === "wide") {
      flush();
      bands.push({ kind: "wide", id });
    } else {
      run.push(id);
    }
  }
  flush();
  return bands;
}

/**
 * The desk's home screen: stream panels in the main area, the unified chat
 * column beside them. The chat column is here from the start so the
 * dashboard can stay up during a stream; Chat itself stays one click away
 * in the tab bar. The first panel is the go-live readiness check — a
 * pre-flight list, not analytics.
 *
 * The main area stacks bands of panels: each wide panel spans the whole
 * width, and runs of square panels sit in two independent columns that
 * stack at their own natural heights (a short panel never leaves dead
 * space because its neighbour is tall). Panels come from the registry in
 * `shared/dashboard.ts`, rendered in the streamer's saved order minus the
 * ones they turned off (Edit layout, top right); see `dashboardBands` for
 * the column split. The chat column is not a panel and never moves or
 * hides — only which side it sits on is the streamer's choice. The setup
 * guide is not a panel either.
 * Until a platform is connected it is the page, and the panels stay off —
 * except that a guide step which opens Stream info brings that one panel up.
 */
export function DashboardView({
  messages,
  enabledIds,
  offerFor,
  onModerate,
  pin,
  composer,
  status,
  auth,
  eventAlerts,
  stream,
  youtube,
  kick,
  onSaveStream,
  onSearchCategories,
  chatChannel,
  onStreamLogin,
  onStreamOpenSettings,
  onOpenExternal,
  onYoutubeLogin,
  onKickLogin,
  onOpenStreamInfo,
  focusStreamInfo = false,
  onStreamInfoFocusHandled,
  actions,
  onToggleActions,
  onAlertsChange,
  onOpenView,
  layout,
  onLayoutChange,
  modLog,
  onOpenModLog,
  unbanCount,
  obsHealth,
  hypeTrain,
  polls,
  onPollStart,
  onPollEnd,
  onPollCancel,
  onPollAnnounce,
  onPollShowGraph,
  onPollRerun,
  onOpenOverlay,
  onOpenPolls,
  focusQuickPoll = false,
  onQuickPollFocusHandled,
  focusSetupStep = false,
  onSetupFocusHandled,
}: {
  messages: ChatMessage[];
  enabledIds: readonly string[];
  offerFor: (message: ChatMessage) => ModerationOffer;
  onModerate: (message: ChatMessage, command: { action: DeskModerationAction; seconds?: number; reason?: string }) => Promise<void>;
  pin?: ChatPinControls;
  composer: ReactNode;
  status: ConnectionStatus;
  auth: AuthState;
  eventAlerts: AlertsFile | null;
  stream: StreamInfo | null;
  youtube: YoutubeStreamContext;
  kick: KickStreamContext;
  onSaveStream: (request: StreamEditRequest) => Promise<StreamEditResult>;
  onSearchCategories: (query: string, platform?: "twitch" | "kick") => Promise<CategoryHit[]>;
  /** The channel the desk reads chat as. The Stream info editor warns when the Twitch login differs. */
  chatChannel: string;
  onStreamLogin: () => void;
  onStreamOpenSettings: () => void;
  onOpenExternal?: (url: string) => void;
  onYoutubeLogin?: () => void;
  onKickLogin?: () => void;
  /** A jump to the Stream info panel from inside the dashboard: Quick actions, or the setup guide. */
  onOpenStreamInfo: () => void;
  /** True after a jump to the Stream info panel, until `onStreamInfoFocusHandled` clears it. */
  focusStreamInfo?: boolean;
  onStreamInfoFocusHandled?: () => void;
  actions: ActionsScreen | null;
  onToggleActions: (enabled: boolean) => void;
  onAlertsChange: (next: AlertsFile) => void;
  onOpenView: (view: DeskView) => void;
  layout: DashboardLayoutSettings | undefined;
  onLayoutChange: (next: DashboardLayoutSettings) => void;
  modLog: {
    actions: ModAction[];
    enabled: boolean;
    enabledIds?: readonly string[];
    twitchMissingReadScopes: boolean;
    youtubeConnected: boolean;
  };
  onOpenModLog: () => void;
  /** Pending Twitch unban requests; the mod attention panel shows the count with a jump to the queue. */
  unbanCount?: number;
  /** OBS stream health. Null while OBS is not connected — the health panel then renders nothing. */
  obsHealth: ObsStreamHealth | null;
  /** Current Twitch Hype Train, shown inside the tonight strip. Null when no train is running. */
  hypeTrain: HypeTrainView | null;
  polls: PollScreen | null;
  onPollStart: (draft: PollDraft) => Promise<void>;
  onPollEnd: () => Promise<void>;
  onPollCancel: () => Promise<void>;
  onPollAnnounce: (on: boolean) => Promise<void>;
  /** The panel's graph switch and its Recent polls "Run again": the handlers the Polls page used. */
  onPollShowGraph: (on: boolean) => Promise<void>;
  onPollRerun: (id: string) => Promise<void>;
  /** The panel's "Customize graph look" link opens the overlay's Poll widget. */
  onOpenOverlay?: (focus: OverlayFocus) => void;
  /** A jump to the polls panel from inside the dashboard: Quick actions. */
  onOpenPolls: () => void;
  /** True after a jump to the polls panel, until `onQuickPollFocusHandled` clears it. */
  focusQuickPoll?: boolean;
  onQuickPollFocusHandled?: () => void;
  /** After Skip on the platform picker, focus the first setup step. */
  focusSetupStep?: boolean;
  onSetupFocusHandled?: () => void;
}) {
  const [bot, setBot] = useState<BotSnapshot | null>(null);
  const [testBusy, setTestBusy] = useState(false);
  const [testError, setTestError] = useState("");
  const [testSent, setTestSent] = useState(false);
  /** Null follows the stream: expanded before going live, slim bar while live. */
  const [expandedChoice, setExpandedChoice] = useState<boolean | null>(null);
  const [editing, setEditing] = useState(false);
  /** The panel mid-drag, and the slot the pointer is currently over. Edit mode only. */
  const [draggingId, setDraggingId] = useState<DashboardPanelId | null>(null);
  const [dragOverId, setDragOverId] = useState<DashboardPanelId | null>(null);
  const [ttsPanel, setTtsPanel] = useState<TtsPanel | null>(null);
  const [ttsBusy, setTtsBusy] = useState(false);
  const [ttsError, setTtsError] = useState("");
  const [askScreen, setAskScreen] = useState<AskScreen | null>(null);
  const streamInfoRef = useRef<HTMLElement | null>(null);
  const quickPollRef = useRef<HTMLElement | null>(null);
  /**
   * The setup guide is the whole dashboard until a platform connects, and it
   * hides every panel. Its sign-in and title steps open Stream info, which is
   * a panel on this dashboard now: a jump from the guide brings that one panel
   * up beside it, and it stays until the guide steps aside.
   */
  const [guideShowsStreamInfo, setGuideShowsStreamInfo] = useState(false);

  // A jump to the Stream info panel (Quick actions, the setup guide) puts the
  // panel in view and moves the keyboard to it, then hands the flag back.
  useEffect(() => {
    if (!focusStreamInfo) return;
    const panel = streamInfoRef.current;
    if (panel) {
      panel.scrollIntoView?.({ block: "start" });
      panel.focus({ preventScroll: true });
    }
    // A panel the streamer turned off under Edit layout has nothing to focus.
    // The jump still counts as handled, so the next one fires again.
    onStreamInfoFocusHandled?.();
  }, [focusStreamInfo, onStreamInfoFocusHandled]);

  // A jump to the polls panel (Quick actions) puts the panel in view and moves
  // the keyboard to it, then hands the flag back.
  useEffect(() => {
    if (!focusQuickPoll) return;
    const panel = quickPollRef.current;
    if (panel) {
      panel.scrollIntoView?.({ block: "start" });
      panel.focus({ preventScroll: true });
    }
    // A panel the streamer turned off under Edit layout has nothing to focus.
    // The jump still counts as handled, so the next one fires again.
    onQuickPollFocusHandled?.();
  }, [focusQuickPoll, onQuickPollFocusHandled]);

  useEffect(() => {
    let stop = false;
    const unsubscribe = api()?.onEvent((event) => {
      if (!stop && event.type === "bot") setBot(event.snapshot);
    });
    void api()
      ?.botState()
      .then((next) => {
        if (!stop) setBot(next);
      })
      .catch(() => undefined);
    return () => {
      stop = true;
      unsubscribe?.();
    };
  }, []);

  // The engine switch is shared with the Ask sheet and the Speech page. Poll
  // the same panel those surfaces read so all three never disagree.
  useEffect(() => {
    const load = api()?.ttsState;
    if (!load) return;
    let gone = false;
    let timer = 0;
    const tick = (): void => {
      void load().then((next) => {
        if (!gone) setTtsPanel(next);
      }).catch(() => undefined);
    };
    const arm = (): void => {
      window.clearInterval(timer);
      timer = window.setInterval(tick, document.visibilityState === "hidden" ? 4000 : 1000);
    };
    tick();
    arm();
    document.addEventListener("visibilitychange", arm);
    return () => {
      gone = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", arm);
    };
  }, []);

  // Ask outcomes live in the main process. Poll the existing Ask screen so the
  // feed reflects the same in-process ring the Ask page sees.
  useEffect(() => {
    const load = api()?.askScreen;
    if (!load) return;
    let gone = false;
    let timer = 0;
    const tick = (): void => {
      void load().then((next) => {
        if (!gone) setAskScreen(next);
      }).catch(() => undefined);
    };
    const arm = (): void => {
      window.clearInterval(timer);
      timer = window.setInterval(tick, document.visibilityState === "hidden" ? 5000 : 2000);
    };
    tick();
    arm();
    document.addEventListener("visibilitychange", arm);
    return () => {
      gone = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", arm);
    };
  }, []);

  function toggleCharacterEngine(on: boolean): void {
    const bridge = api();
    if (!bridge) return;
    setTtsBusy(true);
    setTtsError("");
    void bridge.saveTtsSettings({ characterVoiceEngineEnabled: on }).then(
      (next) => {
        setTtsPanel(next);
        setTtsBusy(false);
      },
      (err: unknown) => {
        setTtsError(plainIpcError(err, "Could not change the character voice engine."));
        setTtsBusy(false);
      },
    );
  }

  const enabledAlertCount = eventAlerts?.alerts.filter((alert) => alert.enabled).length ?? 0;
  const alertsMuted = eventAlerts?.muted === true;
  const readiness = dashboardReadiness({ status, auth, enabledIds, bot, enabledAlertCount, alertsMuted });
  const setupTitles = dashboardSetupTitles(enabledIds, {
    twitch: stream?.title,
    youtube: status.youtube.title,
    kick: kick.title,
  });
  const guide = dashboardSetup({
    status,
    auth,
    enabledIds,
    bot: bot ? { connected: bot.connected } : null,
    enabledAlertCount,
    titles: setupTitles,
  });
  const guideOwnsPage = guide.show;
  const expanded = expandedChoice ?? !readiness.anyLive;
  const testAlert = eventAlerts?.alerts.find((alert) => alert.enabled) ?? null;
  const anyPlatformOn = PLATFORM_IDS.some((id) => enabledIds.includes(id));

  /** The setup guide hides every panel, so its Stream info steps bring that panel up before jumping to it. */
  function openStreamInfoFromGuide(): void {
    setGuideShowsStreamInfo(true);
    onOpenStreamInfo();
  }

  function sendTestAlert(): void {
    if (!testAlert) return;
    setTestBusy(true);
    setTestError("");
    setTestSent(false);
    void api()!
      .testEventAlert(testAlert)
      .then(
        () => {
          setTestBusy(false);
          setTestSent(true);
        },
        (err: unknown) => {
          setTestError(plainIpcError(err, "Could not play the test alert."));
          setTestBusy(false);
        },
      );
  }

  const panelNodes: Record<DashboardPanelId, ReactNode> = {
    "stream-health": obsHealth ? <StreamHealthPanel health={obsHealth} /> : null,
    tonight: (
      <TonightStrip
        status={status}
        stream={stream}
        enabledIds={enabledIds}
        messageCount={messages.length}
        actions={actions}
        onToggleActions={onToggleActions}
        eventAlerts={eventAlerts}
        onAlertsChange={onAlertsChange}
        hypeTrain={hypeTrain}
        characterEngineOn={ttsPanel ? ttsPanel.builtin.characterVoiceEngineEnabled !== false : undefined}
        characterEngineBusy={ttsBusy}
        characterEngineError={ttsError}
        onToggleCharacterEngine={toggleCharacterEngine}
      />
    ),
    readiness: (
      <section className="dash-panel readiness" data-testid="dashboard-readiness">
        <div className="dash-panel-head">
          <h3>{readiness.anyLive ? "On air" : "Before you go live"}</h3>
          {readiness.anyLive ? (
            <button type="button" className="ghost" onClick={() => setExpandedChoice(!expanded)}>
              {expanded ? "Hide checks" : "Show checks"}
            </button>
          ) : null}
        </div>
        <p className="readiness-summary" role="status">
          {readinessSummary(readiness)}
        </p>
        {expanded ? (
          <>
            <div className="readiness-actions">
              <button type="button" className="ghost" disabled={testBusy || !testAlert} onClick={sendTestAlert}>
                Send test alert
              </button>
              {testAlert ? null : <span className="form-note">Turn an alert on in Events to test one here.</span>}
              {testSent ? (
                <span className="form-note" role="status">
                  Test alert sent — check your overlay.
                </span>
              ) : null}
              {testError ? (
                <span className="form-note error" role="alert">
                  {testError}
                </span>
              ) : null}
            </div>
            <div className="readiness-cards">
              {PLATFORM_IDS.filter((id) => enabledIds.includes(id)).map((id) => {
                const side = status[id];
                const viewers =
                  typeof side.viewers === "number" && side.state === "live" ? `${side.viewers.toLocaleString("en-US")} watching` : "";
                return (
                  <article key={id} className={`platform-card state-${side.state}`}>
                    <header>
                      <i aria-hidden="true" />
                      <strong>{platformLabel(id)}</strong>
                      <span className="platform-card-state">{platformConnectionLabel(side.state)}</span>
                    </header>
                    <p>{side.detail || "Not connected."}</p>
                    {viewers ? <p className="platform-card-viewers">{viewers}</p> : null}
                  </article>
                );
              })}
            </div>
            <ul className="check-list">
              {readiness.items.map((item) => (
                <li key={item.id} className={item.ok ? "ok" : "todo"}>
                  <span className="check-mark" aria-hidden="true">
                    {item.ok ? "✓" : "○"}
                  </span>
                  <span className="check-label">{item.label}</span>
                  <span className="check-detail">{item.detail}</span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </section>
    ),
    "ask-activity": <AskActivityPanel screen={askScreen} />,
    "mod-log": <ModAttentionPanel modLog={modLog} onOpenModLog={onOpenModLog} unbanCount={unbanCount} />,
    // The panel is the one Stream info editor, the same one the retired page
    // showed. With no platform on it shows nothing at all, the same as the
    // compact cards it replaces.
    "stream-info": !anyPlatformOn ? null : (
      <section className="dash-panel" data-testid="dashboard-stream-info" tabIndex={-1} ref={streamInfoRef}>
        <StreamInfoView
          embedded
          auth={auth}
          stream={stream}
          chatChannel={chatChannel}
          enabledIds={enabledIds}
          youtube={youtube}
          kick={kick}
          onSave={onSaveStream}
          onSearch={onSearchCategories}
          onLogin={onStreamLogin}
          onOpenSettings={onStreamOpenSettings}
          onOpenExternal={onOpenExternal}
          onYoutubeLogin={onYoutubeLogin}
          onKickLogin={onKickLogin}
        />
        {enabledIds.includes("rumble") ? (
          <RumbleStreamCard rumble={{ title: status.rumble.title ?? "", categoryName: status.rumble.category ?? "" }} />
        ) : null}
      </section>
    ),
    events: <EventsPanel messages={messages} overlayUrl={status.overlay.urls.combined} onOpenView={onOpenView} onOpenStreamInfo={onOpenStreamInfo} onOpenPolls={onOpenPolls} />,
    // The panel is the one polls editor, the same one the retired Polls page
    // showed. The compact launcher is gone: presets, the custom duration, the
    // graph controls, and Recent polls are all here now.
    "quick-poll": (
      <section className="dash-panel" data-testid="dashboard-quick-poll" tabIndex={-1} ref={quickPollRef}>
        <PollsView
          embedded
          screen={polls}
          onStart={onPollStart}
          onEnd={onPollEnd}
          onCancel={onPollCancel}
          onAnnounce={onPollAnnounce}
          onShowGraph={onPollShowGraph}
          onRerun={onPollRerun}
          onOpenOverlay={onOpenOverlay}
        />
      </section>
    ),
  };

  const panelLabel = (id: DashboardPanelId): string => DASHBOARD_PANELS.find((panel) => panel.id === id)?.label ?? id;
  const orderedPanels = resolveDashboardOrder(layout);
  const chatSide = dashboardChatSide(layout);

  // Drag-and-drop reorder, Edit layout only. Native HTML5 drag events: the
  // dragged slot is dropped onto another slot, which swaps the two panels'
  // places in the order — every other panel stays where it is. The ↑/↓
  // buttons stay as the keyboard path and still move a panel one step.
  function dragStart(event: DragEvent<HTMLDivElement>, id: DashboardPanelId): void {
    setDraggingId(id);
    event.dataTransfer.setData("text/plain", id);
    event.dataTransfer.effectAllowed = "move";
  }
  function dragOver(event: DragEvent<HTMLDivElement>, id: DashboardPanelId): void {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (draggingId !== null && draggingId !== id) setDragOverId(id);
  }
  function dropOn(event: DragEvent<HTMLDivElement>, targetId: DashboardPanelId): void {
    event.preventDefault();
    const sourceId = event.dataTransfer.getData("text/plain") as DashboardPanelId;
    if (sourceId && sourceId !== targetId) {
      onLayoutChange(swapDashboardPanels(layout, sourceId, targetId));
    }
    setDraggingId(null);
    setDragOverId(null);
  }
  function dragEnd(): void {
    setDraggingId(null);
    setDragOverId(null);
  }

  const editBands = dashboardBands(orderedPanels, (id) => dashboardPanelSize(layout, id));
  const visiblePanels = visibleDashboardPanels(layout);
  const viewBands = dashboardBands(visiblePanels, (id) => dashboardPanelSize(layout, id));

  // One Edit-layout slot: the bar (label, Shown, size, ↑/↓) plus the panel.
  const renderSlot = (id: DashboardPanelId): ReactNode => {
    const index = orderedPanels.indexOf(id);
    const shown = dashboardPanelShown(layout, id);
    const size = dashboardPanelSize(layout, id);
    const slotClass = [
      "dash-slot",
      size === "wide" ? "is-wide" : "",
      shown ? "" : "is-hidden",
      dragOverId === id ? "drag-over" : "",
    ]
      .filter(Boolean)
      .join(" ");
    return (
      <div
        key={id}
        className={slotClass}
        draggable
        onDragStart={(event) => dragStart(event, id)}
        onDragOver={(event) => dragOver(event, id)}
        onDragLeave={() => {
          if (dragOverId === id) setDragOverId(null);
        }}
        onDrop={(event) => dropOn(event, id)}
        onDragEnd={dragEnd}
      >
        <div className="dash-slot-bar">
          <span className="dash-slot-label">{panelLabel(id)}</span>
          <label className="dash-slot-toggle">
            <input
              type="checkbox"
              checked={shown}
              onChange={(event) => onLayoutChange(setDashboardPanelShown(layout, id, event.target.checked))}
            />
            Shown
          </label>
          <button
            type="button"
            className="ghost"
            data-testid={`dash-slot-size-${id}`}
            aria-pressed={size === "wide"}
            onClick={() => onLayoutChange(setDashboardPanelSize(layout, id, size === "wide" ? "square" : "wide"))}
          >
            {size === "wide" ? "Wide" : "Square"}
          </button>
          <button
            type="button"
            className="ghost"
            aria-label={`Move ${panelLabel(id)} up`}
            disabled={index === 0}
            onClick={() => onLayoutChange(moveDashboardPanel(layout, id, -1))}
          >
            ↑
          </button>
          <button
            type="button"
            className="ghost"
            aria-label={`Move ${panelLabel(id)} down`}
            disabled={index === orderedPanels.length - 1}
            onClick={() => onLayoutChange(moveDashboardPanel(layout, id, 1))}
          >
            ↓
          </button>
        </div>
        {panelNodes[id] ?? (id === "stream-health" ? <p className="dashboard-note">Not showing right now — OBS is not connected.</p> : null)}
      </div>
    );
  };

  return (
    <div className={chatSide === "left" ? "workspace dashboard chat-left" : "workspace dashboard"}>
      <section className="dashboard-main">
        <div className="dash-panel-head">
          <h2 className="dashboard-title">Dashboard</h2>
          {guideOwnsPage ? null : (
            <button type="button" className="ghost" aria-expanded={editing} onClick={() => setEditing(!editing)}>
              {editing ? "Done" : "Edit layout"}
            </button>
          )}
        </div>
        {guideOwnsPage ? null : <p className="dashboard-note">Your stream at a glance.</p>}

        <SetupGuide
          setup={guide}
          // A guide step that names the dashboard means its Stream info panel:
          // the guide is already on the dashboard, so Open brings that panel up.
          onOpenView={(next) => (next === "dashboard" ? openStreamInfoFromGuide() : onOpenView(next))}
          focusFirstStep={focusSetupStep}
          onFocusHandled={onSetupFocusHandled}
        />

        {guideOwnsPage ? (
          guideShowsStreamInfo && dashboardPanelShown(layout, "stream-info") ? panelNodes["stream-info"] : null
        ) : editing ? (
          <>
            <div className="dash-layout-bar" data-testid="dashboard-layout-editor">
              <p className="dashboard-note">
                Move, resize, or turn panels off. Turning a panel off does not turn its feature off.
              </p>
              <div className="dash-chat-side" role="group" aria-label="Chat side">
                <span className="dash-chat-side-label">Chat:</span>
                <button
                  type="button"
                  className="ghost"
                  aria-pressed={chatSide === "left"}
                  onClick={() => onLayoutChange(setDashboardChatSide(layout, "left"))}
                >
                  Left
                </button>
                <button
                  type="button"
                  className="ghost"
                  aria-pressed={chatSide === "right"}
                  onClick={() => onLayoutChange(setDashboardChatSide(layout, "right"))}
                >
                  Right
                </button>
              </div>
              <button type="button" className="ghost" onClick={() => onLayoutChange(defaultDashboardLayout())}>
                Reset to default
              </button>
            </div>
            <div className="dash-grid">
              {editBands.map((band, bandIndex) =>
                band.kind === "wide" ? (
                  <div key={band.id} className="dash-band is-wide">
                    {renderSlot(band.id)}
                  </div>
                ) : (
                  <div key={`columns-${bandIndex}`} className="dash-band dash-band-columns">
                    <div className="dash-column">{band.left.map((id) => renderSlot(id))}</div>
                    <div className="dash-column">{band.right.map((id) => renderSlot(id))}</div>
                  </div>
                ),
              )}
            </div>
          </>
        ) : (
          <div className="dash-grid">
            {viewBands.map((band, bandIndex) =>
              band.kind === "wide" ? (
                <div key={band.id} className="dash-band is-wide">
                  <div className="dash-cell is-wide">{panelNodes[band.id]}</div>
                </div>
              ) : (
                <div key={`columns-${bandIndex}`} className="dash-band dash-band-columns">
                  <div className="dash-column">
                    {band.left.map((id) => (
                      <div key={id} className="dash-cell">
                        {panelNodes[id]}
                      </div>
                    ))}
                  </div>
                  <div className="dash-column">
                    {band.right.map((id) => (
                      <div key={id} className="dash-cell">
                        {panelNodes[id]}
                      </div>
                    ))}
                  </div>
                </div>
              ),
            )}
          </div>
        )}
      </section>
      <section className="chat-column dashboard-chat">
        <ChatFeed messages={messages} enabledIds={enabledIds} offerFor={offerFor} onModerate={onModerate} pin={pin} />
        {composer}
      </section>
    </div>
  );
}
