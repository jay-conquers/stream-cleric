import { useEffect } from "react";
import type { ActionsScreen } from "../../shared/api";
import type { AlertsFile } from "../../shared/alerts";
import { EVENTS_FILTERS, type EventsFilter } from "../../shared/desk-tabs";
import type { RedeemSnapshot } from "../../shared/redeems";
import type { SoundTimersSnapshot } from "../../shared/sound-timers";
import { allowAskLeave } from "../ask-leave";
import { ActionsView } from "./ActionsView";
import { CheckRow } from "./CheckRow";
import { EventAlertsView } from "./EventAlertsView";
import type { OverlayFocus } from "./OverlayJump";
import { RedeemsView } from "./RedeemsView";
import { SoundTimersView } from "./SoundTimersView";

/** True when the Alerts group is on the page: on the Alerts chip and on All. */
function showsAlerts(filter: EventsFilter): boolean {
  return filter === "all" || filter === "alerts";
}

/**
 * One page, Alerts & sounds: alerts, channel points, custom actions, and
 * sound timers, with Run actions at the top. A filter chip shows one group;
 * All shows every group in that order, each with its own editor.
 */
export function EventsView({
  filter,
  twitchOn,
  actionsEnabled,
  actionsPaused,
  onFilter,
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
  soundTimers,
  onSoundTimers,
  onOpenOverlay,
}: {
  filter: EventsFilter;
  twitchOn: boolean;
  actionsEnabled: boolean;
  actionsPaused: boolean;
  onFilter: (filter: EventsFilter) => void;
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
  soundTimers: SoundTimersSnapshot | null;
  onSoundTimers: (state: SoundTimersSnapshot) => void;
  onOpenOverlay?: (focus: OverlayFocus) => void;
}) {
  const chips = EVENTS_FILTERS.filter((item) => item.id !== "channel-points" || twitchOn);
  const shown = chips.some((item) => item.id === filter) ? filter : "all";
  useEffect(() => {
    if (shown !== filter) onFilter(shown);
  }, [shown, filter, onFilter]);

  /** All shows every group there is; a filter shows its own. Channel points needs Twitch on. */
  const groupShown = (id: EventsFilter) => (shown === "all" || shown === id) && (id !== "channel-points" || twitchOn);

  return (
    <section className="panel events-page" data-testid="events">
      <h2>Alerts &amp; sounds</h2>
      <div className="events-bar">
        <CheckRow id="events-run-actions" checked={actionsEnabled} onChange={onActions}>
          Run actions
        </CheckRow>
        <p className="switch-note">Turns custom actions on or off. Hiding Alerts & sounds does not change this.</p>
        {actionsPaused ? <p className="count">Paused after too many in one minute.</p> : null}
      </div>
      <div className="alerts-filters" role="group" aria-label="Filter" data-testid="alerts-sounds-filters">
        {chips.map((item) => (
          <button
            key={item.id}
            type="button"
            className={shown === item.id ? "primary" : "ghost"}
            data-testid={`alerts-filter-${item.id}`}
            aria-pressed={shown === item.id}
            onClick={() => {
              if (item.id === shown) return;
              // The Alerts editor stays on the page between All and Alerts, so
              // its unsaved edits are kept. A switch that closes it asks first.
              if (showsAlerts(shown) && showsAlerts(item.id)) onFilter(item.id);
              else allowAskLeave(() => onFilter(item.id));
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      {groupShown("alerts") ? (
        alerts
          ? <EventAlertsView screen={alerts} missingScopes={missingScopes} onChange={onAlerts} />
          : <p className="form-note">Alerts are still starting.</p>
      ) : null}
      {groupShown("channel-points") ? (
        redeems
          ? <RedeemsView state={redeems} onLogin={onLogin} />
          : <p className="form-note">Channel points are still starting.</p>
      ) : null}
      {groupShown("actions") ? (
        actions
          ? <ActionsView state={actions} overlayCount={overlayCount} overlayUrl={overlayUrl} onChange={onActionsChange} />
          : <p className="form-note">Custom actions are still starting.</p>
      ) : null}
      {groupShown("sound-timers") ? (
        <SoundTimersView state={soundTimers} onChange={onSoundTimers} onOpenOverlay={onOpenOverlay} />
      ) : null}
    </section>
  );
}
