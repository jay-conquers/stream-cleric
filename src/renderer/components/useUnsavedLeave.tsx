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
}: {
  dirty: boolean;
  onSave: () => Promise<void>;
}): {
  dialog: ReactNode;
  openRef: { readonly current: boolean };
  guard: (proceed: () => void) => void;
  cancel: () => void;
} {
  const dirtyRef = useRef(dirty);
  const saveRef = useRef(onSave);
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

  const offer = useCallback((next: PendingLeave) => {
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
    if (saving) return;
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
      error={error}
      onSave={() => void save()}
      onDiscard={discard}
      onCancel={cancel}
    />
  ) : null;

  return { dialog, openRef, guard, cancel };
}
