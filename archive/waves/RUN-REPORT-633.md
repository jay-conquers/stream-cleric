# Run report — #633 Highlights AI preferences

**Branch:** `highlights-prefs/633` (base `bce3c03`)
**Status:** implemented, gates run, committed on the branch. Not pushed; no PR; no release.

## What changed

### Settings and prompts

- `src/shared/highlights.ts` — `HighlightsSettings.aiPreferences: string`, `HIGHLIGHTS_AI_PREFERENCES_MAX = 10_000`, `defaultHighlights()` empty text, and the `highlightsFromPatch` merge. The patch value is sliced to the cap and stored verbatim (no trim). The saved value is kept when the patch leaves the field out, and a legacy object with no field fills in `""`. The merge is the one cap for every write path (UI, MCP, file load).
- `src/shared/highlights-proposal.ts` — both `buildSelectionPrompt` and `buildTitlingPrompt` take optional `aiPreferences`. A non-blank value inserts one section after the built-in `Rules:` block and before the `Reply with one JSON object…` instruction:

  ```
  The channel's own conventions — follow these as well:
  <trimmed preferences>
  ```

  Absent, empty, and whitespace-only values add nothing, so those prompts stay byte-identical to before (the unmodified builder tests prove it).
- `src/main/highlights/service.ts` — both call sites pass `this.settings().aiPreferences`.

### Settings UI

- `src/renderer/components/HighlightsView.tsx` — a new `AiPreferencesField` component in **Advanced options**, as its own group directly before **Brains and model help** (the selection/titling brain and model controls). It is a six-row `<textarea>` labelled **AI preferences** with a `title` tooltip in the app's copy voice, a placeholder inviting a pasted style guide, `maxLength={10_000}`, and a quiet `n / 10,000` counter. It uses the folder-field idiom: `defaultValue` plus a remount keyed on the saved text, and saves on blur through `onSaveHighlights({ aiPreferences: value })`. `data-testid`s are `highlights-ai-preferences`, `highlights-ai-preferences-group`, and `highlights-ai-preferences-count`.

### MCP

- `src/shared/mcp-tools.ts`
  - `McpHighlightsSettingsRead.aiPreferences: string`, passed through in full and defensively capped. The interface comment says plainly that this is deliberate and differs from the folder redactions: it is content the owner's agent maintains (#633), not a path or a secret, so it must not be "fixed" back into a redaction.
  - `highlights_settings_read` description now names the AI preferences text.
  - `highlights_preferences_save` in `GUARDED_TOOL_NAMES`.
  - Audit type `McpHighlightsPreferencesAudit` (`{ aiPreferences }`) in both the before and after unions, plus `redactHighlightsPreferences`, which runs the text through the existing `scrubPublicText` helper and the app cap.
- `src/shared/mcp-policy.ts`
  - `highlights_preferences_save: "highlights"` in the grant map (no new category).
  - Call union `{ tool: "highlights_preferences_save"; aiPreferences: string }`.
  - `planHighlightsPreferencesSave`: exactly one key (`aiPreferences`); non-string → incomplete; longer than 10,000 → incomplete with a sentence naming the 10,000-character limit (never a silent truncation); empty string is valid and clears. It runs before the flat URL/path screen, because the document is free text.
  - Confirmation sentence names set versus clear, and for a set also the character count.
- `src/main/mcp-server.ts`
  - Guarded description for the new tool.
  - Execution writes through the desk's own settings save: `desk.saveSettings({ highlights: { aiPreferences: call.aiPreferences } })`, the same path the UI's highlights patch lands in.
  - Audit before reads `desk.highlightsSettings()`; audit after reads the saved `highlights` block from the save result (falling back to the desk read if a desk returns a narrower shape).
  - Public result returns `{ ok: true, aiPreferences, characters }`.
  - `settings_set` and the highlights block handling are untouched.
- `docs/design/mcp-server.md` — catalog counts, the settings read, the excluded-keys note, the guarded-tool table, the grant table, and a new decision row for #633.
- Existing count/list pins updated: `tests/mcp.test.ts` (47 guarded, 120 total), `tests/mcp-policy.test.ts`, `tests/mcp-fuzz.test.ts`, plus config fixtures and exact-shape literals in `tests/highlights-auto-prepare.test.ts` and `tests/mcp-highlights-agent.test.ts`.

## Audit shape

The audit row is `{ aiPreferences: string }` before and after. It carries the text itself, not a boolean or length, because the brief asks the audit to record what the preferences were and what they became. The text is passed through the audit layer's existing `scrubPublicText` helper and capped at `HIGHLIGHTS_AI_PREFERENCES_MAX`; no new mechanism was invented. The kept `args` also carry the accepted call text; the audit ring's own `plain()` cap (20,000) is above the app's 10,000 cap, so the row is not re-cut. `scrubPublicText` trims and removes URLs/paths as the audit does for other public text, so the audit copy can differ from the stored document at its edges or where it contains a path/URL; the stored settings text itself is verbatim.

## mcp-server.ts sites that did not apply

- **Preflight:** nothing external to check. The planner owns the one-key shape, the string type, and the 10,000-character limit; the store merge is the backstop for every path. There is no run or saved row whose state could change while the dialog is open, so no second-checkpoint read exists to add.
- **Confirmation detail:** the sentence needs only the call itself (set vs. clear and the character count). It does not resolve a name or a saved value from the desk, so the `confirmDetail` switch keeps no case for this tool.
- **Dispatch re-check:** the dispatch case writes the planned text straight through the app's settings save. It has no row to re-resolve, unlike the run and profile tools.

Everything else from the `highlights_selection_save` pattern applies and is present: description, execution, audit before, audit after, confirmation sentence, and the public result.

## Tests

- `tests/highlights-proposal.test.ts` — two new tests: the conventions appear in both prompts after `Rules:` and before the reply instruction; absent/empty/whitespace-only are byte-identical to today. All pre-existing tests in this file are unmodified.
- `tests/highlights-preferences-settings.test.ts` (new) — `app:update-settings` round trip through `asSettingsPatch` and `SettingsStore`; verbatim storage (no trim); an unrelated highlights patch afterwards keeps the text; an unknown key inside `highlights` is still dropped; an over-cap value stores at exactly 10,000.
- `tests/highlights-model.test.ts` — two new tests assert both the selection and titling model calls receive the saved preferences.
- `tests/highlights-screen.test.ts` — the textarea renders the saved text, the counter tracks editing, and blur saves `{ aiPreferences }`.
- `tests/mcp-highlights-suite.test.ts` — the settings read returns the stored text; the write is hidden from `tools/list` and refused without the Highlights grant; a confirmed set calls `saveSettings({ highlights: { aiPreferences } })` and audits before/after; an empty value clears and names the clear; an over-limit write refuses before the dialog with the 10,000 limit in the sentence.
- Policy/fuzz/count/fixture pins updated as described above.

## Red-check

A detached worktree at the base commit `bce3c03` with only the new test files copied in was run:

- `tests/highlights-proposal.test.ts` — **1 failed / 17 passed**: the new test failed with `expected 'Choose the moments worth cutting from…' to contain 'The channel's own conventions — foll…'`.
- `tests/mcp-highlights-suite.test.ts` — **4 failed / 24 passed**: the read returned `undefined` for `aiPreferences`, and every new write test got `Tool highlights_preferences_save not found`.

Combined red-check: **5 failed / 41 passed** on the base tree.

## Gates

Run in this checkout with the repo's own scripts:

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, 134 warnings (under the 136 ratchet; no new warning from this change).
- `npm test` — **3,447 passed / 1 failed, 3,448 total**. The only failure is `tests/rvc-helper.test.ts` → “character voice helper” → “does not wire the helper into speech or the page”. It is the documented environment artifact: this Mac has `python3` 3.9.6, and the helper's `str | None` annotations need 3.10+; the same suite is green under Python 3.12 (see the v0.44.0 handoff entry). The two brief-listed load-dependent flakes (widget-registry browser timeout and rvc-runtime download-progress timeout) did **not** fail on this run. Every #633 test and every touched suite passed.

## Deliberately left out

- No push, no pull request, no release, no version bump, no CHANGELOG edit.
- No new grant category, no token/grant administration, no D2/D3/D4 opt-out setter changes.
- The source-folder value and `exportFolder` redactions are untouched; the new read passes only `aiPreferences` through.
- No trimming of the stored text and no prompt change when preferences are blank.
- No new dependencies.
