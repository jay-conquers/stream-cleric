import { allows, api } from "../api";
import { platformVisible, visiblePlatforms, type PlatformSelection } from "../../shared/platform/selection";
import { useEffect, useRef, useState } from "react";
import { AlertOutputPicker } from "./AlertOutputPicker";
import { CheckRow } from "./CheckRow";
import { brand } from "../../shared/brand";
import { explainSpeechFailure, speechTestFailure } from "../../shared/speech-failure";
import { blockedWordsNote, type SharedBlockedWords } from "../../shared/blocked-words";
import { EMPTY_CHARACTER_VOICES } from "../../shared/character-voice";
import { DEFAULT_BUILTIN_TTS, ttsSavePatch } from "../../shared/tts-builtin";
import type { BuiltinTtsSettings } from "../../shared/tts-builtin";
import type { TtsPanel } from "../../shared/tts";
import { OverlayJump, type OverlayFocus } from "./OverlayJump";
import { SecondsField } from "./SecondsField";
import { SpeechOutputRouting } from "./SpeechOutputRouting";
import { SPEECH_OVERLAY_ROUTE_NOTE } from "../../shared/audio-output";
import { VoiceProviderPanel, type SpeechVoiceDraft, type SpeechVoiceDraftKey } from "./VoiceProviderPanel";

/** A speech panel before anything has been read. The Voice area starts from it too. */
export const EMPTY_TTS_PANEL: TtsPanel = {
  baseUrl: "http://127.0.0.1:17761",
  ok: false,
  error: "",
  state: null,
  shortcuts: { enabled: false, supported: true, detail: "Checking shortcut support…" },
  mode: "external",
  builtin: DEFAULT_BUILTIN_TTS,
  speakers: [],
  library: { phase: "idle", received: 0, total: 0, message: "", installed: [] },
  catalog: [],
  characters: EMPTY_CHARACTER_VOICES,
};

function SpeechStatus({ down, overlays }: { down: boolean; overlays: number }) {
  if (down) return <p className="tts-down">Service down</p>;
  if (overlays > 0) return <p className="tts-up">Connected</p>;
  return <p className="live-pill">Not connected</p>;
}

export function TtsView({
  enabledIds,
  panel: seeded,
  onOpenOverlay,
  onOpenEvents,
  onOpenSafety,
  sharedBlocked,
  audienceToken = 0,
}: {
  enabledIds?: readonly string[];
  panel?: TtsPanel;
  onOpenOverlay?: (focus: OverlayFocus) => void;
  onOpenEvents?: () => void;
  /** Opens the Safety rail on the Chat view, where the shared blocked-words list is edited. */
  onOpenSafety?: () => void;
  sharedBlocked?: SharedBlockedWords | null;
  /** Changes when a jump should scroll to Who can use !tts. */
  audienceToken?: number;
}) {
  const enabled = enabledIds ?? visiblePlatforms().map((entry) => entry.id);
  const selection = { confirmed: true, enabled: [...enabled] } satisfies PlatformSelection;
  const [panel, setPanel] = useState<TtsPanel>(seeded ?? EMPTY_TTS_PANEL);
  const [baseUrl, setBaseUrl] = useState(EMPTY_TTS_PANEL.baseUrl);
  const [testUser, setTestUser] = useState("viewer");
  const [testText, setTestText] = useState(`This is a test line from ${brand.displayName}.`);
  const [platform, setPlatform] = useState<"twitch" | "youtube" | "kick" | "test">("twitch");
  const [busy, setBusy] = useState(false);
  const [fetchedShared, setFetchedShared] = useState<SharedBlockedWords | null>(null);
  const shared = sharedBlocked !== undefined ? sharedBlocked : fetchedShared;

  useEffect(() => {
    if (sharedBlocked !== undefined) return;
    let gone = false;
    const load = api()?.blockedWords;
    if (!load) return;
    void load().then((next) => {
      if (!gone) setFetchedShared(next);
    }).catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [sharedBlocked]);

  useEffect(() => {
    if (!audienceToken) return;
    document.querySelector('[data-testid="tts-audience"]')?.scrollIntoView?.({ block: "start" });
  }, [audienceToken]);

  useEffect(() => {
    if (platform === "test" || enabled.includes(platform)) return;
    setPlatform(enabled.includes("youtube") ? "youtube" : "twitch");
  }, [enabled, platform]);

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    async function tick(): Promise<void> {
      const bridge = api();
      if (!bridge) return;
      try {
        const next = await bridge.ttsState();
        if (stopped) return;
        setPanel(next);
        setBaseUrl((current) => (document.activeElement?.id === "tts-base" ? current : next.baseUrl));
      } catch (err) {
        if (stopped) return;
        setPanel((current) => ({
          ...current,
          ok: false,
          state: null,
          error: err instanceof Error ? err.message : "Could not reach the external TTS service.",
        }));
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
    } catch (err) {
      setPanel((current) => ({ ...current, error: err instanceof Error ? err.message : "TTS request failed." }));
    } finally {
      setBusy(false);
    }
  }

  const state = panel.state;
  const down = !panel.ok;
  const desktop = allows(api()?.capabilities, "localTts");
  const testFailure = panel.mode === "builtin" ? speechTestFailure({ error: panel.error, recent: state?.recent }) : "";

  return (
    <section className="tts-page">
      <header className="redeem-bar">
        <div>
          <h2>Speech</h2>
          <p>
            {panel.mode === "builtin"
              ? "Reads lines on stream."
              : "Use a speech service I run."}
          </p>
        </div>
        <SpeechStatus down={down} overlays={panel.state?.overlays_connected ?? 0} />
      </header>

      {desktop && panel.mode === "external" && !panel.builtin.dismissedBuiltinBanner ? (
        <div className="banner">
          <p>An external speech service is configured. Built-in speech can run in this app instead, and the combined overlay page plays it.</p>
          <button type="button" onClick={() => void run(() => api()!.saveTtsSettings({ mode: "builtin", dismissedBuiltinBanner: true }))}>Use the built-in voice</button>
          <button type="button" onClick={() => void run(() => api()!.saveTtsSettings({ dismissedBuiltinBanner: true }))}>Keep my service</button>
        </div>
      ) : null}
      {panel.error ? (
        <div className="banner" data-testid="tts-error">
          <p>{panel.mode === "builtin" ? explainSpeechFailure(panel.error) || panel.error : panel.error}</p>
          {panel.characters?.runtime.detail ? (
            <details className="more-disclosure" data-testid="tts-error-details">
              <summary>Error details</summary>
              <pre>{panel.characters.runtime.detail}</pre>
            </details>
          ) : null}
        </div>
      ) : null}

      {desktop ? <div className="form-actions">
        <button
          type="button"
          className={panel.mode === "builtin" ? "primary" : "ghost"}
          onClick={() => void run(() => api()!.saveTtsSettings({ mode: "builtin" }))}
        >
          Built-in
        </button>
        <button
          type="button"
          className={panel.mode === "external" ? "primary" : "ghost"}
          onClick={() => void run(() => api()!.saveTtsSettings({ mode: "external" }))}
        >
          External service
        </button>
      </div> : null}
      {desktop ? (
        <section className="tts-live" data-testid="tts-live-strip">
          {down || !state ? (
            <p className="tts-wait">The queue, now playing, and recent log show up when the external service answers.</p>
          ) : (
            <>
              <article className="tts-now">
                <h3>Now playing</h3>
                {state.current && platformVisible(state.current.platform, selection) ? <Line platform={state.current.platform} user={state.current.user} text={state.current.text} /> : <p>Idle</p>}
              </article>

              <div className="tts-actions">
                <button type="button" className="primary" disabled={busy} onClick={() => void run(() => api()!.ttsCommand("skip"))}>
                  Skip
                </button>
                <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.ttsCommand("clear"))}>
                  Clear
                </button>
                <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.ttsCommand(state.paused ? "resume" : "pause"))}>
                  {state.paused ? "Resume" : "Pause"}
                </button>
                <button
                  type="button"
                  className={state.hold ? "text-button on" : "ghost"}
                  aria-pressed={state.hold}
                  disabled={busy}
                  onClick={() => void run(() => api()!.ttsCommand(state.hold ? "hold-off" : "hold-on"))}
                >
                  {state.hold ? "Holding for approval" : "Hold for approval"}
                </button>
                <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.ttsCommand("approve-next"))}>
                  Approve next
                </button>
              </div>

              <div className="tts-columns">
                <section>
                  <h3>Queue</h3>
                  {state.queue.length === 0 ? <p className="form-note">The play queue is empty.</p> : (
                    <ul className="tts-list">
                      {state.queue.filter((item) => platformVisible(item.platform, selection)).map((item) => (
                        <li key={`q-${item.id}`}>
                          <Line platform={item.platform} user={item.user} text={item.text} />
                          <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.ttsCommand("remove", item.id))}>Remove</button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
                <section>
                  <h3>Waiting for approval</h3>
                  {state.pending.length === 0 ? <p className="form-note">Nothing is waiting for approval.</p> : (
                    <ul className="tts-list">
                      {state.pending.filter((item) => platformVisible(item.platform, selection)).map((item) => (
                        <li key={`p-${item.id}`}>
                          <Line platform={item.platform} user={item.user} text={item.text} />
                          <div className="tts-item-actions">
                            <button type="button" className="primary" disabled={busy} onClick={() => void run(() => api()!.ttsCommand("approve", item.id))}>
                              Approve
                            </button>
                            <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.ttsCommand("reject", item.id))}>
                              Reject
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            </>
          )}
        </section>
      ) : null}
      {panel.mode === "builtin" ? <BuiltinFields panel={panel} busy={busy} run={run} onOpenOverlay={onOpenOverlay} onOpenEvents={onOpenEvents} onOpenSafety={onOpenSafety} shared={shared} /> : null}
      {desktop && panel.mode === "external" ? (
        <VoiceProviderPanel scope="speech" mode="external" busy={busy} run={run} baseUrl={baseUrl} onBaseUrl={setBaseUrl} />
      ) : null}

      {desktop ? (
        <details className="more-disclosure">
          <summary>Shortcuts and status</summary>
          <CheckRow
            checked={panel.shortcuts.enabled}
            disabled={busy}
            onChange={(shortcuts) => void run(() => api()!.saveTtsSettings({ shortcuts }))}
          >
            Global shortcuts
          </CheckRow>
          <p className="form-note">{panel.shortcuts.detail}</p>
          {down || !state ? null : (
            <>
          <dl className="tts-status">
            {enabled.includes("twitch") ? <div><dt>Twitch</dt><dd>{state.status.twitch || "—"}</dd></div> : null}
            {enabled.includes("youtube") ? <div><dt>YouTube</dt><dd>{state.status.youtube || "—"}</dd></div> : null}
            {enabled.includes("youtube") ? <div><dt>YouTube subs</dt><dd>{state.status.youtube_subs || "—"}</dd></div> : null}
            <div><dt>OBS pages listening</dt><dd>{state.overlays_connected}</dd></div>
          </dl>

          <dl className="tts-stats">
            <div><dt>Accepted</dt><dd>{state.stats.accepted}</dd></div>
            <div><dt>Blocked</dt><dd>{state.stats.blocked}</dd></div>
            <div><dt>Cooldown</dt><dd>{state.stats.cooldown}</dd></div>
            <div><dt>Played</dt><dd>{state.stats.played}</dd></div>
            <div><dt>Skipped</dt><dd>{state.stats.skipped}</dd></div>
            <div><dt>Expired</dt><dd>{state.stats.expired}</dd></div>
            <div><dt>Failed</dt><dd>{state.stats.failed}</dd></div>
          </dl>

          <section className="tts-recent">
            <h3>Recent</h3>
            {state.recent.length === 0 ? <p className="form-note">No recent lines.</p> : (
              <ul>
                {state.recent.filter((item) => platformVisible(item.platform, selection)).map((item, index) => (
                  <li key={`${item.t}-${index}`}>
                    <span>{item.t}</span>
                    <strong>{item.result || "line"}</strong>
                    <em>{[item.platform, item.user].filter(Boolean).join(" · ")}</em>
                    <p>{item.text}</p>
                    {item.result === "failed" && item.reason && item.reason !== "failed" ? (
                      <small>{explainSpeechFailure(item.reason) || item.reason}</small>
                    ) : item.reason ? <small>{item.reason}</small> : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
            </>
          )}
        </details>
      ) : (
        <p className="form-note">Voice setup and the local speaker stay on the desktop app. This page still shows the queue and plays through the overlay.</p>
      )}
      {!down && state ? (
        <form
          className="tts-test"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              const bridge = api();
              if (!bridge) return panel;
              const sent = await bridge.ttsInject({ platform, user: testUser, text: testText });
              await new Promise((resolve) => window.setTimeout(resolve, 400));
              return bridge.ttsState().catch(() => sent);
            });
          }}
        >
          <h3>Send a test line</h3>
          <div className="custom-offset">
            <label>
              Platform
              <select
                value={platform === "test" || enabled.includes(platform) ? platform : enabled.includes("youtube") ? "youtube" : "twitch"}
                onChange={(event) => {
                  const value = event.target.value;
                  setPlatform(value === "youtube" || value === "kick" || value === "test" ? value : "twitch");
                }}
              >
                {enabled.includes("twitch") ? <option value="twitch">Twitch</option> : null}
                {enabled.includes("youtube") ? <option value="youtube">YouTube</option> : null}
                {enabled.includes("kick") ? <option value="kick">Kick</option> : null}
                <option value="test">Test</option>
              </select>
            </label>
            <label>
              User
              <input value={testUser} onChange={(event) => setTestUser(event.target.value)} />
            </label>
          </div>
          <label>
            Text
            <input value={testText} onChange={(event) => setTestText(event.target.value)} />
          </label>
          <button type="submit" className="ghost" disabled={busy}>
            Queue test line
          </button>
          {testFailure ? <p className="form-error" role="alert" data-testid="tts-test-failure">{testFailure}</p> : null}
        </form>
      ) : null}
    </section>
  );
}

function BuiltinFields({
  panel,
  busy,
  run,
  onOpenOverlay,
  onOpenEvents,
  onOpenSafety,
  shared,
}: {
  panel: TtsPanel;
  busy: boolean;
  run: (work: () => Promise<TtsPanel>) => Promise<void>;
  onOpenOverlay?: (focus: OverlayFocus) => void;
  onOpenEvents?: () => void;
  onOpenSafety?: () => void;
  shared: SharedBlockedWords | null;
}) {
  const saved = panel.builtin;
  const [piperBin, setPiperBin] = useState(saved.piperBin);
  const [modelPath, setModelPath] = useState(saved.modelPath);
  const [speakerName, setSpeakerName] = useState(saved.speakerName);
  const [lengthScale, setLengthScale] = useState(String(saved.lengthScale));
  const [noiseScale, setNoiseScale] = useState(String(saved.noiseScale));
  const [noiseW, setNoiseW] = useState(String(saved.noiseW));
  const [sentenceSilence, setSentenceSilence] = useState(String(saved.sentenceSilence));
  const [outputDeviceId, setOutputDeviceId] = useState(saved.outputDeviceId);
  const edited = useRef(new Set<string>());
  const [words, setWords] = useState(saved.pronunciations.map((item) => `${item.from}=${item.to}`).join("\n"));
  const [gainDb, setGainDb] = useState(String(saved.gainDb));
  const [bitsMin, setBitsMin] = useState(String(saved.bitsMin));
  const [superChatMin, setSuperChatMin] = useState(String(saved.superChatMin));
  const [giftWindowSec, setGiftWindowSec] = useState(String(saved.giftWindowSec));
  const [raidDelaySec, setRaidDelaySec] = useState(String(saved.raidDelaySec));
  const [templates, setTemplates] = useState(saved.templates);
  const desktop = allows(api()?.capabilities, "localTts");
  const library = panel.library;

  useEffect(() => {
    if (!desktop || saved.engine !== "piper" || saved.piperBin || library.phase !== "idle") return;
    void run(() => api()!.ttsLibrary("install-piper"));
  }, [desktop, saved.engine, saved.piperBin, library.phase]);

  useEffect(() => {
    const skip = edited.current;
    if (!skip.has("lengthScale")) setLengthScale(String(saved.lengthScale));
    if (!skip.has("noiseScale")) setNoiseScale(String(saved.noiseScale));
    if (!skip.has("noiseW")) setNoiseW(String(saved.noiseW));
    if (!skip.has("sentenceSilence")) setSentenceSilence(String(saved.sentenceSilence));
    if (!skip.has("piperBin")) setPiperBin(saved.piperBin);
    if (!skip.has("modelPath")) setModelPath(saved.modelPath);
    if (!skip.has("speakerName")) setSpeakerName(saved.speakerName);
    if (!skip.has("outputDeviceId")) setOutputDeviceId(saved.outputDeviceId);
    if (!skip.has("gainDb")) setGainDb(String(saved.gainDb));
    if (!skip.has("bitsMin")) setBitsMin(String(saved.bitsMin));
    if (!skip.has("superChatMin")) setSuperChatMin(String(saved.superChatMin));
    if (!skip.has("giftWindowSec")) setGiftWindowSec(String(saved.giftWindowSec));
    if (!skip.has("raidDelaySec")) setRaidDelaySec(String(saved.raidDelaySec));
    if (!skip.has("pronunciations")) setWords(saved.pronunciations.map((item) => `${item.from}=${item.to}`).join("\n"));
    if (!skip.has("templates")) setTemplates(saved.templates);
  }, [saved]);

  function touch(key: string): void {
    edited.current.add(key);
  }

  /** The draft of the engine and voice fields the provider panel shows. Each is set by name, the way the form's other fields are. */
  const voiceDraft: SpeechVoiceDraft = { piperBin, modelPath, speakerName, lengthScale, noiseScale, noiseW, sentenceSilence, gainDb };
  const setVoiceField: { [K in SpeechVoiceDraftKey]: (value: string) => void } = {
    piperBin: setPiperBin,
    modelPath: setModelPath,
    speakerName: setSpeakerName,
    lengthScale: setLengthScale,
    noiseScale: setNoiseScale,
    noiseW: setNoiseW,
    sentenceSilence: setSentenceSilence,
    gainDb: setGainDb,
  };
  function editVoice(key: SpeechVoiceDraftKey, value: string): void {
    touch(key);
    setVoiceField[key](value);
  }

  function commit(patch: Partial<BuiltinTtsSettings>, key: string): void {
    touch(key);
    void run(() => api()!.saveTtsSettings(patch));
  }

  return (
    <form
      className="tts-builtin"
      onSubmit={(event) => {
        event.preventDefault();
        const pronunciations = words.split("\n").map((line) => {
          const [from, ...rest] = line.split("=");
          return { from: (from ?? "").trim(), to: rest.join("=").trim() };
        }).filter((item) => item.from);
        const patch = ttsSavePatch({
          mode: "builtin",
          piperBin,
          modelPath,
          speakerName,
          lengthScale: Number(lengthScale),
          noiseScale: Number(noiseScale),
          noiseW: Number(noiseW),
          sentenceSilence: Number(sentenceSilence),
          outputDeviceId,
          pronunciations,
          gainDb: Number(gainDb),
          bitsMin: Number(bitsMin),
          superChatMin: Number(superChatMin),
          giftWindowSec: Number(giftWindowSec),
          raidDelaySec: Number(raidDelaySec),
          templates,
        }, [...edited.current]);
        if (Object.keys(patch).every((key) => key === "mode")) return;
        void run(() => api()!.saveTtsSettings(patch));
      }}
    >
      {desktop ? (
        <VoiceProviderPanel
          scope="speech"
          mode="builtin"
          busy={busy}
          run={run}
          saved={saved}
          library={library}
          speakers={panel.speakers}
          draft={voiceDraft}
          onDraft={editVoice}
          commit={commit}
        />
      ) : null}
      {desktop ? (
        <details className="more-disclosure" id="tts-sec-output" data-testid="tts-sec-output">
          <summary>Output device</summary>
          <AlertOutputPicker
            deviceId={outputDeviceId}
            onDeviceId={(id) => {
              touch("outputDeviceId");
              setOutputDeviceId(id);
              void run(() => api()!.saveTtsSettings({ outputDeviceId: id }));
            }}
            onTest={(id) => {
              touch("outputDeviceId");
              setOutputDeviceId(id);
              void run(() => api()!.saveTtsSettings({ outputDeviceId: id }));
            }}
          />
          <SpeechOutputRouting deviceId={outputDeviceId} />
        </details>
      ) : null}
      <details className="more-disclosure" id="tts-sec-overlay" data-testid="tts-card-link">
        <summary>On the overlay</summary>
        <section className="tts-card-link">
          <p className="form-note">The speech card's look, size, and placement are on the Speech widget.</p>
          <OverlayJump pane="layout" widgetType="builtin.speech" testId="tts-open-card" onOpen={onOpenOverlay}>
            Open the Speech widget
          </OverlayJump>
          <p className="form-note">{SPEECH_OVERLAY_ROUTE_NOTE} Speech volume is on Overlay → Audio. Gain above is added on top of that level.</p>
          <OverlayJump pane="audio" testId="tts-open-audio" onOpen={onOpenOverlay}>
            Open Overlay → Audio
          </OverlayJump>
        </section>
      </details>
      <details className="more-disclosure" id="tts-sec-pronunciations" data-testid="tts-sec-pronunciations">
        <summary>Pronunciations</summary>
        <label className="stacked-field pronunciations">
          Pronunciations
          <textarea value={words} onChange={(event) => { touch("pronunciations"); setWords(event.target.value); }} placeholder={"word=spoken"} rows={4} />
        </label>
      </details>
      <details className="more-disclosure" id="tts-sec-filters" data-testid="speech-blocked-words">
        <summary>Skip lines</summary>
        <p className="form-note">
          {shared ? blockedWordsNote("speech", shared.speech, shared.words.length) : "Blocked words are listed on Chat → Safety."}
        </p>
        <button type="button" className="text-button" data-testid="open-safety-filters" onClick={() => onOpenSafety?.()}>
          Open Chat → Safety
        </button>
      </details>
      <details className="more-disclosure" id="tts-sec-events" data-testid="tts-sec-events">
        <summary>Events</summary>
        <p className="form-note">Spoken lines and chat replies for follows, subs, tips, and stream start are on Events → Alerts.</p>
        {onOpenEvents ? (
          <button type="button" className="ghost" data-testid="open-events-alerts" onClick={onOpenEvents}>
            Open Events → Alerts
          </button>
        ) : null}
      </details>
      <details className="more-disclosure" id="tts-sec-audience" data-testid="tts-audience">
        <summary>Who can use !tts</summary>
        <select
          aria-label="Who can use !tts"
          data-testid="tts-command-audience"
          value={saved.commandAudience}
          onChange={(event) => {
            const commandAudience = event.target.value === "subs" || event.target.value === "vips" || event.target.value === "mods" ? event.target.value : "everyone";
            void run(() => api()!.saveTtsSettings({ commandAudience }));
          }}
        >
          <option value="everyone">Everyone</option>
          <option value="subs">Subscribers</option>
          <option value="vips">VIPs</option>
          <option value="mods">Moderators</option>
        </select>
        <PlatformToggles
          flags={saved.triggerPlatforms.command}
          disabled={busy}
          onChange={(flags) => void run(() => api()!.saveTtsSettings({ triggerPlatforms: { ...saved.triggerPlatforms, command: flags } }))}
        />
        <div className="custom-offset">
          <SecondsField
            label="Cooldown between spoken lines (seconds)"
            testId="tts-cooldown"
            ms={saved.cooldownMs}
            disabled={busy}
            onSave={(ms) => void run(() => api()!.saveTtsSettings({ cooldownMs: ms }))}
          />
          <SecondsField
            label="Per-person cooldown between spoken lines (seconds)"
            testId="tts-user-cooldown"
            ms={saved.userCooldownMs}
            disabled={busy}
            onSave={(ms) => void run(() => api()!.saveTtsSettings({ userCooldownMs: ms }))}
          />
        </div>
        <p className="form-note">These pauses apply to every spoken line, not only !tts. 0 turns the matching pause off.</p>
        <p className="form-note">Mods can type !tts skip, !tts clear, or !tts followed by a line. The combined /overlay page plays the audio and shows the card. /overlay/tts is an extra page, not required. Save keeps a Piper path, voice file, speaker, or font you did not clear.</p>
      </details>
      <button type="submit" className="primary" disabled={busy}>Save voice</button>
    </form>
  );
}

function PlatformToggles({
  flags,
  disabled,
  onChange,
}: {
  flags: { twitch: boolean; youtube: boolean; kick: boolean };
  disabled: boolean;
  onChange: (flags: { twitch: boolean; youtube: boolean; kick: boolean }) => void;
}) {
  return (
    <div className="custom-offset">
      {(["twitch", "youtube", "kick"] as const).map((id) => (
        <CheckRow key={id} checked={flags[id]} disabled={disabled} onChange={(on) => onChange({ ...flags, [id]: on })}>
          {id === "twitch" ? "Twitch" : id === "youtube" ? "YouTube" : "Kick"}
        </CheckRow>
      ))}
    </div>
  );
}

function Line({ platform, user, text }: { platform: string; user: string; text: string }) {
  const who = [platform, user].filter(Boolean).join(" · ");
  return (
    <p className="tts-line">
      {who ? <strong>{who}</strong> : null}
      <span>{text || "—"}</span>
    </p>
  );
}
