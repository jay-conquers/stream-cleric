import { useEffect, useRef, useState } from "react";
import { plainIpcError } from "../../shared/ipc-error";
import {
  alertOverlayLabel,
  type AlertOverlayStatus,
} from "../../shared/alert-overlay";
import {
  ALERT_KIND_LABELS,
  ALERT_PLACEHOLDERS,
  alertUsesMinimum,
  type AlertDefinition,
  type AlertsFile,
} from "../../shared/alerts";
import { api } from "../api";
import { draftsEqual } from "../draft-equal";
import { CheckRow } from "./CheckRow";
import { SliderField } from "./SliderField";
import { UnsavedChangesBar } from "./UnsavedChangesBar";
import { useDirtyDraft } from "./useDirtyDraft";
import { saveOrThrow, useUnsavedLeave } from "./useUnsavedLeave";

/** One place to set an event's on-screen alert and its spoken line. */
export function EventAlertsView({
  screen,
  missingScopes,
  onChange,
  overlay,
}: {
  screen: AlertsFile;
  missingScopes: readonly string[];
  onChange: (screen: AlertsFile) => void;
  /** Passed by tests. The desk leaves this out and reads the live socket count. */
  overlay?: AlertOverlayStatus | null;
}) {
  const [drafts, setDrafts] = useState(screen.alerts);
  const [savedAlerts, setSavedAlerts] = useState(screen.alerts);
  const [seenScreen, setSeenScreen] = useState(screen);
  const dirty = useDirtyDraft(drafts, savedAlerts);
  if (screen !== seenScreen) {
    setSeenScreen(screen);
    if (draftsEqual(drafts, savedAlerts) && !draftsEqual(drafts, screen.alerts)) {
      setDrafts(screen.alerts);
      setSavedAlerts(screen.alerts);
    }
  }
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fetched, setFetched] = useState<AlertOverlayStatus | null>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const controlled = overlay !== undefined;
  const live = controlled ? overlay : fetched;
  useEffect(() => {
    if (!error) return;
    const node = errorRef.current;
    if (node && typeof node.scrollIntoView === "function") node.scrollIntoView({ block: "nearest" });
  }, [error]);
  useEffect(() => {
    if (controlled) return;
    const bridge = api();
    if (!bridge) return;
    let cancel = false;
    let sawEvent = false;
    void bridge.alertOverlayStatus().then((status) => {
      if (!cancel && !sawEvent) setFetched(status);
    }).catch(() => undefined);
    const stop = bridge.onEvent((event) => {
      if (event.type !== "alert-overlay") return;
      sawEvent = true;
      setFetched({ connected: event.connected, count: event.count });
    });
    return () => {
      cancel = true;
      stop();
    };
  }, [controlled]);

  const needsLogin = missingScopes.some((scope) => scope === "channel:read:hype_train" || scope === "channel:read:goals" || scope === "channel:read:charity");
  const statusClass = live?.connected
    ? "live-pill on alert-overlay-status"
    : live
      ? "live-pill off alert-overlay-status"
      : "live-pill alert-overlay-status";

  async function save(next: AlertDefinition[], keepDrafts = false): Promise<string | null> {
    setBusy(true);
    setError("");
    try {
      const saved = await api()!.saveEventAlerts({ ...screen, migratedThankYous: true, migratedReactions: true, alerts: next });
      onChange(saved);
      // A toggle-only persist (keepDrafts) must not reset the drafts: any
      // other unsaved edits stay pending, with their dirty state intact.
      if (!keepDrafts) setDrafts(saved.alerts);
      setSavedAlerts(saved.alerts);
      return null;
    } catch (err) {
      const message = plainIpcError(err, "Could not save alerts.");
      setError(message);
      return message;
    } finally {
      setBusy(false);
    }
  }

  const leave = useUnsavedLeave({
    dirty,
    onSave: () => saveOrThrow(() => save(drafts)),
  });

  function discard(): void {
    setDrafts(savedAlerts);
  }

  function patch(kind: string, update: Partial<AlertDefinition>, persist = false): void {
    const next = drafts.map((alert) => (alert.kind === kind ? { ...alert, ...update } : alert));
    setDrafts(next);
    if (persist) {
      // Persist only this change, applied to the last saved array — never
      // the drafts. Toggling Enabled (the only persist caller) applies the
      // saved definition's flag; every other field of every alert,
      // including this alert's own mid-edit fields, stays unsaved until
      // Save. The drafts keep the toggle, so the checkbox stays as shown.
      const toPersist = savedAlerts.map((alert) => (alert.kind === kind ? { ...alert, ...update } : alert));
      void save(toPersist, true);
    }
  }

  // First run: every alert off. A wall of collapsed "(off)" rows buries the
  // one fact that matters, so show a compact empty state until the user
  // turns an alert on or asks for the full list.
  const anyEnabled = drafts.some((alert) => alert.enabled);
  const listShown = anyEnabled || showAll;

  return (
    <section className="panel">
      <UnsavedChangesBar
        dirty={dirty}
        saving={busy}
        suspendShortcut={leave.promptOpen}
        error={error || null}
        onSave={() => saveOrThrow(() => save(drafts))}
        onDiscard={discard}
      />
      <h2>Alerts</h2>
      {listShown ? (
        <p className="form-note">
          Each event can show a picture or video, play a sound, be read aloud, and post a chat reply. Alerts and other speech take turns, so they do not talk over each other. The spoken line starts with the alert. The next alert waits until both are finished. Channel point reward videos stay on the Channel points tab. The on-screen words use the Alerts font from the Overlay page. Nothing here ships with art or a sound.
        </p>
      ) : null}
      <p className={statusClass} data-testid="alert-overlay-status" role="status">{alertOverlayLabel(live)}</p>
      {live && !live.connected ? (
        <p className="form-note" data-testid="alert-overlay-help">The OBS browser source is not connected. Refresh that source, then send a test alert.</p>
      ) : null}
      {screen.muted ? (
        <p className="switch-note" data-testid="alerts-muted">Muted from the dashboard. Each alert below keeps the on or off you saved.</p>
      ) : null}
      {needsLogin ? <p className="form-error">Log in again under Settings so Hype Train, goal, and charity alerts can arrive. Chat still works.</p> : null}
      {error ? <p ref={errorRef} className="form-error" role="alert" data-testid="alert-test-error">{error}</p> : null}
      {!listShown ? (
        <div className="alerts-empty" data-testid="alerts-empty">
          <p>Alerts are off. Turn one on to show it on stream.</p>
          <button type="button" className="ghost" data-testid="alerts-show-all" onClick={() => setShowAll(true)}>
            Show all alerts
          </button>
        </div>
      ) : null}
      {listShown ? drafts.map((alert) => (
        <details key={alert.kind} className="more-disclosure">
          <summary>{ALERT_KIND_LABELS[alert.kind]}{alert.enabled ? "" : " (off)"}</summary>
          <CheckRow checked={alert.enabled} disabled={busy} onChange={(enabled) => patch(alert.kind, { enabled }, true)}>
            Enabled
          </CheckRow>
          <label>
            On-screen text
            <input value={alert.template} onChange={(event) => patch(alert.kind, { template: event.target.value })} />
          </label>
          <p className="form-note">{ALERT_PLACEHOLDERS}</p>
          <label>
            Seconds
            <input
              value={String(Math.round(alert.durationMs / 1000))}
              inputMode="numeric"
              onChange={(event) => patch(alert.kind, { durationMs: Math.min(30, Math.max(1, Number(event.target.value.replace(/[^\d]/g, "")) || 1)) * 1000 })}
            />
          </label>
          <SliderField label={`Volume ${Math.round(alert.volume * 100)}`} min={0} max={100} value={String(Math.round(alert.volume * 100))} showValue={false} onDraft={(next) => patch(alert.kind, { volume: Number(next) / 100 })} />
          <p className="form-note">This volume is on top of the Alerts level on Overlay → Audio.</p>
          <label>
            Picture or video
            <span className="file-row">
              <input value={alert.visualPath} placeholder="Image, gif, or webm" onChange={(event) => patch(alert.kind, { visualPath: event.target.value })} />
              <button type="button" className="ghost" onClick={() => void pick("clip", (visualPath) => patch(alert.kind, { visualPath }))}>Browse</button>
            </span>
          </label>
          <label>
            Sound
            <span className="file-row">
              <input value={alert.soundPath} placeholder="Played with the picture" onChange={(event) => patch(alert.kind, { soundPath: event.target.value })} />
              <button type="button" className="ghost" onClick={() => void pick("sound", (soundPath) => patch(alert.kind, { soundPath }))}>Browse</button>
            </span>
          </label>
          <CheckRow checked={alert.fade} disabled={busy} onChange={(fade) => patch(alert.kind, { fade })}>
            Fade in and out
          </CheckRow>
          {alert.kind === "kicks" ? (
            <p className="form-note">Gifts of Kick's Kicks currency. Follows, subscriptions, and gifted subs use their own rows, with Kick checked.</p>
          ) : null}
          {alertUsesMinimum(alert.kind) ? (
            <label>
              Minimum {alert.kind === "cheer" ? "bits" : alert.kind === "kicks" ? "Kicks" : "amount"}
              <input
                value={alert.minAmount == null ? "" : String(alert.minAmount)}
                placeholder="Blank matches any amount"
                inputMode="numeric"
                onChange={(event) => {
                  const digits = event.target.value.replace(/[^\d]/g, "");
                  patch(alert.kind, { minAmount: digits ? Number(digits) : null });
                }}
              />
            </label>
          ) : null}
          {alert.kind === "gift" ? (
            <label>
              Group gifts within seconds
              <input value={String(alert.giftWindowSec)} inputMode="numeric" onChange={(event) => patch(alert.kind, { giftWindowSec: Number(event.target.value.replace(/[^\d]/g, "")) || 1 })} />
            </label>
          ) : null}
          {alert.kind === "raid" ? (
            <label>
              Wait seconds before the raid alert
              <input value={String(alert.raidDelaySec)} inputMode="numeric" onChange={(event) => patch(alert.kind, { raidDelaySec: Number(event.target.value.replace(/[^\d]/g, "")) || 0 })} />
            </label>
          ) : null}
          <fieldset>
            <legend>Platforms</legend>
            {(["twitch", "youtube", "kick"] as const).map((id) => (
              <CheckRow key={id} checked={alert.platforms[id]} disabled={busy} onChange={(checked) => patch(alert.kind, { platforms: { ...alert.platforms, [id]: checked } })}>
                {id === "twitch" ? "Twitch" : id === "youtube" ? "YouTube" : "Kick"}
              </CheckRow>
            ))}
          </fieldset>
          <fieldset>
            <legend>Reply</legend>
            <CheckRow checked={alert.speak} disabled={busy} onChange={(speak) => patch(alert.kind, { speak })}>
              Speak with the alert
            </CheckRow>
            <label>
              Spoken line
              <input value={alert.speakTemplate} onChange={(event) => patch(alert.kind, { speakTemplate: event.target.value })} />
            </label>
            <CheckRow checked={alert.chat} disabled={busy} onChange={(chat) => patch(alert.kind, { chat })}>
              Thank viewers in chat
            </CheckRow>
            <label>
              Chat reply
              <input value={alert.chatTemplate} onChange={(event) => patch(alert.kind, { chatTemplate: event.target.value })} />
            </label>
          </fieldset>
          <p className="form-note">A YouTube membership is not a subscription. Raid alerts ignore a raid that is ending and a raid shared from another channel.</p>
          <div className="form-actions">
            <button type="button" className="primary" disabled={busy} onClick={() => void save(drafts)}>Save</button>
            <button
              type="button"
              className="ghost"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setError("");
                void api()!.testEventAlert(alert).then(
                  () => setBusy(false),
                  (err: unknown) => {
                    setError(plainIpcError(err, "Could not play the test alert."));
                    setBusy(false);
                  },
                );
              }}
            >
              Send test alert
            </button>
          </div>
        </details>
      )) : null}
      {leave.dialog}
    </section>
  );

  function pick(kind: "clip" | "sound", apply: (path: string) => void): void {
    void api()?.pickMediaFile(kind).then((file) => {
      if (file) apply(file);
    }).catch((err: unknown) => setError(plainIpcError(err, "Could not open a file.")));
  }
}
