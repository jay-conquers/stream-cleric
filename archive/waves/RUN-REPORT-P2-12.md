# Run report — P2-12 (#540): Phase 2 closeout, the full-catalog duty sweep

- **Branch:** `feat/540-phase2-closeout`, cut from `main` at `2de7344` (the P2-11 bookkeeping tip).
- **Runner:** one OpenCode run under the wrapper, model `ollama-cloud/deepseek-v4.1-flash`; session `ses_d5982d565ffeOH42WKoc8jY2mL`.
- **Commits:** claim `6d7ceaa`, fixes/tests `956c1fc` + `ae88e68` + `8eb7c6f`, docs `bdf4359`, this report.
- **Not pushed. No PR opened.** The coordinator reviews, pushes, and opens the PR with "Closes #540".
- **Verdict:** the sweep found one audit duty that was not met (`highlights_titles_draft`), a read tool and several hostile fixtures that were claimed but not exercised, four audit rows and several confirm sentences that were implemented but not pinned, and a warning sentence whose compressed lists only implied several powers. All were closed without changing any tool's behavior, class, grant category, or confirmation plumbing. No stop-condition finding was raised.

## 1. Scope

Phase 2 grew the catalog from Phase 1's 14 read / 7 local / 11 live / 10 guarded (42) to **36 read / 8 local / 28 live / 45 guarded (117)**, plus the two Ask-session tools and 12 resources. The difference is **75 new tools** — 22 read, 1 local, 17 live, 35 guarded — plus the `highlights_pending` resource.

P2-1 added no tool. Its duty work is included in §2: `events_recent`'s field-by-field rebuild and the `/api/chat/recent` token bucket.

Every Phase 2 tool was checked against the four adversarial-pass duties, with evidence:

1. **R — redactor + hostile fixture.** Every read and every result is rebuilt field by field, and a test drives hostile values (secret-shaped strings, absolute paths, URLs, oversized text) through the fields the underlying store can carry and asserts none survive at any depth.
2. **C — worst-case confirm sentence.** Every confirmed tool's sentence names its target and consequence at the worst case the tool allows. Pins and unpins never confirm by design, so they have no sentence.
3. **A — audit before/after.** Every guarded write records the state it changes before and after, or the batch's recorded exception.
4. **B — rate bucket.** Every tool maps to the bucket its class implies; the class-versus-cost judgment is walked below.

A citation is a test file and the specific test (or the fix commit). Where a duty does not apply by class — a read never confirms or is not audited, a live fire-and-forget tool has no state row — the table says so and cites the class or the recorded exception.

## 2. The sweep table

| Family (batch) | R — redactor + hostile fixture | C — worst-case confirm sentence | A — audit before/after | B — rate bucket |
|---|---|---|---|---|
| **P2-1 — no new tool** (`events_recent` rebuild, `/api/chat/recent` bucket) | `tests/mcp.test.ts` "rebuilds a stream-event frame and drops every unnamed key and payload" and "drops a url from a title, a webhook url, speech text, and bot secrets"; `tests/mcp-chat-recent-route.test.ts` "redactChat deleted lines". | n/a — read and route, no dialog. | `events_recent` is an audited read (`tests/mcp-audit.test.ts` "records the two sensitive reads…"); `/api/chat/recent` is the same read over HTTP. | `tests/mcp-chat-recent-route.test.ts` "GET /api/chat/recent rate bucket"; read bucket by class. |
| **P2-2 actions** — `actions_save`, `actions_set_enabled`, `actions_panic`, `actions_delete` | `tests/mcp.test.ts` "drops a url from a title, a webhook url, speech text, and bot secrets" now plants a hostile rule name (URL and path) and asserts neither survives; `tests/mcp-write.test.ts` "creates a rule after Allow, reusing a saved hook and a saved file, and audits kinds only" asserts the serialized audit has no URL or path. | `tests/mcp-policy.test.ts` "names the action and its step kinds, and says a delete cannot be undone"; `tests/mcp-write.test.ts` exact create sentence. Delete says "This cannot be undone." | `tests/mcp-write.test.ts` "creates a rule…" (before null, after kinds), "keeps a rule's own URL and file on edit, and audits the kinds on both sides", "deletes a rule… before row, after null". `actions_set_enabled` and `actions_panic` are fire-and-forget (call-only row). | `tests/mcp-policy.test.ts` "files the tools in their classes and categories…" asserts guarded/live/local; the new enumerating test in §3. |
| **P2-3 bot config** — `command_save`, `command_set_enabled`, `timer_save`, `timer_set_enabled`, `hooks_list`, `hook_test`, `hook_delete`, `bot_link_read` | `tests/mcp-write.test.ts` "lists saved hooks without their address or secret…" now plants a hostile hook name and keywords (URL, path, oversized) and asserts none survive; "reads the bot link as booleans…"; "creates a bot command… audits no reply"; "creates a timer… audits the timer row". | `tests/mcp-policy.test.ts` "names the command, timer, and hook, and says create versus save changes"; `tests/mcp-write.test.ts` exact `hook_test` and `hook_delete` sentences. | `tests/mcp-write.test.ts` command create/edit/toggle, timer create/edit/toggle, and `hook_delete` (before row, after null). | `tests/mcp-policy.test.ts` "files the bot config tools by class and category…" asserts each bucket; new enumerating test. |
| **P2-4 redeems** — `redeem_create`, `redeem_update`, `redeem_set_enabled` | `tests/mcp-policy.test.ts` "plans a create with a scrubbed title…" and "refuses a URL or a path in a redeem title"; `tests/mcp-write.test.ts` "scrubs a hostile title on the created row before it reaches the result or the audit" (URL and path planted on the desk row). | `tests/mcp-policy.test.ts` "names the title and cost when creating, the fields when updating, and the state on a toggle"; `tests/mcp-write.test.ts` exact create/update/toggle sentences. | `tests/mcp-write.test.ts` "creates a redeem after Allow…" (before null, after row), "applies only the patch fields provided and audits the redeem row on both sides", "turns a redeem off… before/after". | `tests/mcp-policy.test.ts` "files the redeem tools by class and category…" asserts guarded/live; new enumerating test. |
| **P2-5 chat remainder** — `chat_send_self`, `unban_requests_list`, `unban_request_resolve`, `chat_pin`, `chat_unpin` | `tests/mcp-write.test.ts` "lists the unban queue only under the moderation grant, oldest first, scrubbed, and with no user ids" plants a URL, an email, and a path; `chat_send_self` and the pins return ids/flags only. | `tests/mcp-write.test.ts` exact `chat_send_self` identity sentence and the approve/deny unban sentences; `tests/mcp-policy.test.ts` "never confirms a pin or an unpin…" records the no-dialog design. | `tests/mcp-write.test.ts` "approves or denies a pending unban request…" (before row, after null). `chat_send_self` is fire-and-forget (no saved state, call-only row); pins are live and always unconfirmed. | `tests/mcp-policy.test.ts` "skips only the chat_send_self confirmation… keeps its class and bucket" and "never confirms a pin or an unpin, and keeps both in the live class and bucket"; new enumerating test. |
| **P2-6 sound, alert, volume** — `sound_timers_save`, `sound_timers_delete`, `event_alerts_read`, `event_alerts_save`, `event_alerts_test`, `volumes_set`, `shoutout_clips_test` | `tests/mcp-write.test.ts` "derives stable media ids and keeps every path and URL out of both reads" and "reads the saved alerts scrubbed and path-free"; `tests/mcp-policy.test.ts` media-id shape; `shoutout_clips_test` result is scrubbed. | `tests/mcp-policy.test.ts` "names the alert kind in a confirm sentence", "accepts the volumes as whole percents…", "checks a shoutout channel login and names it"; `tests/mcp-write.test.ts` exact volume sentences. | `tests/mcp-write.test.ts` sound-timer create/edit/delete, alert save, and "sets the volumes as percents… recording both before and after"; `event_alerts_test` and `shoutout_clips_test` are fire-and-forget. | `tests/mcp-policy.test.ts` "files the sound timer and alert tools by class, category, and rate bucket"; new enumerating test. |
| **P2-7 overlays** — `layouts_scene_map_set`, `overlay_settings_read`, `widget_state_read`, `widget_button`, `overlay_goal_reset`, `overlay_timer_set`, `layouts_create`, `layouts_duplicate`, `layouts_rename`, `layouts_delete` | `tests/mcp-write.test.ts` "reads the overlay's own settings and nothing else" (OBS host, password, widget body, and path absent), "reads the widget registry and each layout's instances path- and URL-free…", "replaces the whole map… without a uuid"; the duplicate test now plants a hostile copy name and asserts the result and audit carry only the scrubbed name. | `tests/mcp-write.test.ts` exact sentences for the scene map, create, duplicate, rename, delete (including "This cannot be undone" and the bindings/default warnings), widget button, goal, and timer. | `tests/mcp-write.test.ts` scene map, create (before null), duplicate, rename, and delete (before row, after null); `widget_button`, goal, and timer are live (call-only rows). | Classes are guarded/live/read; the new enumerating test proves each maps to its own bucket, and the category test places each guarded tool. |
| **P2-8 speech and persona** — `speech_settings_read`, `character_voices_read`, `ask_profiles_read`, `ask_memory_read`, `speech_settings_set`, `ask_profiles_save`, `ask_memory_clear`, `ask_profiles_delete` | `tests/mcp-speech-persona.test.ts` "reads the built-in settings field by field with no path in any field", "reads the character voices… no folder or model path", "reads the profiles field by field: no web address value and no key anywhere", "keeps key-shaped material out of every read, save, confirm sentence, and audit row"; the memory read's facts are scrubbed. | `tests/mcp-policy.test.ts` "names the fields, and only the fields, in the confirm sentence" and "names the profile, the changes, and the state in each confirm sentence"; exact sentences in `tests/mcp-speech-persona.test.ts`. | `tests/mcp-speech-persona.test.ts` speech settings whole row before/after, profile create/edit before/after, delete before/after null; `ask_memory_clear` records no before/after because memory content is never an audit value (recorded exception, pinned). | `tests/mcp-policy.test.ts` "files the new tools by class and category…"; new enumerating test. |
| **P2-8B `ask_test`** | `tests/mcp-speech-persona.test.ts` "returns the entry's text scrubbed and capped at the Ask answer bound"; profile and character are resolved, never raw; no key. | `tests/mcp-speech-persona.test.ts` "runs the silent entry, confirms text only…" and "names the character in the confirm sentence when one is given". The sentence says the answer is text only, nothing spoken or posted. | `tests/mcp-speech-persona.test.ts` "…audits the live call": a live call-only row, no before/after, because it changes no saved state. | Live, confirmed; new enumerating test proves the live bucket. The class-versus-cost judgment is discussed in §3. |
| **P2-9 settings** — `settings_read`, `connections_read`, `update_status_read`, `blocked_terms_read`, `settings_set`, `blocked_terms_set` | `tests/mcp-settings-surface.test.ts` "returns no secret-shaped value or path from a hostile settings object, at any depth", "does not carry a token, password, or extra key out of the connections read", "reads the updater's recorded state without inventing a check time", "reads the shared blocked list through the store's own parser and caps it". | `tests/mcp-settings-surface.test.ts` "drives every settable slice through the app's own entry, with the worst case named" (port restart, platform disconnect); the blocked-list test pins the count and the bot-filter clause. | `tests/mcp-settings-surface.test.ts` "records the named slice's prior and new value, through the same redactor as the read" and "replaces the shared list… audits both lists". | New enumerating test proves read/guarded buckets; the settings surface adds no second writer. |
| **P2-10 highlights reads** — `highlights_runs_read`, `highlights_run_read`, `highlights_sources_read`, `highlights_candidates_read`, `highlights_selection_read`, `highlights_proposal_read`, `highlights_review_read`, `highlights_settings_read` | `tests/mcp-highlights-suite.test.ts` "lists the runs and one run's report with every path reduced to a file name", "lists sources by id and name…", "rebuilds candidates without frame bytes or paths…", "rebuilds the proposal, review, and settings with no path or folder value", and the new "reads the saved selection as ordered ranges and nothing else". | n/a — read class never confirms. | n/a — reads; only `chat_recent`, `events_recent`, and `ask_memory_read` are audited reads (`tests/mcp-audit.test.ts`). | Read bucket; new enumerating test. |
| **P2-10 highlights live** — `highlights_run_start`, `highlights_run_cancel`, `highlights_run_retry`, `highlights_review_start`, `highlights_review_render`, `highlights_thumbnail_generate` | Results pass through `redactHighlightsRun` or `redactHighlightsReview`; the suite's read/audit assertions carry no path, and the new sentence test exercises each result. | New test "names the run and the worst case for every run action" and "…every review action": start, cancel, retry, review start (renders previews), final render, and thumbnail generation all name the run and their worst case. | `tests/mcp-highlights-suite.test.ts` "audits run and review state before and after" (cancel, approve) and the new test (start before null, render approved→rendered); retry/review start/thumbnail generation use the same prior/resulting branches. | Live bucket; new enumerating test. |
| **P2-10 highlights guarded** — `highlights_selection_save`, `highlights_propose_selection`, `highlights_titles_draft`, `highlights_review_approve`, `highlights_review_reject`, `highlights_thumbnail_choose`, `highlights_run_discard` | Results are the redacted selection/proposal/review views; the suite's hostile fixture runs a path-bearing proposal and review, and the new tests assert no path or URL in the audit rows. | `tests/mcp-highlights-suite.test.ts` "names the spend and the model in both model-call confirm sentences"; the new tests pin selection save, approve (D4: final render), reject, thumbnail choose, and discard ("cannot be undone"). | `tests/mcp-highlights-suite.test.ts` selection save before/after, approve before/after; new tests for propose selection, titles draft (the closed gap), reject, thumbnail choose, and discard before/after null. | Guarded bucket; new enumerating test. |
| **P2-11 highlights agent** — `highlights_proposal_submit`, `highlights_proposal_revise`, resource `highlights_pending` | `tests/mcp-highlights-agent.test.ts` "rebuilds every row, so a hostile desk row cannot carry a path or an unknown step out" (pending resource), the proposal read no-path assertions, and the authorship tests. | "says the run is handed to the agent…", "keeps naming the model and the spend…", and "names the agent in the submit and revise sentences…". | "names the agent in the submit and revise sentences, and records the author and the content before and after" asserts the proposal row before/after for both steps. | Guarded bucket; new enumerating test. The resource has no bucket: it is a pull-only read that changes nothing. |

## 3. Gaps found, and how each closed (or why it stands)

All fixes are in `956c1fc`; the extra pins and hostile fixtures are in `ae88e68` and `8eb7c6f`; docs are `bdf4359`.

1. **`highlights_titles_draft` had no audit before/after.** The P2-10 carry-over was real: `priorState` and `resultingState` returned `undefined`. Closed by recording the proposal's titling half before and after through `highlightsProposalAudit(desk, runId, "titling")` — author and the three line lists, scrubbed and capped as the proposal read shows them. Pinned by the new `tests/mcp-highlights-suite.test.ts` "records the titling proposal's half before and after a titles draft", which plants a URL and a path in the desk's titles and asserts they do not survive. A brain set to the agent parks and writes nothing, so its before and after are truthfully the same half.

2. **`highlights_selection_read` was unexercised.** The tool existed and was redacted, but no test called it by name. Closed with "reads the saved selection as ordered ranges and nothing else", which pins the exact view and the extra-key refusal.

3. **Four guarded audit rows were implemented but not directly asserted.** `highlights_propose_selection`, `highlights_run_discard`, `highlights_review_reject`, and `highlights_thumbnail_choose` now have before/after assertions in the new confirm/audit tests. The code already produced the rows; this closes the evidence gap.

4. **Several highlights confirm sentences were not pinned.** The P2-10 run/review/thumbnail sentences (start, cancel, retry, review start, final render, reject, generate, choose) and the manual selection-save sentence had no exact assertion. The new tests pin them. No sentence was under-naming: each already named its run and its worst case, including the D4 approve sentence that says the final render will run.

5. **The `MCP_ACT_WARNING` re-read found powers the compressed text only implied.** Pin and unpin, unban decisions, the poll controls beyond start and end, Ask profile edits and deletes, saving picks by hand, rejecting and rendering a review, generating and choosing thumbnails, and command and timer toggles were not named by a verb and object. "Layouts" and "scene map", and "title/category/tags", were folded into "overlays" and "edit stream" only implicitly. The sentence was rewritten at the same **599 of 600 characters**, the phrase-pinning test moved with it, and the design doc's quote and history paragraph moved with it. The verdict paragraph is §4.

6. **No enumerating rate-bucket test existed.** `rateBucket` is class-derived, so no tool could be in another class's bucket, but the duty still wanted evidence. Added `tests/mcp-policy.test.ts` "puts every catalog tool in its own class's rate bucket, and the Ask tools in none", which walks all 117 names and the two Ask tools.

7. **Hostile fixtures were thinner than claimed in three places.** The hooks read now plants a hostile name and keywords (not just the URL/secret); the actions redactor now plants a hostile rule name; the redeem create result and the layout duplicate result now plant hostile names and assert the result and audit scrub them. These are test-only additions.

8. **Standing exceptions, unchanged and recorded.** `ask_memory_clear` records no before/after because the memory content is never an audit value (pinned by "clears one profile's memory after Allow, and never audits the memory content"). `chat_send_self` and the live fire-and-forget tools record a call-only row; the design doc's fire-and-forget list is the record. `ask_test` is a live, confirmed test call that changes no saved state, so it has no state row.

9. **The one class-versus-cost judgment: `ask_test`.** It is the only model-spending live tool. The P2-8B brief placed it in the live class by the `hook_test` / `event_alerts_test` test-tool precedent, it still confirms, and live (8/minute) is not the read or local cheap bucket. The sweep judges that placement correct and leaves it. If the coordinator reads the plan's "model-spending call in the cheap bucket" example as reaching live too, changing it would change its class and confirm plumbing — a stop condition, so it is recorded here rather than changed in the closeout.

10. **No stop-condition finding was raised.** No duty failure required changing a tool's behavior, class, grant category, or confirmation plumbing. The changes are one audit row, one warning sentence, and tests/docs.

## 4. Final `MCP_ACT_WARNING` re-read

I read the final 599-character sentence against the final 117-tool catalog, power by power, not just against the phrase test. The re-read found that the compressed lists named the Phase 1 and early Phase 2 powers but only implied several later ones: pinning and unpinning, deciding unban requests, the full poll controls (cancel, rerun, announce, graph), Ask profile edits and deletes, saving picks by hand, rejecting and rendering a review, generating and choosing thumbnails, and command and timer toggles. It also found that "layouts" and "scene map" had been folded into a shorter "overlays" phrase and "title/category/tags" into "edit stream". The sentence was rewritten to name every one of them, using the broader category words where the 600-character cap requires it: "overlays" covers layouts, scene map, widgets, goals, and timers; "edit stream" covers title, category, and tags. The final text names **every power the catalog can run without a dialog** and **nothing the catalog cannot do**. It remains one plain paragraph at 599 characters, and the phrase-pinning test in `tests/mcp.test.ts` was updated to the new wording. Pins are named even though they never depend on the checkbox, because the sentence describes what can run without a dialog; the paragraph under it in the design doc keeps that distinction.

## 5. Docs changes

- **`docs/design/mcp-server.md`** — the Act-without-asking quote and its history now carry the rewritten sentence and the P2-12 re-read; the audit paragraph now says `highlights_titles_draft` records the proposal's titling half before and after; **Decision 34** records the sweep, the titles-draft fix, the warning re-read, the rate-bucket enumeration, the `ask_test` judgment, and the final counts. The catalog tables were checked against the source: all 36 + 8 + 28 + 45 tool names appear, the 12 resources are listed, and the IPC count remains 215. Counts in the prose are 36 / 8 / 28 / 45 = 117, plus the two Ask-session tools.
- **`README.md`, Assistants** — reframed to the shipped Phase 2 surface in honest language: what reads cover (and the two grant-gated reads), the live and local tools, the guarded families and how grants and confirmations work, the two per-token allowances, the final counts, and the never-expose list (token never written to the app's files or logs; no token files, logout, package install, OBS program scene, password, webhook address, file path, or model key crosses a read). **No "full control" claim appears.** The section describes the surface and the confirmation/grant model; it does not make a slogan of it.

## 6. Gates (exact output, final tree)

```
$ npm run typecheck
> stream-cleric@0.38.1 typecheck
> tsc --noEmit
(exit 0)

$ npm run typecheck:packages
> stream-cleric@0.38.1 typecheck:packages
> tsc --noEmit -p tsconfig.packages.json
(exit 0)

$ npm run lint
> stream-cleric@0.38.1 lint
> oxlint --max-warnings 136
(exit 0 — 0 errors, 135 warnings)
```

The warnings are the 135-warning baseline (the `--max-warnings 136` ratchet); the run added none. `grep -c 'warning '` on the lint log is 135; `grep -c ' error '` is 0.

```
$ npm test
 Test Files  2 failed | 269 passed (271)
      Tests  2 failed | 2825 passed (2827)
(exit 1)
```

The two failures are the brief's known pre-existing ones:

- **`tests/rvc-helper.test.ts`** — "character voice helper > does not wire the helper into speech or the page": system `python3` is 3.9.6, and `helper/rvc/rvc_errors.py` uses `str | None`, which 3.9 cannot parse (`TypeError: unsupported operand type(s) for |: 'type' and 'NoneType'`). The helper and the test are byte-identical to `main` (`git diff --stat main -- helper/rvc tests/rvc-helper.test.ts` is empty).
- **`tests/widget-registry.test.ts`** — "checks, reviews, and confirms from the library in a browser": the known macOS 30-second browser timeout (`TimeoutError: Waiting failed: 30000ms exceeded` at `tests/widget-registry.test.ts:379`). Its isolated rerun reproduces the same timeout; an earlier full run of the same source tree passed it and failed only `rvc-helper`.

One earlier full run of the same tree also hit `tests/rvc-runtime.test.ts` "surfaces received and total bytes from the runtime while downloading" as a 20-second load timeout. It passes 28/28 in isolation (358 ms) and passed in the final run above; the handoff log already records it as a documented load flake in a file this branch does not touch. No MCP test failed in any run.

## 7. Final catalog counts

| Class | Count |
|---|---|
| Read | 36 |
| Local | 8 |
| Live | 28 |
| Guarded | 45 |
| **Four classes** | **117** |
| Ask-session tools (`ask_pending`, `ask_reply`) | 2 |
| Resources | 12 |
| IPC channels | 215 |

Phase 2 added 75 of the 117 tools: 22 read, 1 local, 17 live, 35 guarded. The `highlights_pending` resource is the 12th resource. `highlights_export` remains deferred on issue #451, as P2-10 recorded.

## 8. For the coordinator

- Branch `feat/540-phase2-closeout`; commits above; nothing pushed, no PR opened.
- The claim row is still in `collab/WIP.md` (the row clears when the work merges or is abandoned).
- The only open judgment is §3.9 (`ask_test` live class for a model-spending call). It is recorded, not changed; changing it would be a class/confirm-plumbing change and therefore outside this closeout.
- No behavior, class, grant category, or confirmation-plumbing change is in this branch. The sweep's code change is the `highlights_titles_draft` audit row and the warning copy.
