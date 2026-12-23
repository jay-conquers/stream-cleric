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
| Muse (Phase 1 wave) | feat/497-shield-set | src/main/mcp-server.ts, src/shared/mcp-tools.ts, src/shared/mcp-policy.ts, src/main/mcp-service.ts, src/main/assistant-desk.ts, tests/mcp* | #497: shield_set guarded (moderation) tool — desk seam to Runtime.setShieldMode, before/after shield state in audit. | 2026-12-23 |
| Muse (Phase 1 wave) | fix/495-confirm-clock-margins | tests/mcp-write.test.ts | #495 follow-up: widen the confirm-clock queue test margins (confirmMs 1,000 → 3,000, answer delay 0.6 → 0.5 window; assertions unchanged) — the staged timing timed out on loaded CI runners (PR #513 ubuntu, PR #516 windows). Tests only. | 2026-12-23 |
| Muse (Phase 1 wave) | feat/498-tts-speak | src/main/mcp-server.ts, src/shared/mcp-tools.ts, src/shared/mcp-policy.ts, src/main/mcp-service.ts, src/main/assistant-desk.ts, src/shared/mcp.ts, tests/mcp* | #498: tts_speak (live) + tts_pause/tts_resume (local) — desk seam to Runtime.ttsInject/ttsCommand; MCP_ACT_WARNING gains the voice case. | 2026-12-23 |
