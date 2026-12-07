import { useEffect, useState } from "react";
import { SYSTEM_FONT_LABEL } from "../../shared/font-file";
import { api } from "../api";

export interface FontChoice {
  id: string;
  family: string;
}

/** System font first, then installed families. There is no free-text CSS field. */
export function FontPicker({
  fonts,
  value,
  smoothing = true,
  onFont,
  onSmoothing,
}: {
  fonts: readonly FontChoice[];
  value: string;
  smoothing?: boolean;
  onFont: (fontId: string) => void;
  onSmoothing?: (smoothing: boolean) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const known = fonts.some((font) => font.id === value);
  return (
    <>
      <label>
        Font
        <select aria-label="Font" value={known ? value : ""} onChange={(event) => onFont(event.target.value)}>
          <option value="">{SYSTEM_FONT_LABEL}</option>
          {fonts.map((font) => (
            <option key={font.id} value={font.id}>{font.family}</option>
          ))}
        </select>
      </label>
      <button type="button" className="ghost" onClick={() => void upload()}>Upload font</button>
      {onSmoothing ? (
        <label className="layout-live">
          <input
            type="checkbox"
            aria-label="Smooth edges"
            checked={smoothing}
            onChange={(event) => onSmoothing(event.target.checked)}
          />
          Smooth edges
        </label>
      ) : null}
      {error ? <p className="form-note">{error}</p> : null}
    </>
  );

  async function upload(): Promise<void> {
    const bridge = api();
    if (!bridge) return;
    try {
      const font = await bridge.installFont();
      setError(null);
      if (!font) return;
      onFont(font.id);
      window.dispatchEvent(new CustomEvent("sc-fonts"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add that font.");
    }
  }
}

export function useFontChoices(seed?: readonly FontChoice[]): FontChoice[] {
  const [fonts, setFonts] = useState<FontChoice[]>(seed ? [...seed] : []);
  useEffect(() => {
    if (seed) {
      setFonts([...seed]);
      return;
    }
    const bridge = api();
    if (!bridge) return;
    let stopped = false;
    const load = () => {
      void bridge.listFonts().then((next) => {
        if (!stopped) setFonts(next);
      }).catch(() => undefined);
    };
    load();
    window.addEventListener("sc-fonts", load);
    return () => {
      stopped = true;
      window.removeEventListener("sc-fonts", load);
    };
  }, [seed]);
  return fonts;
}
