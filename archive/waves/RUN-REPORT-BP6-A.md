# BP6-A run report — Quotes as a Commands sub-view (R23)

**Branch:** `bot-phase6/quotes`, cut from `main` at `16eba9a`.
**Scope:** move only. The quotes management UI already existed; this batch makes it a Commands sub-view and removes the stacked render. Not pushed, no PR, no release.

## What changed

### `src/renderer/components/BotView.tsx`

- `CommandView` is now `"custom" | "default" | "quotes"`; `COMMAND_VIEWS` gains `{ id: "quotes", label: "Quotes" }` after Default (order Custom / Default / Quotes).
- The `<BotLibrary part="quotes" … />` render moved out of the Commands tab panel's stacked position (after `BotHooks`) and into the sub-view conditional:
  `{commandView === "default" ? … : commandView === "quotes" ? <BotLibrary part="quotes" … /> : <custom list + editor>}`.
  It renders only when `commandView === "quotes"`, with exactly the same props as before.
- The old stacked render is deleted. There is now exactly one quotes UI in the app (`grep 'part="quotes"' src/` → only `BotView.tsx:1180`), still carrying `data-testid="bot-quotes"` from `bot-library.tsx`.
- Nothing else changed: default sub-view is still `custom`, the first-run checklist's step ④ still calls `setCommandView("custom")`, the sub-view is still component state (not persisted), and `bot-library.tsx` was not touched.

### Tests (all updates move quote coverage to the new view, none deleted)

- `tests/bot-subtabs.test.ts`
  - Static-render tests: the Commands card no longer contains the quotes card on the default (Custom) render; they now assert the `bot-command-view-quotes` button and the absence of `bot-quotes`.
  - Mounted desk test: quotes is not mounted until its sub-view is chosen.
  - "opens on Custom and switches to Default and back": quotes is absent under both lists (Chat hooks still renders under both).
  - Default reference test: the sub-view button count inside the Commands card goes 2 → 3 (Custom / Default / Quotes).
  - TTS/Ask failure test: drops the old "quotes renders under Default" presence check (quotes is not in that sub-view).
  - **New proving test:** `renders the quotes library only in the Quotes sub-view` — mounts with one saved quote, asserts the quotes card is absent under Custom and Default, then clicks `bot-command-view-quotes` and asserts the card, its quote list ("old quote"), the add form (`quote-text` / `quote-add`), and the JSON import box ("Import quotes" / "Import a saved list") are present, the command lists are gone, and switching back to Custom removes the card again.
- `tests/bot-library-error.test.ts`: mounts BotView, now clicks the Quotes sub-view before exercising the failed add/remove on the quotes card and the retained draft (assertions unchanged).
- `tests/se-migration.test.ts`: the static "bot settings screen" render no longer expected to contain "Import quotes"; it now asserts the Quotes sub-view button and its absence, with a pointer to the mounted coverage in `bot-subtabs`.

**Red-check:** with `src/renderer/components/BotView.tsx` restored from `16eba9a`, the new proving test fails on its first assertion (`quotes()` is not null under the default Custom view). Restored, it passes.

## Gates (on `bot-phase6/quotes`, after all edits)

- `npm run typecheck` — exit 0.
- `npm run typecheck:packages` — exit 0.
- `npm run lint` — exit 0, 0 errors, 134 warnings (within the 136 ratchet; none added by this change).
- `npm test` — 305 files, **3,422 tests passed, 0 failed** (exit 0).

Baseline check: the base tree (`16eba9a` with this branch's changes stashed) measured 3,421 tests total / 3,420 passed, with the single failure being the documented waived `tests/widget-registry.test.ts` browser timeout. The branch adds exactly one test (3,421 → 3,422). The `rvc-runtime` download-progress flake did not appear on this machine in either run.

Note: the checkout had no `node_modules`; `npm ci` was run before the gates (Node v22.14.0, which is below the repo's `^22.18 || >=24.11` engine requirement — it only produced install-time EBADENGINE warnings, and all gates passed under it).

## SafetyRail verification

Verified: `src/renderer/components/SafetyRail.tsx` renders `BotLibrary` only with `part="moderation"` (line 210). It has no `part="quotes"` render, so the move does not affect the Safety rail. `tests/safety-rail.test.ts` still passes unchanged.

## Deliberately left out

- No change to `bot-library.tsx`, the bot package, quote storage/cap, `!quote` chat behavior, or any settings shape.
- No change to the other tabs/sub-views, the hooks editor (which stays below the Commands card for every sub-view), or the first-run checklist.
- No persistence for the sub-view; no rename of `custom`/`default`; no new dependencies.
- No push, PR, release, or `collab/HANDOFF.md` entry — per the brief, the coordinator audits/gates/PRs, and the handoff entry belongs after the merge. `collab/WIP.md` carries the claim row for this branch and should be cleared when the work lands.
