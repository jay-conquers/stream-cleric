import type { UpdateScreen } from "../../shared/app-update";
import { CheckRow } from "./CheckRow";

export function UpdateSettings({
  version,
  screen,
  onAction,
  onOpenRelease,
}: {
  version: string;
  screen: UpdateScreen | null;
  onAction?: (action: "check" | "download" | "restart" | "auto", on?: boolean) => void;
  onOpenRelease?: (url: string) => void;
}) {
  if (!screen) {
    return (
      <>
        <p>
          Version <span data-testid="settings-version">{version}</span>
        </p>
        <p className="count">Update controls load with the app.</p>
      </>
    );
  }
  return (
    <>
      <p>
        Version <span data-testid="settings-version">{version}</span>
      </p>
      <p className="count" data-testid="settings-update-status">
        {screen.message}
      </p>
      {screen.obsNote ? <p data-testid="settings-update-obs">{screen.obsNote}</p> : null}
      {screen.previousRelease ? (
        <>
          <p data-testid="settings-update-previous-note">{screen.previousRelease.note}</p>
          <button
            type="button"
            className="ghost"
            data-testid="settings-update-previous"
            data-release-url={screen.previousRelease.url}
            onClick={() => onOpenRelease?.(screen.previousRelease?.url ?? "")}
          >
            Open the previous release
          </button>
        </>
      ) : null}
      {(screen.canDownload || screen.canRestart) && screen.smartScreen ? <p data-testid="settings-update-smartscreen">{screen.smartScreen}</p> : null}
      {screen.releaseUrl && screen.gatekeeper ? <p data-testid="settings-update-gatekeeper">{screen.gatekeeper}</p> : null}
      {screen.showAuto ? (
        <CheckRow id="settings-update-auto" checked={screen.autoCheck} onChange={(checked) => onAction?.("auto", checked)}>
          Check for updates when the app opens
        </CheckRow>
      ) : null}
      {screen.showAuto ? (
        <div className="row">
          <button type="button" className="ghost" data-testid="settings-update-check" disabled={!screen.canCheck} onClick={() => onAction?.("check")}>
            Check for updates
          </button>
          <button type="button" className="ghost" data-testid="settings-update-download" disabled={!screen.canDownload} onClick={() => onAction?.("download")}>
            Download
          </button>
          <button type="button" className="primary" data-testid="settings-update-restart" disabled={!screen.canRestart} onClick={() => onAction?.("restart")}>
            Restart and update
          </button>
        </div>
      ) : screen.releaseUrl ? (
        <button
          type="button"
          className="ghost"
          data-testid="settings-update-release"
          data-release-url={screen.releaseUrl}
          onClick={() => {
            if (screen.releaseUrl) onOpenRelease?.(screen.releaseUrl);
          }}
        >
          {screen.mode === "manual-dmg" ? "Download the DMG" : "Open the release"}
        </button>
      ) : null}
    </>
  );
}
