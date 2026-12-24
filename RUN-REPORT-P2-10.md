# Run report — P2-10 (#538): the Highlights suite over MCP

Branch `feat/538-highlights-suite`, cut from `main` at `a995cf5`. Claim
commit first, then feature, tests, docs, and this report. **Not pushed and
no PR opened**; the coordinator reviews, pushes, and opens it with
"Closes #538".

## Commits

| Commit | What |
|---|---|
| `40968ee` | `chore(collab): claim P2-10 highlights suite (#538)` |
| `40d14d1` | `feat(mcp): P2-10 highlights run lifecycle over MCP (#538)` |
| `4658f21` | `test(mcp): cover the P2-10 highlights suite, states, and redaction (#538)` |
| `eec6e5b` | `docs(mcp): record the P2-10 highlights catalog, states, and decision (#538)` |
| this file | `docs(p2-10): run report` |

`highlights_export` is **not built**: issue #451 is still open, and the
brief admits export only after it lands. No publish step was invented.

## Files changed

- `collab/WIP.md` — the claim row (kept until the coordinator merges).
- `src/shared/mcp-tools.ts` — the 21 names, the read descriptions, the
  highlights types and field-by-field redactors, the audit row types.
- `src/shared/mcp-policy.ts` — the category map, the 13 action planners,
  the run-id read planner, the confirm sentences, the model-target detail,
  the spend disclosure, the title-line bound, the candidate-id shape.
- `src/shared/mcp.ts` — the catalog warning (600 characters), the
  Highlights category label and detail, and the Deletes detail.
- `src/main/mcp-server.ts` — the desk interface, the read path, source and
  candidate id derivation, both state checkpoints, the dispatch cases,
  confirm detail, prior/result state, public results, and descriptions.
- `src/main/mcp-service.ts` — `boundDesk` now forwards the whole
  `McpReadDesk` interface. **Disclosed side fix:** 29 methods from P2-7,
  P2-8, P2-8B, and P2-9 were missing from this seam, so those tools were
  registered but could not reach the desk through `McpService`. The
  highlights suite exercises a read and a write through the repaired seam.
- `src/main/assistant-desk.ts` — one optional `highlights` dependency and
  the desk methods over the shared service.
  `src/main/runtime.ts` — wires that dependency to `this.highlights()`.
- `src/main/highlights/service.ts` — two public entries: `candidateList`
  (the persisted shortlist without frames, for id resolution) and
  `describeModel` (the connection label and model a model call will use).
- `docs/design/mcp-server.md` — the 8 read rows, 6 live rows, 7 guarded
  rows, the category table, the audit paragraph, the counts, the warning,
  and Decision 32.
- `tests/mcp-highlights-suite.test.ts` — 16 tests: reads and hostile path
  fixtures, every action's wrong states at both checkpoints, the render
  gate, selection resolution/order, spend disclosure, audit before/after,
  and the `McpService` seam.
- `tests/mcp.test.ts`, `tests/mcp-policy.test.ts`, `tests/mcp-fuzz.test.ts`
  — counts, warning phrases, category placement, and the write-tool fuzz
  shapes.
- `RUN-REPORT-P2-10.md` — this report.

## Catalog and classification

No tool changed class during grounding. `highlights_export` is deferred,
and no tool exists for auto-approve, auto-post, publishing, or the P2-11
agent answerer.

| Class | Tool | Category |
|---|---|---|
| Read | `highlights_runs_read` | — |
| Read | `highlights_run_read` | — |
| Read | `highlights_sources_read` | — |
| Read | `highlights_candidates_read` | — |
| Read | `highlights_selection_read` | — |
| Read | `highlights_proposal_read` | — |
| Read | `highlights_review_read` | — |
| Read | `highlights_settings_read` | — |
| Live | `highlights_run_start` | — |
| Live | `highlights_run_cancel` | — |
| Live | `highlights_run_retry` | — |
| Live | `highlights_review_start` | — |
| Live | `highlights_review_render` | — |
| Live | `highlights_thumbnail_generate` | — |
| Guarded | `highlights_selection_save` | Highlights |
| Guarded | `highlights_propose_selection` | Highlights |
| Guarded | `highlights_titles_draft` | Highlights |
| Guarded | `highlights_review_approve` | Highlights |
| Guarded | `highlights_review_reject` | Highlights |
| Guarded | `highlights_thumbnail_choose` | Highlights |
| Guarded | `highlights_run_discard` | Deletes |

Counts after this batch: **36 Read + 8 Local + 28 Live + 43 Guarded = 115**
across the four classes, plus the two Ask-session tools. The design doc,
`tests/mcp.test.ts`, and the fuzz enumeration all assert the same numbers.

Grounding moved one presentation fact, not a class: the existing category
label "Mark highlights" became **"Edit highlights"**, because the category
now gates run lifecycle and model calls, not just a marker. `highlights_marker`
stays Local and outside the category, as before.

## Run states each action accepts

Every action re-reads its state before the dialog and again immediately
before dispatch. A run that changes state while the dialog is open refuses
at the second check; the app's own entries also enforce their transitions.

| Tool | Accepted state (both checkpoints) |
|---|---|
| `highlights_run_start` | No run yet. The `sourceId` must name a file in the current recordings listing. |
| `highlights_run_cancel` | Run status `running`. |
| `highlights_run_retry` | Run status `failed` or `interrupted`. |
| `highlights_run_discard` | A terminal run that has a delivery report. `running` refuses with "Cancel this run before discarding it." |
| `highlights_review_start` | Review `draft`, with at least one saved pick. |
| `highlights_review_render` | Review `approved` **only** (the D4 gate). |
| `highlights_review_approve` | Review `in-review` only. |
| `highlights_review_reject` | Review `in-review` or `approved`. |
| `highlights_selection_save` | Review `draft`; every candidate id resolves against that run's shortlist. |
| `highlights_propose_selection` | Review `draft`, with a non-empty shortlist. |
| `highlights_titles_draft` | Review `draft`, with at least one saved pick. |
| `highlights_thumbnail_generate` | Any review state (`draft`, `in-review`, `approved`, `rendered`), with at least one saved pick. |
| `highlights_thumbnail_choose` | Any review state, and the named option's thumbnail exists. |

Reads have no state or confirmation. The render gate is closed: no path
reaches the final render except `highlights_review_approve` from
`in-review` (which moves to `approved` and then renders) or
`highlights_review_render` from `approved`. `highlights_review_start`
renders previews only; that is the app's review step, not the final reel.

## Judgment calls

- **Ids, never paths.** A source id is the first 16 hex characters of the
  SHA-256 of the exact saved path, resolved against the current listing at
  both checkpoints; it changes if the file moves. A candidate id is the
  same hash of the run id and its start/end, resolved against the persisted
  shortlist at both checkpoints. A candidate is never picked twice; an
  empty id list clears the picks, which is the app's own save semantics.
- **Candidate transcript bound.** The candidates view applies no cap of its
  own; it joins every overlapping segment. The only transcript bound in the
  engine is `SELECTION_EXCERPT_MAX` (900), the per-candidate excerpt the
  selection prompt sends, so the read uses that bound. It is scrubbed with
  `scrubPublicText`; frame bytes become `hasFrame: true/false`.
- **Sources have no duration.** `HighlightsSourceFile` carries `name`,
  `path`, `sizeBytes`, `modifiedAt`, and `hasSignals`; it has no duration
  field. The read carries size and the recorded time (`recordedAt` from
  `modifiedAt`) and does **not** invent a duration. The folder is a
  set/not-set flag, and the listing's own cannot-read note is carried as
  `note` after scrubbing.
- **Settings flags.** The two offer-seen flags (`autoPrepareOfferSeen`,
  `reelBuildOfferSeen`) are UI state and are excluded, as the brief asked.
  Grounding agrees: nothing else reads them through a settings surface.
  `sourceFolder` is set/not-set only and is not settable in this batch;
  `whisperModel`, `autoPrepare`, and the two model links are read. No tool
  changes `autoPrepare`.
- **Content authoring is draft-only.** `highlights_selection_save`,
  `highlights_propose_selection`, and `highlights_titles_draft` refuse once
  the review has started. The window permits editing picks later; this
  surface is deliberately stricter so an approved or previewed cut cannot
  have its content swapped underneath it.
- **Thumbnails.** The app's generate entry only requires picks and may run
  in any review state; this surface matches that, and choose only requires
  that the option file exists. **There is no logo path argument.** The
  window's logo picker is a native file dialog; the app renders with no
  logo when none is chosen, and the tool description says so. Title lines
  are scrubbed and capped at 200 (the review inputs carry no maxLength; the
  titling artifact keeps its lines at 120).
- **Spend disclosure.** The propose and titles confirm sentences end with
  "This spends your model money." and name the resolved connection label
  and model when `describeModel` can resolve the saved link. If no
  connection resolves, the sentence still names the spend and says the app
  does not know the connection.
- **No auto-post/auto-approve setting exists.** Grounding found only
  `autoPrepare` (start a prep run when an OBS recording stops) and the
  review state machine; render and approval never auto-run. No tool in this
  batch changes either, and the report names this here because the brief
  asked.
- **Audit shape.** `highlights_selection_save` records `{runId, pickIds}`
  before and after, with null where a saved range names no candidate.
  Run actions record `{runId, status, step}` before and after;
  `highlights_run_discard` records that row before and `after: null`.
  Review actions record `{runId, state, chosenThumbnail}` before and after.
  `highlights_propose_selection` records the same pick-id pair after
  resolving the model's saved selection. `highlights_titles_draft` records
  neither field: it changes neither the selection nor the review, and the
  kept call and summary already name the draft. No audit row or argument
  carries a path.
- **No new IPC channels.** The channel count stays 215; the tools ride the
  app's existing runtime entries.

## Stop conditions

None triggered, so nothing was routed around:

- Every view was redactable without a path crossing. Source paths, run
  artifacts, candidate frames, review outputs, previews, thumbnails, and
  the settings folder are all absent from results, confirm sentences, and
  audit rows.
- Every action is state-checkable at dispatch with the desk's own entries
  (`highlightsRun`, `highlightsReview`, `highlightsSources`,
  `highlightsCandidateList`). A changed state refuses before dispatch.
- No path starts a render without approval. The final render refuses from
  every state except `approved`, and only `approve` (from `in-review`)
  transitions into it.
- No token, grant, confirmation-plumbing, or rate-limit code was touched,
  and no part of #451 or P2-11 was built.

## Gates (final tree)

```
$ npm run typecheck
> stream-cleric@0.38.0 typecheck
> tsc --noEmit
exit=0

$ npm run typecheck:packages
> stream-cleric@0.38.0 typecheck:packages
> tsc --noEmit -p tsconfig.packages.json
exit=0

$ npm run lint
> stream-cleric@0.38.0 lint
> oxlint --max-warnings 136
... 135 warning lines ...
exit=0
```

Lint summary: **0 errors / 135 warnings** (the ratchet allows 136).

```
$ npm test
 Test Files  1 failed | 268 passed (269)
      Tests  1 failed | 2737 passed (2738)
   Start at  20:30:48
```

The one failure is the known `tests/rvc-helper.test.ts` ("does not wire the
helper into speech or the page"): this machine's `python3` is 3.9, and
`helper/rvc/rvc_errors.py` uses `str | None`. The waived
`tests/widget-registry.test.ts` browser timeout failed in the first full
run of this tree (`2 failed | 2736 passed`) and passed in this final run,
which is the documented macOS flake.

Both were verified against the base: a detached worktree at `main`
(`a995cf5`, `node_modules` linked) ran those two files and failed
identically — `rvc-helper` with the same Python 3.9 `TypeError`, and
`widget-registry` with the same 30 s `waitForFunction` timeout
(`2 failed | 49 passed (51)`). No other failure appeared.

## Model and cost

DeepSeek V4.1 Flash via OpenCode, one run, no coordinator send-backs. The
session cost was not metered in this environment; the work used the
existing MCP patterns (P2-6 media ids, P2-8 preflights, P2-9 read
redactors) without a GLM first pass, because the security decisions and
the state table were fixed in the brief.

## Final act-without-asking warning

Exactly **600 characters** of the 600 cap, one paragraph:

> It can post in chat, speak in your voice/persona's, change overlay layouts/scene map/widgets/goals/timers, ban/timeout/delete, toggle Shield Mode, poll start/end, run actions, webhooks (new: Settings allowance), create/edit actions/commands/timers/sounds/hooks/redeems, toggle actions, edit alerts, test alerts/redeems/hooks/clips/Ask, edit title/category/tags, change settings/blocked words/volumes, clear memory, answer Ask aloud, start/cancel/retry/discard highlight runs, review/approve reel, draft titles with AI, no confirmation. Leave this off unless you trust this assistant with the channel.

Every power named before is still named. The compression folded the verbs
into slash lists and moved the volumes into the settings list, then named
the four new powers: starting/cancelling/retrying/discarding highlight
runs, reviewing/approving a reel, and drafting titles with AI. The
phrase-pinning test in `tests/mcp.test.ts` is updated to this wording and
still asserts the 600-character cap.
