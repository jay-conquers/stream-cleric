# Run report — Phase 5 Wave 5.3: hosted job, file sources

Branch: `wave/phase5-53-hosted-file-job` (off `d0b64da`, the Wave 5.1 merge).
Not pushed; no pull request opened. Commits are WIP milestones on the branch.

## What shipped

**1. Client job routes** (`src/main/cantrip/client.ts`)

- Typed `preflight`, `submitJob`, `requestUploads`, `completeUpload`, `getJob`,
  `getCandidates`.
- Raw `downloadJson(url)` / `uploadFile(url, filePath, sizeBytes)` for presigned
  URLs. Both carry **no Authorization header** and never use the Cantrip base
  URL; a file whose bytes no longer match the fingerprint size is refused
  before any PUT.
- Every job route takes its bearer from an `accessToken` provider. The
  `CantripService` supplies it through the existing `CantripTokenManager`; the
  refresh token never leaves the service/vault and the client never sees it.
- `CantripApiError` now carries `extras` — the server's JSON error body minus
  `error`, verbatim — beside status, code, and route.
- Preflight's body is the wire manifest itself, with no wrapper. Submit is
  `{ quoteId, clientReference }`; uploads are `{}`.

**2. Entitlement on the status view**

- `CantripStatus` (linked) gains `hostedJobsEntitled`.
- `hostedJobsEntitled(subscription)` in `src/shared/cantrip.ts`:
  `status ∈ {trialing, active, past_due}` **and**
  (`tier === "max"` or `counts.includedGranted > 0`). Case/whitespace tolerant.
  The server remains the authority; preflight/submit refusals still surface by
  name.

**3. Prep pipeline** (`src/main/cantrip/prep.ts`, `hosted-prep-record.ts`)

- Per file source: probe → scan (`scanSignals`) → signals-only shortlist
  (`buildShortlist` with an empty transcript, the recording's saved signals,
  and the same content-start clamp/exclusion the local shortlist applies).
- Candidate ranges padded by `CLIP_PAD_SEC` (`planBundleRanges`), overlaps
  merged, tiles cut with the shared `intermediateArgs`, concatenated with the
  shared `concatReel`/`concatArgs` into one `hosted-bundle.mp4`.
- Emits the segment map `[{objectStartSec, objectEndSec, sourceStartSec,
  sourceEndSec}]` and the fingerprint `{sizeBytes, probeHash: hex sha256 of the
  bundle bytes, durationSec}`.
- Idempotent: `hosted-prep.json` records the fingerprint and map; a bundle is
  reused only when its bytes still hash to `probeHash` and its size still
  matches. Bytes on disk are the authority.
- A quiet source returns `{quiet: true}`, no bundle.
- A bundle over 1 GB is refused by source name (size and cap in the message)
  before preflight, and the oversized file is removed.

**4. Hosted orchestrator** (`src/main/cantrip/hosted.ts`, `hosted-sidecar.ts`)

- `prepareHostedRun(input)`: create run without starting the runner → prep every
  file source → build the wire manifest with prep fingerprints and
  `keptKeys` (wired through; empty in this wave) → `POST /jobs/preflight` →
  park `hosted.json` at `awaiting-confirmation` → return the quote view
  (per-source fresh/kept, counts, total upload bytes, rough minutes at 10 Mbps,
  quiet sources).
- All sources quiet: refuse by name (“No candidate moments found in …”) and
  discard the prepared run.
- `confirmHostedRun(runId)`: submit with `clientReference = runId` (skipped when
  the sidecar already has a job id; a lost submit is replay-safe) → request
  uploads → PUT each bundle with up to 2 network retries → complete each object
  → persist `uploaded` after completion → poll `GET /jobs/:id` (~5 s, backing
  off on network failure, never failing the run) → on `awaiting_selection`,
  download every envelope, translate candidates/transcript/scan from object
  time to source time, write the local `transcript.json` / `scan.json` /
  `candidates.json` shapes, merge the root shortlist for multi-source runs,
  advance `source`/`transcribe`/`scan`/`shortlist` and land the local prep-style
  success report.
- Candidate ranges crossing a seam map to the union source range; transcript
  segments crossing a seam are clamped to the seam; words are clamped with them.
- Terminal server states (`failed`, `cancelled`, `expired`, and `completed` if
  already there) stop the poll and land on the run report/view honestly.
- Restart recovery: `reattachHostedRuns()` (runtime start) re-reads
  non-terminal sidecars, asks the server for the job, resumes missing uploads
  from the flags, and re-fetches candidates when an `awaiting_selection` job’s
  local artifacts are missing.
- `abandonHostedRun(runId)` aborts a poll, lands a cancelled report, and removes
  the run through the existing store discard path.

**5. Run view**

- `HighlightsRunView.hosted?: { jobId, stage, detail }`, merged additively by
  `HighlightsService.getRun`/`listRuns` from `hosted.json`. No existing field
  changes. The run card renders the hosted stage line when the block exists.

**6. Start UI + IPC**

- Destination choice (“Process on: This PC / Cantrip”) renders only when Cantrip
  is linked and `hostedJobsEntitled`, and only for a file-only selection. A
  mixed file + past-stream selection resolves to This PC and hides the choice
  (no dead control, no apology copy).
- Single file and compilation-of-files route to `prepareHostedRun` when Cantrip
  is chosen; the quote panel shows per-source fresh/kept, total counts, upload
  size, and a clearly labelled rough upload time, with Start / Cancel.
- Cancel abandons via the discard path.
- New validated channels: `app:cantrip-prepare-hosted`,
  `app:cantrip-confirm-hosted`, `app:cantrip-abandon-hosted`, exposed on the
  typed bridge and preload. `tests/window-ipc.test.ts` updated (253 channels).

**7. Tests**

- `tests/cantrip-hosted-client.test.ts` — exact job-route bodies, error
  code+extras, no-Authorization presigned PUT/GET, size-mismatch refusal,
  entitlement matrix.
- `tests/cantrip-hosted-prep.test.ts` — padding/overlap merge, fingerprint =
  sha256 of produced bytes, idempotent reuse, re-cut on changed bytes, quiet,
  1 GB refusal, content-start exclusion.
- `tests/cantrip-hosted-translate.test.ts` — object→source ranges, seam union,
  segment clamp, word clamp, scan translation.
- `tests/cantrip-hosted-orchestrator.test.ts` — prepare→quote numbers,
  confirm→submit (`clientReference = runId`), uploads, poll→awaiting_selection,
  local-shaped source-time artifacts, step advancement, second confirm no
  second job, upload retry after network failure, restart re-attach without
  re-upload, all-quiet discard, terminal stop, and sidecar view merging with the
  startup reconcile skip.
- `tests/cantrip-hosted-start.test.ts` — destination hidden unless
  linked+entitled, hidden for mixed selections, quote panel numbers, hosted run
  card line, Start → confirm.

## Run-creation mechanism, and why

`HighlightsService.createHostedRun(sourcePaths)` builds file sources with
`runner.fileSourceFor(path)` (the one start-time derivation the local doors use)
and calls the job store's existing `createRunFromSources`, then returns the
manifest without invoking `runner.execute`. The orchestrator receives that
method as its `createRun` dependency. This is the same manifest machinery the
local single-file and compilation doors use; nothing about the v3 manifest or
the store was forked. The hosted state lives only in `hosted.json`.

The one store change is additive: `reconcileInterruptedRuns` accepts an optional
`skip(runId)` predicate. `HighlightsService.reconcileAtStartup` uses it to leave
a non-terminal hosted sidecar alone **when a grant is loaded**, so the
orchestrator can re-attach instead of the watchdog marking the run interrupted.
Without a grant the run cannot resume, so it takes the ordinary interrupted path.

## Deviations / calls the coordinator should know

1. **Upload-completion body.** The brief says to follow the shipped handler, but
   no job-upload handler exists in this repo (this branch only contains the
   desktop client and the local/worker seams). I used the fields the uploads
   response declares: `POST /jobs/:id/uploads/complete` with
   `{ key, objectKey }`, once per object. If the shipped handler names them
   differently (e.g. an `objects` array or `checksum`), only
   `CantripClient.completeUpload` and its test need to change.
2. **Quiet sources.** A quiet source has no bundle, so it is excluded from the
   wire manifest and from uploads, while staying in the run’s source list. It is
   reported in the quote with `quiet: true`, listed in `quietSources`, and on
   ingest gets empty local `transcript.json` / `scan.json` / `candidates.json`
   so review shows it as a quiet source. The quote view model therefore has two
   additive fields (`quietSources`, per-source `quiet`) beyond the brief’s list.
3. **Preflight refusal handling.** On a refusal the prepared run is landed as
   `cancelled` with the refusal sentence, left on disk so the existing discard
   path accepts it, and never submitted. The all-quiet case is discarded
   immediately because the brief says so explicitly.
4. **Confirm is synchronous through ingest.** `confirmHostedRun` resolves after
   the job reaches `awaiting_selection` and artifacts are written (or a terminal
   state lands), so the quote panel’s Start waits through upload + transcription.
   The run card’s hosted block is what shows progress; the list poll continues.
   This was chosen for deterministic stage-1 tests and clear failure surfacing.
5. **Post-selection polling stops.** The job stays `awaiting_selection` until
   Wave 5.4 submits picks, so the poll deliberately ends there rather than
   spinning. If a resumed job is already `completed`, the run gets a success
   report even though 5.4’s results are not downloaded.
6. **Scan translation.** The brief requires candidates and transcript
   translation only. Because the envelope states all times are object time, prep
   also maps the scan’s peaks/silence/scenes into source time before writing the
   local `scan.json`; otherwise the review would hold object-time signals
   against a source-time manifest.
7. **Upload memory.** `uploadFile` reads the bundle into memory (capped at 1 GB)
   rather than streaming it. This keeps the raw helper simple and lets it verify
   the bytes against the fingerprint size; a streaming PUT is an easy follow-up
   if the coordinator prefers it.
8. **No 5.4 work.** Picks submission, result download, reel assembly,
   convert-to-local, cancel-on-Cantrip, Twitch VOD sources, and pool/kept sync
   are not built.

## Gates (final)

Run on this machine, branch tip after the last WIP commit and test-stub fix:

| Gate | Result |
| --- | --- |
| `npm run build` | exit 0 (existing large-chunk advisory only) |
| `npm run typecheck` | exit 0 |
| `npm run typecheck:packages` | exit 0 |
| `npm run lint` | exit 0 — **136 warnings / 0 errors** (ratchet held at 136) |
| `npm test` (run 1) | **4,458 passed / 0 failed** across 378 files |
| `npm test` (runs 2 and 3) | 4,456 passed / 2 failed across 378 files — only the two known macOS flakes: `tests/rvc-runtime.test.ts` “surfaces received and total bytes …” (download-progress timeout; passes alone, 28/28) and `tests/widget-registry.test.ts` browser 30 s Puppeteer timeout (standing waiver). |

New tests added: 42 (client 14, prep 8, translation 8, orchestrator 6,
renderer 6), plus the existing card/window-ipc updates. The suite grew from the
brief’s 4,416 baseline to 4,458.

## What to check closely

- **`completeUpload` body shape** against the shipped server handler (deviation
  1). This is the only server contract I could not read from this repo.
- **Quiet-source flow**: exclusion from the wire manifest, quote reporting, and
  empty local artifacts (deviation 2). Confirm the server is content with a
  file-only job whose manifest omits a quiet source while the run still lists it.
- **Startup reconcile skip**: only skips a non-terminal sidecar while a Cantrip
  grant is loaded; no grant means interrupted. Check that this is the intended
  honesty boundary.
- **Seam semantics**: candidate union across tiles vs transcript clamp to the
  seam. The tests pin both; confirm they match the worker’s envelope generation.
- **Quote gating**: the destination control must remain absent byte-for-byte when
  unlinked, unentitled, or the selection includes a VOD. The renderer derives the
  effective destination during render rather than resetting state in an effect
  (avoids a lint warning).
- **Sidecar contents**: no token, no platform credential, no model key. It holds
  a local bundle path, which never enters a request body.

---

## Sendback 1

Coordinator audit fixes on `wave/phase5-53-hosted-file-job`. Everything else in
the wave was accepted as built and is unchanged.

**1. `completeUpload` posts `{ sourceKey }`.**

`CantripClient.completeUpload(jobId, sourceKey)` now sends exactly
`{ sourceKey }` to `POST /jobs/:id/uploads/complete`, one call per uploaded
object as before. `HostedJobClient` carries the same signature and the upload
loop passes the presigned target's source key (`target.key`).
`tests/cantrip-hosted-client.test.ts` pins the exact body. The uploads request
body stays `{}` — the handler reads optional `body.declarations`, so file-only
jobs need nothing there.

**2. Confirm no longer blocks through upload and transcription.**

`confirmHostedRun(runId)` submits the job when needed, persists the job id, arms
a service-owned background drive, and resolves as soon as the job exists. The
drive is the existing sequence — uploads with retries and sidecar flags → poll
→ candidates ingest — unchanged in behaviour, now held in a per-run drive map.
`reattachHostedRuns()`/`resumeHostedRun()` resume through the same
`startDrive` entry point. `hostedDrive(runId)` exposes the in-flight promise and
`awaitHostedRun(runId)` waits for it; those are the test/diagnostic handles.

The quote panel already closes on confirm resolution and the run card's hosted
block remains the progress surface. The orchestrator suite now holds the PUT,
asserts `confirmHostedRun` resolves while the drive is still running, releases
the upload, awaits the drive, and then verifies the full leg landed its
artifacts, steps, report, and candidate/transcript translation.

**3. A server-`completed` job is not a local success.**

`finishHostedRun` now special-cases `completed`: it writes only the hosted
stage (`completed`) with the detail “Finished on Cantrip — the reel download is
the next step.” It writes no success report and does not advance the manifest
past the shortlist step, so the run does not present as a finished local
render. Wave 5.4 owns result download. A new orchestrator test covers this:
the manifest has no report, transcribe/shortlist are not marked done, and the
run view reports `hosted.stage === "completed"` with a non-success status.

**Gates (sendback tip)**

| Gate | Result |
| --- | --- |
| `npm run build` | exit 0 (existing large-chunk advisory only) |
| `npm run typecheck` | exit 0 |
| `npm run typecheck:packages` | exit 0 |
| `npm run lint` | exit 0 — **136 warnings / 0 errors** (ratchet held at 136) |
| `npm test` | **4,459 passed / 0 failed** across 378 files — no flakes on this run; the two known macOS flakes (rvc-runtime, widget-registry) are waived and did not fail here |

The suite grew by one test (the completed-job regression), from 4,458 to 4,459.
