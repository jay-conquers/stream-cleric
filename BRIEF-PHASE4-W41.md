# BRIEF — Phase 4, Wave 4.1 (stream-cleric): R2 job-store adapter + preflight path-free translation (F5)

Repo: stream-cleric (this checkout). Branch: `wave/phase4-41-r2-job-store`,
cut from `main` @ d35ef4a (already checked out). **This wave is app-repo
only** — no control-plane changes. Baseline: the full app suite at this
base (the rvc-helper Python-env failure is pre-existing — reproduce it at
base if it appears and say so; it is not yours to fix).

Design authority: Phase 4 design §1.3, §4.1, §5.1 (Wave 4.1 row) and
scoping Phase 4 component 1. The shape, in one paragraph: the highlights
job store gains an **object-backed implementation behind its existing
interface**, manifests live under per-tenant prefixes
(`tenants/<tenant-id>/jobs/<job-id>/…`), a **preflight translation**
turns local manifests into the path-free wire form (F5), and the adapter
carries **metering hooks** (op classes + bytes) that Wave 4.6 will turn
into cost reports. The runner and the run state machine are **untouched**
— behavior-identical for the desktop app.

## Verified facts (read the sources to confirm; do not guess shapes)

- `src/main/highlights/job-store.ts` — `HighlightsJobStore` class.
  Public surface: `createRun(source)`, `createRunFromSources(sources)`,
  `write(manifest)`, `read(runId)`, `listRuns()`, `discardRun(runId)`,
  `reconcileInterruptedRuns({force})`, `dirOf(runId)`, `isTombstoned(runId)`,
  `tombstone(runId)`. Already exported and reusable: `parseManifest`,
  `emptySteps`, `closeClipsForSources`, `viewFromManifest`,
  `manifestPath`/`runDir`/`runsRoot` helpers, `HEARTBEAT_MS`,
  `HEARTBEAT_STALE_MS`. The fs store's semantics that matter:
  tombstone-before-delete (a discarded run never writes or reads again),
  durable writes, terminal-write prep-WAV reclaim, and the
  `writeIfUnchanged` compare (a run that completed between snapshot and
  write-back is never clobbered back to interrupted).
- Consumers: `service.ts` constructs the store (`new HighlightsJobStore
  ({ root, log, index })`, line ~262) and holds it as the class type;
  `runner.ts` (line ~80, ~190) and `auto-delete.ts` (line ~49) hold it
  as a type only. Nothing else constructs it.
- `src/shared/highlights.ts` — `JobSource` is
  `{ kind: 'file', path, startMs }` or `{ kind: 'twitch-vod', vodId,
  broadcasterId, sessionStartedAtMs, vodCreatedAtMs, vodDurationSec,
  mutedSegments, title? }`; `JobManifest` v3 carries keyed `sources:
  RunSource[]` (`{ key, source }`, keys `s1`, `s2`, …).
- Gates (package.json): `npm run typecheck`, `npm run lint`
  (oxlint, `--max-warnings 136` — the warning count must not grow),
  `npm test` (vitest), `npm run build`.

## Build

### 1. The store interface (extraction only — zero behavior change)

- In `job-store.ts`, export an interface capturing the class's full
  public surface listed above (name it in the house idiom and say the
  name in your report). `HighlightsJobStore` implements it.
- `runner.ts`, `auto-delete.ts`, and `service.ts` type their store
  fields/params against the interface. `service.ts` still constructs
  the filesystem class by default — the desktop composition root does
  not change what it builds, only the type it holds.
- No method signatures change; no test should need editing for this step
  alone. If one does, say which and why in the report.

### 2. Object-store client seam (`src/main/highlights/object-store.ts`)

- `ObjectStoreClient` interface: `putObject(key, body: Buffer)`,
  `getObject(key): Promise<Buffer | null>` (missing key → null, never a
  throw), `deleteObject(key)`, `listObjects(prefix): Promise<string[]>`
  (full keys), `headObject(key): Promise<{ sizeBytes: number } | null>`.
- `InMemoryObjectStoreClient` — a Map-backed implementation for tests
  and local development.
- `S3ObjectStoreClient` — S3-compatible HTTPS against a configured
  endpoint + bucket, **hand-rolled SigV4 signing with `node:crypto`
  only, no new dependency** (the control plane's zero-SDK discipline is
  the house style; match it). Config: `{ endpoint, bucket, region,
  accessKeyId, secretAccessKey }`. Path-style addressing
  (`<endpoint>/<bucket>/<key>`) so it works against R2 and against a
  local test server unchanged. Non-2xx answers (other than 404 on
  get/head → null) throw a named `ObjectStoreError` carrying the status.
- `MeteringObjectStoreClient` — a decorator over any client. Every call
  emits a record to an injected sink
  `(record: ObjectStoreMeterRecord) => void`:
  `{ op: 'put'|'get'|'delete'|'list'|'head', r2Class: 'A'|'B',
  key, bytesIn, bytesOut, at }`. R2 classes: PUT/DELETE/LIST are class
  A; GET/HEAD are class B. Bytes: put counts body length as bytesIn
  (request side) — define bytesIn = bytes sent to the store,
  bytesOut = bytes received, and state the convention in a comment.
  These records are the §4.1 metering hooks; nothing in this wave
  aggregates them.

### 3. Object-backed job store (`src/main/highlights/job-store-object.ts`)

`ObjectHighlightsJobStore` implements the §1 interface. Constructor:
`{ client: ObjectStoreClient, prefix: string, scratchRoot: string,
now?, log? }` where `prefix` is the tenant prefix (e.g.
`tenants/<tenant-id>`); normalize a trailing slash away.

- Manifest object key: `<prefix>/jobs/<runId>/job.json`. Tombstones:
  a single object `<prefix>/discarded-runs.json` with the fs store's
  `{ entries: [{ runId, at }] }` shape and 30-day hygiene; loaded lazily
  on first use and cached; `tombstone()` updates memory synchronously
  and persists (fire-and-forget with a logged failure is acceptable —
  mirror the fs store's honesty about it, and say so).
- `createRun`/`createRunFromSources`: same manifest construction as the
  fs store (reuse `emptySteps`; identical refusal on an empty list,
  same message).
- `write`: tombstoned → resolve without writing. Otherwise PUT the
  serialized manifest (same serialization as the fs store writes),
  then the terminal prep-WAV reclaim under `dirOf` exactly as the fs
  store does.
- `read`: tombstoned → null; GET + `parseManifest`; missing/corrupt →
  null (never throw).
- `listRuns`: LIST `<prefix>/jobs/`, read each manifest, skip corrupt
  (log + `skipped`), views via `viewFromManifest`, newest first — the
  fs store's contract.
- `discardRun`: tombstone first, then DELETE the manifest object (and
  best-effort delete any other objects under the run's key prefix —
  list then delete), then remove the scratch dir. A delete failure
  surfaces to the caller; the tombstone stands either way.
- `reconcileInterruptedRuns`: same rules as the fs store — staleness by
  `HEARTBEAT_STALE_MS` unless `force`, interrupted-report construction
  identical (reuse the fs store's shapes), running-step settlement for
  reported runs, and the **write-if-unchanged predicate** (same
  heartbeat + same report status) re-checked against a fresh read
  inside the write path, so a completion landing mid-reconcile is never
  clobbered. The run index is desktop surface: the object store takes
  no index (say so in the report — the worker composition does not use
  the desktop run index).
- `dirOf(runId)`: `<scratchRoot>/<runId>` — artifacts are local scratch
  on the worker; the object store persists **manifests and tombstones
  only**, never media bytes. Media moves by presigned URLs at the
  worker layer (Wave 4.2), not through this store. State this in the
  module doc comment so nobody later mistakes the store for a media
  path.

### 4. Preflight path-free translation (F5) — `src/shared/highlights-wire.ts`

Pure module, no I/O. The desktop's manifests embed absolute local paths;
they are **never forwarded verbatim** — this module is where translation
happens (the client side lands in Phase 5; this wave builds and proves
the translation itself).

- Types:
  - `SourceFingerprint = { sizeBytes: number, probeHash: string,
    durationSec: number }`
  - `WireSource = { kind: 'twitch-vod', vodId: string,
    durationSec: number, keptClaim: boolean } |
    { kind: 'file', fingerprint: SourceFingerprint,
    keptClaim: boolean }`
  - `WireManifest = { sources: { key: string, source: WireSource }[] }`
    (source order and keys preserved from the manifest).
- `toWireManifest(manifest: JobManifest, input: { fingerprints:
  ReadonlyMap<string, SourceFingerprint>, keptKeys: ReadonlySet<string>
  }): WireManifest`:
  - `twitch-vod` source → vodId + `vodDurationSec`; no other VOD fields
    cross the wire (no broadcasterId, no title, no session times).
  - `file` source → the fingerprint registered under its key. **No
    fingerprint → throw `WireTranslationError` naming the source key.**
    A path is never substituted, truncated, hashed-by-string, or
    otherwise smuggled into the output.
  - `keptClaim` is `keptKeys.has(key)` for every source kind.
- The module doc comment states the invariant: the wire form contains
  no filesystem path, no platform credential, and no LLM key — by
  construction, because the types have no slot for one.

## Tests (new files beside the existing highlights tests; follow their idiom)

- `job-store-object.test.ts` (or the repo's test-dir equivalent):
  create→read round-trip equals the created manifest; write/read after
  write; tombstoned run: write no-ops, read null; discard removes the
  manifest object and tombstones; listRuns returns views newest-first
  and skips a corrupt manifest object (present in `skipped`);
  reconcile: stale-heartbeat non-terminal run gains the interrupted
  report, a fresh-heartbeat run is untouched, `force: true` reconciles
  regardless of heartbeat; the write-if-unchanged case — a manifest
  that gains a report between snapshot and reconcile write-back is not
  clobbered.
- `object-store.test.ts`: in-memory client round-trips (put/get/head/
  list/delete, missing → null); the S3 client against a **local
  `node:http` fake S3 server defined in the test** — the fake verifies
  the SigV4 signature with the test secret (a real verification, not a
  header-presence check), serves put/get/list/delete from a Map, and
  the client round-trips through it; a 500 from the fake →
  `ObjectStoreError` with the status; metering decorator: one call of
  each op produces records with the right class and byte counts.
- `highlights-wire.test.ts`: twitch-vod source maps to vodId/duration
  only; file source with fingerprint maps and **the serialized wire
  form contains neither the source path nor its directory as a
  substring** (assert against a distinctive fake path); file source
  without a fingerprint throws `WireTranslationError` naming the key;
  kept-claim flags follow `keptKeys` for both kinds; key order
  preserved across a multi-source manifest.
- Interface extraction: the existing job-store/runner/service suites are
  the proof — all green, unedited except imports/types if forced (say
  so if so).

## Gates

`npm run typecheck`, `npm run lint` (warning count ≤ the 136 baseline),
`npm test` (full suite; the known rvc-helper Python-env failure at base
is the only acceptable failure — name it if present), `npm run build`.
Record exact numbers in the run report.

## Working agreements

- WIP commits at milestones (suggested: interface extraction; object
  client + metering; object job store; wire translation + tests).
  Do NOT push, do NOT open a PR — the coordinator audits, pushes, and
  merges.
- **No new dependency of any kind** (runtime or dev). No changes to the
  runner's or state machine's behavior. No control-plane changes.
- Write `RUN-REPORT-PHASE4-W41.md` (untracked, repo root): what was
  built per section, the interface name chosen, interpretation choices
  (tombstone persistence, reconcile concurrency note, bytes convention),
  exact gate results, and anything you flagged but did not change.
