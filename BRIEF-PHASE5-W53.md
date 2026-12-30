# BRIEF — Phase 5 Wave 5.3: Hosted job, file sources — prepare, quote, upload, candidates (stream-cleric)

You are building in the stream-cleric repo (Electron desktop app), on branch
`wave/phase5-53-hosted-file-job` (already checked out at main `d0b64da`, which
includes Wave 5.1's Cantrip client/grant/hosting card). Design source: the
coordinator's `phase5-design-breakdown.md` §3.4; the operative requirements
are restated here in full.

## What this wave ships

The first half of the hosted highlights job for **file sources**: destination
choice at job start, the segment prep pipeline, preflight quote + start
confirmation, submit, resumable upload, status polling, and candidates ingest
into the shipped desktop review. Picks submission, result download, reel
assembly, convert-to-local, and cancel are Wave 5.4 — do not build them.
Twitch VOD sources are Wave 5.5; pool sync/kept claims are Wave 5.6.

## Server contracts (shipped control plane — use exactly)

All job routes take `Authorization: Bearer <access token>` from the Wave 5.1
token manager (grant scopes noted). Errors are `{ error: "<code>", ...extras }`.

- `POST /jobs/preflight` (jobs:submit) — body is the wire manifest
  `{ sources: [{ key, source }] }` produced by `toWireManifest` in
  `src/shared/highlights-wire.ts`. → `{ quoteId, countsNeeded,
  sources: [{ key, freshOrKept, mediaSeconds, keptClaimRejected? }], expiresAt }`.
  Refusals include 422 validation and the denylist rejection.
- `POST /jobs` (jobs:submit) — `{ quoteId, clientReference }` → JobView
  (201 new / 200 replay; submit is idempotent on clientReference).
  Refusals: `insufficient_counts` (extras carry the shortfall),
  `not_entitled`, `ledger_blocked`, `concurrency_cap` (extras name the two
  active job ids), quote expired/mismatch codes.
- `POST /jobs/:id/uploads` (jobs:submit) — body `{}` for file-only jobs →
  `[{ key, uploadUrl, objectKey }]` (one presigned PUT per source; the PUT
  is bound to the preflight fingerprint's sha256 + size).
- `POST /jobs/:id/uploads/complete` (jobs:submit) — per-object completion
  (check the shipped handler for the exact body field names and follow it).
- `GET /jobs/:id` (jobs:results) → JobView `{ id, status, sources: [{ key,
  state, counts, chargedCounts, ... }], countsCharged, releasedCounts,
  resultPrefix, materialExpiresAt, reportLines, ... }`. Statuses:
  `awaiting_media → transcribing → awaiting_selection → rendering →
  completed`, plus `awaiting_ledger`, `returning`, `failed`, `cancelled`,
  `expired`.
- `GET /jobs/:id/candidates` (jobs:results, Wave 5.2) →
  `{ jobId, sources: [{ key, downloadUrl, expiresAt }] }`, or 409
  `candidates_not_ready` with the job status in extras. The download is the
  worker's envelope JSON: `{ protocol: 1, unitId, jobId, sourceKey,
  stage: "transcribe", transcript: { segments }, scan, candidates:
  { candidates, quiet } }` — all times in **media-object time**.
- Media objects are capped at 1 GB server-side (413 `media_too_large`).
- The subscription summary (`GET /grants/me/subscription`) now carries
  `counts { available, balance, includedGranted, includedRemaining,
  packBalance, reserved }` beside `status`/`tier`/`current_period_end`.

## Key facts about this repo (verified)

- Manifest is version 3. `toWireManifest(manifest, { fingerprints, keptKeys })`
  already exists; a file source needs a registered fingerprint
  `{ sizeBytes, probeHash, durationSec }` or translation throws.
- The local shortlist input is scan (peaks/silence/scenes) + transcript +
  optional recorded signals (`runner.ts` `buildSourceCandidates`); with no
  transcript the run is the existing signals-only `noTranscript` mode.
  `buildShortlist` lives in `src/shared/highlights-shortlist.ts`;
  `scanSignals` in `src/main/highlights/scan.ts` is shared with the worker.
- Per-source artifacts live in the dirs `src/main/highlights/source-artifacts.ts`
  resolves; local shapes are `transcript.json { segments }`, `scan.json`,
  `candidates.json { candidates, quiet }`. Review/selection read those shapes
  and work in **source time**.
- Clip geometry constants live in `src/main/highlights/clips.ts`
  (`CLIP_PAD_SEC = 5` etc.). ffmpeg cut/concat arg builders are shared with
  the worker render path — reuse them; do not invent parallel builders.
- The Wave 5.1 surfaces to extend: `src/main/cantrip/client.ts`,
  `src/main/cantrip/service.ts`, `src/main/ipc/cantrip.ts`,
  `src/shared/cantrip.ts`, the hosting card. Grant custody rules from 5.1
  stand (refresh token only in the vault file; the client never reads
  platform credentials or the model key).

## Deliverables

1. **Client job methods** (`client.ts`): typed `preflight`, `submitJob`,
   `requestUploads`, `completeUpload`, `getJob`, `getCandidates` (plus a
   raw `downloadJson(url)` / `uploadFile(url, filePath, sizeBytes)` pair the
   orchestrator uses for presigned URLs — uploads/downloads to presigned
   URLs carry NO Authorization header and NO Cantrip base URL). Every
   method obtains its token through the existing token manager. Server
   error codes + extras ride `CantripApiError` verbatim.
2. **Entitlement on the status view**: the linked `CantripStatus` gains
   `hostedJobsEntitled: boolean`, derived in the service from the
   subscription summary: entitled ⇔ status ∈ { trialing, active, past_due }
   AND (tier === "max" OR counts.includedGranted > 0). (The ledger grants
   included counts only for Max or the highlights add-on, so the count —
   not tier-string guessing — is the signal. The server remains the
   authority: preflight/submit refusals surface by name regardless.)
3. **Prep pipeline** (`src/main/cantrip/prep.ts`): for one file source of a
   run, using the run's own dirs and the shared machinery —
   probe → scan (`scanSignals`) → signals-only shortlist: `buildShortlist`
   over the scan with an empty transcript, the recorded signals for the
   source where the local pipeline would read them, and the same
   content-start exclusion the local shortlist applies (mirror
   `buildSourceCandidates`' inputs; no local Whisper — transcription is
   the hosted job's work) → candidate ranges padded by `CLIP_PAD_SEC`,
   overlapping ranges merged → tiles cut from the recording with the shared
   ffmpeg builders → concatenated into ONE bundle file in the source's
   artifact dir → a **segment map** `[{ objectStartSec, objectEndSec,
   sourceStartSec, sourceEndSec }]` and the bundle **fingerprint**
   `{ sizeBytes, probeHash: <hex sha256 of the bundle bytes>, durationSec }`.
   - A source with zero candidates is reported quiet (no bundle).
   - If a bundle would exceed 1 GB, prep refuses that source by name
     before any preflight (state the size and the cap).
   - Prep is idempotent: an existing bundle + segment map whose fingerprint
     still matches the bytes on disk is reused, never re-cut.
4. **Hosted orchestrator, stage 1** (`src/main/cantrip/hosted.ts` +
   sidecar): a hosted run is an ordinary local run whose stages the
   orchestrator drives. Create it through a new service-level path that
   builds the same manifest the local doors build (single-file start and
   compilation inputs; file sources only in this wave) WITHOUT starting
   the local runner; park it with a sidecar file `hosted.json` in the run
   dir carrying `{ jobId, clientReference, stage, quote, sources: { [key]:
   { segmentMap, fingerprint, bundleFile, uploaded } } }`. The v3 manifest
   itself gains no hosted fields.
   - `prepareHostedRun(input)`: create run → prep every source → build the
     wire manifest via `toWireManifest` (fingerprints registered from
     prep; `keptKeys` empty in this wave — pool sync lands in 5.6; wire
     the parameter through) → preflight → return a quote view model:
     per-source `{ key, freshOrKept, mediaSeconds, keptClaimRejected? }`,
     `countsNeeded`, total upload bytes (sum of bundle sizes), and a rough
     upload estimate in minutes at an assumed 10 Mbps uplink, labeled
     rough. If every source is quiet, refuse by name ("no candidate
     moments found") and discard the prepared run. Preflight refusals
     surface verbatim (code + extras) and leave the prepared run
     discardable, not submitted.
   - `confirmHostedRun(runId)`: submit with `clientReference = runId`
     (a retried confirm is the same job) → request uploads → PUT each
     bundle (no auth header; per-object retry: up to 2 retries on network
     failure, the sidecar's `uploaded` flags persist each completion) →
     complete each object → poll `GET /jobs/:id` every ~5 s.
   - On `awaiting_selection`: fetch the candidates list, download each
     envelope, translate candidates AND transcript segments from object
     time to source time through the segment map (a range crossing a tile
     seam maps to the union source range; a segment crossing a seam is
     clamped to the seam), and write `transcript.json`, `scan.json`,
     `candidates.json` into the source's artifact dir in the exact local
     shapes. Advance the run's manifest steps the way the local runner
     marks transcribe/scan/shortlist complete, so the shipped review,
     brains, and selection open on this run unmodified. Sidecar stage →
     `awaiting-selection`.
   - Poll discipline: network failures back off and never fail the run;
     server terminal states (`failed`, `cancelled`, `expired`) stop the
     poll and land on the run's report/view honestly (full handling of
     failure lines is 5.4; this wave must at minimum stop and surface the
     state, not spin forever).
   - **Restart recovery**: on service start, runs with a sidecar in a
     non-terminal stage re-attach: read the job from the server (the
     server is the source of truth) and resume — uploads resume from the
     sidecar's flags, an `awaiting_selection` job re-fetches candidates
     when the local artifacts are missing.
5. **Run view**: `HighlightsRunView` gains an optional additive `hosted`
   block `{ jobId, stage, detail }` sourced from the sidecar, merged by
   the service in `getRun`/`listRuns` without changing existing fields.
   Stages this wave: `preparing`, `awaiting-confirmation`, `uploading`
   (detail names sources done/total + MB left), `transcribing`,
   `awaiting-selection`, plus terminal passthrough. The run card renders
   the hosted stage line when the block is present (follow the card's
   existing step/status rendering; no new page).
6. **Start UI + IPC**: in the Highlights start area, a destination choice
   ("Process on: This PC / Cantrip") rendered ONLY when the Cantrip status
   is linked AND `hostedJobsEntitled` — otherwise the start area is
   byte-for-byte the shipped one. When Cantrip is chosen and the user
   starts a file-source run (single file or compilation of file sources),
   route to `prepareHostedRun` and show the quote in a confirmation panel
   following the app's existing confirmation patterns: per-source counts
   (fresh vs kept named), total counts, upload size, rough upload time,
   and Start / Cancel. Start → `confirmHostedRun`; Cancel → abandon
   (discard the prepared run through the existing discard path). VOD or
   mixed selections with Cantrip chosen: the choice is not offered for
   those selections in this wave (file sources only — the tile flow is
   5.5); do not show dead controls or apology copy.
   IPC (validated args, house discipline): `app:cantrip-prepare-hosted`,
   `app:cantrip-confirm-hosted`, `app:cantrip-abandon-hosted`. Extend the
   typed bridge like the 5.1 channels.
7. **Tests** (vitest, house style; fake fetch + stub media runner + temp
   dirs; no network, no real ffmpeg needed beyond the repo's existing
   stub patterns):
   - Client: exact request shapes for the job routes (the preflight body
     IS the wire manifest), refusal code+extras mapping, presigned
     upload/download carry no Authorization header.
   - Entitlement derivation: the status/tier/counts matrix.
   - Prep: segment-map construction from canned candidates (padding,
     overlap merge), fingerprint = sha256 of the produced bundle bytes,
     idempotent reuse, quiet source, 1 GB refusal.
   - Translation: object→source for candidates and transcript segments,
     seam-crossing union/clamp cases.
   - Orchestrator end-to-end against a scripted fake server:
     prepare→quote numbers, confirm→submit (clientReference = runId;
     a second confirm does not create a second job), uploads complete,
     polling reaches awaiting_selection, envelopes land as local-shaped
     artifacts with source-time ranges, manifest steps advanced; upload
     retry after a network failure; restart re-attach at
     awaiting_selection without re-uploading.
   - Renderer: destination choice hidden unless linked+entitled; quote
     panel renders counts/size/rough time; VOD selection shows no Cantrip
     choice.

## Hard rules (stop and report if any seems to block you)

- No platform credential, model key, or local path in any request body —
  the wire manifest is the only source description that leaves the machine.
- The full recording never leaves the machine; only prep's bundle uploads.
- The refresh token stays in the vault file; sidecars and manifests never
  carry it (or any token).
- No Settings slice, no MCP changes, no new dependencies without flagging.
- If the local runner's run-creation seams genuinely resist a
  create-without-starting path, report the exact resistance in the run
  report rather than forking the manifest machinery silently.

## Gates

`npm run build` · `npm run typecheck` · `npm run typecheck:packages` (if the
repo defines it) · `npm run lint` (136-warning ratchet — do not raise) ·
`npm test` full suite (baseline 4,416 tests with the one known
widget-registry browser flake, which also fails on unmodified main on this
machine — report counts exactly as they come out).

## Working rules

- Commit WIP at milestones on `wave/phase5-53-hosted-file-job`. Do NOT
  push, do NOT open a PR — the coordinator audits, pushes, opens the PR.
- Run report to `RUN-REPORT-PHASE5-W53.md` in the repo root: what shipped,
  the run-creation mechanism you used and why, deviations, gate results
  with counts, and what the coordinator should check closely.
