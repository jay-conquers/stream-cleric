import type { ReactNode } from "react";

/** Checkbox on the left, label immediately to the right. The whole row toggles. */
export function CheckRow({
  checked,
  onChange,
  disabled,
  id,
  title,
  setting,
  testId,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  title?: string;
  /** settings.json key, or a dotted key, for the control this row edits. */
  setting?: string;
  /** data-testid on the checkbox, so tests can find the control itself. */
  testId?: string;
  children: ReactNode;
}) {
  return (
    <label className="check-row" htmlFor={id} title={title}>
      <input
        id={id}
        data-setting={setting}
        data-testid={testId}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{children}</span>
    </label>
  );
}
