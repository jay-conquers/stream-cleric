# RUN REPORT — CU3 / #938 LLM-first picking

Branch: `feat/938-llm-first-picking` (off main after CU2, base `fb15450`)
WIP code commit: `24ab70e` — `feat(highlights): LLM-first picking — model runs skip the script picker (#938)`
Not pushed; no pull request opened.

Read before starting: issue #938, its Dec 29 failure-behaviour ruling comment, and the Dec 29 18:10 MST 30–90 weighted-guide ruling comment.

---

## 1. What changed, by brief section

### Direction — the script picker stands down when a model is connected

- **One shared decision** (`src/shared/highlights-picking.ts`) decides the picker for a run: `llm` when the selection brain is `model` or `agent`, `script` when it is `none`, with a recorded user fallback always winning.
- **Runner seam** (`src/main/highlights/runner.ts`): when the decision is `llm`, the prep work is `source → transcribe`; `scan` and `shortlist` do not run. They are closed honestly as `done` with the detail **“Skipped: the model picks from the transcript.”** No `candidates.json` is written. Transcription still runs exactly as before.
- **Selection door** (`src/main/highlights/service.ts`): in LLM mode `proposeSelection` reads the run transcript directly (`transcriptProposal`), builds the timeline, asks the model for spans, validates them, sentence-snaps them, and lands them. The candidate door is not called. The old “try the span door, fall back to candidates” wrapper is gone from this path.
- **Prompt** (`src/shared/highlights-proposal.ts`): `buildSpanPrompt` now targets **30–90 seconds as the weighted guide**, with the reasoning and the explicit permission to go shorter or longer when the moment warrants it. The old “NO 90-second limit / any length ≥ 10 s” wording is replaced.
- **Review surface** (`src/renderer/components/HighlightsView.tsx`): in LLM mode the candidate cards and the candidates list are not rendered; the model/agent control, the picks list, the review, and the fallback control are the whole surface. The renderer uses the same shared decision function as the runner.

### 30–90 seconds — weighted guide only (Jay, Dec 29 18:10 MST)

- Validation does not reject a span for being outside 30–90 seconds and never force-refines it into that window. `validateProposedSpans` already had no maximum; the model door and the new agent door both pass short and long spans through.
- Sentence snapping still applies (`snapSpanToSentences`). The rendered pick is the pick the model proposed, snapped to sentence boundaries.
- The only length refusal that remains is the pre-existing **10-second media floor** (`MIN_CLIP_SEC`) from #903B, which is a structural clip floor, not the 30–90 guide. This is called out here so the boundary is explicit: a 12–28 s span and a 105–240 s span both land unchanged apart from snapping.

### Review surface reading (second open question)

- Implemented as directed: in LLM mode the picks list is the whole surface. No script candidate list is generated, and no new browse-more surface was added.

### Failure behaviour (ruled, implemented exactly)

- A model-connected call failure propagates. `proposeSelection` throws the provider/timeout/empty-reply sentence; the run is unchanged and resumable by running the step again when the provider is back.
- **No silent fallback.** The candidate door is never called from the LLM failure path.
- The page shows the surfaced error plus an explicit **“Run the script picker instead”** control. It opens a danger-styled `ConfirmDialog` (the same guardrail-lift pattern the app uses for risky settings) that explains the trade-off: the built-in picker runs, it does not use the model, and current picks stay as they are until the person chooses from the candidates.
- Confirming calls `HighlightsService.runScriptPicker`. It records `scriptFallback: true` on the manifest, reopens `scan` and `shortlist`, and runs them. The decision then reports `user-chose-script-after-failure`.
- No other code path sets `scriptFallback`.

---

## 2. The mode-decision seam and its logging

The one decision function is `decideHighlightsPicking` in `src/shared/highlights-picking.ts`:

```ts
decideHighlightsPicking({ selectionBrain, sourceCount, scriptFallback })
```

Reasons returned:

| Mode | Reason | When |
| --- | --- | --- |
| `llm` | `model-connected` | selection brain is `model` or `agent`, single-stream run |
| `script` | `no-model-connected` | selection brain is `none` |
| `script` | `user-chose-script-after-failure` | the person confirmed the fallback control |
| `script` | `compilation-keeps-script-picker` | a multi-stream compilation (see boundary below) |

The runner logs exactly this line at the start of every run:

```
highlights picking mode: <llm|script> (<reason>)
```

The selection step logs the same line again before it chooses its door, and the fallback action logs it explicitly for the run. The renderer calls the same function with the same inputs, so the page and the pipeline cannot drift apart.

**Scoped boundary (flagged):** a multi-stream compilation keeps the script pipeline in this arm. Grouped transcript-direct picking with per-source span replies is not built here; the existing grouped candidate prompt stays untouched. The decision names that case honestly (`compilation-keeps-script-picker`) instead of pretending no model is connected. Single-stream runs — the case from run 6ab8783d — are LLM-first.

---

## 3. MCP outcome

**Built, not stopped.** The MCP piece was small enough to implement fully:

- **`highlights_transcript_read`** (`src/shared/mcp-tools.ts`, `src/shared/mcp-policy.ts`, `src/main/mcp-server.ts`, `src/main/mcp-service.ts`, `src/main/assistant-desk.ts`, `src/main/highlights/service.ts`):
  - registered as a run-scoped read in `READ_TOOL_NAMES`, `HIGHLIGHTS_READ_TOOL_NAMES`, and `HIGHLIGHTS_RUN_READ_TOOL_NAMES`;
  - takes `{ runId, page? }`; `page` is a whole number from 1, clamped to the run’s page count;
  - returns 60 segments per page with `page`, `pageCount`, `hasMore`, `durationSec`, and each segment’s `startSec`, `endSec`, and scrubbed/capped `text`;
  - a multi-stream run labels each segment with `sourceKey` and the source’s display name;
  - no file path, no media bytes, no key. The shared redactor rebuilds every segment.
- **Agent span proposals** (`src/shared/mcp-policy.ts`, `src/main/mcp-server.ts`, `src/main/highlights/service.ts`):
  - `highlights_proposal_submit` / `highlights_proposal_revise` accept `spans: [{ startSec, endSec, reason }]` as an alternative to `candidateIds` for a selection step;
  - the planner shapes and bounds them (at most 10, reasons scrubbed, no 30–90 length rule);
  - the service passes them through the **same** `validateProposedSpans` and `snapSpanToSentences` as an in-app model reply, then lands them with the agent as author;
  - multi-stream agent spans are refused with a plain sentence (compilations keep the candidate-id path).
- Docs: `docs/design/mcp-server.md` gained the transcript read row and the span alternative in the proposal-submit row.

---

## 4. Existing tests changed and why

| Test file | Change | Why |
| --- | --- | --- |
| `tests/highlights-span.test.ts` | Replaced the “any length / NO 90-second limit” prompt assertions with “Aim for 30 to 90 seconds” and “weighted guide, not a hard limit”. | The prompt is now the ruled weighted guide (#938 18:10 MST). |
| `tests/highlights-span-door.test.ts` | Updated prompt-kind detection to the new span system line; renamed the two fallback tests to assert a loud stop with **only** the span call and no candidate call; changed the log assertion from `span door:` to `transcript door:`. | The span door no longer falls back to the candidate door; a failure must surface and stop. |
| `tests/highlights-model.test.ts` | Added `scriptFallback: true` to the run fixture; changed the two-call span→candidate expectation to one candidate call. | This suite exercises the unchanged **script** candidate door. Under #938 a model-connected run without the deliberate fallback is LLM-first and has no candidate list, so the fixture records the script choice explicitly. |
| `tests/mcp-highlights-agent.test.ts` | Added `scriptFallback: true` to the run fixture; changed three two-call expectations to one candidate call. | Same reason: this suite exercises the script candidate door and the agent candidate-id submissions. |
| `tests/mcp.test.ts` | Catalog count 37 reads → 38, total 124 → 125. | The new transcript read is one more read tool. |
| `tests/window-ipc.test.ts` | Added `app:highlights-run-script-picker` to the highlights channel group; channel count 244 → 245. | The explicit fallback control needs its own IPC channel. |
| `tests/mcp-highlights-suite.test.ts` | Added a `highlightsTranscript` desk double and the new transcript-read test. No existing assertions changed. | Proves the new read’s paging, scrubbing, no-path rule, and policy listing. |

---

## 5. New proving tests and red-on-base evidence

New file `tests/highlights-938-llm-first.test.ts` (8 tests):

1. `skips scan and shortlist when the decision is LLM-first, and leaves no candidate list`
   - Asserts transcript exists, `scan.json` and `candidates.json` do not, both skipped steps are `done` with the skip detail, and the report says the run is ready for the model.
2. `keeps today’s script pipeline when no model is connected`
   - Asserts `scan.json` and `candidates.json` exist and the steps carry no skip detail.
3. `states 30–90 seconds as a weighted guide, not a hard limit`
   - Asserts the prompt text.
4. `accepts a <30s and a >90s span unchanged apart from sentence snapping`
   - 12–28 s and 105–240 s pass `parseSpanReply` with no issues; snapping produces 10–30 s and 100–250 s.
5. `shapes spans in the planner without a 30–90 length rule`
   - `planMcpCall` accepts the same short and long spans.
6. `lands an agent’s short and long spans through the same validation and snapping`
   - Parks the run for the agent, submits spans, asserts snapped picks and agent authorship.
7. `stops loudly on a model failure and never runs the script picker`
   - One model call, rejection surfaced, no `selection.json`, no `candidates.json`, no `scan.json`.
8. `runs the script picker only on the user’s explicit fallback action`
   - After the failure, the explicit call sets `scriptFallback`, runs `shortlist`, and writes `candidates.json`.

New transcript-read test in `tests/mcp-highlights-suite.test.ts`:
- first page 60 segments, `pageCount 2`, `hasMore true`, source labels present, no `/Users/alice`;
- page 2 has 10 segments and `hasMore false`;
- page 0 refuses with the plain sentence; an extra argument refuses;
- the three policy lists contain the tool and `toolClass` is `read`.

### Red-on-base run

Base worktree at `fb15450` (the commit before this branch), with only the new test file and the updated MCP suite copied in:

```
tests/highlights-938-llm-first.test.ts
  × skips scan and shortlist when the decision is LLM-first, and leaves no candidate list
  × states 30–90 seconds as a weighted guide, not a hard limit
  × shapes spans in the planner without a 30–90 length rule
  × lands an agent’s short and long spans through the same validation and snapping
  × stops loudly on a model failure and never runs the script picker
  × runs the script picker only on the user’s explicit fallback action
  ✓ keeps today’s script pipeline when no model is connected
  ✓ accepts a <30s and a >90s span unchanged apart from sentence snapping

tests/mcp-highlights-suite.test.ts -t "reads the transcript"
  × reads the transcript in bounded pages with no path, and lists the tool as a read
```

The two green-on-base cases are expected: the no-model pipeline is deliberately unchanged, and the base span validator already had no maximum, so the 30–90 enforcement that was removed lived in the prompt and the service fallback, which tests 1 and 5–8 cover. Every behavior this arm adds is red on base.

---

## 6. Gates run (exact commands and results)

All run from `/Users/jaredmooring/cleanup-wave-20261229` on `feat/938-llm-first-picking`.

| Command | Result |
| --- | --- |
| `npm run typecheck` | **exit 0**, no output |
| `npm run typecheck:packages` | **exit 0**, no output |
| `npm run lint` | **exit 0**, 135 warnings / 0 errors (ratchet 136) |
| `npm test` | **4246 passed / 1 failed** of 4247; the one failure is `tests/rvc-runtime.test.ts` “surfaces received and total bytes from the runtime while downloading” (20,012 ms timeout), the standing macOS rvc download-progress flake. Re-ran that file alone: **28/28 passed** in 660 ms. |
| `npm test -- tests/highlights-938-llm-first.test.ts` | 8/8 passed |
| `npm test -- tests/highlights-938-llm-first.test.ts tests/highlights-span-door.test.ts tests/highlights-span.test.ts tests/highlights-model.test.ts tests/mcp-highlights-agent.test.ts tests/mcp-highlights-suite.test.ts tests/mcp.test.ts tests/window-ipc.test.ts` | 225/225 passed |

No push, no PR, no tag, no release.

---

## 7. What the next agent must not undo

- Do not re-introduce a silent candidate-door fallback from the LLM selection path.
- Do not enforce 30–90 seconds in validation or force-refine a span into it. The prompt is the only place that window lives.
- Keep the 10-second media floor distinct from the 30–90 guide.
- Keep the mode decision in `decideHighlightsPicking` and keep both the runner and the renderer calling it.
- The script picker remains the no-model path and the deliberate fallback; it must keep working unchanged.
