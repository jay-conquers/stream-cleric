import { useState } from "react";
import { overlayLinks } from "../../shared/overlay-address";

/** The one OBS browser source. Older addresses stay under Other addresses. */
export function OverlayAddress({
  url,
  connected,
}: {
  url: string;
  /** Undefined hides the status word. */
  connected?: boolean;
}) {
  const links = overlayLinks(url);
  const [copied, setCopied] = useState(false);
  return (
    <div data-testid="overlay-address">
      <p>
        OBS browser source <code>{links.combined}</code>{" "}
        <button
          type="button"
          className="ghost"
          onClick={() => {
            void navigator.clipboard.writeText(links.combined).then(() => {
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
      {connected === false ? <p className="form-note">Not on stream yet. Add this in OBS as a browser source. Turn transparency on.</p> : null}
      <details className="more-disclosure">
        <summary>Other addresses</summary>
        <p>Chat only: <code>{links.chat}</code></p>
        <p>Alerts only: <code data-testid="overlay-alerts-url">{links.alerts}</code></p>
        <p>Speech only: <code>{links.combined.replace(/\/overlay$/, "/overlay/tts")}</code></p>
        <p>Add ?layer=chat, ?layer=alerts, or ?preset=vertical on the main address.</p>
      </details>
    </div>
  );
}
