VERDICT: PASS WITH NOTES

Scoped re-audit of SB1 (`ed72170`, diff `29bb753..HEAD`: 4 files —
`src/main/highlights/service.ts` and three test files) against the four
findings in `AUDIT-AP2-2B-VERDICT.md`. Read-only; the only file written is
this verdict. All four findings are closed on both publish paths where
applicable. The notes below are Nit-level residuals in the send-back diff
itself and test-pinning gaps; none reopens a finding.

## Per-finding verdicts

### M1 (#791 adoption exclusion) — CLOSED

Both publish paths now recompute the thumbnail identification with the
final video id excluded whenever that id did not come from the record at
publish start:

- Single: `recordHadVideoId` is captured at `service.ts:1884`; the
  pre-upload identification (still fed to upload metadata at `:1894`)
  stays as before, and thumbnails receive
  `identifyVodSafe(provider, dir, manifest, videoId)` at `:1902-1903`.
- Multi: same shape at `service.ts:1944-1952` — pre-upload `sources`
  still build the metadata inside `uploadReelMulti` (`:1947`, `:2056`),
  thumbnails receive `identifySources(..., videoId)`.

This covers every sub-path that can produce a non-record id: the #774
adoption (`service.ts:2139-2148`), a fresh upload, and the
session-expired → reconcile-none → fresh restart (all return through the
same `:1894`/`:1947` assignment before the recompute). The exclusion is
real: it threads to the pure filter (`upload.ts:278`), and the only
production `UploadsProvider` passes it through (`upload.ts:394-396`).
Sweep result: `publishThumbnails`/`publishThumbnailsMulti` have exactly
those two call sites (`service.ts:1903`, `:1952`), both now fed an
identification that excludes the reel id that exists at thumbnail time.
No remaining path sets a VOD thumbnail from an identification computed
without excluding that id. The reel thumbnail is still set first
(`:2217-2231`, multi `:2285-2299`), so the original
overwrite-the-reel-thumbnail scenario cannot recur.

Direct-resume path is byte-for-byte unchanged, as claimed: when
`recordHadVideoId` is true the ternary returns the original
`identified`/`sources` objects (`:1902`, `:1951`), no extra provider
call is made, and that identification was already computed excluding
`record.videoId`, which is the same id used as `videoId` (`:1894`,
`:1947`).

Persisted-state effects are exactly the intended ones. Upload metadata
keeps the pre-upload identification (the upload calls precede the
recompute), so description VOD links are unchanged. The recomputed
identification is not persisted as a link anywhere: `SourceVodState.vodUrl`
is consumed only by metadata building (`:2060`), while
`publishThumbnailsMulti` persists only outcome rows (`:2362`, `:1957-1964`).
Outcomes/notes can change versus the old code only where the old
identification was wrong (reel identified as VOD → now the true VOD or
an honest `skipped-not-identified` with the post-exclusion reason). The
multi prior-set honoring is safe under recomputation: it requires
`prior.videoId === identifiedId` (`:2326`), and the recomputed id can
never be the excluded reel, so a prior row can never be honored *as* a
set on the reel in a post-SB1 attempt.

Fresh-upload case: under a stable channel list the recomputation is
provably a no-op. The pre-upload list cannot contain the reel (it does
not exist yet); the post-upload list contains it, and the filter removes
exactly that id (`upload.ts:277-281`). Inputs (`startMs`/`durationSec`)
are re-derived from the same manifest/probe files publish does not write
(`service.ts:2194-2196`, `:1995-1998`), so the candidate set — hence the
identification and its reason string — is identical. The only divergence
is list freshness between the two calls, recorded as Nit n1 below.

### M2 (#793 `proposeSelection` gate) — CLOSED

The gate sits immediately after `requireRun` (`service.ts:1167-1178`),
before the candidate/manifest reads that matter, before the brain branch
(`:1184`), the agent park (`:1185`), any model call (`:1199`), and
`landSelection` (`:1206`). It refuses at `approved`/`rendered`/`published`
— the identical triple and message shape as `saveSelection`
(`service.ts:1068-1071`). Every door funnels through this method (desk
IPC `src/main/ipc/highlights.ts:96`, assistant-desk/MCP forwarding at
`assistant-desk.ts:255`, `mcp-server.ts:4613`), so the service floor
covers the renderer path that was the finding. Draft/in-review behavior
is untouched (a missing/corrupt `review.json` reads as draft,
`review.ts:22-29`, same as `saveSelection`). The gate is the same
snapshot-read pattern as the already-credited `saveSelection` gate; an
in-lane recheck at landing remains the pre-existing n1 class from the
original audit and is not introduced or widened by SB1 in any way that
reopens this finding (the finding's scenario — proposing on an
already-frozen run — is refused before anything is spent or written).

### m1 (#793 `draftTitles` gate) — CLOSED

Same placement and triple at `service.ts:1259-1268`: after `requireRun`,
before the picks check (`:1269`), the brain branch and agent park
(`:1271-1272`), the model call (`:1283`), and `landTitling` (`:1286`).
All doors route here (`ipc/highlights.ts:97`, `assistant-desk.ts:256`,
`mcp-server.ts:4615`). `submitProposal`/`reviseProposal` were already
draft-only via `requireAgentStep` (`service.ts:1331`), and with the park
no longer reachable from frozen states the agent chain is now closed
end-to-end at the service layer.

### m2 (#795 shared-failure accuracy) — CLOSED

In `publishThumbnailsMulti` the source's own existence check now runs
before the shared-failure branch (`service.ts:2335-2346`): a missing
file records its own `failed` reason (and pushes it to `errors`) even
when a provider failure is already shared for that videoId; the shared
message applies only when the file exists and no set is attempted. The
own-call path and `sharedFailures.set` on a thrown set are unchanged
(`:2348-2356`), as are the no-pick (`:2323`) and prior-set (`:2326`)
precedences ahead of this block. The one incidental change is in-scope
and accuracy-improving: a previously-masked missing file now also
contributes its message to the aggregate `thumbnailError`, where the old
shared branch contributed nothing.

## Regression tests — genuinely pinning

Judged against the `29bb753` code visible in the diff hunks and via
`git show 29bb753:...` (not executed against a base checkout; see below):

- **Single adoption, true VOD** (`tests/highlights-publish.test.ts:611-637`):
  behavioral — asserts the excluded re-identification call, `set` on
  `vod-9`, and never on `video-1`. On base the unexcluded identification
  sees both candidates and refuses as ambiguous (`upload.ts:282-286`), so
  the thumbnail is skipped: red on base.
- **Single adoption, reel-only** (`:639-656`): on base the reel alone
  identifies as the VOD and the pick is set on it; the test asserts
  `skipped-not-identified` and zero `setThumbnail` calls: red on base.
  This is the original M1 scenario pinned directly.
- **Multi adoption** (`tests/highlights-ms7.test.ts:510-542`): asserts
  both sources re-identified with `excludeVideoId: "video-1"` after the
  unexcluded pre-upload calls. On base no excluded call exists: red on
  base. (Call-level pin only — see Nit n2.)
- **Shared failure vs missing file** (`tests/highlights-ms7.test.ts:568-595`):
  asserts one provider attempt, first source's provider note, second
  source's own missing-file note. On base the shared branch fires first
  and the second note reads "provider down": red on base.
- **Propose/draft refusals** (`tests/highlights-review-service.test.ts:235-276`):
  published and rendered states for both doors, with `selection.json`
  byte-compared unchanged for `proposeSelection`. On base no gate existed,
  so execution reached the brain branch (the harness resolves to the
  `none` brain, whose refusal text at `src/shared/highlights.ts:85-88`
  matches neither new regex): red on base.

## New findings from the send-back diff

### Blocker / Major / Minor

None.

### Nit

**n1 — Fresh-path recomputation takes a second live listing; a list
change or failure between the two calls can now skip (never wrongly
redirect) a VOD thumbnail.** On every non-record publish (including
plain first publishes, where M1 did not strictly require it) the
thumbnail outcome now depends on a *second* `listVideos` obtained after
the upload, while metadata keeps the first. Divergence requires the
list to change in between: the fresh reel itself is excluded, but the
50-newest cap (`src/shared/platform/youtube-api.ts:393-399`) can push
the true VOD off the page when it sat at the boundary; another in-window
upload can make the result ambiguous; or the second listing can simply
fail — `identifyVodSafe`/`identifyVodForSource` convert a throw to
`not-identified` (`service.ts:2002-2006`, `:2200-2204`), and publish then
persists `published` and clears the session (`:1908-1922`, multi
`:1957-1966`), so the thumbnail is lost where the pre-upload snapshot
would have set it. A wrong-target set is not realistically reachable
(it needs a simultaneous gain and loss of candidates). The extra listing
costs 1 quota unit per source. Non-blocking: a future refinement could
reuse the pre-upload identification when it identified a video other
than the final id (provably not the reel) and recompute only when it was
not-identified or named the final id, which preserves the adoption fix
while removing the fresh-path divergence.

**n2 — Test-pinning gaps (code verified by inspection).** (a) The
`approved` state is not exercised for either model door — only
`published`/`rendered` are (`tests/highlights-review-service.test.ts:235-276`);
the gate condition is a single triple shared with `saveSelection`, so
this is coverage, not behavior. (b) The `draftTitles` tests assert the
proposal file's *absence* rather than byte-unchanged contents of a
pre-existing proposal (the harness writes none; test titles say
"unchanged"). (c) The multi adoption test pins the `identifyVod` calls
but its mock always returns not-identified and the run has no VOD picks,
so it does not behaviorally pin the multi thumbnail target the way the
single-source tests do; the multi path is symmetric by inspection
(`service.ts:1951-1952` feeding `:2330-2356`).

## What I ran / could not verify

- Ran the three touched test files (`~/python3.12/bin` first in PATH):
  **83/83 passed**. `npm run typecheck` clean. Full suite, lint, and
  `typecheck:packages` not run, per the brief.
- Red-on-base is judged from the `29bb753` code in the diff and
  `git show`, not by executing the new tests against a base checkout
  (read-only constraint).
- Live-YouTube properties behind Nit n1 (whether a just-uploaded reel
  surfaces in `listMyVideos` immediately; 50-cap boundary displacement;
  processing-state visibility) cannot be verified from the code; the
  fresh-path equivalence argument assumes the list is otherwise stable
  between the two calls.
- Renderer/MCP reachability of the model doors is taken from the call
  graph (all doors funnel into the two gated service methods, verified
  above), not exercised through a UI or MCP harness.
