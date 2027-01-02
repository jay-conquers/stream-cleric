# Brief BF1-SB2 — close the merge-on-write read-timing residue (Ember audit Minor 3) via the lane transform

Branch `fix/ap2-clips`. The coordinator has rebased this branch onto the new
main, which now contains `enqueueDurableTransform` in
`src/shared/durable-write.ts` (from the BF2 batch, #775). This is the one
remaining item from `AUDIT-BF1-VERDICT.md` (Minor 3); SB1 (pagination, abort
rechecks, slack) is already on this branch and must not be disturbed.

## The residue

`writeSegmentMap` (`src/main/highlights/clips.ts`) computes its merge
(`mergePersistedClipIds`) by reading `clips.json` SYNCHRONOUSLY at call time,
then enqueues the merged bytes as a normal durable write. If a fresher write
is still queued in the lane (rename not yet landed) when a stale detached
write calls `writeSegmentMap`, the merge reads the pre-fresh file, and the
stale payload — enqueued behind the fresh job — lands AFTER it, regressing
the on-disk map (a persisted `clipId` can be lost; worst case the next
ensure creates a duplicate public clip).

## The fix

Move the merge INTO the lane: `writeSegmentMap` should enqueue a TRANSFORM
job (`enqueueDurableTransform`) whose transform receives the lane-current
bytes at execution time (every earlier job for the file has landed by then)
and returns the merged, sanitized bytes:

- Parse the current bytes as a segment map (tolerate null/corrupt the way
  `readSegmentMap` does — factor a parse-from-buffer helper if needed).
- Merge: for any segment whose CURRENT record has a `clipId` the outgoing
  snapshot lacks, keep the current record (the existing
  `mergePersistedClipIds` rule, now applied against lane-current state).
  Also preserve segments present in the current map but absent from the
  outgoing snapshot IF they carry a `clipId` (a stale snapshot must not drop
  a durable clip id by omission); segments without a clipId keep today's
  whole-snapshot semantics.
- Apply the existing reason sanitization (URL-in-text scrub) to the result,
  exactly as today.
- Keep `missingDirectoryIsBenign: true` on the job.
- `writeSegmentMap` keeps its signature and returns the transform's promise
  (resolves only after the merged bytes land — the same await discipline
  callers already rely on).

## Tests

- The existing merge regression (`merge-on-write preserves a persisted
  clipId that a stale snapshot lacks`) must stay green.
- New regression for the timing hole: drive the REAL lane with
  `setDurablePerformer` (see `tests/durable-write.test.ts` and
  `tests/setup-durable-writes.ts` for the established pattern): hold the
  fresh clipId write in flight (performer blocked), call `writeSegmentMap`
  with a stale snapshot lacking the clipId, release, flush, and assert the
  on-disk map still has the clipId. This test must FAIL on the pre-SB2 tree
  (merge computed at call time) and PASS after — record both in a
  `NOTES-BF1.md` SB2 addendum.
- Re-run the clips suites (`tests/highlights-ap2-clips.test.ts`,
  `tests/highlights-clips.test.ts`, ms4/ms5/ms6/multi-stream) and the full
  gates: `npm run typecheck`, `npm run typecheck:packages`, `npm run lint`
  (0 errors, warnings ≤ 136), `npm test` (report exact failures; macOS
  widget-registry and rvc-runtime timeouts are known waived flakes).

## Process

- Commit on this branch as a new WIP commit; append the SB2 addendum to
  `NOTES-BF1.md` and commit it. Do NOT push, do NOT open a PR.
- PATH: `export PATH="$HOME/python3.12/bin:$HOME/node-v22.14.0-darwin-arm64/bin:$HOME/.opencode/bin:$PATH"`.
