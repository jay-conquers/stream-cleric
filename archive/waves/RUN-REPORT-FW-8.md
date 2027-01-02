# RUN REPORT — FW-8 closeout: register sweep + claims re-read (#602)

- **Batch:** FW-8 (register #602), the final fix-wave batch.
- **Model:** Flash via OpenCode (`ollama-cloud/deepseek-v4.1-flash`).
- **Branch:** `fix/fw8-closeout`, cut from `main` at `83bc33d` (the FW-7 handoff merge, PR #650).
- **Session:** `ses_d55a40145ffeWTVSqcxZBSqNkH`.
- **Protocol:** first commit `a073d0c` is the `collab/WIP.md` claim row alone. Corrections commit `b370aa3`. No push, no PR, no edit to `collab/HANDOFF.md`.
- **Outcome:** the register sweep is complete and matches the repo record; the claims re-read found and corrected remaining copy drift on all three named surfaces. No production behavior, tool class, grant, or gating changed. No HOLDs.

---

## 1. Register sweep

### 1.1 Verification sources

Every row below was checked against three independent records in this checkout:

1. Each batch's own run report: `RUN-REPORT-FW-1.md` … `RUN-REPORT-FW-7.md` (title, outcome, per-finding sections).
2. Each batch's `collab/HANDOFF.md` entry (top of the log, newest first).
3. The merge commits in `git log` (PR number and merge SHA).

No run report or HANDOFF entry contradicts the table. The one repo-record detail worth naming is #627's GitHub auto-close at the FW-6 merge and the coordinator's same-hour reopen; the HANDOFF entry records it and the issue is OPEN. That is not a contradiction, and it does not change the disposition below.

### 1.2 Sweep table

| Issue | Batch | PR (merge) | Disposition |
|---|---|---|---|
| #607 | FW-1 | #634 (`c032371`) | Closed by fix — in-session category-gated reads re-check the live token |
| #608 | FW-1 | #634 (`c032371`) | Closed by fix — revoked/expired/disabled Ask tokens are torn down |
| #609 | FW-2 | #638 (`8152fb0`) | Closed by fix — confirmation skip re-resolves the live token |
| #613 | FW-2 | #638 (`8152fb0`) | Closed by fix — sentences describe merged destinations / post-save switch state / saved tags |
| #614 | FW-2 | #638 (`8152fb0`) | Closed by fix — save-class sentences name the payload or marked digest |
| #615 | FW-2 | #638 (`8152fb0`) | Closed by fix — poll end/cancel bind the poll at arrival |
| #625 | FW-2 | #638 (`8152fb0`) | Closed by fix — `speech_settings_set` refuses `blockedWords` with a pointer |
| #611 | FW-3 | #641 (`754a29f`) | Closed by fix — thumbnail generation is gated to `draft` / `in-review`, so approval freezes the artifact |
| #610 | FW-4 | #643 (`150189f`) | Closed by fix — `action_trigger` refuses while the global actions switch is off |
| #612 | FW-4 | #643 (`150189f`) | Closed by fix — Ask profile URL reuse is scoped per field |
| #626 | FW-4 | #643 (`150189f`) | Closed by fix — `ask_test` sits behind the Speech grant |
| #617 | FW-5 | #645 (`60e909e`) | Closed by fix — sensitive reads are recorded; route/handler share one rate limiter |
| #618 | FW-5 | #645 (`60e909e`) | Closed by fix — `audit_recent` sits behind the Safety grant and records its own read |
| #619 | FW-5 | #645 (`60e909e`) | Closed by fix — attempts that never reach a record are recorded (counted summaries pre-auth) |
| #620 | FW-5 | #645 (`60e909e`) | Closed by fix — explicit truncation, before/after fidelity, `unavailable` snapshots |
| #621 | FW-5 | #645 (`60e909e`) | Closed by fix — monotonic `seq`, persisted `evicted`, export range |
| #622 | FW-5 | #645 (`60e909e`) | Closed by fix — recorded args redacted at record time |
| #616 | FW-7 | #649 (`13a2f03`) | Closed by fix — Settings category copy and `MCP_ACT_WARNING` describe the shipped class reality |
| #623 | FW-7 | #649 (`13a2f03`) | Closed by fix — one scrubbed client-error exit; no bot/TTS origin leak |
| #624 | FW-7 | #649 (`13a2f03`) | Closed by fix — punctuation-attached absolute and extension-bearing relative paths scrubbed |
| #631 | FW-7 | #649 (`13a2f03`) | Closed by fix — media/source ids are per-install HMACs, not a path oracle |
| #632 | FW-7 | #649 (`13a2f03`) | Closed by fix — `/health` challenge + per-token proofs; stdio shim verifies before sending the bearer |
| #627 | FW-6 | #647 (`e28b3ec`) | **OPEN** — desktop data half built (snapshot redaction, chat scoping); annotated for the SA wave |
| #628 | FW-6 | #647 (`e28b3ec`) | **OPEN** — wholly SA per the split review; annotated for the SA wave |
| #629 | FW-6 | #647 (`e28b3ec`) | **OPEN** — desktop items 1 (TTS done id) and 3 (stale latch) built; item 2 is SA; annotated |
| #630 | FW-6 | #647 (`e28b3ec`) | **OPEN** — liveness half built (protocol ping/pong reaping); per-identity/per-path limits are SA; annotated |

### 1.3 Counts and verdict

- **Closed by fix: 22** — FW-1 (2) + FW-2 (5) + FW-3 (1) + FW-4 (3) + FW-5 (6) + FW-7 (5).
- **Open + annotated for the SA wave: 4** — #627, #628, #629, #630 (FW-6, PR #647). Every one carries a coordinator annotation naming the SA wave (Option C capability tickets, the hard break) as its destination.
- **Register coverage:** #607–#632 is 26 issues; 22 + 4 = 26. No issue in the register is unaccounted for.
- **Sweep verdict:** **matches the expected end state; no discrepancy in the repo record.**

### 1.4 Brief-path discrepancy (flagged, not smoothed)

The brief names the third claims surface's design doc as `docs/design/mcp-full-control.md`. **That file does not exist in this checkout.** The repo's MCP design doc is `docs/design/mcp-server.md`, and it is the file the batch's prior design notes (Decisions 32/33/36, the tool tables) actually use. I re-read and corrected `docs/design/mcp-server.md`. The run report records the filename mismatch rather than silently substituting it.

---

## 2. Claims re-read

The three surfaces the adversarial verdict named are re-read below against the code as it now stands (base `83bc33d`, plus this batch's copy-only corrections). Each verdict names the enforcement source.

### 2.1 Surface 1 — Settings grant copy (`src/shared/mcp.ts` category details)

**Method:** for every category I compared its detail against the authoritative maps in `src/shared/mcp-policy.ts` (`GUARDED_CATEGORY`, `READ_CATEGORY`, `LIVE_CATEGORY`) and the class lists in `src/shared/mcp-tools.ts`. A gated tool that the detail did not name is an understatement; a tool the detail implied was gated but is not is an overstatement.

| Category | What the grant actually gates (code) | Verdict before FW-8 | Correction |
|---|---|---|---|
| Moderation | `moderate_delete`, `moderate_timeout`, `moderate_ban`, `moderate_unban`, `unban_request_resolve`, `shield_set`; read `unban_requests_list` | Understated: the unban-request queue read and decision were unnamed | Added "read and decide pending unban requests" |
| Channel | `stream_update`, `chat_send_self`, `redeem_create`, `redeem_update`; always-on `redeem_test`, `redeem_set_enabled` | Understated: posting as the streamer was unnamed | Added "post in chat as you" |
| Deletes | All nine delete tools, including `highlights_run_discard` | Accurate | None |
| Speech | `speech_settings_set`, `ask_profiles_save`, `ask_memory_clear`; read `ask_memory_read`; live `ask_test` | Understated: the stored-memory read was unnamed; the `ask_test` line was correct | Added "read or clear one profile's stored memory"; kept the FW-4 `ask_test` line |
| Highlights | The nine guarded Highlights tools; always-on run start/cancel/retry, review start/render, thumbnail generation | Understated on the #611 gate: "generating thumbnails are always on" did not say generation stops at approval | Added "generating thumbnails before approval" |
| Overlays | `event_alerts_save`, `layouts_scene_map_set`, `layouts_create/duplicate/rename`; always-on `event_alerts_test`, `widget_button`, `layout_show`, `overlay_goal_reset`, `overlay_timer_set` | Understated the always-on set: showing a saved layout was unnamed | Added "showing a saved layout" |
| Bot setup | The six save/toggle tools; always-on `action_trigger`, `actions_set_enabled`, `bot_command_invoke` | Accurate | None |
| App settings | `volumes_set`, `polls_graph_style`, `settings_set`; always-on `polls_start/end/cancel/rerun/announce`, `polls_graph_show` | Understated the always-on set: cancelling and rerunning a poll were unnamed | Added "cancelling, rerunning" |
| Safety | `blocked_terms_set`; read `audit_recent` (#618) | Understated: the audit-log read was unnamed | Added "or read the assistant audit log" |

**Surface verdict:** the Settings details now match the shipped class reality for all nine categories, including FW-4's `ask_test` Speech gate and FW-5's `audit_recent` Safety gate. The corrections are copy-only; no grant, class, or gating changed.

### 2.2 Surface 2 — `MCP_ACT_WARNING`

**Method:** I walked all three action classes against the shipped string (the 36 reads are excluded by the established scope; see judgment 1). The P3-7 power-by-power mapping was re-checked, and every live and guarded tool still resolves to a named phrase through the string's compressions ("save" for create/edit, "thumbnails" for generate/choose, "polls" for every poll control, "layouts/scenes" for layout show/create/duplicate/rename/delete and the scene map, "unban" for both unban tools, "picks/titles" for save/draft/submit/revise).

**One omission found:** `alert_clear` (Local, `clearAlerts`) clears the overlay alert queue. The FW-7 string named "pause/resume/skip speech/alerts" but not "clear". That is a no-dialog power, so it was still unnamed.

**Correction:** `pause/resume/skip speech/alerts` → `pause/resume/skip/clear speech/alerts`. To stay within the 600-character cap, `Post/pin or speak as bot/you` → `Post/pin/speak as bot/you`. The final string is **600 / 600 characters**. `tests/mcp.test.ts` now pins `clear` alongside `pause`, `resume`, `skip`, and `speech/alerts`.

Final shipped text:

> Post/pin/speak as bot/you, run bot commands any args, overlays/widgets/goals/timers, layouts/scenes, ban/timeout/delete, unban, toggle Shield, polls, webhooks opt-in, run/toggle/save/delete actions/commands/timers/sounds/hooks/redeems, edit/test alerts, test sounds/redeems/hooks/clips/Ask, edit stream/settings/Ask/blocklist/volumes, delete Ask profiles, clear memory, answer Ask, pause/resume/skip/clear speech/alerts, marker, panic, highlights start/cancel/retry/review/render/thumbnails/discard/approve/reject/export, picks/titles, no confirmation. Leave this off unless you trust this assistant.

**Surface verdict:** every live, local, and guarded power that can run without a dialog is now named, at the cap. Nothing named is outside the catalog.

### 2.3 Surface 3 — Highlights "approval" language (#611)

**Code verification first.** `highlights_thumbnail_generate` is refused unless the review is `draft` or `in-review` at both checkpoints: the MCP preflight (`src/main/mcp-server.ts:2143–2149`) and the service (`src/main/highlights/service.ts:818–824`). The refusal is "The thumbnails can only be generated before the review is approved." The D4 machine itself is untouched. `highlights_thumbnail_choose` is still accepted in every review state by design (`tests/mcp-highlights-suite.test.ts:581`), and export copies both thumbnail options that exist (`src/main/highlights/export.ts:97–119`), so a post-approval choice does not change the exported artifact set. **No code gap behind the claim: no HOLD.**

Surface by surface:

| Surface | What it said | Shipped behavior | Verdict |
|---|---|---|---|
| Settings copy (`src/shared/mcp.ts`, Highlights detail) | "generating thumbnails are always on for any token" | Always on by grant, but generation is refused once approved/rendered | **Corrected** — "generating thumbnails before approval" |
| Highlights tool description (`highlights_thumbnail_generate`, `src/main/mcp-server.ts`) | Named the title lines and logo rule, but not the review-state gate | Draft/in-review only; frozen after approval | **Corrected** — now names the gate and the reject-to-draft reopening |
| README, Assistants/MCP live-tool list | "generate thumbnails for a highlights run" | Same gate | **Corrected** — "while it is a draft or in review" |
| README, Assistants/MCP read-grant sentence | "Two reads need a grant" (Moderation, Speech) | Three: `audit_recent` needs Safety since FW-5 #618 | **Corrected** — "Three reads need a grant"; added the audit log / Safety |
| README, Features Highlights paragraph | "You approve the picks and the order; cuts land on sentence boundaries…" | True; it makes no claim about post-approval thumbnail generation | **Accurate as shipped** — left unchanged |
| Design doc (`docs/design/mcp-server.md`) tool table, `highlights_thumbnail_generate` | "Picks are required; the review state is not otherwise constrained" | False after #611 | **Corrected** — generation refused once approved/rendered; approval freezes the generated thumbnails; a reject returns to `draft` and allows generation again |
| Design doc read-gating table / token section / `tools/list` list / Safety row | "Two sensitive reads"; Safety listed only `blocked_terms_set`; default-token list omitted `audit_recent` | Three gated reads, including `audit_recent` under Safety | **Corrected** — all four places now name `audit_recent` / Safety |
| Design doc act-warning blockquote | Quoted a pre-P3-7 string | The shipped string changed in P3-2/P3-3/P3-7/FW-7/FW-8 | **Corrected** — quote replaced with the shipped 600-character string; history sentence records FW-7 and FW-8 |
| Highlight tool descriptions for approve/reject/render/choose/export/proposal | "Approve … run the final render"; "Only `approved` renders"; "Persist one of the two generated options"; "Copy a rendered run's bundle"; "the person still reviews and approves it" | Matches the D4 transitions and the shipped gates; the proposal tool does not approve | **Accurate as shipped** — no change |
| Highlights review UI state labels | "Draft — pick and preview before approving." / "In review — approve or reject the cut." / "Approved — rendering the reel." / "Rendered." | Matches the state machine | **Accurate as shipped** — no change |

**D4 wording register.** The corrected approval language is deliberately non-absolute: "before approval", "frozen" once approved, and "rejecting it back to draft allows generation again". No surface now says approval can never be undone or that generation is impossible after approval without naming the reject path.

**Observation (not a HOLD).** The app's "Generate thumbnails" button remains visible and enabled after a review is approved; the service then refuses with the correct sentence. That is a UX affordance, not a false claim, and changing it would be a behavior change outside this batch. It is recorded here for a future polish pass only.

---

## 3. Corrections made (copy-only)

All changes are copy or test pins. No behavior, tool class, grant, or gating changed.

| File | Correction |
|---|---|
| `src/shared/mcp.ts` | Seven category details corrected (Moderation, Channel, Speech, Highlights, Overlays, App settings, Safety) per §2.1. `MCP_ACT_WARNING` now names `clear` and is 600/600. |
| `src/main/mcp-server.ts` | `highlights_thumbnail_generate` description now names the `draft` / `in-review` gate, the freeze on approval, and the reject-to-draft reopening. |
| `tests/mcp.test.ts` | Pins `clear` in the no-dialog phrase list (comment updated). |
| `tests/fw7-claims-scrubbing.test.ts` | Adds one test pinning the corrected category coverage (gated reads, chat-as-self, always-on layout show / poll cancel-rerun, the thumbnail approval caveat). This is the only new test; suite total 3,113 → 3,114. |
| `README.md` | Assistants/MCP: three gated reads (adds audit log / Safety); Highlights thumbnail generation limited to draft/in-review. |
| `docs/design/mcp-server.md` | Thumbnail `#611` gate in the tool table; three gated reads in the class table, token re-check paragraph, Safety category row, and default-token `tools/list` list; act-warning quote refreshed to the shipped string with an FW-7/FW-8 history sentence. |

**Not changed:** `highlights_thumbnail_choose` state behavior, the D4 transitions, the export bundle contents, the tool catalog counts, and every rate bucket. `docs/design/mcp-full-control.md` does not exist; `docs/design/mcp-server.md` is the file edited (see §1.4).

---

## 4. Gates

Run with `~/python3.12/bin` and `~/node-v22.14.0-darwin-arm64/bin` first on `PATH`, on the final committed tree.

| Gate | Result |
|---|---|
| `npm run typecheck` | **Pass** (exit 0) |
| `npm run typecheck:packages` | **Pass** (exit 0) |
| `npm run lint` | **0 errors / 134 warnings** — identical to the recorded base (134); no new warnings |
| `npm test` (run 1) | **3,112 passed / 3,114 total**, 2 failed: `tests/widget-registry.test.ts` (standing waived browser timeout) and `tests/character-voices.test.ts` (known timing flake, "preview did not fall back") |
| `npm test` (run 2) | **3,113 passed / 3,114 total**, 1 failed: `tests/widget-registry.test.ts` only |
| `npm test` (run 3, same code tree) | **3,114 passed / 3,114 total, 291/291 files — fully green** |
| `npm test` (run 4, amended final tree) | **3,113 passed / 3,114 total**, 1 failed: `tests/widget-registry.test.ts` (the standing waived browser timeout) |

- A fully green run (run 3) was obtained on this code tree, including `widget-registry`, `character-voices`, and `rvc-runtime`.
- The final re-run on the amended report commit failed only the standing waived `widget-registry` browser timeout; the report edit is markdown-only and does not touch the code or tests.
- The character-voices failure in run 1 is the known timing flake; it passes **29/29** in isolation on this tree and was green in runs 2–4. Named here per the brief.
- `rvc-runtime` passed in every full run; it did not flake.
- Targeted suites: `mcp.test.ts` + `fw7-claims-scrubbing.test.ts` + `mcp-highlights-suite.test.ts` **112/112**; `mcp-settings.test.ts` + `mcp-ask-test-grant.test.ts` + `mcp-ask-url-fields.test.ts` + `action-trigger-panic.test.ts` + `mcp-policy.test.ts` **159/159**; `fw7-claims-scrubbing.test.ts` + `mcp.test.ts` **90/90**; `character-voices.test.ts` **29/29** isolated.

**Gate verdict:** both typechecks clean; lint at the base cap; the full suite is green except the standing waived `widget-registry` flake on the final re-run (and was fully green at 3,114/3,114 on the identical code tree). The character-voices timing flake appeared once and is isolated-green. The closeout certifies the code tree; the only post-certification change is the report text itself.

---

## 5. Judgment calls

1. **Scope of "every kind of call that can run without a dialog".** I used the established scope from P3-7: the warning governs the Live, Local, and Guarded action powers, not the 36 reads. Reads never ask regardless of the checkbox, are described in the README's read paragraph, and naming all 36 would not fit the 600-character budget. This is a judgment call; the brief's phrase could be read to include reads.
2. **`clear` forced a compression.** Adding the missing `alert_clear` power needed 6 characters. `Post/pin or speak` → `Post/pin/speak` saved 3; the string landed at exactly 600. No previously named power was dropped.
3. **Seven category details, not just Highlights.** The brief asks that no category detail overstate or understate its toggle. The code map showed three gated reads (unban queue, Ask memory, audit log) and two always-on powers (layout show, poll cancel/rerun) unnamed. I corrected all of them rather than limiting the batch to Highlights.
4. **The README/design-doc "two reads" drift is FW-5 copy drift.** FW-5 #618 put `audit_recent` behind Safety but the prose still said two gated reads. Correcting it is copy-only and keeps surface 1 consistent across Settings, README, and the design doc.
5. **The design-doc warning quote was stale.** It had not moved with P3-2/P3-3/P3-7/FW-7. I replaced it with the shipped string and recorded the FW-7/FW-8 history in the existing history sentence; the alternative (leaving a superseded quote presented as current) would have been a discrepancy the closeout should not carry.
6. **`chooseThumbnail` was not touched.** FW-3 deliberately scoped #611 to generation; choosing an existing option is still allowed in every state, and export copies both existing options. I did not write copy claiming approval freezes the choice, only the generated thumbnails. No code gap, no HOLD.
7. **The app's visible Generate button after approval is an observation, not a HOLD.** The service refuses correctly; the visible button is a UX affordance, and changing it would be behavior work outside this batch.
8. **Brief filename mismatch.** `docs/design/mcp-full-control.md` does not exist; I used `docs/design/mcp-server.md` and flagged the mismatch in §1.4.

---

## 6. Session and commits

- **Session:** `ses_d55a40145ffeWTVSqcxZBSqNkH` (Flash via OpenCode).
- **Branch:** `fix/fw8-closeout`, from `main` `83bc33d`.
- **Commits:**
  - `a073d0c` — `collab/WIP.md` claim row (first commit, alone).
  - `b370aa3` — FW-8 closeout claims corrections (copy-only + one test pin).
  - this report commit — `RUN-REPORT-FW-8.md`.
- **Not done:** no push, no PR, no `collab/HANDOFF.md` edit. The WIP claim row remains for the coordinator's bookkeeping to clear.
