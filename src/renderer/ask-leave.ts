type Proceed = () => void;
type Guard = (proceed: Proceed) => void;

let guard: Guard | null = null;

/** Ask installs this while its page is open. Other navigation asks before leaving a dirty character. */
export function setAskLeaveGuard(next: Guard | null): void {
  guard = next;
}

/** Runs `proceed` now, or after the Ask page confirms a dirty character can be left. */
export function allowAskLeave(proceed: Proceed): void {
  if (!guard) {
    proceed();
    return;
  }
  guard(proceed);
}
