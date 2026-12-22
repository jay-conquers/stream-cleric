import { characterEngineReady, characterVoiceStatusLabel, type CharacterVoiceView } from "../../shared/character-voice";
import { CheckRow } from "./CheckRow";
import { SliderField } from "./SliderField";

export { characterEngineReady };

/**
 * The on/off switch for the character-voice engine, shared by Speech and Ask.
 * It only renders the control: the engine setting is one shared value, and
 * each page saves it its own way.
 */
export function CharacterEngineSwitch({
  id,
  testId,
  checked,
  disabled,
  onToggle,
}: {
  id: string;
  testId: string;
  checked: boolean;
  disabled: boolean;
  /** Receives the switch's new on/off state. The host saves it. */
  onToggle: (on: boolean) => void;
}) {
  return (
    <CheckRow id={id} testId={testId} checked={checked} disabled={disabled} onChange={onToggle}>
      Character voice engine
    </CheckRow>
  );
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
  lengthScale,
  lengthScalePlaceholder = "Same as the base voice",
  disabled,
  busy,
  leading,
  setupHint,
  loadHint,
  emptyNote,
  rightsNote,
  selectTestId,
  pitchTestId,
  lengthScaleTestId,
  setupTestId,
  loadTestId,
  rightsTestId,
  setupAction,
  onVoice,
  onPitch,
  onPitchCommit,
  onLengthScale,
  onLengthScaleCommit,
}: {
  label: string;
  voices: readonly CharacterVoiceView[];
  voiceId: string;
  pitch: string;
  lengthScale: string;
  lengthScalePlaceholder?: string;
  disabled: boolean;
  busy: boolean;
  leading: readonly { value: string; label: string }[];
  setupHint: string;
  loadHint: string;
  emptyNote: string;
  rightsNote: string;
  selectTestId: string;
  pitchTestId: string;
  lengthScaleTestId: string;
  setupTestId: string;
  loadTestId: string;
  rightsTestId: string;
  setupAction?: { label: string; onClick: () => void };
  onVoice: (id: string) => void;
  onPitch: (value: string) => void;
  /** The pitch once the slider is let go. Without one every move of the slider is the host's to keep. */
  onPitchCommit?: (value: number) => void;
  onLengthScale: (value: string) => void;
  /** The length scale once its box is left. Without one the host keeps each change as it comes. */
  onLengthScaleCommit?: (value: string) => void;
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
      {setupHint ? (
        <p className="form-note" data-testid={setupTestId}>
          {setupHint}
          {setupAction ? (
            <>
              {" "}
              <button type="button" className="text-button" onClick={setupAction.onClick}>
                {setupAction.label}
              </button>
            </>
          ) : null}
        </p>
      ) : null}
      <SliderField
        label="Pitch"
        min={-12}
        max={12}
        step={1}
        value={pitch}
        testId={pitchTestId}
        disabled={disabled || busy}
        ariaValueText={`${pitch} semitones`}
        onDraft={onPitch}
        onCommit={onPitchCommit}
      />
      <label>
        Length scale
        <input
          type="number"
          min={0.5}
          max={2}
          step={0.05}
          inputMode="decimal"
          data-testid={lengthScaleTestId}
          value={lengthScale}
          placeholder={lengthScalePlaceholder}
          disabled={disabled || busy}
          onChange={(event) => onLengthScale(event.target.value)}
          onBlur={onLengthScaleCommit ? (event) => onLengthScaleCommit(event.target.value) : undefined}
          onKeyDown={onLengthScaleCommit ? (event) => { if (event.key === "Enter") onLengthScaleCommit(event.currentTarget.value); } : undefined}
        />
      </label>
      {selected && selected.status !== "needs-setup" && selected.note ? <p className="form-note">{selected.note}</p> : null}
      {loadHint ? <p className="form-note" data-testid={loadTestId}>{loadHint}</p> : null}
      {emptyNote ? <p className="form-note">{emptyNote}</p> : null}
      {rightsNote ? <p className="form-note" data-testid={rightsTestId}>{rightsNote}</p> : null}
    </>
  );
}
