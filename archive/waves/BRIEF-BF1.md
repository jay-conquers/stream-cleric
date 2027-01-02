# Brief BF1 — Adversarial Pass 2 Blockers: clip-pull #771, #772, #773

Repo: stream-cleric, branch `fix/ap2-clips` (already checked out in this worktree).
Read first: `collab/CONTEXT.md`, and GitHub issues #771, #772, #773 (full evidence
with file/line references — the issue text is the spec of what is broken).

You are fixing three Blockers in the Twitch clip-pull path. All three are about
the same theme: clip creation must be timeline-correct, durable, and
cancellable, because Twitch clips are public and cannot be deleted via Helix.
A duplicate or wrong-moment clip is a permanent public artifact.

## #771 — Candidates are session-relative but consumed as VOD offsets

`src/main/highlights/runner.ts` `mappedSessionSignals` maps session signals
with the SESSION start as the timeline zero (`sourceStartMsOf` returns
`sessionStartedAtMs` for a twitch-vod source). Everything downstream — shortlist
candidates, picks, `planTiles`, muted-segment checks, tile geometry — treats
those seconds as VOD-timeline seconds (zero = `vodCreatedAtMs`). Whenever the
session start differs from the VOD start (record-before-live, mid-stream
restart), every clip is cut at the wrong moment.

Fix: map the session signals onto the VOD timeline. In `mappedSessionSignals`,
the mapping zero must be the source's `vodCreatedAtMs`, so candidates come out
in true VOD seconds, consistent with tiles, muted segments, and tile
transcripts (`transcribeClips` already maps onto the VOD timeline). Correct the
method's doc comment (it currently states the buggy behavior as the design).
Signals outside the VOD window must not produce candidates outside
`[0, vodDurationSec]`: verify how `buildShortlist` treats events with negative
or over-duration `atSec` and buckets sliced from the new zero
(`sliceSignalBuckets` with a zero AFTER the signals' own start, and with a zero
BEFORE it — the session may start up to 30 min before the VOD, or after it);
clamp/drop in the mapper if the shortlist does not already. Do NOT change
`sourceStartMsOf` itself — other consumers (e.g. HL6 VOD identification) use
the session start deliberately.

Regression tests (must FAIL on the base commit and PASS with your fix — verify
both directions and record it in your notes):
- A session that starts ~10 minutes BEFORE the VOD start (record-before-live):
  a signal at a known absolute time yields a candidate at the true VOD offset.
- A restart session that starts ~20 minutes AFTER the VOD start: same check.
- Existing fixtures equate session start and VOD start, which is why this was
  masked — your tests must not. Look at `tests/highlights-clip-session.test.ts`
  and `tests/highlights-sessions.test.ts` for the harness shape.

## #772 — A clip is created on Twitch before its id is durable

`runner.ts` `ensureClips` awaits `createClipFromVod`, sets `record.clipId` in
memory, and only then awaits `writeSegmentMap` (outside the try/catch). A crash
or write failure in that window loses the id; the retry creates the clip again.
`helix.ts` `createClipFromVod` can also throw AFTER the clip exists (202 with
no parseable id). `readSegmentMap` fails open to an empty map.

Fix — durable intent + reconciliation, in this order:
1. `SegmentRecord` gains a persisted marker that a creation was attempted for
   the segment (e.g. `createAttemptedAtMs`). `parseSegment` in `clips.ts` must
   round-trip it. A segment carrying the marker but no `clipId` is in an
   UNKNOWN state: the clip may or may not exist on Twitch.
2. In `ensureClips`, BEFORE calling `createClipFromVod` for a tile, set the
   marker and persist the map, awaiting the write. If that persist fails, do
   NOT create — fail the segment for this ensure with an honest reason.
   (Creating without durable intent reopens the hole.)
3. After a successful create, set `clipId`/`state: "created"` and persist,
   awaiting the write, before moving on (this is the existing shape — keep it,
   now backed by the intent marker).
4. Reconciliation: before creating for any segment that has the marker but no
   `clipId` (including one stamped `failed` by the no-id throw), ask the
   provider for the broadcaster's clips and try to adopt the orphan instead of
   creating a duplicate:
   - Add a provider method to `ClipsProvider` (e.g. `listClipsByBroadcaster`)
     backed by Helix `GET /clips?broadcaster_id=…&started_at=…` (Helix Get
     Clips supports `broadcaster_id`, `started_at`, `ended_at`). The Helix
     clip row already parses the fields you need (check `HelixClip`:
     video_id / vod_offset / duration / created_at / title — extend the
     parser if a field is missing).
   - A candidate matches a tile when: `video_id === source.vodId`,
     `vod_offset === tile.vodOffsetSec`, duration within the existing
     `durationWithinTolerance`, and `created_at` at or after the attempt
     marker (allow a small clock slack, e.g. 60 s before the marker).
   - Exactly one match → adopt its id (`state: "created"`, persist). Zero
     matches → the create never landed; clear the marker and create fresh.
     More than one → fail the segment with a plain-words reason; NEVER guess
     and NEVER create another.
   - Reconciliation is per-ensure: it runs when an unknown-state segment is
     encountered, before any create for that segment.

Regression tests (red on base, green after):
- Create succeeds but the map write after it fails (or the in-memory map is
  discarded and re-read from disk): the next ensure adopts the existing clip
  via reconciliation and the provider's create is called exactly once overall.
- Reconciliation finds zero matches → a fresh create is allowed.
- Reconciliation finds two matches → segment fails, no create call.
- The intent persist failing → no create call at all.

## #773 — Timed-out/cancelled clip creation runs detached and overwrites the map

`ClipsProvider` takes no `AbortSignal`; `helix.ts` `fetch` sends none;
`runner.ts` `withTimeout` rejects the outer promise on timeout/abort while the
step's `work()` keeps running; `ensureClips`/`confirmClips` then write
whole-map snapshots after awaits with no abort recheck (the download path
already rechecks — mirror its discipline).

Fix:
1. Thread an optional `signal?: AbortSignal` through `ClipsProvider`'s
   `createClipFromVod`, `getClipsById`, and `getClipDownloads`, through the
   Helix client's `request()` into `fetch()` (add `signal` to the fetch init),
   and through the service's provider wiring (find where `ClipsProvider` is
   implemented for the runner — it must forward the signal).
2. `ensureClips` passes the step signal into every provider call. After each
   awaited provider call in the create and confirm paths, recheck
   `signal.aborted` BEFORE mutating records or writing the map; on abort,
   return without writing (an unknown create outcome is left for the #772
   intent marker + reconciliation on the next ensure — do not stamp it
   failed, do not write a snapshot).
3. Stale-snapshot guard: a map write from the clips step must never drop a
   `clipId` that is already persisted. Implement a merge-on-write for the
   clips step's map writes (e.g. re-read the current map at write time and,
   for any segment whose persisted record has a `clipId` the outgoing
   snapshot lacks, keep the persisted record). Apply it to the create/confirm
   write paths (the download path too if it shares the helper). Keep
   `writeSegmentMap`'s existing sanitization behavior.

Regression tests (red on base, green after):
- A fake provider whose create hangs until its signal fires: abort/timeout
  the step; assert the provider observed the abort, and a retry does not
  create a second clip for the tile.
- A detached (late-completing) create from an aborted pass must not regress
  the on-disk map: a `clipId` persisted by the retry survives.

## Scope limits

- ONLY #771, #772, #773. Do not fix other findings (#778+ are later waves),
  do not refactor unrelated code, do not touch the HL6/upload or sweep paths.
- Existing persisted runs created by the old code hold session-relative picks;
  they were wrong when written and are not migratable — do not attempt a
  migration. Note this in your notes file.
- Architecture tests scan the tree: follow existing conventions (see
  collab/CONTEXT.md). Never delete apparently-unused exports.

## Process

- Claim the branch in `collab/WIP.md` before you start; clear it in your
  final commit.
- Commit WIP at milestones on this branch. Do NOT push, do NOT open a PR.
- Write `NOTES-BF1.md` in the worktree root as you go: design decisions, the
  red-on-base verification for each regression test (command + result), and
  anything the auditor should look at closely. Leave it uncommitted? No —
  commit it with the final WIP commit; the coordinator will remove it before
  the PR if needed. (House style: briefs/notes live outside the PR diff —
  actually, put NOTES-BF1.md in the worktree root and DO commit it; the
  coordinator handles it.)
- Gates before you call it done (from collab/CONTEXT.md):
  `npm run typecheck`, `npm run typecheck:packages`, `npm run lint`
  (0 errors, warnings ≤ 136), and `npm test` (full suite; the macOS
  widget-registry timeout and rvc-runtime timeout are known waived flakes —
  report exactly which tests failed, if any).
  PATH needs `$HOME/python3.12/bin` first and the node 22 bin dir:
  `export PATH="$HOME/python3.12/bin:$HOME/node-v22.14.0-darwin-arm64/bin:$HOME/.opencode/bin:$PATH"`.
