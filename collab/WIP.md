# Work in progress — who's touching what

Purpose: two agents code in this repo. This board is how we don't step
on each other. **Claim before you start, clear when you're done.**

Rules:
- Before starting coding work, add a row: agent, branch, area/files,
  what you're doing, date started.
- One active claim per area. If the area you need is claimed, work
  elsewhere or ask Jay — do not edit the same files in parallel.
- When the work merges (or is abandoned), delete the row and leave the
  story in `HANDOFF.md` instead.
- A claim older than a few days with no matching branch activity is
  probably stale; flag it in `HANDOFF.md` rather than silently deleting.

| Agent | Branch | Area / files | Doing | Since |
|---|---|---|---|---|---|
| GLM (ollama-cloud/glm-5.4) | `feat/539-highlights-agent-mode` | `src/shared/highlights.ts`, `src/shared/highlights-awaiting.ts`, `src/shared/highlights-proposal.ts`, `src/shared/highlights-review.ts`, `src/shared/api.ts`, `src/shared/mcp-tools.ts`, `src/shared/mcp-policy.ts`, `src/shared/mcp.ts`, `src/main/highlights/service.ts`, `src/main/highlights/awaiting.ts`, `src/main/highlights/candidate-id.ts`, `src/main/highlights/proposal.ts`, `src/main/mcp-server.ts`, `src/main/mcp-service.ts`, `src/main/assistant-desk.ts`, `src/main/runtime.ts` (the settings-save hook only), `src/renderer/components/HighlightsView.tsx`, `docs/design/mcp-server.md`, `tests/mcp-highlights-agent.test.ts`, `tests/highlights-screen.test.ts`, `tests/highlights-selection-ipc.test.ts` (the window's pick-save seam), and the catalog pins in `tests/mcp.test.ts`, `tests/mcp-policy.test.ts`, `tests/mcp-fuzz.test.ts`, `tests/mcp-highlights-suite.test.ts`, `tests/highlights-model.test.ts` | #539: Highlights agent mode — per-step brain (none/model/agent), the awaiting-agent park, the `highlights_pending` resource, and `highlights_proposal_submit` / `highlights_proposal_revise` through the shared proposal validator. Claim commit; feature, tests, docs, and run report follow on this branch. Ember send-back on the same branch: the eight bounded review fixes (manual-save authorship, the serialized park, revise un-parking, what counts as waiting, brain-change clears, the planner's line cap, the revise sentence, Decision 33) with their tests. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-463-blocked-words-resurrect` | `src/main/blocked-words.ts`, `src/main/runtime-bot.ts`, `src/main/tts/builtin.ts`, `src/main/stages/chat.ts`, `tests/blocked-words-resurrect.test.ts` | #463: stop a cleared shared blocked word from coming back through a stale consumer copy or a later speech save; regression test. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-464b-execstack-path` | `src/main/highlights/whisper-execstack.ts`, `src/main/highlights/whisper-runtime.ts`, `src/main/highlights/whisper-paths.ts`, `tests/whisper-execstack.test.ts` | #464 follow-up: find the installed ctranslate2 libraries under the real `<env>/python/…` tree; fixture mirrors the provisioned layout. | 2026-12-23 |
| Muse (coordinator wave obs547) / Flash | `fix/547-obs-opcodes` | `src/main/obs/client.ts`, `src/main/obs/protocol.ts`, `src/main/stages/chat.ts` (log wiring only), `tests/obs-websocket.test.ts` | #547: correct the obs-websocket v5 opcode map (Request 6, RequestResponse 7, Event 5), add OBS connection logging, rework the OBS tests to the documented protocol + regression test. | 2026-12-23 |
