# Brief BF3-SB1 — send-back on the #777 fix: `partial` siblings must also block

Branch `fix/ap2-sweep` (already checked out in this worktree). This is a
coordinator send-back on your BF3 build. Everything else in BF3 audited clean;
this is the one gap.

## The gap

`RunStatus` includes `"partial"` (`src/shared/highlights.ts`): a run whose
prep finished with degradation — it produced a report, it is reviewable, and
its review/render still needs its file sources' recordings. In your
`siblingBlockReason`, the missing-review block only fires for
`report.status === "success"`. A `partial` sibling with no `review.json`
therefore still returns null and the sweep deletes its recording — the same
fail-open shape #777 filed, one status over.

## The fix

In the `otherReview.kind === "missing"` branch of `siblingBlockReason`
(`src/main/highlights/auto-delete.ts`), block for every non-terminal report
status that reaches that branch — concretely `success` and `partial` —
with the same plain-words reason
(`Another run for this recording has not been reviewed yet (<id>).`).
`cancelled` remains terminal and non-blocking (recorded design decision —
do not change it). `failed`/`interrupted` already block earlier and must not
change. The malformed-review branch is already status-independent; leave it.

## Tests

- Add a regression: exported run A + sibling run B (same recording,
  `partial` report, no `review.json`) → the sweep does NOT delete the
  recording, and the skip reason is recorded. Verify it FAILS on the current
  BF3 tree (before this change) and PASSES after — record both in
  `NOTES-BF3.md` as an SB1 addendum.
- Re-run the affected suites (`tests/highlights-auto-delete.test.ts`,
  `tests/highlights-pool.test.ts`, plus any sweep suite) and the full gates:
  `npm run typecheck`, `npm run typecheck:packages`, `npm run lint`
  (0 errors, warnings ≤ 136), `npm test` (report exact failures; the macOS
  widget-registry and rvc-runtime timeouts are known waived flakes).

## Process

- Commit on the same branch as a new WIP commit; append the SB1 addendum to
  `NOTES-BF3.md` and commit it. Do NOT push, do NOT open a PR.
- PATH: `export PATH="$HOME/python3.12/bin:$HOME/node-v22.14.0-darwin-arm64/bin:$HOME/.opencode/bin:$PATH"`.
