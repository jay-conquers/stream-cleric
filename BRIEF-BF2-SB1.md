# Brief BF2-SB1 — send-back on the #774/#775 fixes (Ember audit findings F1–F3, F5 + title anchor)

Branch `fix/ap2-hl6` (already checked out in this worktree). The Ember audit
(`AUDIT-BF2-VERDICT.md` in this worktree) returned PASS WITH NOTES with two
Majors and two smaller items inside the #774/#775 perimeter. Fix all five
items below. Everything else in BF2 audited clean — do not refactor beyond
this brief. Append an SB1 addendum to `NOTES-BF2.md` with red/green evidence
per item.

## Item 1 (F1, Major) — probe the rendered reel's duration for reconciliation

The pick-sum duration has no aggregate bound: file picks expand up to ~8.5 s
each under `snapPickRange`, so a large compilation's pick-sum can differ from
the rendered reel by more than the 300 s matcher tolerance → matcher returns
"none" → fresh duplicate upload.

Fix: in `uploadReelWithMetadata`'s session-expired branch ONLY, before
reconciling, probe the rendered file at `reelPath` for its true duration
using the service's existing budgeted probe pattern (`probeDurationBudgeted`,
~service.ts:1011 — an 8 s race over the injected `MediaRunner`, 0 on
failure). Use the probed duration when it is > 0; fall back to the existing
pick-sum when the probe returns 0/fails. Regression test: a case where the
pick-sum differs from the (fake-probed) rendered duration by more than
300 s and reconciliation still adopts the matching upload (probe-driven);
and the fallback case (probe 0 → pick-sum still used). The fake
`MediaRunner` in the publish tests already supports probing — wire the
duration through it.

## Item 2 (F2, Major) — anchor reconciliation on session initiation, not last progress

The anchor is the record's `updatedAt`, which every progress persist
overwrites. If YouTube's `publishedAt` reflects upload INITIATION (unverified
from the repo; the audit could not pin it), any upload running more than
~5 min past initiation puts the true video before the anchor → "none" →
duplicate. Anchor on initiation instead — correct under BOTH semantics
(completion is always ≥ initiation):

- `UploadSessionRecord` gains optional `createdAtMs` (the session's
  initiation time). `writeUploadSession` callers preserve it: the service's
  `persist` callback in `uploadReelWithMetadata` captures
  `record?.createdAtMs ?? record?.updatedAt ?? this.now()` once, before the
  first `uploadFile` call, and includes it in every session write (including
  the adoption write).
- `notBeforeMs` for reconciliation = that initiation value.
- If a record has NEITHER a finite `createdAtMs` nor a finite `updatedAt`
  (corrupt/legacy), reconciliation must be treated as ambiguous (the
  plain-words refusal) — never anchor at 0 and never fresh-upload.
- Keep the 5 min clock slack.
- Regression tests: (a) the true video's `publishedAtMs` sits at initiation
  while the last-progress `updatedAt` is >5 min later → adopted (this fails
  on the current BF2 tree); (b) a record with no usable timestamps → refusal,
  no fresh upload.

## Item 3 (F3, Minor) — lane coalescing must never swallow a transform

`enqueueDurableWrite`'s enqueue-time coalescing (`durable-write.ts`, the
`tail` merge in `enqueueDurableWrite`) checks `!tail.exclusive` but not
`!tail.transform`: a normal write enqueued while a transform is still QUEUED
coalesces into it, its bytes never land, and its waiter resolves as success.
Add the `!tail.transform` guard so a write targeting a queued transform
becomes its own job. Regression test in `tests/durable-write.test.ts`: lane
busy, transform queued, normal write enqueued → BOTH writes land, in order,
and both waiters resolve only after their own bytes (the existing test only
covers the inflight case).

## Item 4 (from audit Q2) — reconcile against the title actually uploaded

The metadata title is rebuilt at retry time from the current proposal/review;
if the user re-drafted the title between attempts, exact-title matching
excludes the true video → "none" → duplicate. Persist the title with the
session: `UploadSessionRecord` gains optional `title`; the `persist` callback
writes the upload metadata's title from the first write onward; reconciliation
uses `record.title ?? metadata.title`. Regression test: title changed between
attempts → the original upload is still adopted.

## Item 5 (F5, Nit) — delete the dead `writeReview` export

The audit grep-verified `writeReview` (`review.ts`) has no production caller
(only `tests/highlights-clip-session.test.ts`). It is the one remaining
snapshot-write footgun for `review.json`. Delete the export and migrate the
test's two uses to `updateReview`. If you find ANY other caller (src,
packages, renderer, preload), STOP this item and say so in the notes instead.

## Explicitly NOT in this send-back (accepted residuals — do not chase)

- F4 (snapshot-derived `state` closures in start/approve/render/reject
  mutators): verified unable to revert a published state; pre-existing
  pattern; changing refusal timing is out of scope.
- The 50-newest cap on `listMyVideos` as a reconciliation candidate source:
  recorded as a known residual.

## Gates

`npm run typecheck`, `npm run typecheck:packages`, `npm run lint` (0 errors,
warnings ≤ 136), `npm test` (report exact failures; macOS widget-registry and
rvc-runtime timeouts are known waived flakes). New/changed regressions must be
red on the pre-SB1 tree where the item changes behavior — record the evidence
in the NOTES-BF2.md SB1 addendum. Commit on this branch (WIP commits fine);
do NOT push, do NOT open a PR.
PATH: `export PATH="$HOME/python3.12/bin:$HOME/node-v22.14.0-darwin-arm64/bin:$HOME/.opencode/bin:$PATH"`.
