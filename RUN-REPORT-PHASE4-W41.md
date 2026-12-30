# RUN REPORT — Phase 4, Wave 4.1 (R2 job-store adapter + preflight path-free translation, F5)

Branch: `wave/phase4-41-r2-job-store`, cut from `main` @ `d35ef4a`.
Commits (WIP milestones, not pushed, no PR):

- `2b4e79f` — extract the job-store seam
- `d469ac2` — object-store client seam, SigV4 S3 client, metering
- `e38a81a` — object-backed highlights job store
- `8c9aa87` — path-free wire translation (F5)
- `ea12759` — listRuns ignores a discard that lands mid-list

## What was built

### 1. The store interface (extraction only)

- Interface name: **`HighlightsJobStoreSeam`** (house idiom follows `AskSeam`). Its
  `listRuns()` result shape is the exported `HighlightsRunListing`.
- `HighlightsJobStore` (the filesystem class) implements it with no signature
  changes. `runner.ts`, `auto-delete.ts`, and `service.ts` now type their store
  field/parameter against the interface; `service.ts` still constructs
  `new HighlightsJobStore(...)` — the desktop composition root builds exactly
  what it built before.
- The seam's `read`/`listRuns` results are generic slots with synchronous
  defaults. The filesystem store uses the defaults, so every desktop consumer
  keeps its current synchronous behavior. The object store implements
  `AsyncHighlightsJobStoreSeam` (the same interface with those two result slots
  widened to promises) because both operations need network I/O. This is the one
  unavoidable shape judgment: a network store cannot answer a synchronous
  `read`/`listRuns`, and changing the desktop class's signatures (or making the
  runner await them) would have violated the zero-behavior-change rule. No
  existing test needed editing.
- `sameInFlightState` is now exported from `job-store.ts` so the object store
  reuses the exact #789 predicate rather than duplicating it.

### 2. Object-store client seam (`src/main/highlights/object-store.ts`)

- `ObjectStoreClient` with exactly `putObject`, `getObject` (missing → null),
  `deleteObject`, `listObjects` (full keys), `headObject`.
- `InMemoryObjectStoreClient`, Map-backed and copying bodies in/out.
- `S3ObjectStoreClient`: path-style `<endpoint>/<bucket>/<key>`, hand-rolled
  SigV4 with `node:crypto` only, no new dependency. Signed headers are `host`,
  `x-amz-content-sha256`, and `x-amz-date`; keys are RFC-3986 encoded per
  segment. ListObjectsV2 handles pagination and XML entity decoding. A 404 on
  get/head answers null; every other non-2xx throws `ObjectStoreError` with
  `status`, `operation`, and `key`. An optional `fetchImpl` exists for tests;
  production uses the platform fetch.
- `MeteringObjectStoreClient` decorates any client and emits one
  `ObjectStoreMeterRecord` per call (including a call that throws):
  `{ op, r2Class, key, bytesIn, bytesOut, at }`. PUT/DELETE/LIST are class A;
  GET/HEAD are class B. Nothing aggregates these records in this wave.

### 3. Object-backed job store (`src/main/highlights/job-store-object.ts`)

- `ObjectHighlightsJobStore` over `{ client, prefix, scratchRoot, now?, log? }`.
  The trailing slash on `prefix` is normalized away.
- Keys: `<prefix>/jobs/<runId>/job.json` and
  `<prefix>/discarded-runs.json`.
- Reuses the filesystem store's `emptySteps`, refusal sentence, manifest
  construction, serializer (`JSON.stringify`), `parseManifest`,
  `closeClipsForSources`, `viewFromManifest`, and the #789
  `sameInFlightState` predicate.
- `write`: tombstoned runs no-op; otherwise PUT the serialized manifest and
  reclaim the terminal run's prep WAV under `dirOf`.
- `read`: tombstoned → null; GET + parse; missing/corrupt/error → null (logged,
  never thrown).
- `listRuns`: LIST the jobs prefix, read each manifest, report corrupt ones in
  `skipped` with a log line, return views newest-first.
- `discardRun`: tombstone first (and await its queued persistence before the
  delete), DELETE the manifest, best-effort list/delete the run's other objects,
  remove the scratch directory, and surface the first delete failure. The
  tombstone stands regardless.
- `reconcileInterruptedRuns`: identical report construction, staleness by
  `HEARTBEAT_STALE_MS` unless `force`, running-step settlement under a finished
  report, and the write-if-unchanged predicate re-checked against a fresh read
  inside the write path.
- No run index: the object store takes none. The worker composition does not use
  the desktop `highlights-index.json`. Stated in the module doc, along with the
  rule that this store persists manifests and tombstones only — never media.
  `dirOf` is local scratch; media moves by presigned URLs at the worker layer
  (Wave 4.2).

### 4. Preflight path-free translation (F5) — `src/shared/highlights-wire.ts`

- Pure module exporting `SourceFingerprint`, `WireSource`, `WireManifest`,
  `WireTranslationError`, and `toWireManifest`.
- A `twitch-vod` source maps to `vodId` + `vodDurationSec` only; broadcaster id,
  title, session times, and muted segments never cross.
- A `file` source maps to the fingerprint registered under its source key. No
  fingerprint throws `WireTranslationError` naming the key. No path is
  substituted, truncated, hashed, or otherwise smuggled through.
- `keptClaim` follows `keptKeys` for both kinds; source order and keys are
  preserved.
- The module doc states the invariant: the wire form has no filesystem path, no
  platform credential, and no LLM key by construction.

## New tests (22 tests, all green)

- `tests/object-store.test.ts` (4): in-memory round-trip; S3 round-trip through
  a local `node:http` fake that independently verifies the SigV4 signature with
  the test secret (including a spaced key); 500 → `ObjectStoreError` with the
  status; metering records for one call of every op with the right class and
  byte counts.
- `tests/job-store-object.test.ts` (13): create/read round-trip; write/read;
  empty-source refusal; keyed source order; tombstone write no-op + read null;
  tombstone persistence across a store instance; discard removes manifest and
  sibling objects and the scratch dir; list newest-first with a corrupt object
  in `skipped`; stale reconcile; fresh untouched; forced reconcile; running-step
  settlement; write-if-unchanged landing a completion between snapshot and
  write-back.
- `tests/highlights-wire.test.ts` (5): twitch-vod field restriction; file
  fingerprint mapping and no path/directory substring in the serialized form;
  missing fingerprint throws naming the key; kept flags for both kinds; key
  order across three sources.

## Interpretation choices

- **Sync/async seam.** See §1 above. `HighlightsJobStoreSeam` is the one exported
  interface; the object store implements it with the two network-bound result
  slots widened. Desktop consumers keep the synchronous defaults.
- **Tombstone persistence.** Memory updates synchronously; the object write is
  queued and fire-and-forget, with failures logged (the filesystem store is
  equally honest about a tombstone file it could not write). `discardRun`
  awaits the queue before deleting so the tombstone is durable first. The cache
  loads lazily on the first I/O and is cached; a failed load is retried on the
  next I/O, and local tombstones set before the load are merged, not lost.
  `isTombstoned` is synchronous, so it reflects the cache as loaded — before the
  lazy load completes it answers false, while every write/read/list/reconcile
  path awaits the load first. 30-day hygiene is applied on load.
- **Reconcile concurrency.** The store offers no conditional PUT. The predicate
  is therefore a fresh GET followed by a PUT; a completion landing between that
  GET and PUT is not distinguishable. This is safe for the boot-time use this
  method has (no run of the booting process can be live), and the ordinary race
  (a completion before the fresh read) is refused exactly as in the filesystem
  store.
- **Bytes convention.** `bytesIn` = bytes sent to the store in the request body
  (put body length; zero for reads/deletes). `bytesOut` = bytes received in the
  response body (get body length; for list, the total UTF-8 bytes of the
  returned keys; zero for put/delete/head, since head carries metadata only).

## Gate results (final state)

- `npm run typecheck` — clean, exit 0.
- `npm run typecheck:packages` — clean, exit 0.
- `npm run lint` — exit 0; **135 warnings, 0 errors** (ratchet 136; no new
  warnings from this wave).
- `npm test` — 364 files: 363 passed, 1 failed; 4,354 tests: **4,353 passed,
  1 failed**. The sole failure is the documented standing macOS flake
  `tests/widget-registry.test.ts` → “checks, reviews, and confirms from the
  library in a browser”, `TimeoutError: Waiting failed: 30000ms exceeded`. It
  also fails in isolation on this branch and is recorded repeatedly as the
  waived macOS Puppeteer failure in `collab/CONTEXT.md` and the handoff log. No
  rvc-helper Python-env failure appeared (Python 3.12.16).
- `npm run build` — exit 0 (only the pre-existing large-chunk advisory).
- Focused existing suites (job store, runner, auto-delete, run index, clips,
  heartbeat race, manifest v2, sweep): 200/200 passed, unedited.

## Flagged but not changed

- No production wiring: the desktop still builds the filesystem store, and the
  worker composition is future work. The object store and wire module are seams
  proven by tests, not yet consumed by a runner.
- The object store has no run index, by design; the desktop index remains
  desktop-only.
- Media never flows through the object store; that is Wave 4.2's presigned-URL
  work.
- No dependency, lockfile, runner-behavior, or control-plane changes.
- `collab/CONTEXT.md`'s suite baseline (1,231 passed / 8 skipped, 2026-12-13) is
  stale versus this base (4,353 passed); noted, not edited.
