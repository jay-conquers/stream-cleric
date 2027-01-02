# AUDIT-BF1-REAUDIT — scoped Ember re-verification of the BF1 send-backs (SB1 + SB2)

Scope: SB1 `13920bb` (diffed against parent `c1141c5`) and SB2 `54c1fc9`
(diffed against `13920bb`), on branch `fix/ap2-clips` rebased onto current
main (`33ca292`, which carries BF2's `enqueueDurableTransform` lane API).
Review only — no source or test file modified. Builder evidence in
`NOTES-BF1.md` SB1/SB2 addenda spot-checked against the diffs; red-on-pre-fix
results are as recorded there (not re-run, to keep the tree untouched).
Targeted tests run by me: `npx vitest run tests/highlights-ap2-clips.test.ts
tests/helix.test.ts` — 47 passed. Full suite not run, per brief.

## Headline verdict: PASS WITH NOTES (scoped to the send-backs)

0 Blocker / 0 Major / 0 Minor / 1 Nit in the SB1/SB2 diffs. Both send-backs
implement their prescribed fixes correctly; the one Nit and the accepted
residuals below do not block. Original findings:

- **Major 1 — CLOSED:** `listClipsByBroadcaster` follows the cursor to
  exhaustion up to the prescribed 20-page cap (`helix.ts:645-657`), with the
  signal on every page request; residual risk only beyond 2,000 rows (cap is
  coordinator-prescribed) — see Q1.
- **Minor 1 — still open in part:** the skew half is CLOSED by the 300 s slack
  (`clips.ts:216`, predicate `clips.ts:231`, query bound `runner.ts:1575`);
  the listing-lag half (immediate retry before the orphan is list-visible →
  zero matches → duplicate) and skew >300 s remain, unchanged and explicitly
  accepted as out of SB1 scope (`BRIEF-BF1-SB1.md:60-61`).
- **Minor 2 — CLOSED:** reconcile success paths recheck before mutating
  (`runner.ts:1589`); all three stamp loops recheck per iteration
  (`runner.ts:1640, 1672, 1718`) — see Q2.
- **Minor 3 — CLOSED:** the merge now runs inside the lane against
  lane-current bytes (`clips.ts:431-450`), and clipId-bearing segments absent
  from the outgoing snapshot are preserved (`clips.ts:474-479`) — see Q4.

## Findings

### Nit 1 — Pagination rows are not deduped; a repeated/shifted page can manufacture a false ambiguity

`src/main/twitch/helix.ts:654` appends each page's rows unconditionally, and
`src/main/highlights/runner.ts:1590-1600` counts matches by row, not by clip
id. Scenario: the listing pages while the broadcaster/chat creates new clips,
and Helix's cursor repeats a row across pages (or returns the same cursor
twice — the loop then re-fetches the same page until the 20-page cap). The
matching orphan is appended twice, `matches.length` is 2, and reconcile takes
the ambiguity path (`runner.ts:1600-1604`): the segment fails, the marker is
kept, and no duplicate is created — fail-closed, and the next ensure recovers
once the listing is stable, unless the cursor repeats persistently. Harm is a
transient/sticky segment failure, not a duplicate clip, hence Nit. Deduping by
clip id in the listing loop (or in the match count) would close it.

### Accepted residuals (carried over, not findings against the SBs)

- >2,000 rows in the unbounded `started_at` window: an orphan beyond the cap
  is missed → zero matches → duplicate create (Major 1 reduced 20×, not
  eliminated; the cap is the brief's prescription).
- Listing lag on immediate retry, and local-clock skew >300 s ahead (Minor 1
  halves retained by the prescribed parameters).
- Nit 1 from the first verdict (signal-less ffprobe) — untouched, out of scope.

## Answers

### Q1 — Pagination termination, signal, and missed orphans short of the cap

The loop (`helix.ts:645-657`) terminates in every shape: missing/empty/
non-string cursor → `str(...)` yields `""` → `|| undefined` → break (656);
cursor repeats → the page counter still advances, fetching the same page
repeatedly until the 20-page cap (see Nit 1 for the duplicate-row side
effect); empty pages → an empty page *with* a cursor continues to the next
page, an empty page without one breaks with what has accumulated; cap → hard
stop at 20 pages regardless of cursor. The signal reaches every page: it is
passed at `helix.ts:652` each iteration, forwarded through `request()` to
`fetch()` init (`helix.ts:815`), including the 401-retry recursion
(`helix.ts:788`). An abort between pages makes the next fetch reject, and
reconcile's catch aborts cleanly (`runner.ts:1578`); an abort after the last
page resolves is caught by the new recheck (`runner.ts:1589`). Short of the
2,000-row cap, the only missed-orphan paths are the accepted/contract ones:
Nit 1's duplicate-row ambiguity (fail-closed, not a zero-match miss), a
malformed orphan row filtered by `parseHelixClip`/predicate (fail-closed
predicate behavior from the first audit), and reliance on Helix's contract
that absent cursor means no more pages. The page-2 adoption and 20-page-cap
tests (`tests/helix.test.ts:968,1005`; `tests/highlights-ap2-clips.test.ts:232`)
cover the prescribed shapes and pass.

### Q2 — Abort rechecks: reconcile outcomes and stamp loops

Yes, with the standard cooperative caveat below. `reconcileClip`: the error
path already rechecked (`runner.ts:1578`); the success path now rechecks
before filtering/mutating (`runner.ts:1589`), covering both adopt (1591-1598)
and ambiguity (1600-1604). All three abort returns are `false`, and the caller
rechecks before interpreting `false` as zero-match (`runner.ts:1504`), so an
aborted reconcile can never clear the marker (`1507`) or fall through to
create. Check→mutate→enqueue is synchronous in each branch, so no abort can
interleave inside it. Stamp loops: the confirm poll-error, confirm
budget-expiry, and download poll-error loops now break per iteration before
mutating (`runner.ts:1640, 1672, 1718`, under their entry guards); an abort
during one iteration's write stops all remaining stamps. Caveat (unchanged
semantics, not a regression): a write *decided and enqueued* before the abort
still lands afterwards — the lane has no cancellation — but no new
mutate/write decision is taken after the abort. Regression check: SB1 touched
only the reconcile recheck and the three stamp loops in the runner; SB2
touches only `writeSegmentMap` (intent-marker await still resolves only after
bytes land, and a transform failure rejects into the same no-create catch,
`runner.ts:1514-1520`). Create/confirm/download main paths verified unchanged
in behavior (post-create recheck `1534`, confirm `1650/1654/1663`, download
`1729/1765/1773`, and the permanent-download branch still relies on
`downloadClipUrl`'s abort-first classification, `clips.ts:651-652`). One
pre-existing, unchanged exception outside Minor 2's sites: the reset write at
`runner.ts:1446` has no recheck after `resolveClipEditor` (`runner.ts:1400`)
— present before the SBs, not worsened by them, and its demotions are
idempotent with clipIds protected by the merge; noted, not counted.

### Q3 — 300 s slack and false-adoption risk

No material new risk beyond what the first verdict assessed for 60 s. The
widening adds only the `[-300 s, -60 s)` slice to a predicate that already had
no upper bound (`clips.ts:231`: `createdMs >= attemptedAtMs - slack`), so the
dominant look-alike window (any time after the marker until the retry listing)
is unchanged. A match still requires same VOD + exact `vod_offset` + duration
within tolerance + fetch by the `started_at` bound (`runner.ts:1575`, same
constant). A pre-existing look-alike in the new slice is adopted only when our
create never landed, and it is the same VOD moment; the download phase
re-validates probed duration/orientation before stamping `ready`
(`runner.ts:1786-1797`), so wrong media cannot silently pass — worst case is a
differing public title on an already-existing clip, and no new public clip is
created. If our create *did* land and a look-alike also matches, both match →
ambiguity fail-closed (`runner.ts:1600-1604`, marker kept) — the only new
scenario versus 60 s is that this sticky failure can now be triggered by a
look-alike created up to 5 minutes before the marker; that is the safe
direction (segment fails, never duplicates) and matches the brief's stated
bound. The 2-minute-skew adoption test (`tests/highlights-ap2-clips.test.ts:293`)
passes.

### Q4 — Lane transform, omission rule, sanitization, benign-missing-directory

The timing hole is closed for every production ordering. `writeSegmentMap`
now enqueues a transform (`clips.ts:432-449`); the lane is serial per file, so
at execution every earlier job has landed and `readCurrentBytes`
(`durable-write.ts:238,254-261`) sees lane-current bytes. Transforms are never
coalesced or superseded (`durable-write.ts:171`), and the BF2 F3 guards close
both plain↔transform coalescing directions: a plain write will not coalesce
into a queued transform tail (`durable-write.ts:136`, `!tail.transform`) and
an in-flight plain write will not supersede into a queued transform
(`durable-write.ts:244`, `!newer.transform`) — so a fresher plain write lands
first and the stale transform then merges over it, and vice versa. The real-lane
regression (`tests/highlights-ap2-clips.test.ts:487`, parked performer, stale
snapshot enqueued behind the in-flight fresh write) proves the exact Minor 3
mechanism and passes; the pre-existing merge regression (479) stays green.
Two unchanged semantics worth stating: when both records carry (different)
clipIds the outgoing record still wins (the pre-existing overlap rule,
`clips.ts:469`) — SB2 guarantees a clipId is not *lost*, it does not arbitrate
two different clipIds; and a hypothetical future *plain* writer for
`clips.json` enqueued after a transform would still overwrite with its
call-time bytes (FIFO last-writer-wins) — no such writer exists today (grep:
`writeSegmentMap` is the only production writer of `clips.json`, and it is now
always a transform). Contract note, not a finding: the transform reads the
caller's `map` object at execution time rather than a call-time snapshot;
every current caller awaits the write before its next mutation (all
`runner.ts`/`assembly.ts` sites), so no production window exists today.

The omission rule breaks no legitimate whole-map replacement, because there is
none: every caller starts from `readSegmentMap` and writes the whole map back
— the runner resets mutate records in place (`runner.ts:1408,1426-1446`, no
segment deletion anywhere in `src/`), and assembly seeding reads fresh, adds
clipId-carrying records, and writes (`assembly.ts:100-104`; seeded records
always carry a `clipId`, `assembly.ts:72-77,92`, so the overlap rule can never
replace a seed with a persisted record; multiple entries seed sequentially,
`service.ts:780-782`). A clipId-bearing segment preserved by omission is
therefore only ever a concurrently-persisted fresher record or a stale segment
from an earlier pick set — both preserved by design already (stale segments
remain in the file by intent, `runner.ts:1463-1464`). Non-clipId segments
absent from the snapshot keep whole-snapshot semantics and can still be
dropped by a stale write, which is harmless: no clipId exists to lose, tile
planning recreates the pending record, and the owning pass's next write
re-persists it. Sanitization is preserved verbatim inside the transform over
the merged result (`clips.ts:437-446`, `redactText` on every `reason`, including
preserved persisted records). `missingDirectoryIsBenign: true` is kept on the
job (`clips.ts:448` → stored at `durable-write.ts:171`; resolved only via the
shared pump catch `durable-write.ts:210-215` when the directory is actually
gone) — transforms never coalesce, so no stricter-verdict merging is needed,
and the first verdict's intent-marker masking analysis still holds. The parse
helpers (`clips.ts:383-416`) are a faithful factoring: null/corrupt/missing all
read as an empty map exactly as `readSegmentMap` did.

### Q5 — Rebase / perimeter spot-check

Clean. `git diff origin/main..HEAD --stat` shows the same 13 files as the
first verdict's scope plus bookkeeping (`NOTES-BF1.md`, `collab/WIP.md`):
`helix.ts`, `clips.ts`, `runner.ts`, `runtime.ts`, the new
`highlights-ap2-clips.test.ts`, and the five fixture test files. Merge-base is
exactly `origin/main` (`33ca292`); the branch is three linear commits
(`c1141c5` → `13920bb` → `54c1fc9`). No BF2 file (`upload.ts`, `service.ts`,
`review.ts`, `durable-write.ts`) appears in the branch diff — SB2 consumes
BF2's lane API from the base without modifying it. Hunk headers vs
`origin/main` stay inside the audited areas (runner: imports,
`mappedSessionSignals` at `runner.ts:867`, create/reconcile/confirm/download;
runtime: signal forwarding + listing wiring at `runtime.ts:230-233` only).
Spot-checked first-verdict invariants still hold: sole `createClipFromVod`
call site (`runner.ts:1524`, grep-verified), marker persisted before create
(`runner.ts:1512-1521`), `sourceStartMsOf` untouched (`source.ts` absent from
the diff), VOD-zero mapping intact.

## Verification

- Diffs read in full: `c1141c5..13920bb`, `13920bb..54c1fc9`,
  `origin/main..HEAD` (stat + hunk headers + runtime/file spot-checks).
- Targeted tests run by me on this tree: `tests/highlights-ap2-clips.test.ts`
  + `tests/helix.test.ts` — 47 passed (includes SB1 page-2/20-page-cap/
  reconcile-abort/300 s tests and SB2 real-lane timing test).
- Red-on-pre-fix evidence taken from `NOTES-BF1.md` SB1/SB2 addenda and
  cross-checked against test logic; full gates left to the coordinator.
