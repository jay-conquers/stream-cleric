/**
 * Which scope problems have already been toasted this session.
 *
 * Every EventSub subscribe failure funnels through one toast, and the
 * problems are distinct: the moderate read scopes, the shield topics,
 * goals, charity, and so on each need their own first showing. Latching
 * on the first problem only (the old behaviour) collapsed them all into
 * one generic message; latching on nothing would spam the same hint on
 * every retry and refresh. So the latch is per problem: a problem shows
 * once, and may show again only when the state it was reported under
 * has changed — the caller folds the current grant state (login +
 * scopes) into the fingerprint, and a re-login resets the latch
 * outright.
 */
export class ScopeProblemLatch {
  private noted = new Set<string>();

  /** True when this problem, under this state, should be shown now. Showing is recorded. */
  note(problem: string, stateFingerprint: string): boolean {
    const key = `${stateFingerprint}\n${problem}`;
    if (this.noted.has(key)) return false;
    this.noted.add(key);
    return true;
  }

  /** Forget everything noted, e.g. on an auth change. */
  reset(): void {
    this.noted.clear();
  }
}
