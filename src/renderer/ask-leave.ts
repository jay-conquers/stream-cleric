type Proceed = () => void;

/** `cancel` stays on the page. Window close uses it to answer "stay". */
type Guard = (action: { proceed: Proceed; cancel: Proceed }) => void;

let guard: Guard | null = null;

/**
 * The open page installs this. Navigation, a tab change, and window close
 * all ask here before leaving a dirty draft.
 */
export function setAskLeaveGuard(next: Guard | null): void {
  guard = next;
}

/** Runs `proceed` now, or after the open page saves or discards. `cancel` runs when the user stays. */
export function allowAskLeave(proceed: Proceed, cancel?: Proceed): void {
  if (!guard) {
    proceed();
    return;
  }
  guard({ proceed, cancel: cancel ?? (() => undefined) });
}
