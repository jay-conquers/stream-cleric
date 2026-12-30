# BRIEF — Phase 5 Wave 5.4: Hosted job, second half — picks, render, return, convert-to-local (stream-cleric)

You are building in the stream-cleric repo (Electron desktop app), on branch
`wave/phase5-54-hosted-return` (already checked out at main `3426c86`, which
includes Waves 5.1 and 5.3). Design source: the coordinator's
`phase5-design-breakdown.md` §3.4; the operative requirements are restated
here in full.

## What this wave ships

The second half of the hosted file-source job: picks submission from the
shipped desktop review, render polling, result download + local reel
assembly, the completed run-card hosted states, convert-to-local, hosted
cancel, and honest failure/refund/gap surfacing. Wave 5.3 shipped prepare →
quote → confirm → upload → candidates ingest into review; this wave starts
where it stopped (the drive, the sidecar, and `awaiting-selection`).

## Server contracts (shipped control plane — verified in its source)

- `POST /jobs/:id/picks` (jobs:submit) — body `{ picks: [{ sourceKey,
  startSec, endSec }] }`, times in **media-object time**. → JobView.
  Identical re-send is a no-op success; different picks after approval →
  409 `already_approved`; a pick outside the shortlisted range → 422
  `pick_out_of_range` with the source named in extras.
- `POST /jobs/:id/cancel` (jobs:submit) — → `{ job, chargedSources,
  releasedCounts }`.
- `GET /jobs/:id/result` (jobs:results) — `{ jobId, status, resultPrefix,
  releasedCounts, sources: [{ sourceKey, outcome, counts, resultRef,
  downloadUrl }], gaps }`. `downloadUrl` is a presigned GET for the
  rendered segment, present only on rendered lines (Wave 5.2).
- `GET /jobs/:id` (jobs:results) — JobView with per-source
  `{ state, counts, chargedCounts }`, `countsCharged`, `releasedCounts`,
  `materialExpiresAt`, `reportLines`.
- Job lifecycle from here: `awaiting_selection → rendering → completed`,
  with `failed` / `cancelled` / `expired` terminals. Counts debit per
  source at render-queue entry; a Cantrip-side failure refunds with the
  job's report lines as the record.

## Key facts about this repo (verified)

- The review flow is `HighlightsService.approve(runId)` →
  `renderFinal(runId)` → `runner.renderFinal(runId)`, with the review
  state machine (`transitionReview`) landing `rendered` only when the
  render step completes. `approve()` also calls `assertClipsReady` — for
  hosted runs the media readiness is the server's uploaded state, not
  local clip tiles; handle that gate for hosted runs without weakening it
  for local ones.
- The selection lives in `selection.json` in **source time** (written by
  the shipped review). Picks are read via the service's existing doors.
- Wave 5.3 surfaces to extend: `src/main/cantrip/hosted.ts` (the
  service-owned background drive, `hostedDrive`/`awaitHostedRun`),
  `hosted-sidecar.ts` (per-source segment maps + fingerprints + upload
  flags), `client.ts` (add `submitPicks`, `cancelJob`, `getResult` in the
  same typed style), the run view's `hosted` block, and the run card.
- The local render leaves the reel in the run dir via the shared render
  path (`src/main/highlights/render.ts`); the hosted return must leave
  the run dir in the same shape so review/publish (HL6) proceed
  identically.

## Deliverables

1. **Picks submission** — when a hosted run is at `awaiting-selection`
   and the user approves the review, the render door routes to the
   orchestrator instead of the local runner:
   - Read the approved selection (source time, per source) → translate
     each pick source→object through the sidecar's segment map.
   - A pick not fully covered by uploaded material is refused **before
     any server call**, by name (source + the pick's range), surfaced in
     the review/run view; nothing is submitted. (The server's
     `pick_out_of_range` remains the backstop and surfaces verbatim.)
   - Submit `{ picks }` (per source in selection order). A 409
     `already_approved` on a re-drive means the picks already landed —
     treat as submitted, do not error the run.
   - The manifest's clips step advances the way the local flow marks it;
     the review state machine proceeds through the existing doors — the
     hosted render replaces `runner.renderFinal` for hosted runs, and
     `rendered` lands only when the reel is on disk locally.
2. **Render drive** — the background drive continues: poll the job
   through `rendering`; on `completed`, `GET /jobs/:id/result`, download
   each rendered line's segment via its `downloadUrl` (no auth header),
   and assemble the run's reel with the shared local concat path into
   the run dir exactly where a local render leaves it.
   - **Assembly order**: per-source segments are concatenated in the
     order of each source's first pick in the approved selection;
     within a source, pick order is preserved. If the selection
     interleaves sources, the hosted reel groups picks by source — when
     (and only when) that changes the audible order, the run's report
     says so in plain words ("Cantrip renders each recording's picks
     together, so this reel groups picks by recording"). Never change
     the order silently.
   - Advance the manifest's render step, land the run report from the
     server's own record: per-source outcome + counts charged, gaps
     named (a source in `gaps` is not in the reel and the report says
     which and why from the result lines), released counts, and
     `materialExpiresAt` ("Cantrip keeps the working files until …").
   - A job with every source in gaps fails the render honestly (no reel,
     review stays un-rendered, report carries the lines).
3. **Run-card hosted states, completed set** — extend the `hosted`
   block/stage rendering from 5.3: `rendering` ("Rendering on Cantrip"),
   `downloading` ("Downloading your reel"), terminal states with the
   counts in the report. Failure terminals (`failed`, `cancelled`,
   `expired`) land the run's report with the server's per-source
   outcomes and charged/released counts — a refunded source reads as
   refunded, never as a silent disappearance.
4. **Convert-to-local** — offered on the run card for every non-terminal
   hosted state (and at `awaiting-selection`): a confirm that names any
   already-debited counts from the current job view (those stay debited;
   the undebited reservation releases). On confirm: `POST /jobs/:id/cancel`,
   mark the sidecar converted (the hosted block leaves the run view),
   and hand the run to the local pipeline at the step its artifacts
   support — candidates already ingested → resume from the clips step;
   otherwise from the start — through the local runner's existing
   resume/retry doors, not a forked executor. The run then behaves as a
   local run in every respect.
5. **Hosted cancel** — the existing cancel door on a hosted run routes
   to the orchestrator: cancel the server job, stop the drive, land the
   run cancelled with the cancel result's charged/released counts in the
   report. A purely local prepared-but-unsubmitted run cancels exactly
   as 5.3's abandon does.
6. **Restart recovery, post-selection stages** — re-attach (5.3's
   mechanism) now also covers: picks submitted / `rendering` (resume the
   poll), `completed` without a local reel (download + assemble), and a
   locally assembled reel whose manifest step didn't persist (do not
   re-download or re-charge — the job view + result are the truth;
   assemble from what is on disk or re-download the segments, never
   re-submit picks).
7. **Tests** (vitest, house style; scripted fake server as in 5.3):
   - Picks translation: source→object per source incl. seam cases;
     uncovered pick refused by name with zero server calls; covered
     picks submitted in selection order with exact body.
   - `already_approved` re-drive treated as submitted; server
     `pick_out_of_range` surfaces verbatim.
   - Render drive: polling through rendering → result download →
     assembly order (first-pick source order; within-source order) →
     reel on disk at the local render's location → manifest/review
     land `rendered`; interleave case writes the grouping sentence;
     gap source named and absent from the reel; all-gaps fails honestly.
   - Report mapping: counts per source, released counts, expiry line.
   - Convert-to-local: confirm data names debited counts; cancel called;
     sidecar detached; run resumes locally at the right step for both
     artifact states.
   - Hosted cancel: server cancel + report carries charged/released.
   - Restart recovery at rendering and at completed-not-downloaded;
     no picks re-submission on any recovery path.

## Hard rules

- No platform credential, model key, or local path in any request; picks
  are ranges on the wire manifest's source keys only.
- Never re-submit picks or re-charge on a recovery path; the server's
  idempotency is a backstop, not the plan.
- The refresh token stays in the vault file; sidecars/manifests never
  carry it.
- No Settings slice, no MCP changes, no new dependencies without
  flagging in the run report.

## Gates

`npm run build` · `npm run typecheck` · `npm run typecheck:packages` ·
`npm run lint` (136-warning ratchet — do not raise) · `npm test` full
suite (baseline 4,459; report counts exactly as they come out — the two
known macOS flakes, rvc-runtime and widget-registry, are waived).

## Working rules

- Commit WIP at milestones on `wave/phase5-54-hosted-return`. Do NOT
  push, do NOT open a PR — the coordinator audits, pushes, opens the PR.
- Run report to `RUN-REPORT-PHASE5-W54.md` in the repo root: what
  shipped, the render-door seam you used and why, deviations, gate
  results with counts, and what the coordinator should check closely.
