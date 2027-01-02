# BRIEF — #443 CP-7: docs + closeout

You are building batch CP-7, the closeout batch of the approved #443
clip-pull design (design v2, §10 CP-7, §11), in the Stream Cleric repo.
CP-1…CP-6 are merged: the clip-pull path is complete and user-visible.
This batch writes the documentation and the closeout record. No behavior
changes. Where this brief and your instincts differ, the brief wins.

## 1. User documentation for the clip path

Find where the repo's user-facing Highlights documentation lives (start
with `docs/` — follow the existing structure and voice) and add the
clip-path documentation a user needs:

- What it is: highlights from a past stream when there is no local
  recording — pick the stream in **Past streams**, the app shortlists
  moments from the stream's signals and markers, creates clips on
  Twitch at review time, downloads them, and builds the reel from
  those clips through the normal approval flow.
- The one setup step: log in to Twitch again in Accounts to grant the
  clip-making permission (the per-scope line there explains it);
  existing sign-ins keep working for everything else.
- The hard limits, in the docs as plainly as in the app: clips are
  **public** on the channel; the app **cannot delete** clips once
  created (the channel's Clips Manager can); **landscape** streams
  only for now; a stream whose VOD is gone, still processing, or never
  stored cannot be used (the picker says why); muted VOD sections can
  leave a moment without usable audio, and those picks are badged in
  review.
- Sessions are kept for the newest 50 streams / 30 days.

If the user docs for this app live outside this repo (website), write
the section into the closest in-repo Highlights doc and note the
placement in your report instead of inventing a new doc tree.

## 2. The closeout record

Write `docs/highlights-clip-pull-closeout.md` (follow the precedent of
`docs/socket-auth-closeout.md` if it exists — same spirit: what shipped,
where the evidence lives, what remains). Contents:

- Per-batch summary (CP-1…CP-6 + the CP-5 SB1/SB2 fix rounds) with the
  PR numbers: CP-1 #731, CP-2 #735, CP-3 #738, CP-4 #739, CP-5 #740,
  CP-6 #741.
- The audit trail: CP-1 Ember audit PASS WITH NOTES (5 findings fixed);
  CP-5 Ember audit FAIL → SB1 → verification FAIL (narrower) → SB2 —
  and the invariants that now hold (token-user check before create,
  never re-create, fail-closed download host validation, serialized
  sequences).
- **Pending: the live spike.** The design's matcher/budget constants
  (2 min / 5 min / 80% binding tolerances; 120s confirm budget; 180s
  download window) are provisional until a one-VOD live spike runs
  against a real past stream. It needs the broadcaster's Twitch
  re-login with the clips scope. The constants live in one place each
  (name the files) so the spike's calibration is a small change.
- The §11 residuals, listed as deliberately-not-in-v1: portrait
  support; ambiguous-binding resolution UI; an MCP tool to LIST
  sessions (start-by-id shipped in CP-4); transcript sentence-snapping
  for clip renders; hosted mirrors of the session archive and clips
  step (pre-launch hosting work); per-segment create retry beyond the
  ensure pass.

## 3. Comment hygiene

A light pass over the clips surfaces (`src/main/highlights/clips.ts`,
the runner's clips phase, `sessions.ts`, the picker's session code):
fix any comment the SB1/SB2 rounds left stale or inaccurate. Do not
refactor; comment edits and the docs above are the only changes in
this batch besides the WIP release.

## 4. Bookkeeping

- Release the #443 claim row in `collab/WIP.md` (the wave is done).
- Gates: `npm run typecheck`, `npm run typecheck:packages`,
  `npm run lint` (0 errors), full `npm test` — report exact counts.
  The suite stood at 3,655 tests on main; the two standing waived
  flakes may appear (widget-registry browser timeout, rvc-runtime
  download-progress timeout) — name any failure you see.
- Commit in logical steps on this branch (`clip-pull/cp-7`). Do NOT
  push and do NOT open a PR — the coordinator audits, pushes, and
  opens it.
- Write `RUN-REPORT-CP7.md` in the repo root and commit it last: the
  docs you wrote and where, the closeout contents, any stale comments
  you fixed, exact gate counts.
