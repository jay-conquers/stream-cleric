# RUN-REPORT-HF-3 — #655 batch 3 of 4: persisted job record audit + the #640 seam

Branch: `fix/hf3-job-record`, cut from `main` @ `87bb2ca` (HF-2 merged).
Commits: `5a458ee` (WIP claim), `3b101a3` (record pins, seam, interrupted sentence),
`ed02830` (startup-reconcile ordering pin), then this report.
Session: `ses_d550a230fffeKVN6rlo9PF8BCL`.
No push, no PR, no edit to `collab/HANDOFF.md`.

## Audit table

| Requirement | Verdict | What the tree does / what changed |
|---|---|---|
| **1. Record completeness** — stage, per-step status + detail, report reason, timestamps, survives restart | **Found as-is** (pinned with tests) | `JobManifest` carries `step`, `steps` (status/startedAt/endedAt/detail), `heartbeat`, `createdAt`, and an optional `report` (status, summary, finishedAt, failedStep, reason, lastHeartbeat). A failed run's step record gets `endedAt` + `detail` = reason in `finish()`; a done step gets `startedAt`/`endedAt`. The manifest is one `job.json` under the runs root written through the durable-write pattern, so a fresh process reads the same record. New test reads a failed run back through a fresh store and asserts stage, step status/detail, report reason/step, createdAt, heartbeat, and step started/ended. One deliberate non-gap: an **interrupted** run's in-flight step is left `status: "running"` with `startedAt` but **no `endedAt`** — that is the #447 decision the store comment records ("keeps the in-flight step `running` on purpose so a retry can recognise it"), and the run's end is fully timestamped by `report.finishedAt` plus `report.lastHeartbeat`. Adding an `endedAt` to a step still marked running would contradict itself, so it was left alone. |
| **2. Restart reconcile** — kill mid-job → `interrupted` with a reason; Retry resumes at that step; reconcile before any new run can start | **Found as-is** (wiring confirmed and pinned; the end-to-end path now has one test) | `HighlightsJobStore.reconcileInterruptedRuns({ force: true })` writes an `interrupted` report naming `failedStep`, a plain reason, `finishedAt`, and `lastHeartbeat`, records the index row first (so an ending without a row is impossible), then writes the manifest; `HighlightsRunner.retryStep` resumes at the report's `failedStep` for an interrupted run and `execute` skips done steps. Wiring: `registerHighlightsIpc` calls `void service.reconcileInterruptedRuns()` (the service is constructed on that first `runtime.highlights()` call) **before** it registers a single channel, including `app:highlights-start`. Precisely: reconcile is kicked off at highlights **IPC registration**, not inside the service constructor; the store's `readdirSync` runs synchronously in that call, so the set of manifests it will inspect is fixed before any handler can be invoked, and a new run cannot be caught by the forced pass. Pinned by a new structural test in `tests/window-ipc.test.ts` asserting the reconcile call precedes the first handler registration. New restart test does the whole chain: abandon mid-transcribe → fresh store/index/runner over the same root → forced reconcile → `interrupted` + reason → `retryStep` → success, chunk reuse proven. |
| **3. Page surfacing** — running → step + detail; failed → reason + Retry; interrupted → sentence + reason + Retry; **does the interrupted sentence name the step?** | **Gap fixed** (step name) — the rest found as-is | Running: the run card shows `HIGHLIGHT_STEP_LABELS[step]`, the heartbeat line, and `stepDetail` (HF-2's "Transcribing chunk n of N"). Failed: the card shows the step label + `report.reason` and a Retry button, and the Moments panel repeats it with "Retry is on the run above." Interrupted: same card summary/reason and the same Retry affordance. **Gap:** the interrupted note said only "This run was interrupted before it finished." + reason — it did not name the step; the reason happens to say "while the transcribe step was running" (raw id) but the sentence did not. Changed `HighlightsView.tsx` (`highlights-stopped-note`) to add one plain clause from `report.failedStep` (falling back to the run's `step`): "This run was interrupted before it finished. It stopped at the transcribing step." Same pattern and label map as the failed note; no redesign. Also added `data-testid="highlight-detail-<runId>"` to the existing running step-detail span so the HF-2 progress line is directly testable (test hook only; markup and copy unchanged). |
| **4. The #640 seam** | **Built new** | `src/main/highlights/job-state.ts`: `ActiveJob { runId; step; detail? }` and `readActiveJob(runsRoot, index): ActiveJob \| null` — see below. Pure read: `readdirSync` + `readFileSync` only; it never writes, never reconciles, never constructs the store or service. It answers from the manifest (a run with no `report` is active — the exact test `viewFromManifest` uses to show `running`) and consults the run index for the one case the manifest cannot settle: the index row is written before the manifest when a run ends (`runner.finish`, `reconcileInterruptedRuns`), so a run the index already names as terminal is finished even if its manifest write lagged. Corrupt manifests are skipped. Ties on `createdAt` are left to directory order; no tie-break was needed for the contract. No IPC added, no close handling — #640 is untouched. |

The Highlights run model has **no `queued` status** (`RunStatus` is `running | success | partial | failed | cancelled | interrupted`; `HighlightsRunIndexRow.status` excludes `running`). A run is created already `running` (no report), so the brief's "queued/running" is exactly the seam's "manifest with no report" test; nothing is modelled as queued today.

## The seam as built

```ts
// src/main/highlights/job-state.ts
export interface ActiveJob {
  runId: string;
  step: string;
  /** The current step's latest detail line, when it has one. */
  detail?: string;
}

export function readActiveJob(runsRoot: string, index: HighlightsRunIndex): ActiveJob | null;
```

Behaviour: reads the run folders under `runsRoot`, parses each `job.json` with the store's own `parseManifest`, drops runs that have a report or whose `runId` already appears in `index.rows()`, takes the newest remaining by `createdAt`, and returns `{ runId, step, detail? }` from that manifest's current step. Returns `null` for an empty root, an unreadable root, only-finished runs, and corrupt-manifest-only folders. `detail` is omitted (not `undefined`-valued) when the current step has no detail line, matching how `HighlightsRunView.stepDetail` is built. Nothing imports it yet; #640 is the consumer.

## Tests added vs already present

Added:

- `tests/highlights-job.test.ts` — **"keeps a failed run's stage, step detail, reason, and timestamps for a fresh store"** (record completeness across a restart) and **"interrupts a run abandoned mid-transcribe at the next launch and retries from its persisted chunks"** (abandon on chunk 1 of 3 with inert timers, fresh index/store/runner over the same root, forced reconcile, assert `interrupted` + `failedStep` + reason + `lastHeartbeat` + index row, then `retryStep` succeeds and asks the helper for only `chunk-1.wav` and `chunk-2.wav`, reassembled at absolute times `[5, 305, 605]`).
- `tests/job-state.test.ts` (new, 7 tests) — newest running run with `runId`/`step`/`detail`; detail omitted when absent; only finished runs → `null`; empty root and missing root → `null`; index-already-terminal run → `null` even before its manifest catches up; unreadable manifest skipped while the readable run is still reported; read leaves the runs root byte-identical and with the same entries.
- `tests/highlights-screen.test.ts` — extended the existing interrupted-run test with the interrupted sentence, **the new step-name clause**, the reason, and the Retry note; new **"shows a running run's current step detail"** asserting "Transcribing chunk 2 of 3" in the card via the new test id.
- `tests/window-ipc.test.ts` — new structural test that the highlights startup reconcile is kicked off before the first highlights handler is registered.

Already present (not duplicated):

- **Failed run view**: `tests/highlights-screen.test.ts` "shows a failed run's step and reason, with a working retry control" already asserts the reason and clicks Retry; left as is.
- **Interrupted run view / Retry**: an interrupted-run Retry test already existed; only its missing copy assertions were added.
- **Store reconcile**: stale-heartbeat → `interrupted` (with `lastHeartbeat`), forced startup reconcile, fresh-heartbeat left alone, idempotence, and the index-row-first rule are already pinned in `tests/highlights-job.test.ts` and `tests/highlights-run-index.test.ts`.
- **Resume**: an existing test already resumes an interrupted run at its reported step without re-running completed steps, and another already proves `retryStep` re-transcribes only missing chunks — but both stay inside one store instance and the first one hand-builds the crash-shaped manifest. The new restart test is the missing combination: a genuinely abandoned run, a genuinely fresh store/runner, and chunk reuse in the same path.

## Deviations from the brief

1. **View tests live in `tests/highlights-screen.test.ts`, not `tests/highlights-view.test.tsx`.** No such file exists in the repo; `highlights-screen.test.ts` is the established happy-dom mount pattern for this view (and already held the failed/interrupted tests). Followed the real pattern rather than creating a parallel one.
2. **Requirement 2's phrase "reconcile runs at service construction"**: in the tree, reconcile is invoked at highlights **IPC registration**, immediately after the service is constructed on the first `runtime.highlights()` call and before any channel is registered. That satisfies the intent (no run can start ahead of it) and was confirmed plus pinned; it was not moved into the constructor (that would change main wiring beyond the audit).
3. **Added one `data-testid`** on the running step-detail span. Copy and markup are unchanged; it exists so the HF-2 progress line can be asserted directly.
4. **No `endedAt` added to an interrupted run's in-flight step** — rationale in the audit table; the deliberate #447 shape was kept.
5. **One extra seam behaviour recorded above**: `readActiveJob` treats an index row as authoritative over a lagging manifest. Both are "the same sources the page uses" (`runIndex` is the diagnostics/report source, manifests are the run list); this only removes a false "active" answer in the write window.

No new IPC, no runner step-logic change, no helper change, no HF-4 territory, no #640 code.

## Gates

Run with `~/node-v22.14.0-darwin-arm64/bin` and `~/python3.12/bin` first on `PATH`
(`node v22.14.0`, `npm 10.9.2`, `Python 3.12.16`), on the final code tree (`ed02830`):

| Gate | Result |
|---|---|
| `npm run typecheck` | clean (no output beyond the script banner) |
| `npm run typecheck:packages` | clean |
| `npm run lint` (`oxlint --max-warnings 136`) | **0 errors / 134 warnings** — identical to the base count measured on this branch before any code change (134 warnings at `5a458ee`); no new warnings |
| `npm test` (full suite) | **3,164 passed / 3,164 total, 295 test files passed (295)** — 0 failed, 0 skipped, 43s, exit 0 |

Disclosure: the full suite was run three times on the final code. Run 1 (at `ed02830`) was fully green at these counts. Run 2, after only this report was added and with **no code change**, showed **1 failed / 3,163 passed (1 failed file)**; the failing test's name was lost to output filtering, so it is not identified. Run 3 (the qualifying run above, same tree) was fully green, exit 0. Targeted runs of every touched suite were green throughout (72/72 for job-state + highlights-job + highlights-screen; 5/5 for window-ipc; 11/11 architecture), and the single failure did not reproduce. Under the repo's standing macOS flake rule the widget-registry browser timeout is the usual single-failure candidate, but this run's name was not captured, so it is not claimed as that.

Counts context: base `87bb2ca` holds 294 test files; this branch adds 1 file (`job-state`) and 11 test cases (7 job-state, 2 job-record/restart, 1 running-detail view, 1 IPC ordering), for 295 files / 3,164 tests.

This report commit changes only this markdown file.

## Coordinator addendum (post-build)

After this report was written, investigation of an unrelated CI failure
(issue #665) found a real defect in the batch substrate: writeAtomically
had zero tolerance for a transient rename failure, so one transient ENOENT
could silently lose a manifest write. The fix (PR #666, merge c69acd9)
retries the rename on transient codes only. This branch was rebased onto
main @ bdb4598 (which includes #666 and its bookkeeping #667) before its PR
was merged, and the coordinator re-ran the full gates on the rebased tree.
HF-3's design assumption is updated accordingly: a manifest write is
retried-not-guaranteed at the rename, and the record chain above is pinned
against the hardened writer.
