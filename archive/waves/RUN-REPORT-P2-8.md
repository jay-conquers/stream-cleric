# RUN REPORT — P2-8 (#536): speech & persona configuration

Branch `feat/536-speech-persona`, cut from `main` @ `af9c708` (the P2-7 handoff
merge). The WIP claim row is the branch's first commit (`6cb03b2`) and stays in
place until the work merges. Nothing is pushed.

## Plain statements first

- **`ask_connection_set` was not built.** Grounding confirmed what the brief
  says: there is no connection entity separate from a profile. `AskProfile`
  (`src/shared/ask-ai.ts`) carries `preset`, `baseUrl`, and `model` itself, and
  an API key lives in a separate secret store (`ask-keys.json`) written only
  through `app:ask-key`, never in a profile. Connection assignment is
  `ask_profiles_save` editing those three fields, and a second assignment tool
  would be a second writer for the same fields.
- **The URL gate shipped reuse-only, unconditionally.** It reads the saved
  profiles themselves as its universe, before the confirmation and again at
  dispatch. The per-token `allowNewWebhooks` allowance (P2-5) was **not**
  wired to it: the gate never consults the token record, and extending that
  allowance to Ask profiles remains Jay's separate decision. Nothing in this
  branch touches `allowNewWebhooks`.
- **`ask_test` was not built, and that is a recorded blocker, not an
  oversight.** The only Ask test entry the app has is
  `Runtime.askTest(id, question, personaId)` (`src/main/runtime-chat.ts:835`),
  reached from `app:ask-test` (`src/main/ipc/ask.ts:26`) and from the Ask
  page's own button, which is labelled **"Hear it"**. It calls
  `AskService.test()` → `offer({ platform: "test" })` → the ordinary answer
  pipeline: `succeed()` → `pump()` → `planOutput()` builds a speech plan for
  any profile whose `output` is `audio` or `both` (**the default is
  `audio`**), and the clips go out through `speakAsk` → `BuiltinQueue.offerRaw`
  → the overlay's speech queue. So the entry speaks on stream; only the chat
  copy is suppressed (its platform is `test`, and `planFallbackChat` returns
  `post: false`). The brief's stop condition ("if the entry you find does
  either, STOP and say so") therefore fires. Building a live tool over it would
  let any MCP token put the persona's voice on the stream after a dialog, which
  is exactly the power the batch excludes. The tool is absent from the catalog,
  the counts below exclude it, and it is named as not built in
  `docs/design/mcp-server.md`. If Jay wants it later it should be a deliberate
  decision with its own wording, or the app needs a silent test entry first.

## Files touched

| File | What changed |
|---|---|
| `src/shared/mcp-tools.ts` | Four read names, four guarded names, `ask_memory_read` in `AUDITED_READ_TOOL_NAMES`, read descriptions, and the redactors: `redactSpeechSettings` (88 fields, four path fields absent by type and construction), `redactCharacterVoices`, `redactAskProfiles` / `redactAskProfile` / `redactAskPersona`, `redactAskMemory`. New `McpSpeechSettings`, `McpCharacterVoices`, `McpAskProfileRow`, `McpAskPersonaRow`, `McpAskMemoryRow` types on the audit unions. |
| `src/shared/mcp-policy.ts` | Call types for the four writes; `GUARDED_CATEGORY` and `READ_CATEGORY` entries; `SPEECH_SETTABLE_FIELDS` (83 field rules), `SPEECH_UNSAVED_FIELDS`, `speechFieldLabel`, `speechFieldExcluded`; `planSpeechSettingsSet`; `planAskProfilesSave` with the persona/memory/URL field planners; `plannedVoiceId`; `planAskMemoryRead`; confirm sentences for the four tools. |
| `src/main/mcp-server.ts` | Four readers, `ask_memory_read`'s own argument-taking registration with a grant re-check, `speechPreflight`, `prepareSpeechSettings`, `prepareAskProfileSave` (merge + D3 gate), `askCallPreflight`, `askProfileExists`, `readAskProfileRows`, `askProfileRow`, `readAskMemory`, dispatch branches with create/edit locks, `priorState` / `resultingState` / `confirmDetail` / `publicResult`, `auditCall` blanking the two address values, and the `ask_memory_read` sensitive-read summary. |
| `src/main/assistant-desk.ts` | Five desk deps and their seam methods: `saveTtsSettings`, `askScreen`, `saveAskProfile`, `deleteAskProfile`, `clearAskMemory`. |
| `src/main/runtime.ts` | Wires those five to `Runtime.saveTtsSettings`, `askScreen`, `askSave`, `askDelete`, `askClearMemory` — the same entries the window's IPC handlers call. |
| `src/shared/mcp.ts` | `MCP_ACT_WARNING` (597 chars) and the speech / deletes category details. |
| `docs/design/mcp-server.md` | Catalog rows, the Speech grant row, the warning quote, audit rules, the two deliberate omissions, Decision 29. |
| `tests/mcp-speech-persona.test.ts` | New suite, 23 cases. |
| `tests/mcp-policy.test.ts` | 14 new planner cases, including the enumerating classification and the bounds-mirroring check. |
| `tests/mcp.test.ts`, `tests/mcp-audit.test.ts`, `tests/mcp-fuzz.test.ts`, `tests/assistant-desk.test.ts` | Counts, warning phrases, the audited-read list, the fuzz write-tool enumeration, and the desk harness. |
| `collab/WIP.md` | The claim row (first commit). |

## Decisions taken

**Desk entries used (the exact ones).**

| Tool | Entry | Same as |
|---|---|---|
| `speech_settings_read`, `character_voices_read` | `Runtime.ttsPanel()` (the desk's `tts()` read) | the Speech page's own panel |
| `speech_settings_set` | `Runtime.saveTtsSettings(patch)` | `app:tts-settings` |
| `ask_profiles_read`, and the merged row every Ask write starts from | `Runtime.askScreen()` | `app:ask-screen` |
| `ask_profiles_save` | `Runtime.askSave(profile)` with the full merged profile | `app:ask-save` |
| `ask_profiles_delete` | `Runtime.askDelete(id)` | `app:ask-delete` |
| `ask_memory_read` | `Runtime.askScreen()`'s per-profile `recall` | `app:ask-screen` (the Ask page's own read) |
| `ask_memory_clear` | `Runtime.askClearMemory(id)` | `app:ask-memory` with `clear` |

No new IPC channel, no service method, and no store shape change: every write
goes through an entry that already existed. `askScreen()` was already on the
desk (`Runtime.askScreen`), which is why the Ask surface needed no new read
seam.

**Where the reuse universe is read from.** `prepareAskProfileSave` reads
`desk.askProfiles()` (the Ask screen), takes every saved profile's `baseUrl`
and `webhookUrl`, trims them, and keeps the non-empty ones as a `Set`. That is
the whole universe: any saved profile, including the one being edited, so an
edit that leaves an address alone passes. Both checkpoints call the same
function, so the pre-dialog and dispatch checks cannot drift.

**The URL gate, precisely.** For each of `baseUrl` and `webhookUrl`:
an absent field is untouched; `""` clears it and is allowed (a removal, not an
introduction); a non-empty value that is not a full `http(s)://` address is a
plain planner refusal ("Enter … as a full web address … or leave it empty to
turn it off"); a full address that is not in the saved set refuses with
`MCP_ASK_NEW_URL` — "An Ask profile can only reuse a web address that is already
saved on a profile. Add it on the Ask page in Settings first, or leave the field
empty to turn it off. This assistant cannot introduce a new web address." The
refusal names no saved value and does not echo the refused one (the planner
never echoes it either). One extra rule the brief did not spell out: a
`baseUrl` with the **xAI** preset is refused ("The xAI preset uses the app's own
address. Choose the custom preset to set a base URL."), because
`normalizeProfile` silently overwrites `baseUrl` with the xAI endpoint when the
preset is xAI — refusing is better than pretending a custom address saved.

**Settable-field classification (`speech_settings_set`).** The app's surface is
`BuiltinTtsSettings` (92 fields), and the tool's list is a typed
`Record<Exclude<keyof BuiltinTtsSettings, PathField | UnsavedField>, Rule>`, so
the compiler refuses a missing field. Three disjoint groups, partition-tested:

- **Settable — 83 fields.** Everything else, including the card's full styling
  surface, the queue and cooldown numbers, the blocked words and users, the
  thank-you kinds, the spoken templates, the per-trigger platform switches, the
  character-voice engine block, and **`characterVoicePrecision`** (the #462
  field). Each number's bound mirrors `normalizeBuiltinTts`, and a test pins
  every bound by clamping one step past it through the normalizer.
- **Deliberately excluded, path fields — 4.** `piperBin`, `modelPath`,
  `cardImagePath` (the three the brief names) **plus `characterVoicesDir`**,
  which is also a filesystem location and would otherwise carry a path in both
  directions. Refused by name with "… is a file path, and this assistant never
  sets one. Set it on the Speech page.", and absent from the read.
- **Deliberately excluded, not saveable by the page — 5.**
  `alertMaxChars`, `maxAgeSec`, `maxPlaySec`, `broadcasterExempt`,
  `alertPerMinute`. `app:tts-settings`' own sanitizer drops them (the
  `NOT_CARRIED` list in `tests/overlay-speech-service.test.ts`), so the #455/
  #462 lesson applies: a tool that offered them would report success and save
  nothing. They refuse with "… is not a setting the Speech page can save, so
  this tool cannot change it." They are still *shown* by the read, because they
  are real stored settings.

No settings-allowlist entry was needed: every settable key already passes the
existing sanitizer (the #462 test proves it), and settings history records the
change automatically with `source` from the desk path.

**Voice selection.** `characterVoice` takes `""` (the plain voice) or an
already-normalized installed id; the planner refuses any shape
`normalizeCharacterVoiceId` would rewrite, including a path or a URL. The
server resolves the id against `savedVoices(await desk.tts())` — the panel's
character-voice list, the same list `tts_speak` uses — before the dialog and
again at dispatch, with `unknownVoiceMessage`'s clean answer, which names only
the user's own voices. A voice marked `missing` by the scanner is not installed
and is refused.

**Ask profile save shape.** `command`, `preset`, `model`, `baseUrl`,
`webhookUrl`, `memory` (`enabled`, `exchanges`, `facts`, `chars`), and
`personas` (patches; a patch with `id` edits a saved character and one without
adds a character). Create is `id`-less with a required `command`; the id is
`commandName(command)` and an id collision refuses ("An Ask profile already
uses that command. Pass its id to edit that profile instead."). An edit starts
from the saved row, so `disabled` fields, `platforms`, card placement, prices,
personas' `voiceModel`, and everything else survive. Persona text is scrubbed
and capped. A `voiceModel` key is refused (a path), and there is no key field
at all.

**Ask memory read shape.** `{ id, name, exchanges, facts }`. The app's own read
surface (`AskScreen.profiles[].recall`) publishes the fact lines and only a
*count* of stored exchanges; the exchange text lives in `ask-memory.json` and
is not on any read the app offers. Rather than add a new store accessor, the
read returns what the app already shows: the scrubbed facts and the exchange
count. That is disclosed in the read's description and in the design doc. If
Jay wants exchange text exposed later, that is a new app surface, not a tool
change.

**Confirm sentences** (all name no value that must not cross):

- `speech_settings_set` — the plain field names, at most four then "and N
  more": "Cursor wants to change the speech settings: the character voice, the
  character-voice engine." Values are deliberately not shown; the audit's
  before/after rows carry them.
- `ask_profiles_save` — the profile, create vs save, and the changed field
  names: "Cursor wants to save changes to Ask profile "ask": the base URL, the
  model." A URL is named as "the base URL", never by value.
- `ask_profiles_delete` — the profile and "This cannot be undone."
- `ask_memory_clear` — the profile and "The stored memory is erased."

**Audit.** `speech_settings_set` records the whole speech row before and after
(the same row the read shows), so no path can appear. `ask_profiles_save`
records the profile row before and after with both addresses as `baseUrlSet` /
`webhookUrlSet`, and its kept `args` blank the two address values (the P2-2
blanking pattern). `ask_profiles_delete` records the row before and
`after: null`. `ask_memory_clear` records the call and the id and nothing else:
no before, no after, no memory content. `ask_memory_read` is an audited read
with the summary "Read the stored Ask memory for Ask profile "ask" (2
exchanges, 2 facts)."

**Category copy.** `MCP_ACT_WARNING` names the new powers within the 600 cap
(597 characters, unchanged length). Existing phrases were folded — "create,
edit, delete" now governs "commands, timers, sounds, hooks, redeems", and "turn
actions on or off" became "on/off" — and the two new clauses are "change
speech/Ask settings" and "clear memory". Every power it named before is still
named; the test's phrase list was updated to the new wording rather than
dropped. The `speech` category detail (previously "Tools that change personas
and speech settings." because nothing had shipped) now reads "Change the speech
settings, edit the Ask characters and their profiles, or clear one profile's
stored memory.", and `deletes` gained "or an Ask profile".

## Tool counts

| Class | Before | After |
|---|---|---|
| Read | 20 | **24** (+`speech_settings_read`, `character_voices_read`, `ask_profiles_read`, `ask_memory_read`) |
| Local | 8 | 8 |
| Live | 21 | **21** (`ask_test` not built) |
| Guarded | 30 | **34** (+`speech_settings_set`, `ask_profiles_save`, `ask_memory_clear`, `ask_profiles_delete`) |

Guarded by category: Speech 3, Deletes 8. The Speech category was empty before
this batch. `ask_memory_read` is the second grant-gated read (after
`unban_requests_list`) and the third audited read. No new IPC channel (215,
unchanged).

## Tests

- New: 23 route-level cases in `tests/mcp-speech-persona.test.ts` and 14
  planner cases in `tests/mcp-policy.test.ts` — 37 added.
- Full suite on the final tree: **2,701 passed / 2,702**, 267 files. The one
  failure is the known pre-existing `tests/rvc-helper.test.ts` (this machine's
  python3 is 3.9). `tests/widget-registry.test.ts` (the waived macOS browser
  timeout) failed on an earlier run of the same tree and passed on this one,
  which is exactly its known intermittency. Both fail identically on
  `af9c708`.
- The required cases are all present: base-URL and webhook-URL refusal before
  the dialog *and* at dispatch (the saved set changes between the two calls),
  an already-saved address accepted, an edit swapping in a new one refused,
  clearing allowed, the refusal never containing a saved value; planted
  key-shaped material absent from every read, save, confirm sentence, and audit
  row; the enumerating speech-field classification, the precision round trip,
  the three (four) path fields absent from the read and refused as arguments,
  an unknown voice refused at both checkpoints and a known one resolved; create
  and partial-merge edit reaching the desk with the exact patch, persona text
  scrubbed and capped, delete reaching the desk, unknown ids refused at both
  checkpoints; the memory read's grant, its audit record, scrubbed facts, and
  the clear reaching the service.

## Gates (final tree, real numbers)

- `npm run typecheck` — clean (exit 0).
- `npm run typecheck:packages` — clean (exit 0).
- `npm run lint` — **0 errors, 135 warnings** (the standing baseline).
- `npm test` — 2,701 passed / 2,702 (see above).

## Surprises, and things the next agent should not undo

1. **The Ask test entry speaks.** The brief assumed it did not. It does, for
   the default audio output, because the editor's button is "Hear it". See the
   blocker section. Do not add `ask_test` over `Runtime.askTest` without a
   decision, and do not "fix" it by switching a profile's output to chat.
2. **`BuiltinTtsSettings` has a fourth path field**, `characterVoicesDir`. The
   brief named three. It is excluded from the read and refused as an argument,
   the same as the other three; the enumerating test treats it as a path.
3. **Five speech settings cannot be saved by the app's own page**
   (`alertMaxChars`, `maxAgeSec`, `maxPlaySec`, `broadcasterExempt`,
   `alertPerMinute`). They are deliberately not settable — offering them would
   reproduce #455/#462 — but they are still read.
4. **The memory read returns facts, not exchange text.** The app's read surface
   counts exchanges; their text is only in `ask-memory.json`. Disclosed; adding
   a new read accessor would be a new app surface.
5. **`MCP_ACT_WARNING` is at exactly 597 characters** after folding two lists
   together. The next batch that adds a power must compress again; the cap is
   in `tests/mcp.test.ts`.
6. **The xAI preset owns `baseUrl`.** `normalizeProfile` replaces a custom base
   URL with the xAI endpoint whenever the preset is xAI, so the tool refuses a
   base URL on that preset instead of silently discarding it.
7. `ask_profiles_delete` uses the app's own delete, which also clears that
   profile's saved key and webhook secret (and does **not** clear its memory —
   that stays until `ask_memory_clear`). That is the app's behaviour, recorded
   rather than changed.
