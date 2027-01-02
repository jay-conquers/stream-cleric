# NOTES-BF1.md — Adversarial Pass 2 Blockers #771/#772/#773 (clip-pull)

Branch `fix/ap2-clips`. Fixes the three Blockers in the Twitch clip-pull path,
all about the same theme: clip creation must be timeline-correct, durable, and
cancellable (Twitch clips are public and cannot be deleted via Helix).

## #771 — candidates were session-relative, consumed as VOD offsets

`mappedSessionSignals` in `src/main/highlights/runner.ts` mapped the archived
session signals with the SESSION start as the timeline zero (`sourceStartMsOf`
returns `sessionStartedAtMs` for a twitch-vod source). Everything downstream —
shortlist candidates, picks, `planTiles`, muted-segment checks, tile geometry —
treats those seconds as VOD seconds (zero = `vodCreatedAtMs`). When the session
start differs from the VOD start (record-before-live, mid-stream restart), every
clip was cut at the wrong moment.

**Fix:** the mapper's zero is now `source.vodCreatedAtMs`. It also drops signals
outside `[0, durationSec]` (negative and over-duration events, and chat buckets
beyond the VOD length) so a stray seed cannot produce a candidate outside the
VOD window. `buildShortlist` snaps a negative/over-duration event to a clamped
10-second window at the edge, so the clamp must happen in the mapper (it is not
already enforced downstream).

- `sourceStartMsOf` is UNCHANGED — HL6 VOD identification and the file-run
  signal path still use the session/file start deliberately.

**Existing persisted runs** created by the old code hold session-relative picks;
they were wrong when written and are not migratable. No migration is attempted.

### Red-on-base verification (verified 2026-12-26)

`git stash push -- src/main/highlights/{runner,clips}.ts src/main/twitch/helix.ts src/main/runtime.ts`
then `npx vitest run tests/highlights-ap2-clips.test.ts`:

- `maps a record-before-live session …` — FAIL on base (candidate at ~900 s
  instead of 295 s).
- `maps a restart session …` — FAIL on base (candidate at ~295 s instead of
  1495 s).

Both pass with the fix.

## #772 — a clip was created before its id was durable

`ensureClips` awaited `createClipFromVod`, set `record.clipId` in memory, and
only then awaited `writeSegmentMap` (outside the try/catch). A crash or write
failure in that window lost the id, and the retry re-created the clip.
`createClipFromVod` can also throw AFTER the clip exists (202 with no parseable
id), and `readSegmentMap` fails open to an empty map.

**Fix:**
1. `SegmentRecord` gains `createAttemptedAtMs` (round-tripped by `parseSegment`).
   A record carrying the marker but no `clipId` is UNKNOWN: the clip may exist.
2. In `ensureClips`, BEFORE `createClipFromVod`, the marker is set and the map
   is persisted (`await`). If that persist fails, the segment is failed with an
   honest reason and no create happens.
3. After a successful create, `clipId`/`state: "created"` are set, the marker is
   cleared, and the map is persisted (awaited) before moving on.
4. Reconciliation: a segment carrying the marker but no `clipId` (including one
   stamped `failed` by the no-id throw) asks the provider for the broadcaster's
   clips and adopts the orphan before ever creating:
   - New `ClipsProvider.listClipsByBroadcaster({ broadcasterId, startedAt })`,
     backed by Helix `GET /clips?broadcaster_id=…&started_at=…`.
   - `HelixClip` gained `vodOffsetSec` and `title` (parsed from `vod_offset` /
     `title`), needed for matching.
   - Match = `video_id === vodId`, `vod_offset === tile.vodOffsetSec`, duration
     within `durationWithinTolerance`, `created_at` at/after the marker (60 s
     slack — `RECONCILE_CLOCK_SLACK_MS`).
   - Exactly one match → adopt (`state: "created"`, persist). Zero → clear the
     marker and create fresh. More than one → fail the segment with a
     plain-words reason; NEVER create.

### Red-on-base verification

- `adopts an existing clip via reconciliation and never creates a duplicate` —
  FAIL on base (base creates a duplicate instead of adopting).
- `fails the segment on ambiguity and never creates` — FAIL on base.
- `does not create when the intent marker cannot be persisted` — FAIL on base.
- `creates fresh when reconciliation finds zero matches` — PASS on base
  (base always creates fresh; this test is a behavior-preservation guard that the
  fix still allows a fresh create, not a red-on-base test).

## #773 — timed-out/cancelled creation ran detached and overwrote the map

`ClipsProvider` took no `AbortSignal`; `helix.ts` `fetch` sent none;
`withTimeout` rejected the outer promise while `work()` kept running;
`ensureClips`/`confirmClips` wrote whole-map snapshots after awaits with no
abort recheck (the download path already rechecked).

**Fix:**
1. Optional `signal?: AbortSignal` threaded through `ClipsProvider`'s
   `createClipFromVod`, `getClipsById`, `getClipDownloads`, and the new
   `listClipsByBroadcaster`, through Helix `request()` → `fetch()` (signal added
   to the fetch init), and through the runtime provider wiring.
2. `ensureClips` passes the step signal into every provider call and rechecks
   `signal.aborted` after each await before mutating/writing; on abort it
   returns without writing (the unknown outcome is left for the #772 marker +
   reconciliation). `confirmClips` mirrors this discipline after `getClipsById`.
3. Stale-snapshot guard: `writeSegmentMap` now merges on write — it re-reads the
   current map and, for any segment whose persisted record has a `clipId` the
   outgoing snapshot lacks, keeps the persisted record. Sanitization
   (URL-in-text scrub) is unchanged. This covers create/confirm/download (they
   share `writeSegmentMap`) and assembly seeding (harmless: seeding only adds
   clip ids).
4. `writeSegmentMap` also gained `missingDirectoryIsBenign: true` on its
   durable write, matching the manifest write (#745). This became necessary
   because the intent-marker write now happens at the START of the create phase,
   so `clips.json` is written while the long-running clips step can still be
   interrupted by a discard. Without it, the pre-existing heartbeat test
   (`tests/highlights-clips.test.ts` → "refreshes the heartbeat during the clips
   phase") failed with an ENOENT chmod during teardown.

### Red-on-base verification

- `forwards the abort to a hanging create and does not create a second clip on
  retry` — FAIL on base.
- `does not regress the on-disk map when a detached create from an aborted pass
  completes late` — FAIL on base.
- `merge-on-write preserves a persisted clipId that a stale snapshot lacks` —
  FAIL on base.

## Tests touched by the corrected behavior (fixtures that masked the bug)

- `tests/highlights-ms6.test.ts` ("refuses a duplicate VOD …"): two sessions had
  events 1 min apart, which the buggy session-relative zero mapped to the SAME
  offset, so the merged shortlist "deduped" them. With the correct VOD mapping
  they are two genuinely distinct moments. The fixture now gives both sessions
  the SAME absolute event so the dedup assertion tests what it names.
- `tests/helix.test.ts` ("keeps absent or wrong-typed clip fields as null"):
  extended for the new `vodOffsetSec`/`title` fields.
- `tests/highlights-clips.test.ts`, `tests/highlights-ms4.test.ts`,
  `tests/highlights-ms5.test.ts`, `tests/highlights-multi-stream.test.ts`:
  the shared `fakeClips` fakes gained `listClipsByBroadcaster` (returning `[]`)
  to satisfy the widened `ClipsProvider` interface.

## New regression tests

`tests/highlights-ap2-clips.test.ts` — 10 tests covering all three blockers.

## Gates (run on the final tree, PATH from the brief)

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, 135 warnings (≤ 136).
- `npm test` — 3,877 / 3,877 passed. Two flakes appeared on intermediate runs
  and passed on re-run: `tests/rvc-runtime.test.ts` (download-progress timeout,
  the standing waiver) and `tests/mcp-chat-recent-route.test.ts` (a 401 token
  timing test, passed 10/10 in isolation and is unrelated to this change).

## Auditor, look closely at

- The reconciliation match predicate (`clipMatchesTile`) and its 60 s clock
  slack: `created_at` granularity and Twitch clock drift. A clip created by the
  SAME tile but more than 60 s "before" the marker (clock skew) would read as
  zero matches and allow a duplicate — accepted per the brief's slack, but worth
  a second look.
- `writeSegmentMap`'s merge-on-write reads the persisted file synchronously at
  write time. Durable writes are queued/coalesced, so a merge read could in
  theory see a not-yet-flushed earlier write; in practice every clips-step write
  is awaited, and the detached-write scenario the guard defends against is
  cross-pass (the retry is fully flushed first).
- The intent-marker write is the FIRST `clips.json` write of the create phase
  now; confirm the `missingDirectoryIsBenign` addition does not mask a real
  write failure (it only resolves ENOENT when the run directory is actually
  gone).

---

# SB1 addendum — the Ember PASS WITH NOTES items (Major 1 + Minors 1–2)

Appended 2026-12-27 (DeepSeek V4 Pro, per `BRIEF-BF1-SB1.md`). Fixes the three
findings inside the #772/#773 perimeter from `AUDIT-BF1-VERDICT.md`; nothing
else was refactored.

## Item 1 (Major) — reconciliation now pages through the broadcaster's clips

`Helix.listClipsByBroadcaster` (`src/main/twitch/helix.ts`) now follows the
Helix pagination cursor (`pagination.cursor` in the response body, sent as the
`after` query param) until a page returns no cursor, with a hard cap of 20
pages (2,000 rows). The existing `broadcasterId` validation and signal
threading are unchanged — the `signal` is passed into every page's `request()`.
`asRecord` is reused to read the cursor; a missing/non-string cursor ends the
loop (never a silent infinite page).

**Red on pre-SB1 tree** (source changes stashed; new tests kept):

- `listClipsByBroadcaster follows the pagination cursor and returns clips from later pages` — FAIL (made 1 request, no `after` follow).
- `listClipsByBroadcaster stops after 20 pages even when the cursor never ends` — FAIL (1 request, not 20).
- `adopts an orphan that arrives on the second page of the broadcaster listing, without creating` — FAIL (`after` sequence `[null]`, orphan on page 2 never read → fresh duplicate).

**Green after the fix:** all three pass (plus the pre-existing 46 in the two
targeted files).

## Item 2 (Minor 2) — abort recheck before every reconcile/stamp-loop mutate+write

- `reconcileClip` rechecks `signal.aborted` after `listClipsByBroadcaster`
  resolves, before the adopt and ambiguity paths mutate and `writeSegmentMap`.
  On abort it returns without writing; the on-disk marker still carries the
  unknown state. (The error path already rechecked; the zero-match path mutates
  nothing and returns `false`, so it needed no write guard.)
- The confirm poll-error and budget-expiry stamp loops, and the download
  poll-error stamp loop, now recheck `signal.aborted` per iteration (before each
  entry's write), stopping the loop when aborted.

**Red on pre-SB1 tree:**

- `does not adopt or write when a reconcile resolves after the step aborted` — FAIL (the orphan was adopted and its `clipId` written despite the aborted step).

**Green after the fix:** passes; the map is untouched (`clipId` absent, still
`failed`, marker intact).

A per-iteration stamp-loop regression is not added: the confirm budget-expiry
loop is unreachable under the test harness's fixed `now()` (the deadline never
advances), and a deterministic mid-loop abort would need to fire off the
durable-write lane, which is queued/coalesced and non-deterministic. The
reconcile test covers the identical mutate-then-write discipline; the stamp-loop
rechecks are the same one-line guard, verified by code review and by the full
suite staying green.

## Item 3 (Minor 1, skew half) — reconciliation clock slack widened to 300 s

`RECONCILE_CLOCK_SLACK_MS` (`src/main/highlights/clips.ts`) went 60_000 →
300_000, matching the HL6 slack. This widens both the `clipMatchesTile`
`created_at` predicate and the `started_at` query bound (`runner.ts`), so a
local clock up to 5 min ahead of Twitch's no longer makes the true orphan fail.
No existing test pinned 60 s (grep-verified); the false-match cost stays bounded
(same VOD moment; two matches fail closed as ambiguous).

**Red on pre-SB1 tree:**

- `adopts an orphan created up to 5 minutes before the marker (clock slack)` — FAIL (the 2-minute-old orphan failed the 60 s predicate and a fresh clip was created).

**Green after the fix:** passes — the orphan is adopted with no create.

## Not touched (per brief)

- `writeSegmentMap`'s merge-on-write (audit Minor 3) — coordinator handles it
  separately.
- Signal-less ffprobe (Nit 1) and the listing-lag half of Minor 1 — accepted
  residuals.

## Gates (final tree, PATH from the brief)

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, 135 warnings (≤ 136).
- `npm test` — 3,882 / 3,882 passed (five new tests over the 3,877 baseline;
  no flakes this run).

---

# SB2 addendum — close the merge-on-write read-timing residue (audit Minor 3) via the lane transform

Appended 2026-12-27 (DeepSeek V4 Pro, per `BRIEF-BF1-SB2.md`). Fixes the last
item of `AUDIT-BF1-VERDICT.md` (Minor 3); nothing else was refactored.

## The change

`writeSegmentMap` (`src/main/highlights/clips.ts`) no longer reads `clips.json`
synchronously at call time. It now enqueues a TRANSFORM job
(`enqueueDurableTransform`) whose transform receives the lane-current bytes at
execution time — every earlier job for the file has landed by then — and returns
the merged, sanitized bytes:

- `readSegmentMap` was split: `parseSegmentMapFromText` (the strict/lenient
  parse, tolerant of null/corrupt exactly as before) and
  `parseSegmentMapFromBuffer` (null → empty map). `readSegmentMap` is unchanged
  for its callers.
- The merge (`mergePersistedClipIds`) now runs against the lane-current map,
  pure over two maps:
  - overlap: a segment whose current record has a `clipId` the outgoing
    snapshot lacks keeps the current record (the existing rule);
  - omission: a segment present in the current map but absent from the
    outgoing snapshot is preserved when it carries a `clipId` (a stale snapshot
    must not drop a durable clip id by omission); a current-map segment without
    a `clipId` keeps today's whole-snapshot semantics.
- The reason sanitization (URL-in-text scrub) is unchanged, applied to the
  merged result inside the transform.
- `missingDirectoryIsBenign: true` is kept on the job; `writeSegmentMap` keeps
  its signature and returns the transform's promise (resolves only after the
  merged bytes land).

## New regression test

`does not regress a fresh clipId that is still in the write lane` (in
`tests/highlights-ap2-clips.test.ts`) drives the REAL lane: `setDurablePerformer`
parks the fresh clipId write in flight (its rename has not landed), then a stale
`writeSegmentMap` snapshot lacking the clipId is enqueued behind it, then the
gate is released and the lane flushed.

- **Red on the pre-SB2 tree** (source change stashed; new test kept): FAIL —
  the stale merge read the pre-fresh file at call time, and the stale payload
  landed after the fresh job, leaving `{ state: "pending" }` (clipId dropped).
- **Green after the fix:** PASS — the transform reads the lane-current bytes
  (clipId present) and preserves `clip-fresh`.

The existing merge regression
(`merge-on-write preserves a persisted clipId that a stale snapshot lacks`)
stays green.

## Gates (final tree, PATH from the brief)

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, 135 warnings (≤ 136).
- `npm test` — 3,906 / 3,906 passed (exactly one new regression test added by
  SB2; the rest of the growth over the SB1 run's 3,882 is the rebase onto new
  main — #775 and its companions. No flakes this run).
