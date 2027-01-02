# Run report — Phase 5 Wave 5.4: hosted job, second half

Branch: `wave/phase5-54-hosted-return` (off `3426c86`, the Wave 5.3 merge).
Not pushed; no pull request opened. Work is committed as WIP milestones on the
branch.

## What shipped

**1. Picks submission (`src/main/cantrip/hosted.ts`, `client.ts`)**

- `CantripClient.submitPicks(jobId, picks)` posts exactly
  `{ picks: [{ sourceKey, startSec, endSec }] }` to `POST /jobs/:id/picks`.
  Times are media-object time; only the wire manifest's source keys and ranges
  cross.
- `HostedRunOrchestrator.submitPicksAndDrive(runId)` is the hosted render door:
  - reads the approved `selection.json` in source time;
  - maps every pick source→object through that source's sidecar segment map
    (`translatePickToObject`), including a pick that crosses a seam but remains
    covered;
  - refuses an uncovered pick **before any server call**, naming the source and
    the pick's range (`… in stream.mp4 is not fully inside the material uploaded
    to Cantrip, so nothing was submitted.`);
  - submits picks in selection order;
  - treats a 409 `already_approved` as submitted;
  - lets a server `pick_out_of_range` propagate verbatim as `CantripApiError`;
  - marks the manifest's `clips` step done the way the local review flow does,
    then arms the background render drive.
- `HighlightsService.approve` validates a hosted selection through
  `hostedValidatePicks` **before** leaving `in-review`, so a refusal never
  strands an approved run. A later `pick_out_of_range` from the server still
  surfaces verbatim.

**2. Render drive and local reel assembly**

- The service-owned drive polls `GET /jobs/:id` through `rendering` (and the
  later `returning` / `awaiting_ledger` states), then on `completed` reads
  `GET /jobs/:id/result`.
- Each rendered line's presigned `downloadUrl` is fetched with
  `CantripClient.downloadFile` — no Authorization header, never the Cantrip base
  URL — into `<runDir>/reel/hosted-<source>-<n>.mp4`.
- Segments are concatenated through the shared local `concatReel` path into
  `<runDir>/reel.mp4`, exactly where a local render leaves the reel. Nothing is
  re-encoded or forked.
- Assembly order is each recording's first pick in the approved selection,
  with within-source line order preserved. When the selection interleaves
  recordings, the report says
  “Cantrip renders each recording's picks together, so this reel groups picks by
  recording.”
- The manifest's `render` step advances to `done`, the report is built from the
  server's own record (per-source outcome + charged counts, gap sources named
  with the result line's reason, released counts, `materialExpiresAt`), and
  `review.json` moves to `rendered` only after the reel is on disk.
- Every source in `gaps` fails the render honestly: no reel, `render` step
  `failed`, report `failed` with the server's lines, review stays un-rendered.

**3. Run-card hosted states**

- New stages/labels: `rendering` (“Rendering on Cantrip”) and `downloading`
  (“Downloading your reel”).
- Failure terminals (`failed`, `cancelled`, `expired`) land the report from the
  job view: per-source state (a refunded source reads “refunded”), charged
  counts, and released counts. The run card renders those source lines under
  the report summary.

**4. Convert-to-local**

- `HostedRunOrchestrator.convertPreview(runId)` returns the current job view's
  already-debited counts (`countsCharged`, plus per-source `chargedSources`),
  or an “unsubmitted” form when no job exists.
- `convertHostedToLocal(runId)`:
  - stops and quiesces the drive;
  - cancels the server job when one is live;
  - marks the sidecar `converted` (the hosted block leaves the run view and the
    startup watchdog stops re-attaching it);
  - hands the run to the local runner through its existing resume/retry door:
    ingested candidates leave the run at the local review/shortlist hand-off;
    otherwise the local pipeline resumes at its first incomplete work step.
- Run-card “Convert to local” is offered on every hosted run except the three
  failure terminals, with a confirm panel that names the already-debited counts.

**5. Hosted cancel**

- `HighlightsService.cancelRun` routes a hosted run to
  `HostedRunOrchestrator.cancelHostedRun`.
- A submitted job is cancelled through `POST /jobs/:id/cancel`; the run lands
  `cancelled` with the cancel result's charged/released counts and per-source
  states in the report.
- A prepared-but-unsubmitted run takes 5.3's abandon path exactly: cancelled
  report, sidecar terminal, store discard.

**6. Post-selection restart recovery**

- `reattachHostedRuns` / `resumeHostedRun` now cover:
  - picks submitted / `rendering` — resume the poll;
  - `completed` without a local reel — download and assemble;
  - a locally assembled reel whose manifest render step did not persist — keep
    the reel, re-read the result record, and land the manifest without
    re-downloading;
  - `completed` with the render step already done — a finished run is not
    re-attached.
- No recovery path re-submits picks. If the sidecar says picks landed but the
  server still reports `awaiting_selection`, the drive waits rather than
  re-sending.

**7. Tests**

- `tests/cantrip-hosted-return.test.ts` (new, 22 tests): translation/seam
  coverage, refusal with zero server calls, exact picks body/order,
  `already_approved`, `pick_out_of_range`, render polling → result download →
  order/assembly → local reel path → manifest/review `rendered`, interleave
  sentence, gap omission, all-gaps failure, report mapping (counts, released,
  expiry), failed-job per-source states/refund, convert preview/cancel/detach/
  both resume states, hosted cancel, unsubmitted cancel, recovery at rendering,
  completed-not-downloaded, already-assembled reel, and the service render-door
  seam (including pre-approval refusal).
- `tests/cantrip-hosted-client.test.ts`: new route tests for picks, cancel,
  result, and presigned segment download (no bearer).
- `tests/window-ipc.test.ts`: channel inventory now 255 (two convert channels).

## The render-door seam, and why

`HighlightsService` already owns the one review state machine and the
`approve → renderFinal → runner.renderFinal` path. Rather than teach the
orchestrator to drive review files or duplicate the transition guards, the
service keeps the state machine and takes four optional callbacks from the
runtime:

- `hostedValidatePicks(runId)` — validate/translate only, before `approve`
  leaves `in-review`;
- `hostedRender(runId)` — replace `runner.renderFinal` for a hosted run;
- `hostedCancel(runId)` — replace `runner.cancel` for a hosted run;
- `hostedConvert(runId)` / `hostedConvertPreview(runId)` — the convert door.

`renderFinal` still computes the guarded `approved → rendered` transition, but
on a hosted run it returns after the orchestrator has submitted picks and armed
the drive. The orchestrator lands `rendered` itself only after
`<runDir>/reel.mp4` exists. Local runs keep the exact old path. The callbacks are
closures over `runtime.hosted()`, so no service↔orchestrator construction cycle
is introduced.

Convert hands the run back through `HighlightsService.resumeLocalRun`, which is
just `runner.retryStep` — the existing resume door, not a forked executor.

## Deviations / calls the coordinator should know

1. **One result line per source.** The result contract is per-source with one
   `downloadUrl`. The assembler groups lines by source and preserves their
   order, so it still works if the server ever returns more than one line for a
   recording; the order rule is first pick per recording, then result order
   within the recording.
2. **Reel is concat-only.** The hosted return uses the shared `concatReel`
   directly and does not re-run the local two-pass loudnorm. The server's
   rendered segments are the authoritative audio; re-normalizing in the desktop
   would alter the paid output. The reel lands at the same path a local render
   uses (`<runDir>/reel.mp4`).
3. **Conversion with candidates already ingested.** The run is left at its
   local shortlist/review hand-off with its existing success report and is
   handed through the local runner's resume door, which is a no-op for a
   finished prep. With no candidates, the report is cleared and the local runner
   resumes at the first incomplete work step. This is the “resume from the clips
   step” intent for a file run, which has no Twitch clips phase.
4. **Report shape is additive.** `RunReport` gains an optional `hosted` block
   (`sources`, `gaps`, `releasedCounts`, `countsCharged`, `materialExpiresAt`,
   `groupedBySource`). `job-store.parseReport` reads it back, so a restart keeps
   the terminal counts instead of dropping them. No existing report field
   changed.
5. **Waiting, not re-submitting.** If a recovery finds `picksSubmitted` set but
   the server still says `awaiting_selection`, the drive waits and logs rather
   than re-sending. The hard rule wins over a possible stuck state; the server's
   idempotency is only a backstop.
6. **No new dependencies, no Settings slice, no MCP changes.**

## Gates (final)

Run on this machine at the branch tip:

| Gate | Result |
| --- | --- |
| `npm run build` | exit 0 (existing large-chunk advisory only) |
| `npm run typecheck` | exit 0 |
| `npm run typecheck:packages` | exit 0 |
| `npm run lint` | exit 0 — **136 warnings / 0 errors** (ratchet held) |
| `npm test` | **4,521 passed / 1 failed** across 382 files |

The one failure is the known waived macOS `widget-registry` browser timeout
(“checks, reviews, and confirms from the library in a browser”, 30 s
Puppeteer). An immediately preceding run of the same tip was 4,520 passed / 2
failed; the second failure was the other known waived flake,
`tests/rvc-runtime.test.ts` “surfaces received and total bytes …” (download
progress timeout). No other test failed on either run. The suite grew from the
brief's 4,459 baseline; this wave adds 26 tests (22 return + 4 client).

## What the coordinator should check closely

- **Picks cover semantics.** `translatePickToObject` requires the uploaded
  source ranges to cover the pick end to end with no gap. Confirm that matches
  the worker's bundle/segment-map generation for a pick that spans several
  candidate tiles.
- **Selection order vs server render order.** The assembler trusts the
  selection for first-pick recording order and the result lines for the
  segments. Confirm the server's per-source segment already contains that
  recording's picks in pick order; if it ever returns one line per pick, the
  grouping code handles it, but the order test should be re-read.
- **`groupedBySource` sentence.** It fires only when a recording is left and
  revisited in the approved selection (or when the first-pick order differs
  from the audible result order). Check the interleave case against a real
  multi-recording selection.
- **Cancel/convert race.** Both stop and await the in-flight drive before
  cancelling/marking converted. A long poll sleeps up to the poll interval; the
  abort is only observed on the next tick. Confirm that delay is acceptable for
  the desk.
- **Server `chargedSources` shape.** The client accepts objects
  (`{ sourceKey, counts }`) or bare source-key strings. The convert preview uses
  the job view (`countsCharged` and per-source `chargedCounts`) rather than the
  cancel body, so a differently shaped cancel response cannot corrupt the
  confirm.
- **Unsubmitted cancel returns a view for a discarded run.** The IPC returns the
  cancelled manifest so the renderer can update immediately; the next list poll
  drops it. Confirm that transient row is acceptable.
- **No secrets/paths.** Picks carry only source keys and ranges; segment
  downloads use presigned URLs; the sidecar still holds only a local bundle
  path (never sent). The refresh token remains in the vault.
