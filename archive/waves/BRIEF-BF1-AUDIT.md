# Brief BF1-AUDIT — Ember review of the clip-pull blocker fixes (#771, #772, #773)

You are the independent auditor for Batch BF1 of the Adversarial Pass 2 blocker
fix wave in the Stream Cleric repo. The build is complete on branch
`fix/ap2-clips` in this worktree (base `686f915`, fix commit `47cfc08`).
**Review only — do not modify any source or test file.** Your one deliverable
is `AUDIT-BF1-VERDICT.md` in this worktree root (uncommitted).

## What to read

- `NOTES-BF1.md` — the builder's design notes and red-on-base evidence.
- The diff: `git diff 686f915..HEAD` (src: `clips.ts`, `runner.ts`,
  `twitch/helix.ts`, `runtime.ts`; tests: `tests/highlights-ap2-clips.test.ts`
  plus fakes/fixture updates in five existing test files).
- The issues, in substance:
  - **#771** — clip-pull candidates were computed session-relative but consumed
    as VOD offsets; clips were cut at the wrong moment whenever session start ≠
    VOD start. Fix: `mappedSessionSignals` maps with zero = `vodCreatedAtMs`
    and drops out-of-window signals.
  - **#772** — a clip was created on Twitch before its id was durable; a crash
    or write failure in the window duplicated public clips (Twitch clips are
    public and cannot be deleted via Helix). Fix: a persisted
    `createAttemptedAtMs` intent marker is written and awaited BEFORE any
    create; a marker-without-id segment is reconciled against the
    broadcaster's clips (`listClipsByBroadcaster`, match = same VOD, same
    `vod_offset`, duration within tolerance, `created_at` ≥ marker − 60 s)
    before any new create: exactly one → adopt; zero → create fresh; more
    than one → fail the segment, never create.
  - **#773** — timed-out/cancelled clip creation ran detached (no AbortSignal
    through provider/Helix) and could overwrite the segment map with a stale
    snapshot. Fix: signal threaded provider → Helix `request()` → `fetch()`;
    abort rechecks after provider awaits in create/confirm paths; a
    merge-on-write guard in `writeSegmentMap` preserves a persisted `clipId`
    the outgoing snapshot lacks.

## Named questions (answer each explicitly)

1. **Reconciliation predicate.** Is `clipMatchesTile` + the 60 s clock slack
   sound? Any realistic case where the true orphan fails to match (→ duplicate
   create) or a wrong clip matches (→ wrong clip adopted)?
2. **Merge-on-write.** Grep every `writeSegmentMap` caller. Is there ANY flow
   where a snapshot legitimately writes a record WITHOUT a `clipId` over a
   persisted record WITH one (a deliberate reset the merge would defeat)? The
   coordinator checked the two `performClipsStep` reset flows; verify and look
   for others (assembly seeding, download phase, pool paths).
3. **`missingDirectoryIsBenign` on `writeSegmentMap`** (a builder-added scope
   extension, justified by an ENOENT in a pre-existing heartbeat test once the
   intent write moved earlier). Does it mask any real write failure, or is it
   scoped to the directory-gone case like the #745 manifest fix?
4. **Marker discipline.** Is there any remaining path that calls
   `createClipFromVod` without the marker persisted first, or that can create
   for a segment that already has a `clipId` or an unresolved marker?
5. **#771 completeness.** Does anything else still consume session-relative
   seconds for a twitch-vod source (muted segments, tile transcripts,
   excerpts, render inputs)? Confirm `sourceStartMsOf`'s remaining uses are
   the deliberate ones (HL6 VOD identification, file runs).
6. **Abort coverage.** After the fix, can a detached create/confirm/download
   continuation still mutate records or write the map after the step signal
   aborts? Check the download phase too.

## Verdict format (in `AUDIT-BF1-VERDICT.md`)

- Headline verdict: PASS / PASS WITH NOTES / FAIL.
- Findings graded Blocker / Major / Minor / Nit, each with file:line and the
  concrete failure scenario. No scenario, no finding.
- Explicit answers to the six named questions.
- Anything you verified as holding (one line each).

Do not run the full test suite (the coordinator runs gates); you may run a
targeted test file if a claim needs it. PATH:
`export PATH="$HOME/python3.12/bin:$HOME/node-v22.14.0-darwin-arm64/bin:$HOME/.opencode/bin:$PATH"`.
