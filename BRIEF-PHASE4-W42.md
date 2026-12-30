# BRIEF — Hosting Phase 4, Wave 4.2: the worker node (F6 toolchain pin + stage-unit runner)

Repo: **jay-conquers/stream-cleric** (this checkout). Branch:
`wave/phase4-42-worker-node`, already checked out. Base: `main` @ `5ac8215`
(Wave 4.1 merged).

Governing design: `phase4-worker-design.md` §3 (worker node) and §4.1 (cost
instrumentation fields), plus substrate packet §2.6 (F6). The coordinator's
substrate verification (done, recorded separately) found Fly.io GPUs no
longer exist; **this wave is substrate-agnostic by design** — the worker is
an outbound-only long-poll node and nothing in it names a hosting provider.

## Context you need

- The desktop highlights pipeline lives in `src/main/highlights/`:
  `media.ts` (ffmpeg/ffprobe acquisition + execution; tools root is
  configurable), `whisper-runtime.ts` / `whisper-helper.ts` (the pinned
  faster-whisper runtime: sha256-verified wheel set, `installed.json`
  marker), `runner.ts` (the desktop orchestrator — its transcribe/scan/
  render steps are the behavior reference), `scan.ts`, `candidates.ts`,
  `render.ts` (`concatReel`, `loudnormTwoPass`, `renderThumbnail`),
  `job-store.ts` + Wave 4.1's `object-store.ts` / `job-store-object.ts`.
- ffmpeg pinning already exists: `src/shared/ffmpeg-release.ts` exports
  `FFMPEG_SHA256`, `checksumMatches`, `hashMatches`. Whisper pinning exists
  in `whisper-runtime.ts` (marker shape `WhisperMarker`). **Reuse these
  primitives; do not invent parallel verification.**
- The standing rule (F6): exactly ONE shared, hash-pinned Whisper + ffmpeg
  toolchain per worker node, injected into every job's runtime — never per
  tenant, never per job. The library defaults provision per root; the
  worker's composition root is where the rule is enforced, with a startup
  assertion.

## Build (all new code under `src/main/worker/` unless stated)

### 1. Toolchain pin + composition-root assertion — `toolchain.ts`

- `resolveWorkerToolchain(env)`: the node-level toolchain root comes from
  `WORKER_TOOLCHAIN_ROOT` (required). Under it, locate the ffmpeg tools and
  the whisper runtime using the existing modules' own root conventions
  (`media.ts`'s tools root, `whisperRuntimeRoot()`'s layout) — read how
  `service.ts` composes `MediaRunner` + `WhisperHelper` today and mirror it.
- `assertWorkerToolchain(...)`: at startup, verify and FAIL LOUD with a
  named `WorkerToolchainError` (carrying a `code`: `missing` |
  `hash_mismatch` | `model_mismatch` | `not_configured`) when: the root is
  unset/missing; the ffmpeg payload does not match the pinned
  `FFMPEG_SHA256` discipline (use the existing checksum helpers against the
  installed payload/marker the way acquisition does); the whisper marker is
  absent or names a different model than the configured expected model
  (`WORKER_WHISPER_MODEL`, defaulting to the app's current default model
  id — find it in the whisper modules). On success it returns a
  `WorkerToolchain` value: the resolved paths + a `toolchainHash` (sha256
  over the pinned ffmpeg archive hash + whisper model id + marker digest)
  that checkpoints stamp (§4.1).
- The composition root constructs the media runner and whisper helper
  **once**, against this one toolchain, and hands them to the runner as
  values. There is no code path by which a unit, job, or tenant provisions
  its own toolchain — do not create one.

### 2. The worker claim surface (client side) — `job-service.ts`

- `WorkerJobService` interface (the client view of design §1.2's worker
  endpoints):
  - `claim(workerId, workerClass): Promise<WorkUnitLease | null>`
  - `heartbeat(unitId): Promise<{ leaseAlive: boolean }>`
  - `checkpoint(unitId, record: UnitCheckpoint): Promise<void>`
- `WorkUnitLease`: `{ unitId, jobId, accountId, tenantId, sourceKey, stage:
  "transcribe" | "render", attempt, leaseExpiresAt, freshOrKept: "fresh" |
  "kept", mediaDownloadUrl, resultUploadUrl, whisperModel }`. It carries
  presigned URLs and identifiers only — no credentials, no bucket-wide
  anything, no platform credentials, no LLM key (say so in the module doc).
  For a render unit it also carries `picks` (the approved pick list for the
  source: `{ startSec, endSec }[]`) and `mediaSeconds`.
- `UnitCheckpoint`: `{ status: "completed" | "failed", errorName?,
  metering: UnitMetering }` where `UnitMetering` carries the §4.1 fields
  the worker can know: jobId, accountId, tenantId, sourceKey, freshOrKept
  (from the lease — server-stamped, never the worker's guess), stage,
  attempt, workerId, workerClass, wallSeconds, gpuSeconds (measured time
  inside the accelerator calls — whisper + hardware render paths — via the
  injected clock; on a CPU path it is the time in those same calls, the
  field is a measurement, not a claim about hardware), mediaSeconds,
  whisperModel, toolchainHash, bytesStaged, bytesReturned, outcome.
- `StubWorkerJobService`: in-memory; constructed with a scripted list of
  leases; records every claim/heartbeat/checkpoint for test assertion; can
  be told to expire a lease (its next heartbeat answers
  `leaseAlive: false`).
- `HttpWorkerJobService`: thin client over `POST /worker/claim`,
  `POST /worker/units/:id/heartbeat`, `POST /worker/units/:id/checkpoint`
  at `JOB_SERVICE_URL` with a bearer `WORKER_API_KEY` (both from env at the
  composition root, passed in as values). Non-2xx → a named
  `WorkerJobServiceError` with the status. This is the production shape
  Waves 4.3/4.4 serve; this wave proves it against a local fake server.

### 3. The stage-unit runner — `runner.ts`

- `WorkerRunner` constructed with `{ jobService, toolchain, media, whisper,
  scratchRoot, workerId, workerClass, now?, log?, fetchImpl? }` — every
  dependency injected; the media/whisper values are the composition root's
  shared instances.
- Loop (`run(signal)`): claim → if null, wait a short poll interval and
  claim again → execute the unit → checkpoint. **One unit at a time.**
  While a unit executes, a heartbeat timer fires at ⅓ of the lease window;
  a `leaseAlive: false` answer (or a checkpoint refusal for lease loss)
  aborts the unit: stop the work (thread an AbortSignal into the
  executors), wipe the unit's scratch, record nothing further for that
  unit, and return to the claim loop.
- Per-unit scratch: `<scratchRoot>/<unitId>/`, created at unit start and
  **wiped at completion and at lease loss** (a `finally`, not a happy-path
  step).
- `transcribe` executor: download `mediaDownloadUrl` to scratch (via
  fetchImpl) → prep audio with the shared ffmpeg through the media runner
  → transcribe with the shared whisper helper → run the scan/shortlist
  primitives the desktop runner's scan step uses (scan rides inside the
  transcription unit, design §2.1) → write the transcript + candidates
  artifacts into scratch → upload the artifact bundle to
  `resultUploadUrl` (a single PUT of a JSON envelope is acceptable for this
  wave's protocol proof; note it in the module doc) → checkpoint completed
  with metering. **Mirror `runner.ts`'s call sequence for these stages**
  using the same primitives (media prep args, whisper transcribe call,
  `scan.ts` functions). Where a needed step is trapped inside the desktop
  runner class, extract the minimal shared function into its existing
  module and call it from both — the desktop runner's behavior must not
  change, and its existing tests are the proof.
- `render` executor: download the staged media → cut the lease's picks and
  concat via `render.ts` primitives (`concatReel` + the intermediate-args
  discipline the desktop render uses) → upload the reel bytes to
  `resultUploadUrl` → checkpoint completed with metering.
- Executor failure → checkpoint `failed` with the error's name and the
  metering gathered so far. The runner never retries on its own — attempt
  counting is the service's (§3.4).

### 4. Composition root / entry — `main.ts`

- `createWorker(env)`: resolve config (`WORKER_TOOLCHAIN_ROOT`,
  `WORKER_SCRATCH_ROOT`, `JOB_SERVICE_URL`, `WORKER_API_KEY`, `WORKER_ID`,
  `WORKER_CLASS`) → **assert the toolchain first** (a bad toolchain exits
  before any claim is attempted) → construct the shared media/whisper →
  construct `HttpWorkerJobService` (or the stub when `JOB_SERVICE_URL` is
  unset, for local runs) → return the runner. A `main()` guard runs it
  under SIGTERM/SIGINT. This entry is NOT wired into the desktop app; the
  control plane's worker image bundles it in Wave 4.4.

## Tests (vitest, house style — the repo's highlights tests fake whisper and
synthesize media with ffmpeg; follow those patterns)

- Toolchain: unset root → `not_configured`; missing payload →
  `missing`; tampered payload/marker → `hash_mismatch`; wrong model in
  marker → `model_mismatch`; a fixture toolchain → passes and the
  `toolchainHash` is stable across calls.
- Job service: the stub hands out scripted leases in order and records
  calls; the HTTP client hits the right paths with the bearer header
  against a local `node:http` fake and maps a 500 to
  `WorkerJobServiceError`.
- Runner: a transcribe unit end-to-end against the stub with a fake
  whisper helper + a tiny generated media fixture → one completed
  checkpoint whose metering carries the lease's ids, stage, attempt,
  freshOrKept, the toolchain hash, and measured times; a render unit →
  completed checkpoint and uploaded bytes at the fake upload endpoint;
  lease expiry mid-unit → scratch wiped, no completed checkpoint, the
  runner claims the next unit; an executor throw → one `failed`
  checkpoint with the error name; two units never execute concurrently.

## Agreements

- WIP commits at milestones on this branch: (1) toolchain pin + assertion;
  (2) job-service surface (interface + stub + HTTP client); (3) runner +
  executors + metering; (4) composition root + end-to-end proof. Commit
  messages start `WIP W4.2:`.
- **No new dependency of any kind.** No control-plane changes. No desktop
  behavior changes (extractions, if any, are behavior-preserving and the
  existing suites prove it). No provider names anywhere in worker code.
- Gates before you finish: `npm run typecheck`, `npm run
  typecheck:packages`, `npm run lint` (warning count must not exceed the
  136 ratchet — the tree you start from is at 135), `npm test`, `npm run
  build`. Report results exactly, including any failure you believe is
  pre-existing (name the file and why).
- Write `RUN-REPORT-PHASE4-W42.md` (untracked) at the repo root: what was
  built, where stage logic was reused vs extracted (name every extraction),
  interpretation choices, gate results, and anything flagged-not-changed.
  Add the WIP row to `collab/WIP.md` as prior waves did.
- Do NOT push. Do NOT open a pull request.
