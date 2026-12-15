import { characterVoiceStatusLabel, type CharacterVoiceView } from "../../shared/character-voice";
import { SliderField } from "./SliderField";

/** The engine and the base models are both ready, so a character voice can be chosen. */
export function characterEngineReady(runtime: { installed?: boolean; baseModels?: string; phase?: string } | undefined): boolean {
  if (!runtime?.installed || runtime.baseModels !== "ready") return false;
  return runtime.phase === "ready";
}

function characterOptionLabel(voice: CharacterVoiceView): string {
  if (voice.status === "unsafe" || voice.status === "unsupported" || voice.status === "index-ignored") {
    return `${voice.label} — ${characterVoiceStatusLabel(voice.status)}`;
  }
  return voice.label;
}

/**
 * The dropdown, pitch slider, rights note, and resource line shared by Speech and Ask.
 * Speech adds the setup card and the folder buttons around this. Ask adds its own Hear it.
 */
export function CharacterVoicePicker({
  label,
  voices,
  voiceId,
  pitch,
  disabled,
  busy,
  leading,
  setupHint,
  loadHint,
  emptyNote,
  rightsNote,
  selectTestId,
  pitchTestId,
  setupTestId,
  loadTestId,
  rightsTestId,
  onVoice,
  onPitch,
}: {
  label: string;
  voices: readonly CharacterVoiceView[];
  voiceId: string;
  pitch: string;
  disabled: boolean;
  busy: boolean;
  leading: readonly { value: string; label: string }[];
  setupHint: string;
  loadHint: string;
  emptyNote: string;
  rightsNote: string;
  selectTestId: string;
  pitchTestId: string;
  setupTestId: string;
  loadTestId: string;
  rightsTestId: string;
  onVoice: (id: string) => void;
  onPitch: (value: string) => void;
}) {
  const known = leading.some((item) => item.value === voiceId) || voices.some((voice) => voice.id === voiceId);
  const selected = voices.find((voice) => voice.id === voiceId);
  return (
    <>
      <label>
        {label}
        <select data-testid={selectTestId} value={voiceId} disabled={disabled || busy} onChange={(event) => onVoice(event.target.value)}>
          {leading.map((item) => <option key={item.label} value={item.value}>{item.label}</option>)}
          {voices.map((voice) => <option key={voice.id} value={voice.id}>{characterOptionLabel(voice)}</option>)}
          {!known && voiceId ? <option value={voiceId}>{`${voiceId} (missing)`}</option> : null}
        </select>
      </label>
      {setupHint ? <p className="form-note" data-testid={setupTestId}>{setupHint}</p> : null}
      <SliderField label="Pitch" min={-12} max={12} step={1} value={pitch} testId={pitchTestId} disabled={disabled || busy} ariaValueText={`${pitch} semitones`} onDraft={onPitch} />
      {selected && selected.status !== "needs-setup" && selected.note ? <p className="form-note">{selected.note}</p> : null}
      {loadHint ? <p className="form-note" data-testid={loadTestId}>{loadHint}</p> : null}
      {emptyNote ? <p className="form-note">{emptyNote}</p> : null}
      {rightsNote ? <p className="form-note" data-testid={rightsTestId}>{rightsNote}</p> : null}
    </>
  );
}
