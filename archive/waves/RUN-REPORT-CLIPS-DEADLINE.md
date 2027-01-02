# Run report — clips download deadline: the interrupt must win the race

Branch: `clips/deadline-diagnosis` (committed here; not pushed, no PR).
Follow-up to the one intermittent CI failure on main run 51910797620
(Ubuntu coverage gates): `tests/highlights-clips.test.ts` "fails a stalled
read at the window deadline and deletes the partial" expected
`{ok:false, permanent:true, reason:"The clip download did not finish in
time."}` and got `{ok:true}`.

## What changed and why

### `src/main/highlights/clips.ts`

In `downloadClipUrl`'s `raceWithInterrupt`, `fire()` now rejects the
interrupt promise **before** it invokes `onInterrupt()`:

```ts
const fire = (err: Error): void => {
  rejectInterrupt(err);
  onInterrupt();
};
```

Why this is the fix: cancelling a reader resolves its pending `read()` with
`{done:true}`. That resolution is queued ahead of the interrupt rejection, so
with the old ordering (`onInterrupt()` first) the cancelled read won the
`Promise.race` and settled the read loop as a clean end-of-stream. The only
remaining guard was the post-loop `throwIfInterrupted()` clock recheck
(`now() >= deadlineMs`), which cannot fire when the timer fires while the
transfer's clock still reads below the deadline — a ~1ms boundary with the
real clock, and deterministic when an injected clock lags the timer. The
transfer then renamed the partial into place and returned `{ok:true}`, i.e. a
stalled download was marked successful after its deadline interrupt had
already fired.

Also updated the comment block above `raceWithInterrupt` to state the
ordering requirement: the interrupt promise must be rejected before the
operation is cancelled, because cancelling a reader resolves its pending read
as done — if the cancel ran first, the cancelled operation could win the race
and be mistaken for a completed transfer; the post-loop clock recheck is a
backstop, not the enforcement.

No other logic in the file changed.

### `tests/highlights-clips.test.ts`

One new test immediately after "fails a stalled read at the window deadline
and deletes the partial", in the same describe block:

- **"fails a stalled read when the deadline timer fires before the transfer
  clock crosses the deadline"**
- 25 iterations; each uses a fresh `tempDir()` + dest, a `ReadableStream`
  whose `pull` enqueues one byte on the first pull and never again (same
  shape as the neighboring test), and `fetchImpl` returning
  `new Response(body, { status: 200 })`.
- Calls `downloadClipUrl` with `{ signal: new AbortController().signal,
  deadlineMs: 20, now: () => 0 }`. The injected clock pinned at 0 means the
  real 20 ms deadline timer fires while the transfer's clock never crosses
  the deadline.
- Asserts every iteration that the result is
  `{ ok: false, reason: "The clip download did not finish in time.", permanent: true }`,
  that `dest` does not exist, and that `${dest}.partial` does not exist.

## Test evidence

Red on the unfixed code (only `clips.ts` reverted via `git stash`):

```
$ npx vitest run tests/highlights-clips.test.ts \
    -t "deadline timer fires before the transfer clock crosses the deadline"
 Tests  1 failed | 72 skipped (73)
- "ok": false, "permanent": true, "reason": "The clip download did not finish in time."
+ "ok": true,
```

Green with the fix (full clips test file):

```
$ npx vitest run tests/highlights-clips.test.ts
 Test Files  1 passed (1)
      Tests  73 passed (73)
```

Gates:

```
npm run typecheck           clean (tsc --noEmit)
npm run typecheck:packages  clean (tsc --noEmit -p tsconfig.packages.json)
npm run lint                134 warnings, 0 errors (ratchet allows ≤136)
```

## Collab / scope notes

- Claimed the WIP row for branch `clips/deadline-diagnosis` in
  `collab/WIP.md` before editing.
- Touched only `src/main/highlights/clips.ts`, `tests/highlights-clips.test.ts`,
  plus the required `collab/WIP.md` claim and this report.
  `tests/__repro-deadline.test.ts` (coordinator scratch) was left untouched.
- Not pushed; no PR opened.
