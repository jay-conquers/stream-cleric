import { useLayoutEffect, useRef, useState } from "react";
import {
  offerHint,
  parseTimeoutDuration,
  TIMEOUT_PRESETS,
  validWarnReason,
  WARN_REASON_MAX,
  type DeskModerationAction,
  type ModerationOffer,
} from "../../shared/moderation";
import { PIN_DURATION_PRESETS } from "../../shared/twitch-pins";
import type { ChatMessage } from "../../shared/types";
import { clampModMenuPlacement } from "../mod-menu-placement";

export interface PinMenuAction {
  enabled: boolean;
  reason: string;
  onPin: (durationSeconds: number | null) => Promise<void>;
}

export function ModMenu({
  message,
  offer,
  x,
  y,
  pin,
  onModerate,
  onClose,
}: {
  message: ChatMessage;
  offer: ModerationOffer;
  x: number;
  y: number;
  pin?: PinMenuAction;
  onModerate: (command: { action: DeskModerationAction; seconds?: number; reason?: string }) => Promise<void>;
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<{ left: number; top: number; maxHeight?: number }>({ left: x, top: y });
  const [custom, setCustom] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [warnOpen, setWarnOpen] = useState(false);
  const [warnReason, setWarnReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hint = offerHint(offer);
  const platform = message.platform === "twitch" ? "Twitch" : message.platform === "kick" ? "Kick" : message.platform === "rumble" ? "Rumble" : "YouTube";

  // The menu grows and shrinks with its content (confirm, warn, notes, errors),
  // so measure what actually rendered on every render and shift/cap it to the
  // viewport instead of trusting the caller's initial guess.
  useLayoutEffect(() => {
    const place = (): void => {
      const el = menuRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const next = clampModMenuPlacement(
        { x, y },
        { width: rect.width, height: rect.height },
        { width: window.innerWidth, height: window.innerHeight },
      );
      setPlacement((current) =>
        current.left === next.left && current.top === next.top && current.maxHeight === next.maxHeight ? current : next,
      );
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  });

  async function run(action: DeskModerationAction, seconds?: number): Promise<void> {
    const gate = action === "timeout" ? offer.timeout : offer[action];
    if (!gate.enabled) {
      setError(gate.reason);
      return;
    }
    if (action === "ban" && !confirming) {
      setError(null);
      setConfirming(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onModerate(action === "timeout" ? { action, seconds } : { action });
      onClose();
    } catch (err) {
      setConfirming(false);
      setError(err instanceof Error ? err.message : "That moderation action failed.");
    } finally {
      setBusy(false);
    }
  }

  function applyCustom(): void {
    const seconds = parseTimeoutDuration(custom);
    if (seconds === null) {
      setError("Enter a timeout from 1 second to 14 days.");
      return;
    }
    void run("timeout", seconds);
  }

  async function runPin(durationSeconds: number | null): Promise<void> {
    if (!pin) return;
    if (!pin.enabled) {
      setError(pin.reason);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await pin.onPin(durationSeconds);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That pin did not work.");
    } finally {
      setBusy(false);
    }
  }

  async function sendWarn(): Promise<void> {
    if (!offer.warn.enabled) {
      setError(offer.warn.reason);
      return;
    }
    const reason = validWarnReason(warnReason);
    if (reason === null) {
      setError("Add a reason for the warning. They see it, and they cannot chat until they acknowledge it.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onModerate({ action: "warn", reason });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That warning failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      ref={menuRef}
      className="mod-menu"
      style={{ left: placement.left, top: placement.top, maxHeight: placement.maxHeight }}
      role="menu"
      data-testid="mod-menu"
      aria-label={`Moderation for ${message.displayName}`}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <p className="mod-menu-title">
        <span className="mod-menu-name" data-testid="mod-menu-name" title={message.displayName}>
          {message.displayName}
        </span>
        <span className="mod-menu-platform" data-testid="mod-menu-platform">
          {platform}
        </span>
      </p>
      <button type="button" role="menuitem" disabled={busy || !offer.delete.enabled} title={offer.delete.reason} onClick={() => void run("delete")}>
        Delete message
      </button>
      {pin ? (
        <div className="mod-pin" role="group" aria-label="Pin message">
          <button
            type="button"
            role="menuitem"
            disabled={busy || !pin.enabled}
            title={pin.reason}
            onClick={() => void runPin(null)}
          >
            Pin until stream ends
          </button>
          <div className="mod-timeouts" role="group" aria-label="Pin for">
            {PIN_DURATION_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                disabled={busy || !pin.enabled}
                title={pin.reason}
                onClick={() => void runPin(preset.seconds)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          {!pin.enabled && pin.reason ? <p className="mod-note">{pin.reason}</p> : null}
        </div>
      ) : null}
      <div className="mod-timeouts" role="group" aria-label="Timeout">
        {TIMEOUT_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            disabled={busy || !offer.timeout.enabled}
            title={offer.timeout.reason}
            onClick={() => void run("timeout", preset.seconds)}
          >
            {preset.label}
          </button>
        ))}
      </div>
      <div className="mod-custom">
        <input
          value={custom}
          disabled={busy || !offer.timeout.enabled}
          placeholder="Custom time, like 5m"
          aria-label="Custom timeout"
          onChange={(event) => setCustom(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              applyCustom();
            }
          }}
        />
        <button type="button" disabled={busy || !offer.timeout.enabled} onClick={applyCustom}>
          Timeout
        </button>
      </div>
      {confirming ? (
        <div className="mod-confirm">
          <p>Ban {message.displayName}? They stay out until someone unbans them.</p>
          <button type="button" className="primary" disabled={busy} onClick={() => void run("ban")}>
            Ban
          </button>
          <button type="button" disabled={busy} onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" role="menuitem" disabled={busy || !offer.ban.enabled} title={offer.ban.reason} onClick={() => void run("ban")}>
          Ban
        </button>
      )}
      {warnOpen ? (
        <div className="mod-confirm">
          <p>Warn {message.displayName}? They cannot chat again until they acknowledge it.</p>
          <input
            value={warnReason}
            disabled={busy}
            maxLength={WARN_REASON_MAX}
            placeholder="Reason, shown to them"
            aria-label="Warning reason"
            onChange={(event) => setWarnReason(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void sendWarn();
              }
            }}
          />
          <button type="button" className="primary" disabled={busy} onClick={() => void sendWarn()}>
            Send warning
          </button>
          <button type="button" disabled={busy} onClick={() => setWarnOpen(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          role="menuitem"
          disabled={busy || !offer.warn.enabled}
          title={offer.warn.reason}
          onClick={() => {
            setError(null);
            setWarnOpen(true);
          }}
        >
          Warn
        </button>
      )}
      <button type="button" role="menuitem" disabled={busy || !offer.unban.enabled} title={offer.unban.reason} onClick={() => void run("unban")}>
        Unban
      </button>
      {hint ? <p className="mod-note">{hint}</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
