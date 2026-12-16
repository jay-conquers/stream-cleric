import { useEffect } from "react";
import type { ActionsScreen } from "../../shared/api";
import type { AlertsFile } from "../../shared/alerts";
import { EVENTS_PANES, type EventsPane } from "../../shared/desk-tabs";
import type { RedeemSnapshot } from "../../shared/redeems";
import { allowAskLeave } from "../ask-leave";
import { ActionsView } from "./ActionsView";
import { CheckRow } from "./CheckRow";
import { EventAlertsView } from "./EventAlertsView";
import { RedeemsView } from "./RedeemsView";
import { SubNav } from "./SubNav";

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
        <p className="switch-note">Turns custom actions on or off. Hiding Events does not change this.</p>
        {actionsPaused ? <p className="count">Paused after too many in one minute.</p> : null}
      </div>
      <SubNav
        label="Events"
        className="events-sub"
        testId="events-sub"
        items={panes}
        value={shown}
        itemTestId={(id) => `events-pane-${id}`}
        onChange={(id) => {
          if (id === shown) return;
          allowAskLeave(() => onPane(id));
        }}
      />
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
