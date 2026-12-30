# BRIEF CU6 — #939 publish Thumbnails panel split (Flash)

Repo: ~/cleanup-wave-20261229, branch `feat/939-publish-panel-sections` off current main. Read issue #939 in full (it quotes Jay + a screenshot description).

## Wanted shape
Split the publish flow's Thumbnails panel into two self-contained sections:
- **Reel (top)**: thumbnail line field, its model-draft chips, generated options + Choose.
- **VOD (bottom)**: title field (the published video title), its title-option chips, thumbnail line field + its chips, generated options + Choose.
- "Draft titles with model" may remain ONE model call behind the scenes; its results land inside their own sections — the shared "Model drafts" block goes away.
- **VOD section is collapsible and nothing in it is required** (no pick = VOD keeps YouTube's thumbnail, as today). A reel-only user can never open it. Collapsed/expanded state should behave sensibly within the publish session; persisting the preference is optional — if you persist it, trace it end-to-end with a test, else keep it session-local and say so.

## Constraints
- No behaviour change to drafting, generation, choosing, or publish semantics — this is layout/ownership only: each control keeps working exactly as today, just grouped by format.
- Keep accessibility/labels intact; chips must fill the field in their own section.
- Existing renderer tests updated to the new structure; add coverage that each section renders its own chips/fields and the VOD section collapses.

## Gates
Full suite + typecheck. Commit; do NOT push/open PR.
