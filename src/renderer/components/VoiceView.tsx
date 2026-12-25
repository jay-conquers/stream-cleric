import { useCallback, useEffect, useState } from "react";
import { allows, api } from "../api";
import { allowAskLeave } from "../ask-leave";
import { VOICE_TABS, type VoiceTab } from "../../shared/desk-tabs";
import type { TtsPanel, TtsVoiceChoice } from "../../shared/tts";
import { AskView } from "./AskView";
import { CharacterVoiceSetup } from "./CharacterVoiceSetup";
import type { OverlayFocus } from "./OverlayJump";
import { SubNav } from "./SubNav";
import { EMPTY_TTS_PANEL, TtsView } from "./TtsView";
import { VoiceCatalogBrowser } from "./VoiceCatalogBrowser";

/** What the catalogue's Use hands the character on the Ask sheet: the voice, and its file when it was just downloaded. */
export type PersonaVoiceUse = (voice: TtsVoiceChoice, modelPath: string) => void;

/**
 * The Voice area. Speech and Ask are two tabs of one page over one voice
 * layer, so the tab row sits at the top like every other page, and the things
 * both tabs use sit below it, once: the voice catalogue and the character-voice
 * setup. Each tab then keeps its own body and live surface: the Speech queue
 * and approvals, and the Ask characters and answers.
 *
 * The catalogue keeps what each tab meant by a row before the merge. On the
 * Speech tab, Download saves the voice as the Speech voice. On the Ask tab it
 * only fetches the voice, and Use gives it to the character being edited, so
 * the Speech voice is never touched from there.
 */
export function VoiceView({
  tab,
  onTab,
  enabledIds,
  panel: seeded,
  onOpenOverlay,
  onOpenEvents,
  onOpenSafety,
  audienceToken = 0,
}: {
  tab: VoiceTab;
  /** Opens the other tab. A dirty Ask sheet is asked about first. */
  onTab: (tab: VoiceTab) => void;
  enabledIds?: readonly string[];
  /** The speech panel to start from, before the first read answers. */
  panel?: TtsPanel;
  onOpenOverlay?: (focus: OverlayFocus) => void;
  onOpenEvents?: () => void;
  /** Opens the Safety rail on the Chat view, where the shared blocked-words list is edited. */
  onOpenSafety?: () => void;
  audienceToken?: number;
}) {
  const [panel, setPanel] = useState<TtsPanel>(seeded ?? EMPTY_TTS_PANEL);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  /** The voice the catalogue last fetched on the Ask tab, and the file it landed in. */
  const [picked, setPicked] = useState<{ id: string; path: string } | null>(null);
  /**
   * The Ask sheet's Use, while a character is open. The sheet hands it over and
   * takes it back with null. It is kept in a box: a function handed to a state
   * setter would be run as the updater instead of being kept.
   */
  const [personaUse, setPersonaUse] = useState<{ apply: PersonaVoiceUse } | null>(null);
  const registerPersonaUse = useCallback((apply: PersonaVoiceUse | null): void => {
    setPersonaUse(apply ? { apply } : null);
    // A fetched voice belongs to the character that was being edited. With no character, it is nobody's.
    if (!apply) setPicked(null);
  }, []);
  const desktop = allows(api()?.capabilities, "localTts");

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    async function tick(): Promise<void> {
      const load = api()?.ttsState;
      if (!load) return;
      try {
        const next = await load();
        if (!stopped) setPanel(next);
      } catch {
        // The Speech tab shows the speech service's own error. The shared block keeps its last state.
      }
    }
    function arm(): void {
      window.clearInterval(timer);
      const hidden = document.visibilityState === "hidden";
      timer = window.setInterval(() => void tick(), hidden ? 4000 : 1000);
    }
    void tick();
    arm();
    document.addEventListener("visibilitychange", arm);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", arm);
    };
  }, []);

  async function run(work: () => Promise<TtsPanel>): Promise<void> {
    setBusy(true);
    try {
      setPanel(await work());
      setFailure("");
    } catch (err) {
      setFailure(err instanceof Error ? err.message : "Voice request failed.");
    } finally {
      setBusy(false);
    }
  }

  async function library(op: string, id = ""): Promise<TtsPanel> {
    const next = await api()!.ttsLibrary(op, id);
    if (id) {
      // A fetched voice is on disk now. Take its file from the installed list, never from the saved Speech voice.
      const path = next.library.installed.find((item) => item.id === id)?.path ?? "";
      if (path) setPicked({ id, path });
    }
    return next;
  }

  const builtin = desktop && panel.mode === "builtin";
  // The catalogue is a Speech field in built-in mode, the way it was on that page. Ask always lists it.
  const showCatalog = builtin || tab === "ask";
  const shared = showCatalog || builtin;
  const installed = panel.library.installed.map((item) => item.id);

  return (
    <section className="voice-page" data-testid="voice-page">
      <SubNav
        label="Voice"
        className="voice-sub"
        testId="voice-tabs"
        items={VOICE_TABS}
        value={tab}
        itemTestId={(id) => `voice-tab-${id}`}
        onChange={(next) => {
          if (next === tab) return;
          allowAskLeave(() => onTab(next));
        }}
      />
      {shared ? (
        <section className="voice-shared" data-testid="voice-shared">
          <p className="count">The catalogue and the character voices are shared by the Speech and Ask tabs.</p>
          {failure ? <p className="form-error" role="alert" data-testid="voice-error">{failure}</p> : null}
          {showCatalog ? (
            <details className="more-disclosure" data-testid="voice-catalog">
              <summary>Voice catalogue</summary>
              <VoiceCatalogBrowser
                catalog={panel.catalog}
                busy={busy}
                onLoadCatalog={() => void run(() => library("catalog"))}
                renderActions={(voice) => tab === "speech" ? (
                  <>
                    {/* Download is the Speech tab's explicit selection: it saves the voice as the Speech voice. */}
                    <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.ttsLibrary("use-voice", voice.id))}>Download</button>
                    <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.ttsLibrary("preview", voice.id))}>Preview</button>
                    {installed.includes(voice.id) ? <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.ttsLibrary("delete-voice", voice.id))}>Delete</button> : null}
                  </>
                ) : (
                  <div className="tts-actions">
                    {personaUse ? (
                      <button
                        type="button"
                        className="ghost"
                        disabled={busy}
                        onClick={() => personaUse.apply(voice, picked?.id === voice.id ? picked.path : "")}
                      >
                        Use
                      </button>
                    ) : null}
                    <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => library("preview", voice.id))}>Preview</button>
                    <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => library("download-voice", voice.id))}>Download</button>
                  </div>
                )}
              />
            </details>
          ) : null}
          {builtin ? (
            <details className="more-disclosure" id="tts-sec-character" data-testid="tts-sec-character">
              <summary>Character voices</summary>
              <CharacterVoiceSetup panel={panel} busy={busy} run={run} />
            </details>
          ) : null}
        </section>
      ) : null}
      {tab === "speech" ? (
        <TtsView
          enabledIds={enabledIds}
          panel={panel}
          onOpenOverlay={onOpenOverlay}
          onOpenEvents={onOpenEvents}
          onOpenSafety={onOpenSafety}
          audienceToken={audienceToken}
        />
      ) : (
        <AskView onOpenSafety={onOpenSafety} onOpenOverlay={onOpenOverlay} onRegisterVoiceUse={registerPersonaUse} />
      )}
    </section>
  );
}
