import { useEffect, useState } from "react";
import { withAlertsMuted, type AlertsFile } from "../../shared/alerts";
import { CHARACTER_GPU_SHORT_NOTE } from "../../shared/character-voice";
import type { ActionsScreen } from "../../shared/api";
import { formatDuration, tonightStats } from "../../shared/dashboard";
import { plainIpcError } from "../../shared/ipc-error";
import type { HypeTrainView } from "../../shared/hype-train";
import type { ConnectionStatus, StreamInfo } from "../../shared/types";
import { api } from "../api";
import { CheckRow } from "./CheckRow";
import { CharacterEngineSwitch } from "./CharacterVoicePicker";

/**
 * The dashboard's tonight strip: how long the stream has been up, who is
 * watching on each platform, how many messages the desk has seen this
 * session, and the two switches a streamer reaches for mid-stream — run
 * actions (the same switch as the Events page) and all alerts. All alerts
 * is a mute: it saves `muted` on the alerts file and does not rewrite
 * each alert's enabled flag. Session facts only; there are no trends or
 * scores here by design.
 */
export function TonightStrip({
  status,
  stream,
  enabledIds,
  messageCount,
  actions,
  onToggleActions,
  eventAlerts,
  onAlertsChange,
  hypeTrain,
  characterEngineOn,
  characterEngineBusy,
  characterEngineError,
  onToggleCharacterEngine,
}: {
  status: ConnectionStatus;
  stream: StreamInfo | null;
  enabledIds: readonly string[];
  messageCount: number;
  actions: ActionsScreen | null;
  onToggleActions: (enabled: boolean) => void;
  eventAlerts: AlertsFile | null;
  onAlertsChange: (next: AlertsFile) => void;
  /** Live Hype Train read. Omitted or null renders no indicator. */
  hypeTrain?: HypeTrainView | null;
  /** Undefined while the speech panel loads, so the switch does not guess. */
  characterEngineOn?: boolean;
  characterEngineBusy?: boolean;
  characterEngineError?: string;
  onToggleCharacterEngine?: (on: boolean) => void;
}) {
  const stats = tonightStats({ status, stream, enabledIds });
  const [now, setNow] = useState(() => Date.now());
  const [alertsBusy, setAlertsBusy] = useState(false);
  const [alertsError, setAlertsError] = useState("");

  useEffect(() => {
    if (!stats.anyLive) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [stats.anyLive]);

  const alertsOn = eventAlerts != null && eventAlerts.muted !== true;

  function toggleAlerts(on: boolean): void {
    if (!eventAlerts) return;
    setAlertsBusy(true);
    setAlertsError("");
    const next = withAlertsMuted(eventAlerts, !on);
    void api()!
      .saveEventAlerts(next)
      .then(
        (saved) => {
          onAlertsChange(saved);
          setAlertsBusy(false);
        },
        (err: unknown) => {
          setAlertsError(plainIpcError(err, "Could not change the alerts."));
          setAlertsBusy(false);
        },
      );
  }

  return (
    <section className="dash-panel tonight" data-testid="dashboard-tonight">
      <div className="tonight-stats">
        <div className="tonight-stat">
          <span className="tonight-label">Uptime</span>
          <strong>{stats.anyLive ? (stats.liveSince !== null ? formatDuration(now - stats.liveSince) : "Live") : "Not live"}</strong>
        </div>
        {stats.platforms.map((row) => (
          <div className="tonight-stat" key={row.id}>
            <span className="tonight-label">{row.label} viewers</span>
            <strong>{row.live && row.viewers !== null ? row.viewers.toLocaleString("en-US") : "—"}</strong>
          </div>
        ))}
        <div className="tonight-stat">
          <span className="tonight-label">Messages this session</span>
          <strong>{messageCount.toLocaleString("en-US")}</strong>
        </div>
      </div>
      {hypeTrain ? (
        <p className="hype-train-line" role="status">
          <strong>Hype Train</strong> — Level {hypeTrain.level}
          {hypeTrain.record ? <span className="hype-train-record"> New all-time record!</span> : null}
        </p>
      ) : null}
      <div className="tonight-toggles">
        <CheckRow id="tonight-run-actions" checked={actions?.enabled === true} disabled={!actions} onChange={onToggleActions}>
          Run actions
        </CheckRow>
        <CheckRow id="tonight-all-alerts" checked={alertsOn} disabled={!eventAlerts || alertsBusy} onChange={toggleAlerts}>
          All alerts
        </CheckRow>
        <CharacterEngineSwitch
          id="tonight-character-engine"
          testId="tonight-character-engine"
          checked={characterEngineOn === true}
          disabled={characterEngineOn === undefined || characterEngineBusy === true || !onToggleCharacterEngine}
          onToggle={(on) => onToggleCharacterEngine?.(on)}
        />
        {actions?.paused && actions.enabled !== true ? <span className="form-note">Actions paused after too many in one minute.</span> : null}
        {alertsError ? (
          <span className="form-note error" role="alert">
            {alertsError}
          </span>
        ) : null}
        {characterEngineError ? (
          <span className="form-note error" role="alert">
            {characterEngineError}
          </span>
        ) : null}
      </div>
      <p className="switch-note">Run actions turns custom actions on or off.</p>
      <p className="switch-note">All alerts mutes the overlay. It does not change which alerts you left on.</p>
      <p className="switch-note">{CHARACTER_GPU_SHORT_NOTE}</p>
    </section>
  );
}
