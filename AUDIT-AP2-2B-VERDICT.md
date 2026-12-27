VERDICT: FAIL

Audit of `fix/ap2-2b-hl6` @ `29bb753` against base `origin/main` @ `89a4e00`
(full diff: 14 files, +319/−81). Read-only audit; the only file written is
this verdict. The direct-resume, scope, export, and multi-source thumbnail
fixes are substantially correct, but two Majors of the same class the batch
claims to close remain reachable: the #791 exclusion is bypassed on the
#774 session-expired adoption path, and `published` is not terminal through
the proposal doors. Neither should merge as-is.

## Findings

### Blocker

None.

### Major

**M1 — #791: session-expired adoption (#774 reconcile) bypasses the reel
exclusion; the VOD thumbnail can still be set on the reel itself or skipped
forever.**
`src/main/highlights/service.ts:1862-1872` (single) and
`src/main/highlights/service.ts:1915-1919` (multi) read the record first and
exclude `record?.videoId` — but a record that needs reconciliation has no
`videoId` yet, so identification runs unexcluded. When the resumed upload
then reports `session-expired`, `uploadReelWithMetadata`
(`service.ts:2093-2115`) adopts the found reel and returns its id without
re-identifying, and thumbnails proceed against the pre-computed
identification (`service.ts:2208-2211`, `service.ts:1919`).
Failure scenario: attempt 1 completes at Google but the video id is never
persisted (the exact premise of #774, `service.ts:2095-2096`); the session
later expires. On retry (short source, reel duration within ±300 s of the
source duration per `src/main/highlights/upload.ts:277-281`), the channel
list already contains the reel: alone it is "identified" as the VOD, so the
VOD pick is set onto the reel — overwriting the reel thumbnail set moments
earlier (`service.ts:2188`) — and recorded `set`. With the true VOD also a
candidate, identification is ambiguous, the outcome is
`skipped-not-identified`, and the publish then persists `published` and
clears the session (`service.ts:1880-1893`), after which no door can set
that thumbnail. The exclusion must be re-applied (re-identify excluding the
adopted id) after adoption, before thumbnails, with a regression test.

**M2 — #793: `published` is not terminal through `proposeSelection` (desk IPC
+ renderer); the model door overwrites the selection ungated.**
`proposeSelection` (`service.ts:1166-1196`) has no review-state check at any
state and lands picks via `landSelection`/`writeSelection`
(`service.ts:1388-1390`), bypassing `saveSelection`'s gate. It is exposed
directly on desk IPC (`src/main/ipc/highlights.ts:96`) and the renderer
offers "Propose picks with model" based only on brain/connection, not state
(`src/renderer/components/HighlightsView.tsx:2996-3000`, in a section gated
on run status, `:2964-2994`). The MCP door is safe only by preflight
(draft-only, `src/main/mcp-server.ts:2380-2388`); dispatch has no service
recheck (`mcp-server.ts:4612`).
Failure scenario: publish a run, reopen it, click "Propose picks with
model" — `selection.json` is overwritten on a `published` (indeed
approved/rendered) run, while manual pick toggles now correctly refuse.
The local record then claims picks that were never sent, and a later pool
save snapshots the diverged picks. This is the harm #793 names, through a
supported UI door. The published YouTube video itself is unchanged (republish
refuses), which is why this is Major, not Blocker.

### Minor

**m1 — #793: `draftTitles` is likewise ungated in the service.**
`service.ts:1249-1269` (no state check; lands via `landTitling`,
`service.ts:1400-1405`; agent brain parks instead, `:1255`). Desk IPC at
`src/main/ipc/highlights.ts:97`; renderer button gated only on brain/key
(`HighlightsView.tsx:1524-1541`, `:3143-3144`) in a section rendered whenever
picks exist (`:3135`). On a published run it spends model money and replaces
the titling proposal; a subsequent export then bundles the new drafts as
title options (`src/main/highlights/export.ts:70-72`) instead of the
published titles. MCP is preflight-gated draft-only
(`mcp-server.ts:2389-2395`). Lower impact than M2: no `review.json`
publish-relevant field changes.

**m2 — #795: shared provider failure misattributes the second source's
reason.**
`service.ts:2300-2303` records a later source on the same video as `failed`
with the first source's provider message, without its own call or file
check (the file check at `:2306` is skipped). If that source's file is in
fact missing, the recorded note blames the provider; and `thumbnailError`
only ever carries the first message (`service.ts:2340`). The `failed`
outcome itself is truthful (nothing was set for that source), and the
next attempt re-tries fresh, so this is a record-accuracy defect, not a
false `set`.

### Nit

**n1 — #793 gates are snapshot checks outside the durable lane.**
`chooseThumbnail` (`service.ts:2505-2507`) and the pre-existing
`chooseVodThumbnail` (`service.ts:2516-2534`) read state, then apply an
unconditional mutator through `updateReview`; the mutator does not recheck
the lane-current state. A publish landing between the read and the lane
write can still be followed by a pick change on the now-published run. The
window is milliseconds, the desk path is busy-disabled during publish, and
the pattern is mirrored from the existing door — noted, not blocking.

**n2 — `saveReviewTargetDuration` remains ungated on published runs**
(`service.ts:643-654`). Checked and judged not publish-relevant: the soft
target changes no sent pick, title, or thumbnail; it only re-labels display
subtotals and future proposal caps. No MCP door exists. Recorded here so the
"terminal" claim is precise.

## Answers to the brief's questions

**1. #791 completeness.** The direct-resume path is correctly fixed in both
paths: record read first, `excludeVideoId` threaded
`identifyVodSafe`/`identifyVodForSource` → `UploadsProvider.identifyVod` →
pure filter (`upload.ts:278`). The metadata/description path
(`uploadReel`/`uploadReelMulti`) receives the already-excluded
identification; on a direct resume no upload (hence no metadata) runs at
all, and on a first publish the reel cannot be in the pre-upload list, so
excluding nothing changes nothing (the spread at `service.ts:1970`/`2168`
omits the key). `findUploadedReel` is correctly left alone — excluding the
reel there would break reconciliation. **But M1 applies:** the adoption
path inside the upload is an identification consumer the fix does not reach.
Hiding the true VOD: not legitimately possible — YouTube ids are unique and
the recorded id is the reel's own, persisted at completion
(`service.ts:2132-2137`) or adoption (`:2110-2114`). Only a corrupt or
hand-edited `upload.json` naming the VOD's id (parser accepts any non-empty
string, `upload.ts:452`) could hide it, and such a record already misdirected
the resume before this batch.

**2. #792 blast radius.** No legitimate flow relied on
`youtubeScopesCanUpload([]) === true` beyond the legacy-file case the fix
intentionally refuses. After a normal desk login the record's scopes are
`exchanged.scope.split(...)` (`src/main/youtube/desk.ts:410`) for a request
of force-ssl only (`src/shared/optional-counts.ts:63-65`, `desk.ts:376`),
with a force-ssl default if Google omits `scope`
(`src/shared/platform/youtube-oauth.ts:171`); a token refresh keeps the old
list when Google returns none (`desk.ts:484`). So `[]` occurs only for
pre-scope-recording files (bot store defaults to `[]`,
`packages/bot/src/store.ts:337-340`). There is no bootstrap deadlock: neither
`begin("upload")` nor `finish` (`desk.ts:367-420`) nor the Settings button
(`src/renderer/components/SettingsView.tsx:418-434`) checks `canUpload`
before recording; acceptance requires force-ssl plus superset of the saved
list (`optional-counts.ts:99-101`), trivially true for `[]`. The only
callers are the desk gate (`desk.ts:194-197`, feeding the typed
`needs-allow` refusal at `service.ts:1851`) and the Settings note
(`SettingsView.tsx:610-613`), both of which now correctly prompt a legacy
record to run allow-uploads. The one real cost, intended by #433: a legacy
token whose Google grant actually includes upload but whose local list is
`[]` must re-run allow-uploads once. `youtubeScopesCanQuery` is unchanged.

**3. #793 completeness.** Gated correctly: `chooseThumbnail` (new),
`chooseVodThumbnail` (pre-existing), `saveSelection` (new `published`;
covers desk IPC, MCP `highlights_selection_save`, and
`orderSelectionByStreamDate` which routes through it), `generateThumbnails`
(draft/in-review only, `service.ts:2396`), state transitions via
`transitionReview` (`src/shared/highlights-review.ts:154-174` — including
`startReview`'s title lines, written only after the transition passes,
`service.ts:1704-1707`), and `submitProposal`/`reviseProposal`
(draft-only in service, `service.ts:1311-1314`). MCP preflights are
equal-or-stricter for every mutating tool. The gaps are M2/m1: the two
model doors have preflight gates on MCP but **no service gate**, so the desk
IPC/renderer path remains open on approved/rendered/published runs.

**4. #794.** Safe. The export stamp lands through `updateReview`
(`service.ts:1795-1800`), which spreads lane-current bytes and touches only
`exportedAt`/`firstExportedAt`/`exportBundle`; publish persistence does the
same in the other direction (`service.ts:1880-1888`), preserving a concurrent
export stamp. Neither mutator writes `state` except publish's guarded
transition, so export cannot resurrect or clobber a published run (the new
test asserts state/videoId/`publishedAt` intact). The sweep keys solely on
`exportedAt` (`src/main/highlights/auto-delete.ts:100`) with retention from
`firstExportedAt ?? exportedAt` (`:115`), and `exportRun` fires
`sweepCleanup()` after stamping (`service.ts:1802`), so a publish-first run's
clock now starts. The `REVIEW_STATES` change is correct and complete: it is
the only review-state enumeration in `src/` (all three MCP projections route
through `reviewStateOf`, `mcp-tools.ts:2706-2707`); the renderer's label map
is exhaustive (`HighlightsView.tsx:1241-1247`), `parseReview` already
includes `published` (`highlights-review.ts:181`), and auto-delete's
`state !== "rendered"` sits behind a published early-return (`:282-283`,
pre-existing and intentional).

**5. #795.** Every source now makes its own call with its own
existence-checked file (`service.ts:2305-2309`); both recorded `set`s on a
shared video are true as events, with the accepted "last writer wins"
semantics — the renderer's per-stream "thumbnail set" line
(`HighlightsView.tsx:959-965`) does not distinguish the final live pick, a
display nuance the batch spec explicitly accepts. Failure sharing keys on
the current target videoId within one attempt (`:2282`, `:2301`, `:2314`);
the map is per-attempt, identification is a fixed snapshot within an
attempt, and a changed identification between attempts simply re-sends
(prior `failed` rows are never honored; prior `set` requires videoId **and**
pick, `:2293`). Incremental persistence holds: `await updateReview` after
every source before the next begins (`:2329`). `pick` does not leak
misleadingly: the MCP projection rebuilds outcomes field-by-field and drops
it (`mcp-tools.ts:3049-3062`), audit rows drop it, and the renderer ignores
the field; it appears only in `review.json` and the desk review view, where
it accurately names what was sent. The single-source claim is verified:
`publishThumbnails` (`service.ts:2175-2231`) has no honoring logic and always
sends fresh when pick + identification + file are present (a crash-retry may
re-send the same image — wasteful, never false).

**6. Tests.** Mostly behavioral and genuinely pinning: the replaced
shared-set test now asserts two calls, each source's own file, and each
outcome's own `pick` (`tests/highlights-ms7.test.ts:244-276`); pick-change
and legacy-no-pick re-sends are covered (`:401-484`); #791 has a pure-filter
test plus a service-level resume test asserting the true VOD receives the
set (`tests/highlights-publish.test.ts:134-145`, `:352-374`); #793 asserts
refusal **and** unchanged persisted pick (`tests/highlights-review-service.test.ts:209-229`);
#794 asserts bundle + stamp + intact publish record
(`tests/highlights-export.test.ts:290-314`). By inspection of the base code
in the diff, each new/updated test would fail on `89a4e00`. The MCP
published-export test also indirectly pins `REVIEW_STATES`, since the fake
review passes through `redactHighlightsReview` (`mcp-server.ts:2079`).
Gaps: no test for the M1 reconcile-adoption identification, none for
M2/m1 on published runs, no direct unit pin of the `published` projection,
and no test for the retained shared-failure propagation (m2's path).

## What I ran / could not verify

- Ran the six touched test files with `~/python3.12/bin` first in PATH:
  116/116 passed. `npm run typecheck` clean. Full suite, lint, and
  `typecheck:packages` left to the coordinator per the brief.
- Red-on-base is judged from the base code visible in the diff, not by
  executing the new tests against a base checkout (read-only constraint).
- Live-YouTube properties (whether `listMyVideos` surfaces a still-processing
  reel; the exact `scope` string Google returns on refresh) cannot be
  verified from the code; M1's scenario follows the code's own #774 premise
  that a completed-but-unrecorded reel is findable in that list.
- The n1 race window and M2's renderer reachability are judged from code
  paths, not reproduced with a concurrent harness.
