# Brief — Bot Phase 5, Batch D (#713): Bot tab import UI + unified preview + copy compliance (R18/R20 UI)

Final build batch of Phase 5. Batches A–C shipped the canonical export
(#714), the unified preview + JSON importer + overwrite apply (#715), and
the completed Nightbot/StreamElements pulls. This batch gives the Bot ->
Import / Export tab the real import UI, unifies the preview rendering
across both surfaces that show it, and finishes the copy rules.

## State today (verified)

- Bot -> Import/Export tab (`src/renderer/components/BotView.tsx`): a
  purpose line, the raw "Download config" card, and Batch A"s Export card.
  No import UI.
- The working import UI is `src/renderer/components/ImportPanel.tsx`,
  rendered only in Settings -> Integrations. Its preview rendering predates
  the unified preview: it counts only commands/timers/effects/rewards as
  "ready" (so a pull carrying only regulars or filters cannot be confirmed
  there at all), shows no collision group, and has no overwrite choice.
- The desk APIs already exist: `api().importPreview(payload)`,
  `api().importAccount(secret)`, `api().importApply(previewObject)` — the
  apply payload may carry `overwrite: true` (Batch B). Previews arrive
  collision-annotated from the desk.

## Deliverable 1 — one shared preview component

Extract the preview + confirm block into a shared renderer component (new
file beside ImportPanel) that both surfaces use. Given a preview it renders:

- the notes lines (including the spam-protection replace note when the
  preview carries filters);
- **Will be added** — counts and names per section the preview carries:
  commands, timers, regulars, quotes; filters shown as one line ("Spam
  protection settings"); effects/twitchRewards counts when present;
- **Already saved** — the names in `preview.collisions`, with a checkbox
  "Replace the ones I already have" (unchecked by default). When checked,
  confirming passes `overwrite: true` in the apply payload; when unchecked
  it passes no overwrite;
- **Couldn"t be imported** — the `preview.skipped` lines;
- a Confirm button enabled when anything can be applied (any section
  non-empty, filters included), which calls the apply API and then shows
  the result text — extended to speak the new counts (replaced commands/
  timers, regulars added, quotes added, spam protection applied) in the
  existing plain style;
- the needsReconnect login button when the preview asks for it and an
  `onLogin` prop was provided.

## Deliverable 2 — Bot tab import UI

In the Bot -> Import / Export tab, add an Import card with one labeled
block per source, each stating exactly what it carries **before** the user
acts (R18):

- **Nightbot** — "Commands, timers, regulars, and spam protection."
- **StreamElements** — "Commands, timers, and spam protection."
- The two account blocks share the established one-time-token field and one
  "Read from account" action (the app already detects which account a
  credential belongs to — do not build a second classifier). The token
  note copy is Batch C"s updated read-only/not-saved wording; keep it.
- **JSON file** — "Everything the file holds: commands, timers, spam
  protection, regulars, and quotes." A file picker (accept `.json`) that
  reads the chosen file"s text into the same preview call, plus the paste
  box. A file that cannot be read or parsed surfaces the preview"s own
  error lines, not a silent nothing.
- The preview + confirm under the card is the shared component from
  Deliverable 1.
- Update the tab purpose line so it covers both directions (bring your
  setup from another bot; take yours with you) in the app"s plain voice.

## Deliverable 3 — Integrations panel parity + copy compliance

- Swap `ImportPanel` onto the shared preview component (its Twitch rewards
  and older-setup Ask sections stay exactly as they are). Readiness and
  result text come from the shared component, which fixes the
  filters/regulars-only confirm bug there too.
- **Copy rule (Jay"s standing amendment): the UI and docs never name a bot
  that has no import route.** The current ImportPanel line naming
  Streamlabs, Fossabot, and Moobot ("...have no import here") comes out;
  replace it with neutral words (a JSON export from another bot can be read
  by the JSON importer — no names). Then grep `src/` renderer strings and
  `docs/` for those names plus Wizebot and remove/reword every user-facing
  or doc occurrence. Code identifiers, the change log, and collab/ history
  are not UI/docs — leave them.

## Tests

Follow the existing renderer test patterns (tests/bot-subtabs.test.ts and
the ImportPanel/import tests): the Bot tab shows the three source blocks
with their contents lines; a preview with collisions renders all three
groups; confirming with the checkbox set sends `overwrite: true` and
without it sends none; a filters-only preview is confirmable; the shared
component result text speaks the new counts. Pin the copy rule with a test
or a grep-level assertion where the suite has a precedent (e.g. the
legacy-names test) — if no precedent fits, a plain string assertion in the
panel test is fine.

## Gates

`npm run typecheck`, `npm run typecheck:packages`, `npm run lint`, full
`npm test` (baseline after Batch C; waived flakes: widget-registry browser
timeout, rvc-runtime download-progress timeout — report, do not chase).

## Out of scope

Import/export engine changes (Batches B/C are done — if the UI needs a
shape the preview does not carry, stop and say so rather than widening the
engine), the raw config download, Moobot anything, and naming any bot that
has no import route.
