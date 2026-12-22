import { useState, type KeyboardEvent, type ReactNode } from "react";
import { settingsSectionLabel, type SettingsSectionId } from "../../settings-form";
import { useSettingsView } from "./settings-context";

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

/**
 * A credential input that stands in the surface only while nothing is saved.
 * Once a value is saved the input gives way to a compact "Set ✓" row; Show / change
 * brings the input back and Hide folds it again.
 *
 * The fold follows the SAVED value, never the draft: an unset field stays inline,
 * a saved one folds, and typing alone opens or closes nothing. This is not the
 * walked-back "More" disclosure. A field with an error, or one a settings deep
 * link names, always renders its input, and Hide is offered only where it can
 * fold the field. Pass the saved value as `key`, as `TwitchAppRecipe` does, and
 * a new saved value remounts the field so the row returns after a save.
 */
export function CredentialField({ id, label, saved, error, focusIds, children }: {
  /** The input's element id, or the unit's own id for a group of inputs. */
  id: string;
  label: string;
  /** True only while a value is saved. Never derive it from a draft. */
  saved: boolean;
  error?: string | null;
  /** Other input ids a settings deep link can name to open this unit. */
  focusIds?: readonly string[];
  children: ReactNode;
}) {
  const { focusTarget } = useSettingsView();
  const [opened, setOpened] = useState(false);
  const targeted = focusTarget?.elementId === id || (focusIds?.includes(focusTarget?.elementId ?? "") ?? false);
  if (saved && !error && !opened && !targeted) {
    return (
      <div className="credential-set" data-testid={`${id}-set`}>
        <span>{label}</span>
        <span className="saved">Set ✓</span>
        <button
          type="button"
          className="text-button"
          aria-label={`Show or change the ${label}`}
          data-testid={`${id}-show`}
          onClick={() => setOpened(true)}
        >
          Show / change
        </button>
      </div>
    );
  }
  return (
    <>
      {children}
      {saved && !error && !targeted ? (
        <button
          type="button"
          className="text-button credential-hide"
          aria-label={`Hide the ${label}`}
          data-testid={`${id}-hide`}
          onClick={() => setOpened(false)}
        >
          Hide
        </button>
      ) : null}
    </>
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
