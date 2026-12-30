# Run report — Phase 5 Wave 5.5: hosted Twitch VOD tile flow

Branch: `wave/phase5-55-vod-tiles` (base `16e4d6b`).
Status: WIP committed on the branch; **not pushed, no PR** (coordinator audits).

## What shipped

### 1. VOD prep — `src/main/cantrip/prep-vod.ts`

One prep surface for a `twitch-vod` source of a hosted run:

- **Candidates from recorded signals only.** `mappedSessionSignals` (the VOD
  arm of `runner.buildSourceCandidates`) was extracted to
  `src/main/highlights/vod-signals.ts` and is now called by both the local
  runner and VOD prep. `prepVodCandidates` runs `buildShortlist` over the
  mapped session signals with the same content-start clip/exclusion the local
  shortlist applies. No transcript and no scan: there is no local media, and
  the worker scans the uploaded bundle.
- **Tile plan through the shipped geometry.** `planTiles` (≤58 s tiles, 5 s
  pad, 2 s overlap) is called over the candidate ranges.
- **Clip pull through the existing driver.** `HighlightsRunner` gained a public
  `pullClipTiles` method and a shared `initializeClipMap` helper; it runs the
  exact create → confirm → download state machine, pacing, 429 backoff,
  reconciliation, and `clips.json` map the local clips phase uses. The
  orchestrator receives it through a small `HostedClipDriver` seam; no Twitch
  client was reimplemented and no Twitch call moved to the server.
- **One stitched bundle.** Downloaded tile files are concatenated in coverage
  order with the shared `concatReel` path. The segment map is derived from tile
  geometry: `clipStart = vodOffsetSec − measured tile duration`, `clipEnd =
  vodOffsetSec`, and the bundle's cumulative object offsets map to those spans —
  the same geometry the local render resolves (`bundleMapFromTiles`,
  `tileVodSpan`).
- **Declaration.** The result carries the bundle's `{ sizeBytes, sha256 }`
  (`sha256` is the existing `probeHash`), used by the upload declaration map.
- **Idempotence.** An intact bundle whose recorded tile set still matches the
  current plan is reused without calling the clip driver at all; the durable
  `clips.json` map means the driver never re-creates a held clip. The prep
  record gained an optional `tileIds` so reuse is safe when the candidate plan
  changes; file prep leaves it absent.
- **Exclusion.** A source whose tiles cannot all be fetched (driver refusal,
  unavailable VOD, an uncovered range) is excluded as a quiet source with an
  `excludedReason`; the quote names it. If every source is quiet/excluded,
  prepare refuses by name with the reasons appended.
- **Stage.** `fetching-clips` is written to `hosted.json` while the clip pull
  runs, and the run-card label is **“Fetching clips from Twitch.”**

### 2. Upload declarations — `client.ts` / `hosted.ts`

`CantripClient.requestUploads(jobId, declarations?)` sends
`{ declarations: { [sourceKey]: { sizeBytes, sha256 } } }` when any exist and
`{}` otherwise. The orchestrator builds declarations for `twitch-vod` sources
only; file sources are untouched.

### 3. Orchestrator + start UI

- `prepareHostedRun` now accepts `{ recordings, sessions, confirmDuplicateVod }`.
  `HighlightsService.createHostedRun` builds sources through the same
  `resolveCompilationSources` helper the local `startCompilation` door uses
  (files via `fileSourceFor`, sessions via the existing `SessionStore` +
  `matchVod` binding path, duplicate-VOD refusal, session membership recorded).
  Run creation is still the store's create-without-starting path.
- The renderer offers the destination for any selection (files, past streams,
  or mixed) when Cantrip is linked and entitled; both the single start and the
  compilation footer pass `recordings` + `sessions`. The quote panel shows an
  excluded source's reason.
- IPC argument validation accepts recordings and/or sessions (max 24 total).

### 4. Tests — `tests/cantrip-hosted-vod.test.ts` (+ start test)

- Candidate ranges from canned session signals, including the content-start
  exclusion.
- Tile-plan geometry and bundle segment map from canned tile geometry.
- Declaration equals the produced bundle's sha256 and size.
- Re-prep reuses the held bundle and does not re-run the clip driver.
- A failed tile fetch excludes the source with its reason named.
- All-sources-excluded refuses prepare by name.
- Upload bodies exact for file-only (`{}`) and declarations-present; mixed job
  declares only the VOD source.
- End-to-end VOD job: prepare → quote → confirm (declaration-bound upload) →
  `awaiting_selection` → ingest writes VOD-time artifacts → picks → render →
  reel assembled.
- Mixed file + VOD compilation completes the same legs.
- Start UI: session/VOD and mixed selections offer Cantrip when linked +
  entitled; hidden when unlinked or unentitled.
- `fetching-clips` stage is asserted during the driver call and on the run card.

## Genuinely kind-specific 5.4 work

None of the 5.4 legs needed a kind fork. Ingest translation, picks submission,
render polling, result download/assembly, convert-to-local, cancel, and
restart recovery all continue to operate on the sidecar segment map. The
kind-specific work is confined to:

- prep dispatch by source kind (`prepFileSource` vs `prepVodSource`);
- the VOD-only upload declaration map;
- the quote's excluded-source reason;
- session/file source derivation for create-without-starting;
- the start UI's selection gating and the `fetching-clips` stage/label.

## Deviations / notes

- `hosted-prep.json` gained optional `tileIds` (VOD bundle reuse correctness).
  File prep does not write it.
- Excluded VOD sources are represented as `quiet: true` plus `excludedReason`
  (the server never sees them; the quote names the reason). `HostedQuoteSource`
  gained optional `excludedReason`.
- `HOSTED_STAGES` / `HOSTED_STAGE_LABELS` gained `fetching-clips`.
- `asHostedPrepareInput` now returns `sessions` and `confirmDuplicateVod`; a
  selection with neither recordings nor sessions refuses with “Choose at least
  one stream to process on Cantrip.”
- The old start test that expected a mixed file + past-stream selection to hide
  the destination was updated: it now offers Cantrip, per the brief.
- No Settings slice, no MCP changes, no new dependencies.

## Gate results (final tree)

| Gate | Result |
| --- | --- |
| `npm run build` | exit 0 (only the pre-existing `import.meta`/chunk-size Vite warnings) |
| `npm run typecheck` | exit 0, 0 errors |
| `npm run typecheck:packages` | exit 0, 0 errors |
| `npm run lint` | exit 0 — **136 warnings / 0 errors** (ratchet held at 136) |
| `npm test` | **383 files passed; 4,538 tests passed / 0 failed** |

The full-suite count is the 4,522 baseline plus 16 added tests. The two known
macOS flakes (rvc-runtime, widget-registry) did not appear in this run.

## What the coordinator should check closely

1. **Bundle seam geometry.** The bundle concatenates the full downloaded tile
   files in coverage order. Each map entry covers that tile's actual clip span
   (`vodOffsetSec − measured duration` … `vodOffsetSec`). Adjacent tiles overlap
   by 2 s, so the bundle carries that overlap and a pick spanning a seam maps to
   both copies on the server render. This matches “stitch the downloaded tile
   files” and the local render's clip-start geometry, but if you want a
   duplicate-free bundle instead, the follow-up is slice-then-concat using
   `planPickMedia`-style ranges.
2. **Driver wiring.** W5.5 tests stub `HostedClipDriver`; the real
   `HighlightsRunner.pullClipTiles` path is the same create/confirm/download code
   the existing clips tests cover, but there is no test that wires a real
   `HighlightsRunner` (fake `ClipsProvider`) into `prepVodSource`. A small
   integration test there would close the loop.
3. **Excluded-source representation.** An excluded VOD is `quiet: true` plus
   `excludedReason` in `hosted.json`; confirm that this matches the 5.3
   quiet-source pattern you want, and that the quote copy reads well.
4. **Mixed ordering.** Sources follow the local compilation order: recordings
   first, then sessions. Declarations are keyed by the resulting `s2`/`s3`
   keys, not by selection kind.
5. **No push / no PR** — branch is ready for your audit.
