# BRIEF CU3 — #938 LLM-first picking (Flash; the big arm)

Repo: ~/cleanup-wave-20261229, branch `feat/938-llm-first-picking` off main AFTER CU2 (#937) merges — coordinator sequences this. Read issue #938 AND its ruling comment (failure behaviour) in full before starting.

## Direction (Jay, ruled)
When a model is connected — in-app LLM **or** an external agent over MCP — the heuristic script picker does NOT run: no scan→shortlist→candidates shaping. Transcription still runs (it is how the model reads the stream); sentence/silence snapping data is infrastructure, not picking.
The model pulls clips **straight from the transcript**: spans with a one-line reason each (today's proposal output shape already has reasons).

## Implemented readings of the two open questions (coordinator-directed; flag in your report)
1. **30–90s is a WEIGHTED GUIDE, not enforcement (Jay ruled Dec 29, 18:10 MST)**: the proposal prompt targets 30–90s as the strong default, with the reasoning stated in the prompt; the model may go shorter or longer when the moment warrants — "if a clip is good but needs less or more time, let it happen." Validation must NOT reject a span for length alone and must NOT force-refine a span into the window. Out-of-window spans are accepted as the model proposed them (sentence snapping still applies, per #937's no-silent-disagreement principle — the pick shown is the pick rendered).
2. **Review surface in LLM mode**: the picks list (the model's picks) is the whole surface — the script candidate list is not generated and not shown. No new browse-more surface in this arm.

## Failure behaviour (RULED — implement exactly)
Model connected but the call fails/unavailable mid-run: the run STOPS LOUDLY — plain surfaced failure, run waits (resumable when the model is back). It must NEVER silently fall back to the script picker. At the failure point, offer the user an explicit control: "Run the script picker instead" — the fallback engages ONLY on that deliberate user action. Mirror the existing guardrail-lift patterns in the codebase for how such a choice is presented.

## Mode selection
- No model connected → today's script-picker pipeline, unchanged.
- Model connected → transcript → model proposal → validation/refinement → review (picks only).
Keep the mode decision in ONE place in the pipeline (runner/service seam), logged with its reason (model connected / not connected / user-chose-script-after-failure) — diagnosability is a house bar.

## MCP piece (inventory done by coordinator — build only this)
Existing MCP surface already has: highlights_propose_selection, highlights_proposal_submit, highlights_proposal_revise, highlights_selection_save, highlights_candidates_read (per-candidate excerpts only), run/review reads and controls. MISSING: any way for an external agent to read the full transcript — candidates_read only exposes bounded excerpts, and in LLM-first mode there are no candidates. Add ONE read tool `highlights_transcript_read` following the existing read-tool pattern exactly (registration, policy/read lists, scrubbing, no file paths), returning the run's transcript in bounded pages/chunks the agent can walk. Wire agent-submitted proposals through the same validation as in-app proposals (no length-based rejection or forced refinement — 30–90s is a prompt-level guide only, per Jay's ruling). If you find this is NOT small in the actual code, STOP, write what you found into the run report, and ship the in-app path only.

## Tests
- Pipeline: model connected → shortlist/candidates never invoked (spy/seam test); no model → script path unchanged.
- Validation: spans outside 30–90s are accepted as proposed (no rejection, no forced refinement for length alone); a test proves a <30s and a >90s model span both survive validation unchanged apart from sentence snapping.
- Failure: model call fails → run stops with surfaced failure, script picker NOT run; explicit user fallback action → script picker runs.
- MCP: transcript read returns paged transcript, no paths; policy lists include it as a read tool.
Full suite + typecheck. Commit WIP at milestones on the branch; do NOT push/open PR.

## Must-nots
Do not delete or degrade the script picker. Do not change #903 picker constants. Do not silently fall back anywhere. Do not touch thumbnail/designer/publish-panel code (other arms).
