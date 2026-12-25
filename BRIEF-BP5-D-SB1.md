# Bot Phase 5 — Batch D send-back 1 (issue #713, branch bot-phase5/import-export)

Two small fixes to Batch D (commit 3dc7995). Nothing else changes. If a fix seems to need wider change, stop and say so in your summary instead of widening it.

## Fix 1 — the preview's "Will be added" must not list items that will only be skipped

In `src/renderer/components/ImportPreviewPanel.tsx`, the Will-be-added lists currently show every item the preview carries, including names that also appear under "Already saved". Without the replace choice those colliding items are NOT added on confirm — they are skipped — so listing them under "Will be added" (and counting them) misstates what Confirm will do.

Partition by `preview.collisions` when rendering:

- **Commands and timers**: when the "Replace the ones I already have" checkbox is UNCHECKED, exclude the colliding names from the Will-be-added lists and counts (they show only under "Already saved"). When it is CHECKED, they will be replaced on confirm, so they belong in the Will-be-added lists again.
- **Regulars**: colliding regulars are never added or replaced by an apply (the bot merges only the ones it does not already have), so exclude them from the Will-be-added list and count in BOTH checkbox states.
- Quotes, effects, and Twitch rewards have no collision lists; leave them as they are.
- The "Already saved" group and the checkbox stay exactly as they are, and `previewHasWork` keeps its current meaning (a preview of only collisions still shows no Confirm — that is correct, there is nothing to add).

Match commands by `name` against `collisions.commands`, timers by `name` against `collisions.timers`, regulars by the login string against `collisions.regulars`. Extend `tests/import-ui.test.ts` with pins: a colliding command appears in Will-be-added only when overwrite is checked; a colliding regular never appears there; counts follow the displayed lists.

## Fix 2 — README import table now understates what the account pulls carry

In `README.md`'s import table (the one the batch already touched):

- The **Nightbot** row's "What can be imported" must also name regulars and spam protection settings (Batch C shipped them): custom commands, timers, regulars, and spam protection settings, from pasted JSON or a one-time token. Keep the rest of the row's facts (the `*/N * * * *` note, the "What cannot" column).
- The **StreamElements** row's "What can be imported" must also name spam protection settings: commands, timers, and spam protection settings, from pasted JSON or a one-time JWT.

Keep the wording plain and in the table's existing style; do not restructure the table.

## Gates (run before you commit; report results in your final summary)

- `npm run typecheck` and `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors; warnings within the ratchet.
- `npm test` — full suite; the standing waived flakes are the widget-registry browser timeout and the rvc-runtime download-progress timeout. Report counts either way.
- List any existing pinned test cases you changed and why (expected: none beyond additions).

Commit on this branch with a clear message referencing #713. Do not open a PR.
