# RUN-REPORT — Highlights follow-on wave

Branch: `feat/highlights-followon` (base `f8d28b1`, latest main with HL1–HL4 merged)
Date: 2026-12-22
Status: implemented locally, not pushed, no PR opened, `collab/` untouched.

## Commits (local, newest first)

| Commit | Milestone |
|---|---|
| `091a05c` | Guidance copy rider (#443 interim) |
| `5db70b4` | #442 sentence-boundary snap at render time |
| `9ee4f92` | #438 auto-prepare on recording stop + one-time offers |
| `c3399c2` | #441 discard + prep-WAV reclaim |
| `54e5ede` | #439 interrupted-run resume |
| `ee4cb62` | Pool removal + reel fidelity (scope ruling) |

## Milestone 1 — Pool removal + reel fidelity

### Pool removal

- `src/shared/highlights-render.ts` — deleted `POOL_*` constants and `poolArgs`; updated the module header.
- `src/main/highlights/runner.ts` — removed the pool render loop, the pool export copy, the `pool` delivery-report artifact, and the pool comments.
- `src/shared/highlights.ts` — removed `poolExportFolder` from the settings shape, defaults, and patch merge.
- `src/main/highlights/review.ts` — removed pool outputs from the review view and `pool/` from the media-read whitelist.
- `src/shared/highlights-review.ts` — `outputs` is now `{ reel: string } | null`.
- `src/main/highlights/service.ts` — corrected the media-read comment.
- `src/renderer/components/HighlightsView.tsx` — removed the pool output list; corrected the approved-state copy.
- Tests/fixtures updated: `tests/highlights-job.test.ts`, `tests/highlights-render.test.ts`, `tests/highlights-review-service.test.ts`, `tests/highlights-screen.test.ts`, and the four `tests/fixtures/config/settings-*.expected.json` goldens (the `poolExportFolder` ripple).

### Reel fidelity

- `src/shared/highlights-render.ts` — removed the 1920×1080 cap (`min(1920,iw)` / `min(1080,ih)`). Intermediate cuts now use `scale=w='trunc(iw/2)*2':h='trunc(ih/2)*2'`, the only permitted change (≤1 px to even dimensions for H.264/yuv420p). No fps filter/conversion. Concat and loudnorm video passes remain stream copy.
- `tests/highlights-render.test.ts` — asserts source-resolution even-dimension handling, no `min(...)` cap, no `-r`, and no fps conversion.

## #439 — interrupted-run resume

- `src/main/highlights/runner.ts` — `retryStep` now:
  - keeps the failed-step path exactly as before (a `failed` step wins);
  - when no step is `failed` and the report status is `interrupted`, uses `report.failedStep` as the resume point, resets that step to `pending`, clears the report, and re-executes from it;
  - completed steps are skipped by the existing `done` check.
  - Resume is limited to the prep steps (`source`, `transcribe`, `scan`, `shortlist`); a report naming `review`/`render`/`upload` still returns unchanged (see Departures).
- `src/renderer/components/HighlightsView.tsx` — Retry is offered for `interrupted` as well as `failed`; the interrupted note points at Retry.
- `src/main/highlights/service.ts` — retry doc updated.
- Tests:
  - `tests/highlights-job.test.ts` — crash-shaped manifest (stale heartbeat, transcribe `running`, reconciled to `interrupted`) resumes at transcribe with `probe` never called and one transcription.
  - `tests/highlights-selection-ipc.test.ts` — `app:highlights-retry` resumes an interrupted manifest and leaves earlier steps `done`.
  - `tests/highlights-screen.test.ts` — interrupted runs show Retry and the resume note.

## #441 — pending-reel lifecycle

### Discard

- `src/main/highlights/job-store.ts` — `discardRun(runId)` removes the run directory (manifest and artifacts).
- `src/main/highlights/service.ts` — `discardRun(runId)` refuses unknown runs and refuses non-terminal/running runs with “Cancel this run before discarding it.”
- `src/main/ipc/highlights.ts` — new `app:highlights-discard` channel.
- `src/shared/api.ts`, `src/preload/index.ts` — typed bridge method.
- `src/renderer/components/HighlightsView.tsx` — Discard button on every run card, `ConfirmDialog` confirmation, local list removal after success.
- Tests: store directory/list removal (`highlights-job.test.ts`); service refuses running and unknown runs, and removes terminal runs (`highlights-review-service.test.ts`); IPC discard removes the directory and list entry (`highlights-selection-ipc.test.ts`); UI confirmation and removal (`highlights-screen.test.ts`); channel count/table updated (`window-ipc.test.ts`).

### WAV reclaim

- `src/main/highlights/job-store.ts` — every write of a manifest carrying a terminal report removes the run’s `audio.wav`; covers success, partial, failed, cancelled, and reconcile-interrupted.
- `src/main/highlights/scan.ts` — `ensureScanWav` re-derives `audio.wav` from the source with the exact transcribe-prep decode when it is missing, before reading loudness.
- Tests:
  - terminal success run has no `audio.wav` and keeps `transcript.json` (`highlights-job.test.ts`);
  - reconcile-interrupted reclaims the WAV (`highlights-job.test.ts`);
  - scan with a missing WAV re-derives it and still returns peaks/silence (`highlights-scan.test.ts`).

## #438 — auto-prepare on stream end

### Settings

- `src/shared/highlights.ts` — additive `autoPrepare`, `autoPrepareOfferSeen`, `reelBuildOfferSeen`, all default `false`; the patch merge only accepts booleans and keeps missing keys off for older files.
- Golden settings fixtures updated for the new keys.

### Trigger

- `src/main/highlights/auto-prepare.ts` — `HighlightsAutoPrepare`: only runs when the flag is on and the path is non-empty; logs and does nothing on a null path; skips when a start for that path is already pending or a non-terminal run exists for the same source.
- `src/main/stages/chat.ts` — the `onRecordStopped` edge calls the coordinator after the signals stop edge.
- `src/main/runtime.ts` — owns one shared `HighlightsService`, exposed to the stage context.
- `src/main/ipc/highlights.ts` — uses the shared service, so a desk Cancel reaches the runner that an auto-prepared run started.
- `src/main/stages/types.ts` — optional `highlights` service accessor on `AppContext`.
- Tests: `tests/highlights-auto-prepare.test.ts` covers off/known-path, enabled/known-path, null path, duplicate stop edge, existing non-terminal run, and post-terminal re-run. Settings defaults/legacy merge are covered there and in `tests/config-files.test.ts`.

### Offers

- `src/renderer/components/HighlightsView.tsx`:
  - first-open offer when the flag is off and `autoPrepareOfferSeen` is false;
  - after-first-rendered-reel offer when the flag is still off and `reelBuildOfferSeen` is false, driven by the review section reaching `rendered`;
  - Enable sets `autoPrepare` through `onSaveHighlights`; Enable/Dismiss mark the corresponding seen flag;
  - settings checkbox added for manual on/off.
- Tests: `tests/highlights-screen.test.ts` covers first-open render, dismiss, enable, suppression after seen/enabled, and the rendered-reel offer.

## #442 — sentence-boundary snap

- `src/shared/highlights-snap.ts` (new) — one pure shared function `snapPickRange`, plus `snapPicksForRender`:
  - IN → containing sentence start; OUT → sentence end;
  - whisper segment boundaries first; word timestamps + `. ! ?` inside a segment;
  - bound `SENTENCE_SNAP_LIMIT_SEC = 4` (named, in the 3–5 s range);
  - fallback to nearest silence edge inside the bound; otherwise keep the proposal;
  - pad `SENTENCE_SNAP_PAD_SEC = 0.25` (named, in the 0.2–0.4 s range), clamped to `[0, duration]`;
  - re-applies `MIN_CLIP_SEC = 10` / `MAX_CLIP_SEC = 90`, trimming OUT to the latest usable sentence end or hard-clamping only when none exists; short clips extend at a boundary.
- `src/main/highlights/runner.ts` — `renderRanges(dir)` is the single place picks become render inputs. Both preview cuts and the final reel call it; there is no second snap copy. Pool clips no longer exist.
- Tests: `tests/highlights-snap.test.ts` covers in/out snap, word punctuation, bounded silence fallback, no-boundary, pad/clamp, max re-trim at a boundary, hard clamp, min extension, render-input mapping, and span splitting. `tests/highlights-job.test.ts` verifies `startReview` actually renders the snapped `-ss`/`-t`.

## Rider — no-recording guidance copy (#443 interim)

- Included, not dropped.
- `src/renderer/components/HighlightsView.tsx` — the no-folder and no-recordings empty states say Highlights builds reels from local recordings and point at OBS Settings → Output → Recording. Copy only; no control promises or hints at Twitch pull.

## Gates

Run from the checkout root after all code changes:

| Gate | Result |
|---|---|
| `npm run typecheck` | **PASS** — exit 0, no output (clean). |
| `npm run typecheck:packages` | **PASS** — exit 0, no output (clean). |
| `npm run lint` | **PASS** — exit 0, **0 errors, 135 warnings**. At or below the 135 brief baseline (and the 136 CONTEXT ratchet). No new warnings from this wave. |
| `npm test` | **PASS** — exit 0, **244 test files passed, 2,029 tests passed**, 20.10 s on the final re-run (20.93 s on the immediately preceding identical run). The known macOS `widget-registry` flake did not occur. |

Note: `npm ci` was run first because `node_modules/` was absent in this checkout; it installed the locked dependency set with no manifest/lockfile change.

## Departures / interpretation calls (reported, not silent)

1. **Offers are marked seen on first display as well as on Enable/Dismiss.** The brief says each action marks the corresponding seen flag and each offer is “shown at most once ever.” To honour “once ever” even when the user navigates away without clicking, the component persists the seen flag when the offer first renders, while a local state keeps it on screen for that visit. Enable/Dismiss also write the flag idempotently.
2. **Interrupted resume covers prep steps only.** `retryStep` resumes `source`/`transcribe`/`scan`/`shortlist`. An interrupted report naming `review`/`render`/`upload` returns unchanged, because the existing `execute` loop only advances prep steps and the render/review paths have their own service transitions. This preserves the failed-run path byte-for-byte.
3. **Max-duration re-trim will not trim below the 10 s minimum.** “Latest sentence end inside the limit” is taken to mean a sentence end usable as a clip end (`start + MIN_CLIP_SEC` through `start + MAX_CLIP_SEC`). If none exists there, it hard-clamps at the max. A literal latest-end-inside-limit could produce a clip shorter than 10 s.
4. **Silence fallback is direction-aware.** IN looks only at silence edges at or before the proposal; OUT only at or after it. This keeps the fallback on the side the snap is already moving. The brief says “nearest silence-span edge inside the bound” without specifying a side.
5. **One shared `HighlightsService` instance.** Previously the IPC module constructed the only service. It now lives on `Runtime` and is supplied to both the IPC module and the chat stage. This is necessary for desk Cancel to reach an auto-prepared runner; two independent service instances would each own only their own controllers.
6. **No UI override for manual trims.** Per the issue, manual trims snap too. A UI override was not added; it was out of scope and not trivial in this wave.
7. **Pool removal removed the setting outright, with no migration shim.** `poolExportFolder` is dropped from the loaded shape and therefore from the next save. The golden fixtures were updated to the new shape. This matches the scope ruling (“comes out entirely”).
8. **Rider included.** It was not dropped.

## Not changed / not done

- No changes under `collab/`.
- `brief-followon.md` remains the untracked input file; it was not committed.
- No new npm dependencies.
- No push and no pull request.
- No release/tagging action.
