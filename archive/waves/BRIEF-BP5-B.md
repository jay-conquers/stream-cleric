# Brief — Bot Phase 5, Batch B (#713): unified preview + JSON importer + apply with overwrite (R20, R18-JSON)

Builds on Batch A (canonical export, PR #714). This batch completes the
**generic JSON importer** and the **unified preview core** that every source
(Nightbot and StreamElements account pulls land in Batch C) flows through.
Read `docs/bot-config-format.md` first — it is the contract this batch
implements on the import side.

## Architecture today (verified — build on it, do not rebuild)

- `packages/bot/src/import-preview.ts` — `previewImport(payload)` maps
  pasted JSON to `ImportPreview` (heuristic Nightbot/SE/Stream Cleric row
  detection; commands + timers only; Firebot effects and Helix rewards ride
  the same preview). `src/main/import-sources.ts` re-exports it and adds the
  account pulls.
- `src/shared/import-preview.ts` — the `ImportPreview` / `ImportApplyResult`
  types shared by desk and bot package.
- Apply: `src/main/redeem-import-service.ts` cleans the posted preview and
  calls `deps.addImported({ commands, timers })`; the bot side is
  `BotEditing.addImported` (`packages/bot/src/bot-editing.ts`) — append-only,
  name collision → skipped line. `BotEditing.importJson`/`mergeImport` is a
  separate replace-semantics path used by the bot HTTP route — **leave it
  and its semantics untouched**.
- `BotSnapshot` (`src/shared/bot-snapshot.ts`) already carries `commands`,
  `timers`, and `regulars` to the desk.

## Deliverable 1 — preview type extension (`src/shared/import-preview.ts`)

Extend `ImportPreview` with (all always present, empty/null when the source
carries nothing):

- `filters: BotFilters | null` — the imported filter set, or null when the
  source carried no filters. Apply must not touch current filters when null.
- `regulars: string[]` — imported regular logins, normalized.
- `quotes: ImportedQuote[]` where `ImportedQuote = { text: string; by: string; at: number }`
  (at = epoch ms; ids are assigned at apply).
- `collisions: { commands: string[]; timers: string[]; regulars: string[] }`
  — names that already exist in the current bot file. Filled by the desk
  annotation (Deliverable 3); the pure builders leave it empty.

Extend `ImportApplyResult` with `commandsReplaced`, `timersReplaced`,
`regularsAdded`, `quotesAdded`, `filtersApplied: boolean`. Existing fields
and their meanings stay.

## Deliverable 2 — canonical envelope + alias tier (`packages/bot/src/import-preview.ts`)

**Canonical path.** When the payload is an object with
`format === "stream-cleric-bot"`:

- `version` must be 1. A higher numeric version → import nothing and return
  a preview whose notes carry one specific line naming the version and
  telling the user to update the app. A missing/non-numeric version → a
  specific rejection line likewise. Never guess.
- Parse sections at full fidelity: commands through `normalizeCommand`
  (canonical fields incl. keywords/counter/count survive), timers through
  `normalizeTimer` (supply `message` from `messages[0]` first — canonical
  rows omit runtime state), filters through `normalizeFilters`, regulars
  through the model normalizer, quotes with `at` parsed RFC 3339 → epoch ms
  (an unparseable date skips that quote with a line naming it).
- Unknown **top-level keys** (beyond format/version/source/exportedAt and
  the five sections) → one skipped line per key, naming it.
- Unknown **fields inside command/timer rows** → detect before normalizing
  (compare row keys with the known canonical key set); one skipped line per
  section naming the unrecognized fields. Nothing is silently dropped (D4).
- Canonical rows must not fall into the Firebot/Helix/SE/Nightbot heuristic
  detection below.

**Alias tier (foreign JSON).** Rows that match NO known source today and
are currently skipped for having no recognizable response get a second pass
through the documented alias table (docs/bot-config-format.md): `command`/
`trigger` → name, `message`/`reply` → response, `interval` (seconds) /
`intervalMinutes` (×60) → intervalSec, `chatLines`/`lines` → minChatLines,
`permission`/`level` → userLevel (named vocabulary incl. `regular` landing
on the real `regular` level; numeric levels via the existing SE tier
mapping). If aliasing yields a valid command/timer, import it as a generic
row. If fields remain unrecognized, the skip line names them. Do not change
the behavior of rows that match a known source today (Nightbot API rows in
particular keep their current mappings — Batch C owns Nightbot).

**Existing tests pin current behavior.** `tests/import-preview.test.ts`
must keep passing except where a pinned case is exactly an alias-covered
row that today is rejected; update only those cases and call out every such
change explicitly in your final summary.

## Deliverable 3 — collision annotation at the desk (`src/main`)

The pure preview builders cannot see the current bot file. In the desk
import path (follow `runtime.previewPasted` into
`src/main/redeem-import-service.ts` and wire the annotation where both the
preview and the bot state are reachable), after building a preview, fill
`collisions` from the desk"s current bot snapshot: command names, timer
names (case-insensitive, matching `addImported`), regular logins. Also
annotate previews returned by the account-pull path (`importAccount`) the
same way — one annotation helper used by both. Apply stays authoritative:
it re-derives existence when it runs, so a stale annotation can only
mislabel, never corrupt.

When the preview carries filters, append a note in plain words: applying
replaces the current spam protection settings with the imported ones.

## Deliverable 4 — apply with overwrite + new sections

- The apply payload is the preview object; it may now also carry
  `overwrite?: boolean`. The cleaning step in `redeem-import-service.ts`
  reads it and strips it before anything is stored.
- Extend the bot apply: `BotEditing.addImported` gains the new sections and
  an overwrite option (keep the existing signature working for the bot HTTP
  route in `packages/bot/src/http.ts` and the remote mirror in
  `src/main/bot-remote.ts` — thread the same shapes link-for-link, as
  Batch A did for exportCanonical):
  - commands/timers: no collision → add; collision + no overwrite → skip
    (existing human lines); collision + overwrite → replace the saved row
    (counted in the new *Replaced fields).
  - regulars: add names not already present (normalized; model cap holds).
  - quotes: merge through the existing `importQuoteList` semantics in
    `packages/bot/src/quotes.ts`; count what was actually added.
  - filters: when `preview.filters` is non-null, replace the whole filters
    object via `normalizeFilters` and record a change-log entry
    (area "filters", op "replace", counts style — never rows). When null,
    filters are untouched.
  - Change-log entries for adds/replaces follow the existing style
    (counts before/after per area, never row contents).
  - Caps stay enforced: 200 commands, 100 timers, model caps for
    regulars (500) and quotes (500).
- `ImportApplyResult` counts/skipped/error semantics stay human-readable;
  the renderer result text is Batch D"s problem — do not rebuild the
  ImportPanel UI in this batch beyond what type changes force.

## Tests

- Extend `tests/import-preview.test.ts`: canonical envelope full fidelity
  (filters/regulars/quotes land; counter/keywords survive); newer-version
  rejection; unknown section named; unknown row fields named; alias rescue
  of a foreign command and a foreign timer; canonical rows do not trigger
  Firebot/Helix detection; a Batch A export fixture round-trips through
  `previewImport` with zero skipped lines (build the fixture with
  `buildCanonicalExport` from `packages/bot/src/bot-export.ts`).
- Extend `tests/redeem-import-service.test.ts`: collision annotation from a
  snapshot; overwrite flag flows to the bot apply; new-section counts.
- Bot apply tests where `addImported` is covered today (locate them):
  overwrite replaces, no-overwrite skips, regulars merge, quotes merge,
  filters replace vs untouched-when-null.

## Gates

`npm run typecheck`, `npm run typecheck:packages`, `npm run lint`, full
`npm test` (baseline after Batch A: 3,390; waived flakes: widget-registry
browser timeout, rvc-runtime download-progress timeout — report, do not
chase).

## Out of scope

Nightbot/StreamElements account-pull changes (Batch C), Bot tab UI and
copy (Batch D), `importJson`/`mergeImport` semantics, Moobot anything, and
naming any bot that has no import route.
