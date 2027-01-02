# RUN REPORT — #443 CP-7: docs + closeout

Branch: `clip-pull/cp-7`. Not pushed, no PR. No behavior changes.

## Result

CP-7 wrote the user-facing documentation for the clip path and the closeout
record for the #443 wave, cleared two stale comments in the clips surfaces,
released the #443 claims from the work-in-progress board, and recorded these
gates. Every change is documentation, copy, comments, or bookkeeping.

## User documentation

**`docs/highlights.md`** is new: the user-facing page for **Highlights from a
past stream**. It covers:

- what the clip path is — pick a stream under **Past streams**, the app
  shortlists moments from the stream's saved signals and markers, creates the
  clips on Twitch at review time, downloads them, and builds the reel through
  the normal approval flow;
- the one setup step — log in to Twitch again under Settings → Accounts to
  grant the clip-making permission, with the per-scope line saying what is
  missing and existing sign-ins keeping everything else;
- the hard limits, in the app's plain language — clips are public on the
  channel, the app cannot delete a clip once made (the channel's Clips
  Manager can), only landscape streams work for now, a stream whose VOD is
  gone/still processing/never stored cannot be used (the picker says why),
  and muted VOD sections can leave a pick without usable audio and are badged
  **Muted on stream** in review;
- the ambiguous-VOD state, which the picker refuses until a choice is
  available;
- retention — the newest 50 streams or 30 days, with a started run's row
  kept.

The doc follows the shape and voice of the existing per-feature docs
(`docs/tts.md`, `docs/alerts.md`, `docs/chat-hooks.md`).

**`README.md`** — the Features → **Highlights** bullet now names the past-stream
path in one sentence and links to `docs/highlights.md`.

**Placement note.** There was no dedicated Highlights doc under `docs/`
before this batch; the README's Highlights bullet was the only in-repo
user-facing Highlights text. I added `docs/highlights.md` inside the existing
`docs/` tree (the same one-file-per-feature pattern as `docs/tts.md`) and
linked it from the README, rather than growing the landing-page bullet into a
long section. If the canonical user docs live on a website outside this
repository, port this section there and keep the README link as the in-repo
pointer; no new doc tree was created.

## The closeout record

**`docs/highlights-clip-pull-closeout.md`** follows the spirit of
`docs/socket-auth-closeout.md` and contains:

- **Where it shipped** — a per-batch table for CP-1 (#731, `9944d80`),
  CP-2 (#735, `ad538c2`), CP-3 (#738, `d7863ca`), CP-4 (#739, `490642b`),
  CP-5 (#740, `32d9001`, with SB1 and SB2 on the PR before merge), and
  CP-6 (#741, `9c2d4e3`), naming what each landed and the run report that
  carries its evidence.
- **The audit trail** — CP-1's Ember audit PASS WITH NOTES and the five
  findings it fixed; CP-5's Ember audit FAIL → SB1 → verification FAIL
  (narrower) → SB2, plus the four invariants that now hold: the token-user
  check before any create, never re-creating a clip, fail-closed download
  host validation on the initial URL and every hop, and serialized post-step
  sequences.
- **Pending: the live spike** — the 2-minute / 5-minute / 80% binding
  tolerances, the 120-second confirm budget, and the 180-second download
  window are provisional until a one-VOD live spike runs against a real past
  stream after the broadcaster logs in again with the clips scope. The
  constants each live in one place: the matcher tolerances in
  `src/main/highlights/sessions.ts` (`TWO_MIN_MS`, `FIVE_MIN_MS`,
  `MIN_OVERLAP`), and the budgets plus the segmentation constants in
  `src/main/highlights/clips.ts` (`CLIPS_CONFIRM_BUDGET_MS`,
  `CLIPS_DOWNLOAD_WINDOW_MS`, `CLIPS_POLL_INTERVAL_MS`, `CLIP_PAD_SEC`,
  `CLIP_TILE_MAX_SEC`, `CLIP_TILE_OVERLAP_SEC`, `CLIP_MAX_SEC`,
  `durationWithinTolerance`). The record lists what the spike should confirm.
- **The §11 residuals, deliberately not in v1** — portrait support; the
  ambiguous-binding resolution UI; an MCP tool to LIST sessions (start-by-id
  shipped in CP-4); transcript sentence-snapping for clip renders; hosted
  mirrors of the session archive and clips step (pre-launch hosting work);
  and per-segment create retry beyond the ensure pass.

## Comment hygiene

Two comments in the named clips surfaces were stale and are fixed; no code
moved:

- `src/main/highlights/sessions.ts` — the `SessionRow.runId` comment said it
  was "Set by a later batch", but CP-4 already sets it. It now says it is the
  highlights run a session was started into and that such a row is never
  pruned.
- `src/main/highlights/service.ts` — `startClipSession`'s `ambiguous` refusal
  doc said "the picker is CP-6", but CP-6 is merged and the ambiguous-choice
  UI is a §11 residual, not a later picker batch. It now says choosing between
  the matching VODs is not available yet.

The rest of `clips.ts`, the runner's clips phase, `sessions.ts`, and the
picker's session code were read against the SB1/SB2 behavior; their comments
already describe the shipped rules (fail-closed host validation, transfer
windows, sequence serialization, readiness requiring a clip id and a local
file, create-once / re-download-only, current-tile detail counts). No other
comment needed a change.

## Bookkeeping

`collab/WIP.md` no longer carries any `clip-pull/*` claim. The CP-1 through
CP-7 rows and the CP-5 SB2 row were released because the wave is done; the
other agents' claims (`#463`, `#464`, `highlights-prefs/633`) are untouched.

## Gates

Gates were run on the CP-7 changes. Typecheck and lint were re-run on the
final tip. The full suite was run three times: run A on the same code tree
before the final Markdown-only commits, and runs B and C on the final tip.
Python 3.12; `npm test` uses the repo's own PATH setup.

- `npm run typecheck` — clean, 0 errors.
- `npm run typecheck:packages` — clean, 0 errors.
- `npm run lint` — 0 errors, **133 warnings**, under the 136-warning ratchet.
  None of the warnings is in a file this batch touched.

The full suite is **3,655 tests** and was run three times, because one run
surfaced an intermittent failure that is not one of the two standing waivers.
Exact results:

| Full run | Result | Failure(s) |
|---|---|---|
| A (same code tree) | 3,654 passed / 1 failed / 3,655 | `tests/rvc-runtime.test.ts` → "surfaces received and total bytes from the runtime while downloading" (20,000 ms timeout) — the standing waived flake |
| B (final tip) | 3,654 passed / 1 failed / 3,655 | `tests/highlights-clips.test.ts` → "refreshes the heartbeat during the clips phase even though the run already reported" — `ENOENT` on a `chmod` of a temp-dir `job.json` during a durable write |
| C (final tip) | 3,653 passed / 2 failed / 3,655 | exactly the two standing waived flakes: the `rvc-runtime` download-progress timeout and the `widget-registry` browser timeout ("checks, reviews, and confirms from the library in a browser") |

Run B's failure is a test-teardown race under full-suite load, not a CP-7
regression: `tests/highlights-clips.test.ts` passes **72/72 three times in
isolation**, and the next full run (C) did not reproduce it. The test starts
`startReview` without awaiting a held create, so a durable heartbeat write can
still be in flight when the test's temp directory goes away. CP-7 changes no
code these tests exercise (comments and Markdown only), and the brief allows
comment/doc edits only, so the test was not changed. No other failure appeared
on any run.

The suite stood at 3,655 tests on main before CP-7, and it is 3,655 after:
this batch adds no tests and changes no behavior.

## Commits on `clip-pull/cp-7`

- `WIP: claim #443 CP-7 row`
- `CP-7: user docs for the clip path`
- `CP-7: closeout record for the clip-pull wave`
- `CP-7: clear stale comments in the clips surfaces`
- `CP-7: release the #443 WIP claims`
- `CP-7: run report` (this file, committed last)

## Not done

- No push, no PR, no release — the coordinator audits, pushes, and opens the
  PR.
- No behavior, test, or build change. No new settings surface. The constants
  named above are unchanged and await the live spike.
- No `collab/HANDOFF.md` entry: this report and the closeout are for the
  coordinator, who owns the merge and the handoff record.
