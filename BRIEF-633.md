# #633 brief — Highlights AI preferences

**Branch:** `highlights-prefs/633` (already created from `main` @ `bce3c03`; this brief is committed on it). Commit WIP at milestones on this branch, including your run report. Do NOT push, do NOT open a PR (the coordinator audits, gates, and PRs). Do NOT cut a release.

**Source of the ask:** GitHub issue #633 (under Highlights umbrella #427), scoped in `~/workspace/projects/highlights-ai-preferences-scope-2026-12-24.md` and approved by Jay with all three defaults ruled: (1) ONE shared free-text "AI preferences" field, (2) a 10,000-character cap, (3) MCP full read/write under the existing **highlights** grant — the write guarded-class with a confirmation sentence. The preferences are content, not a security control (Jay's ruling on the issue); they shape drafts the user still approves at the Highlights gate.

**The idea:** the user keeps highlight style rules (title formats, thumbnail-text conventions, series habits) as a document. That document should live in the app, be threaded into both AI prompt builders, and be maintainable by the user's agent over MCP.

## Current state (verified by the coordinator — build on it, don't re-derive)

- The selection and titling prompts are pure functions in `src/shared/highlights-proposal.ts`: `buildSelectionPrompt({candidates, transcript, sourceName})` (~line 430) and `buildTitlingPrompt({sourceName, picks, transcript})` (~line 473). Neither takes a preferences input. Each builds a `lines` array with a `Rules:` block, then a `Reply with one JSON object and nothing else:` instruction. The titling prompt also produces the reel/VOD thumbnail lines, so thumbnail-*text* style lands there too. Thumbnail rendering is out of scope.
- `src/main/highlights/service.ts` calls them in `proposeSelection` (~line 522) and `draftTitles` (~line 552). The service already has `this.settings(): HighlightsSettings`.
- Settings live in `src/shared/highlights.ts`: `HighlightsSettings`, `defaultHighlights()`, and `highlightsFromPatch(current, patch)` — the field-by-field merge/rebuild the store applies to every highlights patch (#455: a patch carries only its own change; the rebuild is what drops unknown keys).
- The `app:update-settings` sanitizer is `asSettingsPatch` in `src/main/ipc-args.ts`: it passes the `highlights` object through as one key; the field-level allowlist is `highlightsFromPatch`'s rebuild. Tests: `tests/ipc-args.test.ts`.
- Settings UI: `src/renderer/components/HighlightsView.tsx`. Fields save through the `onSaveHighlights(patch: HighlightsPatch)` prop. Folder fields use the idiom `defaultValue` + `key={highlights.<field>}` remount + save on blur/Enter. Labels carry a `title` tooltip with the longer explanation (the walkthrough copy pattern: short visible label, detail in the tooltip).
- MCP machinery, with `highlights_selection_save` as the model guarded highlights write:
  - `src/shared/mcp-tools.ts`: `GUARDED_TOOL_NAMES`, the tool-description map (~line 295), read projections (`McpHighlightsSettingsRead`, `redactHighlightsSettings` ~line 2790), audit projection functions. Note the deliberate redactions already there: the source-folder *value* and `exportFolder` never cross MCP because they are local filesystem paths.
  - `src/shared/mcp-policy.ts`: the tool→grant-category map (~line 189, values like `"highlights"`), the planned-call union type (~line 360), one `plan…` parser per tool dispatched from the planner switch (~line 1949), and the confirmation-sentence switch (~line 1502).
  - `src/main/mcp-server.ts`: the guarded-tool description map (~line 526), read dispatch (`highlights_settings_read` ~line 1097, served from `desk.highlightsSettings()`), and the per-tool sites for preflight, confirmation detail, audit before/after, and execution (for `highlights_selection_save`: ~2114, ~2653, ~2829, ~3699, ~4221, ~4433 — follow the same sites where they apply to a settings-shaped write).
  - The desk (`src/main/assistant-desk.ts`) exposes `saveSettings: (patch) => deps.saveSettings(patch)` — the app's own settings save, the same path the UI's `app:update-settings` lands in. The generic `settings_set` tool deliberately excludes the highlights block (`highlights: "excluded"` in mcp-tools.ts), which is why this feature gets a dedicated tool rather than riding `settings_set`.
  - MCP tests live in `tests/mcp-highlights-suite.test.ts`, `tests/mcp-confirm.test.ts`, `tests/mcp-audit.test.ts`, `tests/mcp-policy.test.ts` and siblings — follow their patterns.

## Deliverables

### 1. Settings field
- `src/shared/highlights.ts`: add `aiPreferences: string` to `HighlightsSettings` (comment it: the channel's own style conventions for the AI steps; empty = none). Export `HIGHLIGHTS_AI_PREFERENCES_MAX = 10_000` from this file.
- `defaultHighlights()` returns `aiPreferences: ""`.
- `highlightsFromPatch`: `aiPreferences` = the patch's string value sliced to `HIGHLIGHTS_AI_PREFERENCES_MAX`, else the saved value, else `""`. **Do not trim** — this is document text, not a path; it is stored verbatim apart from the cap. (The folder fields trim because they are paths; this one must not.) The cap living in the merge means every write path (UI save, MCP write, file load) obeys it — that is the enforcement point.

### 2. Prompt builders
- Both builders in `src/shared/highlights-proposal.ts` gain an optional `aiPreferences?: string` input.
- A value that is absent, empty, or whitespace-only changes NOTHING: output byte-identical to today. (The existing builder tests passing unmodified is the proof.)
- Otherwise insert ONE new section in each builder's `user` text: **after the built-in `Rules:` block and before the `Reply with one JSON object…` instruction**, containing the trimmed preferences text under a heading that frames it as the channel's own conventions (e.g. `The channel's own conventions — follow these as well:`). Exact heading wording is in your latitude; the position and the framing are not. Builders stay pure — no settings reads inside them.

### 3. Service threading
- `src/main/highlights/service.ts`: both call sites pass `aiPreferences: this.settings().aiPreferences`.

### 4. Settings UI
- `src/renderer/components/HighlightsView.tsx`: a multi-line `<textarea>` in the Highlights settings area, with the judgment-step settings (near the selection/titling model and brain controls — if those live under the Advanced disclosure, put this in its own group there; say where you put it in the run report).
- Label: "AI preferences", with a `title` tooltip in the app's copy voice explaining it guides how the AI picks moments and drafts titles/thumbnail lines. Placeholder invites pasting an existing style guide.
- Character counter against 10,000 shown while editing (follow any existing counter pattern in the app; if none, a quiet `n / 10,000` note). Save on blur through `onSaveHighlights({ aiPreferences: value })`, following the folder-field idiom (`defaultValue` + `key` remount). `data-testid` in the existing style (e.g. `highlights-ai-preferences`).

### 5. MCP read
- `src/shared/mcp-tools.ts`: `McpHighlightsSettingsRead` gains `aiPreferences: string`, and `redactHighlightsSettings` passes the stored text through in full (defensively capped at `HIGHLIGHTS_AI_PREFERENCES_MAX`). The interface comment must state plainly that this is deliberate and differs from the folder redactions: the preferences are content the owner's agent maintains (issue #633), not a path or a secret — so a future reader does not "fix" it back into a redaction.
- Update the `highlights_settings_read` description (mcp-tools.ts description map, and the mcp-server.ts copy if it is separate) to say the read includes the AI preferences text.

### 6. MCP write — new guarded tool `highlights_preferences_save`
- `src/shared/mcp-tools.ts`: add the name to `GUARDED_TOOL_NAMES` and give it a description entry (what it sets, that it replaces the whole text, that an empty text clears it).
- `src/shared/mcp-policy.ts`:
  - Grant map: `highlights_preferences_save: "highlights"`. No new grant category.
  - Call union: `{ tool: "highlights_preferences_save"; aiPreferences: string }`.
  - Planner `planHighlightsPreferencesSave` (name in the established style): the argument object must carry exactly the one key `aiPreferences` (extra keys → refused, per the other planners); the value must be a string; longer than `HIGHLIGHTS_AI_PREFERENCES_MAX` → an incomplete-action refusal whose sentence names the 10,000-character limit (do not silently truncate an agent's write — the normalizer cap is the backstop for other paths, the planner is honest with the agent). Empty string is valid and means clear.
  - Confirmation sentence in the sentence switch: it must name the change — set vs. clear, and for a set, the size (e.g. `… wants to set the Highlights AI preferences (1,234 characters of guidance for picking and titling).` / `… wants to clear the Highlights AI preferences.`). Exact wording in your latitude; set-vs-clear and the character count are not.
- `src/main/mcp-server.ts`: description entry in the guarded descriptions map; an execution case that writes through the desk's own settings save — `desk.saveSettings({ highlights: { aiPreferences: call.aiPreferences } })` (mirror how `settings_set`'s handler shapes its `saveSettings` patch; if the desk method needs a different shape, follow that and say so). Confirmation-detail and audit before/after cases following `highlights_selection_save`'s sites where they apply: the audit must record what the preferences were and what they became, using the audit layer's existing text-scrubbing/capping helpers (see how other long-text content is recorded — `scrubPublicText`/`faithfulDigest` and friends) rather than inventing a new mechanism. Any site that genuinely does not apply to a settings write, name it in the run report instead of forcing it.
- If any test, doc, or catalog pins the total MCP tool count, update it (this adds exactly one tool).

## Tests (all required; find the existing homes and follow their patterns)
- **Builders** (`tests/highlights-proposal.test.ts` or its current home): existing tests pass UNMODIFIED (byte-identical proof); new tests — non-empty preferences appear in BOTH builders' output, positioned after the built-in rules; whitespace-only behaves as absent.
- **Settings round-trip**: the preferences value survives an `app:update-settings` round trip (through `asSettingsPatch` + the store merge), an unrelated highlights patch saved afterwards leaves it intact, and an unknown key inside the highlights object is still dropped.
- **Cap**: a value longer than 10,000 is stored at exactly 10,000 through the merge.
- **Service threading**: with preferences stored, both model calls (selection and titling) receive them — via the existing service test harness / mock connection.
- **MCP**: the settings read returns the stored text to a highlights-granted token and the tool is hidden/refused without the grant; the write is guarded (confirmation required under the standard rules), its sentence names set-vs-clear, a confirmed write changes the saved settings through the same path the UI uses, and the audit records the change.
- **Red-check**: the new builder tests and the MCP write test must fail on the base tree (coordinator will spot-check).

## Must-nots
- No new grant category; do not touch the D2/D3/D4 user-only opt-out setters or any token/grant administration.
- Do not change the folder redactions in the settings read (source-folder value, exportFolder stay in the app).
- No trimming of the stored preferences text; no prompt change of any kind when preferences are empty.
- No new dependencies. No release/version bump. Follow existing code style (comments explain why).

## Gates (run before you finish; report results honestly)
`npm run typecheck`, `npm run typecheck:packages`, `npm run lint`, `npm test` in the checkout. Baseline on `bce3c03`: typecheck ×2 clean, lint 0 errors (warnings exist), suite 3,433 tests, with two known load-dependent waived flakes (widget-registry browser timeout, rvc-runtime download-progress timeout). Name any other failing test.

## Run report
Finish with `RUN-REPORT-633.md` in the checkout root: files changed, the UI placement choice, the audit-shape choice, any mcp-server.ts site you judged inapplicable and why, test + gate results, red-check evidence, and anything deliberately left out.
