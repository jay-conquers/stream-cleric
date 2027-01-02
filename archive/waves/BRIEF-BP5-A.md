# Brief — Bot Phase 5, Batch A (#713): R19 canonical export + summary + format doc

Phase 5 of the Bot section redo. This batch builds the **export** side only:
the canonical bot export, its human-readable summary, the in-repo format
document, and the Bot tab download actions. Import work is later batches —
do not touch the import preview/apply code.

## What already exists (verified — do not rebuild)

- `BotEditing.exportConfig()` (`packages/bot/src/bot-editing.ts`) returns the
  raw internal bot file sections. That is a backup/restore artifact. It is
  **not** the canonical export and must stay exactly as it is.
- The Bot → Import/Export tab (`src/renderer/components/BotView.tsx`,
  `data-testid="bot-tab-panel-import-export"`) has one "Download config"
  button (`data-testid="bot-download-config"`) using `api().botExport()`.
  Keep it, its testid, and its behavior untouched.
- The bot model is `BotFile` in `src/shared/bot-model.ts`, mirrored in
  `packages/bot/src/model.ts`: `BotCommand`, `BotTimer`, `BotFilters`,
  `Quote { id, text, by, at }` (at = epoch ms), `regulars: string[]`.

## Deliverable 1 — canonical export builder

New pure module in the bot package (name it after the existing style, e.g.
`packages/bot/src/bot-export.ts`) exporting a function that takes a
`BotFile` and a timestamp and returns the canonical document:

```json
{
  "format": "stream-cleric-bot",
  "version": 1,
  "source": "Stream Cleric",
  "exportedAt": "<RFC 3339>",
  "commands": [ ... ],
  "timers": [ ... ],
  "filters": { ... },
  "regulars": [ "login" ],
  "quotes": [ { "text": "...", "by": "...", "at": "<RFC 3339>" } ]
}
```

Field rules (field-for-field over the model, configuration only):

- **commands** — the full `BotCommand` configuration: id, name, response,
  enabled, cooldownSec, userCooldownSec, level, aliases, keywords (when
  present), count, counter (when true), platforms. Counter values ride here;
  there is no separate counters section.
- **timers** — configuration only: id, name, enabled, messages, mode,
  intervalSec, minChatLines, offlineIntervalSec, offlineMinChatLines,
  platforms. **Exclude runtime state**: messageIndex, message, linesSince,
  lastFiredAt, offlineLinesSince, offlineLastFiredAt. A test must show each
  exported timer row passes `normalizeTimer` (with `message` derived from
  `messages[0]` by the caller) back to the same configuration.
- **filters** — the whole `BotFilters` object as held.
- **regulars** — the login strings as held.
- **quotes** — text, by, and `at` converted epoch ms → RFC 3339. **Do not
  export the numeric quote id** (it is a local sequence number; an import
  assigns fresh ids).
- **Excluded by construction** (a test must prove it): hooks (webhook URLs
  and secrets), channelLogin, broadcasterId, youtubeChannelId, accounts,
  thanks, shoutout, portal settings — nothing credential-shaped or
  identity-shaped appears anywhere in the serialized output.

## Deliverable 2 — human-readable summary

A pure function in the same module returning a Markdown string: a header
(export date, counts per section), then Commands (one line per command:
`!name` — response preview, level, cooldowns, aliases), Timers (name,
interval/min-lines in words, mode, message count), Spam protection
(blacklist words with their actions, whitelist count, links/caps/symbols
state in plain words, permit window), Regulars (the names), Quotes (each
quote"s text and attribution). Deterministic for a given input.

## Deliverable 3 — wiring

Thread a new desk path next to the existing `botExport` one, following its
pattern link-for-link (BotEditing method → bot service → local/remote
implementations in `src/main/account-desk-service.ts` and
`src/main/bot-remote.ts` → `src/main/ipc/bot.ts` → `src/preload/index.ts` →
`src/shared/api.ts`): `botExportCanonical()` returning
`{ json: string, summary: string }` (the two serialized strings, ready to
download). Every implementation of the interface must compile and behave
the same. No new app Settings slice; no IPC beyond this bot path.

## Deliverable 4 — Bot tab UI

In the Import/Export tab section, under the existing card (or a second card
titled Export), add:

- Button **"Download export (JSON)"** — downloads the canonical JSON as
  `stream-cleric-bot-export.json`.
- Button **"Download summary"** — downloads the Markdown as
  `stream-cleric-bot-summary.md`.
- Copy beneath, in the app"s plain voice: the export carries commands,
  timers, spam protection, regulars, and quotes — no passwords or tokens —
  and the line: **"Yours. Take it anywhere."**

Use the same Blob/object-URL download mechanics as the existing button.

## Deliverable 5 — format document

`docs/bot-config-format.md`: the public contract for the canonical format.
Cover: the envelope fields; a field table per section (name, type, meaning,
what happens on import when absent); what the format deliberately does NOT
contain (credentials of any kind, runtime timer state, quote ids); the
field-alias tier for foreign JSON files (`command`/`trigger` → name,
`message`/`reply` → response, `interval` seconds / `intervalMinutes` →
intervalSec, `chatLines`/`lines` → minChatLines, `permission`/`level` →
userLevel including the everyone/subscriber/regular/moderator/owner
vocabulary and numeric levels); and the rule that unrecognized fields are
reported by name in the import preview, never silently dropped. (The alias
tier itself is implemented in Batch B; the doc ships with the export and
describes the Phase 5 importer as a whole.)

## Tests

New `tests/bot-export.test.ts` (follow the existing bot test patterns and
fixtures): envelope shape and version; the exclusion proof (fixture BotFile
with a hook carrying a secret + URL, identity fields set — assert none of
those strings/keys appear in the serialized JSON); timer runtime fields
absent + normalizeTimer round-trip of configuration; quote id absent and
`at` converted; summary contains every section and a known command line;
determinism apart from `exportedAt`.

## Gates

`npm run typecheck`, `npm run typecheck:packages`, `npm run lint`, and the
full `npm test` suite must pass (baseline: 3,382 tests; standing waived
flakes are the widget-registry browser timeout and the rvc-runtime
download-progress timeout — report any occurrence, do not chase them).

## Out of scope

Import preview/apply changes, account pulls, the Settings → Integrations
ImportPanel, Moobot anything, and naming any bot that has no import route.
Do not modify `exportConfig()` or the existing download button.
