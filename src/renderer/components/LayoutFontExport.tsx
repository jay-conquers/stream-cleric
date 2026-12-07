import { useState } from "react";

const SHARE = "Include this font file. Only check this if you have the right to give the file to other people. Stream Cleric does not check the license.";

/** The export step. The box starts unchecked, so the zip records names and leaves the bytes out. */
export function LayoutFontExport({
  families,
  busy = false,
  onExport,
  onCancel,
}: {
  families: readonly string[];
  busy?: boolean;
  onExport: (includeFonts: boolean) => void;
  onCancel: () => void;
}) {
  const [includeFonts, setIncludeFonts] = useState(false);
  return (
    <section className="layout-confirm" data-testid="layout-font-export" aria-label="Export layout">
      <h3>Export layout</h3>
      <p className="form-note">Fonts on this layout</p>
      <ul data-testid="layout-font-families">
        {families.map((family) => <li key={family}>{family}</li>)}
      </ul>
      <label className="layout-live">
        <input
          type="checkbox"
          data-testid="include-fonts"
          aria-label="Include fonts"
          checked={includeFonts}
          onChange={(event) => setIncludeFonts(event.target.checked)}
        />
        Include fonts
      </label>
      <p className="form-note" data-testid="include-fonts-note">{SHARE}</p>
      <div className="layout-toolbar">
        <button type="button" className="primary" data-testid="layout-font-export-go" disabled={busy} onClick={() => onExport(includeFonts)}>
          Export
        </button>
        <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
      </div>
    </section>
  );
}
