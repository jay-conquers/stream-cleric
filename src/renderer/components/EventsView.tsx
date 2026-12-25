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

/**
 * One page, Alerts & Rewards: alerts, channel points, custom actions, and
 * sound timers, with Run actions at the top. A filter chip shows one group;
 * Alerts is the group the page opens on.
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
  const shown = chips.some((item) => item.id === filter) ? filter : "alerts";
  useEffect(() => {
    if (shown !== filter) onFilter(shown);
  }, [shown, filter, onFilter]);

  /** A chip shows its own group. Channel points needs Twitch on. */
  const groupShown = (id: EventsFilter) => shown === id && (id !== "channel-points" || twitchOn);

  return (
    <section className="panel events-page" data-testid="events">
      <h2>Alerts &amp; Rewards</h2>
      <div className="events-bar">
        <CheckRow id="events-run-actions" checked={actionsEnabled} onChange={onActions}>
          Run actions
        </CheckRow>
        <p className="switch-note">Turns custom actions on or off. Hiding Alerts &amp; Rewards does not change this.</p>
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
              // Switching away closes the Alerts editor, so its unsaved edits ask first.
              allowAskLeave(() => onFilter(item.id));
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
