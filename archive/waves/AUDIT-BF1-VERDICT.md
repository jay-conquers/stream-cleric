# AUDIT-BF1-VERDICT — Ember review of the clip-pull blocker fixes (#771, #772, #773)

Scope: branch `fix/ap2-clips`, diff `686f915..47cfc08` (`src/main/highlights/clips.ts`,
`src/main/highlights/runner.ts`, `src/main/twitch/helix.ts`, `src/main/runtime.ts`, the new
`tests/highlights-ap2-clips.test.ts`, and the fixture updates in five existing test files),
against `NOTES-BF1.md` and the briefs. Review only — no source or test file modified.
Full gates not run (coordinator's job, per brief); two targeted test files run by me, noted below.

## Headline verdict: PASS WITH NOTES

0 Blocker / 1 Major / 3 Minor / 1 Nit. All three blocker fixes are implemented as
specified and the core invariants hold. The Major and Minors are residual duplicate-clip
and post-abort-write windows around the edges of the fix, not failures of its main paths.

## Findings

### Major 1 — Reconciliation reads only the first page of the broadcaster's clips

`src/main/twitch/helix.ts:636-647` (`listClipsByBroadcaster`) requests `first=100` once and
never follows the pagination cursor; `src/main/highlights/runner.ts:1573-1576` queries an
unbounded-above window (`started_at = marker − 60 s`, no `ended_at`).

Scenario: a create crashes at T; the user retries days later (marker window is days wide) on
a busy channel where >100 clips were created since T−60 s. If the orphan clip is not among
the first 100 rows returned, `reconcileClip` sees zero matches, clears the marker, and
creates a fresh clip — a duplicate public clip, exactly what #772 exists to prevent. Nothing
in the code (or in the Helix contract it relies on) guarantees the orphan is on page one;
row ordering is neither requested nor inspected. For the common retry-within-minutes case
on a small channel this will not bite; the failure needs a wide window or a very busy channel.

### Minor 1 — False-negative windows remain in the match predicate (spec-mandated parameters)

`src/main/highlights/clips.ts:219-227` (`clipMatchesTile`) and `runner.ts:1574-1576`.

Two concrete scenarios, both ending in zero matches → fresh create → duplicate:

- **Clock skew > 60 s.** The marker is local `now()`; `created_at` is Twitch's clock. If the
  local clock is more than 60 s *ahead* of Twitch's, the true orphan's `created_at` is
  before `marker − RECONCILE_CLOCK_SLACK_MS` and fails the predicate (and the `started_at`
  query bound) despite matching VOD/offset/duration.
- **Listing lag on immediate retry.** Cancel a create, retry seconds later: the clip was
  created (202) but may still be processing/not yet surfaced by the broadcaster list
  endpoint — the confirm path's own 120 s budget (`CLIPS_CONFIRM_BUDGET_MS`) exists because
  processing routinely outlives a few seconds. Zero matches → duplicate create.

The brief prescribes exactly these parameters (60 s slack; zero → create fresh), so this is
a noted residual of the spec, not an implementation deviation. Builder flagged the skew
half in `NOTES-BF1.md:151-155`.

### Minor 2 — Post-abort map writes remain in reconcile and in the confirm/download stamp loops

#773's discipline ("recheck `signal.aborted` after each await before mutating or writing")
is not yet universal:

- `src/main/highlights/runner.ts:1586-1601` — after `listClipsByBroadcaster` resolves,
  reconcile computes matches, mutates the record, and `await writeSegmentMap(...)` on all
  three outcomes (adopt / ambiguity-fail; the error path at 1578 does recheck) with no abort
  recheck. A provider that resolves despite the abort (response raced the abort) gets its
  mutation persisted by a step that has already ended. If the run was discarded meanwhile,
  that write also recreates the deleted run directory (`writeAtomically` mkdirs; unlike
  `job-store.write` at `job-store.ts:344`, `writeSegmentMap` has no tombstone check).
- `runner.ts:1633-1639`, `1663-1669`, `1707-1713` — the poll-error and budget-expiry stamp
  loops guard on `!signal.aborted` once at entry, then mutate + write per entry with no
  per-iteration recheck. An abort landing during the first stamp write still stamps (and
  writes) the remaining segments.

Practical harm is bounded: adopted clipIds are correct, ambiguity keeps the marker for the
next reconcile, and `failed`-with-clipId records re-confirm on retry (confirm filter at
`runner.ts:1614-1618` only excludes `confirmed`). No new clip can be created by these
writes. But a detached continuation *can* still mutate records and write the map after the
step signal aborts, which is the class #773 set out to close.

### Minor 3 — Merge-on-write can miss a not-yet-flushed clipId, and drops segments absent from the outgoing snapshot

`src/main/highlights/clips.ts:429-441` reads the persisted file synchronously at
`writeSegmentMap` call time, but the actual write lands asynchronously through the durable
lane (`src/shared/durable-write.ts:127-141,199-209`), where jobs queue FIFO and coalesce.

Scenario: the retry pass has enqueued its clipId write (rename not yet landed) when a
detached write from the aborted pass calls `writeSegmentMap`. The merge read sees the
pre-retry file (no clipId), enqueues its older snapshot behind the retry's job, and that
job executes after the retry's rename — regressing the on-disk map. It self-heals if the
retry performs any later write (confirm/download writes re-persist from its in-memory map,
`runner.ts:1652,1795`), so the residue needs the retry to abort or crash in the window
before its next write; worst case the regressed snapshot is also markerless (the pre-create
reset write at `runner.ts:1446`) and the next ensure creates a duplicate. The builder
disclosed the read-timing half of this (`NOTES-BF1.md:156-160`); the FIFO/coalesce ordering
above is the concrete mechanism.

Related: merge iterates only segments present in the outgoing snapshot (`clips.ts:433`).
A segment that exists on disk but not in a stale snapshot (e.g. freshly seeded by assembly
during a detached pass) is dropped by the stale write rather than preserved. Unreachable in
the intended sequential assembly flow (seeding completes before the clips step), hence Minor.

### Nit 1 — The download-phase probe takes no abort signal

`src/main/highlights/runner.ts:1762` calls `this.media.probe(destFile)` with no signal, and
`MediaRunner.probe` (`src/main/highlights/media.ts:124-135`) spawns ffprobe (and, on first
use, may download ffmpeg via `ensureTools`) with no cancellation. An abort during the probe
leaves that subprocess running detached to completion. No record or map mutation can result
— `runner.ts:1763` rechecks `signal.aborted` immediately after — so this is wasted
work, not corruption.

## Named questions

### 1. Reconciliation predicate — sound within the brief's spec; two residual false-negative windows

`clipMatchesTile` (`clips.ts:219-227`) implements the specified match exactly: same
`video_id`, exact `vod_offset` equality, `durationWithinTolerance`, `created_at ≥ marker −
60_000`, fail-closed on missing/unparseable fields. Exact-offset equality is safe here
because the create path sends `Math.round(tile.vodOffsetSec)` (`helix.ts:601`) and
`planTiles` already rounds (`clips.ts:182`), so Twitch stores/returns the same integer;
the ≤0.5 s rounding gap on duration is absorbed by the tolerance floor of 2 s.

False negatives (true orphan not matched → duplicate): Major 1 (first-page-only listing
over an unbounded window) and Minor 1 (clock skew > 60 s; listing lag on immediate retry).

False positives (wrong clip adopted): bounded and mostly benign. A pre-existing clip at the
same VOD offset with a within-tolerance duration created inside the 60 s slack window can
match when our create never landed — but it is then the same VOD moment, and the download
phase re-validates the probed duration against the tile (`runner.ts:1783-1788`) before
marking `ready`, so wrong *media* cannot silently pass. If our create did land *and* such
a look-alike exists, both match → ambiguity → segment fails, never creates (safe, though
sticky: every later ensure re-lists both and re-fails until the duplicate is removed on
Twitch's side). One non-issue checked: the silent `[]` for a non-numeric broadcasterId
(`helix.ts:638`) cannot disguise a config error as "zero matches" in the runner flow,
because `resolveClipEditor` requires the Twitch token user id to equal `broadcasterId`
first (`clips.ts:461-467`).

### 2. Merge-on-write — no deliberate clipId-removing reset is defeated

Every `writeSegmentMap` caller in `src/` (grep-verified; the only writer of `clips.json`):

- `runner.ts:1446` — reset persist in `clipsForSource`. Both reset shapes are merge-safe:
  ready-without-clipId → `failed` (`1427-1433`, persisted record also has no clipId, merge
  no-ops); ready-with-clipId-but-missing-file → `confirmed` *keeps* the clipId
  (`1434-1439`, outgoing has clipId, merge condition at `clips.ts:435` doesn't fire).
- `runner.ts:1514` (intent marker), `1546` (post-create), `1583/1593/1599` (reconcile),
  `1637/1652/1667` (confirm), `1711-1795` (download) — all write the live map read at
  `clipsForSource` start; no in-pass flow deletes a `clipId` (grep: no `delete …clipId`
  anywhere), and download/confirm only touch records that already carry one
  (`runner.ts:1617,1686`). A clipId-less outgoing record here means stale/concurrent, which
  is precisely the guarded case.
- `src/main/highlights/assembly.ts:104` (`seedSourceFromPool`) — reads the map fresh, then
  overwrites segments with seeded records that *carry* clipIds, so merge never interferes
  and a deliberate seed replacement stands. Pool paths (`pool.ts`, `saveRunToPool`,
  `makePoolEntrySelfContained`) never call `writeSegmentMap`.

Caveats are Minor 3 (queued-write read timing; segments absent from the snapshot).

### 3. `missingDirectoryIsBenign` on `writeSegmentMap` — scoped like #745; does not mask real failures

`clips.ts:420` passes the flag into the same `enqueueDurableWrite` machinery as the #745
manifest fix. It resolves only when the error is ENOENT *and* the target's directory is
actually gone (`durable-write.ts:177,211-215`); every other failure (EACCES, ENOSPC, EPERM,
ENOENT with the directory present) still rejects, and coalescing keeps the stricter verdict
when jobs merge (`durable-write.ts:132,203`). `writeAtomically` also recreates a missing
directory via mkdir, so the benign path triggers only in the delete-mid-write race — the
#745 shape.

The one place masking would matter is the intent-marker write (`runner.ts:1514`), where a
false success would let a create proceed unrecorded. That cannot happen through this flag:
a benign resolve requires the run directory to have been deleted mid-write, and the only
deletion path (`service.ts:380-389`) cancels the running step first (aborting the signal),
after which the recheck at `runner.ts:1521` returns before any create. (Per-source timeout
aborts the same way.) Targeted check run by me: the pre-existing heartbeat test that
motivated the flag passes (`tests/highlights-clips.test.ts -t heartbeat`, 1 passed).

### 4. Marker discipline — no remaining unmarked or double-create path

`grep` for `createClipFromVod` across `src/`: exactly one production call site
(`runner.ts:1524`), one forwarder (`runtime.ts:230`), one definition (`helix.ts:577`).
That call site is unreachable without the marker persisted first: clipId-bearing and
reset-failed records skip at `runner.ts:1497`; a marker-bearing record reconciles first
and only a zero-match result (marker cleared in memory, `1507`) falls through to set a
*fresh* marker and await its persist (`1512-1514`) — persist failure fails the segment
without creating (`1515-1519`), and abort is rechecked after the write (`1521`) and after
the create (`1534`, catch `1540`). Unresolved-marker outcomes never create: adopt and
ambiguity return `resolved=true` (`1505`), reconcile errors fail closed with the marker
kept (`1578-1584`). Corner cases hold: a hand-corrupted record with both `clipId` and
marker takes the clipId branch and never creates; if the intent-persist failure's
in-memory marker is later flushed by another tile's write, the next ensure simply
reconciles (zero → fresh create), which is safe because no create happened. Marker
round-trips through `parseSegment` (`clips.ts:450`), and the new regression
`does not create when the intent marker cannot be persisted` passes in my targeted run.

### 5. #771 completeness — complete for new runs; `sourceStartMsOf` leftovers are the deliberate ones

`mappedSessionSignals` (`runner.ts:867-877`) is the only twitch-vod signal mapper (sole
caller: `buildSourceCandidates`, `runner.ts:803-804`) and now maps with zero =
`vodCreatedAtMs`, dropping out-of-window events and slicing buckets to the VOD length.
Downstream consumers are all on the VOD timeline and now consistent: muted-segment checks
(`clips.ts:240-267`, consumed at `service.ts:1485,2534` against Helix VOD offsets), tile
geometry/`planTiles` (`clips.ts:156-203`), tile transcripts (`transcribeClips` offsets by
`vodOffsetSec − durationSec`, `runner.ts:1820`), pool/proposal excerpts (consume picks +
transcripts only), and render inputs (`planPickMedia` over `vodDurationSec`,
`runner.ts:1004,1025`). No other session-relative-seconds consumer for a twitch-vod source
exists; remaining `sessionStartedAtMs` uses are identity keys (signal lookup, pool pins,
`updateRunId`), not timeline seconds.

`sourceStartMsOf` (`source.ts:33-35`, unchanged) remaining uses, all verified deliberate:
file-run signal reads (`runner.ts:703` — only reached when the source is a file, twitch
early-returns at `691-696`; and `805`, the file branch) and HL6 VOD identification
(`service.ts:1952,2069`, absolute-time interval matching). One use the builder didn't name:
`service.ts:612` (`orderSelectionByStreamDate`) orders sources by absolute start ms —
stream-date ordering, not VOD-offset consumption; harmless.

Noted boundary (explicit scope decision in the brief, `BRIEF-BF1.md:133-135`, so not a
finding): persisted runs created by the old code keep session-relative picks and are not
migrated; resuming one post-fix still cuts clips at the old wrong moments.

### 6. Abort coverage — create/confirm/download hold for cooperative providers; reconcile and stamp loops are the exceptions

Signal threading is complete: interface (`clips.ts:51-68`) → runtime wiring
(`runtime.ts:230-233`) → Helix methods → `request()` → `fetch()` init
(`helix.ts:597-604,624,644,668,764-805`, 401-retry forwards the signal too). In the runner:
create passes the signal (`runner.ts:1531`) and rechecks before recording (`1534`) and in
the catch (`1540`), leaving unknown outcomes to the marker; confirm passes it (`1628`) and
rechecks at `1644/1648/1657`; download passes it to `getClipDownloads` (`1702`) and to
`downloadClipUrl` (`1736`), which itself races abort/deadline and rechecks before rename
(`clips.ts:487-619`), with further rechecks after transfer and after probe
(`runner.ts:1755,1763,1764`) — a detached download continuation cannot stamp `ready`.
Per-source timeout aborts the same child controller whose signal is threaded through
(`runner.ts:1346,1843-44`), so `withTimeout`'s reject-first no longer leaves a
signal-less detached create.

Residual detached mutations: Minor 2 (reconcile success paths; confirm/download
error/budget stamp loops) and Nit 1 (signal-less probe). Two bounded non-issues: Helix
`getToken()`/`refresh()`/`response.text()` aren't signal-bound (`helix.ts:772,775,778`),
but they only delay a return into runner code that rechecks before mutating; and
`transcribeClips` has no abort check before its loop (`runner.ts:1454`) but every media/
whisper call inside receives the (aborted) signal and fails fast into the existing degrade
path (`1455-1461`) — file side effects only, no record writes.

## Verified as holding

- Marker persisted and awaited before the sole create call site; persist failure blocks the create (`runner.ts:1512-1521`).
- Reconcile branches match spec: exactly one → adopt, zero → fresh create with a new marker, many → fail, never create (`runner.ts:1587-1602`).
- Abort rechecks guard create mutation/write on both success and throw paths (`runner.ts:1534,1540`).
- Signal forwarded end-to-end (provider → Helix → `fetch`), including the 401 retry (`helix.ts:776`).
- Merge-on-write preserves a persisted clipId over a clipId-less snapshot in the sequential case (`clips.ts:429-441`; regression test passes).
- Neither `performClipsStep` reset flow (ready-no-clipId, ready-missing-file) is defeated by the merge (`runner.ts:1427-1439`).
- Zero-match reconcile-then-create still works (behavior-preservation test passes).
- `mappedSessionSignals` zero is `vodCreatedAtMs` with out-of-window signals dropped; file-run path unchanged (`runner.ts:867-877,805`).
- `sourceStartMsOf` definition unchanged; remaining uses are file runs, HL6 identification, and absolute-time ordering.
- `missingDirectoryIsBenign` resolves only on ENOENT with the directory actually gone (`durable-write.ts:211-215`).
- No other `createClipFromVod` callers and no other `clips.json` writers exist in `src/` (grep).
- Targeted tests run by me on this tree: `tests/highlights-ap2-clips.test.ts` 10/10 passed; `tests/highlights-clips.test.ts -t heartbeat` 1 passed. Full gates left to the coordinator per brief.
