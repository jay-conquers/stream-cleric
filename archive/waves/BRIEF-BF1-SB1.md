# Brief BF1-SB1 — send-back on the clips blocker fixes (Ember audit Major 1 + Minors 1–2)

Branch `fix/ap2-clips` (already checked out in this worktree). The Ember
audit (`AUDIT-BF1-VERDICT.md` in this worktree) returned PASS WITH NOTES:
one Major and two Minors inside the #772/#773 perimeter. Fix the three items
below. Everything else audited clean — do not refactor beyond this brief.
Append an SB1 addendum to `NOTES-BF1.md` with red/green evidence per item.

## Item 1 (Major) — reconciliation must page through the broadcaster's clips

`Helix.listClipsByBroadcaster` requests `first=100` once and never follows
the pagination cursor, while the query window (`started_at = marker −
slack`, no upper bound) can span days on a delayed retry. If the orphan is
not on page one, reconciliation sees zero matches and creates a duplicate —
the exact #772 failure.

Fix: follow the Helix pagination cursor (`pagination.cursor` in the
response body; pass it as the `after` query param) until a page returns no
cursor, with a hard cap of 20 pages (2,000 rows) to bound the call. Keep the
existing input validation and signal threading (the signal must reach every
page request). Regression tests: a fake Helix fetch serving two pages where
the matching orphan is on page 2 → `listClipsByBroadcaster` returns it; and
an end-to-end ensure-level test (or provider-fake equivalent) where the
orphan arrives via the second page and is adopted with no create. Verify
red on the pre-SB1 tree.

## Item 2 (Minor 2) — abort rechecks before reconcile/stamp-loop map writes

#773's discipline (recheck `signal.aborted` after each await, before
mutating or writing) is not yet universal:

- `reconcileClip`: after `listClipsByBroadcaster` resolves, the adopt and
  ambiguity paths mutate + `writeSegmentMap` with no recheck (the error path
  rechecks). Add the recheck before mutating/writing on those paths (on
  abort: return without writing; the marker on disk already carries the
  unknown state).
- The confirm/download poll-error and budget-expiry stamp loops check
  `!signal.aborted` once at entry, then mutate + write per entry. Recheck
  per iteration (before each entry's write at minimum), stopping the loop
  when aborted.

Regression: extend or add a test showing a reconcile that resolves after the
signal aborted does not write the map / does not adopt. (If a stamp-loop
test is impractical, say so in the notes and cover the reconcile case.)

## Item 3 (Minor 1, skew half) — widen the reconciliation clock slack

`RECONCILE_CLOCK_SLACK_MS` is 60 s; a local clock >60 s ahead of Twitch's
makes the true orphan fail the `created_at` predicate (and the `started_at`
bound). Widen it to 300 s (matching the HL6 reconciliation slack). The
false-match cost is bounded: a same-moment look-alike adopted is still the
same VOD moment, and two matches fail closed as ambiguous. Update the
constant and any test that pins 60 s.

## Explicitly NOT in this send-back

- The merge-on-write read-timing residue (audit Minor 3) is being handled
  separately by the coordinator after a sibling batch lands — do not touch
  `writeSegmentMap`'s merge in this send-back.
- The signal-less ffprobe (Nit 1) and the listing-lag half of Minor 1 are
  accepted residuals.

## Gates

`npm run typecheck`, `npm run typecheck:packages`, `npm run lint` (0 errors,
warnings ≤ 136), `npm test` (report exact failures; macOS widget-registry and
rvc-runtime timeouts are known waived flakes). Commit on this branch (WIP
commits fine); do NOT push, do NOT open a PR.
PATH: `export PATH="$HOME/python3.12/bin:$HOME/node-v22.14.0-darwin-arm64/bin:$HOME/.opencode/bin:$PATH"`.
