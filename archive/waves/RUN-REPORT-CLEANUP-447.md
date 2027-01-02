# Run report — Cleanup wave batch 3: #447 reconcile settles crash-orphaned review/render steps

- Branch: `fix/447-reconcile-settle` (created from `main` at `ce17d5c`)
- Builder: Flash (ollama-cloud/deepseek-v4.1-flash) via OpenCode
- Session: `ses_d57b66dcaffevq7EPh6U816c3y`
- Date: 2026-12-24

## Files changed

- `collab/WIP.md` — the claim row (first commit, `c98c760`).
- `src/main/highlights/job-store.ts` — `reconcileInterruptedRuns` now settles running
  step records on manifests that already carry a report (`45b7320`).
- `tests/highlights-job.test.ts` — five new tests covering the reported-manifest
  settlement, the no-op case, the heartbeat liveness guard both ways, and idempotency.
- `RUN-REPORT-CLEANUP-447.md` — this report.

## Does the index row carry step state?

No. `runIndexRow` (`src/main/highlights/run-index.ts`) builds a row from
`runId`, `sourceName`, the report's `status` / `finishedAt` / `failedStep` /
`reason`, and `createdAt`; it never reads `manifest.steps`. Settling a step
changes none of those fields, so the index row for the run is already correct
and `HighlightsRunIndex.record` would treat it as `sameRow` and skip the write.
Therefore the fix writes the manifest only; no index write is needed or added.
The existing #485 no-report ordering (index row first, then manifest) is left
untouched.

## What changed

In `reconcileInterruptedRuns`, a manifest is no longer skipped outright when it
has a report. The same liveness guard used by the no-report path (`force`, or a
heartbeat older than `HEARTBEAT_STALE_MS`) now runs first. For a reported
manifest that passes the guard:

- No step is `running` → `continue` with no write and no count.
- Any step is `running` → each running step is settled the way the runner
  records a failure: `status: "failed"`, its `startedAt` preserved, `endedAt`
  set to `now`, and `detail: "The app stopped while this step was running."`.
  The settled manifest is written and counted once.

The no-report path is unchanged: it still writes an `interrupted` report,
leaves the in-flight step `running` for retry to recognise, records the index
row first, then the manifest, and counts one.

## Judgment calls

1. **`interrupted` reports are left alone.** A manifest whose report status is
   `interrupted` is skipped by the new reported-manifest branch. That status is
   written by this same method, and its in-flight step is kept `running` on
   purpose so `retryStep` can recognise it (pinned by
   `tests/highlights-job.test.ts` and by the second-start assertion in
   `tests/highlights-run-index.test.ts`). Settling it on the next reconcile
   would erase that marker and change the pinned count from 0 to 1. Review and
   render only run after an analysis report of `success` / `partial` /
   `failed` / `cancelled`, so the crash-orphaned post-analysis case is still
   covered. Without this exclusion the existing index test fails; the brief's
   "keep existing counts" rule and that test take precedence.
2. **The guard runs before the report branch.** This keeps one staleness check
   for both paths and does not change no-report behaviour.
3. **`manifest.step` is not changed.** Only step records are settled; the
   report, the run's status, artifacts, and the manifest's current `step` stay
   as they were.
4. **Detail string** is the brief's plain sentence, "The app stopped while this
   step was running." — the same voice as the interrupted-run reason.
5. No new step status is introduced (the parser accepts only
   pending/running/done/failed).

## Red / green evidence

Red first, on the unmodified `job-store.ts`:

```
$ npm test -- tests/highlights-job.test.ts
 Test Files  1 failed (1)
      Tests  3 failed | 22 passed (25)
```

The three failures were the settle-at-force test, the settle-on-stale-heartbeat
test, and the idempotency test, all failing on
`expected +0 to be 1 // Object.is equality` — the unmodified code returned 0
because it skipped the reported manifest. The two guard tests (fresh heartbeat
not settled, no-running-step no-op) passed before and after, as expected.

After the fix:

```
$ npm test -- tests/highlights-job.test.ts tests/highlights-run-index.test.ts
 Test Files  2 passed (2)
      Tests  45 passed (45)
```

## Gates (PATH: `~/python3.12/bin:~/node-v22.14.0-darwin-arm64/bin` first)

- `npm run typecheck` — clean (exit 0).
- `npm run typecheck:packages` — clean (exit 0).
- `npm run lint` (`oxlint --max-warnings 136`) — 0 errors, 134 warnings
  (unchanged from `main`'s 134; the new code adds no warning). At the brief's
  ≤ 134 limit.
- `npm test` (full suite) — **3003 passed, 1 failed, 0 skipped (3004 total;
  279/280 files passed)**. The only failure is the waived
  `tests/widget-registry.test.ts` browser timeout ("checks, reviews, and
  confirms from the library in a browser", 30000 ms exceeded). No rvc-runtime
  timeout occurred.

## Commits

- `c98c760` chore(collab): claim #447 reconcile settle
- `45b7320` fix(highlights): settle crash-orphaned review/render steps at reconcile (#447)
- (this report is the final commit)

No push, no PR, no `collab/HANDOFF.md` edit.
