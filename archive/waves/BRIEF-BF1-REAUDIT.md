# Brief BF1-REAUDIT — scoped Ember re-verification of the BF1 send-backs (SB1 + SB2)

You previously audited Batch BF1 of the Adversarial Pass 2 blocker fix wave
and returned PASS WITH NOTES (`AUDIT-BF1-VERDICT.md` in this worktree): one
Major (reconciliation read only the first listing page), Minor 1 (60 s clock
slack), Minor 2 (post-abort writes in reconcile + stamp loops), Minor 3
(merge-on-write read timing), Nit 1 (signal-less probe — accepted residual,
out of scope). The builder has since landed two send-backs on branch
`fix/ap2-clips`, and the branch was rebased onto current main (which now
includes the BF2 batch's `enqueueDurableTransform` lane API). **Review only —
do not modify any source or test file.** Your deliverable is
`AUDIT-BF1-REAUDIT.md` in this worktree root (uncommitted).

## Scope (only these)

- SB1 commit `13920bb` (diff it against its parent `c1141c5`): pagination in
  `Helix.listClipsByBroadcaster` (cursor following, 20-page cap, signal on
  every page); abort rechecks in `reconcileClip` and the confirm/download
  stamp loops; `RECONCILE_CLOCK_SLACK_MS` 60 s → 300 s.
- SB2 commit `54c1fc9` (diff against `13920bb`): `writeSegmentMap` now
  enqueues a lane TRANSFORM (`enqueueDurableTransform`) so the merge runs
  against lane-current bytes at execution; the merge also preserves
  clipId-bearing segments absent from the outgoing snapshot; parse helpers
  factored out of `readSegmentMap`.
- Builder evidence: `NOTES-BF1.md` SB1 + SB2 addenda (red-on-pre-fix /
  green-after per item, including a real-lane timing regression for SB2).

## Questions (answer each explicitly)

1. Does the pagination loop terminate correctly in all shapes (missing
   cursor, cursor repeats, empty pages, cap), and does the signal reach
   every page request? Any way the orphan is still missed short of the
   2,000-row cap?
2. Are the abort rechecks now placed so no reconcile outcome (adopt /
   ambiguity / error) and no stamp-loop iteration can mutate or write after
   the step signal aborts? Anything in the create/confirm/download paths
   that regressed relative to your first audit?
3. The 300 s slack: does the wider window introduce a false-adoption risk
   beyond what your first verdict assessed (same-moment look-alike,
   ambiguity fail-closed)?
4. The transform merge: does moving the merge into the lane close the
   Minor 3 timing hole completely (including the coalescing interactions —
   note main now also carries the BF2 F3 guard `!tail.transform`)? Does the
   new omission rule (preserve clipId-bearing segments absent from the
   snapshot) break any legitimate whole-map replacement (e.g. assembly
   seeding, the performClipsStep resets)? Does the transform preserve the
   reason sanitization and the `missingDirectoryIsBenign` semantics?
5. Did the rebase or the send-backs change anything outside the SB1/SB2
   perimeter that your first audit verified (spot-check the full branch diff
   `git diff origin/main..HEAD --stat` against the first verdict's scope)?

## Verdict format (in `AUDIT-BF1-REAUDIT.md`)

- Headline: PASS / PASS WITH NOTES / FAIL, scoped to the send-backs.
- Any finding graded Blocker / Major / Minor / Nit with file:line and a
  concrete failure scenario.
- Explicit answers to the five questions.
- One line per original finding (Major 1, Minor 1, Minor 2, Minor 3):
  CLOSED or still open, and why.

Do not run the full suite (coordinator runs gates); targeted tests are fine.
PATH: `export PATH="$HOME/python3.12/bin:$HOME/node-v22.14.0-darwin-arm64/bin:$HOME/.opencode/bin:$PATH"`.
