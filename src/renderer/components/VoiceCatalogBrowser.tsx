import { useState, type ReactNode } from "react";
import type { TtsVoiceChoice } from "../../shared/tts";
import { filterVoiceCatalog, voiceCatalogFacets, voiceLanguageName } from "../../shared/voice-catalog";

/**
 * The voice catalogue browser Speech and Ask share: the Show/Hide voices
 * toggle (which loads the catalogue the first time it opens with nothing to
 * show), the search / language / quality filters, and the matching rows.
 * It owns only what is on screen. Each host supplies the row's buttons,
 * because the two pages mean different things by the same row: Speech's
 * Download saves the voice as the global Speech voice, while Ask's only
 * fetches the file and its Use picks it for one character.
 */
export function VoiceCatalogBrowser({
  catalog,
  busy,
  onLoadCatalog,
  renderActions,
}: {
  catalog: readonly TtsVoiceChoice[];
  busy: boolean;
  /** Called when the browser opens and the catalogue has nothing to show yet. */
  onLoadCatalog: () => void;
  /** The row's buttons, rendered after its line. The host owns what they write. */
  renderActions: (voice: TtsVoiceChoice) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const [language, setLanguage] = useState("");
  const [quality, setQuality] = useState("");
  const { languages, qualities } = voiceCatalogFacets(catalog);
  const shown = filterVoiceCatalog(catalog, query, language, quality);
  return (
    <>
      <div className="form-actions">
        <button
          type="button"
          className="ghost"
          disabled={busy}
          onClick={() => {
            const next = !expanded;
            setExpanded(next);
            if (next && catalog.length === 0) onLoadCatalog();
          }}
        >
          {expanded ? "Hide voices" : "Show voices"}
        </button>
      </div>
      {expanded && catalog.length > 0 ? (
        <>
          <div className="custom-offset">
            <label>Search<input value={query} onChange={(event) => setQuery(event.target.value)} /></label>
            <label>
              Language
              <select value={language} onChange={(event) => setLanguage(event.target.value)}>
                <option value="">All</option>
                {languages.map((code) => <option key={code} value={code}>{voiceLanguageName(catalog, code)}</option>)}
              </select>
            </label>
            <label>
              Quality
              <select value={quality} onChange={(event) => setQuality(event.target.value)}>
                <option value="">All</option>
                {qualities.map((level) => <option key={level} value={level}>{level}</option>)}
              </select>
            </label>
          </div>
          <ul className="tts-list">
            {shown.map((voice) => (
              <li key={voice.id}>
                <p className="tts-line">
                  <strong>{[voice.language, voice.quality].filter(Boolean).join(" · ")}</strong>
                  <span>{voice.name}{voice.speakers.length > 1 ? ` · ${voice.speakers.length} speakers` : ""}</span>
                </p>
                {renderActions(voice)}
              </li>
            ))}
          </ul>
          {shown.length === 0 ? <p className="form-note">No voices match that search.</p> : null}
        </>
      ) : null}
    </>
  );
}
