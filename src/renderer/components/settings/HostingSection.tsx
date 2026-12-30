/**
 * Settings → Stream Cleric hosting.
 *
 * One card with three faces: unlinked (the plain offer and Connect), awaiting
 * approval (the user code and Cancel), and linked (the install, the grant in
 * plain words, the optional plan summary, and Disconnect behind a confirm).
 *
 * Cantrip state is not a Settings slice: the card reads it from the IPC
 * service, never from settings.json. The plan's `counts` block renders only
 * when the subscription summary carries it.
 */

import { useCallback, useEffect, useState } from "react";
import { api } from "../../api";
import { plainIpcError } from "../../../shared/ipc-error";
import { cantripScopeLabel, type CantripStatus, type CantripSubscription } from "../../../shared/cantrip";
import { ConfirmDialog } from "../ConfirmDialog";
import { SettingsSection } from "./fields";

export interface HostingCardProps {
  status: CantripStatus;
  busy: boolean;
  error: string | null;
  onConnect: () => void;
  onCancel: () => void;
  onDisconnect: () => void;
  onDismissNotice: () => void;
}

export function HostingCard({ status, busy, error, onConnect, onCancel, onDisconnect, onDismissNotice }: HostingCardProps) {
  const [confirming, setConfirming] = useState(false);
  const [copied, setCopied] = useState(false);
  const userCode = status.state === "awaiting-approval" ? status.userCode : "";

  useEffect(() => {
    setCopied(false);
  }, [userCode]);

  function copyCode(): void {
    if (!userCode || typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(userCode).then(() => setCopied(true)).catch(() => undefined);
  }

  return (
    <SettingsSection id="hosting">
      <div className="settings-block hosting-card" data-testid="hosting-card">
        {status.notice ? (
          <div className="hosting-notice">
            <p className="form-error" role="status" data-testid="hosting-notice">{status.notice}</p>
            <button type="button" className="text-button" onClick={onDismissNotice}>Dismiss</button>
          </div>
        ) : null}
        {error ? <p className="form-error" role="alert">{error}</p> : null}

        {status.state === "unlinked" ? (
          <>
            <p className="count hosting-copy">
              Hosted highlights processing on Cantrip's computers, your recordings' segments only, platform logins never leave this PC.
            </p>
            <button type="button" className="primary" onClick={onConnect} disabled={busy} aria-label="Connect to Cantrip">
              {busy ? "Connecting…" : "Connect"}
            </button>
          </>
        ) : null}

        {status.state === "awaiting-approval" ? (
          <>
            <p className="count">Enter this code on the Cantrip page that just opened in your browser.</p>
            <div className="hosting-code-row">
              <code className="hosting-code" data-testid="hosting-user-code">{status.userCode}</code>
              <button type="button" className="text-button" onClick={copyCode} aria-label="Copy the Cantrip code">
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
            <p className="count hosting-waiting" role="status" aria-live="polite">Waiting for approval…</p>
            <button type="button" className="ghost" onClick={onCancel} disabled={busy}>Cancel</button>
          </>
        ) : null}

        {status.state === "linked" ? (
          <>
            <h4 data-testid="hosting-install-name">{status.installName}</h4>
            <p className="count">Linked {linkedDate(status.linkedAt)}.</p>
            <ul className="scope-list hosting-scopes" data-testid="hosting-scopes">
              {status.scopes.map((scope) => (
                <li key={scope}>
                  <span aria-hidden="true">•</span>
                  <span>{cantripScopeLabel(scope)}</span>
                </li>
              ))}
            </ul>
            <PlanSummary subscription={status.subscription} />
            {status.reachable ? null : (
              <p className="form-error" data-testid="hosting-unreachable">Can't reach Cantrip right now. This install stays linked.</p>
            )}
            <button type="button" className="ghost" onClick={() => setConfirming(true)} disabled={busy} aria-label="Disconnect from Cantrip">
              Disconnect
            </button>
          </>
        ) : null}
      </div>
      {confirming ? (
        <ConfirmDialog
          title="Disconnect from Cantrip?"
          message="Disconnecting removes Cantrip access from this PC. Hosted jobs already running still finish; you just can't start new ones from here."
          confirmLabel="Disconnect"
          danger
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            onDisconnect();
          }}
        />
      ) : null}
    </SettingsSection>
  );
}

export function HostingSection() {
  const [status, setStatus] = useState<CantripStatus>({ state: "unlinked", notice: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    const bridge = api();
    if (!bridge) return;
    try {
      setStatus(await bridge.cantripStatus());
    } catch {
      // The first read stays quiet; the card's actions surface their own errors.
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (status.state !== "awaiting-approval") return;
    const timer = window.setInterval(() => {
      void refresh();
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [status.state, refresh]);

  async function act(call: (bridge: NonNullable<ReturnType<typeof api>>) => Promise<CantripStatus>, fallback: string): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    setBusy(true);
    setError(null);
    try {
      setStatus(await call(bridge));
    } catch (err) {
      setError(plainIpcError(err, fallback));
    } finally {
      setBusy(false);
    }
  }

  return (
    <HostingCard
      status={status}
      busy={busy}
      error={error}
      onConnect={() => void act((bridge) => bridge.cantripBeginConnect(), "Could not start the Cantrip connection.")}
      onCancel={() => void act((bridge) => bridge.cantripCancelConnect(), "Could not cancel the Cantrip connection.")}
      onDisconnect={() => void act((bridge) => bridge.cantripDisconnect(), "Could not disconnect from Cantrip.")}
      onDismissNotice={() => void act((bridge) => bridge.cantripDismissNotice(), "Could not dismiss the notice.")}
    />
  );
}

function PlanSummary({ subscription }: { subscription: CantripSubscription | null }) {
  if (!subscription) return null;
  const plan = [subscription.tier, subscription.status].filter((part): part is string => !!part).join(" · ");
  const counts = subscription.counts ? Object.entries(subscription.counts) : [];
  if (!plan && counts.length === 0) return null;
  return (
    <div className="hosting-plan" data-testid="hosting-plan">
      {plan ? <p>Plan: {plan}</p> : null}
      {counts.length > 0 ? (
        <ul className="scope-list hosting-counts" data-testid="hosting-counts">
          {counts.map(([key, value]) => (
            <li key={key}>
              <span aria-hidden="true">•</span>
              <span>{countLabel(key)}: {value} remaining</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function linkedDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "on an unknown date";
  return `on ${date.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}`;
}

function countLabel(key: string): string {
  const spaced = key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return spaced ? `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}` : key;
}
