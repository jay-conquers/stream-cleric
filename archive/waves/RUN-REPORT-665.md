# Run report — #665: durable-write rename retry + agent-runtime test teardown

Branch: `fix/durable-write-rename-retry` (from `main` @ `d8f23c2`)
Scope: the two fixes in `BRIEF-665.md`. No push, no PR, no other code changes.

## Fix 1 — bounded rename retry in `src/shared/durable-write.ts`

- `writeAtomically` now calls a private `renameWithRetry(ops, tmp, file)` in place of the
  single `ops.rename(tmp, file)`. Only the rename is retried.
- Retried codes: `ENOENT`, `EPERM`, `EACCES`, `EBUSY`. Any other error code (or no code)
  throws on the first attempt.
- Delays between attempts: `RENAME_RETRY_DELAYS_MS = [25, 75, 225]` ms — three retries after
  the first attempt, four attempts total, worst-case added cost 325 ms.
- After the last failed attempt the last error is thrown; the file's failure semantics are
  otherwise unchanged (the previous file stays in place, the temp file is left as before).
- Happy path is unchanged: a rename that succeeds first try produces exactly
  `["mkdir", "open:w", "write", "sync", "close", "chmod", "rename", "chmod"]` (the existing
  test asserting that sequence passes untouched).
- `writeExclusively`, the lane/coalescing logic, `flushDurableWrites`, and all public
  signatures are untouched. Because the retry lives inside `writeAtomically`, every caller
  gets it.
- Reused the existing `src/shared/sleep.ts` helper; no new timer code.

### Tests added (`tests/durable-write.test.ts`)

The existing `recordingOps` fake gained one option, `renameErrors?: string[]`, whose entries
are thrown (as `NodeJS.ErrnoException` with that `code`) on successive rename calls; calls
after the list exhausts succeed. The four new tests live in a new
`describe("the atomic rename retry", ...)` block; existing tests are unchanged.

1. `ENOENT` once, then success → resolves; calls are exactly
   `[mkdir, open:w, write, sync, close, chmod, rename, rename, chmod]` (two renames, final chmod).
2. `EPERM` twice, then success → resolves; three rename attempts, final call is `chmod`.
3. Always `ENOENT` (list of 10) → rejects with `{ code: "ENOENT" }`; exactly 4 rename attempts.
4. Non-transient `EINVAL` → rejects with `{ code: "EINVAL" }`; exactly 1 rename attempt.

## Fix 2 — stop the Runtimes in `tests/mcp-highlights-agent.test.ts`

- Verified with `grep -n "new Runtime(" tests/mcp-highlights-agent.test.ts` before editing:
  exactly two construction sites, both in `describe("the app's own save un-parks", ...)`
  (the only describe that constructs a Runtime).
- Added a module-level `const runtimes: Runtime[] = []` next to `servers` / `dirs`, pushed
  each Runtime right after construction at both sites.
- In the existing `afterEach`, runtimes are stopped first via
  `runtimes.splice(0).map((runtime) => runtime.stop())`, before the servers stop, the durable
  flush, and the `fs.rmSync` of the temp dirs. `Runtime.stop()` flushes durable writes and the
  log itself, which is what the removal needs.
- What the two tests assert is unchanged, and no Runtime is stopped anywhere else in the file.

Per `AGENTS.md`, a WIP row for this branch was added to `collab/WIP.md` before coding; it is
part of this commit and should be removed when the work merges. No `collab/HANDOFF.md` entry
was added because the change is not merged yet (AGENTS.md asks for one after a merge).

## Checks run (as specified in the brief)

Command:

```
npx vitest run tests/durable-write.test.ts tests/mcp-highlights-agent.test.ts tests/highlights-job.test.ts --coverage.enabled=false
```

Result:

```
 Test Files  3 passed (3)
      Tests  100 passed (100)
   Duration  5.06s
```

Command:

```
npm run typecheck
```

Result: clean (exit 0, no diagnostics).

Additional local check on just the touched files:

```
npx oxlint --max-warnings 136 src/shared/durable-write.ts tests/durable-write.test.ts tests/mcp-highlights-agent.test.ts
```

Result: clean (exit 0, no findings).

The full gates were not run here, per the brief; the coordinator re-runs them.

## Commit

Single commit on `fix/durable-write-rename-retry`, subject
`Fix #665: retry transient rename failures and stop test Runtimes` (current tip: see
`git log -1` on the branch). Not pushed; no PR opened.
