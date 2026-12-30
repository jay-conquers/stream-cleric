# RUN REPORT — Phase 4, Wave 4.2 (the worker node: F6 toolchain pin + stage-unit runner)

Branch: `wave/phase4-42-worker-node`, cut from `main` @ `5ac8215` (Wave 4.1 merged).
Commits (WIP milestones, **not pushed, no PR**):

- `d4ec1ee` — worker toolchain pin + composition-root assertion
- `e6a7940` — worker claim surface (interface + stub + HTTP client)
- `04b766f` — stage-unit runner, executors, and metering
- `68d7003` — worker composition root + entry + end-to-end proof

## What was built

All new production code is under `src/main/worker/`; it imports no Electron and
names no hosting provider (the only match for a provider/bucket grep is the
required "no bucket-wide access" sentence in the job-service doc).

### 1. Toolchain pin + startup assertion — `src/main/worker/toolchain.ts`

- `resolveWorkerToolchain(env)` reads `WORKER_TOOLCHAIN_ROOT` and
  `WORKER_WHISPER_MODEL` (default: the app's `defaultHighlights().whisperModel`,
  `"small"`). The node root is a base: ffmpeg is `<base>/ffmpeg`, whisper is
  `<base>/whisper`, mirroring `ffmpegToolsRoot()` and `whisperRuntimeRoot()`
  under the desktop app-data dir.
- `assertWorkerToolchain(resolved)` verifies and throws a named
  `WorkerToolchainError` with one of four codes:
  - `not_configured` — root unset or missing/not a directory.
  - `missing` — ffmpeg payload, install marker entry, archive, whisper marker,
    interpreter, or the configured model's weights are absent.
  - `hash_mismatch` — a pinned ffmpeg archive's bytes do not match its digest,
    or the whisper marker is malformed or does not match the pinned runtime.
  - `model_mismatch` — the configured model is unknown, or the installed env
    serves a different known model than `WORKER_WHISPER_MODEL`.
- On success it returns `WorkerToolchain`: the resolved ffmpeg/whisper paths,
  the pinned archive digests, the parsed marker + marker digest, and
  `toolchainHash` = sha256 over the sorted pinned ffmpeg archive digests, the
  whisper model id, and the raw-marker digest.
- The composition root constructs one `MediaRunner` (rooted at
  `toolchain.ffmpegRoot`) and one `WhisperHelper` (interpreter = the asserted
  `whisperPython`, download root = `toolchain.whisperRoot`). No unit/job/tenant
  path constructs a toolchain; there is no such code path.

### 2. Claim surface — `src/main/worker/job-service.ts`

- `WorkerJobService` with `claim(workerId, workerClass)`,
  `heartbeat(unitId)`, `checkpoint(unitId, record)`.
- `WorkUnitLease` carries identifiers and presigned URLs only (download,
  upload, unit/job/account/tenant/source, stage, attempt, lease expiry,
  server-stamped `freshOrKept`, `whisperModel`; render units also carry `picks`
  and `mediaSeconds`). No credentials, no bucket-wide access, no platform
  credentials, no LLM key.
- `UnitCheckpoint` / `UnitMetering` carry the §4.1 fields the worker can know.
- `StubWorkerJobService` hands out scripted leases in order, records every
  claim/heartbeat/checkpoint, and can expire a lease (next heartbeat answers
  `leaseAlive: false`; its checkpoint refuses with 409).
- `HttpWorkerJobService` POSTs `/worker/claim`,
  `/worker/units/:id/heartbeat`, `/worker/units/:id/checkpoint` with a bearer
  `WORKER_API_KEY`; non-2xx (or unreachable) becomes
  `WorkerJobServiceError` with `status` and `operation`.

### 3. Stage-unit runner — `src/main/worker/runner.ts`

- `WorkerRunner` takes every dependency as a value (job service, the one
  toolchain, the shared media runner, the shared whisper helper, scratch root,
  worker id/class, clock, log, fetch, poll interval).
- `run(signal)` claims one unit at a time, waits a short poll interval on a
  null claim, executes, checkpoints, and repeats. It never retries; attempt
  counting is the service's.
- A heartbeat timer fires at ⅓ of the lease window. `leaseAlive: false` (or a
  409/410 lease-lost refusal) aborts the executor through its AbortSignal,
  wipes `<scratchRoot>/<unitId>/`, records nothing further, and returns to the
  claim loop. Scratch is wiped in a `finally` on every path, including success.
- `transcribe`: download → `transcriptionPrepArgs` + shared `MediaRunner` →
  chunked `transcriptionChunkArgs` + shared `WhisperHelper` (300s chunks,
  segments offset to recording time) → `scanSignals` (scan rides inside the
  unit) → `buildShortlist` → write `transcript.json`, `scan.json`,
  `candidates.json` into scratch → one PUT of a JSON envelope → completed
  checkpoint.
- `render`: download → one `intermediateArgs` cut per lease pick → `concatList`
  + `concatReel` → one PUT of the reel bytes → completed checkpoint.
- Executor failure → one `failed` checkpoint with the error's `name` and the
  metering gathered so far. A completed checkpoint that fails for a non-lease
  reason is logged and not contradicted with a `failed` checkpoint.
- Metering: ids/stage/attempt/`freshOrKept` from the lease; `workerId`,
  `workerClass`; `wallSeconds` = whole unit through the injected clock;
  `gpuSeconds` = time inside the accelerator calls (whisper for transcribe,
  ffmpeg cuts + concat for render); `mediaSeconds`; `whisperModel`;
  `toolchainHash`; `bytesStaged` = downloaded media bytes; `bytesReturned` =
  uploaded result bytes; `outcome`.
- Lease `whisperModel` must equal the node toolchain model or the unit fails;
  this is the F6 guard at the unit boundary.

### 4. Composition root / entry — `src/main/worker/main.ts`

- `resolveWorkerConfig` requires `WORKER_SCRATCH_ROOT`, `WORKER_ID`,
  `WORKER_CLASS`, and `WORKER_API_KEY` when `JOB_SERVICE_URL` is set.
- `createWorker(env)` resolves config, asserts the toolchain **first**, then
  constructs the shared media/whisper pair and either `HttpWorkerJobService`
  (`JOB_SERVICE_URL` set) or the empty `StubWorkerJobService` (local runs).
  It returns the runner.
- `main()` runs the loop under SIGTERM/SIGINT; a toolchain/config failure logs
  the error name and exits with code 1 before any claim.
- The entry is not wired into the desktop app.

## Stage logic reused vs extracted

Reused unchanged (no new orchestration was invented):

- `transcriptionPrepArgs`, `transcriptionChunkArgs`, `MediaRunner.probe/run`
  (`src/main/highlights/media.ts`).
- `WhisperHelper.transcribe` (`src/main/highlights/whisper-helper.ts`).
- `scanSignals` (`src/main/highlights/scan.ts`).
- `buildShortlist` (`src/shared/highlights-shortlist.ts`).
- `intermediateArgs`, `concatList` (`src/shared/highlights-render.ts`),
  `concatReel` (`src/main/highlights/render.ts`).
- `FFMPEG_SHA256`, `hashMatches`, `sha256Hex`, `ffmpegReleaseAsset`
  (`src/shared/ffmpeg-release.ts`).

Every extraction (all behavior-preserving; the existing suites are the proof):

1. **`findFfmpegTools`** — exported from `src/main/highlights/media.ts`. The
   `MediaRunner.ensureTools` idempotency check and the worker assertion now use
   the same finder, so "installed" has one definition.
2. **`readWhisperMarker`** — exported from
   `src/main/highlights/whisper-runtime.ts` (was private `readMarker`).
   `whisperInstalledAt` and the worker assertion read the marker the same way.
3. **`offsetSegment`** — moved from the private helper in
   `src/main/highlights/runner.ts` to
   `src/shared/highlights-shortlist.ts` (the `ShortlistSegment` type's home).
   Both the desktop transcribe step and the worker transcribe executor call it.
   This is the only runner edit; the implementation is byte-for-byte the same.

No desktop behavior changed: the full suite (including the media, whisper,
runner, scan, render, and job-store suites) passes apart from the documented
standing macOS flake.

## New tests (24 tests, all green)

- `tests/worker-toolchain.test.ts` (8): unset root → `not_configured`; missing
  root → `not_configured`; missing ffmpeg payload → `missing`; tampered ffmpeg
  archive → `hash_mismatch`; missing whisper marker → `missing`; tampered
  marker → `hash_mismatch`; wrong installed model → `model_mismatch`; a fixture
  toolchain passes and the hash/marker digest are stable across calls.
- `tests/worker-job-service.test.ts` (7): the stub's ordered leases and call
  recording; explicit expiry → dead heartbeat + refused checkpoint; scripted
  expiry at claim; elapsed-window expiry; the HTTP client's three paths, bearer
  key, bodies, and answers against a local `node:http` fake; a null claim; a
  500 → `WorkerJobServiceError` with status.
- `tests/worker-runner.test.ts` (5): transcribe end-to-end (one completed
  checkpoint with the lease's ids/stage/attempt/`freshOrKept`, the toolchain
  hash, measured wall/gpu time, byte counts, envelope upload); render end-to-end
  (completed checkpoint, two intermediate cuts, concat, uploaded reel bytes);
  lease expiry mid-unit (scratch wiped, no checkpoint for that unit, the next
  unit claimed); executor throw (one `failed` checkpoint named `PrepExplosion`);
  two units never execute concurrently (`maxActive === 1`).
- `tests/worker-main.test.ts` (4): a bad toolchain fails before job-service
  construction; config requirements; the shared media/whisper pair constructs
  against the asserted paths; a leased unit runs through `createWorker` and its
  checkpoint carries the asserted `toolchainHash`.

## Interpretation choices

- **Toolchain root layout.** `WORKER_TOOLCHAIN_ROOT` is the node base, with the
  usual `ffmpeg/` and `whisper/` children. This mirrors the two existing root
  conventions instead of inventing a new layout.
- **ffmpeg verification path.** Acquisition leaves the downloaded archive files
  beside the extracted programs and writes `installed.json` naming them. The
  assertion therefore checks (a) the programs are found by the same finder
  acquisition uses, (b) the marker names every pinned archive for the platform,
  and (c) each archive file hashes to its pin. A test-only `ffmpegPins` override
  exists for fixtures, mirroring `WhisperRuntime`'s existing `pins` override;
  production always uses `FFMPEG_SHA256`.
- **Whisper model identity.** The marker itself does not name the model; model
  identity is the HF cache layout. The assertion uses the existing
  `whisperModelPresent`. If the configured model is absent but another known
  model is installed, that is `model_mismatch`; if no model weights are present,
  that is `missing`.
- **`toolchainHash` input.** Sorted `archive:sha256` pairs, the model id, and
  the raw `installed.json` digest, joined by newlines and hashed once. Stable
  across calls for the same installed tree.
- **HTTP response shapes.** `claim` accepts a `{ lease }` envelope, a bare lease,
  `204`, or an empty body (all read as "no unit"). Non-2xx is always the named
  error.
- **`gpuSeconds`.** Time inside the accelerator calls only: whisper for a
  transcribe unit; the ffmpeg intermediate cuts and concat for a render unit.
  Media prep, scanning, downloads, and uploads are wall time, not GPU time.
- **`bytesStaged` / `bytesReturned`.** Downloaded source bytes / uploaded result
  bytes. Both are zero until the corresponding transfer succeeds.
- **Protocol proof.** A transcribe unit uploads one JSON envelope containing the
  transcript, scan, and candidate lists; a render unit uploads the raw reel
  bytes. This is a single-PUT protocol proof for this wave, noted in the module
  doc; Waves 4.3/4.4 may widen the transfer protocol without moving stage logic.
- **Partial-metering failure.** A failed unit records the measurements gathered
  up to the failure (including `gpuSeconds` for completed accelerator calls and
  the download bytes if the download completed).
- **Worker shortlist inputs.** The lease carries no session signals, no
  desktop content-start record, and no selection, so the transcribe unit builds
  candidates from the transcript and the scan only (`buildShortlist` with
  `loudness`, `silence`, `scenes`, `transcript`). Boundary and session-signal
  policy stay on the desktop/service side; the worker does not invent them.
- **Test overrides in `createWorker`.** `WorkerOverrides` (job service, media,
  whisper, fetch, clock, log, toolchain pins/platform) exists so the composition
  root itself can be exercised end-to-end without real ffmpeg/whisper. Production
  calls `createWorker(env)` with no overrides.

## Gate results (final state)

- `npm run typecheck` — clean, exit 0.
- `npm run typecheck:packages` — clean, exit 0.
- `npm run lint` — exit 0; **134 warnings, 0 errors** (ratchet 136; the tree
  started at 135, no new warnings from this wave; no worker-file warnings).
- `npm test` — 368 files: 367 passed, 1 failed; 4,378 tests: **4,377 passed,
  1 failed**. The sole failure is the documented standing macOS flake
  `tests/widget-registry.test.ts` → “checks, reviews, and confirms from the
  library in a browser”, `TimeoutError: Waiting failed: 30000ms exceeded`. It is
  recorded as waived in `collab/CONTEXT.md` and the handoff log and is unrelated
  to this branch.
- `npm run build` — exit 0 (only the pre-existing large-chunk advisory and the
  pre-existing CJS `import.meta` warnings from `thumbnail-overlay-page.ts`,
  `bundled-fonts.ts`, `overlay-script.ts`, `mcp-shim.ts`, `whisper-helper.ts`,
  and `rvc-helper.ts`; `src/main/worker/` is not part of the desktop build).

## Flagged but not changed

- No control-plane implementation: this wave proves the HTTP client against a
  local fake; the real `/worker/*` routes arrive in Waves 4.3/4.4.
- No desktop wiring: the desktop composition root still builds its own media
  runner and whisper helper as before. The worker entry is standalone.
- The worker runner does not use the W4.1 object store or run index; media moves
  by presigned URLs only.
- No new dependency, lockfile change, control-plane change, or desktop behavior
  change.
- `collab/CONTEXT.md`'s suite baseline (1,231 passed / 8 skipped, 2026-12-13)
  remains stale versus this base (4,377 passed); noted, not edited.
- The brief's "extract into its existing module" was read as "one shared
  definition, no duplicate logic". `findFfmpegTools` and `readWhisperMarker`
  were exported from their existing modules; `offsetSegment` moved to the
  shared shortlist module rather than making the worker import the desktop
  runner class.

## WIP

Added the `wave/phase4-42-worker-node` row to `collab/WIP.md` before coding; it
remains until this branch merges or is abandoned.
