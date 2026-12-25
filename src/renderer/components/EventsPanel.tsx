import { useEffect, useState } from "react";
import { api } from "../api";
import { formatRelativeTime, recentEvents } from "../../shared/dashboard";
import type { DeskView } from "../../shared/desk-tabs";
import { platformLabel } from "../../shared/platform/selection";
import type { ChatMessage } from "../../shared/types";

/**
 * The dashboard's quick actions and recent events. The actions are jumps
 * to the desk's own pages — the dashboard stays a home base, not a second
 * copy of every tool. The events feed reads the notice lines already in
 * the unified chat feed (follows, subs, raids, cheers, redemptions), so
 * there is no second event store to keep in sync.
 *
 * Stream info is a panel on this dashboard, not a page of its own. Its
 * button hands the jump to `onOpenStreamInfo`, which puts that panel in
 * view; without that it only makes sure the dashboard is open.
 *
 * Polls is a panel here too, and its button jumps the same way through
 * `onOpenPolls`.
 */
export function EventsPanel({
  messages,
  overlayUrl,
  onOpenView,
  onOpenStreamInfo,
  onOpenPolls,
}: {
  messages: ChatMessage[];
  overlayUrl: string;
  onOpenView: (view: DeskView) => void;
  onOpenStreamInfo?: () => void;
  onOpenPolls?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const events = recentEvents(messages);
  /** Ticks so the relative times stay honest while the dashboard sits open. */
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  function copyOverlayLink(): void {
    if (!navigator.clipboard) return;
    const bridge = api();
    const keyed = bridge ? bridge.overlayKeyedUrls().then((urls) => urls.combined).catch(() => overlayUrl) : Promise.resolve(overlayUrl);
    void keyed
      .then((url) => navigator.clipboard.writeText(url))
      .then(() => setCopied(true))
      .catch(() => undefined);
  }

  return (
    <section className="dash-panel" data-testid="dashboard-events">
      <div className="dash-panel-head">
        <h3>Quick actions</h3>
      </div>
      <div className="quick-actions">
        <button type="button" className="ghost" onClick={() => (onOpenStreamInfo ? onOpenStreamInfo() : onOpenView("dashboard"))}>
          Stream info
        </button>
        <button type="button" className="ghost" onClick={() => (onOpenPolls ? onOpenPolls() : onOpenView("dashboard"))}>
          Polls
        </button>
        <button type="button" className="ghost" onClick={() => onOpenView("events")}>
          Events &amp; alerts
        </button>
        <button type="button" className="ghost" onClick={() => onOpenView("bot")}>
          Bot
        </button>
        <button type="button" className="ghost" onClick={copyOverlayLink}>
          {copied ? "Overlay link copied" : "Copy overlay link"}
        </button>
      </div>
      <div className="dash-panel-head">
        <h3>Recent events</h3>
      </div>
      {events.length > 0 ? (
        <ul className="recent-events">
          {events.map((event) => (
            <li key={event.id}>
              <span className={`event-platform platform-${event.platform}`}>{platformLabel(event.platform)}</span>
              <span className="event-text">{event.text}</span>
              <span className="event-time">{formatRelativeTime(event.timestamp, now)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="dashboard-note">Nothing yet this session. Follows, subs, raids and cheers will land here as they happen.</p>
      )}
    </section>
  );
}
