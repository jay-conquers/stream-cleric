import { useState } from "react";
import { api } from "../api";
import type { ShieldModeView } from "../../shared/chat-settings";

/**
 * Shield Mode, Twitch's panic button: one click turns on the stricter chat
 * rules the broadcaster prepared. Turning it off asks first — an accidental
 * off mid-raid is the expensive mistake. The status shown is Twitch's own
 * read-back, kept current by the shield EventSub topics.
 */
export function ShieldModePanel({
  shield,
  canManage,
}: {
  shield: ShieldModeView | null;
  /** False when the login lacks moderator:manage:shield_mode. */
  canManage: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [confirmingOff, setConfirmingOff] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The confirm must always apply to the state on screen. If shield mode
  // flips from elsewhere (Twitch's own dashboard, another moderator) while
  // the confirm is armed, the armed state is stale intent — disarm it, so
  // turning off again takes a fresh, deliberate click. (State adjusted
  // during render, React's pattern for resetting on a prop change.)
  const observedActive = shield?.active ?? false;
  const observedActivatedAt = shield?.lastActivatedAt ?? null;
  const [seenShield, setSeenShield] = useState({ active: observedActive, activatedAt: observedActivatedAt });
  if (seenShield.active !== observedActive || seenShield.activatedAt !== observedActivatedAt) {
    setSeenShield({ active: observedActive, activatedAt: observedActivatedAt });
    setConfirmingOff(false);
  }

  async function setActive(active: boolean): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await api()?.setShieldMode(active);
      setConfirmingOff(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Shield Mode did not change.");
    } finally {
      setBusy(false);
    }
  }

  const active = shield?.active ?? false;
  return (
    <aside className={active ? "shield-mode shield-on" : "shield-mode"} data-testid="shield-mode" aria-label="Shield mode">
      <header>
        <h2>Shield mode</h2>
        <span className="private-tag">Private</span>
      </header>
      {shield === null ? (
        <p className="count">Shield Mode status has not loaded yet.</p>
      ) : active ? (
        <p className="count">
          Shield mode is <strong>on</strong>
          {shield.lastActivatedAt
            ? ` since ${new Date(shield.lastActivatedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
            : ""}
          {shield.moderatorName ? `, turned on by ${shield.moderatorName}` : ""}. Chat is using your stricter Shield rules.
        </p>
      ) : (
        <p className="count">Shield mode is off. Turning it on switches chat to your stricter Shield rules right away.</p>
      )}
      {!canManage ? (
        <p className="count">Log in again to turn Shield mode on and off from here.</p>
      ) : active ? (
        confirmingOff ? (
          <div className="mod-confirm">
            <p>Turn shield mode off? Chat goes back to your usual rules.</p>
            <div className="mod-confirm-actions">
              <button type="button" className="danger" disabled={busy} onClick={() => void setActive(false)}>
                Turn off
              </button>
              <button type="button" className="ghost" disabled={busy} onClick={() => setConfirmingOff(false)}>
                Keep it on
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="danger" disabled={busy || shield === null} onClick={() => setConfirmingOff(true)}>
            Turn shield mode off
          </button>
        )
      ) : (
        <button type="button" className="primary shield-activate" disabled={busy || shield === null} onClick={() => void setActive(true)}>
          Turn shield mode on
        </button>
      )}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
    </aside>
  );
}
