import { allows, api } from "../api";
import { platformVisible, visiblePlatforms, type PlatformSelection } from "../../shared/platform/selection";
import { useEffect, useRef, useState } from "react";
import { AlertOutputPicker } from "./AlertOutputPicker";
import { CheckRow } from "./CheckRow";
import { SliderField } from "./SliderField";
import { brand } from "../../shared/brand";
import { explainSpeechFailure, speechTestFailure } from "../../shared/speech-failure";
import { blockedWordsNote, type SharedBlockedWords } from "../../shared/blocked-words";
import { CHARACTER_GPU_NOTE, CHARACTER_RIGHTS_NOTE, CHARACTER_SETUP_HINT, EMPTY_CHARACTER_VOICES } from "../../shared/character-voice";
import { CharacterVoicePicker, characterEngineReady } from "./CharacterVoicePicker";
import { formatByteCount } from "../../shared/rvc-release";
import { DEFAULT_BUILTIN_TTS, ttsSavePatch } from "../../shared/tts-builtin";
import type { TtsPanel, TtsVoiceChoice } from "../../shared/tts";
import { filterVoiceCatalog, voiceCatalogFacets, voiceLanguageName } from "../../shared/voice-catalog";
import { OverlayJump, type OverlayFocus } from "./OverlayJump";
import { PathField } from "./SpeechCardSettings";

const EMPTY: TtsPanel = {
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
  onOpenBot,
  sharedBlocked,
  audienceToken = 0,
}: {
  enabledIds?: readonly string[];
  panel?: TtsPanel;
  onOpenOverlay?: (focus: OverlayFocus) => void;
  onOpenEvents?: () => void;
  onOpenBot?: () => void;
  sharedBlocked?: SharedBlockedWords | null;
  /** Changes when a jump should scroll to Who can use !tts. */
  audienceToken?: number;
}) {
  const enabled = enabledIds ?? visiblePlatforms().map((entry) => entry.id);
  const selection = { confirmed: true, enabled: [...enabled] } satisfies PlatformSelection;
  const [panel, setPanel] = useState<TtsPanel>(seeded ?? EMPTY);
  const [baseUrl, setBaseUrl] = useState(EMPTY.baseUrl);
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
      {panel.mode === "builtin" ? <BuiltinFields panel={panel} busy={busy} run={run} onOpenOverlay={onOpenOverlay} onOpenEvents={onOpenEvents} onOpenBot={onOpenBot} shared={shared} /> : null}
      {desktop && panel.mode === "external" ? (
      <form
        className="tts-address"
        onSubmit={(event) => {
          event.preventDefault();
          void run(() => api()!.saveTtsSettings({ baseUrl }));
        }}
      >
        <label>
          Service address
          <input id="tts-base" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} spellCheck={false} />
        </label>
        <button type="submit" className="ghost">
          Save address
        </button>
      </form>
      ) : null}

      {desktop ? (
        <details className="more-disclosure">
          <summary>Queue and shortcuts</summary>
          <CheckRow
            checked={panel.shortcuts.enabled}
            disabled={busy}
            onChange={(shortcuts) => void run(() => api()!.saveTtsSettings({ shortcuts }))}
          >
            Global shortcuts
          </CheckRow>
          <p className="form-note">{panel.shortcuts.detail}</p>
          {down || !state ? (
            <p className="tts-wait">The queue, now playing, and recent log show up when the external service answers.</p>
          ) : (
            <>
          <dl className="tts-status">
            {enabled.includes("twitch") ? <div><dt>Twitch</dt><dd>{state.status.twitch || "—"}</dd></div> : null}
            {enabled.includes("youtube") ? <div><dt>YouTube</dt><dd>{state.status.youtube || "—"}</dd></div> : null}
            {enabled.includes("youtube") ? <div><dt>YouTube subs</dt><dd>{state.status.youtube_subs || "—"}</dd></div> : null}
            <div><dt>OBS pages listening</dt><dd>{state.overlays_connected}</dd></div>
          </dl>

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
  onOpenBot,
  shared,
}: {
  panel: TtsPanel;
  busy: boolean;
  run: (work: () => Promise<TtsPanel>) => Promise<void>;
  onOpenOverlay?: (focus: OverlayFocus) => void;
  onOpenEvents?: () => void;
  onOpenBot?: () => void;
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
  const [characterVoice, setCharacterVoice] = useState(saved.characterVoice);
  const [characterPitch, setCharacterPitch] = useState(String(saved.characterPitch));
  const [characterLengthScale, setCharacterLengthScale] = useState(saved.characterLengthScale == null ? "" : String(saved.characterLengthScale));
  const [query, setQuery] = useState("");
  const [language, setLanguage] = useState("");
  const [quality, setQuality] = useState("");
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
    if (!skip.has("characterVoice")) setCharacterVoice(saved.characterVoice);
    if (!skip.has("characterPitch")) setCharacterPitch(String(saved.characterPitch));
    if (!skip.has("characterLengthScale")) setCharacterLengthScale(saved.characterLengthScale == null ? "" : String(saved.characterLengthScale));
  }, [saved]);

  function touch(key: string): void {
    edited.current.add(key);
  }

  function commit(patch: Parameters<NonNullable<ReturnType<typeof api>>["saveTtsSettings"]>[0], key: string): void {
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
          characterVoice,
          characterPitch: Number(characterPitch),
          characterLengthScale: characterLengthScale.trim() === "" ? null : Number(characterLengthScale),
        }, [...edited.current]);
        if (Object.keys(patch).every((key) => key === "mode")) return;
        void run(() => api()!.saveTtsSettings(patch));
      }}
    >
      {desktop ? (
        <>
          {library.phase === "downloading" || library.phase === "checking" || library.phase === "extracting" ? (
            <p className="form-note">{library.message}{library.total > 0 ? ` ${Math.min(100, Math.round((library.received / library.total) * 100))}%` : ""}</p>
          ) : null}
          {library.phase === "error" ? (
            <div className="banner">
              <p>{library.message}</p>
              <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.ttsLibrary("install-piper"))}>Try again</button>
            </div>
          ) : null}
          <VoiceBrowser
            catalog={panel.catalog}
            installed={library.installed.map((item) => item.id)}
            query={query}
            language={language}
            quality={quality}
            busy={busy}
            onQuery={setQuery}
            onLanguage={setLanguage}
            onQuality={setQuality}
            onCatalog={() => void run(() => api()!.ttsLibrary("catalog"))}
            // Download is this page's explicit selection: it saves the voice as the global Speech voice.
            onDownload={(id) => void run(() => api()!.ttsLibrary("use-voice", id))}
            onPreview={(id) => void run(() => api()!.ttsLibrary("preview", id))}
            onDelete={(id) => void run(() => api()!.ttsLibrary("delete-voice", id))}
          />
          <details>
            <summary>Use a voice file…</summary>
            <p className="form-note">Built-in speech downloads Piper the first time it is turned on, then a voice from the list. The speaker name is a name from speaker_id_map.</p>
            {library.phase === "ready" && saved.piperBin ? <p className="form-note">{library.message || "Piper is ready."}</p> : null}
            <PathField label="Piper program" value={piperBin} onChange={(value) => { touch("piperBin"); setPiperBin(value); }} kind="piper" />
            <PathField label="Voice file" value={modelPath} onChange={(value) => { touch("modelPath"); setModelPath(value); }} kind="voice" />
          </details>
        </>
      ) : null}
      {desktop ? (
        <>
          <label>
            Speaker
            {panel.speakers.length > 0 ? (
              <select value={speakerName} onChange={(event) => { touch("speakerName"); setSpeakerName(event.target.value); }}>
                <option value="">Default speaker</option>
                {panel.speakers.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            ) : (
              <input value={speakerName} onChange={(event) => { touch("speakerName"); setSpeakerName(event.target.value); }} placeholder="Speaker name" />
            )}
          </label>
          <div className="custom-offset">
            <SliderField label="Speed" min={0.5} max={2} step={0.05} value={lengthScale} onDraft={(next) => { touch("lengthScale"); setLengthScale(next); }} />
            <details className="more-disclosure voice-more"><summary>More voice</summary>
            <SliderField label="Variation" min={0} max={1} step={0.05} value={noiseScale} valueClassName="voice-value" onDraft={(next) => { touch("noiseScale"); setNoiseScale(next); }} />
            <SliderField label="Noise" min={0} max={1} step={0.05} value={noiseW} valueClassName="voice-value" onDraft={(next) => { touch("noiseW"); setNoiseW(next); }} />
            <SliderField label="Pause between sentences" min={0} max={2} step={0.05} value={sentenceSilence} valueClassName="voice-value" onDraft={(next) => { touch("sentenceSilence"); setSentenceSilence(next); }} />
            <SliderField label="Loudness" min={-20} max={20} step={1} value={gainDb} valueClassName="voice-value" onDraft={(next) => { touch("gainDb"); setGainDb(next); }} onCommit={(value) => commit({ gainDb: value }, "gainDb")} />
            <CharacterVoiceList
              panel={panel}
              busy={busy}
              run={run}
              voiceId={characterVoice}
              pitch={characterPitch}
              lengthScale={characterLengthScale}
              onVoice={(id) => { touch("characterVoice"); setCharacterVoice(id); }}
              onPitch={(value) => { touch("characterPitch"); setCharacterPitch(value); }}
              onLengthScale={(value) => { touch("characterLengthScale"); setCharacterLengthScale(value); }}
            />
            </details>
          </div>
          <button
            type="button"
            className="ghost"
            disabled={busy}
            onClick={() => void run(() => api()!.ttsLibrary("reset-scales"))}
          >
            Reset to voice defaults
          </button>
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
          <label>
            Engine
            <select
              value={saved.engine}
              onChange={(event) => void run(() => api()!.saveTtsSettings({ engine: event.target.value === "system" || event.target.value === "espeak" ? event.target.value : "piper" }))}
            >
              <option value="piper">Piper</option>
              <option value="system">System voice</option>
              <option value="espeak">espeak-ng</option>
            </select>
          </label>
        </>
      ) : null}
      <section className="tts-card-link" data-testid="tts-card-link">
        <h3>On the overlay</h3>
        <p className="form-note">The speech card's look, size, and placement are on the Speech widget.</p>
        <OverlayJump pane="layout" widgetType="builtin.speech" testId="tts-open-card" onOpen={onOpenOverlay}>
          Open the Speech widget
        </OverlayJump>
        <p className="form-note">Speech volume is on Overlay → Audio. Gain above is added on top of that level. Leave the output device empty to play only through the overlay. A chosen device also plays the line at full level.</p>
        <OverlayJump pane="audio" testId="tts-open-audio" onOpen={onOpenOverlay}>
          Open Overlay → Audio
        </OverlayJump>
      </section>
      <label className="stacked-field pronunciations">
        Pronunciations
        <textarea value={words} onChange={(event) => { touch("pronunciations"); setWords(event.target.value); }} placeholder={"word=spoken"} rows={4} />
      </label>
      <section data-testid="speech-blocked-words">
        <h3>Skip lines containing</h3>
        <p className="form-note">
          {shared ? blockedWordsNote("speech", shared.speech, shared.words.length) : "Blocked words are listed on Bot → Moderation."}
        </p>
        <button type="button" className="text-button" data-testid="open-bot-moderation" onClick={() => onOpenBot?.()}>
          Open Bot → Moderation
        </button>
      </section>
      <p className="form-note">Spoken lines and chat replies for follows, subs, tips, and stream start are on Events → Alerts.</p>
      {onOpenEvents ? (
        <button type="button" className="ghost" data-testid="open-events-alerts" onClick={onOpenEvents}>
          Open Events → Alerts
        </button>
      ) : null}
      <section data-testid="tts-audience">
        <h3 id="tts-audience-heading">Who can use !tts</h3>
          <select
            aria-labelledby="tts-audience-heading"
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
        <p className="form-note">Mods can type !tts skip, !tts clear, or !tts followed by a line. The combined /overlay page plays the audio and shows the card. /overlay/tts is an extra page, not required. Save keeps a Piper path, voice file, speaker, or font you did not clear.</p>
      </section>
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

function CharacterVoiceList({
  panel,
  busy,
  run,
  voiceId,
  pitch,
  lengthScale,
  onVoice,
  onPitch,
  onLengthScale,
}: {
  panel: TtsPanel;
  busy: boolean;
  run: (work: () => Promise<TtsPanel>) => Promise<void>;
  voiceId: string;
  pitch: string;
  lengthScale: string;
  onVoice: (id: string) => void;
  onPitch: (value: string) => void;
  onLengthScale: (value: string) => void;
}) {
  const voices = panel.characters?.voices ?? [];
  const runtime = panel.characters?.runtime;
  const phase = runtime?.phase ?? "idle";
  const working = phase === "downloading" || phase === "checking" || phase === "extracting" || phase === "installing";
  const percent = runtime && runtime.total && runtime.total > 0 ? Math.min(100, Math.round(((runtime.received ?? 0) / runtime.total) * 100)) : null;
  const ready = characterEngineReady(runtime);
  return (
    <div data-testid="character-voices">
      <h3>Character voices (experimental)</h3>
      <CheckRow
        id="character-engine-enabled"
        testId="character-engine-enabled"
        checked={panel.builtin.characterVoiceEngineEnabled !== false}
        disabled={busy}
        onChange={(on) => void run(() => api()!.saveTtsSettings({ characterVoiceEngineEnabled: on }))}
      >
        Character voice engine
      </CheckRow>
      <p className="form-note" data-testid="character-gpu-note">{CHARACTER_GPU_NOTE}</p>
      {runtime?.unavailable ? <p className="form-note">{runtime.unavailable}</p> : (
        <>
          {runtime?.message ? <p className="form-note" data-testid="character-runtime-message">{runtime.message}{percent !== null ? ` ${percent}%` : ""}</p> : null}
          {runtime?.installed && runtime.note ? <p className="form-note">{runtime.note}</p> : null}
          {working ? (
            <button type="button" className="ghost" data-testid="character-runtime-cancel" onClick={() => void run(() => api()!.characterVoice("cancel-install"))}>Cancel</button>
          ) : runtime?.installed ? (
            <>
              {runtime.baseModels === "missing" ? (
                <div className="form-actions">
                  <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.characterVoice("use-base-models"))}>I already have them</button>
                </div>
              ) : null}
              <div className="form-actions">
                <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.characterVoice("repair"))}>Repair</button>
                <button type="button" className="ghost" disabled={busy} data-testid="character-runtime-remove" onClick={() => void run(() => api()!.characterVoice("remove-runtime"))}>Remove character voice engine</button>
              </div>
              <p className="form-note">Repair checks the base models you added and downloads the engine again. It does not download base models. Remove deletes only the engine, not the voices folder.</p>
            </>
          ) : (
            <details data-testid="character-runtime-setup">
              <summary>Set up character voices</summary>
              <p className="form-note">Character voices are off until set up. The download is the voice engine. It is about 400 MB for CPU, and up to about 4 GB for a graphics-card engine. Stream Cleric does not download character voices. It does not provide or link the base model files. If you already have them, choose I already have them after the engine is installed.</p>
              <CharacterRuntimePlan runtime={runtime} />
              {runtime?.note ? <p className="form-note">{runtime.note}</p> : null}
              {runtime?.loadHint ? <p className="form-note" data-testid="character-runtime-load">{runtime.loadHint}</p> : null}
              {runtime?.choices && runtime.choices.length > 1 ? (
                <label>
                  Engine
                  <select
                    value={panel.builtin.characterDevice}
                    onChange={(event) => {
                      const value = event.target.value;
                      const characterDevice = value === "cpu" || value === "cuda" || value === "rocm" || value === "mps" ? value : "auto";
                      void run(() => api()!.saveTtsSettings({ characterDevice }));
                    }}
                  >
                    {runtime.choices.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
                  </select>
                </label>
              ) : null}
              <div className="form-actions">
                <button type="button" className="primary" disabled={busy} data-testid="character-runtime-install" onClick={() => void run(() => api()!.characterVoice("install"))}>Download and install</button>
                <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.characterVoice("use-base-models"))}>I already have the base models</button>
              </div>
            </details>
          )}
          <CharacterVoicePicker
            label="Character voice"
            voices={voices}
            voiceId={voiceId}
            pitch={pitch}
            lengthScale={lengthScale}
            disabled={!ready}
            busy={busy}
            leading={[{ value: "", label: "None (plain voice)" }]}
            setupHint={ready ? "" : CHARACTER_SETUP_HINT}
            loadHint={runtime?.installed && runtime.loadHint ? runtime.loadHint : ""}
            emptyNote={voices.length === 0 ? "No character voice files in this folder yet." : ""}
            rightsNote={CHARACTER_RIGHTS_NOTE}
            selectTestId="character-voice"
            pitchTestId="character-pitch"
            lengthScaleTestId="character-length-scale"
            setupTestId="character-setup-hint"
            loadTestId="character-runtime-load"
            rightsTestId="character-rights"
            onVoice={onVoice}
            onPitch={onPitch}
            onLengthScale={onLengthScale}
          />
          <p className="form-note" data-testid="character-pool-note">Up to 3 voices stay loaded for instant use; others take a few seconds on first use.</p>
        </>
      )}
      <div className="form-actions">
        {ready ? <button type="button" className="ghost" data-testid="character-hear" disabled={busy} onClick={() => void run(() => api()!.characterVoice("preview", { voiceId, pitch: Number(pitch), lengthScale: lengthScale.trim() === "" ? null : Number(lengthScale) }))}>Hear it</button> : null}
        {runtime?.unavailable ? null : <button type="button" className="ghost" data-testid="character-import" disabled={busy} onClick={() => void run(() => api()!.characterVoice("import"))}>Add character voice…</button>}
        <button type="button" className="ghost" data-testid="character-open-folder" disabled={busy} onClick={() => void run(() => api()!.characterVoice("open-folder"))}>Open voices folder</button>
        {runtime?.unavailable ? null : <button type="button" className="ghost" data-testid="character-rescan" disabled={busy} onClick={() => void run(() => api()!.characterVoice("rescan"))}>Rescan</button>}
      </div>
      {panel.characters?.lastNote ? <p className="form-note" data-testid="character-note">{panel.characters.lastNote}</p> : null}
    </div>
  );
}

function CharacterRuntimePlan({ runtime }: { runtime: TtsPanel["characters"]["runtime"] | undefined }) {
  const plan = runtime?.plan ?? [];
  if (plan.length === 0) return null;
  return (
    <ul data-testid="character-runtime-plan">
      {plan.map((item) => (
        <li key={`${item.label}:${item.source}`}>
          {item.label} — {formatByteCount(item.bytes)} — {item.source}
        </li>
      ))}
    </ul>
  );
}

function VoiceBrowser({
  catalog,
  installed,
  query,
  language,
  quality,
  busy,
  onQuery,
  onLanguage,
  onQuality,
  onCatalog,
  onDownload,
  onPreview,
  onDelete,
}: {
  catalog: TtsVoiceChoice[];
  installed: string[];
  query: string;
  language: string;
  quality: string;
  busy: boolean;
  onQuery: (value: string) => void;
  onLanguage: (value: string) => void;
  onQuality: (value: string) => void;
  onCatalog: () => void;
  onDownload: (id: string) => void;
  onPreview: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { languages, qualities } = voiceCatalogFacets(catalog);
  const shown = filterVoiceCatalog(catalog, query, language, quality);
  return (
    <div>
      <div className="form-actions">
        <button
          type="button"
          className="ghost"
          disabled={busy}
          onClick={() => {
            const next = !expanded;
            setExpanded(next);
            if (next && catalog.length === 0) onCatalog();
          }}
        >
          {expanded ? "Hide voices" : "Show voices"}
        </button>
      </div>
      {expanded && catalog.length > 0 ? (
        <>
          <div className="custom-offset">
            <label>Search<input value={query} onChange={(event) => onQuery(event.target.value)} /></label>
            <label>
              Language
              <select value={language} onChange={(event) => onLanguage(event.target.value)}>
                <option value="">All</option>
                {languages.map((code) => <option key={code} value={code}>{voiceLanguageName(catalog, code)}</option>)}
              </select>
            </label>
            <label>
              Quality
              <select value={quality} onChange={(event) => onQuality(event.target.value)}>
                <option value="">All</option>
                {qualities.map((level) => <option key={level} value={level}>{level}</option>)}
              </select>
            </label>
          </div>
          <ul className="tts-list">
            {shown.map((voice) => (
              <li key={voice.id}>
                <Line platform={voice.language} user={voice.quality} text={`${voice.name}${voice.speakers.length > 1 ? ` · ${voice.speakers.length} speakers` : ""}`} />
                <button type="button" className="ghost" disabled={busy} onClick={() => onDownload(voice.id)}>Download</button>
                <button type="button" className="ghost" disabled={busy} onClick={() => onPreview(voice.id)}>Preview</button>
                {installed.includes(voice.id) ? <button type="button" className="ghost" disabled={busy} onClick={() => onDelete(voice.id)}>Delete</button> : null}
              </li>
            ))}
          </ul>
          {shown.length === 0 ? <p className="form-note">No voices match that search.</p> : null}
        </>
      ) : null}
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
