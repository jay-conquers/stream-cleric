# AUDIT-BF2-VERDICT — Ember review of HL6/export blocker fixes (#774, #775)

Scope reviewed: branch `fix/ap2-hl6`, base `686f915`, fix commit `eff4c04`
(plus `90dfc71` notes). `NOTES-BF2.md`, `git diff 686f915..HEAD` over the six
src files and five test files named in the brief, plus the render/snap/clip
code, `durable-write.ts`, and the wider highlights surface for Q4. Targeted
tests run (not the full suite): `highlights-publish-export-lane`,
`highlights-publish`, `durable-write`, `youtube-upload`, `highlights-ms7` —
**80 passed**. One scratch probe against the real lane (outside the repo,
since deleted) empirically confirmed Finding 3. No source or test file was
modified; this file is the only deliverable.

## Headline verdict: PASS WITH NOTES

No Blocker was found in the default single-reel HL6 paths: #774's earliest
videoId persistence plus fail-closed reconciliation, and #775's lane transform
with every production `review.json` write migrated, both hold as designed for
the cases they target. Two Major residual risks follow (compilation-scale
duration gap; the reconciliation anchor's unverified `publishedAt` assumption
and its false-adoption compound case), plus one latent lane-contract defect
and one residual snapshot-decision pattern. All four are documented with
concrete scenarios below; none makes the fix worse than base — each is a
residual subset of the original Blockers, not a regression.

## Findings

### Major — F1: pick-sum duration has no aggregate bound; large compilations can exceed the 300 s tolerance and fall back to a fresh (duplicate) upload

- Where: `src/main/highlights/service.ts:2048` (`reelDurationSec` = sum of
  `readSelection(dir).picks`), matcher tolerance
  `src/main/highlights/upload.ts:312` (300 s, `VOD_DURATION_TOLERANCE_SEC`).
- Scenario: a multi-source compilation publish (`publishMulti` →
  `uploadReelWithMetadata`, same code) with dozens of file picks suffers the
  #774 sequence — attempt 1 completes at Google but the videoId persist is
  lost to a crash; retry meets `session-expired`; reconciliation computes
  pick-sum vs the true rendered duration, the gap exceeds 300 s, matcher
  returns `"none"`, and the service clears the session and uploads fresh →
  duplicate public video, the exact #774 outcome. The gap is unbounded by
  construction: file picks are snapped per pick in
  `src/main/highlights/runner.ts:928-941` via `snapPickRange` — up to 4 s per
  end (`src/shared/highlights-snap.ts:21`) plus 0.25 s pad per end (:23), i.e.
  up to **8.5 s expansion per pick, systematically one-directional**
  (IN moves back, OUT moves forward). Pick counts: default reels cap at 10
  (`MAX_PROPOSED_PICKS`, `src/shared/highlights-proposal.ts:40`; per-pick
  length 10–90 s, :338), so the default HL6 reel is safe (≤85 s even at
  systematic max, >3× margin). But a compilation with a target lifts the cap
  to the whole flat candidate list (`service.ts:1181`): 24 candidates/source
  (`src/shared/highlights-shortlist.ts:66`) × N sources, pool-assembly doors
  accepting up to 500 entries, target up to 1440 min
  (`src/shared/highlights.ts:200`). 36 maximally-snapped file picks, or
  ~100–150 picks at a realistic 2–3 s average boundary-aligned expansion,
  exceed 300 s — both reachable with ordinary multi-source compilations, no
  exotic input required. (Twitch-vod picks are immune: `planPickMedia`
  slices exact pick ranges, `src/main/highlights/clips.ts:290-294`; tile
  padding is fetch-only and never enters the render — NOTES-BF2's
  "few seconds per pick" for vod runs is backwards, favourably.)
- Fix direction (seam exists): probe the rendered `reel.mp4` in the
  session-expired branch only. The service already owns a `MediaRunner`
  (`service.ts:217-221`), already has the budgeted-probe pattern
  (`probeDurationBudgeted`, `service.ts:1011-1019`, 8 s race, 0 on failure),
  and `reelPath` is in hand; ffprobe tools were necessarily present at
  render time. One local ffprobe on a rare branch is not "heavyweight", and
  falling back to pick-sum when the probe returns 0 preserves today's
  behaviour. This removes the aggregate-gap failure mode entirely rather
  than bounding it.

### Major — F2: the `updatedAt` anchor's separation decays with record age, and its correctness rests on unverified `publishedAt` semantics; false adoption is reachable when the true video is filtered out

- Where: anchor `service.ts:2044` (pre-call record `updatedAt`, overwritten on
  every chunk progress persist, `upload.ts:451`); matcher
  `upload.ts:313` (`publishedAtMs >= notBeforeMs − 5 min`, no upper bound).
- Scenario A (miss → duplicate): the anchor is the *last-progress* time, not
  session initiation. Matching the true video requires YouTube's
  `snippet.publishedAt` to be at/after last-progress − 5 min. Nothing in the
  code or tests pins what `publishedAt` means for an instant-public resumable
  upload (all tests inject `publishedAtMs` directly); YouTube's docs say the
  value "reflects the creation or upload time" for never-published videos and
  do not pin the instant-public case. If `publishedAt` is the initiation/
  creation time, every upload lasting longer than ~5 min past initiation —
  the common case for a reel — places the true video *before* the anchor and
  reconciliation returns `"none"` → fresh duplicate. This assumption must be
  verified against the live API before #774's reconciliation can be relied
  on; if initiation semantics hold, the anchor needs initiation time (the
  record currently overwrites it and does not retain it) or a slack covering
  upload duration.
- Scenario B (false adoption): two reels, same day, same user-chosen title,
  durations within 300 s. The anchor separates them only if the second was
  published before `anchor − 5 min`. If the record is old (retry days later,
  the canonical #774 retry), the window is `[anchor − 5 min, retry]` with no
  ceiling: any intervening same-title/similar-duration upload matches. In
  the common two-match case that fails closed to `"ambiguous"` (safe). False
  adoption needs the true video filtered out while exactly one impostor
  remains — reachable via F1's duration miss, a Studio rename of the true
  video between attempts, the candidate list being only the 50 newest
  uploads (`listMyVideos` default, `src/shared/platform/youtube-api.ts:393`),
  or Scenario A's anchor miss. Concrete harm: the adopting run is marked
  published with the other video's id and publish thumbnails are set on that
  wrong video (`service.ts:1869`/`1910`), while the true video stays public
  and unrecorded. A missing/non-finite `updatedAt` also defaults to 0
  (`upload.ts:429`), making the window "everything ever" for a hand-edited
  or legacy record.

### Minor — F3: a normal write can coalesce *into* a queued transform; its bytes silently never land while its waiter resolves

- Where: `src/shared/durable-write.ts:134-143` (enqueue-time coalescing
  checks `!tail.exclusive` but not `!tail.transform`) vs the "never
  coalesced" contract at `:151-156` and `:169-171`.
- Scenario (empirically probed against the real lane): lane busy with write
  A; transform T queued; normal write S enqueued → S coalesces into T
  (`tail.data` overwritten, S's waiter appended to T). T executes, writes its
  own bytes, S's bytes are discarded, S's waiter resolves as success.
  Symmetrically, a normal write arriving while a transform is *inflight*
  (the only case the new test covers, `tests/durable-write.test.ts`) is a
  separate job and lands after — so the lane by itself does not make
  `review.json` safe; the service migration (no production normal writes to
  `review.json`) is load-bearing. Today this is latent (transforms are used
  only for `review.json`, and no production caller writes it normally), but
  it falsifies the headline lane guarantee for any future caller and is a
  one-line guard (`&& !tail.transform` at `:136`) plus a queued-transform
  test away from closed.

### Minor — F4: several migrated mutators still close over snapshot-derived state decisions

- Where: `service.ts:1704-1707` (start), `:1724-1725` (approve),
  `:1738-1741` (render), `:1751-1752` (reject). The mutator spreads
  lane-current bytes (good) but overwrites `state` with a transition computed
  from a pre-read snapshot.
- Scenario: `renderFinal` snapshots `approved` at `:1737-1738`, renders for
  minutes, and meanwhile a concurrent `reject` (valid from `approved`) lands
  `draft`; the render transform then overwrites state back to `rendered`,
  silently discarding the reject. Published-state reversion is *not*
  reachable this way — verified: approve/reject/render all refuse from
  `rendered`/`published` under the single guard
  (`src/shared/highlights-review.ts:147-166`), and publish's own `state` is
  computed from a `rendered` snapshot that no other action can legally move
  during the upload. Residual risk is confined to non-published states
  (reject-vs-render intent loss). Computing the transition inside the
  mutator would close it completely.

### Nit — F5: kept `writeReview` is a dead production export, contrary to the notes' plug-in-surface claim

- Where: `src/main/highlights/review.ts:31-34`. Grep of `src/`, `packages/`,
  renderer and preload finds no production caller — only
  `tests/highlights-clip-session.test.ts:205,215`. Harmless today, but it is
  the one remaining snapshot-write footgun for `review.json` (see F3's
  inflight case): any future caller reintroduces #775. Recommend deleting
  it or marking it test-only.

## Explicit answers to the six named questions

**Q1 — Pick-sum duration.** Default single reel: **safe**. File picks expand
systematically by at most 8.5 s/pick (4 s snap bound per end +
`snapPickRange` pad, `highlights-snap.ts:21,23,196-202`), picks are validated
10–90 s (`highlights-proposal.ts:338`), count ≤10 → ≤85 s worst case against
300 s; twitch-vod picks render exact ranges (`clips.ts:290-294`) → ~0 gap.
Clip bounds (`applyClipBounds`, `highlights-snap.ts:157-185`) can shrink an
over-90 s snapped pick back toward the window, which only reduces the
expansion gap in realistic transcripts. **Compilation: not safe by
construction** — per-pick gaps aggregate with no ceiling (see F1); >300 s is
plausibly reachable at 36 max-snapped or ~100+ average-snapped file picks,
and the matcher then returns `"none"` → fresh duplicate upload. Probing the
rendered file **is** materially safer and the seam exists
(`service.ts:1011-1019` budgeted probe over an already-injected
`MediaRunner`, `media.ts:124`); probing only on the session-expired branch
with pick-sum as the 0-fallback is cheap and removes the failure mode.

**Q2 — Adoption safety.** The anchor separates only uploads published before
`lastProgressUpdatedAt − 5 min` (`upload.ts:313`). Two same-day, same-title,
similar-duration reels: if the second published after that bound (the normal
case when a retry is pending), **both match → ambiguous refusal** — safe,
fail-closed. False adoption requires exactly one match where that one is an
impostor, i.e. the true video filtered out by F1's duration gap, a Studio
rename, the 50-newest candidate cap (`youtube-api.ts:393`), or F2's
`publishedAt`-semantics miss. Old session record (days later): the window
widens to everything since last progress with no upper bound, so separation
from intervening same-title uploads is gone and safety rests entirely on the
ambiguity fail-closed plus the matcher filters — see F2 for the compound
scenario and the unverified `publishedAt` assumption. Titles are also rebuilt
at retry time from current proposal/review (`service.ts:1985-1992`), so an
intervening title re-draft excludes the true video the same way.

**Q3 — Lane semantics.** Mostly verified, one direction defective:
*Transform never superseded by a later normal write's execution* — ✔ piggyback
guard `!newer.transform` (`durable-write.ts:244`) and the transform branch
short-circuits supersede entirely (`:234-242`); a normal write queued before
a transform executes first with its own bytes. *Transform vs transform* — ✔
each is pushed separately (`:171`) and runs serially in order. *Waiters
resolve only after own bytes land* — ✔ pump resolves after `execute` awaits
the performer (`:205-208`, `:240`). *`flushDurableWrites` drains transforms*
— ✔ loop over `inflight` plus lane re-pump (`:176-193`); queued transforms
execute and are awaited. **Defect:** a normal write enqueued while a
transform is still *queued* coalesces into it at enqueue time
(`:134-143`, missing `!tail.transform`) — its bytes never land yet its waiter
resolves (F3, empirically probed). Any interleaving where a stale snapshot
lands after a transform: yes at the lane level — a normal write arriving
while the transform is inflight is a separate job that lands after it. In
production `review.json` this is unreachable only because no caller uses
normal writes there anymore (Q4).

**Q4 — Migration completeness.** Complete for production. Grep of `src/`:
no `writeReview` callers in `service.ts` (import replaced with `updateReview`,
`service.ts:83`); all 13 former sites use mutators spreading lane-current
state (`:648,1497,1707,1725,1741,1752,1794,1874,1915,2299,2400,2475,2500-2502`);
the only `enqueueDurableWrite` of review bytes is inside `writeReview`
itself (`review.ts:33`); `reviewPath` appears only in `review.ts` (write/read)
and `auto-delete.ts:276` (read-only). `writeReview` (`review.ts:31-34`) is
reachable only from `tests/highlights-clip-session.test.ts:205,215` — no
production or packages/plug-in path reaches it (F5). Residual: snapshot-derived
`state` closures at four sites (F4) — verified unable to overwrite a
*published* state thanks to the transition guard
(`highlights-review.ts:147-166`).

**Q5 — `clearUploadSession` ordering.** Verified in both paths. Single:
`await updateReview(...)` at `service.ts:1874`, then
`await clearUploadSession(dir)` at `:1887`. Multi: `updateReview` at `:1915`,
clear at `:1923`. Because the transform waiter resolves only after its bytes
land (Q3), the videoId is in `review.json` before `upload.json` is removed.
Adoption path is equivalent: it awaits the pending progress write then awaits
an explicit `writeUploadSession` carrying the adopted `videoId`
(`service.ts:2079-2080`, mirroring the success path `:2098-2099`) before
returning to thumbnails → publish transform → clear; a crash in between
resumes via the `record.videoId` short-circuit (`:1866`, `:1909`). Note
`clearUploadSession` itself is an out-of-lane `fs.rm` (`upload.ts:459-461`),
but at both publish clears no session write is pending — success and adoption
both await their final writes first. (The mismatch/expiry clears at
`:2038`/`:2089` precede any fresh upload and carry no videoId loss.)

**Q6 — Null-session gate.** Confirmed. `session` is non-null only when a
record exists and its `totalBytes` matches the reel (`service.ts:2037`);
reconciliation is inside `if (session)` (`:2072`). A brand-new (null) session
reporting session-expired skips reconciliation entirely, clears, and restarts
fresh (`:2089-2090`) — it can never adopt an older upload, including when the
fresh restart itself expires (falls to the throw at `:2092`, no second
reconcile, no loop). A totalBytes-mismatch record likewise gets `session =
null` (and its stale `updatedAt` anchor at `:2044` is computed but unused).

## Verified as holding (one line each)

- Upload client reports `videoId` on all three completion progress reports before resolving: `youtube-upload.ts:108,127,140`.
- Service persists completion `videoId` into `upload.json` in the same write as confirmed bytes: `service.ts:2052-2064`.
- Resume-with-videoId short-circuit prevents re-upload after a crash post-completion: `service.ts:1866` (single), `:1909` (multi).
- Exactly-one match adopts with no fresh upload; zero starts fresh; ambiguous/throw refuses with plain words and never uploads fresh: `service.ts:2076-2090`, `2114-2118`.
- Transform reads lane-current on-disk bytes at execution (ENOENT → null) and writes through the performer: `durable-write.ts:234-242,253-261`.
- Normal write already executing is not superseded by a queued transform: `durable-write.ts:244`.
- Transform waiters resolve only after their own bytes land; order preserved transform-before-later-write (inflight case): test `durable-write.test.ts` green + probe.
- `flushDurableWrites` drains queued and executing transforms: `durable-write.ts:176-193`.
- `updateReview` stamps `updatedAt` and returns the landed review; mutators see lane-current parse with draft fallback: `review.ts:44-65`.
- Export/publish race through the lane keeps both writes (publish state/videoId and export stamp): targeted lane test green.
- Single and multi publish share `uploadReelWithMetadata`, so reconciliation covers both: `service.ts:1993,2022`.
- Null-session expiry takes the pre-existing clear-and-restart path and cannot adopt: `service.ts:2037,2072,2089-2090`.
- `clearUploadSession` runs only after the awaited publish transform in both paths; adoption persists videoId equivalently before thumbnails: `service.ts:1874-1887,1915-1923,2079-2080`.
- No production `writeReview`/`enqueueDurableWrite` path to `review.json` remains; kept export is test-only: `review.ts:31-34`, grep of `src/` + `packages/`.
- Targeted suites for BF2 (publish, lane, durable-write, youtube-upload, ms7) pass: 80/80.
