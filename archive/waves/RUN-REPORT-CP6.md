# RUN REPORT — #443 CP-6: picker switch-on, per-pick review, render from clip media

Branch: `clip-pull/cp-6`. Not pushed, no PR.

## Result

A twitch-vod (clip) run now has a real media path end to end. The review step
renders each pick's preview from its downloaded tile files, the render step
assembles the reel from those same files through the existing
intermediate/concat/loudnorm pipeline, and the source picker gains its
**Past streams** group with bound, `vod-missing`, and `ambiguous` rows, an
already-started row that opens its run, and a reconnect state when clips cannot
be made. The review screen shows one row per pick with its preview, a muted
badge, a not-ready reason, and the clip transcript snippet. File runs are
untouched.

## Files changed

Source (10):

- `src/main/highlights/clips.ts` — `planPickMedia`, `MediaRange`,
  `PickMediaPlan`, `pickOverlapsMuted`, and `clipReadinessRefusal` (the one
  readiness sentence the approve gate and the render step share).
- `src/main/highlights/runner.ts` — twitch-vod branches for the `review` and
  `render` steps (`renderClipPreviews`, `renderClipFinal`, `cutClipRanges`),
  plus stale-preview cleanup. File-run previews/renders are unchanged.
- `src/main/highlights/service.ts` — `listSessionViews()` (the picker's desk
  read), the `clipsScope` option, per-pick review rows (`reviewPicks`), and the
  approve refusal now uses `clipReadinessRefusal`.
- `src/main/ipc/highlights.ts` — `app:highlights-sessions`.
- `src/main/runtime.ts` — wires `clipsScope` from the live auth state
  (`loggedIn && !missingScopes.includes(CLIPS_SCOPE)`).
- `src/preload/index.ts` — `highlightsSessions`.
- `src/shared/api.ts` — `highlightsSessions(): Promise<HighlightsSessionsListing>`.
- `src/shared/highlights.ts` — `HighlightsSessionState`, `HighlightsSessionRow`,
  `HighlightsSessionsListing`.
- `src/shared/highlights-review.ts` — `HighlightsReviewPick` and the optional
  `picks` array on `HighlightsReviewView`.
- `src/renderer/components/HighlightsView.tsx` — the Past streams group, the
  start/open actions, the reconnect state, the hard-limit line, and the
  per-pick clip review rows.

Tests (1 new + 5 changed; 20 new tests):

- `tests/highlights-clip-media-plan.test.ts` (new, 6) — the media-plan table.
- `tests/highlights-clips.test.ts` (+6) — review cuts from the plan, render
  cuts for a shared-tile two-pick run, a boundary-spanning pick (parts +
  concat), the not-ready render refusal, and two per-pick review-row tests.
- `tests/highlights-clip-session.test.ts` (+3) — the sessions desk read
  projection, `runId` only when the run exists, and `clipsReady` honesty.
- `tests/highlights-screen.test.ts` (+5) — picker row states and the three
  hard-limit facts, starting a bound row and landing on the run, opening an
  already-started row, the reconnect state, and the per-pick clip review.
- `tests/highlights-space-layout.test.ts`, `tests/window-ipc.test.ts` —
  harness/channel-list updates for the new read.

## Disclosures (design decisions)

1. **The media-plan shape.** `planPickMedia(picks, vodDurationSec, map,
   filePresent?)` returns one `PickMediaPlan` per pick:
   `{ index, startSec, endSec, ranges, ready, reason? }`, where each
   `MediaRange` is `{ segmentId, file, inSec, outSec }` and `inSec`/`outSec` are
   offsets into the downloaded tile file. A tile file's VOD zero is
   `vodOffsetSec − durationSec` (the clip's actual start), using the persisted
   ffprobe duration when the ready record has one and the requested duration
   otherwise. To satisfy "no frame twice, no pick range missing", the plan walks
   the covering tiles in VOD order, intersects the pick with each clip's actual
   extent, and advances a cursor, so the emitted slices are disjoint and
   contiguous. A pick is `ready` only when every emitted range is backed by a
   `ready` segment with a clip id and its file present; a coverage gap also
   marks the pick not ready. `filePresent` is injectable so the derivation stays
   pure in tests. The plan is derived fresh from the current picks and segment
   map on every review/render read, never persisted.

2. **The reconnect-state seam.** The picker reads `app:highlights-sessions`,
   which returns `{ clipsReady, sessions }`. `clipsReady` is
   `runtime.clipsScope()` (the live auth state's `loggedIn` and
   `missingScopes`, the same state the Accounts per-scope line reads) AND a VOD
   listing that could actually be resolved. I chose to put the flag on the
   picker's own desk read rather than thread `AuthState` into `HighlightsView`;
   it keeps the group self-contained and makes "starts would refuse" precise
   (logged out, no channel, or no clips scope all report false). The UI also
   treats an older preload with no sessions method as an empty listing instead
   of crashing.

3. **Where the hard-limit copy lives.** One always-visible `form-note` line at
   the top of the Past streams panel
   (`data-testid="highlights-past-streams-limits"`): public clips on the
   channel, the app cannot delete them once made, landscape streams only. All
   three facts read without hovering; no tooltip is needed.

4. **Per-pick review is rebuilt, not persisted.** `HighlightsReviewView.picks`
   is composed on every read from the media plan, the segment map, the muted
   segments, the previews folder, and `transcript.json`. The CP-5
   `review.json` `clips.picks` readiness/muted snapshot is unchanged. A pick
   whose plan is not ready has no preview and shows its reason; a preview left
   from an earlier pick set is removed so it cannot be mistaken for this cut.

5. **Clip render uses the selected pick ranges, not sentence-snapped ranges.**
   File runs snap picks to transcript boundaries in `renderRanges`; a clip run
   renders the same raw picks its segment plan was built from, so the cuts and
   the downloaded tiles agree. `transcript.json` is still the source for the
   per-pick review snippets. Encoding, copy concat, and two-pass loudnorm are the
   existing pipeline.

6. **One readiness sentence.** `clipReadinessRefusal` is shared by the approve
   gate and the render step, so a not-ready pick refuses with
   "These moments have no clip media yet: …". The render runs after the CP-5
   re-ensure and leaves the run `approved` on a refusal, so it can be retried.

7. **`runId` is only reported when its run still exists.** The listing checks
   the job store, so the picker never offers to open a run that was discarded.

8. **`unbound` rows.** After a resolution pass, a row should be `bound`,
   `vod-missing`, or `ambiguous`; the view still handles `unbound` with a
   neutral, non-startable note rather than omitting it.

9. **Multi-range scratch.** A pick spanning tiles cuts its unique slices to
   scratch parts under `previews/parts` or `reel/parts`, concatenates them in
   VOD order, and removes the parts after the join. Single-range picks cut
   straight to the target, so the common case adds no extra concat.

## Gates

- `npm run typecheck` — clean (0 errors).
- `npm run typecheck:packages` — clean (0 errors).
- `npm run lint` — 0 errors, 134 warnings (≤ 136 ratchet).
- `npm test` — **3,653 passed / 3,655 total** (318 files; 316 passed, 2
  failed). The two failures were both standing waived flakes: the
  `widget-registry` browser timeout ("checks, reviews, and confirms from the
  library in a browser", 30 000 ms) and the `rvc-runtime` download-progress
  timeout ("surfaces received and total bytes from the runtime while
  downloading", 20 000 ms). An earlier full run in this batch had only the
  widget-registry flake (3,654/3,655), so the rvc timeout is the intermittent
  one. Baseline before this batch was 3,635; the 20 new tests are listed above.

## Test coverage added (20 tests)

- Media plan (6): single-tile pick; pick spanning a tile boundary (disjoint,
  contiguous, 90s covered); pick at the VOD start (the clip's actual zero is −5,
  so VOD 0 is file second 5); a not-ready segment making its pick unrenderable
  with the segment's reason; a ready record whose file is gone; still-fetching
  media.
- Review/render (6): a clip run's previews are cut from the plan (two picks,
  one shared tile, invoked `intermediateArgs` pinned); render cuts the reel from
  the plan for the same two-pick run; a boundary-spanning pick cuts two parts
  and concatenates them; a not-ready pick refuses with the readiness sentence
  and cuts nothing; per-pick review rows carry readiness/reason, muted, and the
  transcript snippet; a not-ready pick shows its segment reason.
- Sessions desk read (3): bound projection and `runId` only when the run exists;
  `vod-missing` reason and `ambiguous` candidate count; `clipsReady` false on a
  missing clips scope or an unresolvable provider.
- Picker screen (5): bound/`vod-missing`/`ambiguous` rows with states and no
  start on negative rows; the three hard-limit facts; starting a bound row
  through `highlightsStartSession` and landing on the run; opening an
  already-started row without a start call; the reconnect state hiding dead
  rows; and the clip review's preview, muted badge, transcript, and not-ready
  reason.

## Not done

- No push, no PR (the coordinator audits, pushes, and opens it).
- No ambiguous-binding resolution UI, no portrait support, no auto-start, no
  Accounts copy change, no release (CP-7 owns docs/closeout).
- No new settings surface; the sanitizer allowlist is untouched.

## House-rule note

The brief names `docs/collab/WIP.md` and `docs/collab/AGENT-NOTES.md`; this repo
keeps the board at `collab/WIP.md` and has no `AGENT-NOTES.md`. The CP-6 claim
was committed to `collab/WIP.md` before any code edit, following `AGENTS.md` and
`collab/README.md`. `package.json` / `package-lock.json` were not hand-edited.
