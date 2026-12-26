import { useEffect, useRef, useState } from "react";

/**
 * A whole-seconds input for a millisecond setting. The box keeps the typed text
 * while it has focus; blur or Enter saves, the same commit point the Voice
 * page's form fields use, so a half-typed number never reaches the store.
 */
export function SecondsField({
  label,
  testId,
  ms,
  disabled,
  onSave,
}: {
  label: string;
  testId: string;
  ms: number;
  disabled: boolean;
  onSave: (ms: number) => void;
}) {
  const [text, setText] = useState(String(Math.round(ms / 1000)));
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setText(String(Math.round(ms / 1000)));
  }, [ms]);
  return (
    <label>
      {label}
      <input
        data-testid={testId}
        inputMode="numeric"
        value={text}
        disabled={disabled}
        onFocus={() => {
          editing.current = true;
        }}
        onChange={(event) => setText(event.target.value.replace(/[^\d]/g, ""))}
        onBlur={() => {
          editing.current = false;
          onSave(Math.max(0, Math.round(Number(text) || 0)) * 1000);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </label>
  );
}
