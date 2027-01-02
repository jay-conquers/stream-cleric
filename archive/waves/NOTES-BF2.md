# NOTES-BF2.md — Adversarial Pass 2 Blockers: #774 and #775

Branch: `fix/ap2-hl6`. Two Blockers that can each put a duplicate public video on
the user's YouTube channel. Both are fixed here with regression tests verified
red-on-base and green-after-fix.

---

## #774 — Publish retry after a completed-but-unrecorded upload restarts fresh

### What changed

**1. Earliest video-id persistence.**
- `YoutubeUploadProgress` (`src/shared/platform/youtube-upload.ts`) gained an
  optional `videoId`.
- `YoutubeUploadClient` now includes `videoId` on every *completion* progress
  report — three sites, not just two: the initial status-query-completed path,
  the final-chunk path, and the interrupted→status-query-completed path. (The
  brief names the first two; the third is the same "full confirmedBytes just
  before returning" shape and was included for consistency.)
- In `service.ts`, the `persist` callback now writes `videoId` into `upload.json`
  in the *same* `writeUploadSession` write as the confirmed bytes, so the unknown
  window shrinks to the final HTTP response itself.

**2. Reconciliation before any fresh restart.**
- `YoutubeOwnVideo` (`src/shared/platform/youtube-api.ts`) gained `title`;
  `listMyVideos` populates it from the snippet it already parses.
- New pure function `findUploadedReel({ videos, title, durationSec, notBeforeMs })`
  in `src/main/highlights/upload.ts` (next to `identifyVod`), returning
  `{kind:"found",videoId} | {kind:"none"} | {kind:"ambiguous"}`. A video matches
  when its title equals the metadata title exactly, its duration is within the
  existing `VOD_DURATION_TOLERANCE_SEC`, and `publishedAtMs >= notBeforeMs -
  UPLOAD_RECONCILIATION_CLOCK_SLACK_MS` (5 min).
- `UploadsProvider` gained `findUploadedReel({ title, durationSec, notBeforeMs })`,
  wired through `listVideos` (no new desk surface; the runtime already passes
  `listVideos`).
- In `uploadReelWithMetadata`, the persisted record's pre-call `updatedAt` is
  captured as `notBeforeMs` before the first `uploadFile` call. On a
  session-expired result from a **non-null** session, the service reconciles
  instead of clearing-and-restarting:
  - exactly one match → adopt: persist the video id (session record with
    `videoId`, mirroring the success path) and return it; publish continues at
    thumbnails with **no** fresh upload;
  - zero matches → clear the session and start fresh (existing behavior);
  - more than one match, or the lookup throws → throw a plain-words error
    ("A previous upload of this reel may already have completed. Check YouTube
    Studio before publishing again.") and never start a fresh upload.

**3. Multi-source path.** `uploadReelMulti` shares `uploadReelWithMetadata`, so
the fix covers it without further changes (the reconciliation is inside the
shared function).

### Reel duration source (noted per the brief)

`durationSec` passed to `findUploadedReel` is the sum of the picked ranges from
`readSelection(dir).picks` (`endSec - startSec`, clamped ≥ 0). Rationale: the
reel is assembled from exactly those picks, so their total is the reel's length
within the 300 s VOD tolerance (for a single-source file run the stream-copy
preserves pick durations exactly; for a multi-source / vod run the only
difference is clip padding of a few seconds per pick, far inside the tolerance).
There is no persisted reel-duration artifact, and this avoids a heavyweight
ffprobe in the reconciliation path. The exact-title match plus the
`notBeforeMs` anchor are the strong discriminators; duration is a secondary
guard.

---

## #775 — The durable-write lane defeats the publish/export race fix

### What changed

**1. Transform job in the durable lane.**
- `src/shared/durable-write.ts` gained `enqueueDurableTransform(file, transform,
  options?)` where `transform: (current: Buffer | null) => Buffer`.
- Transform jobs are **never** coalesced and **never** superseded: `execute`
  short-circuits for a transform job (reads the file's current on-disk bytes via
  `fs.promises.readFile`, applies the transform, writes through the performer),
  and the normal-write supersede check skips a queued transform (`!newer.transform`).
  Waiters resolve only after their own bytes land (the existing `pump` waiter
  mechanics, unchanged).
- Missing-file semantics: a missing file reads as `null` (ENOENT → null), which
  matches `readReview`'s `defaultReview()` fallback. `missingDirectoryIsBenign`
  is still honored by `pump` for any job, so a deleted run dir keeps the lane's
  existing benign semantics (no new failure mode; `updateReview` does not set
  it, matching `writeReview` today).

**2. `updateReview` in `src/main/highlights/review.ts`.**
- `updateReview(runDir, mutator, now?)` runs the mutator inside a transform job:
  parse the lane-current bytes (`parseReview`, falling back to `defaultReview()`),
  apply the mutator, stamp `updatedAt`, serialize. The returned review is the
  stamped result.

**3. `service.ts` migrated every `writeReview` caller to `updateReview`.**
All 13 call sites (target-duration save, `persistClipMedia`, `startReview`,
`approve`, `renderFinal`, `reject`, `exportRun`'s stamp, the single-source publish
final persist, the multi-source publish final persist, the per-source outcome
write, `generateThumbnails`, `chooseThumbnail`, `chooseVodThumbnail`) now use a
mutator over the lane-current review instead of spreading a snapshot. `exportRun`
and the publish paths no longer re-read `fresh` for the write; `firstExportedAt`
is computed from the lane-current review (`current.firstExportedAt ?? now`).

**4. `clearUploadSession` ordering.** In both publish paths, `clearUploadSession`
is `await`ed after `await updateReview(...)`. Because `updateReview`'s waiter
resolves only after its bytes land, the publish transform is on disk before the
upload session (the only other video-id backup) is cleared. Verified by reading
the call order; the `highlights-publish-export-lane` test additionally asserts
the merged final state.

**`writeReview` is kept** (still used by `tests/highlights-clip-session.test.ts`
and part of the hosted/plug-in surface) — not deleted.

---

## Regression tests — red on base, green after

Red-on-base verification used `git checkout 686f915 -- src/` (base tip) with the
test files in place, then restored with `git checkout HEAD -- src/`.

Command:
```
export PATH="$HOME/python3.12/bin:$HOME/node-v22.14.0-darwin-arm64/bin:$HOME/.opencode/bin:$PATH"
npm test -- tests/highlights-publish.test.ts tests/durable-write.test.ts tests/youtube-upload.test.ts tests/highlights-publish-export-lane.test.ts
```

On **base** (`686f915`): **7 failed**, and every failure is one of the new
regression tests:
1. `youtube-upload` "reports the video id through onProgress before the result
   resolves" — received `undefined`, expected `"video-5"`.
2. `highlights-publish-export-lane` "keeps the publish and the export stamp when
   they race through the lane" — received `"rendered"`, expected `"published"`.
3. `durable-write` "a transform job is never superseded by a later write…" —
   `enqueueDurableTransform` missing on base.
4. `highlights-publish` reconciliation "adopts a matching own upload after
   session-expired instead of re-uploading" — base re-uploads (wrong video id).
5. `highlights-publish` "refuses an ambiguous reconciliation without a fresh
   upload" — base does not refuse.
6. `highlights-publish` "refuses when the reconciliation lookup throws, without a
   fresh upload" — base does not refuse.
7. `highlights-publish` "matches exactly one own upload by title, duration, and
   publish time" — `findUploadedReel is not a function`.

(The reconciliation "starts a fresh upload when no own upload matches" test is a
guard for the *unchanged* genuine-expiry path: it passes on both base and fix,
as intended.)

On the **fix** branch, all of these pass, and the full suite is green (see Gates
below).

---

## Gates

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, 134 warnings (≤ 136; no new warnings).
- `npm test` — **3,875 passed / 0 failed** (331 files). No waived flakes this run
  (the known widget-registry / rvc-runtime timeouts did not occur).

---

## For the auditor

- **Reconciliation ambiguity fails closed.** A thrown or ambiguous lookup throws
  and never starts a fresh upload; the only fresh-upload path is the zero-match
  case. Confirm the `session` non-null gate: a brand-new (null) session that
  immediately expires still takes the pre-existing clear-and-restart path, never
  reconciliation.
- **Reel duration is the pick sum**, not a probe of `reel.mp4` (no persisted reel
  duration exists; see note above). Worth a second look if a future run records
  the reel's exact duration.
- **Transform reads the file out-of-band** (`fs.promises.readFile` in
  `durable-write.ts`, not through the `performer`). This is intentional — the
  performer only models writes; the read happens on the serial lane so earlier
  jobs for the file have landed. Tests drive the write side via
  `setDurablePerformer` and the read side via the real file on disk.
- **`updateReview` return value** is the stamped review, but no service caller
  uses it (all `await` without reading the result); it mirrors `writeReview`'s
  return for symmetry.
- The `persist` progress `videoId` and the explicit post-upload
  `writeUploadSession(videoId)` both write the id — redundant but harmless and
  exactly what shrinks the crash window.

## Not in scope

#778+ are later waves; the upload client's chunking/resume semantics are
unchanged beyond the progress `videoId` addition; no exports were deleted.

---

## SB1 addendum — Ember audit F1–F3, F5 + title anchor

`AUDIT-BF2-VERDICT.md` returned PASS WITH NOTES with two Majors and two
smaller items inside the #774/#775 perimeter. This addendum closes all five
(`BRIEF-BF2-SB1.md`); nothing else in BF2 was touched. Each item below has its
red-on-base → green-after-fix evidence where the item changes behavior. Red was
measured by stashing the four `src/` files (leaving the new tests in place) and
running the two suites, then restoring.

### Item 1 (F1) — probe the rendered reel's duration for reconciliation

The pick-sum duration had no aggregate bound, so a large compilation could
differ from the rendered reel by more than the 300 s matcher tolerance → `none`
→ fresh duplicate. In `uploadReelWithMetadata`'s session-expired branch only,
the service now probes `reelPath` through the existing `probeDurationBudgeted`
(8 s race over the injected `MediaRunner`, 0 on failure) and uses the probed
duration when `> 0`, falling back to the pick-sum on 0/failure.

- Test `probes the rendered reel and reconciles on its true duration when the
  pick-sum is far off` (pick-sum 20 s, fake-probed 600 s) — **red on base**
  (base passed `durationSec: 20`), green after.
- Test `falls back to the pick-sum when the reel probe returns 0` — green on
  both (a guard for the unchanged 0-fallback).

### Item 2 (F2) — anchor reconciliation on session initiation, not last progress

`UploadSessionRecord` gains optional `createdAtMs`; `writeUploadSession`
carries it through every write. The `persist` callback captures
`record?.createdAtMs ?? record?.updatedAt ?? this.now()` once before the first
`uploadFile` and includes it (with the metadata title) in every session write,
including the adoption and final writes. `notBeforeMs` for reconciliation is
that initiation value. A record with neither a finite `createdAtMs` nor a
finite `updatedAt` (corrupt/legacy) refuses with the plain-words error — never
anchored at 0, never fresh-uploaded. The 5 min clock slack is unchanged.

- Test `anchors reconciliation on initiation time, not last progress`
  (`createdAtMs: 1`, `updatedAt` 10 min later; the true video sits at
  initiation) — **red on base** (base anchored on `updatedAt`), green after.
- Test `refuses reconciliation when the record has no usable timestamp, without
  a fresh upload` — **red on base** (base anchored at 0 and adopted), green
  after.

### Item 3 (F3) — lane coalescing never swallows a transform

`enqueueDurableWrite`'s enqueue-time coalescing now also checks
`!tail.transform`, so a normal write enqueued while a transform is still QUEUED
becomes its own job instead of being merged into it (whose bytes never landed
yet its waiter resolved as success).

- Test `a normal write enqueued while a transform is still queued does not
  coalesce into it` (write A inflight, transform queued, write S enqueued →
  both land in order, both waiters resolve after their own bytes) — **red on
  base** (S coalesced into the transform), green after. The existing inflight
  case already covered the transform-inflight side.

### Item 4 (Q2) — reconcile against the title actually uploaded

The metadata title is rebuilt at retry time from the current proposal/review; a
title re-draft between attempts excluded the true video. `UploadSessionRecord`
gains optional `title`; the `persist` callback writes the upload metadata's
title from the first write onward; reconciliation uses `record.title ??
metadata.title`.

- Test `reconciles against the persisted title when the title was re-drafted
  between attempts` — **red on base** (base used the rebuilt title), green
  after.

### Item 5 (F5) — delete the dead `writeReview` export

Grep of `src/`, `packages/`, renderer, and preload confirmed no production
caller (the only other use was the two `tests/highlights-clip-session.test.ts`
sites). Deleted `writeReview` from `review.ts` (and its now-unused
`enqueueDurableWrite` import) and migrated the test's two uses to
`updateReview`. No production caller was found, so no stop was needed. (This is
dead-code removal with no behavior change; the migrated tests pass on both base
and fix.)

### Gates (on the SB1 tree)

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, 134 warnings (≤ 136).
- `npm test` — **3,881 passed / 0 failed** (331 files). No waived flakes this
  run (the known widget-registry / rvc-runtime timeouts did not occur).
