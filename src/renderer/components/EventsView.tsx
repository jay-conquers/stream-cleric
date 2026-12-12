import { useEffect } from "react";
import type { ActionsScreen } from "../../shared/api";
import type { AlertsFile } from "../../shared/alerts";
import { EVENTS_PANES, type EventsPane } from "../../shared/desk-tabs";
import type { RedeemSnapshot } from "../../shared/redeems";
import { ActionsView } from "./ActionsView";
import { CheckRow } from "./CheckRow";
import { EventAlertsView } from "./EventAlertsView";
import { RedeemsView } from "./RedeemsView";

/** One Events page: alerts, channel points, and custom actions, with Run actions at the top. */
export function EventsView({
  pane,
  twitchOn,
  actionsEnabled,
  actionsPaused,
  onPane,
  onActions,
  alerts,
  missingScopes,
  onAlerts,
  redeems,
  onLogin,
  actions,
  onActionsChange,
  overlayCount,
  overlayUrl,
}: {
  pane: EventsPane;
  twitchOn: boolean;
  actionsEnabled: boolean;
  actionsPaused: boolean;
  onPane: (pane: EventsPane) => void;
  onActions: (enabled: boolean) => void;
  alerts: AlertsFile | null;
  missingScopes: readonly string[];
  onAlerts: (screen: AlertsFile) => void;
  redeems: RedeemSnapshot | null;
  onLogin: () => void;
  actions: ActionsScreen | null;
  onActionsChange: (screen: ActionsScreen) => void;
  overlayCount: number;
  overlayUrl: string;
}) {
  const panes = EVENTS_PANES.filter((item) => item.id !== "channel-points" || twitchOn);
  const shown = panes.some((item) => item.id === pane) ? pane : "alerts";
  useEffect(() => {
    if (shown !== pane) onPane(shown);
  }, [shown, pane, onPane]);

  return (
    <section className="panel events-page" data-testid="events">
      <div className="events-bar">
        <CheckRow id="events-run-actions" checked={actionsEnabled} onChange={onActions}>
          Run actions
        </CheckRow>
        {actionsPaused ? <p className="count">Paused after too many in one minute.</p> : null}
      </div>
      <p className="form-note">Turns custom actions on or off. Hiding Events does not change this.</p>
      <nav className="events-sub" aria-label="Events" data-testid="events-sub">
        {panes.map((item) => (
          <button
            key={item.id}
            type="button"
            data-testid={`events-pane-${item.id}`}
            className={shown === item.id ? "text-button on" : "text-button"}
            aria-current={shown === item.id ? "page" : undefined}
            onClick={() => onPane(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>
      {shown === "alerts" && alerts ? (
        <EventAlertsView screen={alerts} missingScopes={missingScopes} onChange={onAlerts} />
      ) : null}
      {shown === "channel-points" && redeems ? (
        <RedeemsView state={redeems} onLogin={onLogin} />
      ) : null}
      {shown === "channel-points" && !redeems ? <p className="form-note">Channel points are still starting.</p> : null}
      {shown === "actions" && actions ? (
        <ActionsView state={actions} overlayCount={overlayCount} overlayUrl={overlayUrl} onChange={onActionsChange} />
      ) : null}
      {shown === "actions" && !actions ? <p className="form-note">Custom actions are still starting.</p> : null}
      {shown === "alerts" && !alerts ? <p className="form-note">Alerts are still starting.</p> : null}
    </section>
  );
}
