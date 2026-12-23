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
|---|---|---|---|---|
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-463-blocked-words-resurrect` | `src/main/blocked-words.ts`, `src/main/runtime-bot.ts`, `src/main/tts/builtin.ts`, `src/main/stages/chat.ts`, `tests/blocked-words-resurrect.test.ts` | #463: stop a cleared shared blocked word from coming back through a stale consumer copy or a later speech save; regression test. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-464b-execstack-path` | `src/main/highlights/whisper-execstack.ts`, `src/main/highlights/whisper-runtime.ts`, `src/main/highlights/whisper-paths.ts`, `tests/whisper-execstack.test.ts` | #464 follow-up: find the installed ctranslate2 libraries under the real `<env>/python/…` tree; fixture mirrors the provisioned layout. | 2026-12-23 |
| Muse (Phase 1 wave) | feat/494-mcp-categories-lastused | src/shared/mcp.ts, src/shared/mcp-policy.ts, src/main/mcp-store.ts, src/main/mcp-service.ts, src/main/mcp-server.ts, src/renderer/components/McpSettings.tsx, tests/mcp* | #494: D5 grant categories (speech/highlights/overlays/botconfig/settings/safety) + token lastUsedAt + Settings display. | 2026-12-23 |
| GLM 5.4 (ollama-cloud/glm-5.4) | `feat/audit-hardening-ask-highlights` | `src/main/ask-history.ts` (new), `src/main/ask-service.ts`, `src/shared/ask-ai.ts`, `src/main/highlights/run-index.ts` (new), `src/main/highlights/job-store.ts`, `src/main/highlights/runner.ts`, `src/main/highlights/service.ts`, `src/shared/highlights.ts`, `tests/ask-history.test.ts`, `tests/ask-service.test.ts` (cleanup order only), `tests/highlights-run-index.test.ts` | Audit hardening PR 4: #486 Ask persistent history (`ask-history.json`, ring 1,000) + #485 Highlights aggregate index (`highlights-index.json`, cap 500). No UI, no IPC. | 2026-12-23 |
| Muse (Phase 1 wave) | feat/495-mcp-duties | src/main/mcp-server.ts, src/main/mcp-sessions.ts, src/main/mcp-audit.ts, src/main/ask-board.ts, src/main/index.ts, src/shared/mcp.ts, scripts/mcp-stdio.mjs, docs/design/mcp-server.md, tests/mcp* | #495: Phase 0 fix-soon duties (per-token session seats + honest idle expiry, plan-refusal audit accounting + ask_reply audit, ask_pending card scrub, act-warning completeness) + F3 presentation-relative confirm clock. Coordinator send-back applied: the confirm clock at any queue depth (arrival backstop only), an incomplete ask_reply recorded as a refusal, shim recovery from a swept session. | 2026-12-23 |
