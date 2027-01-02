# RUN-REPORT-BP6-B — Unified log view (R24, umbrella #719)

**Branch:** `bot-phase6/log-view`, from `main` at `73232b4`. Not pushed, no PR, no release.

## What was built

One searchable, time-ordered **Activity** view on Bot → Moderation, merging the
bot action log, the platform moderation log, and the config change audit. The
change audit's first UI. Nothing about what is logged, retention, caps, or file
formats changed.

## Files changed

- `src/shared/bot-snapshot.ts` — new `BotChangeArea` / `BotChangeOp` /
  `BotChangeVia` / `BotChangeRow` types (mirroring `packages/bot/src/change-log.ts`,
  with a comment saying so); `changes: BotChangeRow[]` on `BotSnapshot`.
- `packages/bot/src/service.ts` — `snapshot()` now fills `changes` from
  `this.changes.tail(DESK_LOG_ROWS, …)`, projecting only `{ t, area, op, name, via }`.
  `before`/`after` never leave the bot. Comment explains why, following the
  existing `log` trim comment. `DESK_LOG_ROWS` comment updated (it now caps both).
- `src/renderer/components/BotLogView.tsx` — **new**. The Activity card.
- `src/renderer/components/BotView.tsx` — Moderation tab renders `BotLogView`
  instead of `ModLogPanel`; `hideActivity` passed to that tab's `BotLibrary`;
  `IDLE_BOT` gains `changes: []`; `ModLogPanel` import removed.
- `src/renderer/components/bot-library.tsx` — one new optional prop
  `hideActivity?: boolean`; when true the internal "Bot activity" section does
  not render. Nothing else changed.
- `src/renderer/styles.css` — a small `.bot-log` block: reuses the existing
  `.mod-entry` / `.mod-platform` row styling inside the page's `.bot-card`
  frame, styles the Private tag and the source tag.
- `tests/bot-change-log.test.ts` — two new snapshot-projection tests.
- `tests/bot-log-view.test.ts` — **new**, nine mounted tests.
- `tests/bot-service.test.ts` — the fresh-snapshot key-list pin gains `changes`.
- `tests/bot-subtabs.test.ts` — the Moderation tab pins the unified view
  (`bot-log`, `bot-log-filters`) and the absence of the old `bot-activity`
  card; the mounted panel test now seeds `log` + `changes` and asserts the
  merged content.
- `tests/safety-rail.test.ts` — the rail's panel list also pins `bot-activity`
  (and already pinned `mod-log`), so the Chat → Safety surface staying exactly
  as-is is asserted, not assumed.
- `tests/desk-refresh.test.ts` — `botSnapshot()` fixture gains `changes: []`
  (required field).
- `collab/WIP.md` — claim row for this branch/area.

## Row-shape decisions (inside the latitude)

- **Source tag + own detail.** Every row reads: time (ModLogPanel's
  `toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })`), a source
  tag (`BOT` / `PLATFORM` / `CONFIG`), then the source's detail. Platform rows
  keep ModLogPanel's platform label + summary, so a platform row reads
  `3:45 PM PLATFORM Twitch — <summary>`. I kept both the tag and the platform
  label because the brief asked for both; the tag is what makes the merged
  list legible when a summary doesn't name its platform.
- **Config line:** `{Area} {verb}: {name} · {via}`, e.g.
  `Command updated: !so · via the app`. Areas use the brief's map, ops are
  added/updated/deleted/replaced, vias are `via the app` / `via the API` /
  `via the mod portal` / `via an import`. A command's stored name has no `!`,
  so `commands` rows prefix one; other areas print the name as-is
  (`Account updated: posting accounts · via the app`). One shape for every
  area, deliberately.
- **Timing sort:** newest first on `t`/`timestamp`; the sort is stable, so
  equal timestamps keep bot → platform → config order.
- **Mod log off:** when the user turned the mod log off, platform rows are
  dropped from the stream (not shown empty) and "Mod log is off." appears
  whenever platform rows are in view (All or Platform). The Twitch re-login
  note and the YouTube caveat appear only when the mod log is on and under
  exactly ModLogPanel's `enabledIds` conditions — and only when platform rows
  are in view, since they explain that source.
- **Empty state:** one line, `Nothing here yet.`, for every filter + search
  combination with no rows, including All with nothing at all. ModLogPanel's
  "No moderation actions yet." does not appear; the unified view has one empty
  voice by design.
- **Assistant label:** reuses `SYNTHETIC_TAG_PREFIX` from
  `src/shared/bot-invoke` (imported, not duplicated); renders
  `via assistant <label>`, falling back to `unknown` when the label was
  scrubbed, same as the old Bot activity card.
- **Search** matches the rendered words of the rows the current filter shows
  (action/user/text/via for bot rows, platform label + summary for platform
  rows, the whole humanized line for config rows), case-insensitive, trimmed.
- **Filter/search are component state**, not persisted; no settings slice.

## Tests

New/updated coverage:

- Snapshot projection: the five fields only; a hook change whose `before`/`after`
  carry a fake secret never reaches the snapshot (the snapshot JSON contains
  neither the secret nor `[redacted]`); the 80-row tail cap holds (85 changes →
  the newest 80, `cmd5` … `cmd84`).
- BotLogView: three sources merge newest-first; each chip isolates its source;
  the config line humanizes all four vias/ops and the command `!`; the platform
  caveats appear under ModLogPanel's conditions and only with platform rows in
  view; mod log off drops platform rows and the notes; platform rows filter by
  `enabledIds`; search narrows across sources and yields one empty line; the
  assistant label shows and `synthetic:` never does.
- BotView/Safety: Bot's Moderation tab has `bot-log` and not `bot-activity`;
  the mounted panel test reads a platform row, a bot row, and a config row out
  of the one view; the Safety rail still renders `mod-log` and `bot-activity`.

## Red-check evidence

1. `git stash push -- packages/bot/src/service.ts` (base `snapshot()` without
   `changes`), then `npx vitest run tests/bot-change-log.test.ts -t "the snapshot's change rows"`:
   both new tests fail — `expected undefined to equal [...]` and
   `Target cannot be null or undefined` at `expect(rows).toHaveLength(80)`.
   Restored with `git stash pop`.
2. On the base tree `BotLogView.tsx` does not exist; with the file moved aside,
   `npx vitest run tests/bot-log-view.test.ts` fails at collection
   (`Failed to resolve import ... BotLogView`), so every test in the file fails.
   Additionally, a mutation check with only `.sort((a, b) => b.t - a.t)` removed
   makes the merge-order test fail on `["config", "platform", "bot", "bot"]`;
   restored the file afterwards and re-ran green.

## Gates

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, 134 warnings (same as the `73232b4` baseline).
- `npm test` — 3,432 passed / 1 failed / 3,433 total. The only failure is the
  documented waived flake
  (`tests/widget-registry.test.ts` → "checks, reviews, and confirms from the
  library in a browser", 30000ms timeout). Baseline 3,422 + 11 new tests = 3,433.

## Deliberately left out / notes

- `ModLogPanel.tsx` and `SafetyRail.tsx` untouched.
- No logging writer, retention, cap, or file format changed; `bot-log.json`
  and `bot-changes.json` keep their shapes (`bot-changes.json` still holds the
  full `before`/`after`; only the snapshot projection drops them).
- No overlay receives these rows; the card keeps the Private marking and its
  `aria-label` says private.
- `BotLogView` defaults `changes` to `[]` if a snapshot lacks it. The desk's
  `isBotSnapshot` guard deliberately ignores fields a newer bot adds, so a desk
  linked to a server bot older than this change gets an empty Config section
  instead of a crash. The local embedded bot always sends it.
- No new settings/persistence and no new dependencies.
- The `collab/WIP.md` claim row stays until this branch merges (the coordinator
  owns the merge); it was not pushed and no PR was opened.
