/**
 * One labelled range slider with the desk's commit-on-release pattern: the
 * draft value follows the drag (and keyboard) locally through `onDraft`, and
 * the caller saves only when the drag or key run ends, via `onCommit` with
 * the numeric value. The current value prints after the input, matching the
 * hand-written sliders this replaces.
 */
export function SliderField({
  label,
  value,
  min,
  max,
  step,
  testId,
  disabled,
  suffix,
  onDraft,
  onCommit,
}: {
  label: string;
  /** Draft value as text, exactly as the views keep it. */
  value: string;
  min: number;
  max: number;
  step: number;
  testId?: string;
  disabled?: boolean;
  /** Printed after the value, e.g. `%` for an opacity slider. */
  suffix?: string;
  onDraft: (value: string) => void;
  onCommit: (value: number) => void;
}) {
  return (
    <label>
      {label}
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        data-testid={testId}
        value={value}
        disabled={disabled}
        onChange={(event) => onDraft(event.target.value)}
        onPointerUp={(event) => onCommit(Number(event.currentTarget.value))}
        onKeyUp={(event) => onCommit(Number(event.currentTarget.value))}
      />
      {value}
      {suffix}
    </label>
  );
}
