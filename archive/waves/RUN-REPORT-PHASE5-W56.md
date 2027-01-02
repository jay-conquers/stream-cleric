# Run report — Phase 5 Wave 5.6: Pool sync client

Branch: `wave/phase5-56-pool-sync` (off main `a8820ea`, includes Waves 5.1–5.5).
Status: WIP committed at `ea19bc4`, `b29e35a`, `7b39d37` (plus the final report commit). Not pushed, no PR — coordinator audits.

## What shipped

### 1. Client pool routes (`src/main/cantrip/client.ts`)
Typed methods in the existing style, all bearer-authenticated through the token manager:

- `getPool()` → `GET /pool`
- `syncPool(input)` → `POST /pool/sync` with the exact `{ entries, deletedEntryRefs }` body
- `keepPool(input)` → `POST /pool/keep` with `{ entryRef, metadata, fingerprint, sizeBytes, sha256 }`
- `completePoolKeep(entryRef)` → `POST /pool/keep/complete` with `{ entryRef }`
- `deletePoolEntry(serverId)` → `DELETE /pool/:serverId` (server id, never the entryRef)
- The presigned keep PUT reuses the existing no-auth `uploadFile(url, filePath, sizeBytes)`.

Every non-2xx stays a `CantripApiError` with the status, verbatim `error` code, and `extras` (so the 413 `quota_exceeded` used/limit/declared numbers ride through untouched).

### 2. Shared wire vocabulary (`src/shared/cantrip-pool.ts`, new)
Types for the server view, quota, sync/keep bodies, the desktop shelf (`pc` / `cantrip` / `both`), and the pure helpers:

- `poolEntryMetadata(entry, fingerprint)` — the path-free metadata builder. A file source becomes `{ kind: "file", fingerprint }`; a Twitch VOD becomes `{ kind: "twitch-vod", vodId, durationSec }`. Range, reason, a bounded transcript excerpt, collection ids, and ISO `createdAt` travel; a path has no slot.
- `poolShelf(localMediaPresent, serverShelf)` — This PC / Cantrip / Both, including a Cantrip copy whose local media is gone.
- `poolQuotaLine(quota, linked)` — `Pool on Cantrip: X of Y GB`, hidden when unlinked or unread.
- `computeKeptKeys(...)` — the kept-claim rule (see below).

### 3. Sync engine (`src/main/cantrip/pool-sync.ts`, new)
A per-account ledger at `<config>/highlights/pool/pool-sync.json`, beside `pool.json` — not settings, not the vault, no token.

- **Metadata sync** pushes every local entry's path-free metadata plus `deletedEntryRefs` (explicit tombstones and any ledger record whose local entry vanished), then adopts the response's server ids, shelves, fingerprints, and quota. Records for vanished entries are dropped after a successful sync so a tombstone is never re-sent.
- **Triggers**: service start (grant loaded), connect completion, pool-view load, debounced service-door mutations, and a completed pool-seeded job. Offline/unreachable leaves `pending` + `lastError`; the next trigger retries. `syncNow` never throws for a network failure.
- **Delete discipline**: `beforeLocalDelete` calls `DELETE /pool/<serverId>` first for a Cantrip-shelved entry (404 tolerated as already gone), then records the tombstone for the next sync. Other failures propagate, so the local delete stops rather than orphaning the shelf.
- **Sync-on-use**: `markJobCompleted(entryRefs, jobId)` pushes `{ shelf: "cantrip", jobId }` on the next sync. A response that stays `local` simply leaves the entry local; no error is raised.
- **Keep**: builds the media object, refuses to re-upload a verified entry with the same fingerprint, calls `/pool/keep`, PUTs to the presigned URL, calls `/pool/keep/complete`, and records the verified shelf/fingerprint/sha256. A 413 never reaches the upload step.

### 4. Highlights integration (`src/main/highlights/service.ts`)
- `setPoolSyncBridge(...)`: shelf/keep/error/server-id/quota/pending into `listPoolMaterial`, pool mutations into the debounced sync, and `beforeDelete` into the remove doors.
- `buildPoolEntryMedia(poolId)`: a file entry's `[startSec, endSec]` cut from its recording (shared `intermediateArgs` cut path, written as a keep temp — it does **not** convert the entry to self-contained); a VOD entry's copied tiles stitched in coverage order. Fingerprint = size + hex sha256 of the built bytes + probed duration.
- `poolSyncEntries()` and `poolEntryMediaPresent()` for the engine.
- `createHostedRunFromPool(entryIds)`: creates a hosted run's manifest/selection from saved moments and returns `entryRef` per source key.

### 5. Hosted prepare (`src/main/cantrip/hosted.ts`, `hosted-sidecar.ts`)
- `keptKeysFor({ sources, fingerprints })` provider takes precedence over the static `keptKeys` and is called with prep's fingerprints at quote time.
- The sidecar gains `poolEntries` (source key → entryRef) and `poolAdopted`; a completed job hands its map to the pool engine exactly once.
- `poolEntryIds` is accepted by `HostedPrepareInput` / the IPC argument parser, and `createRunFromPool` creates the run through the new door.

### 6. Pool view (`HighlightsView.tsx`, shared `PoolMaterial`)
- Per-entry shelf chip (**This PC / Cantrip / Both**) and keep state (**Keeping… / On Cantrip / couldn't — reason**).
- Quota line from `GET /pool`'s quota, hidden when unlinked.
- A pending-sync line so an offline sync is never a silent stale shelf.
- **Keep on Cantrip** action.
- **Start on Cantrip** for checked saved moments (the pool→hosted door).
- In-app delete confirmation that says "This also removes it from Cantrip" for a shelved entry (no native dialog, per the repo's renderer rule).

### 7. IPC / preload / API
`app:cantrip-pool-keep`, `app:cantrip-pool-sync`, `cantripPoolKeep`, `cantripPoolSync`, and the updated `window-ipc` channel inventory.

## Kept-claim matching rule (implemented)

A source may claim only when the ledger record's **server shelf is `cantrip`** (verified media after keep/complete or a verified adoption). A `local` shelf never claims.

- **File source**: the prep fingerprint must equal a verified kept record's fingerprint field for field — `sizeBytes`, `probeHash` (hex sha256), and `durationSec`.
- **Twitch VOD source**: the source's `vodId` must equal a verified kept record's `vodId`.

The server re-verifies every claim; a rejected claim is named by preflight as `keptClaimRejected` and quotes full. A missing or different fingerprint/vodId claims nothing.

## Deviations / decisions to flag

1. **Keep media**: a file entry is cut from its recording into a keep temp in the pool media dir (the entry is not converted to self-contained); a VOD entry's copied tiles are stitched. If a VOD entry has no copied tiles yet, it first calls the pool's existing `completePoolMedia` (the run's current segment map). If the media is still not local, it refuses with a named reason. It does **not** add a new VOD clip-pull path just for keep.
2. **Pool→hosted door** is a small extension beyond the stated minimum: `createHostedRunFromPool`, `poolEntryIds`, and the "Start on Cantrip" control. The sidecar maps **one entryRef per distinct source key**; if several saved entries share one source identity, only the first is recorded for adoption.
3. **Delete confirm** is an in-app two-step confirmation rather than `window.confirm`, because `tests/no-native-dialogs.test.ts` forbids native dialogs in the renderer.
4. **Ledger location** is `<config>/highlights/pool/pool-sync.json` (beside the pool store). It holds no secret and is not a Settings slice or vault file.
5. **No new dependencies, no Settings slice, no MCP changes.**
6. `HostedOrchestratorOptions.keptKeys` is retained for existing callers; `keptKeysFor` is the new path.

## Gates

| Gate | Result |
| --- | --- |
| `npm run build` | exit 0 |
| `npm run typecheck` | exit 0 |
| `npm run typecheck:packages` | exit 0 |
| `npm run lint` (`--max-warnings 136`) | exit 0, **136 warnings / 0 errors** |
| `npm test` (full) | **386 files passed, 4,565 tests passed, 0 failed** |

Baseline was 4,538; this wave adds 27 tests. The two macOS flakes (`widget-registry`, `rvc-runtime`) did not fail in this run; no waiver was needed. (An earlier run did hit the known `widget-registry` browser timeout; the final run was clean.)

## What the coordinator should check closely

1. **Path-free guarantee**: `tests/cantrip-pool-sync.test.ts` deep-scans the actual `/pool/sync` body for a file entry's path and checks the VOD body for `vodId` with no broadcaster/session fields. Also spot-check `poolEntryMetadata` for any future field.
2. **Tombstone lifecycle**: `beforeLocalDelete` → `DELETE /pool/<serverId>` → tombstone → next sync → ledger record dropped. In particular, confirm a second sync does not re-send the tombstone.
3. **`poolSync()` construction timing**: it is built lazily on startup (`runtime.start()`), on linked `cantrip-status`, and on pool view use. A connect completed purely inside `CantripService` does not build it until the next status/pool call — verify that matches the intended UX.
4. **Pool→hosted source mapping**: one entryRef per distinct source; multiple moments on one source adopt only the first. Decide whether that is acceptable for this wave.
5. **Keep media for VOD**: tiles are stitched; a VOD with no local tiles calls `completePoolMedia` and then refuses if still absent. Confirm that is the intended "existing machinery" reuse.
6. **Delete refusal behavior**: a non-404 DELETE failure blocks the local delete. Check that this matches the W4.5 discipline (the desktop flow is the orchestrator).
7. **UI shelf freshness**: `listPoolMaterial` awaits the on-view sync, so the chip/quota reflect the just-returned server truth; an offline sync leaves the pending line visible.
