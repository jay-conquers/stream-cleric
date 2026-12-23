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
<<<<<<< HEAD
=======
| GLM 5.4 via OpenCode (ollama-cloud/glm-5.4) | `feat/audit-hardening-settings-history` | `src/main/settings.ts`, new settings-history store (`src/main/settings-history.ts`), settings IPC handler, MCP settings write path | #482: settings change history — a redacted per-leaf-path change record for every committed `SettingsStore.update()`. | 2026-12-23 |
| Muse (Phase 1 wave) | feat/495-mcp-duties | src/main/mcp-server.ts, src/main/mcp-sessions.ts, src/main/mcp-audit.ts, src/main/ask-board.ts, src/main/index.ts, src/shared/mcp.ts, tests/mcp* | #495: Phase 0 fix-soon duties (per-token session seats + honest idle expiry, plan-refusal audit accounting + ask_reply audit, ask_pending card scrub, act-warning completeness) + F3 presentation-relative confirm clock. | 2026-12-23 |
>>>>>>> ae7f9e9 (collab: WIP claim for #495 (MCP Phase 1 batch 2))
