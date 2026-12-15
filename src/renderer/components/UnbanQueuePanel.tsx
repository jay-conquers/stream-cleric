import { useState } from "react";
import { api } from "../api";
import { RESOLUTION_TEXT_MAX, type UnbanDecision, type UnbanRequest } from "../../shared/unban-requests";

/**
 * The Twitch unban request queue: banned viewers asking to come back.
 * Private to this window, like the mod log — the requester's message never
 * reaches an overlay. Approving unbans the viewer; the note, when given, is
 * what Twitch shows the requester with the decision.
 */
export function UnbanQueuePanel({
  requests,
  canResolve,
}: {
  requests: UnbanRequest[];
  /** False when the login lacks moderator:manage:unban_requests; the queue stays readable. */
  canResolve: boolean;
}) {
  const [confirming, setConfirming] = useState<{ id: string; decision: UnbanDecision } | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh(): Promise<void> {
    setRefreshing(true);
    setError(null);
    try {
      await api()?.refreshUnbanRequests();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The unban queue did not refresh.");
    } finally {
      setRefreshing(false);
    }
  }

  function begin(request: UnbanRequest, decision: UnbanDecision): void {
    setConfirming({ id: request.id, decision });
    setNote("");
    setError(null);
  }

  async function resolve(): Promise<void> {
    if (!confirming || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api()?.resolveUnbanRequest(confirming.id, confirming.decision, note.trim() || undefined);
      setConfirming(null);
      setNote("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "That decision did not go through.");
    } finally {
      setBusy(false);
    }
  }

  const confirmingRequest = confirming ? requests.find((request) => request.id === confirming.id) : undefined;

  return (
    <aside className="unban-queue" data-testid="unban-queue" aria-label="Unban requests">
      <header>
        <h2>Unban requests</h2>
        <span className="private-tag">Private</span>
        <button type="button" className="ghost unban-refresh" disabled={refreshing} onClick={() => void refresh()}>
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </header>
      {!canResolve ? (
        <p className="count">Log in again to grant moderator:manage:unban_requests so you can decide these here.</p>
      ) : null}
      {requests.length === 0 ? (
        <p className="count">No unban requests waiting.</p>
      ) : (
        <ol>
          {requests.map((request) => (
            <li key={request.id} className="unban-entry">
              <div className="unban-head">
                <span className="unban-name">{request.userName || request.userLogin}</span>
                <time dateTime={new Date(request.createdAt).toISOString()}>
                  {new Date(request.createdAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                </time>
              </div>
              {request.text ? <p className="unban-text">{request.text}</p> : <p className="unban-text unban-no-text">No message with the request.</p>}
              {confirming?.id === request.id && confirmingRequest ? (
                <div className="mod-confirm unban-confirm">
                  <p>
                    {confirming.decision === "approved"
                      ? `Approve ${request.userName || request.userLogin}'s request? They are unbanned right away.`
                      : `Deny ${request.userName || request.userLogin}'s request? They stay banned.`}
                  </p>
                  <input
                    value={note}
                    maxLength={RESOLUTION_TEXT_MAX}
                    placeholder="Note to the requester (optional)"
                    aria-label="Note to the requester"
                    onChange={(event) => setNote(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void resolve();
                    }}
                  />
                  <div className="mod-confirm-actions">
                    <button type="button" className="primary" disabled={busy} onClick={() => void resolve()}>
                      {confirming.decision === "approved" ? "Approve and unban" : "Deny request"}
                    </button>
                    <button type="button" className="ghost" disabled={busy} onClick={() => setConfirming(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="unban-actions">
                  <button type="button" disabled={!canResolve || busy} onClick={() => begin(request, "approved")}>
                    Approve
                  </button>
                  <button type="button" className="danger" disabled={!canResolve || busy} onClick={() => begin(request, "denied")}>
                    Deny
                  </button>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
    </aside>
  );
}
