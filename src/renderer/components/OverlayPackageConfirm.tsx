import { useState } from "react";
import { packagePermissionLines } from "../../shared/live-package";
import type { PackageConfirmView } from "../../shared/widget-package";

/** The install confirm screen. It lists the package and does not run it. */
export function OverlayPackageConfirm({
  view,
  busy = false,
  onAccept,
  onCancel,
}: {
  view: PackageConfirmView;
  busy?: boolean;
  onAccept: (acknowledged: boolean) => Promise<void>;
  onCancel: () => void;
}) {
  const [acknowledged, setAcknowledged] = useState(false);
  const blocked = view.needsLicenseAck && !acknowledged;
  return (
    <section className="layout-confirm" data-testid="package-confirm" aria-label="Install this package">
      <h3>Install this package?</h3>
      <dl>
        <div><dt>Name</dt><dd>{view.name || "Untitled"}</dd></div>
        <div><dt>Version</dt><dd>{view.version || "—"}</dd></div>
        <div><dt>Author</dt><dd>{view.author || "—"}</dd></div>
        <div><dt>License</dt><dd data-testid="package-license">{view.licenseLabel}</dd></div>
        <div><dt>Attribution</dt><dd>{view.attribution || "—"}</dd></div>
        <div><dt>Homepage</dt><dd>{view.homepage || "—"}</dd></div>
        <div>
          <dt>Permissions</dt>
          <dd data-testid="package-permissions">
            {packagePermissionLines(view.permissions).map((line, index) => (
              <span key={index} className="package-permission-line" data-testid="package-permission-line">{line}</span>
            ))}
          </dd>
        </div>
      </dl>
      <p className="form-note">Files</p>
      <ul data-testid="package-files">
        {view.files.map((file) => <li key={file}>{file}</li>)}
      </ul>
      <p>sha256 <code data-testid="package-sha256">{view.sha256}</code></p>
      <p className="form-note" data-testid="package-note">{view.note}</p>
      {(view.fontNotes ?? []).map((line) => (
        <p key={line} className="form-note" data-testid="package-font-note">{line}</p>
      ))}
      {view.needsLicenseAck ? (
        <label className="layout-live">
          <input
            type="checkbox"
            data-testid="package-license-ack"
            checked={acknowledged}
            onChange={(event) => setAcknowledged(event.target.checked)}
          />
          I understand no license is declared.
        </label>
      ) : null}
      <div className="layout-toolbar">
        <button type="button" className="primary" data-testid="package-accept" disabled={blocked || busy} onClick={() => void onAccept(acknowledged)}>
          Accept
        </button>
        <button type="button" className="ghost" data-testid="package-cancel" onClick={onCancel}>Cancel</button>
      </div>
    </section>
  );
}
