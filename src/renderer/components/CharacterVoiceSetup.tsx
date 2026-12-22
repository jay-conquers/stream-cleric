import { useRef, useState } from "react";
import { api } from "../api";
import { CHARACTER_GPU_NOTE, CHARACTER_PRECISION_CPU_NOTE, CHARACTER_RIGHTS_NOTE, characterPrecisionAvailable, characterSetupBlocker } from "../../shared/character-voice";
import { RVC_BASE_MODELS, RVC_BASE_MODELS_MANUAL_NOTE, formatByteCount, rvcBaseModelLayouts, rvcBaseModelsBytes } from "../../shared/rvc-release";
import type { BuiltinTtsSettings } from "../../shared/tts-builtin";
import type { TtsPanel } from "../../shared/tts";
import { CharacterEngineSwitch, CharacterVoicePicker, characterEngineReady } from "./CharacterVoicePicker";

/**
 * The one character-voice setup, shared by the Speech and Ask tabs of the Voice
 * area. The engine switch, the precision and device choices, the setup steps,
 * the base character voice with its pitch and length scale, and Hear it are all
 * here, once. A character's own settings stay on the Ask character sheet.
 *
 * This is the block the Speech page showed, moved as it was. It shows in
 * built-in Speech mode only, the way each page showed it before. The engine
 * switch, the precision and the device always saved on the spot; the voice,
 * the pitch, and the length scale used to wait for Save voice on that page.
 * They save themselves now, since the block sits above both tabs: the voice when
 * it is picked, the pitch when the slider is let go, and the length scale when
 * its box is left, so a drag or a half-typed number writes nothing.
 */
export function CharacterVoiceSetup({
  panel,
  busy,
  run,
}: {
  panel: TtsPanel;
  busy: boolean;
  run: (work: () => Promise<TtsPanel>) => Promise<void>;
}) {
  const saved = panel.builtin;
  /**
   * A pick the saved settings have not come back with yet. It shows while the
   * saved value is still the one it was when the pick was made, so it cannot
   * hide a later change made somewhere else, and it shows for as long as a
   * save is on its way.
   */
  const [picks, setPicks] = useState<CharacterPicks>({});

  function save(patch: Partial<BuiltinTtsSettings>): void {
    void run(() => api()!.saveTtsSettings(patch));
  }

  /** Shows a pick until the saved value it was made against has moved. */
  const shown = (pick: CharacterPick | undefined, savedValue: string): string => (pick && pick.savedValue === savedValue ? pick.value : savedValue);
  const pick = (key: keyof CharacterPicks, value: string, savedValue: string): void => {
    setPicks((current) => ({ ...current, [key]: { value, savedValue } }));
  };

  return (
    <CharacterVoiceList
      panel={panel}
      busy={busy}
      run={run}
      voiceId={shown(picks.voice, saved.characterVoice)}
      pitch={shown(picks.pitch, String(saved.characterPitch))}
      lengthScale={shown(picks.lengthScale, lengthScaleText(saved))}
      onVoice={(id) => {
        pick("voice", id, saved.characterVoice);
        save({ characterVoice: id });
      }}
      onPitch={(value) => pick("pitch", value, String(saved.characterPitch))}
      onPitchCommit={(value) => {
        if (value === saved.characterPitch) return;
        save({ characterPitch: value });
      }}
      onLengthScale={(value) => pick("lengthScale", value, lengthScaleText(saved))}
      onLengthScaleCommit={(value) => {
        const next = value.trim() === "" ? null : Number(value);
        if (next === saved.characterLengthScale) return;
        save({ characterLengthScale: next });
      }}
    />
  );
}

interface CharacterPicks {
  voice?: CharacterPick;
  pitch?: CharacterPick;
  lengthScale?: CharacterPick;
}

/** What was picked, and the saved value it was picked against. */
interface CharacterPick {
  value: string;
  savedValue: string;
}

/** The saved length scale as its box shows it. Empty is the saved "follow the base voice". */
function lengthScaleText(saved: Pick<BuiltinTtsSettings, "characterLengthScale">): string {
  return saved.characterLengthScale == null ? "" : String(saved.characterLengthScale);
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
  onPitchCommit,
  onLengthScale,
  onLengthScaleCommit,
}: {
  panel: TtsPanel;
  busy: boolean;
  run: (work: () => Promise<TtsPanel>) => Promise<void>;
  voiceId: string;
  pitch: string;
  lengthScale: string;
  onVoice: (id: string) => void;
  onPitch: (value: string) => void;
  /** The pitch to keep once the slider is let go. Without one the pitch is only drafted, for a page that saves it later. */
  onPitchCommit?: (value: number) => void;
  onLengthScale: (value: string) => void;
  /** The length scale to keep once its box is left. Without one it is only drafted. */
  onLengthScaleCommit?: (value: string) => void;
}) {
  const voices = panel.characters?.voices ?? [];
  const runtime = panel.characters?.runtime;
  const folder = panel.characters?.folder ?? "";
  const phase = runtime?.phase ?? "idle";
  const working = phase === "downloading" || phase === "checking" || phase === "extracting" || phase === "installing";
  const percent = runtime && runtime.total && runtime.total > 0 ? Math.min(100, Math.round(((runtime.received ?? 0) / runtime.total) * 100)) : null;
  const received = runtime?.received ?? 0;
  const total = runtime?.total ?? 0;
  const ready = characterEngineReady(runtime);
  const installed = runtime?.installed === true;
  const baseReady = runtime?.baseModels === "ready";
  const baseChecks = runtime?.baseChecks ?? [];
  const blocker = characterSetupBlocker(runtime);
  const precisionAvailable = characterPrecisionAvailable(panel.builtin.characterDevice, runtime?.device ?? "");
  const planBytes = (runtime?.plan ?? []).reduce((sum, row) => sum + row.bytes, 0);
  const sizeText = planBytes > 0
    ? `This computer downloads ${formatByteCount(planBytes)} of engine files: Python, PyTorch, and the pinned packages. The installed folder is larger than the download.`
    : "The engine download size is checked on this computer before it starts.";
  const installFailed = !working && Boolean(runtime?.failure);
  const baseVoiceChosen = panel.builtin.engine !== "piper" || Boolean(panel.builtin.modelPath) || panel.library.installed.length > 0;
  const voicesState: SetupStepState = voices.length > 0 ? "done" : baseReady ? "current" : "blocked";
  const baseVoiceState: SetupStepState = baseVoiceChosen ? "done" : voices.length > 0 ? "current" : "blocked";
  const engineState: SetupStepState = installed ? "done" : working ? "current" : "current";
  const baseState: SetupStepState = baseReady ? "done" : installed ? "current" : "blocked";
  const hearState: SetupStepState = ready ? "current" : "blocked";
  const setupRef = useRef<HTMLDetailsElement | null>(null);

  function openSetup(): void {
    const node = setupRef.current;
    if (!node) return;
    node.open = true;
    node.scrollIntoView?.({ block: "start" });
  }

  function jumpToStep(testId: string): void {
    document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.scrollIntoView?.({ block: "start" });
  }

  return (
    <div className="sub-panel" data-testid="character-voices">
      <h3>Character voices (experimental)</h3>
      <CharacterEngineSwitch
        id="character-engine-enabled"
        testId="character-engine-enabled"
        checked={panel.builtin.characterVoiceEngineEnabled !== false}
        disabled={busy}
        onToggle={(on) => void run(() => api()!.saveTtsSettings({ characterVoiceEngineEnabled: on }))}
      />
      <p className="form-note" data-testid="character-gpu-note">{CHARACTER_GPU_NOTE}</p>
      <label>
        Precision
        <select
          data-testid="character-precision"
          value={panel.builtin.characterVoicePrecision}
          disabled={busy || !precisionAvailable}
          onChange={(event) => {
            const characterVoicePrecision = event.target.value === "fp16" ? "fp16" : "fp32";
            void run(() => api()!.saveTtsSettings({ characterVoicePrecision }));
          }}
        >
          <option value="fp32">fp32 (best fidelity)</option>
          <option value="fp16">fp16 (less VRAM, for GPU-heavy games)</option>
        </select>
      </label>
      {precisionAvailable ? null : <p className="form-note" data-testid="character-precision-cpu-note">{CHARACTER_PRECISION_CPU_NOTE}</p>}
      {runtime?.unavailable ? <p className="form-note">{runtime.unavailable}</p> : (
        <>
          <details className="more-disclosure" data-testid="character-runtime-setup" open={!ready} ref={setupRef}>
            <summary>Set up character voices</summary>
            <ol className="setup-steps character-setup-steps">
              <li className={setupStepClass(engineState)} data-state={engineState} data-testid="character-step-engine">
                <div className="character-step-head">
                  <span className="check-mark" aria-hidden="true">{setupStepMark(engineState)}</span>
                  <span className="check-label">1. Install the voice engine</span>
                </div>
                <div className="character-step-body">
                  {working ? (
                    <>
                      <div
                        className="setup-progress"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={percent ?? 0}
                        data-testid="character-runtime-progress"
                      >
                        <span style={{ width: `${percent ?? 0}%` }} />
                      </div>
                      <p className="form-note" data-testid="character-runtime-progress-text">
                        {runtime?.message}{percent !== null ? ` ${percent}%` : ""}
                        {total > 0 ? ` — ${formatByteCount(received)} of ${formatByteCount(total)}` : received > 0 ? ` — ${formatByteCount(received)}` : ""}
                      </p>
                      <div className="form-actions">
                        <button type="button" className="ghost" data-testid="character-runtime-cancel" onClick={() => void run(() => api()!.characterVoice("cancel-install"))}>Cancel</button>
                      </div>
                    </>
                  ) : null}
                  {installFailed ? (
                    <div className="form-error" role="alert" data-testid="character-runtime-failure">
                      <p>{runtime?.failure}</p>
                      <p>{installed ? "The engine is still installed. Repair did not finish; try again when the connection and free space are ready." : "The engine is not installed. The installer starts over; it does not resume a partial download. Check the connection and the free space, then try again."}</p>
                    </div>
                  ) : null}
                  {!installed && !working ? (
                    <>
                      <p className="form-note">Character voices are off until set up. {sizeText}</p>
                      <p className="form-note">Stream Cleric does not download character voices. It does not provide or link the base model files. The base models are a separate step.</p>
                      {runtime?.loadHint ? <p className="form-note" data-testid="character-runtime-load">{runtime.loadHint}</p> : null}
                      <CharacterRuntimePlan runtime={runtime} />
                      <div className="form-actions">
                        <button type="button" className="primary" disabled={busy} data-testid="character-runtime-install" onClick={() => void run(() => api()!.characterVoice("install"))}>Download and install</button>
                      </div>
                    </>
                  ) : null}
                  {installed && !working ? (
                    <>
                      <p className="form-note" data-testid="character-runtime-message">{runtime?.message || "Installed."}</p>
                      {runtime?.note ? <p className="form-note">{runtime.note}</p> : null}
                      {runtime?.loadHint ? <p className="form-note" data-testid="character-runtime-load">{runtime.loadHint}</p> : null}
                      <CharacterDeviceChoice panel={panel} runtime={runtime} run={run} />
                      <div className="form-actions">
                        <button type="button" className="ghost" disabled={busy} onClick={() => void run(() => api()!.characterVoice("repair"))}>Repair</button>
                        <button type="button" className="ghost" disabled={busy} data-testid="character-runtime-remove" onClick={() => void run(() => api()!.characterVoice("remove-runtime"))}>Remove character voice engine</button>
                      </div>
                      <p className="form-note">Repair checks the base models you added and downloads the engine again. It does not download base models. Remove deletes only the engine, not the voices folder.</p>
                    </>
                  ) : null}
                  {runtime?.detail ? (
                    <details className="more-disclosure" data-testid="character-error-details">
                      <summary>Error details</summary>
                      <pre>{runtime.detail}</pre>
                    </details>
                  ) : null}
                </div>
              </li>
              <li className={setupStepClass(baseState)} data-state={baseState} data-testid="character-step-base-models">
                <div className="character-step-head">
                  <span className="check-mark" aria-hidden="true">{setupStepMark(baseState)}</span>
                  <span className="check-label">2. Add the base models</span>
                </div>
                <div className="character-step-body">
                  {baseState === "blocked" ? (
                    <p className="form-note">
                      Blocked by step 1: install the voice engine first.{" "}
                      <button type="button" className="text-button" onClick={() => jumpToStep("character-step-engine")}>Go to step 1</button>
                    </p>
                  ) : null}
                  <p className="form-note">{RVC_BASE_MODELS_MANUAL_NOTE}</p>
                  <p className="form-note">These four pinned files total {formatByteCount(rvcBaseModelsBytes())}. Hover a checksum to see the full value.</p>
                  <ul className="check-list" data-testid="character-base-model-files">
                    {RVC_BASE_MODELS.map((pin) => (
                      <li key={pin.dest}>
                        <span className="check-mark" aria-hidden="true">•</span>
                        <span className="setup-step-copy">
                          <span className="check-label">{pin.dest}</span>
                          <span className="check-detail">{formatByteCount(pin.bytes)} · <code title={pin.sha256}>sha256 {pin.sha256.slice(0, 12)}…</code></span>
                        </span>
                      </li>
                    ))}
                  </ul>
                  <p className="form-note">Accepted folder layouts:</p>
                  <ul data-testid="character-base-model-layouts">
                    {rvcBaseModelLayouts().map((layout) => (
                      <li key={layout.title}><strong>{layout.title}:</strong> <code>{layout.paths.join(", ")}</code></li>
                    ))}
                  </ul>
                  <div className="form-actions">
                    <button type="button" className="ghost" disabled={!installed || busy} data-testid="character-use-base-models" onClick={() => void run(() => api()!.characterVoice("use-base-models"))}>I already have the base models</button>
                  </div>
                  {baseChecks.length > 0 ? (
                    <>
                      <p className="form-note">This folder:</p>
                      <ul className="check-list" data-testid="character-base-model-checks">
                        {baseChecks.map((check) => (
                          <li key={check.dest} data-status={check.status} className={check.status === "verified" ? "ok" : ""}>
                            <span className="check-mark" aria-hidden="true">{check.status === "verified" ? "✓" : "✗"}</span>
                            <span className="setup-step-copy">
                              <span className="check-label">{check.dest} — {baseCheckLabel(check.status)}</span>
                              <span className="check-detail">{check.note}</span>
                            </span>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <p className="form-note">Choose the folder to see each file's state.</p>
                  )}
                  <p className="form-note">Extra files in the folder are ignored.</p>
                  {baseReady ? <p className="form-note">The base models are in place. The character voice dropdown is available below.</p> : null}
                </div>
              </li>
              <li className={setupStepClass(voicesState)} data-state={voicesState} data-testid="character-step-voices">
                <div className="character-step-head">
                  <span className="check-mark" aria-hidden="true">{setupStepMark(voicesState)}</span>
                  <span className="check-label">3. Add character voice files</span>
                </div>
                <div className="character-step-body">
                  {voicesState === "blocked" ? (
                    <p className="form-note">
                      Blocked by step 2: add the base models first.{" "}
                      <button type="button" className="text-button" onClick={() => jumpToStep("character-step-base-models")}>Go to step 2</button>
                    </p>
                  ) : null}
                  <p className="form-note">
                    Voices folder: {folder ? <code className="path-text" title={folder}>{folder}</code> : "shown after setup."}
                  </p>
                  <div className="form-actions">
                    {runtime?.unavailable ? null : <button type="button" className="ghost" data-testid="character-import" disabled={busy} onClick={() => void run(() => api()!.characterVoice("import"))}>Add character voice…</button>}
                    <button type="button" className="ghost" data-testid="character-open-folder" disabled={busy} onClick={() => void run(() => api()!.characterVoice("open-folder"))}>Open voices folder</button>
                    {runtime?.unavailable ? null : <button type="button" className="ghost" data-testid="character-rescan" disabled={busy} onClick={() => void run(() => api()!.characterVoice("rescan"))}>Rescan</button>}
                  </div>
                  <p className="form-note">Add a .pth file, its matching .index, or a .zip. A voice added without an index still works at the default index rate.</p>
                </div>
              </li>
              <li className={setupStepClass(baseVoiceState)} data-state={baseVoiceState} data-testid="character-step-base-voice">
                <div className="character-step-head">
                  <span className="check-mark" aria-hidden="true">{setupStepMark(baseVoiceState)}</span>
                  <span className="check-label">4. Pick the base voice</span>
                </div>
                <div className="character-step-body">
                  {baseVoiceState === "blocked" ? (
                    <p className="form-note">
                      Blocked by step 3: add a character voice first.{" "}
                      <button type="button" className="text-button" onClick={() => jumpToStep("character-step-voices")}>Go to step 3</button>
                    </p>
                  ) : null}
                  <p className="form-note">The base voice is the plain voice above. Character conversion keeps its accent and delivery.</p>
                  {baseVoiceChosen ? (
                    <p className="form-note">A base voice is chosen.</p>
                  ) : (
                    <>
                      <p className="form-note">No base voice is chosen yet. Pick one in the voice list above, or choose a voice file.</p>
                      <button
                        type="button"
                        className="ghost"
                        onClick={() => {
                          const details = document.querySelector<HTMLDetailsElement>("#tts-base-voice");
                          if (details) details.open = true;
                          document.getElementById("tts-base-voice")?.scrollIntoView?.({ block: "center" });
                        }}
                      >
                        Choose a base voice
                      </button>
                    </>
                  )}
                </div>
              </li>
              <li className={setupStepClass(hearState)} data-state={hearState} data-testid="character-step-hear">
                <div className="character-step-head">
                  <span className="check-mark" aria-hidden="true">{setupStepMark(hearState)}</span>
                  <span className="check-label">5. Hear a sample</span>
                </div>
                <div className="character-step-body">
                  {ready ? (
                    <button type="button" className="ghost" data-testid="character-hear" disabled={busy} onClick={() => void run(() => api()!.characterVoice("preview", { voiceId, pitch: Number(pitch), lengthScale: lengthScale.trim() === "" ? null : Number(lengthScale) }))}>Hear it</button>
                  ) : (
                    <p className="form-note">
                      Blocked until the engine and base models are ready.{" "}
                      <button type="button" className="text-button" onClick={() => jumpToStep(installed ? "character-step-base-models" : "character-step-engine")}>
                        {installed ? "Go to step 2" : "Go to step 1"}
                      </button>
                    </p>
                  )}
                </div>
              </li>
            </ol>
          </details>
          <CharacterVoicePicker
            label="Character voice"
            voices={voices}
            voiceId={voiceId}
            pitch={pitch}
            lengthScale={lengthScale}
            disabled={!ready}
            busy={busy}
            leading={[{ value: "", label: "None (plain voice)" }]}
            setupHint={ready ? "" : blocker}
            setupAction={ready ? undefined : { label: "Go to setup", onClick: openSetup }}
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
            onPitchCommit={onPitchCommit}
            onLengthScale={onLengthScale}
            onLengthScaleCommit={onLengthScaleCommit}
          />
          <p className="form-note" data-testid="character-pool-note">Up to 3 voices stay loaded for instant use; others take a few seconds on first use.</p>
        </>
      )}
      {panel.characters?.lastNote ? <p className="form-note" data-testid="character-note">{panel.characters.lastNote}</p> : null}
      {panel.characters?.lastDetail ? (
        <details className="more-disclosure" data-testid="character-note-details">
          <summary>Error details</summary>
          <pre>{panel.characters.lastDetail}</pre>
        </details>
      ) : null}
    </div>
  );
}

type SetupStepState = "done" | "current" | "blocked";

function setupStepClass(state: SetupStepState): string {
  if (state === "done") return "ok";
  if (state === "current") return "todo is-current";
  return "todo";
}

function setupStepMark(state: SetupStepState): string {
  if (state === "done") return "✓";
  if (state === "current") return "○";
  return "—";
}

function baseCheckLabel(status: "verified" | "missing" | "mismatch"): string {
  if (status === "verified") return "verified";
  if (status === "missing") return "missing";
  return "hash mismatch";
}

function CharacterDeviceChoice({
  panel,
  runtime,
  run,
}: {
  panel: TtsPanel;
  runtime: TtsPanel["characters"]["runtime"] | undefined;
  run: (work: () => Promise<TtsPanel>) => Promise<void>;
}) {
  if (!runtime?.choices || runtime.choices.length <= 1) return null;
  return (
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
