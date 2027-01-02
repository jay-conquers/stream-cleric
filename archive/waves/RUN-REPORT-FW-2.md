# RUN REPORT — FW-2: Confirmation fidelity (#613, #614, #609, #615, #625)

- **Model:** V4 Pro via OpenCode (ollama-cloud/deepseek-v4-pro)
- **Branch:** `fix/fw2-confirmation-fidelity`, cut from `9534076` (main tip after the FW-1 bookkeeping merge)
- **Session:** `ses_d56617da1ffeGcoEYfCrx3xC9H`
- **Base commit:** `9534076` (pristine export used for the fail-on-base evidence)

## The one design pattern, landed

Every confirmation sentence is now built from the **post-merge / post-plan result**, never from the request patch. A sentence that asserts an outcome the execution contradicts is a consent defect, and this batch fixed the sentence *or* the execution, whichever side was wrong per the findings.

---

## Files changed

- `src/shared/mcp-policy.ts` — the sentence builders and the `blockedWords` planner refusal.
- `src/shared/stream-edit.ts` — `draftFor` keeps tags when an edit omits them.
- `src/main/stream-info-service.ts` — `saveTwitch` keeps saved tags when a draft omits them (see judgment call 2).
- `src/main/mcp-server.ts` — the confirm-detail reads that supply the post-merge state, the live-token skip decision (#609), and the poll identity binding (#615).
- `tests/mcp-confirmation-fidelity.test.ts` — new regression suite (21 tests).
- `tests/mcp-policy.test.ts`, `tests/mcp-write.test.ts`, `tests/mcp-speech-persona.test.ts`, `tests/mcp-highlights-agent.test.ts`, `tests/mcp-highlights-suite.test.ts` — pinned-sentence expectations updated (each listed below).
- `collab/WIP.md` — the claim row.

---

## Per-finding summary

### #613.1 — `sendTargets` sentences named the request, not the merged state
`settings_set {slice:"sendTargets", value:{twitch:false}}` said "…go to: none" because the builder listed only platforms `true` *in this call*. The save is a partial merge (`mergeSendTargets`), so with YouTube saved on, messages still go to YouTube. The sentence now lists the destinations of the **merged** state. `confirmDetail` supplies the merged `sendTargets` (saved read through `redactSettings` → `mergeSendTargets` with the call value); the sentence falls back to the request patch only when no detail is supplied (pure unit call).

### #613.2 — `blocked_terms_set` switch clauses guessed the saved state
Three clauses (bot / speech / ask) each describe the **post-save** state of their switch, with an omitted switch keeping its saved value (`confirmDetail` supplies the saved switches from `redactBlockedTerms`). `{speech:false, ask:true}` now says "Speech reads them. Ask refuses…", an omitted `bot` follows the saved value, and `bot:false` says "The bot filter stays off." without claiming it was already off.

### #613.3 — stream_update tag wipe + raw category id
- **Plan fix (not just the sentence):** `draftFor` now returns `tags: own?.tags` (undefined) instead of `own?.tags ?? []`, so an edit omitting tags keeps the saved tags — the comment's documented intent. `saveTwitch` respects the undefined (see judgment call 2).
- **Category:** the sentence shows the category the way the app names it, where the desk resolves a name — grounded below (judgment call 1) — and the id otherwise.

### #614 — durable-effect saves now name the payload
- `actions_save`: webhook URL, method, body, and chat/tts text are named per step (`sound` and `alert` stay kind-named; alert titles are named).
- `command_save`: the reply text is named.
- `ask_profiles_save`: model, both URL destinations, and each persona's prompt / canned lines / blocked answer are named (long values digested).
- `event_alerts_save`: templates, the `enabled` flip, and the media set/clear are named (plus the other scalar fields).
- `speech_settings_set`: no more "and N more" — every changed field is named.
- `layouts_scene_map_set`: the bindings themselves (scene → layout name), not only their count.
- `unban_request_resolve`: the resolution text sent to the requester.
- `highlights_selection_save` / `highlights_proposal_submit` / `_revise` / `highlights_thumbnail_generate` / `highlights_review_start`: picks (resolved to `m:ss–m:ss` ranges) and title/thumbnail lines are named.
- **Exception honored:** `highlights_export` is unchanged (the bundle name is unknowable pre-export).

**Digest rule (applied everywhere):** short values verbatim; long values as a marked digest — opening excerpt plus total length, e.g. `… (120 chars)` — never silently truncated.

### #609 — confirmation skip reads the live token, not the arrival snapshot
`runWrite` decided the skip from `ctx.token` (captured when the request arrived). It now re-resolves via `ctx.refreshToken()` at the skip decision, which also refreshes the D2 `allowChatAsSelf` read at the same point — the D3 refresh discipline. A token whose `actWithoutAsking` was withdrawn while the call waited now gets the dialog.

### #615 — polls end/cancel bind the poll at arrival
The poll's identity is bound at arrival; dispatch re-checks it and refuses (naming what happened) when the current poll is not the bound one, rather than ending the wrong poll — the Highlights dispatch re-check shape.

### #625 — `speech_settings_set` refuses `blockedWords`
The planner refuses `blockedWords` with a pointer to `blocked_terms_set` (the shared blocked-word store is the only writer). Accept-and-strip became an honest refusal. No change to the store's writer discipline.

---

## Every pinned-sentence change, with its reason

All changes are traceable to a finding; none teach a sentence to announce bad behavior.

| Test file · test | Old expectation | New expectation | Reason |
|---|---|---|---|
| `mcp-policy.test.ts` "names the action and its step payloads" | `…with steps: chat, sound, alert, webhook, tts.` | `…with steps: chat "Thanks {user}", sound, alert "Thanks {user}", webhook PUT https://hooks.example/saved with body "{"user":"{user}"}", read aloud "Thanks {user}".` | #614 — name webhook/chat payload |
| `mcp-policy.test.ts` "names the command…" | `create bot command "hi".` | `create bot command "hi" that replies "Hello".` | #614 — name reply |
| `mcp-policy.test.ts` "names the alert kind" | `change the overlay alert for Follow.` | `change the overlay alert for Follow: turn it on.` | #614 — name enabled |
| `mcp-policy.test.ts` "plans every settable field" | blockedWords plans | skipped with a pointer comment | #625 — blockedWords refused |
| `mcp-policy.test.ts` "names the fields" | `…, and 1 more.` | `…, the card text color.` | #614 — no hidden fields |
| `mcp-policy.test.ts` "names the profile" | `the command, the preset, the model.` | `the command "ask2", the preset "custom", the model "grok-4".` | #614 — name model |
| `mcp-policy.test.ts` "names the profile" (edit) | `the base URL.` | `the base URL (turned off).` | #614 — name destination |
| `mcp-write.test.ts` "creates a rule after Allow" | `…with steps: chat, webhook, sound.` | `…with steps: chat "Thanks {user}", webhook POST https://hooks.example/saved, sound.` | #614 |
| `mcp-write.test.ts` "keeps a rule's own URL and file on edit" | `…with steps: webhook, sound.` | `…with steps: webhook POST https://hooks.example/saved, sound.` | #614 |
| `mcp-write.test.ts` "creates a bot command" | `create bot command "hi".` | `create bot command "hi" that replies "Hello there".` | #614 |
| `mcp-write.test.ts` "edits a command by name" | `save changes to bot command "hi".` | `save changes to bot command "hi" that replies "new reply".` | #614 |
| `mcp-write.test.ts` command audit "no reply"/"no body" | `not.toContain("Hello there")` / `not.toContain("new reply")` | assert the kept `args.response` is `""` (summary now names the reply, `old reply` still absent) | #614 — reply now named in the summary |
| `mcp-write.test.ts` "approves or denies a pending unban request" | `approve Allie's unban request. They will be able to chat again.` | `… again. The requester sees: "welcome back".` | #614 — name resolution text |
| `mcp-write.test.ts` "reads the saved alerts…" | `change the overlay alert for Follow.` | `change the overlay alert for Follow: template "Thanks {user}!", change the visual, change the sound.` | #614 — name template + media |
| `mcp-write.test.ts` "replaces the whole map" | `replace the overlay scene map with 2 scene bindings, and set "BRB"…` | `replace the overlay scene map: "Live" to "BRB", "BRB" to "Main", and set "BRB"…` | #614 — name bindings |
| `mcp-write.test.ts` "clears every binding" | `replace the overlay scene map with 0 scene bindings.` | `replace the overlay scene map.` | #614 — empty map has no bindings |
| `mcp-speech-persona.test.ts` "creates a profile…" | `the command, the preset, the model, the memory settings, the characters.` | `the command "ask2", the preset "custom", the model "grok-4", the memory settings, Morgan's prompt "Answer like a tired pirate.", Morgan's other settings.` | #614 |
| `mcp-speech-persona.test.ts` "edits a profile…" | `the model, the characters.` | `the model "grok-5", the character "Benson".` | #614 |
| `mcp-speech-persona.test.ts` "URL reuse gate" | `the base URL, the webhook URL.` | `the base URL https://ask.example.invalid/v1/chat/completions, the webhook URL https://hook.example.invalid/ask.` | #614 — name destinations |
| `mcp-highlights-suite.test.ts` "names the run and the worst case" | `…from the title lines.` | `…from the title lines "Reel" and "VOD".` | #614 — name thumbnail lines |
| `mcp-highlights-suite.test.ts` "names the picks replaced" | `…with 2 ordered clips.` | `…: "0:10–0:40", "0:50–1:20".` | #614 — name picks |
| `mcp-highlights-agent.test.ts` submit/revise/F4 (×3) | `submit 1 ordered clip…` / `replace the ordered clips…` | `submit the picks "1:50–2:20"…` / `replace the picks "0:10–0:40"…` | #614 — name picks |

---

## Fail-on-base evidence

The 21 regression tests in `tests/mcp-confirmation-fidelity.test.ts` were committed first, then run against a pristine export of `9534076` (the source fixes checked out to base, only the test file present): **19 of 21 fail** at the findings' own assertions. The two that pass on base are guards that are correct under both behaviors:

- the `sendTargets` all-off case (base already says "none" for an all-false patch — the bug is the *merged* case, not the all-off case);
- the #615 control ("ends the poll when it is still the one the dialog named") — base executes unconditionally, which happens to be correct when the poll did not change.

The 19 failures cover #613.1 (merged destinations), #613.2 (switch clauses), #613.3 (tag keep + category name), #614 (all payload-naming probes), #609 (dialog after opt-out withdrawal), #615 (poll B refused), and #625 (`blockedWords` refusal). On the fixed tree the whole file is 21/21.

## Gate results (PATH: `~/python3.12/bin`, `~/node-v22.14.0-darwin-arm64/bin` first)

- `npm run typecheck` — **clean** (no errors).
- `npm run typecheck:packages` — **clean** (no errors).
- `npm run lint` — **0 errors / 134 warnings** (identical to the base commit's 134; no new warnings).
- `npm test` — **284 test files, 3044 tests.** A clean run passed **3044/3044**; one subsequent full-suite run failed only `tests/rvc-runtime.test.ts` "surfaces received and total bytes from the runtime while downloading" (a 20s download-progress timeout), which passes **28/28 in isolation** — the pre-existing rvc-runtime load flake recorded in prior handoffs, in a file this batch does not touch. The waived `widget-registry` macOS browser flake did not trigger in any run.

## Judgment calls

1. **Category-name resolution (#613.3).** Grounding: the app names a category by its game *name*; the only read surface that maps an id to a name is `category_search` (`searchCategories`, whose own comment calls it "the id stream_update needs and the title to show"). There is no general id→name lookup in the read surface. The sentence therefore resolves each edit's `gameId` through `desk.searchCategories` and shows the name where a hit's id matches, the id otherwise. In production Twitch/Kick search is query-based, so resolution is best-effort; the fallback (the id) is unchanged from today. This follows the app's own category-name path and is honest about when a name is not resolvable pre-save.

2. **Tag preservation spans two files.** The brief names `planStreamEdits`/`draftFor` (`src/shared/stream-edit.ts`). But `draftFor` producing `undefined` is not enough: `saveTwitch` (`src/main/stream-info-service.ts`) did `tags: draft.tags ?? []`, which would still clear the tags. To actually honor "omission keeps the saved tags", `saveTwitch` now preserves the saved tags when a draft omits them (`draft.tags ?? this.deps.stream()?.tags ?? []`). This is a one-line change in a file adjacent to the brief's scope, and the UI path (which always supplies tags) is unchanged.

3. **Digest format.** Long payload values become `opening 80 chars + "…" + " (N chars)"`. The 80-char excerpt follows the policy module's existing `MCP_CHAT_SUMMARY` sentence-length convention, keeping the whole sentence readable in a confirmation dialog.

4. **blocked_terms_set fallback without a detail.** When `confirmSentence` is called with no `blockedTerms` detail (pure unit calls), an omitted switch defaults to "on" — the same assumption the pre-fix sentence made — so a sentence is never *less* specific than before. The write path always supplies the saved switches, so the real dialog is exact.

5. **sendTargets fallback without a detail.** With no `sendTargets` detail the sentence falls back to the request patch (the pre-fix behavior). The write path always supplies the merged state; the fallback only ever fires for a pure unit call.

6. **Highlights pick labels.** Picks are resolved to `m:ss–m:ss` ranges through the desk's shortlist (`readHighlightCandidates`), falling back to the raw candidate ids when the desk cannot resolve them. This is sentence-side only; no dispatch-time state gate was added (that is FW-3's batch).

7. **`highlights_review_start` is a content call.** Its optional reel/VOD title lines are named when present (it is one of the "highlights_* content calls" in the #614 citation list).

8. **`sound` and `alert` action steps stay kind-named** (the brief's payload bar for `actions_save` names the webhook and chat text specifically); the alert step's *title* is named, but its media path and the sound path are not (they are local files, matching the audit's own blanking discipline).

## Not done (per the brief)

- No push, no PR, no `collab/HANDOFF.md` edit.
- `highlights_export` sentence unchanged (destination is unknowable pre-export).
- No tool class, grant category, confirmation-requirement, Settings-slice, or MCP self-administration change.
- The #613.3 tag plan fix is the model: the execution was fixed, not the sentence.
