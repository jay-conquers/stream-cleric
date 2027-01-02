# RUN-REPORT — Phase 3 batch P3-7: phase closeout (#584)

- **Branch:** `feat/584-phase3-closeout`, cut from `05caae4` (P3-3 / PR #595 merged).
- **Model:** DeepSeek V4.1 Flash (`ollama-cloud/deepseek-v4.1-flash`) via OpenCode.
- **Session:** `ses_d57ef5f30ffe4DHbKmhnB0BuSu`.
- **Date:** 2026-12-24.
- **Scope:** the Phase 3 closeout per `BRIEF-P3-7.md`: a duty sweep over the Phase 3 MCP surface with evidence per cell, the disclosed P3-4 deviation verified as-is, the final `MCP_ACT_WARNING` power-by-power re-read, the README/design-doc refresh, and the `collab/WIP.md` Phase 3 rows resolved. Small fixes only; no feature was built.

This batch found **one code gap** (a power dropped from `MCP_ACT_WARNING` by the P3-3 compression) and **one stale in-repo design-doc area** (the Phase 3 tools were absent from its Live/Guarded tables). Both are fixed with a proving test or a pointed doc edit. Everything else in the Phase 3 surface met its duty as shipped, cited below.

---

## 1. Duty sweep — tool × duty → evidence or fix

The Phase 3 additions/changes are `highlights_export` (P3-2), `bot_command_invoke` (P3-3), agent-backed Ask (P3-4), and the redeem cooldown/prompt fields (P3-5). Each row below cites the proving test or the code that enforces the duty.

### `highlights_export` (P3-2, guarded / Highlights)

| Duty | Evidence / fix |
|---|---|
| Planner allowlist; run id only, no path in | `src/shared/mcp-policy.ts:1553` (`planHighlightsRunTool`, strict keys, `safeId` shape check) and the test `tests/mcp-highlights-export.test.ts:246` ("refuses a path-shaped run id and any extra argument": path id, `../outside`, URL id, and an `exportFolder` or `extra` argument all refuse at the planner). |
| Destination from the #451 setting only; no path in or out | Preflight reads `settings.highlights.exportFolder` and refuses when empty: `src/main/mcp-server.ts:2013-2026`; the service re-reads it at dispatch: `src/main/highlights/service.ts:744-768`. Tests: `tests/mcp-highlights-export.test.ts:222` (unescaped destination named only as a setting), `:234` (destination gone at dispatch), `:266` (a path-shaped bundle name is dropped from the result and the audit). |
| Post-approval state only (`rendered`), re-checked at dispatch | `src/main/mcp-server.ts:2018-2020` (preflight) and `:3987-3988` (dispatch calls `desk.exportHighlightRun`, whose service re-checks at `service.ts:748-754`). Tests: `tests/mcp-highlights-export.test.ts:195` (draft / in-review / approved refuse before any dialog) and `:207` (a run that leaves `rendered` during the dialog refuses at dispatch). |
| Audit before / after | Before row is the review state with `bundleName: null`: `src/main/mcp-server.ts:2609-2612` → `highlightsExportAudit` `src/shared/mcp-tools.ts:2823`; after row adds the sanitized name: `src/main/mcp-server.ts:3467-3473`. Test `tests/mcp-highlights-export.test.ts:187-192` pins both rows and the no-path invariant. |
| Confirm sentence names what will be written and where (basename only) | `src/shared/mcp-policy.ts:1406-1409` names the run by its human label and the fact of export. Test `tests/mcp-highlights-export.test.ts:180-185` pins the run label (`stream.mp4`) and "export the bundle", and asserts no path, no destination, and no publish. **Judgment recorded below** on the "where" wording. |
| Rate bucket = guarded | Enumerating test `tests/mcp-policy.test.ts:575-584` (every catalog tool maps to its own class's bucket; the Ask tools map to none). `highlights_export` is guarded in the catalog (`src/shared/mcp-tools.ts:184`). |

**Judgment — the `highlights_export` confirm sentence.** BRIEF-P3-2 (lines 22-24 and 51-53) required the sentence to name the run by its human label and the fact of export, and **not** to imply a destination or a publish; the build and its test follow that. BRIEF-P3-7 phrases the duty as "names what will be written and where (basename only)". The shipped sentence names what (the bundle, for the run named by its basename) and names no path; the exact bundle folder name is not known until export because the service appends a collision suffix (`src/main/highlights/export.ts:99`, `uniqueBundleName`). Reporting a pre-export bundle name could therefore be false. This is recorded, not changed: changing it would break P3-2's stated "must not imply a destination" rule, and it is not a token power left unnamed. No small fix is warranted.

### `bot_command_invoke` (P3-3, live)

| Duty | Evidence / fix |
|---|---|
| Strict allowlist; exactly platform, command, optional args | `src/shared/mcp-policy.ts:1889-1895`; test `tests/mcp-command-invoke.test.ts:160` (every extra key, including `by`, `token`, `url`, `path`, `level`, refuses). |
| Full URL/path check | `src/shared/mcp-policy.ts:1899`, `1908` (command and argument); test `tests/mcp-command-invoke.test.ts:174` (URLs and paths anywhere, including in a sentence, refuse; a bare `24/7` word is allowed). |
| Control characters refused, not stripped | `src/shared/mcp-policy.ts:1862-1868`, `1896`, `1906`; test `tests/mcp-command-invoke.test.ts:167` (newline, CR, tab, NUL, DEL, C1, U+2028/2029 all refuse). |
| Folded names refused | `src/shared/mcp-policy.ts:1900-1902`; test `tests/mcp-command-invoke.test.ts:192` (`time-out`, `shout out`, `so!`, `hello.world`, etc.). The bot re-checks the same rule for a direct caller (`packages/bot/src/engine.ts`, exercised by `tests/bot-command-invoke.test.ts`). |
| Confirm sentence names command, argument, and posting account | `src/shared/mcp-policy.ts:1214-1230`; tests `tests/mcp-command-invoke.test.ts:216` (command, platform, argument, conditional promise), `:225` (channel account named), `:231` (no argument / unknown account). Account detail is read from the bot snapshot: `src/main/mcp-server.ts:2331-2335`. |
| Audit before `null`, after the outcome (never `sent`) | Before: `src/main/mcp-server.ts:2494-2498` (explicit `null`). After: `:3362-3363` → `botInvokeAudit` `:3569-3581`, which never copies `sent`. Test `tests/mcp-command-invoke.test.ts:345-379` pins all outcomes and asserts the reply text is absent from the audit. |
| Engine error is the failure record, with no `after` | `src/main/mcp-server.ts:3757-3774` (throws `engine-error: …`); test `tests/mcp-command-invoke.test.ts:390-408` (error result, `before: null`, no `after` key). |
| Live rate bucket | Test `tests/mcp-command-invoke.test.ts:433-438` (8 calls pass, the 9th is 429). |
| The seven outcomes each reachable and reported | `BOT_INVOKE_OUTCOMES` `src/shared/bot-invoke.ts:13-21`; MCP mapping test `tests/mcp-command-invoke.test.ts:345-379` covers `fired`, `on-cooldown`, `permission-refused`, `filter-refused`, `unknown-command`, `disabled-command`, and `engine-error`. Engine-level reachability: `tests/bot-command-invoke.test.ts:273` (fired), `:352`/`:366`/`:377` (cooldowns), `:412` (permission), `:587` (filter), `:323` (unknown and disabled), `:724`/`:739` (engine errors). |

### Agent-backed Ask (P3-4) — the Ask-session tools and the board surface

| Duty | Evidence / fix |
|---|---|
| The 60-second lapse is a fixed constant, not profile-driven | `ASK_AGENT_LAPSE_MS = 60_000` at `src/shared/ask-ai.ts:77`; the offer waits exactly that at `src/main/ask-service.ts:804` (`seam.wait(pending.id, ASK_AGENT_LAPSE_MS)`), and the lapse outcome fixes retries to zero (`ask-service.ts:84-90`). Tests `tests/ask-agent-lapse.test.ts:426` ("keeps the clock at sixty seconds whatever the profile's own timeout and retries say") and `:237` (the lapse line names the constant). |
| Late replies are discarded and never played | The lapse closes the question before anything else runs (`src/main/ask-service.ts:820-828`); a late reply is refused by the board (`ASK_AGENT_LAPSED_MESSAGE`) and reported to `noteLateReply` (`ask-service.ts:837-848`). Tests `tests/ask-agent-lapse.test.ts:318` (same-millisecond loss), `:337` (30 s late: nothing spoken or posted; `late-reply` log line), `:401` (no session). |
| Agent answers carry no special trust — same scrubbing as a direct answer | The agent path calls the one shared intake normalizer: `src/main/ask-service.ts:816` → `normalizeExternalAnswer` `src/shared/ask-ai.ts:928-930`, the same function the direct provider answer uses at `ask-ai.ts:944`. That normalizer enforces the word limit, the public-text scrub, and the 2,000-char cap; its scrub is pinned by `tests/ask-ai.test.ts:557-560` (a URL in an answer is removed; over-long text is capped). |
| `ask_test` parity for an agent-backed profile | `ask_test` reaches `AskService.testText`, which takes the same agent offer/lapse; tests `tests/ask-agent-lapse.test.ts:517` (offer plus text-only reply), `:542` (lapse returns the lapse line, nothing spoken, same clock), `:745` (through the assistant server: `ask_test` offers and returns the reply as text), `:764` (a lapsed test refuses a later `ask_reply` and records it). |
| Ask-session tools (`ask_pending`, `ask_reply`) unchanged in kind | `ASK_TOOL_NAMES` `src/shared/mcp-tools.ts:202`; the board offer still names no token (`tests/ask-agent-lapse.test.ts:159`); `ask_reply` audit in `src/main/mcp-server.ts:874-905`; route tests `tests/mcp-ask.test.ts:213-280`. |
| The answerer choice stays in Settings (no tool sets it) | `tests/ask-agent-lapse.test.ts:827-828` ("keeps the choice in Settings: no assistant tool sets an answerer, in either direction"); the `ask_profiles_save` field list is unchanged. |
| The latency warning is at the point of choosing | `ASK_AGENT_LATENCY_NOTE` `src/shared/ask-desk.ts:19`, rendered when the agent answerer is selected: `src/renderer/components/VoiceProviderPanel.tsx:196-201`; test `tests/ask-page.test.ts:676` (the note appears only for the agent choice and the direct connection stays the default). |

### Redeem authoring (P3-5) — cooldown/prompt on `redeem_create` / `redeem_update`

| Duty | Evidence / fix |
|---|---|
| Planner validation: bounds, the cooldown pair rule, prompt-clear refusal | Prompt: `src/shared/mcp-policy.ts:2095-2106` (`REDEEM_PROMPT_MAX`, URL/path refusal, scrub). Cooldown: `:2108-2114` (`0..REDEEM_COOLDOWN_MAX`, whole seconds). Create/update plans: `:2122-2145`, `:2154-2190`; an empty prompt on update refuses with `REDEEM_PROMPT_CLEAR_REFUSAL` at `:2180`. Tests `tests/mcp-policy.test.ts:1318-1378` (fields planned, empty prompt refused on update, bounds refused, pair value carried) and `tests/redeem-authoring.test.ts:125-136` (the Helix client refuses an empty prompt and a bad prompt/cooldown before sending). |
| Audit before / after covers the new fields | `redactRedeems` carries `prompt` and `cooldownSec` on both sides: `src/shared/mcp-tools.ts:1241-1263`; before rows `src/main/mcp-server.ts:2501-2505`, after rows `:3364-3369`. Tests `tests/mcp-write.test.ts:1802-1804` (update before/after include `prompt` and `cooldownSec`), `:1737` (create after includes both), and `:1946-1977` (a prompt update and a cooldown-off update name and audit both). |
| Confirm sentence still accurate | `src/shared/mcp-policy.ts:1123-1142` names the prompt and the cooldown (and says "cooldown off" for 0). Tests `tests/mcp-policy.test.ts:1371` and `:1378`, `tests/mcp-write.test.ts:1931` and `:1959`/`:1977`. |
| The platform pair rule is mirrored, not hidden | Helix client sends `is_global_cooldown_enabled` + `global_cooldown_seconds` together; `tests/redeem-authoring.test.ts:68-125` (create/update pair and the empty-prompt refusal). |

---

## 2. The disclosed P3-4 deviation — verified as-is, not changed

**Recorded deviation:** #581 said the late-reply discard would be written to Ask history; the build writes it to the **Ask log** and the **assistant audit**, because Ask-history rows are completed-question records and the lapse itself is the history row (outcome `timeout`).

The code is exactly that:

- On lapse, the question is closed and the failure is settled through the ordinary history writer with `AGENT_LAPSE_OUTCOME` → history outcome `timeout`: `src/main/ask-service.ts:84-90`, `820-828`, and `:993-1000` (a timeout is its own history outcome).
- A reply after the lapse is refused by the board; `noteLateReply` writes the Ask log's `late-reply` line with the reply text and its latency: `src/main/ask-service.ts:837-848`.
- The refused `ask_reply` is recorded in the assistant audit by the ordinary reply recorder: `src/main/mcp-server.ts:874-893`.

Proving tests:

- `tests/ask-agent-lapse.test.ts:337-399` — after 30 s late, nothing plays or posts; the history has exactly one row, the lapse's `timeout` with no `answer`; the Ask log's second line is `{ result: "late-reply", answer, latencyMs }`; the history gains no answer row.
- `tests/ask-agent-lapse.test.ts:764-800` — through the assistant server, a late `ask_reply` is refused with `ASK_AGENT_LAPSED_MESSAGE` and the `ask_reply` audit row is `result: "error"` with the reply in `args`; nothing is spoken or posted; the history row is `timeout`.

Jay has not asked to change this. It is verified and left exactly as shipped.

---

## 3. Final `MCP_ACT_WARNING` re-read — power by power

**Verdict: one power had been dropped by the P3-3 compression and is now restored.** The string is **599 / 600 characters** (unchanged length). The changed text is in `src/shared/mcp.ts:10-11`; the proving phrase list and the per-change comments are in `tests/mcp.test.ts:302-362`.

### What was found

P3-3 added `run bot commands with any argument` and folded the save lists, but in doing so it dropped **`sounds`** from the create/edit list. The P2-12 text named `create/edit/delete/toggle actions/commands/timers/sounds/hooks/redeems`; the P3-3 text became `run/toggle/create/edit/delete actions/commands/timers/hooks/redeems`. Overlay timers and bot timers were still named ("timers" appears twice), but **sound-timer create/edit (`sound_timers_save`) was no longer named** — exactly the "dropped in an earlier compression" case the brief asks the re-read to catch. `sound_timers_delete` was still covered by the global "delete".

**Fix:** restore `/sounds` and remove the connective `change` before the overlay list (it named no power) to stay at 599 characters. The new string:

> Post/pin, speak as you, run bot commands with any argument, overlays/widgets/goals/timers, ban/timeout/delete, unban decisions, toggle Shield, poll controls, webhooks (opt-in), run/toggle/create/edit/delete actions/commands/timers/sounds/hooks/redeems, edit/test alerts, test redeems/hooks/clips/Ask, edit stream, settings/Ask profiles/blocklist/volumes, clear memory, answer Ask, highlights: start/stop/retry/discard/review/approve/reject/render/export, save/draft/submit/revise picks/titles, make/choose thumbnails, no confirmation. Leave this off unless you trust this assistant with the channel.

### Power-by-power against the final catalog (119 tools; 29 live + 46 guarded are the powers this warning governs)

| Power (catalog tool) | Named by |
|---|---|
| `chat_send` | "Post" |
| `chat_pin` / `chat_unpin` | "pin" (the pin control, both directions, as P2-12 recorded it) |
| `chat_send_self` | "Post"/"speak as you" (posting and speaking as the streamer) |
| `tts_speak` | "speak as you" |
| `layout_show` | "overlays" |
| `redeem_test` | "test redeems" |
| `redeem_set_enabled` | "toggle … redeems" |
| `action_trigger` | "run … actions" |
| `polls_start/end/cancel/rerun/announce/graph_show` | "poll controls" |
| `polls_graph_style` | "poll controls" |
| `actions_set_enabled` | "toggle … actions" |
| `hook_test` | "test … hooks" |
| `event_alerts_test` | "edit/test alerts" |
| `shoutout_clips_test` | "test … clips" |
| `widget_button` | "widgets" |
| `overlay_goal_reset` | "goals" |
| `overlay_timer_set` | "timers" (the overlay timers) |
| `ask_test` | "test … Ask" |
| `highlights_run_start/cancel/retry` | "start/stop/retry" |
| `highlights_review_start/render` | "review … render" |
| `highlights_thumbnail_generate` | "make … thumbnails" |
| `bot_command_invoke` | "run bot commands with any argument" |
| `moderate_delete/timeout/ban` | "ban/timeout/delete" |
| `moderate_unban`, `unban_request_resolve` | "ban" / "unban decisions" |
| `shield_set` | "toggle Shield" |
| `stream_update` | "edit stream" |
| `redeem_create/update/delete` | "create/edit/delete … redeems" |
| `command_save/delete/set_enabled` | "run/toggle/create/edit/delete … commands" |
| `timer_save/delete/set_enabled` | "run/toggle/create/edit/delete … timers" |
| `actions_save/delete` | "run/toggle/create/edit/delete … actions" |
| `hook_delete` | "delete … hooks" |
| `sound_timers_save/delete` | "create/edit/delete … sounds" (restored) |
| `layouts_scene_map_set/create/duplicate/rename/delete` | "overlays" |
| `event_alerts_save` | "edit … alerts" |
| `volumes_set` | "volumes" |
| `settings_set` | "settings" |
| `blocked_terms_set` | "blocklist" |
| `speech_settings_set` | "settings" |
| `ask_profiles_save/delete` | "Ask profiles" |
| `ask_memory_clear` | "clear memory" |
| `highlights_selection_save` | "save … picks" |
| `highlights_propose_selection/titles_draft` | "draft … picks/titles" |
| `highlights_proposal_submit/revise` | "submit/revise picks/titles" |
| `highlights_review_approve/reject` | "approve/reject" |
| `highlights_thumbnail_choose` | "choose thumbnails" |
| `highlights_export` | "export" |
| `highlights_run_discard` | "discard" |
| `ask_pending` / `ask_reply` (Ask-session tools, not token powers) | "answer Ask" names answering; the Ask tools are the grant-gated reply surface |

No power named is outside the catalog. The four classes' read/local tools need no dialog and are deliberately not named.

### The two powers the plan flags as changing the worst case

- **The invoke power:** explicitly named — "run bot commands with any argument". The "with any argument" is the security point: any argument the planner's screens admit can reach the bot engine. It is named as it must be.
- **Agent-backed Ask:** **the warning need not, and does not, name it.** Agent-backed Ask is a **Settings-side answerer choice** ("My agent answers"), not a token power. A token with the Ask grant can already answer Ask questions ("answer Ask" and "test … Ask" are named); the agent answerer changes *who* the streamer has chosen to answer a viewer's `!ask`, not what a token can do. There is no new grant, tool, bucket, or dialog reachable through it (`tests/ask-agent-lapse.test.ts:827-828` pins that no assistant tool sets the answerer). The worst case it adds — a ~30-second latency and a 60-second lapse — is a UX/behaviour warning, carried where the choice is made (`ASK_AGENT_LATENCY_NOTE` in the Settings picker), not a hidden channel power. Naming it in the act-warning would misstate the token model.

### 600-character discipline

599 characters, one paragraph, no legal language, and the fixed closing sentence intact; pinned by `tests/mcp.test.ts:359-362`. The phrase list was updated with a comment for each change (the P3-3 style), including the restored "sounds" and the dropped connective "change".

---

## 4. Docs changes

### README — Assistants (verified, not rewritten)

The P3-3 README refresh already covers the Phase 3 surface honestly; the sweep verified each required element rather than blindly rewriting:

- **`bot_command_invoke`:** README line 208 describes the platform, command, optional argument, the viewer-permission limit, the excluded moderation commands, the posting account (including the channel's own), the check-only filters, the argument refusals, and the seven outcomes. Verified against the code and tests above; no change needed.
- **Agent-backed Ask, honestly:** README line 216 states the direct model connection "stays the recommendation: it is the quickest answer and needs no assistant" (D10), then describes choosing **My agent answers**, the ~30-second latency warning "at that choice", the 60-second lapse, the late reply being refused and appearing under Recent assistant actions, the lapse in `ask-history.json`, the no-session case, and `ask_test` parity. This matches the code and the P3-4 deviation exactly.
- **Catalog counts:** README line 212 says "36 read, 8 local, 29 live, and 46 guarded tools, plus the two Ask-session tools and 12 resources" — exact.
- **No "full control" language:** a repo-wide search for full/complete/total control and "control of your stream/account" returns nothing (D1 holds).

### In-repo design doc — updated where the sweep proved it stale

`docs/design/mcp-server.md` was stale in two ways, both fixed:

1. Its Live and Guarded tool tables, which are the doc's current tool reference, **did not list the two Phase 3 tools**. Added `bot_command_invoke` to the Live table (line 231) and `highlights_export` to the Guarded/Highlights table (line 284), with their arguments, state checks, confirm/audit behaviour, and bucket.
2. The catalog-count paragraph still read "After P2-11 … 117 … 28 Live, 45 Guarded". It now records the P2-11 figure as history and adds the **Phase 3 final counts: 36 Read / 8 Local / 29 Live / 46 Guarded = 119, plus the two Ask-session tools; 12 resources; IPC 217** (line 119-121). The warning-history paragraph (line 397) now records P3-2's export naming, P3-3's invoke naming, the P3-7 recovery of "sounds", and the invoke/agent-Ask judgment.

The historical Decision rows (Decision 32/33/34) were left as the records of their batches; the current-state section carries the Phase 3 counts.

---

## 5. Bookkeeping closeout

`collab/WIP.md`: the Phase 3 rows are resolved.

- The GLM `feat/580-bot-command-invoke` row was stale — PR #595 merged as `05caae4`. Removed.
- The P3-7 closeout claim row (`feat/584-phase3-closeout`) was removed on completion, leaving the two unrelated `qa/fix-463…` / `qa/fix-464b…` rows. The story is in this run report and, after merge, in the coordinator's `HANDOFF.md` entry.

`collab/HANDOFF.md` was **not** edited, per the brief.

---

## 6. Gates

Run on the final tree:

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — **0 errors / 134 warnings** (at the brief's ≤134 baseline).
- `npm test` — **2,990 passed / 2,990** (279 files) on the final re-run.
  - The first full run was **2,989 / 2,990**, with the only failure the named **`tests/rvc-runtime.test.ts` download-progress timeout** (20,024 ms against the 20,000 ms limit). It passes **28 / 28 in isolation** on the same tree (`npx vitest run tests/rvc-runtime.test.ts`), and the re-run passed the full suite. It is named here as the brief requires.
  - The waived `tests/widget-registry.test.ts` flake did **not** appear in either run.
- Targeted sweep suites (final run): `mcp-highlights-export`, `mcp-command-invoke`, `ask-agent-lapse`, `redeem-authoring`, `mcp-write`, `mcp-policy`, `ask-page`, `mcp-service`, `mcp-ask` — **317 / 317**.

No test was skipped or weakened. The only test edit is the `MCP_ACT_WARNING` phrase list (`tests/mcp.test.ts`), which gained the restored "sounds" phrase and replaced "change overlays" with "overlays", with comments explaining each change.

---

## 7. Fixes made (summary)

| Area | Fix | Proving test |
|---|---|---|
| `MCP_ACT_WARNING` | Restored the dropped sound-timer create/edit power (`sounds`); dropped the non-power connective `change` to stay at 599/600. | `tests/mcp.test.ts:302-362` (phrase list + length + plain register) |
| `docs/design/mcp-server.md` | Added the missing `bot_command_invoke` and `highlights_export` table rows; recorded the Phase 3 counts (119 / 12 resources / IPC 217) and the P3-7 warning re-read. | Doc-only; cross-checked against `tests/mcp.test.ts:365-372` and `tests/window-ipc.test.ts:290` |
| All other sweep cells | **None needed** — the shipped code and tests already meet the duty; citations above. | — |

No gap was large enough to require stopping. The `highlights_export` confirm-sentence "where" wording is a recorded judgment (§1), not a build.

---

## 8. Commits on this branch

1. `chore(wip): claim feat/584-phase3-closeout for #584 Phase 3 closeout (Flash)` — the WIP claim, first commit.
2. `fix(mcp): P3-7 warning re-read restores the sound-timer power; design doc lists Phase 3 tools (#584)` — the warning fix, test, and design-doc refresh.
3. A final bookkeeping commit carrying `collab/WIP.md` and this run report.

Not pushed; no PR opened; `collab/HANDOFF.md` untouched.
