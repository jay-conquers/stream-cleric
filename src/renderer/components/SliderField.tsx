/**
 * One labelled range slider, covering the desk's two slider patterns:
 *
 * - Commit-on-release (pass `onCommit`): the draft follows the drag through
 *   `onDraft`, and the caller saves only when the drag or key run ends.
 *   `commitOnBlur` adds the blur commit a few volume sliders also use.
 * - Immediate (no `onCommit`): every change goes through `onDraft`, for the
 *   editors that apply each step as it comes.
 *
 * The value prints after the input (`showValue`, optionally wrapped in a
 * span with `valueClassName`) or not at all, for labels that carry the
 * value in their own text.
 */
export function SliderField({
  label,
  value,
  min,
  max,
  step,
  testId,
  disabled,
  title,
  suffix,
  showValue = true,
  valueClassName,
  className,
  ariaValueText,
  commitOnBlur = false,
  onDraft,
  onCommit,
}: {
  label: string;
  /** Draft value as text, exactly as the views keep it. */
  value: string;
  min: number;
  max: number;
  step?: number;
  testId?: string;
  disabled?: boolean;
  /** Full explanation shown on hover, the repo's native title idiom. */
  title?: string;
  /** Printed after the value, e.g. `%` for an opacity slider. */
  suffix?: string;
  showValue?: boolean;
  /** Wraps the printed value in a span with this class (e.g. `voice-value`). */
  valueClassName?: string;
  /** Class on the wrapping label (e.g. `layout-zoom`). */
  className?: string;
  ariaValueText?: string;
  commitOnBlur?: boolean;
  onDraft: (value: string) => void;
  onCommit?: (value: number) => void;
}) {
  const printed = showValue ? (
    valueClassName ? (
      <span className={valueClassName}>
        {value}
        {suffix}
      </span>
    ) : (
      <>
        {value}
        {suffix}
      </>
    )
  ) : null;
  return (
    <label className={className} title={title}>
      {label}
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        data-testid={testId}
        value={value}
        disabled={disabled}
        aria-valuetext={ariaValueText}
        onChange={(event) => onDraft(event.target.value)}
        onPointerUp={onCommit ? (event) => onCommit(Number(event.currentTarget.value)) : undefined}
        onKeyUp={onCommit ? (event) => onCommit(Number(event.currentTarget.value)) : undefined}
        onBlur={onCommit && commitOnBlur ? (event) => onCommit(Number(event.currentTarget.value)) : undefined}
      />
      {printed}
    </label>
  );
}
