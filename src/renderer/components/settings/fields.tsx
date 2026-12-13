import type { KeyboardEvent, ReactNode } from "react";
import { settingsSectionLabel, type SettingsSectionId } from "../../settings-form";

export function blockEnter(event: KeyboardEvent<HTMLInputElement | HTMLSelectElement>): void {
  if (event.key === "Enter") event.preventDefault();
}

export function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: ReactNode; error?: string | null; children: ReactNode }) {
  return (
    <label htmlFor={id}>
      {label}
      {children}
      {error ? <span className="form-error" role="alert">{error}</span> : null}
      {hint ? <span className="count">{hint}</span> : null}
    </label>
  );
}

export function SettingsSection({ id, children }: { id: SettingsSectionId; children: ReactNode }) {
  const headingId = `settings-${id}-title`;
  return (
    <section
      id={`settings-section-${id}`}
      className="settings-section"
      aria-labelledby={headingId}
      tabIndex={-1}
      data-testid={`settings-section-${id}`}
    >
      <h3 id={headingId}>{settingsSectionLabel(id)}</h3>
      {children}
    </section>
  );
}
