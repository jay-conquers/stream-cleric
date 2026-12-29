import { useCallback, useEffect, useRef, useState } from "react";

/** How long the "Saved" line stays before the bar slides away. */
export const SAVED_FLASH_MS = 1600;

/**
 * Sticky bar for a page whose fields save on purpose.
 * It is mounted only while there is something to say, and Ctrl/Cmd+S saves
 * while the unsaved line is showing.
 */
export function UnsavedChangesBar({
  dirty,
  saving = false,
  suspendShortcut = false,
  error = null,
  saveDisabled = false,
  saveHint = null,
  onSave,
  onDiscard,
}: {
  dirty: boolean;
  saving?: boolean;
  /** True while the leave dialog is open, so Ctrl/Cmd+S does not save behind it. */
  suspendShortcut?: boolean;
  error?: string | null;
  /** A caller rule (e.g. preview before saving) keeps Save unavailable until it passes. */
  saveDisabled?: boolean;
  /** Plain-words reason the caller rule is holding Save. */
  saveHint?: string | null;
  onSave: () => Promise<void>;
  onDiscard: () => void;
}) {
  const [flash, setFlash] = useState(false);
  const [caught, setCaught] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const locked = saving || pending;
  const message = caught || error;

  const save = useCallback(async () => {
    if (saving || saveDisabled || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setCaught(null);
    try {
      await onSave();
      setFlash(true);
    } catch (err) {
      setFlash(false);
      setCaught(err instanceof Error && err.message ? err.message : "Could not save.");
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }, [onSave, saveDisabled, saving]);

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(false), SAVED_FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [flash]);

  useEffect(() => {
    if (!dirty) return;
    function onKey(event: KeyboardEvent): void {
      if (event.repeat || event.altKey || event.shiftKey) return;
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") return;
      if (suspendShortcut) return;
      event.preventDefault();
      void save();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dirty, save, suspendShortcut]);

  if (!dirty && !flash) return null;
  const saved = flash && !dirty;

  return (
    <div className="unsaved-bar" data-testid="unsaved-bar" role="region" aria-label={saved ? "Saved" : "Unsaved changes"}>
      <p data-testid="unsaved-status">{saved ? "Saved" : "Unsaved changes"}</p>
      {saveHint && dirty && !saved ? <p className="count" data-testid="unsaved-hint">{saveHint}</p> : null}
      {message && !saved ? <p className="form-error" role="alert" data-testid="unsaved-error">{message}</p> : null}
      {dirty ? (
        <div className="unsaved-actions">
          <button type="button" className="ghost" data-testid="unsaved-discard" disabled={locked} onClick={onDiscard}>
            Discard
          </button>
          <button type="button" className="primary unsaved-save" data-testid="unsaved-save" disabled={locked || saveDisabled} onClick={() => void save()}>
            Save
          </button>
        </div>
      ) : null}
    </div>
  );
}
