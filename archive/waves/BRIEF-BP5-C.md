# Brief — Bot Phase 5, Batch C (#713): Nightbot + StreamElements account pulls completed (R18)

Builds on Batch B (#715): the unified preview now carries filters, regulars,
quotes, and collisions, and apply handles all of them. This batch completes
the two **account pulls** so they fill those sections. The generic JSON
importer is done; do not touch it beyond what the pulls need.

## Architecture today (verified — build on it)

- `src/main/import-sources.ts`: `fetchAccountImport(secret)` classifies the
  pasted credential (`credentialKind`): a three-segment JWT goes to
  StreamElements, an opaque token to Nightbot. Each fetch builds the preview
  via `previewAccount` -> the bot package"s `previewImport` (heuristic row
  mapping for commands + timers). `readJson` already enforces the host
  allowlist (api.streamelements.com, api.nightbot.tv), manual redirects, a
  15s timeout, and never copies response bodies into errors. `stripSecret`
  scrubs the credential out of the returned preview. The token is used once
  and never stored — keep every one of those properties.
- Nightbot today: GET /1/commands, GET /1/timers.
- StreamElements today: channel id from the JWT (or /channels/me), GET
  /bot/commands/{channel}, GET /bot/timers/{channel}.

## Deliverable 1 — Nightbot: regulars + spam protection

Extend the Nightbot pull (same token, same session):

- GET `https://api.nightbot.tv/1/regulars` -> `preview.regulars` (login
  names; normalize through the bot model normalizer the desk already uses).
- GET `https://api.nightbot.tv/1/spam_protection` -> `preview.filters`
  mapped onto `BotFilters`:
  - blacklist phrases -> `blacklist` FilterWords (a phrase carrying a
    positive timeout becomes action "timeout" with that timeout; otherwise
    action "delete");
  - links -> `links` rule; caps -> `caps` rule; symbols -> `symbols` rule
    (enabled, thresholds, action, timeout as the API reports them;
    exemptRegulars takes the model default);
  - **repetitions and emotes have no Stream Cleric counterpart** — do not
    invent filters for them. Each becomes an unmapped line in the preview
    naming it and the reason, per R20.
- Verify every response shape against the official Nightbot API reference
  (api-docs.nightbot.tv) while you build; fixtures in tests must mirror the
  documented shapes, not invented ones. Where the docs and a shape disagree,
  follow the docs and say so in your summary.
- Per-section degradation, following the existing timers pattern: a
  401/403 on regulars or spam_protection adds a note naming the missing
  scope and the rest of the import still lands. A failure on commands keeps
  today"s hard error.
- Nightbot"s built-in (default) command settings are **not** carried —
  Stream Cleric"s built-ins live in Commands -> Default with their own
  settings. Do not fetch them; add one note line to a successful Nightbot
  preview saying so, with that reason.
- The existing Nightbot note "Nightbot regular is treated as everyone" (for
  command user levels) stays as it is — the regulars *list* is separate.

## Deliverable 2 — StreamElements: filters

Extend the SE pull (same JWT, same session):

- GET `https://api.streamelements.com/kappa/v2/bot/filters/{channel}` and,
  for banned phrases, the documented banphrases endpoint if the filters
  payload does not carry them — verify against the official SE API
  reference (dev.streamelements.com) and use the documented shapes.
- Map onto `BotFilters`: banned phrases -> `blacklist`; caps/links/symbols
  -> their rules; **emotes and paragraph filters have no counterpart** —
  unmapped lines naming them with the reason, per R20.
- SE regulars and quotes are not obtainable from the documented bot API —
  do not promise or fetch them.
- Degradation mirrors Nightbot: a filters failure adds a note; commands and
  timers still land.

## Deliverable 3 — credential hygiene + copy

- Extend `stripSecret` to the new sections (regulars at minimum): if the
  credential string appears anywhere in the new preview content, the item
  is dropped or the value scrubbed, mirroring the existing commands/timers
  behavior. A test must prove the preview cannot contain the token even
  when the fake server echoes it inside a regular name or filter word.
- Update the token section copy in `src/renderer/components/ImportPanel.tsx`
  (text only, no layout work — Batch D owns the Bot tab): the note must now
  say the token is used once to read commands, timers, regulars, and spam
  protection; that it is not saved; and, plainly: Stream Cleric only reads —
  it never posts, edits, or deletes anything in Nightbot or StreamElements;
  Nightbot does not offer a read-only permission, so its token can do more
  than Stream Cleric uses.
- No credential is ever logged, stored, or placed in a fixture. Test
  fixtures use obviously fake tokens and documented response shapes only.

## Tests

Extend the account-pull coverage (the fetch functions accept an injected
`fetchImpl` — use it): Nightbot full pull maps regulars + filters and names
repetitions/emotes as unmapped; per-section 403 degradation notes; SE
filters map + unmapped lines; filters-endpoint failure degrades to a note;
the echoed-token non-retention test above; existing import tests keep
passing (any pinned case you must change gets listed explicitly in your
summary).

## Gates

`npm run typecheck`, `npm run typecheck:packages`, `npm run lint`, full
`npm test` (baseline after Batch B: 3,403; waived flakes: widget-registry
browser timeout, rvc-runtime download-progress timeout — report, do not
chase).

## Out of scope

Bot tab UI and layout (Batch D), the JSON importer (Batch B, done),
Nightbot default-command fetching, SE counters/quotes/regulars, Moobot
anything, and naming any bot that has no import route.
