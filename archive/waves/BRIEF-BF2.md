# Brief BF2 — Adversarial Pass 2 Blockers: HL6 publish #774, #775

Repo: stream-cleric, branch `fix/ap2-hl6` (already checked out in this worktree).
Read first: `collab/CONTEXT.md`, and GitHub issues #774 and #775 (full evidence
with file/line references — the issue text is the spec of what is broken).

Both Blockers can put a duplicate public video on the user's YouTube channel.
The theme: a publish must be reconcilable and its state writes must be
serialized — never act on a stale snapshot, never upload twice because an
earlier outcome was unknown.

## #774 — Publish retry after a completed-but-unrecorded upload restarts fresh

`src/main/highlights/service.ts` `uploadReelWithMetadata`: when a resumed
session returns `session-expired` (404/410), the service clears the session and
starts a brand-new upload with no reconciliation. If the earlier upload had
actually completed at Google (app quit/crashed after the final chunk but
before the video id was persisted), the reel is published twice. Whether
Google 404s a completed session is not verifiable from the repo; the fix must
be safe under either semantics.

Fix, in three parts:

1. **Earliest video-id persistence.** Extend `YoutubeUploadProgress`
   (`src/shared/platform/youtube-upload.ts`) with an optional `videoId`, and
   have `YoutubeUploadClient` include it on the completion progress reports
   (the status-query-completed path AND the final-chunk path — both already
   call `onProgress` with full confirmedBytes just before returning). In the
   service's `persist` callback, when a progress report carries a videoId,
   write it into `upload.json` via `writeUploadSession` in that same write
   (the record shape already supports `videoId`). This shrinks the unknown
   window to the final HTTP response itself.

2. **Reconciliation before any fresh restart.** In
   `uploadReelWithMetadata`, capture the persisted record's `updatedAt`
   BEFORE the first `uploadFile` call. When a call that was given a non-null
   session returns `session-expired`, do NOT clear-and-restart immediately.
   Instead ask the provider to reconcile: find the reel among the channel's
   own uploads.
   - Add a provider capability on `UploadsProvider`
     (e.g. `findUploadedReel({ title, durationSec, notBeforeMs })`) built on
     the existing `listVideos` dep, as a pure, table-testable function in
     `src/main/highlights/upload.ts` next to `identifyVod`.
   - `YoutubeOwnVideo` (`src/shared/platform/youtube-api.ts`) gains a
     `title` field — `listMyVideos` already parses the snippet; populate it
     there.
   - A video matches when: its title equals the upload metadata's title
     exactly, its duration is within the existing VOD duration tolerance of
     the reel's duration (reel duration: probe the reel file the same way
     other durations are read in this codebase, or derive from the upload —
     use a defensible source and note it), and `publishedAtMs` is at or
     after `notBeforeMs` minus a small clock slack (the anchor is the
     session record's pre-call `updatedAt`).
   - Exactly one match → adopt: persist the video id into `upload.json`
     (session record with `videoId`, as the success path already does),
     return it, and let publish continue at thumbnails. NO fresh upload.
   - Zero matches → the earlier upload truly never completed: clear the
     session and start fresh (existing behavior).
   - More than one match, or the lookup throws → throw a plain-words error
     telling the user a previous upload may already have completed and to
     check YouTube Studio before retrying. NEVER start a fresh upload on
     an ambiguous reconciliation.

3. The fresh-restart path must remain for the genuine expiry case (zero
   matches), unchanged otherwise. The multi-source path shares
   `uploadReelWithMetadata` — the fix must cover it too (it does, if you fix
   the shared function; verify).

Regression tests (must FAIL on the base commit and PASS with your fix —
verify both directions and record it in your notes). Service-level tests with
a fake `UploadsProvider` (see `tests/highlights-publish.test.ts` and
`tests/youtube-upload.test.ts` for harness shapes):
- Resume → session-expired → exactly one matching own-upload → publish
  completes with the adopted video id; `uploadFile` was called exactly once
  (no fresh upload).
- Resume → session-expired → zero matches → fresh upload proceeds.
- Resume → session-expired → two matches → publish refuses with the honest
  error; no fresh upload.
- Client level: a completing upload reports the video id through
  `onProgress` before returning.

## #775 — The durable-write lane defeats the publish/export race fix

`src/main/highlights/review.ts`: `readReview` is a synchronous disk read;
`writeReview` enqueues through the async durable-write lane
(`src/shared/durable-write.ts`). The lane coalesces queued payloads and its
`execute` can supersede an in-flight payload with a newer queued one,
transferring the first payload's waiters — so `await writeReview(published)`
can resolve while publish's bytes never land. Interleaving: publish's final
write is queued/in-flight; `exportRun` re-reads the disk (still `rendered`),
computes its stamp from the stale snapshot, enqueues; the export payload
lands last (or supersedes). Final state: `rendered` + `exportedAt`, publish
then clears `upload.json` — the only video-id backup — and reports success.
The next Publish uploads a second copy. The Dec 26 regression test simulates
the interleaving with a synchronous `writeFileSync` and never exercises a
lane-in-flight write; your new test must drive the REAL lane.

Fix — serialized read-modify-write for review.json:
1. `src/shared/durable-write.ts`: add a transform job,
   `enqueueDurableTransform(file, transform)` where
   `transform: (current: Buffer | null) => Buffer`. Transform jobs are NEVER
   coalesced and NEVER superseded, and they resolve their waiters only after
   their own bytes land. At execution time the job reads the file's current
   on-disk bytes (the lane is serial per file, so every earlier job for the
   file has completed), applies the transform, and writes atomically through
   the existing performer. Missing-directory behavior must match the lane's
   existing benign semantics for deleted run dirs.
2. `src/main/highlights/review.ts`: add
   `updateReview(runDir, mutator, now?)` built on the transform: parse the
   current bytes (`parseReview`, falling back to `defaultReview()`), apply
   the mutator, stamp `updatedAt`, serialize.
3. `src/main/highlights/service.ts`: migrate EVERY `writeReview` caller in
   service.ts to `updateReview` with a mutator that applies that caller's
   field changes to the lane-current review (they are all "spread a snapshot
   and change a few fields" today — the snapshot read is the bug). This
   includes the publish final persist (single + multi-source paths), the
   per-source outcome writes, and `exportRun`'s stamp. No service.ts caller
   may keep a snapshot-based full-review write. (Keep the exported
   `writeReview` function itself if other code/tests use it; if it becomes
   unused outside tests, leave it — do not delete exports.)
4. `clearUploadSession` in the publish path may only run after the publish
   transform has actually landed (with updateReview's honest waiter
   semantics, the existing await now guarantees this — verify and note it).

Regression test (red on base, green after) — service-level, driving the real
lane via `setDurablePerformer` (see `tests/durable-write.test.ts` and
`tests/setup-durable-writes.ts`): gate the lane so publish's final review
write is held in flight; run `exportRun` to completion of its stamp; release
the gate; assert the final `review.json` has state `published`,
`publishedVideoId` set, AND `exportedAt` set — neither write lost. Also add a
lane-level unit test: a transform job is never superseded by a later queued
write, and its waiters resolve only after its own bytes are on disk.

## Scope limits

- ONLY #774 and #775. Do not fix other findings (#778+ are later waves).
- Do not change the upload client's chunking/resume semantics beyond the
  progress `videoId` addition.
- Never delete apparently-unused exports (architecture tests + hosted
  plug-in surface; see collab/CONTEXT.md).

## Process

- Claim the branch in `collab/WIP.md` before you start; clear it in your
  final commit.
- Commit WIP at milestones on this branch. Do NOT push, do NOT open a PR.
- Write `NOTES-BF2.md` in the worktree root as you go: design decisions, the
  red-on-base verification for each regression test (command + result), and
  anything the auditor should look at closely. Commit it with the final WIP
  commit; the coordinator handles it from there.
- Gates before you call it done (from collab/CONTEXT.md):
  `npm run typecheck`, `npm run typecheck:packages`, `npm run lint`
  (0 errors, warnings ≤ 136), and `npm test` (full suite; the macOS
  widget-registry timeout and rvc-runtime timeout are known waived flakes —
  report exactly which tests failed, if any).
  PATH: `export PATH="$HOME/python3.12/bin:$HOME/node-v22.14.0-darwin-arm64/bin:$HOME/.opencode/bin:$PATH"`.
