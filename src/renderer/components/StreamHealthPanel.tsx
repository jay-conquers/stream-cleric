import { useEffect, useState } from "react";
import { formatBitrate, formatDuration, streamHealthView } from "../../shared/dashboard";
import type { ObsStreamHealth } from "../../shared/obs-connection";

/**
 * The dashboard's stream health panel: the encoder numbers a streamer
 * panic-checks mid-stream — bitrate, dropped frames, duration — read
 * from the OBS connection the app already holds. The panel only exists
 * while OBS is connected (the dashboard renders nothing for it
 * otherwise). The OBS client stays read-only; this is a wider read of
 * the stream status it already receives, never a control.
 */
export function StreamHealthPanel({ health }: { health: ObsStreamHealth }) {
  const view = streamHealthView(health);
  /** Ticks once a second while live so the duration counts up between OBS polls. */
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!view.streaming) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [view.streaming]);

  const durationMs = view.durationMs === null ? null : view.durationMs + Math.max(0, now - health.at);
  const state = view.reconnecting ? "Reconnecting" : view.streaming ? "Live" : "Not streaming";

  return (
    <section className="dash-panel stream-health" data-testid="dashboard-stream-health">
      <div className="dash-panel-head">
        <h3>Stream health</h3>
        <span className="platform-card-state">{state}</span>
      </div>
      {view.streaming ? (
        <div className="tonight-stats">
          <div className="tonight-stat">
            <span className="tonight-label">Bitrate</span>
            <strong>{formatBitrate(view.bitrateKbps)}</strong>
            {view.bitrateRead ? <span className="stream-health-read">{view.bitrateRead}</span> : null}
          </div>
          <div className="tonight-stat">
            <span className="tonight-label">Dropped frames (OBS)</span>
            <strong>
              {view.skippedFrames === null ? "—" : view.skippedFrames.toLocaleString("en-US")}
              {view.skippedPct === null ? "" : ` (${view.skippedPct.toFixed(1)}%)`}
            </strong>
          </div>
          <div className="tonight-stat">
            <span className="tonight-label">Duration</span>
            <strong>{durationMs === null ? "—" : formatDuration(durationMs)}</strong>
          </div>
        </div>
      ) : (
        <p className="readiness-summary">OBS is connected, but not streaming.</p>
      )}
      <p className="stream-health-note">From your OBS output — this is the encoder, not a platform's own report.</p>
    </section>
  );
}
