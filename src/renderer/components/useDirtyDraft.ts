import { draftsEqual } from "../draft-equal";

/**
 * True when `draft` differs from the last saved value.
 * Pages keep their own state and pass both sides in.
 */
export function useDirtyDraft<T>(draft: T, saved: T): boolean {
  return !draftsEqual(draft, saved);
}
