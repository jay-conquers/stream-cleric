import { modAttention } from "../../shared/dashboard";
import { platformLabel } from "../../shared/platform/selection";
import type { ModAction } from "../../shared/types";

/**
 * The dashboard's mod attention panel: the newest entries from the same
 * private mod log the Bot panel's Moderation pane shows in full, for a
 * streamer who is their own mod and keeps the dashboard up while live.
 * Private to this window — these rows never go to an overlay. Acting on
 * anything still happens in Bot → Moderation; this panel is the glance,
 * not the tool. Warnings are in here: they arrive on channel.moderate
 * and the channel.warning topics, deduped to one entry per warning.
 */
export function ModAttentionPanel({
  modLog,
  onOpenModLog,
  unbanCount = 0,
}: {
  modLog: {
    actions: ModAction[];
    enabled: boolean;
    enabledIds?: readonly string[];
    twitchMissingReadScopes: boolean;
    youtubeConnected: boolean;
  };
  onOpenModLog: () => void;
  /** Pending Twitch unban requests. The queue itself lives in Bot → Moderation; this is only the count and the jump. */
  unbanCount?: number;
}) {
  const { actions, enabled, enabledIds, twitchMissingReadScopes, youtubeConnected } = modLog;
  const shown = enabledIds ? actions.filter((action) => enabledIds.includes(action.platform)) : actions;
  const attention = modAttention(shown);
  const showTwitchNote = twitchMissingReadScopes && (!enabledIds || enabledIds.includes("twitch"));
  const showYoutubeNote = youtubeConnected && (!enabledIds || enabledIds.includes("youtube"));
  return (
    <section className="dash-panel mod-attention" data-testid="dashboard-mod-attention">
      <div className="dash-panel-head">
        <h3>Mod attention</h3>
        <span className="private-tag">Private</span>
      </div>
      {!enabled ? (
        <p className="mod-attention-note">Mod log is off.</p>
      ) : attention.total === 0 ? (
        <p className="mod-attention-note">No moderation actions yet.</p>
      ) : (
        <>
          <p className="mod-attention-note">
            {attention.total} moderation action{attention.total === 1 ? "" : "s"} in the log.
          </p>
          <ol className="mod-attention-list">
            {attention.recent.map((action) => (
              <li key={action.id} className={`mod-entry action-${action.action}`}>
                <time dateTime={new Date(action.timestamp).toISOString()}>
                  {new Date(action.timestamp).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                </time>
                <span className="mod-platform">{platformLabel(action.platform)}</span>
                <p>{action.summary}</p>
              </li>
            ))}
          </ol>
        </>
      )}
      {showTwitchNote ? <p className="mod-attention-note">Log in again to record Twitch timeouts and bans.</p> : null}
      {showYoutubeNote ? (
        <p className="mod-attention-note">YouTube shows deletes and bans from this live chat.</p>
      ) : null}
      {unbanCount > 0 ? (
        <p className="mod-attention-note">
          {unbanCount} unban request{unbanCount === 1 ? "" : "s"} waiting for a decision.
        </p>
      ) : null}
      <div className="readiness-actions">
        <button type="button" className="ghost" onClick={onOpenModLog}>
          Open mod log
        </button>
        {unbanCount > 0 ? (
          <button type="button" className="ghost" onClick={onOpenModLog}>
            Review unban requests
          </button>
        ) : null}
      </div>
    </section>
  );
}
