# BF3 — Adversarial Pass 2 Blockers (#776, #777)

Branch: `fix/ap2-sweep`
Scope: only #776 and #777; no clips/upload paths, no other findings.

## Design decisions

### #776 — pool protection fails closed

- `readProtectedRecordingPaths` in `src/main/highlights/pool.ts` now returns
  `ProtectedRecordingPathsResult`:
  `{ ok: true; paths: Set<string> } | { ok: false }`.
- `ENOENT` on the index file is a **known empty pool** (`{ ok: true, paths: empty }`):
  the pool was never used, so nothing is protected.
- Every other unknown state is `{ ok: false }`: the file exists but cannot be
  read, is not valid JSON, has the wrong version, `entries` is not an array, or
  any entry row is not a well-formed entry. Entry rows are validated with the
  same `storedEntry` parser `PoolStore` uses, but `PoolStore`'s own loading
  behavior (`readIndex`) is unchanged.
- The read path now uses `fs.readFileSync` directly instead of `readJson` so it
  can distinguish a missing file (`ENOENT`) from an unreadable or malformed
  one. `readJson` collapses both to `null`.
- `sweepAutoDelete` reads the result once at sweep start. On `{ ok: false }` it
  skips every source-recording deletion for that sweep (intermediates cleanup
  still runs), and logs:
  `The pool index could not be read, so no recordings were deleted.`
- The only production caller was `sweepAutoDelete` (service passes
  `this.pool.indexPath`); tests that omit `poolIndexPath` keep the old
  "no pool check" path.

### #777 — a prep-complete sibling still needs its recording

- `readReviewIfPresent` in `src/main/highlights/auto-delete.ts` now returns a
  three-state result: `present` / `missing` / `malformed`, instead of
  collapsing both missing and malformed to `null`.
- `siblingBlockReason`:
  - success report + missing review → blocks with
    `Another run for this recording has not been reviewed yet (<id>).`
  - malformed/unreadable review → blocks with
    `Another run for this recording has an unreadable review (<id>).`
  - other branches are unchanged: no report (still going), failed/interrupted,
    cancelled/partial with no review (terminal / unchanged), published, rendered-
    but-not-exported, and exported siblings all behave as before.
- Corrected the existing mislabeled test at the old
  `tests/highlights-auto-delete.test.ts:289`: it now uses a genuinely `failed`
  sibling and asserts the failed branch still blocks.
- Added a cancellation regression to pin the preserved terminal behavior.

## Regression tests

Files: `tests/highlights-pool.test.ts` (#776) and
`tests/highlights-auto-delete.test.ts` (#777).

Red-on-base verification (final tests against base code):

```sh
git checkout 686f915 -- src/main/highlights/pool.ts src/main/highlights/auto-delete.ts
npx vitest run tests/highlights-pool.test.ts tests/highlights-auto-delete.test.ts
```

Result: **5 failed / 39 passed**, exactly the new fail-closed cases:

- `#776` corrupt JSON index → recording deleted on base (test expects it kept)
- `#776` wrong-version index → recording deleted on base
- `#776` malformed entry row → recording deleted on base
- `#777` success-report sibling with no `review.json` → recording deleted on base
- `#777` sibling with malformed `review.json` → recording deleted on base

The two remaining #776 checks (missing index → deletion proceeds; valid index →
recording protected) pass on base as well, confirming they pin existing
behavior. The corrected failed-sibling test also passes on base, confirming the
failed branch is unchanged.

Green-after-fix verification:

```sh
npx vitest run tests/highlights-pool.test.ts tests/highlights-auto-delete.test.ts tests/highlights-sweep.test.ts
```

Result: **54 passed** (3 files).

## Gates (final tree)

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — exit 0, **0 errors / 134 warnings** (limit 136).
- `npm test` — **3,874 passed / 1 failed** (330 files, 3,875 tests). The sole
  failure was the known waived macOS `tests/rvc-runtime.test.ts` timeout
  (`surfaces received and total bytes from the runtime while downloading`,
  20,000 ms). Re-running that file alone passed **28/28**, confirming the flake.
  No widget-registry failure occurred in this run.

## For the auditor

- `storedEntry` is deliberately used as the validation gate for #776. It is
  stricter than the old path-only check, so a malformed row in an otherwise
  readable index fails the whole sweep closed. That is the intended "unknown
  pool state" behavior, not a behavior change to `PoolStore` runtime loading.
- `sweepAutoDelete` treats an omitted `poolIndexPath` as "no pool check"
  (unchanged for direct test callers); production always passes the path.
- The #777 missing-review block covers the non-terminal report statuses that
  can still reach that branch — `success` and `partial` (see the SB1 addendum
  below). `cancelled` reports with no review keep their terminal, non-blocking
  behavior; `failed`/`interrupted` block earlier.
- A malformed review blocks regardless of report status because its state is
  unknown; a published review still never blocks.

## SB1 addendum — `partial` siblings also block (2026-12-27)

BF3-SB1 send-back from the coordinator. The #777 missing-review block was
scoped to `report.status === "success"`, so a `partial` sibling with no
`review.json` still let the sweep delete the recording — the same fail-open
shape one status over. `partial` means prep finished with degradation: it
produced a report, it is reviewable, and its review/render still read the file
sources' recordings.

Change (`src/main/highlights/auto-delete.ts`, `siblingBlockReason`, in the
`otherReview.kind === "missing"` branch): block for every non-terminal report
status that reaches the branch — `success` and `partial` — with the same
plain-words reason
`Another run for this recording has not been reviewed yet (<id>).`
`cancelled` stays terminal and non-blocking (recorded design decision).
`failed`/`interrupted` still take their earlier branch, and the malformed-review
branch stays status-independent.

Regression: `tests/highlights-auto-delete.test.ts` →
"blocks when a partial-report sibling has no review.json yet (BF3-SB1)".
Exported run A + sibling run B (same recording, `partial` report, no
`review.json`) → the sweep does NOT delete the recording, and the skip reason
is recorded.

Red on the BF3 tree before the change:

```sh
npx vitest run tests/highlights-auto-delete.test.ts -t "partial-report sibling"
```

Result: **1 failed / 22 skipped** — `expected false to be true` at the
`fs.existsSync(source)` assertion (the sweep deleted the recording).

Green after the change:

```sh
npx vitest run tests/highlights-auto-delete.test.ts tests/highlights-pool.test.ts tests/highlights-sweep.test.ts
```

Result: **55 passed** (3 files).

Gates (final tree, 2026-12-27):

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — exit 0, **0 errors / 134 warnings** (limit 136).
- `npm test` — **3,875 passed / 1 failed** (330 files, 3,876 tests). The sole
  failure was the known waived macOS `tests/widget-registry.test.ts` browser
  timeout (`checks, reviews, and confirms from the library in a browser`,
  30,000 ms). No rvc-runtime failure occurred in this run.
