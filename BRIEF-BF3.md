# Brief BF3 — Adversarial Pass 2 Blockers: #444 sweep #776, #777

Repo: stream-cleric, branch `fix/ap2-sweep` (already checked out in this worktree).
Read first: `collab/CONTEXT.md`, and GitHub issues #776 and #777 (full evidence
with file/line references — the issue text is the spec of what is broken).

Both Blockers are in the #444 auto-delete sweep
(`src/main/highlights/auto-delete.ts`, `src/main/highlights/pool.ts`). The
sweep deletes users' original recordings. Every "is it safe to delete?" check
in this code must fail CLOSED: when the answer is unknown, the recording
stays. The sibling check (`recordingBlocked`) already works that way; these
two checks are the exceptions.

## #776 — Pool protection fails OPEN on a missing/corrupt pool index

`pool.ts` `readProtectedRecordingPaths` returns an EMPTY set when the pool
index file is missing, unparseable, the wrong version, or `entries` is not an
array. `auto-delete.ts` `sweepAutoDelete` consults that set as the only pool
check before deleting a recording. A corrupt index therefore silently drops
all pool protection and pooled recordings are deleted.

Fix:
- Change `readProtectedRecordingPaths` to return a discriminated result,
  e.g. `{ ok: true; paths: Set<string> } | { ok: false }`:
  - Index file does not exist → `{ ok: true }` with an empty set (the pool
    was never used; nothing is protected — that is a known state, not an
    unknown one).
  - Index file exists but cannot be read/parsed, has the wrong version,
    `entries` is not an array, or any entry row is not a well-formed object
    → `{ ok: false }` (unknown state).
- In `sweepAutoDelete`: on `{ ok: false }`, skip ALL source-recording
  deletions for this sweep (intermediates deletion is unrelated to the pool
  and may continue), and log a plain-words line saying the pool index could
  not be read so no recordings were deleted. Update the other callers of
  `readProtectedRecordingPaths` (grep for them) to the new shape.
- Check `PoolStore`'s own index loading for consistency: the sweep reads the
  file directly at sweep start (§4 design), so the fix belongs in this read
  path; do not change PoolStore's runtime behavior beyond what the sweep
  needs.

Regression tests (must FAIL on the base commit and PASS with your fix —
verify both directions and record it in your notes; harness:
`tests/highlights-auto-delete.test.ts`, `tests/highlights-pool.test.ts`):
- Corrupt JSON in an existing pool index + an exported run past retention
  whose recording is pool-referenced → the recording survives the sweep.
- Wrong-version index → recording survives.
- Missing index file → sweep behaves exactly as today (deletion proceeds
  when otherwise eligible).
- Valid index → the referenced recording is protected (existing behavior,
  keep it green).

## #777 — A prep-complete sibling with no review.json does not block deletion

`auto-delete.ts` `siblingBlockReason`: a sibling run with a SUCCESS report
but no `review.json` returns null (does not block). But `review.json` is only
written when review starts — a freshly prepped sibling awaiting review is
exactly the run that still needs its source recording. The sweep deletes the
recording out from under it and its review/render then fails. Note the
existing test at `tests/highlights-auto-delete.test.ts` (~line 289) encodes
the buggy behavior with a success fixture under a "failed run" title — that
test must be corrected as part of this fix.

Fix:
- In `siblingBlockReason`, a sibling whose report succeeded and whose
  review is MISSING has not been reviewed yet — it still needs the
  recording. Return a blocking reason in the existing plain-words style,
  e.g. `Another run for this recording has not been reviewed yet (<id>).`
- A review file that exists but is malformed/unparseable must also block
  (its state is unknown — fail closed, consistent with the rest of this
  file). Distinguish "missing" from "malformed" in `readReviewIfPresent`
  or a sibling helper as needed; both block, with accurate reasons.
- Do not change the other branches: still-going blocks, failed/interrupted
  blocks, cancelled is terminal, published never blocks, rendered-but-not-
  exported blocks, exported sibling does not block.

Regression tests (red on base, green after):
- Exported run A + sibling run B (same recording, success report, no
  review.json) → sweep does NOT delete the recording; the skip is recorded
  with the blocking reason.
- Sibling with a malformed review.json → recording survives.
- The corrected version of the existing mislabeled test: a genuinely failed
  sibling still blocks via the failed branch (behavior unchanged).

## Scope limits

- ONLY #776 and #777. Do not fix other findings (#778+ are later waves), do
  not touch the clips or upload paths.
- Deletion behavior must not change for any case not named above — the
  existing auto-delete and pool suites are the contract; keep them green
  except for the one mislabeled #777 test you are correcting.

## Process

- Claim the branch in `collab/WIP.md` before you start; clear it in your
  final commit.
- Commit WIP at milestones on this branch. Do NOT push, do NOT open a PR.
- Write `NOTES-BF3.md` in the worktree root as you go: design decisions, the
  red-on-base verification for each regression test (command + result), and
  anything the auditor should look at closely. Commit it with the final WIP
  commit; the coordinator handles it from there.
- Gates before you call it done (from collab/CONTEXT.md):
  `npm run typecheck`, `npm run typecheck:packages`, `npm run lint`
  (0 errors, warnings ≤ 136), and `npm test` (full suite; the macOS
  widget-registry timeout and rvc-runtime timeout are known waived flakes —
  report exactly which tests failed, if any).
  PATH: `export PATH="$HOME/python3.12/bin:$HOME/node-v22.14.0-darwin-arm64/bin:$HOME/.opencode/bin:$PATH"`.
