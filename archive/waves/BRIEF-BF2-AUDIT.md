# Brief BF2-AUDIT — Ember review of the HL6/export blocker fixes (#774, #775)

You are the independent auditor for Batch BF2 of the Adversarial Pass 2 blocker
fix wave in the Stream Cleric repo. The build is complete on branch
`fix/ap2-hl6` in this worktree (base `686f915`, fix commits `eff4c04` +
`90dfc71`). **Review only — do not modify any source or test file.** Your one
deliverable is `AUDIT-BF2-VERDICT.md` in this worktree root (uncommitted).

## What to read

- `NOTES-BF2.md` — the builder's design notes and red-on-base evidence.
- The diff: `git diff 686f915..HEAD` (src: `shared/durable-write.ts`,
  `highlights/review.ts`, `highlights/service.ts`, `highlights/upload.ts`,
  `shared/platform/youtube-upload.ts`, `shared/platform/youtube-api.ts`;
  tests: `tests/highlights-publish-export-lane.test.ts`,
  `tests/highlights-publish.test.ts`, `tests/durable-write.test.ts`,
  `tests/youtube-upload.test.ts`, `tests/highlights-ms7.test.ts`).
- The issues, in substance:
  - **#774** — HL6 publish: a retry after a completed-but-unrecorded upload met
    `session-expired` and restarted fresh → a duplicate public video. Fix: the
    upload client reports `videoId` on completion progress reports and the
    service persists it into `upload.json` in the same write; before any fresh
    restart on session-expired (non-null session only), the service reconciles
    via `findUploadedReel` over the channel's own uploads — exact title match,
    duration within the existing 300 s VOD tolerance, `publishedAtMs` at/after
    the persisted record's pre-call `updatedAt` (5 min slack). Exactly one →
    adopt, no fresh upload; zero → fresh upload; more than one or a failed
    lookup → plain-words refusal, never a fresh upload. The reel duration fed
    to the matcher is the SUM OF PICKED RANGES (no persisted reel-duration
    artifact exists).
  - **#775** — the durable-write lane defeated the Dec 26 export/publish race
    fix: a queued stale review snapshot could land after publish's final write
    (reverting a published run to `rendered`) and `clearUploadSession` could
    clear `upload.json` (the only videoId backup). Fix: a new
    `enqueueDurableTransform` lane job (never coalesced, never superseded,
    reads lane-current bytes at execution, waiters resolve only after its own
    bytes land) plus `updateReview(runDir, mutator)`; every `writeReview`
    caller in `service.ts` migrated to mutators; `clearUploadSession` runs
    only after the publish transform has landed.

## Named questions (answer each explicitly)

1. **Pick-sum duration.** Judge the reconciliation duration input: picks are
   snapped to sentence boundaries and, for clip-based runs, tiles carry
   padding. What is the realistic worst-case gap between the pick-sum and the
   rendered reel's true duration, against the 300 s tolerance? If the gap can
   plausibly exceed the tolerance, the matcher returns "none" and the fix
   falls back to a duplicate upload — say so plainly and grade it. Would
   probing the rendered file be materially safer with the seams available?
2. **Adoption safety.** Could an unrelated upload be adopted? Consider: the
   user publishes two reels from the same stream on the same day with the same
   title (titles are user-chosen per run) and similar durations. Does the
   `updatedAt` anchor actually separate them? What if the session record is
   old (a publish retried days later)?
3. **Lane semantics.** Verify in `durable-write.ts`: a transform is never
   coalesced and never superseded in EITHER direction (a normal write queued
   before/after it; another transform); waiters resolve only after the
   transform's own bytes land; `flushDurableWrites` drains transforms. Any
   interleaving where a stale snapshot write to `review.json` can still land
   after a transform?
4. **Migration completeness.** Grep `service.ts` and the wider highlights
   surface for any remaining snapshot-spread `writeReview` (or direct
   `enqueueDurableWrite` of review bytes) that can overwrite a published
   state. `writeReview` itself was kept for a test + the plug-in surface —
   is any production path still reachable to it for `review.json`?
5. **`clearUploadSession` ordering.** Verify in BOTH publish paths (single
   and multi) that the session is cleared only after the publish transform
   has landed, and that the adoption path (#774) preserves the videoId
   equivalently.
6. **Null-session gate.** Confirm a brand-new (null) session that reports
   session-expired still takes the pre-existing clear-and-restart path and
   can never adopt an unrelated older upload.

## Verdict format (in `AUDIT-BF2-VERDICT.md`)

- Headline verdict: PASS / PASS WITH NOTES / FAIL.
- Findings graded Blocker / Major / Minor / Nit, each with file:line and the
  concrete failure scenario. No scenario, no finding.
- Explicit answers to the six named questions.
- Anything you verified as holding (one line each).

Do not run the full test suite (the coordinator runs gates); you may run a
targeted test file if a claim needs it. PATH:
`export PATH="$HOME/python3.12/bin:$HOME/node-v22.14.0-darwin-arm64/bin:$HOME/.opencode/bin:$PATH"`.
