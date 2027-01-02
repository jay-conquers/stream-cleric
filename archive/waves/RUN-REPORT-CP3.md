# RUN REPORT — #443 CP-3: JobManifest v2 surgery (Fork A)

Branch: `clip-pull/cp-3`. Not pushed, no PR.

## Result

`JobManifest` is now version 2. `sourcePath: string` is replaced by a
discriminated `source: JobSource`. The parser accepts v1 and v2 (v1 upconverts
in memory to a file source); nothing writes v1. A new `"clips"` step joins the
step union, closed out for file runs during prep. Every `sourcePath` consumer
was migrated; file-run behavior is byte-identical everywhere user-visible, and
the full existing suite plus the new tests pass (the one failure is the
standing waived `widget-registry` browser timeout).

## Files changed

Source (10 + 1 new):

- `src/shared/highlights.ts` — `JobSource`, `JobManifest v2`, `"clips"` step +
  label, `HighlightsRunView.sourceName`/`sourceKind`, `HighlightsRunIndexRow.sourceKind`.
- `src/main/highlights/source.ts` (new) — `sourceNameOf`/`sourcePathOf`/`sourceStartMsOf`.
- `src/main/highlights/job-store.ts` — `parseManifest` (v1+v2), `parseSource`,
  `createRun(source)`, `viewFromManifest`, `closeClipsForSource` + `CLIPS_CLOSED_DETAIL`.
- `src/main/highlights/run-index.ts` — `runIndexRow` derives name+kind from source; `storedRow` defaults old rows to `"file"`.
- `src/main/highlights/runner.ts` — `startRun`/`startRunId`, `performStep` source reads, `finish` closes clips.
- `src/main/highlights/service.ts` — `startRunId`, `pending()`, `candidates()`, prompts, thumbnails.
- `src/main/highlights/job-state.ts` — `readActiveJob` source name.
- `src/main/highlights/auto-delete.ts` — source path reads.
- `src/main/highlights/export.ts` — bundle basename from `sourceNameOf`.
- `src/shared/mcp-tools.ts` — `runRow` reads `sourceName`.
- `src/shared/api.ts` — `highlightsStartRun` resolves the run id (renderer only).
- `src/main/ipc/highlights.ts` — `app:highlights-start` → `startRunId`.
- `src/renderer/components/HighlightsView.tsx` — run-card name, pending-start by run id.

Tests (14 changed + 1 new): see "Existing-test changes" below.

## `sourcePath` grep hits — how each was migrated

### Manifest-field reads (the 11 brief items)

1. **JobStore** (`job-store.ts`) — `parseManifest` accepts v1 and v2; `createRun`
   now takes the `source` object. File dir-naming (from the recording path) is
   unchanged.
2. **Run index** (`run-index.ts`) — `runIndexRow` persists `sourceName` +
   `sourceKind` from `source`; `storedRow` defaults a row without `sourceKind`
   to `"file"` (old rows read fine).
3. **`readActiveJob`** (`job-state.ts`) — `sourceName: sourceNameOf(source)`.
   *(Disclosure: the brief's "the job start comes from `source.startMs`" has no
   matching field — `ActiveJob` carries `sourceName`/`step`/`detail`, no start
   time, and the close-guard never reads a start time. The only manifest-source
   read here is the name, which is what was migrated.)*
4. **Auto-prepare dedupe** (`auto-prepare.ts`) — unchanged. File sources only;
   `run.sourcePath` still holds the recording path on the view, so the dedupe
   comparison is identical.
5. **Desk pending-start matching** — lives in the renderer
   (`HighlightsView.tsx`), not `src/main/desk.ts` (no such file). The
   `sourcePath`-equality fallback is deleted; the start now resolves the run id
   at creation (see `startRunId`) and the desk selects by id only.
6. **Desk run rows** (`HighlightsView.tsx`) — `{run.sourceName}` instead of
   `baseName(run.sourcePath)`.
7. **`service.pending()` rows** (`service.ts`) — `run.sourceName`.
8. **Prompt source names** (`service.ts`) — `buildSelectionPrompt`/`buildTitlingPrompt`
   receive `sourceNameOf(manifest.source)`. File-run strings are unchanged
   ("stream.mp4", "the recording"); clip-run wording is CP-5.
9. **MCP `highlights_start`** (`mcp-server.ts`) — no manifest-source read
   existed; external behavior unchanged (the discriminated start payload is
   CP-4). The `sourcePath` hits at `mcp-server.ts:1031`/`:1787` are the source
   *listing* (`HighlightsSourceFile.path` → `sourceIdForPath`), not the manifest,
   and are unchanged.
10. **MCP run rows** (`mcp-tools.ts` `runRow`) — `fileName(row.sourceName)`
    instead of `fileName(row.sourcePath)`. `fileName` takes the last segment, so
    file-run strings are byte-identical.
11. **Export bundle** (`export.ts`) — `exportBasename` derives from
    `sourceNameOf(source)`; `path.parse(...).name` still strips the extension,
    so file-run bundle names are identical.

### Non-manifest `sourcePath` (left as-is, by design)

- `install-ids.ts` `sourceIdForPath` / `mcp-server.ts` source-listing — source
  picker ids, not the manifest.
- `candidates.ts` `frameExtractionArgs`/`readCandidates` `sourcePath` param —
  an ffmpeg/media path, not the manifest.
- `runner.ts` `signalsPathFor`/`defaultSourceStart`/`sourceStartMs` dependency,
  and the `sourcePath` local derived from `sourcePathOf` — file-path plumbing.
- `service.ts`/`api.ts`/preload/ipc `startRun(sourcePath)` params.
- `highlights-signals.ts` `sourceStartMs` — signal-slicing parameter.
- `HighlightsRunView.sourcePath` — retained on the view (empty for a clip run)
  so the desk's path joins keep working.

## Existing-test changes (reason per file)

- `highlights-job.test.ts` — `createRun` now takes a `JobSource` (was
  `(path, startMs)`); `version` expectation 1→2; `sourceStartMs`→`source`;
  `{ version: 2 }` rejection fixture → `{ version: 3 }` (v2 is now a valid
  version, so the "rejects an unknown version" assertion now uses v3). Adds the
  clips-step prep test. *Mechanical v2-shape update.*
- `highlights-model.test.ts`, `highlights-review-service.test.ts`,
  `highlights-thumbnail-state-gate.test.ts`, `highlights-selection-ipc.test.ts`,
  `highlights-export.test.ts`, `highlights-auto-delete.test.ts` — `JobManifest`
  fixture → v2 `source` shape. *Mechanical.*
- `highlights-auto-prepare.test.ts`, `highlights-screen.test.ts`,
  `highlights-settings-persist.test.ts` — `HighlightsRunView` fixtures gain
  `sourceName`/`sourceKind`. `highlights-screen.test.ts` also updates the
  `highlightsStartRun` mock to return a run id (the renderer API now resolves a
  string). *View-shape + start-return-type.*
- `highlights-run-index.test.ts` — `row()` and `index.rows()` expectations gain
  `sourceKind`; `createRun` signature; one `JobManifest` fixture → v2. Adds the
  old-row-default test. *Row-shape + mechanical.*
- `job-state.test.ts` — `createRun` signature; `index.record` gains `sourceKind`.
  *Mechanical.*
- `mcp-highlights-export.test.ts`, `mcp-highlights-suite.test.ts` — the raw run
  row fixtures gain `sourceName`/`sourceKind` (the redactor now reads
  `sourceName`, so a fixture that only carried `sourcePath` would redact to an
  empty name). *Redaction-source change.*
- `diagnostics-export.test.ts`, `mcp-highlights-agent.test.ts`,
  `highlights-proposal-contention.test.ts` — left as v1 JSON fixtures (untyped,
  written with `writeJson`/`writeFileSync`). They now exercise the v1-upconvert
  path and still pass; no change needed. *Intentional, see disclosures.*

No behavior assertion was weakened or deleted.

## New tests

- `tests/highlights-manifest-v2.test.ts` — v1 fixture loads through parser and
  store (upconverted, `startMs` from `startedAtMs`), v2 file + twitch-vod
  round-trips (incl. muted segments / null), missing + malformed source rejected.
- `tests/highlights-job.test.ts` — a file run's prep report closes the `clips`
  step (`status: "done"`, "Skipped…" detail).
- `tests/highlights-run-index.test.ts` — an old-format index row (no
  `sourceKind`) reads back with `sourceKind: "file"`.

## Disclosures (design decisions)

1. **`sourceName` for a twitch-vod source is the `vodId`.** No clip runs exist
   in this batch and none can be created, so this is dead code; it is a stable
   placeholder until CP-5 defines the clip-run label. File runs are unaffected.
2. **v1's start field is `sourceStartMs`, not `startedAtMs`.** The brief's
   "`startMs` from `v1.startedAtMs`" maps to `startMs: v1.sourceStartMs`, which
   is the field today's writer actually emits.
3. **`readActiveJob` has no start-time field** (see item 3 above).
4. **Pending-start "match by run id" required the run id at creation.** The
   renderer previously matched by `sourcePath`. To match by id I added
   `runner.startRunId`/`service.startRunId`, and changed the renderer's
   `app:highlights-start` IPC (and `StreamClericApi.highlightsStartRun`) to
   resolve the run id as soon as the manifest is created, while the run keeps
   running and its state is read back through the list. MCP (`startHighlightRun`
   → `service.startRun`) and auto-prepare still resolve the finished view, so
   their external behavior is unchanged.
5. **`clips` closes to `status: "done"` with detail**
   `"Skipped: the source is a recording, not a Twitch VOD."` — the existing
   step-status vocabulary (the same shape as the signals-only "Skipped:" detail).
6. **Untyped v1 JSON fixtures were left as v1** (diagnostics, agent, contention)
   rather than rewritten to v2: they are plain `writeJson`/`writeFileSync`
   payloads, not `JobManifest`-typed, and now serve as implicit upconvert
   coverage alongside the dedicated v1 test.

## Gates

- `npm run typecheck` — clean (0 errors).
- `npm run typecheck:packages` — clean (0 errors).
- `npm run lint` — 0 errors, 134 warnings (≤ 136 ratchet).
- `npm test` — **3,537 passed / 1 failed / 3,538 total** (299/299 files). The
  sole failure is `tests/widget-registry.test.ts` "checks, reviews, and confirms
  from the library in a browser" — the standing waived macOS
  `widget-registry` browser timeout (30000 ms). No other failures.
