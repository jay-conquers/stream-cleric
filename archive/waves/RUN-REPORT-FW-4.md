# RUN REPORT — FW-4: Live-class reach, #612 / #626 / #610

- **Model:** GLM 5.4 via OpenCode (`ollama-cloud/glm-5.4`)
- **Branch:** `fix/fw4-live-class-reach`, cut from `a4e9ef9` (current `main` tip)
- **Base commit:** `a4e9ef9` (pristine `git archive` export used for the fail-on-base evidence)
- **Session:** `ses_d561aba1dffeqiDDcyufUCm5HO`
- **Not done by instruction:** no push, no PR, no edit to `collab/HANDOFF.md`.
- **Outcome:** all three findings fixed, each from tests written first and shown
  failing on the base commit before the fix.

The first commit on the branch is the WIP claim row (`4f72475`), alone. The WIP
row stays on the branch for the coordinator to clear when the work lands.

---

## #612 — the D3 reuse gate pooled both URL fields

`savedProfileUrls` (`src/main/mcp-server.ts`) put every saved profile's
`baseUrl` and `webhookUrl` values into one set, and both field checks in
`prepareAskProfileSave` accepted membership in that set. A webhook URL saved on
any profile could therefore be saved as a keyed profile's `baseUrl`, and the
completion fetch would POST to it with the profile's stored key.

**Fix:** the reuse universe is one set per field. A `baseUrl` may only reuse
an address some saved profile carries as a `baseUrl`; a `webhookUrl` only one
carried as a `webhookUrl`. Each set still includes the edited profile's own
current value in that field, so an edit that leaves an address alone passes.
The check still runs before the dialog and again at dispatch against a fresh
read; nothing else in that path changed.

Same-field reuse is unchanged, and nothing became reusable: each per-field set
is a subset of the old pool.

The refusal (`MCP_ASK_NEW_URL`) and the `ask_profiles_save` description now
state the same-field rule. The refusal still names no saved value and not the
refused one.

## #626 — `ask_test` reached the speech-gated memory store

`ask_test` is a live tool with no grant category, so any token could run one
Ask profile's whole answer pipeline, which reads and writes the profile's
stored memory — the store `ask_memory_read` needs the Speech grant to see.

**Fix, per Jay's ruling (option (a), binding):** `ask_test` is gated behind the
Speech grant.

- `src/shared/mcp-policy.ts`: a `LIVE_CATEGORY` table names `ask_test` under
  `speech`, the way `READ_CATEGORY` names the gated reads. `toolCategory` reads
  it, so `toolGranted` is false without the grant, and `visibleToolNames` lists
  only the live tools the token holds.
- `src/main/mcp-server.ts`: the existing grant re-checks in `runWrite` go
  through `toolGranted`, at entry and again right before dispatch, so a session
  opened with the grant refuses the next call once Speech is taken off —
  including a call whose dialog was open when it was taken off. No new re-check
  was written. `screened()` now plans a category-gated live tool only for a
  token that holds it, so a malformed call from a token without the grant is
  answered as not-found as well, before any argument check runs, the way a
  guarded tool is.

Refusal shape: `Tool ask_test not found` — as a JSON-RPC error from the
stateless path, and as the same text in an in-session refusal — with no dialog
and no audit row, unless the call reached a session the token had since lost
the grant for, which is recorded the way every such refusal is.

The tool keeps its live class, its live bucket, and its live confirmation
rule. The speech category's own **Don't ask for this** box does not skip its
dialog, and **Act without asking** still does. A token with the grant runs the
same entry, with the same confirmation and the same audit row as before.

**The confirm sentence shows the question being asked:** verbatim in quotes
when it fits, otherwise the established marked digest (the opening excerpt and
the total length). The question quoted is the planner's scrubbed and capped
text, which is exactly what the Ask pipeline receives.

**Lists and texts the ruling moved:**

| Where | Change |
|---|---|
| `tests/mcp-policy.test.ts` | The per-category visible-tool list: `ask_test` comes with Speech only; every other live tool stays always visible |
| `tests/mcp-speech-persona.test.ts` | The two pinned `ask_test` sentences; the six `ask_test` tests grant Speech |
| `tests/ask-agent-lapse.test.ts` | The token in the two `ask_test` tests holds Speech beside Ask |
| `src/shared/mcp.ts` | The Speech grant's Settings line names testing a profile |
| `src/main/mcp-server.ts` | The `ask_test` description says it needs the Speech grant |
| `docs/design/mcp-server.md` | Class table, `ask_test` row, grant checkbox table, default-state list, session re-check paragraph, Ask opt-out table, two test-plan bullets, Decision 36 |
| `README.md` | The Ask test needs the token's Speech grant |

The class counts did not move: 36 read, 8 local, 29 live, 46 guarded. No grant
category, Settings slice, tool, or resource was added.

## #610 — `actions_panic` did not stop `action_trigger`

`ActionDeskService.trigger()` (`src/main/action-desk-service.ts`) read the
saved rule, checked the rule's own `enabled` flag, and ran the rule's steps
through `test()`. It never looked at the global `enabled` switch that
`actions_panic` turns off and the event runner honors.

**Grounding:** `trigger()` has one production caller chain —
`Runtime.triggerAction` → the assistant desk's `actionTrigger` → the
`action_trigger` dispatch. Nothing in the window calls it. The editor's Test
button is the other path: `app:actions-test` → `Runtime.actionsTest(rule)` →
`ActionDeskService.test(rule)` directly, with the rule's own `allowTest` flag.

**Fix:** `trigger()` refuses while the global switch is off:

> Actions are off, so that action did not run. The emergency stop (panic)
  turns them off, and they stay off until they are turned back on in the app.

No step executes. Once actions are turned back on, the same call fires again.
`test()` is unchanged: the editor's Test button still runs a rule by hand while
actions are off, which is pinned as the deliberate behavior.

---

## Fail-on-base evidence

The tests were written first and committed red (`0192904`) before any source
change. They were run against a pristine export of `a4e9ef9`
(`git archive a4e9ef9`, `node_modules` linked in, only test files copied over).
The table uses the final versions of the three new files.

**Three new files on the base: 23 tests — 16 failed, 7 passed.** The 7 that
pass are controls and boundary guards, not regressions.

| File | Test | Fails on base at | What the base did |
|---|---|---|---|
| `mcp-ask-url-fields` | another profile's webhook URL as the keyed profile's base URL | line 190 | Accepted the save: the dialog opened and the keyed profile was saved with a webhook URL as its base URL |
| `mcp-ask-url-fields` | the profile's own webhook URL as its base URL | line 190 | Accepted the save |
| `mcp-ask-url-fields` | another profile's base URL as the webhook URL | line 190 | Accepted the save |
| `mcp-ask-url-fields` | the profile's own base URL as the webhook URL | line 190 | Accepted the save |
| `mcp-ask-url-fields` | refused again at dispatch when the address is saved only in the other field by then | line 219 | Passed the dispatch re-read and saved the base URL |
| `mcp-ask-test-grant` | hides `ask_test` and answers the call as not there | line 236 | Listed `ask_test` for a token with no grants, then ran it |
| `mcp-ask-test-grant` | a malformed call is answered the same way | line 252 | Answered the planner's own "That call is refused." |
| `mcp-ask-test-grant` | the sentence shows the question | line 280 | Sentence said "with one question" and no question |
| `mcp-ask-test-grant` | a long question is a marked digest | line 299 | Sentence carried no question |
| `mcp-ask-test-grant` | an open session's next call after Speech is taken off | line 316 | Ran the test and returned the answer |
| `mcp-ask-test-grant` | no dispatch after Allow when Speech is taken off during the dialog | line 348 | Ran the test and returned the answer |
| `mcp-ask-test-grant` | granted through the Speech category only | line 355 | `toolCategory("ask_test")` was `null` |
| `action-trigger-panic` | an enabled rule under the stop | line 88 | Resolved and ran both steps (a chat post and a spoken line) |
| `action-trigger-panic` | fires again once actions are back on | line 99 | The refused call under the stop resolved and ran |
| `action-trigger-panic` | the switch off, whether the stop was pressed or actions were never turned on | line 115 | Resolved and ran |
| `action-trigger-panic` | a saved rule under the stop, an unknown id aside | line 145 | Resolved and ran |

Controls that pass on the base and on the branch:

- `mcp-ask-url-fields`: same-field reuse from another profile still saves both
  addresses; a keyed profile still saves with a base URL another profile saves
  as a base URL (edit and create).
- `mcp-ask-test-grant`: a token with Speech keeps the entry, confirmation, and
  record; `ask_test` keeps the live class, bucket, and confirmation rule; the
  speech box alone does not skip the dialog while Act without asking does.
- `action-trigger-panic`: the editor's `test()` runs the steps while the switch
  is off; the rule's own flag is still checked once actions are on.

**The one new test in an existing file** (`tests/mcp-fuzz.test.ts`, the
`action_trigger` path through the real service): on the base it fails with
`expected '{"note":""}' to be 'Actions are off, …'` — the call ran the step
after Allow.

**The four existing test files this batch touched** (99 tests) were also run
on the base export: 98 passed, and the one failure is that new fuzz test. So
the setup adjustments made to existing tests (turning actions on before the
per-rule checks, granting Speech before `ask_test`) do not hide anything.

On the branch, the three new files are 23/23 and the fuzz file passes.

---

## Do the tests detect the fixes?

A mutation check ran 12 single changes to the fixes, each followed by the new
file for that finding, then reverted (the tree was clean afterwards).

| Change | Result |
|---|---|
| #612 base URL check accepts a saved webhook URL again | killed (3) |
| #612 webhook URL check accepts a saved base URL again | killed (2) |
| #612 the two field sets swapped | killed (5) |
| #626 `ask_test` moved to another category | killed (7) |
| #626 every live tool listed again | killed (4) |
| #626 ungranted live calls planned again | killed (1) |
| #626 live tools never re-checked | killed (5) |
| #626 sentence without the question | killed (2) |
| #626 long question silently cut | killed (1) |
| #610 global switch not checked | killed (4) |
| #610 the rule's own flag checked first | killed (1) |
| #610 the editor test gated too | killed (1) |

---

## Gate results

Pinned `~/python3.12/bin` and `~/node-v22.14.0-darwin-arm64/bin` first on
`PATH`.

| Gate | Result |
|---|---|
| `npm run typecheck` | **clean**, exit 0 |
| `npm run typecheck:packages` | **clean**, exit 0 |
| `npm run lint` | **0 errors / 134 warnings**, exit 0 |
| lint against the base `a4e9ef9` | base: 0 errors / 134 warnings. Same set of warnings, rule for rule and file for file: no new warning |
| `npm test` (final tree) | **288 files: 287 passed, 1 failed; 3,073 tests: 3,072 passed, 1 failed, 0 skipped** |

The one failure is the waived macOS flake:
`tests/widget-registry.test.ts` "checks, reviews, and confirms from the
library in a browser" (a 30 s Puppeteer `waitForFunction` timeout, line 379).
The same test fails the same way on the pristine base export on this machine,
so it is not from this change.

Suite count against the base (FW-3: 285 files / 3,049 tests): the branch adds
3 files and 24 tests — the three new files (7 + 10 + 6) and one test in
`tests/mcp-fuzz.test.ts`. Nothing was removed.

Three full runs on the fix tree, each alone on the machine:

| Run | Tree | Files | Tests | The one failure |
|---|---|---|---|---|
| 1 | `93df449` | 287 passed / 1 failed | 3,072 passed / 1 failed | `tests/widget-registry.test.ts` — waived |
| 2 | `34cb359` | 287 passed / 1 failed | 3,072 passed / 1 failed | `tests/widget-registry.test.ts` — waived |
| 3 | `0e85c5d` (the branch tip with this report committed) | 287 passed / 1 failed | 3,072 passed / 1 failed | `tests/widget-registry.test.ts` — waived |

All four gates were run once more on that final tree after the report was
committed: `npm run typecheck` clean; `npm run typecheck:packages` clean;
`npm run lint` 0 errors / 134 warnings, the warning set identical to the
base's; `npm test` as in run 3. No other test failed in any of the three runs.

---

## Judgment calls

1. **#612 — the refusal and the description now say "same field".** The brief
   scopes the fix to the universe. The old sentence, "can only reuse a web
   address that is already saved on a profile", would have read as allowing a
   saved webhook URL as a base URL, so it was corrected with the rule. Tests
   pin it by substring ("already saved on a profile", "Ask page in Settings"),
   which it keeps.
2. **#626 — `ask_test` stays a live tool and gains a category, rather than
   moving to the guarded class.** The ruling says a granted token keeps the test
   path as today. Moving it to guarded would change its rate bucket (8 to 4 a
   minute) and let the speech category's own opt-out skip its dialog. A category
   on a live tool mirrors how the gated reads already work, and the existing
   grant re-checks then cover it with no new re-check code.
3. **#626 — a third enforcement point: planning.** The brief names visibility
   and the dispatch re-checks. The route also plans a call before the server
   sees it, which is where a malformed call gets the planner's answer. Without
   a change there, a token with no grant would have been told "That call is
   refused." for a tool it is not supposed to have. A category-gated live tool
   is now planned only for a token that holds it, so every refusal reads
   `Tool ask_test not found`.
4. **#626 — the rate bucket is unchanged.** A call from a token without the
   grant still spends the live bucket before it is answered as not found, as
   every refused call does and as the gated reads do. So the ninth such call
   inside a minute answers 429, not "not found". An ungranted guarded tool takes
   no bucket at all; that difference is left as it was, and not pinned.
5. **#626 — the sentence quotes the question the way other payloads are
   quoted.** Verbatim up to 80 characters, then the marked digest used since
   FW-2 (`… (N chars)`). A question may be 2,000 characters, so a silent cut
   would have hidden most of what the person is approving.
6. **#626 — an agent timing itself now needs Speech as well as Ask.** This
   follows from the ruling and is worth knowing: a token that holds only the
   Ask grant can answer questions but can no longer run the test. The README's
   Ask paragraph now says so.
7. **#626 — the Speech grant's Settings line was widened by one clause.** It
   lists what the grant lets an assistant do, so it now names testing a
   profile. It is one sentence in the existing category list, not a new
   Settings slice; no checkbox or layout changed. It still does not name the
   memory read, which was already gated and already unlisted; that is left as
   found.
8. **#610 — order of the checks in `trigger()`.** The rule must be saved, then
   the global switch is checked, then the rule's own flag. The switch comes
   first of the two flags because it outranks the other and because the runner
   reads it first; this is pinned. The rule is still looked up first because a
   missing or unreadable `actions.json` has no rules and keeps its existing
   "not saved" answer, so the stop's sentence is only ever said when a saved
   rule really was stopped by the switch.
9. **#610 — the refusal wording.** It names the emergency stop, and it is true
   in the other two ways the switch is off: a stream that never turned actions
   on, and the runner's own pause after too many actions in one minute. It says
   nothing was run and where the switch is turned back on.
10. **#610 — actions that were never turned on refuse too.** The switch reads
   off until it is first turned on. One flag means one rule, so the tool is
   refused in that state as well; this is pinned. Three existing tests relied
   on `trigger()` running in that state and now turn actions on first
   (`tests/action-desk-service.test.ts` ×2, the #477 desk test in
   `tests/mcp-fuzz.test.ts`); their assertions did not change.
11. **#610 — the MCP preflight was not changed.** An `action_trigger` call
   under the stop still opens its confirmation dialog; on Allow the desk
   refuses, the call returns that refusal as its error text, and the audit row
   records the error. The list the preflight reads has no global switch in it,
   so refusing before the dialog would have needed a new desk read. Nothing
   runs either way. Recorded for the register.
12. **#610 — the switch is read when the call arrives.** A stop pressed while
   a triggered rule's steps are already running does not halt that run, the
   same as a job the event runner has started. The runner offers no new job
   after the stop. Recorded, not changed.

---

## Files changed

| File | Change |
|---|---|
| `src/main/mcp-server.ts` | #612: `savedProfileUrls` returns one set per field and both checks read their own; refusal and `ask_profiles_save` description. #626: `screened()` plans a category-gated live tool only for a granted token; `ask_test` description |
| `src/shared/mcp-policy.ts` | #626: `LIVE_CATEGORY`; `toolCategory`, `visibleToolNames`; `McpAskTestCall` comment; the `ask_test` confirm sentence shows the question |
| `src/main/action-desk-service.ts` | #610: `trigger()` refuses while the global switch is off (`ACTIONS_OFF_REFUSAL`); comments grounding the two paths. `test()` unchanged |
| `src/shared/mcp.ts` | #626: the Speech category's Settings line |
| `tests/mcp-ask-url-fields.test.ts` | New: 7 tests for #612 |
| `tests/mcp-ask-test-grant.test.ts` | New: 10 tests for #626 |
| `tests/action-trigger-panic.test.ts` | New: 6 tests for #610 |
| `tests/mcp-fuzz.test.ts` | #610: one new test through the MCP route; the #477 desk test turns actions on first |
| `tests/action-desk-service.test.ts` | #610: two tests turn actions on first |
| `tests/mcp-policy.test.ts` | #626: the per-category visible-tool list |
| `tests/mcp-speech-persona.test.ts` | #626: two pinned sentences; Speech granted in the six `ask_test` tests |
| `tests/ask-agent-lapse.test.ts` | #626: the token holds Speech beside Ask in the two `ask_test` tests |
| `docs/design/mcp-server.md` | #612, #626, #610: the rows and lists named above, and Decision 36 |
| `README.md` | #626: the Ask test needs the Speech grant |
| `collab/WIP.md` | The claim row (first commit), later widened to name `mcp-policy.ts`, `mcp.ts`, the design note, and the README |
| `RUN-REPORT-FW-4.md` | This file |

No change to the Ask answer pipeline (memory read and write on granted paths,
lapse, board), to the grant categories, to the Settings slices, to the IPC
channels, or to the tool counts.

---

## Commits on `fix/fw4-live-class-reach`

- `4f72475` WIP: claim FW-4 live-class reach batch #612/#626/#610 (GLM 5.4 via OpenCode)
- `0192904` test: FW-4 regression tests for #612/#626/#610 (red on base a4e9ef9)
- `010e1a8` fix(mcp): FW-4 #612 — the Ask reuse gate is scoped per address field
- `c91cc7d` fix(mcp): FW-4 #626 — ask_test sits behind the speech grant
- `4af8025` fix(actions): FW-4 #610 — action_trigger honors the emergency stop
- `93df449` docs: FW-4 — catalog and design notes for #612/#626/#610; widen the WIP claim
- `34cb359` test(actions): FW-4 #610 — pin that the stop outranks the rule's own flag
- `0e85c5d` docs: FW-4 run report
- A commit after it recording the final-tree gate re-run in this file (no code change)
