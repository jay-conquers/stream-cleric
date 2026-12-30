# Phase 4, Wave 4.1 — R2 job-store adapter + preflight path-free translation (F5)

The highlights job store gains an object-backed implementation behind its
existing interface, so the hosted worker (Phase 4) can persist run manifests
in R2 under per-tenant prefixes. Plus the F5 preflight translation: local
manifests become a path-free wire form, and the adapter carries the metering
hooks Wave 4.6 turns into cost reports. The runner and the run state machine
are untouched; the desktop app builds and behaves exactly as before.

```
                 ┌──────────────────────── job-store.ts ────────────────────────┐
                 │  HighlightsJobStoreSeam (interface, sync defaults)           │
                 │     ▲ implements                    ▲ implements (async      │
                 │     │                               │  read/listRuns)        │
   desktop ────► │  HighlightsJobStore (fs, unchanged behavior)                 │
   (service,     │                                                            │
    runner,      │  ObjectHighlightsJobStore ──► ObjectStoreClient            │
    auto-delete  │     manifests + tombstones      ├─ InMemory (tests/dev)    │
    now hold     │     only, under                 ├─ S3 (SigV4, R2-ready)    │
    the seam)    │     tenants/<id>/jobs/<job>/    └─ Metering decorator ──► §4.1 records
                 └────────────────────────────────────────────────────────────┘
   shared/highlights-wire.ts: JobManifest ──toWireManifest──► WireManifest
   (file source → fingerprint or a named refusal; a path never crosses)
```

## What changed

- **Seam extraction (zero behavior change).** `HighlightsJobStoreSeam` in
  `job-store.ts` captures the store's public surface; the fs class implements
  it unchanged. `runner.ts`, `auto-delete.ts`, `service.ts` hold the seam
  type; the service still constructs the fs store. `read`/`listRuns` are
  generic result slots with synchronous defaults — the object store
  implements the same seam with those two slots widened to promises
  (`AsyncHighlightsJobStoreSeam`), because a network store cannot answer
  synchronously. `sameInFlightState` is exported so both stores share the
  exact #789 predicate.
- **Object-store client** (`object-store.ts`): `ObjectStoreClient`
  (put/get/delete/list/head; missing key → null), an in-memory client, and a
  hand-rolled **SigV4 S3 client** (`node:crypto` only — no new dependency)
  that is path-style so it runs against R2 and a local fake unchanged.
  `MeteringObjectStoreClient` decorates any client and emits one
  op-class/byte record per call (R2 class A: put/delete/list; class B:
  get/head), including calls that throw.
- **Object-backed job store** (`job-store-object.ts`): manifests at
  `<prefix>/jobs/<runId>/job.json`, tombstones at
  `<prefix>/discarded-runs.json`. Mirrors the fs store's semantics:
  tombstone-before-delete, terminal prep-WAV reclaim, list with corrupt
  manifests skipped and named, reconcile with the write-if-unchanged
  predicate re-checked against a fresh read. It persists **manifests and
  tombstones only — never media**; `dirOf` is worker-local scratch and the
  module doc says so. No desktop run index (worker composition doesn't use
  it).
- **Wire translation** (`shared/highlights-wire.ts`): pure function.
  twitch-vod → `{ vodId, durationSec }` only; file → the fingerprint
  registered for its key, or `WireTranslationError` naming the key. No path,
  broadcaster id, title, or session time can cross — the types have no slot
  for one. `keptClaim` is the Q9 claim (Cantrip already holds the artifacts),
  server-verified at preflight in Wave 4.3.

## Evidence

- New tests (22, all green): object-store round-trips; the S3 client against
  a local `node:http` fake that **independently re-derives and compares the
  SigV4 signature** with the test secret; metering records per op; object
  store create/write/read, tombstone no-op + persistence across instances,
  discard, list-with-corrupt-skipped, stale/fresh/forced reconcile,
  running-step settlement, and the write-if-unchanged no-clobber case; wire
  translation field restriction, no-path-substring assertion, missing
  fingerprint refusal, kept flags, key order.
- Coordinator gates, re-run independently on the final tree: typecheck and
  typecheck:packages clean; lint exit 0 at **135 warnings** (ratchet 136, no
  new); build exit 0; focused existing highlights suites 200/200 unedited;
  full suite **4,353/4,354** — the sole failure is
  `tests/widget-registry.test.ts` (Puppeteer 30s timeout), reproduced
  identically at the base commit d35ef4a in a scratch worktree: the standing
  documented macOS flake, in a file this wave does not touch.
- One coordinator audit touch-up on top of the builder's commits: the
  `keptClaim` doc comment pinned to the Q9 meaning.

## Merge danger & blast radius

- **Danger: low.** The desktop's runtime path is unchanged — the service
  constructs the same fs store; the extraction is types-only (diff-verified:
  consumers changed imports/field types only). The object store, S3 client,
  and wire module are new files with no production caller yet; they ship as
  proven seams for Waves 4.2/4.3 to compose.
- **Blast radius if wrong:** a type-level mistake would fail typecheck (it
  doesn't); a semantic drift in the fs store would fail its 200 focused
  tests (they pass unedited). The new modules can only affect future hosted
  work that opts into them.
- Model provenance: built by DeepSeek V4.1 Flash via OpenCode on the Mac
  (one run, no send-backs), audited line-by-line by the coordinator with
  gates re-run independently; spend $0.159 of the Ollama pool.
