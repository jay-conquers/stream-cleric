# BP6-B brief — Unified log view (R24, umbrella issue #719)

**Branch:** create `bot-phase6/log-view` from `main` (tip `73232b4`, after Batch A merged). Commit WIP at milestones on that branch (include this brief and your run report in the commit). Do NOT push, do NOT open a PR (the coordinator audits, gates, and PRs). Do NOT cut a release.

**Source of the ask:** Bot Section Redo Phase 6, item R24: one searchable, time-ordered log view inside the Bot section bringing together the bot's action log, the platform moderation log, and the config change audit — so "why did the bot do that" is answerable from inside the surface. This is presentation plus the change audit's first UI. **Do not change what gets logged, retention, caps, or file formats anywhere.**

## Current state (verified by the coordinator — build on it, don't re-derive)

Three sources exist today:

1. **Bot action log** — `BotSnapshot.log: ModLogEntry[]` (`src/shared/bot-snapshot.ts`), built in `packages/bot/src/service.ts` `snapshot()` via `this.log.tail(DESK_LOG_ROWS, …)` (`DESK_LOG_ROWS = 80`, service.ts:38), projecting exactly `{ t, action, user, text, by }`. Rendered today as the "Bot activity" section inside `BotLibrary part="moderation"` (`src/renderer/components/bot-library.tsx`, `data-testid="bot-activity"`): newest first (`.slice().reverse()`), each row = action (strong), user (em), a "via assistant …" span when `by` starts with `SYNTHETIC_TAG_PREFIX`, and the entry text. Empty copy: "No bot activity yet."
2. **Platform moderation log** — `ModAction[]` (`src/shared/types.ts`: id, platform, action, summary, timestamp), rendered by `src/renderer/components/ModLogPanel.tsx` (props: actions, enabled, enabledIds, twitchMissingReadScopes, youtubeConnected; carries a "Private" tag and the caveats: "Mod log is off.", the Twitch re-login note, the YouTube caveat). In BotView it is fed from BotView's own state (`modLog`, `feedModLog`, populated from the app snapshot) and rendered in the Moderation tab (~line 1486). SafetyRail renders the same panel for Chat → Safety.
3. **Config change audit** — `BotChangeEntry { t, area, op, name, before?, after?, via }` (`packages/bot/src/change-log.ts`; areas: commands/timers/filters/hooks/accounts/platforms/import/extras/regulars; ops: add/update/delete/replace; via: api/portal/desk/import; cap 1,000). `BotService.changeLog()` exists and is wired ONLY to diagnostics (`src/main/runtime.ts`, `src/main/diagnostics.ts`). It is NOT in the snapshot and has NO UI.

BotView's Moderation tab today renders: `BotLibrary part="moderation"` (filters, blocked words, Regulars, and its internal "Bot activity" section), the Shield/ChatSettings/BlockedTerms/UnbanQueue panels (Twitch), then `ModLogPanel`. SafetyRail renders `BotLibrary part="moderation"` (with Bot activity) plus its own `ModLogPanel` — **Chat → Safety must render exactly as today after this batch.**

## Deliverables

### 1. Snapshot projection for changes
- `src/shared/bot-snapshot.ts`: add `changes: BotChangeRow[]` to `BotSnapshot`. Define `BotChangeRow` in that file as the desk projection `{ t: number; area: BotChangeArea; op: BotChangeOp; name: string; via: BotChangeVia }`, with the area/op/via literal unions copied from `packages/bot/src/change-log.ts` (they are the same unions; a comment should say they mirror the bot package's change record).
- **Never project `before`/`after`** — they can carry hook secrets and whole config objects. This follows the existing precedent: the snapshot's `log` projection trims to five fields for the same reason (see the comment at service.ts:73).
- `packages/bot/src/service.ts` `snapshot()`: populate `changes` from the change log with the same tail discipline as `log` (cap `DESK_LOG_ROWS`, projecting only the five fields).

### 2. New component: `src/renderer/components/BotLogView.tsx`
One card, header "Activity" with the same Private marking ModLogPanel carries (these rows are private to this window — never pass them to an overlay). Props: `botLog: ModLogEntry[]`, `changes: BotChangeRow[]`, `actions: ModAction[]`, `modLogEnabled: boolean`, `enabledIds`, `twitchMissingReadScopes`, `youtubeConnected` (the platform context ModLogPanel takes today).

- **Source filter** (component state, not persisted): All / Bot / Platform / Config — a small button row following the app's existing sub-view switcher idiom, with `data-testid`s in the existing naming style (`bot-log-filter-all` etc., or match a closer existing pattern if one exists).
- **Search**: one text input filtering visible rows by their rendered text (across whichever sources the filter shows).
- **Merged stream**, newest first by timestamp (`t` / `timestamp`). Each row shows the time (same `toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })` format ModLogPanel uses), a source tag, and the source's own detail:
  - Bot rows: keep the Bot activity information and semantics — action, user, text, and the "via assistant …" handling for `SYNTHETIC_TAG_PREFIX` (find where that constant lives and reuse it; do not duplicate the string).
  - Platform rows: platform label + summary, as ModLogPanel renders, filtered by `enabledIds` the same way.
  - Config rows: one plain-language line built from area/op/name/via with a single small humanizing map — areas: commands→"Command", timers→"Timer", filters→"Spam protection", hooks→"Hook", accounts→"Account", platforms→"Platform", import→"Import", extras→"Extras", regulars→"Regulars"; ops as verbs (added/updated/deleted/replaced); via: desk→"via the app", api→"via the API", portal→"via the mod portal", import→"via an import". Shape: "Command updated: !so · via the app" (exact punctuation in your latitude, mapping and completeness are not).
- **Caveats preserved**: when platform rows are in view (All or Platform): if `modLogEnabled` is false show "Mod log is off."; the Twitch re-login note and the YouTube caveat appear under exactly the conditions ModLogPanel shows them.
- **Empty states**: when a filter+search combination shows nothing, one quiet line in the existing tone (e.g. "Nothing here yet."). When All shows nothing at all, keep it to that same single line.

### 3. BotView Moderation tab wiring
- Replace the `<ModLogPanel … />` render in BotView's Moderation tab with `<BotLogView … />`, fed `botLog={state.log}`, `changes={state.changes}`, and the same platform props ModLogPanel received (`actions={modLog}`, `modLogEnabled={feedModLog}`, `enabledIds={enabled}`, and the two scope props).
- `BotLibrary` gains ONE optional prop, `hideActivity?: boolean`: when true, `part="moderation"` does not render its "Bot activity" section. BotView's Moderation render passes it; SafetyRail does not. Nothing else about BotLibrary changes.
- Remove BotView's `ModLogPanel` import if it becomes unused. `ModLogPanel.tsx` itself is NOT modified (SafetyRail still uses it).

## Tests
- **Snapshot projection**: a test proving the snapshot's `changes` rows carry only the five fields — seed a change whose `before`/`after` contain a secret-looking value and assert it does not appear in the snapshot — and that the tail cap applies. Find where service/snapshot tests live and follow their pattern.
- **BotLogView**: mounted tests — three sources merge newest-first; each filter chip isolates its source; a config row renders its humanized line; the platform caveats appear under ModLogPanel's conditions; search narrows rows.
- **BotView / Safety**: Bot's Moderation tab shows the unified view and does NOT also render the old `bot-activity` section; SafetyRail still renders Bot activity and the Mod log as before (existing safety tests should pass unchanged — if one pins BotView's ModLogPanel presence, update it to the new view with the same intent).
- Red-check: the snapshot-projection test and at least one BotLogView test must fail on the base tree (coordinator will spot-check).

## Must-nots
- No changes to logging writers, retention, caps, or file formats (bot-log.json, bot-changes.json untouched in shape).
- No overlay exposure of log rows; keep the Private marking.
- Do not modify `ModLogPanel.tsx` or `SafetyRail.tsx`.
- No new settings field or persistence for the filter/search (component state only). No sanitizer-allowlist change is needed — if you find yourself adding a settings slice, stop and say so in the run report instead.
- No new dependencies. Follow existing code style (comments explain why; the snapshot trim comment is the model).

## Gates (run before you finish; report results honestly)
`npm run typecheck`, `npm run typecheck:packages`, `npm run lint`, `npm test` in the checkout. Baseline on main `73232b4`: typecheck ×2 clean, lint 0 errors (134 warnings), suite 3,422 tests, with two known load-dependent waived flakes (widget-registry browser timeout, rvc-runtime download-progress timeout). Name any other failing test.

## Run report
Finish with `RUN-REPORT-BP6-B.md` in the checkout root: files changed, the row-shape decisions you made inside the latitude above, test + gate results, red-check evidence, and anything deliberately left out.
