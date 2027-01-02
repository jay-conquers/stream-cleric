# RUN-REPORT-CV-654

- **Agent:** Flash (ollama-cloud/deepseek-v4.1-flash)
- **Session:** `ses_d55704690ffeonfT8987HFneog`
- **Branch:** `fix/654-speech-sweep-hot-path`
- **Base:** `9cacbd1` ("Bump Stream Cleric to 0.41.0")
- **Date:** 2026-12-24
- **Issue:** #654 — take the temp-dir sweep off the speech synthesis hot path

## Files changed

- `src/main/tts/speak.ts`
  - Removed the unconditional `await sweepLeftoverSpeechWavs()` from `synthesizeLine`.
  - Added `SPEECH_SWEEP_INTERVAL_MS = 5 * 60_000` and `lastSpeechSweepAt = 0`.
  - Added internal `sweepSpeechWavsInBackground(now = Date.now())`: returns while throttled; otherwise stamps the clock and starts `void sweepLeftoverSpeechWavs().catch(() => undefined)`.
  - Exported `resetSpeechSweepClockForTests()`, matching the existing `setSpeechProcessRunner` test-seam style.
  - `sweepLeftoverSpeechWavs` keeps its exact exported signature and internals.
- `tests/tts-speak.test.ts`
  - Added the proving test: 2,000 stale files named `stream-cleric-tts-<pid>-<counter>.wav`, mtimes 120s in the past; reset the sweep clock; mocked runner records how many stale files still exist during synthesis; expects synthesis success with all 2,000 still present; then polls up to 10s for the background sweep to delete them; removes everything in `finally`.
  - Added an optional timeout argument to the file's existing `until` helper (default remains 4s).
- `collab/WIP.md`
  - Claim row for the branch/area, as the brief specified.
- `RUN-REPORT-CV-654.md`
  - This report.

## Judgment calls

1. **Dedicated temp directory for the proving test.** The brief says to put the stale files directly in `os.tmpdir()`. The test sets `TMPDIR`/`TMP`/`TEMP` to a fresh `mkdtemp` directory, so `os.tmpdir()` resolves there and the files are still top-level entries in `os.tmpdir()` — exactly what the sweep scans. This was necessary because every Vitest file runs in its own process: another worker's background sweep also matches `stream-cleric-tts-*.wav` and deleted fixtures mid-test. A parallel run without isolation observed only 1,419 of 2,000 files still present. The env vars are restored and the directory is removed in `finally`.
2. **Red demonstration stub.** For the base-behavior red run only, a no-op `resetSpeechSweepClockForTests` was temporarily added to the base `speak.ts` so the test could import it. The stub was never committed; the fix commit replaced it.
3. **No changes to the sweep itself.** Its signature, regex, age check, and removal loop are untouched. Only when it is started changed.
4. **`until` helper.** The existing 4s timeout is still the default; the proving test opts into 10s only for its background-cleanup poll.

## Proving test: red on base, green after fix

Red against base `9cacbd1` `speak.ts` (with the temporary no-op seam stub):

```text
FAIL  tests/tts-speak.test.ts > piper playback > does not wait for the leftover-wav sweep before synthesizing a line
AssertionError: expected +0 to be 2000 // Object.is equality

- Expected
+ Received

- 2000
+ 0

 ❯ tests/tts-speak.test.ts:150:29
 Test Files  1 failed (1)
      Tests  1 failed | 32 skipped (33)
```

The old awaited sweep deleted all 2,000 files before the mocked runner ran.

Green with the fix:

```text
Test Files  1 passed (1)
      Tests  1 passed | 32 skipped (33)
```

The direct sweep test in the same file (`sweepLeftoverSpeechWavs(dir, 60_000)`) passes unchanged, and the rest of `tests/tts-speak.test.ts` is 33/33.

## Gates

All commands run from `~/fix-wave` with:

```sh
export PATH="$HOME/python3.12/bin:$HOME/node-v22.14.0-darwin-arm64/bin:$PATH"
```

- `npm run typecheck` — clean, exit 0.
- `npm run typecheck:packages` — clean, exit 0.
- `npm run lint` — exit 0, **0 errors / 134 warnings**. Base `9cacbd1` lint in a detached worktree also reports **134 warnings**; no new warnings.
- `npm test` — full suite:
  - Fully green run on the fix: **291/291 files, 3,115/3,115 tests passed**.
  - Three consecutive final-tree reruns: **290/291 files, 3,114/3,115 tests passed**. The one failure each time was `tests/widget-registry.test.ts` ("checks, reviews, and confirms from the library in a browser"), the waived macOS timing flake in `collab/CONTEXT.md`. `tests/character-voices.test.ts` passed in all three.
  - One earlier final-tree run hit the character-voices preview budget under full-suite load; after that, three consecutive targeted runs and the three full-suite reruns above passed it. This machine's real temp directory held ~568k–571k entries during the runs, which is the #654 environment.
- `npm test -- tests/tts-speak.test.ts tests/character-voices.test.ts` — **2/2 files, 62/62 tests passed**, three consecutive final-tree runs.

## Process notes

- First branch commit is the `collab/WIP.md` claim row.
- WIP commits: claim, red proving test, fix, proving-test temp isolation.
- No push, no PR, no `collab/HANDOFF.md` edit.

## Fixup: make the proving test cheap on a loaded CI runner

- **Agent:** Flash (ollama-cloud/deepseek-v4.1-flash)
- **Session:** `ses_d554c6e00ffejD1Fs8oueQYF50`
- **Trigger:** On PR #656's CI, the proving test hit vitest's 20s timeout (20,015ms, `TestTimeoutError`) on the loaded macOS runner. It passed locally.
- **Scope:** `tests/tts-speak.test.ts` only. `src/main/tts/speak.ts` is unchanged in this fixup, and no other test changed.

### What changed and why

- **64 stale files instead of 2,000.** The proof does not depend on volume: on the old code the awaited sweep deletes every stale file before the mocked runner runs, so the runner-time presence count is exact at any count. Fewer files means far fewer setup `writeFileSync`/`utimesSync` calls and trivial cleanup.
- **One `fs.promises.readdir` per poll instead of 2,000 `existsSync` stats.** After synthesis, the test polls the isolated temp directory every ~50ms for up to 10s and counts remaining entries whose names match the 64-name stale set; success is a count of 0. The loop no longer blocks the event loop with per-file sync stats, so it cannot starve the background sweep it is waiting for.
- **Runner-time observation kept.** The mocked runner snapshots the directory once with `readdirSync` at invocation (a single directory listing, not per-file stats) and records how many stale names are present; the test still expects all of them.
- **Isolation and cleanup kept.** `TMPDIR`/`TMP`/`TEMP` still point at a fresh `mkdtemp` directory, `resetSpeechSweepClockForTests()` is still called, and `finally` restores the env vars and recursively removes the isolated directory.
- **`until` helper extended, defaults unchanged.** It now accepts an async predicate and an optional interval (`until(ready, timeoutMs = 4_000, intervalMs = 15)`), so existing callers keep the 4s/15ms behavior; the proving test opts into 10s/50ms.

### Red / green evidence and durations

Red against base `9cacbd1` `speak.ts` in a detached temporary worktree, with a temporary no-op `resetSpeechSweepClockForTests` stub for the import (never committed; worktree removed after the run):

```text
× tests/tts-speak.test.ts > piper playback > does not wait for the leftover-wav sweep before synthesizing a line 21ms
AssertionError: expected +0 to be 64 // Object.is equality

- 64
+ 0

 ❯ tests/tts-speak.test.ts:155:29
 Test Files  1 failed (1)
      Tests  1 failed | 32 skipped (33)
Duration  414ms
real 0.81
```

It fails on the runner-time presence assertion (`expected 64, got 0`), not on a timeout. The old awaited sweep deleted all 64 files before the mocked runner ran.

Green on the branch (same proving test, full file selected with `-t`):

```text
✓ tests/tts-speak.test.ts > piper playback > does not wait for the leftover-wav sweep before synthesizing a line 62ms
 Test Files  1 passed (1)
      Tests  1 passed | 32 skipped (33)
Duration  286ms
real 0.63
```

The existing direct sweep test (`sweepLeftoverSpeechWavs(dir, 60_000)`) is unchanged and passes; the whole file is 33/33 in the targeted runs below.

### Gates (branch final tree)

All commands run from `~/fix-wave` with:

```sh
export PATH="$HOME/python3.12/bin:$HOME/node-v22.14.0-darwin-arm64/bin:$PATH"
```

- `npm run typecheck` — clean, exit 0.
- `npm run typecheck:packages` — clean, exit 0.
- `npm run lint` — exit 0, **0 errors / 134 warnings**. Base `9cacbd1` lint is also **134 warnings**; no new warnings.
- `npm test -- tests/tts-speak.test.ts tests/character-voices.test.ts` — three consecutive runs, each **2/2 files, 62/62 tests passed**. Proving-test duration: **63ms**, **61ms**, **65ms**.
- `npm test` once — **290/291 files, 3,114/3,115 tests passed**. The single failure was `tests/widget-registry.test.ts` ("checks, reviews, and confirms from the library in a browser"): `TimeoutError: Waiting failed: 30000ms exceeded`, the documented waived macOS timing flake in `collab/CONTEXT.md`. `tests/character-voices.test.ts` passed. No rvc-runtime failure appeared.

### Process

- One new commit on `fix/654-speech-sweep-hot-path`, containing the reworked test and this report section. No push, no PR edit, no `collab/HANDOFF.md` edit.
