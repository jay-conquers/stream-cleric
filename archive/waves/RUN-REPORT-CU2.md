# RUN REPORT — BRIEF CU2 (#937 render honesty, #933 footer, #935 pick Remove)

Branch: `fix/937-render-honesty` (off main `679a4d8`, after CU1 / PR #940).
Not pushed, no PR opened. Coordinator audits and merges.

Issue #937 and Jay's reframing comment were read first. The reframing keeps the
core requirement — the render must never silently disagree with the review —
while moving future length discipline to where the LLM makes picks (#938 / CU3).
This branch therefore removes the stale render-side 90 s cap and does not touch
picker event construction (#903 constants) or the LLM proposal path.

## What changed, per issue

### #937 — the render mapping must honour the pick spans

- `src/shared/highlights-snap.ts` — removed the `MAX_CLIP_SEC` import, the
  `latestSentenceEndInside` helper, and the `applyClipBounds` branch that
  truncated any range over 90 s to the latest sentence end inside `start + 90`.
  `snapPickRange` still snaps IN/OUT to sentence boundaries, applies the 0.25 s
  pad, enforces the 10 s minimum, and clamps to the recording. There is now **no
  render-side maximum**. Both previews and the final reel consume this same
  function through `runner.renderRanges()`, so their ranges are the picks list's
  spans, sentence-snapped only.
- `src/shared/highlights-selection.ts` — reconciled pick creation and manual
  nudges to the same decision:
  - `clampPick` no longer truncates a new pick at 90 s. It clamps to the
    recording and the 10 s floor. A picked #903 event candidate (already capped
    at 300 s where it was made) stays whole.
  - `nudgePick` no longer limits an edge to `end - 90` / `start + 90`. It clamps
    the moved edge to the recording and the 10 s minimum. Extending a pick past
    90 s is a visible change to the pick itself, saved through the normal path.
  - No new render-side or pick-side cap was invented. The 300 s event ceiling
    remains the #903 picker/proposal rule, untouched.

### #933 — stale footer copy

- `src/renderer/components/HighlightsView.tsx` — the form note is now exactly
  `Picks save as you change them.` The stale "Clip length stays between 10 and
  90 seconds." sentence is gone (issue Option 1: bounds are internals, hardcoded
  copy drifts).

### #935 — Remove on every pick row

- `src/renderer/components/HighlightsView.tsx` — added `removePick(index)`,
  which filters exactly that pick and saves through `savePicks()`, the same
  selection-save path Up/Down/nudge/Pick use. It deliberately does not use
  candidate-overlap matching, so it removes the row regardless of candidate
  overlap. A `Remove` button (`data-testid="highlight-pick-remove-<index>"`) is
  in every pick row's `Adjust clip` disclosure, alongside Up/Down/In/Out.
  Candidate-card `Unpick` is unchanged and keeps its overlap-based behavior.

## Existing tests changed, and why

- `tests/highlights-snap.test.ts`
  - "trims OUT back to the latest sentence end inside the 90-second limit" was
    replaced by "moves OUT to its sentence end past 90 seconds instead of
    truncating the pick". The old test encoded the bug (expected `80` for a
    0–95 s range). The transcript's third sentence is now 90–97 s so the
    OUT point is within the 4 s snap limit; the new expectation is `97.25`
    (97 s sentence end + 0.25 s pad), still over 90 s.
  - "hard-clamps OUT only when no sentence end exists inside the limit" was
    replaced by "keeps an unsnapped range past 90 seconds when no sentence
    boundary exists". With an empty transcript the old code produced `90`; the
    new code keeps 95 s + pad = `95.25`.
- `tests/highlights-selection.test.ts`
  - The nudge test was renamed to "clamps nudges to the 10 s minimum and the
    recording length, with no 90 s ceiling". The old 90 s ceiling assertion was
    removed; the min-length and recording-end assertions stayed; two assertions
    now prove a nudge past 90 s works (`20–300` → `20–350`, `200–500` →
    `100–500`).
  - The new-pick test was renamed to "clamps a new pick into the recording and
    the minimum length only". `clampPick(0, 200, 200)` now expects `0–200`
    instead of `0–90`, and a 326 s case was added.
- `tests/highlights-screen.test.ts`
  - The existing "saves a pick and a nudge" test gained two #933 assertions:
    the footer contains "Picks save as you change them." and does not contain
    "10 and 90 seconds". Its pick/nudge behavior assertions are unchanged.

## New proving tests and evidence

- `tests/highlights-snap.test.ts` — "renders run 6ab8783d's four spans
  untruncated at about the review total (15m 29s)": the four fixture picks are
  19 s / 119 s / 326 s / 465 s (review total 929 s). Sentence boundaries are the
  pick edges, so the only change is one 0.25 s pad per end: rendered total
  **931 s = 15m 31s**, within 5 s of the review's 15m 29s. The test asserts no
  range is truncated (the 326 s and 465 s ranges stay over 300 s / 400 s), every
  render range covers its pick span, and the full range list.
- `tests/highlights-snap.test.ts` — the two reworked tests above prove a range
  past 90 s keeps its sentence end or its unsnapped end, never `start + 90`.
- `tests/highlights-selection.test.ts` — nudges past 90 s work; `clampPick`
  keeps a 200 s and 326 s pick; `toggleCandidate` keeps a 326 s event-length
  candidate whole.
- `tests/highlights-screen.test.ts` — "offers Remove on every pick row and
  saves exactly that pick's removal": two picks are saved, both rows expose a
  Remove control, removing row 0 saves only the second pick, and the candidate
  cards still show `Pick` / `Unpick` per their own overlap rule.

Red evidence on the unfixed source: the three updated test files were run in a
detached worktree at pre-change `679a4d8` with only the new test files copied in.

```
$ npx vitest run tests/highlights-snap.test.ts tests/highlights-selection.test.ts tests/highlights-screen.test.ts

 ❯ tests/highlights-snap.test.ts (12 tests | 3 failed)
 ❯ tests/highlights-selection.test.ts (13 tests | 3 failed)
 ❯ tests/highlights-screen.test.ts (66 tests | 2 failed)

 Test Files  3 failed (3)
      Tests  8 failed | 83 passed (91)
```

The failures were the expected ones: 97.25 expected vs `80`; 95.25 vs `90`; the
fixture's 119/326/465 s picks became 90/90/90s-bounded (`129.75`, `289.75`,
`689.75`); nudge 350 expected vs `110`; clamp 200 expected vs `90`; event 326
expected vs `90`; the footer still said "10 and 90 seconds"; and no Remove
control existed.

Green evidence after the fix, same files:

```
$ npm test -- tests/highlights-snap.test.ts tests/highlights-selection.test.ts tests/highlights-screen.test.ts

 Test Files  3 passed (3)
      Tests  91 passed (91)
```

## Gates (exact commands and results)

| Command | Result |
| --- | --- |
| `npm run typecheck` | exit 0, no output (clean) |
| `npm run typecheck:packages` | exit 0, no output (clean) |
| `npm run lint` (`oxlint --max-warnings 136`) | exit 0 — **135 warnings, 0 errors** (under the 136 ratchet; no new warnings) |
| `npm test` (`vitest run`) | exit 1 — **4,237 passed / 1 failed** (353 files: 352 passed, 1 failed) |
| `npm test -- tests/highlights-snap.test.ts tests/highlights-selection.test.ts tests/highlights-screen.test.ts` | exit 0 — 91/91 passed |

The single full-suite failure is the standing waived macOS flake, not this
change:

```
× checks, reviews, and confirms from the library in a browser 32411ms
FAIL tests/widget-registry.test.ts > widget registries > checks, reviews, and confirms from the library in a browser
TimeoutError: Waiting failed: 30000ms exceeded
  ❯ tests/widget-registry.test.ts:380:18
```

`collab/CONTEXT.md` → **Standing rules → macOS CI flake** waives exactly this
test (30,000 ms Puppeteer timeout, macOS runners). The file is untouched by this
branch.

## Collab bookkeeping and commits

- `collab/WIP.md`: claimed `fix/937-render-honesty` before coding; row updated
  to branch complete, awaiting coordinator audit/merge. No other active row
  claimed these files.
- No `collab/HANDOFF.md` entry: the protocol asks for one after a **merged**
  change; merging is the coordinator's decision.
- Code commit: `c099f31` — `fix(highlights): render the picked spans, not a
  silent 90s truncation (#937)` (7 files, +116/−39, including the WIP claim).
  This report and the branch-complete WIP wording ride a bookkeeping commit on
  top.
- No push, no PR, no tag.
