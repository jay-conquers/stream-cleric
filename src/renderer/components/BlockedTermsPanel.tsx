import { useState } from "react";
import { api } from "../api";
import { BLOCKED_TERM_MAX_LENGTH, type BlockedTerm } from "../../shared/blocked-terms";

/**
 * The channel's blocked terms on Twitch itself — separate from the bot's own
 * word filters below, which only this app enforces. Private to this window.
 * Helix only exposes the channel's non-private terms, so terms kept private
 * in Twitch's dashboard never appear here.
 */
export function BlockedTermsPanel({
  terms,
  canManage,
}: {
  terms: BlockedTerm[];
  /** False when the login lacks moderator:manage:blocked_terms; the list stays readable. */
  canManage: boolean;
}) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function refresh(): Promise<void> {
    setRefreshing(true);
    setError(null);
    try {
      await api()?.refreshBlockedTerms();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Blocked terms did not refresh.");
    } finally {
      setRefreshing(false);
    }
  }

  async function add(): Promise<void> {
    if (busy || !draft.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api()?.addBlockedTerm(draft);
      setDraft("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "That term was not blocked.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(term: BlockedTerm): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api()?.removeBlockedTerm(term.id);
      setConfirmingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That term was not removed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="blocked-terms" data-testid="blocked-terms" aria-label="Twitch blocked terms">
      <header>
        <h2>Twitch blocked terms</h2>
        <span className="private-tag">Private</span>
        <button type="button" className="ghost pane-refresh" disabled={refreshing} onClick={() => void refresh()}>
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </header>
      <p className="count">
        Twitch itself keeps these words out of chat. This is not the list under Filters. Terms kept private in Twitch's dashboard do not show here.
      </p>
      {!canManage ? (
        <p className="count">Log in again to change this list from here. You can still read it.</p>
      ) : null}
      <div className="blocked-add">
        <input
          value={draft}
          maxLength={BLOCKED_TERM_MAX_LENGTH}
          placeholder="Word or phrase to block"
          aria-label="Word or phrase to block"
          disabled={!canManage || busy}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void add();
          }}
        />
        <button type="button" className="primary" disabled={!canManage || busy || !draft.trim()} onClick={() => void add()}>
          Block term
        </button>
      </div>
      {terms.length === 0 ? (
        <p className="count">No blocked terms on the public list.</p>
      ) : (
        <ol>
          {terms.map((term) => (
            <li key={term.id} className="blocked-entry">
              <span className="blocked-text">{term.text}</span>
              <span className="blocked-meta">
                {term.expiresAt
                  ? `expires ${new Date(term.expiresAt).toLocaleDateString([], { month: "short", day: "numeric" })}`
                  : "permanent"}
              </span>
              {confirmingId === term.id ? (
                <span className="blocked-confirm">
                  <button type="button" className="danger" disabled={busy} onClick={() => void remove(term)}>
                    Remove
                  </button>
                  <button type="button" className="ghost" disabled={busy} onClick={() => setConfirmingId(null)}>
                    Cancel
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="ghost"
                  disabled={!canManage || busy}
                  onClick={() => {
                    setError(null);
                    setConfirmingId(term.id);
                  }}
                >
                  Remove
                </button>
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
