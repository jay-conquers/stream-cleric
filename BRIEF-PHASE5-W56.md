# BRIEF — Phase 5 Wave 5.6: Pool sync client (stream-cleric)

You are building in the stream-cleric repo (Electron desktop app), on branch
`wave/phase5-56-pool-sync` (already checked out at main `a8820ea`, which
includes Waves 5.1–5.5). Design source: the coordinator's
`phase5-design-breakdown.md` §3.5; the operative requirements are restated
here in full. This is the final Phase 5 wave.

## What this wave ships

The desktop side of pool sync (Q6: on use + explicit keep only): local pool
entries sync their metadata to Cantrip, an explicit **Keep on Cantrip**
uploads an entry's media to the Cantrip shelf, entries a hosted job used are
adopted server-side from the job's own artifacts, the pool view shows each
entry's shelf and the Cantrip quota, and hosted prepare finally claims kept
material (the `keptKeys` wiring Wave 5.3 left ready). Local-only saves never
call the server and never spend quota.

## Server contracts (shipped control plane — verified in its source)

All pool routes take the grant bearer with scope `pool:sync`. An account
with no tenant answers 403 `not_entitled`. Errors are
`{ error: "<code>", ...extras }`.

- `GET /pool` → `{ entries: [{ id, entryRef, metadata, shelf, sizeBytes,
  fingerprint: { sizeBytes, probeHash, durationSec } | null, claimedShelf,
  createdAt, updatedAt }], quota: { usedBytes, limitBytes, tier } }`.
  `shelf` is `"local"` (metadata only / claimed) or `"cantrip"` (verified
  media held). Quota counts Cantrip-shelf bytes only (5 GB add-on /
  15 GB Max / 0 without either).
- `POST /pool/sync` — body `{ entries: [{ entryRef, metadata, shelf?,
  jobId? }], deletedEntryRefs: [entryRef] }` → `{ entries, quota }` (the
  full resulting view). Syncing with `shelf: "cantrip"` + `jobId` of a
  completed job whose artifacts match the entry's fingerprint adopts the
  job's object in place (no re-upload). An unverified cantrip claim
  counts 0 and writes no kept record — the response's `claimedShelf`
  shows what was actually granted.
- `POST /pool/keep` — body `{ entryRef, metadata, fingerprint:
  { sizeBytes, probeHash, durationSec }, sizeBytes, sha256 }` →
  `{ uploadUrl, objectKey }`. Quota is pre-checked: an over-quota keep is
  refused 413 `quota_exceeded` (extras name used/limit/declared) **before**
  any URL is issued.
- `POST /pool/keep/complete` — body `{ entryRef }` → `{ entry, quota }`.
  The server verifies size + sha256 of the uploaded object before the
  entry counts as shelved.
- `DELETE /pool/:id` — `:id` is the **server entry id** (the UUID from
  the pool view), not the entryRef → `{ ok: true }`. Removes the object
  and its kept records; the tombstone stays server-side.

## Key facts about this repo (verified)

- The local pool: `src/shared/highlights-pool.ts` (`PoolEntry { poolId,
  origin: { runId, runLabel, source: JobSource, startSec, endSec,
  reason?, transcript?, clipRefs? }, collectionIds, mediaFile?, tiles? }`),
  the store in `src/main/highlights/pool.ts`, and the service doors
  (`saveRunToPool`, `deletePoolEntry`, `listPoolMaterial`,
  `assembleFromPool`, `seedSourceFromPool`, `makePoolEntrySelfContained`,
  …). `entryRef` for sync is the entry's `poolId`.
- A file-kind `origin.source` contains a **local path**. Sync metadata
  must carry the source in wire form only (vodId + duration for VOD; the
  media fingerprint for file entries) — a path must never enter metadata,
  exactly as paths never enter a job manifest.
- Wave 5.3/5.5 surfaces to extend: `src/main/cantrip/client.ts` (typed
  methods in the existing style), the Cantrip service (sync triggers +
  state), the hosted orchestrator's `keptKeys` parameter (currently
  always empty), and the pool view UI (where `listPoolMaterial`/pool
  state renders).
- An entry's media object: for a file entry, the [startSec, endSec] cut
  from its recording (shared cut path); for a VOD entry with copied
  tiles, its tiles stitched (shared concat path); for a VOD entry whose
  media is not local, the pool's existing self-contained machinery
  fetches it first (clip-pull, user's own login). The fingerprint is
  `{ sizeBytes, probeHash: hex sha256 of the media bytes, durationSec }`
  — the same discipline as job bundles.

## Deliverables

1. **Client pool methods** (`client.ts`): typed `getPool`, `syncPool`,
   `keepPool`, `completePoolKeep`, `deletePoolEntry(serverId)` in the
   existing style (token manager bearer, verbatim error codes + extras,
   presigned keep upload via the existing no-auth `uploadFile`).
2. **Sync engine** (`src/main/cantrip/pool-sync.ts`): a per-account sync
   ledger (app data beside the pool store — entryRef → { serverId,
   shelf, fingerprint, lastSyncedAt, dirty }) that is NOT settings and
   NOT the vault (it holds no secrets). Behaviour:
   - **Metadata sync**: push every local entry's path-free metadata
     (wire-form source, range, reason, transcript excerpt, collection
     ids, createdAt) + `deletedEntryRefs` for entries deleted locally
     since the last sync; adopt the response as the Cantrip-side truth
     (server ids, shelves, quota).
   - **Triggers**: after a connect completes, at service start when a
     grant is loaded, on local pool mutation through the service doors
     (debounced), and on pool-view load. Offline/unreachable → the sync
     stays pending and retries on the next trigger; the pool view says
     so (never a silent stale shelf).
   - **Sync-on-use**: when a hosted run is created from pool entries
     (assemble/seed doors), the orchestrator records entryRef per source
     key in the sidecar; when that job completes, sync those entries
     with `{ shelf: "cantrip", jobId }` so the server adopts the job's
     artifacts. If adoption doesn't verify (the response's shelf stays
     local / claimedShelf shows ungranted), the entry simply stays
     local-shelved — no error theatre, the state is visible in the view.
   - **Delete discipline**: deleting a local entry that is Cantrip-shelved
     also removes the Cantrip copy — `DELETE /pool/<serverId>` plus the
     tombstone in the next sync (the W4.5 discipline: the desktop
     deletion flow is the orchestrator). The pool view's delete confirm
     for such an entry names both shelves ("This also removes it from
     Cantrip"). Pooled media is never deleted by sync, quota, or
     downgrade — only by this user action or account closure.
3. **Explicit keep**: a **Keep on Cantrip** action on pool entries (and
   its state: keeping… / on Cantrip / couldn't — reason named). Flow:
   ensure the entry's media is local (self-contained machinery for VOD
   entries) → build the media object + fingerprint → `POST /pool/keep`
   (a 413 refuses before any upload, naming used/limit/declared) → PUT
   to the presigned URL → `POST /pool/keep/complete` → the ledger
   records the verified shelf. Keeping is idempotent: an entry already
   verified on Cantrip with the same fingerprint does not re-upload.
4. **Shelf visibility**: the pool view shows each entry's shelf —
   **This PC / Cantrip / Both** — from local presence + the sync
   ledger's server truth, plus the quota line "Pool on Cantrip: X of
   Y GB" (from `GET /pool`'s quota; hidden when not linked). An entry
   whose Cantrip copy exists but whose local media is gone still shows
   Cantrip (that is the point of the shelf).
5. **Kept claims in hosted prepare**: the orchestrator's `keptKeys` are
   now computed from the sync ledger's verified server state — a file
   source whose prep fingerprint matches a verified kept fingerprint,
   and a VOD source whose vodId matches a verified kept entry, are
   claimed at preflight. (The server verifies every claim; a rejected
   claim is already named in the 5.3 quote as `keptClaimRejected`.)
   State the matching rule you implemented in the run report.
6. **Tests** (vitest, house style; scripted fake server as in 5.3–5.5):
   - Client: exact bodies for sync/keep/complete; DELETE uses the server
     id; error extras (quota_exceeded numbers) ride through.
   - Metadata: a file entry's synced metadata contains no path anywhere
     (deep-scan the payload); VOD metadata carries vodId, never a path.
   - Sync engine: initial sync pushes entries + adopts server ids;
     local delete produces a tombstone + DELETE for a shelved entry;
     offline sync stays pending and lands on the next trigger; response
     shelves/quota adopted.
   - Keep: full flow with fingerprint = sha256 of the built media;
     413 refuses before any PUT (assert no upload call); idempotent
     re-keep does not re-upload; complete verifies → shelf recorded.
   - Sync-on-use: a completed pool-seeded hosted job triggers the
     adoption sync with its jobId; unverified adoption leaves the entry
     local without error.
   - Shelf view model: This PC / Cantrip / Both matrix incl.
     local-media-gone; quota line formatting; hidden when unlinked.
   - Kept claims: prepare claims a file source whose fingerprint is
     verified-kept and a VOD source whose vodId is kept; claims nothing
     when the ledger has no verified match.

## Hard rules

- No local path, platform credential, or model key in any sync payload,
  metadata field, or keep body — fingerprints and vodIds only.
- Local-only saves never trigger a keep and never spend quota (Q6);
  sync metadata is not a keep.
- The refresh token stays in the vault file; the sync ledger holds no
  tokens.
- No Settings slice, no MCP changes, no new dependencies without
  flagging in the run report.

## Gates

`npm run build` · `npm run typecheck` · `npm run typecheck:packages` ·
`npm run lint` (136-warning ratchet — do not raise) · `npm test` full
suite (baseline 4,538; report counts exactly as they come out — the two
known macOS flakes, rvc-runtime and widget-registry, are waived).

## Working rules

- Commit WIP at milestones on `wave/phase5-56-pool-sync`. Do NOT push,
  do NOT open a PR — the coordinator audits, pushes, opens the PR.
- Run report to `RUN-REPORT-PHASE5-W56.md` in the repo root: what
  shipped, the kept-claim matching rule, deviations, gate results with
  counts, and what the coordinator should check closely.
