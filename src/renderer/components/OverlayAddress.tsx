import { useState } from "react";
import { overlayLinks, overlayPageUrl, overlayPortError, type OverlayKeyedPages } from "../../shared/overlay-address";
import { plainIpcError } from "../../shared/ipc-error";

/** The one OBS browser source. Older addresses stay under Other addresses. */
export function OverlayAddress({
  url,
  keyed,
  connected,
  listening,
  onPort,
}: {
  url: string;
  /** Keyed URLs fetched from main on demand. Absent in tests that have no bridge. */
  keyed?: OverlayKeyedPages | null;
  /** Undefined hides the status word. */
  connected?: boolean;
  /** Undefined hides the listening line. The port field still shows. */
  listening?: boolean;
  onPort?: (port: number) => Promise<void>;
}) {
  const links = overlayLinks(url);
  const combinedUrl = keyed?.combined ?? links.combined;
  const alertsUrl = keyed?.alerts ?? links.alerts;
  const chatUrl = keyed?.chat ?? links.chat;
  const ttsUrl = keyed?.tts ?? overlayPageUrl(links.combined, "/overlay/tts");
  const parsed = endpointFrom(url);
  const [copied, setCopied] = useState(false);
  const [draft, setDraft] = useState(parsed.port);
  const [seenPort, setSeenPort] = useState(parsed.port);
  const [error, setError] = useState("");
  if (parsed.port !== seenPort) {
    setSeenPort(parsed.port);
    setDraft(parsed.port);
  }

  function commit(): void {
    if (draft.trim() === parsed.port) {
      setError("");
      return;
    }
    const next = Number(draft);
    const rangeError = overlayPortError(next);
    if (rangeError) {
      setError(rangeError);
      return;
    }
    if (!onPort) return;
    setError("");
    void onPort(next).catch((err: unknown) => {
      setError(plainIpcError(err, "Could not save the overlay port."));
    });
  }

  return (
    <div data-testid="overlay-address">
      <div className="overlay-source">
        <p>
          OBS browser source <code>{combinedUrl}</code>{" "}
          <button
            type="button"
            className="ghost"
            onClick={() => {
              void navigator.clipboard.writeText(combinedUrl).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              });
            }}
          >
            {copied ? "Copied" : "Copy"}
          </button>
          {connected === true ? " Connected" : null}
          {connected === false ? " Not connected" : null}
        </p>
        <label className="stacked-field overlay-port">
          Overlay port
          <input
            id="overlay-port"
            data-testid="overlay-port"
            data-setting="overlayPort"
            inputMode="numeric"
            value={draft}
            onChange={(event) => setDraft(event.target.value.replace(/[^\d]/g, ""))}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              event.currentTarget.blur();
            }}
          />
        </label>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
      {typeof listening === "boolean" ? (
        <p className="form-note" data-testid="overlay-port-status">
          {listening ? `Listening on ${parsed.host || "127.0.0.1"}:${parsed.port || draft}` : "Overlay server is not listening"}
        </p>
      ) : null}
      {connected === false ? <p className="form-note">Not on stream yet. Add this in OBS as a browser source. Turn transparency on.</p> : null}
      <details className="more-disclosure">
        <summary>Other addresses</summary>
        <p>Chat only: <code>{chatUrl}</code></p>
        <p>Alerts only: <code data-testid="overlay-alerts-url">{alertsUrl}</code></p>
        <p>Speech only: <code>{ttsUrl}</code></p>
        <p>Add ?layer=chat, ?layer=alerts, or ?preset=vertical on the main address.</p>
      </details>
    </div>
  );
}

function endpointFrom(url: string): { host: string; port: string } {
  try {
    const parsed = new URL(url);
    return { host: parsed.hostname, port: parsed.port };
  } catch {
    return { host: "", port: "" };
  }
}
