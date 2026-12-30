# BRIEF CU2 — #937 render honesty + #933 footer + #935 pick Remove (Flash)

Repo: ~/cleanup-wave-20261229, branch `fix/937-render-honesty` off current main (after CU1 merges — coordinator will rebase if needed; start off main).

## #937 — render must never silently truncate a pick (read issue #937 + its reframing comment first)
- `src/shared/highlights-snap.ts`: `snapPickRange`/`applyClipBounds` truncates any range over MAX_CLIP_SEC (90) at render-input mapping. REMOVE the silent truncation: the render mapping (previews AND final reel) must honour the pick spans the review shows, sentence-snapped only.
- If any per-pick ceiling remains, it is the #903 event ceiling (300s) and it applies where picks are MADE (picker/proposal validation), visibly — never in the render mapping. Do not invent a new render-side cap.
- `nudgePick` in `src/shared/highlights-selection.ts` clamps manual nudges to the same stale 90s — reconcile to the same decision (no 90s clamp; 300s event ceiling if a clamp must exist, applied visibly to the pick itself).
- Acceptance fixture: run 6ab8783d's four picks (19/119/326/465 s) re-render to ~15m 29s total (sentence-snapped), matching the review total; preview lengths match pick spans. Encode this as tests at the snap/selection seam with representative spans (do not depend on the live run files in unit tests; a fixture-shaped test with the same four spans is the proof).

## #933 — stale footer copy
`src/renderer/components/HighlightsView.tsx` form-note: "Clip length stays between 10 and 90 seconds. Picks save as you change them." Per the issue's recommended Option 1: drop the length claim, keep "Picks save as you change them." (Bounds are internals; hardcoded copy drifts.)

## #935 — Remove control on every pick row
The Picks list rows (HighlightsView) offer only Adjust clip. Add a Remove control to EACH pick row (in the Adjust disclosure or on the row) that removes that pick from the selection regardless of candidate overlap. Candidate-card Unpick stays as-is. Removing must persist through the same selection-save path the other pick edits use.

## Tests
- Snap: spans >90s pass through untruncated (sentence snap only); the four-span fixture totals match.
- Selection/nudge: nudging beyond 90s works up to the reconciled ceiling.
- UI: existing renderer tests updated/added for Remove control presence + footer text where the suite covers it.
- Full suite + typecheck; report commands/results. Commit; do NOT push/open PR.

## Must-nots
Do not change picker event construction (#903 constants stay). Do not change the LLM proposal path (that's CU3/#938). No silent bound anywhere: any bound that alters a pick must alter the pick visibly in the list.
