import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { setAskLeaveGuard } from "../ask-leave";
import { LeaveChangesDialog } from "./LeaveChangesDialog";

interface PendingLeave {
  proceed: () => void;
  cancel: () => void;
}

/**
 * Installs the page's leave guard and the "Save changes before leaving?" dialog.
 * `onSave` rejects when the write failed; the dialog stays open and shows the error.
 * Discard and a successful save both run `proceed`. Cancel stays on the page.
 */
export function useUnsavedLeave({
  dirty,
  onSave,
  saveDisabled = false,
}: {
  dirty: boolean;
  onSave: () => Promise<void>;
  /** A caller rule (e.g. preview before saving) also holds the dialog's Save. */
  saveDisabled?: boolean;
}): {
  dialog: ReactNode;
  openRef: { readonly current: boolean };
  promptOpen: boolean;
  guard: (proceed: () => void) => void;
  cancel: () => void;
} {
  const dirtyRef = useRef(dirty);
  const saveRef = useRef(onSave);
  const saveDisabledRef = useRef(saveDisabled);
  const openRef = useRef(false);
  const pendingRef = useRef<PendingLeave | null>(null);
  const [pending, setPending] = useState<PendingLeave | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);
  useEffect(() => {
    saveRef.current = onSave;
  }, [onSave]);
  useEffect(() => {
    saveDisabledRef.current = saveDisabled;
  }, [saveDisabled]);

  const offer = useCallback((next: PendingLeave) => {
    // One dialog at a time. A second request, such as a window close while a
    // navigation prompt is already up, is answered as stay so nothing waits
    // on a dialog whose buttons still mean the first request.
    if (pendingRef.current) {
      next.cancel();
      return;
    }
    pendingRef.current = next;
    openRef.current = true;
    setError(null);
    setPending(next);
  }, []);

  useEffect(() => {
    setAskLeaveGuard(({ proceed, cancel }) => {
      if (!dirtyRef.current) {
        proceed();
        return;
      }
      offer({ proceed, cancel });
    });
    return () => setAskLeaveGuard(null);
  }, [offer]);

  const guard = useCallback((proceed: () => void) => {
    if (!dirtyRef.current) {
      proceed();
      return;
    }
    offer({ proceed, cancel: () => undefined });
  }, [offer]);

  const cancel = useCallback(() => {
    const stay = pendingRef.current?.cancel;
    pendingRef.current = null;
    openRef.current = false;
    setPending(null);
    setError(null);
    stay?.();
  }, []);

  const discard = useCallback(() => {
    const proceed = pendingRef.current?.proceed;
    pendingRef.current = null;
    openRef.current = false;
    setPending(null);
    setError(null);
    proceed?.();
  }, []);

  const save = useCallback(async () => {
    if (saving || saveDisabledRef.current) return;
    setSaving(true);
    setError(null);
    try {
      await saveRef.current();
      const proceed = pendingRef.current?.proceed;
      pendingRef.current = null;
      openRef.current = false;
      setPending(null);
      proceed?.();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  }, [saving]);

  const dialog = pending ? (
    <LeaveChangesDialog
      saving={saving}
      saveDisabled={saveDisabled}
      error={error}
      onSave={() => void save()}
      onDiscard={discard}
      onCancel={cancel}
    />
  ) : null;

  return { dialog, openRef, promptOpen: pending !== null, guard, cancel };
}

/** A save that reports failure as a string. The bar and the leave dialog need a throw. */
export async function saveOrThrow(save: () => Promise<string | null>): Promise<void> {
  const message = await save();
  if (message) throw new Error(message);
}
