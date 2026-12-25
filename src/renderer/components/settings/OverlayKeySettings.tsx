import { useCallback, useEffect, useState } from "react";
import { api } from "../../api";
import { plainIpcError } from "../../../shared/ipc-error";
import type { OverlayKeyedPages } from "../../../shared/overlay-address";

/**
 * The overlay key and its current keyed URL. The URL is fetched on demand from
 * main and lives only in this component's state — never in the status snapshot,
 * settings, or diagnostics (design §4/F9).
 */
export function OverlayKeySettings() {
  const [urls, setUrls] = useState<OverlayKeyedPages | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async (): Promise<void> => {
    const bridge = api();
    if (!bridge || typeof bridge.overlayKeyedUrls !== "function") return;
    try {
      setUrls(await bridge.overlayKeyedUrls());
      setError("");
    } catch (err) {
      setError(plainIpcError(err, "Could not read the overlay URL."));
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react/set-state-in-effect -- the keyed URL is an external, on-demand fetch
    void load();
  }, [load]);

  async function rotate(): Promise<void> {
    const bridge = api();
    if (!bridge || typeof bridge.rotateOverlayAuth !== "function" || busy) return;
    setBusy(true);
    setError("");
    try {
      await bridge.rotateOverlayAuth();
      await load();
      setConfirming(false);
      setCopied(false);
    } catch (err) {
      setError(plainIpcError(err, "Could not rotate the overlay key."));
    } finally {
      setBusy(false);
    }
  }

  function copy(): void {
    if (!urls || !navigator.clipboard) return;
    void navigator.clipboard.writeText(urls.combined).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }).catch(() => undefined);
  }

  return (
    <div data-testid="settings-overlay-key" id="settings-overlay-key">
      <h4>Overlay key</h4>
      <p className="count">
        The overlay URL carries the key. Keep it private; anyone with it can load the overlay. Copy it into the overlay source in OBS.
      </p>
      <p>
        <code data-testid="overlay-key-url">{urls?.combined ?? "Loading the overlay URL…"}</code>{" "}
        <button type="button" className="ghost" data-testid="overlay-key-copy" onClick={copy} disabled={!urls}>
          {copied ? "Copied" : "Copy"}
        </button>
      </p>
      {confirming ? (
        <div className="form-actions" data-testid="overlay-key-confirm">
          <p className="form-note">
            Rotating drops every connected overlay source and changes the overlay URL. Paste the new URL into OBS
            afterwards.
          </p>
          <button type="button" data-testid="overlay-key-rotate-confirm" disabled={busy} onClick={() => void rotate()}>
            {busy ? "Rotating…" : "Rotate the key"}
          </button>
          <button type="button" className="ghost" data-testid="overlay-key-rotate-cancel" disabled={busy} onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" className="ghost" data-testid="overlay-key-rotate" onClick={() => setConfirming(true)}>
          Rotate key
        </button>
      )}
      {error ? <p className="form-error" data-testid="overlay-key-error">{error}</p> : null}
    </div>
  );
}
