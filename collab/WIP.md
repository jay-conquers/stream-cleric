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
| Flash (ollama-cloud/deepseek-v4.1-flash) | `feat/584-phase3-closeout` | Phase 3 closeout sweep: `src/shared/{mcp-tools,mcp-policy,mcp}.ts`, `src/main/{mcp-server,mcp-service,assistant-desk}.ts`, `src/shared/{ask-ai,bot-invoke,redeems}.ts`, README Assistants, `tests/{mcp,ask,highlights,redeem}*.test.ts`, `collab/WIP.md`, `RUN-REPORT-P3-7.md` | #584: duty sweep over the Phase 3 MCP surface, P3-4 deviation verify-as-is, final `MCP_ACT_WARNING` re-read, README Assistants refresh, WIP rows resolved. | 2026-12-24 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-463-blocked-words-resurrect` | `src/main/blocked-words.ts`, `src/main/runtime-bot.ts`, `src/main/tts/builtin.ts`, `src/main/stages/chat.ts`, `tests/blocked-words-resurrect.test.ts` | #463: stop a cleared shared blocked word from coming back through a stale consumer copy or a later speech save; regression test. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-464b-execstack-path` | `src/main/highlights/whisper-execstack.ts`, `src/main/highlights/whisper-runtime.ts`, `src/main/highlights/whisper-paths.ts`, `tests/whisper-execstack.test.ts` | #464 follow-up: find the installed ctranslate2 libraries under the real `<env>/python/…` tree; fixture mirrors the provisioned layout. | 2026-12-23 |
| GLM (ollama-cloud/glm-5.4) | `feat/580-bot-command-invoke` | Stage A edits only `DESIGN-P3-3.md`. Stage B (after the design review; surface identified by grounding): bot engine command surface `packages/bot/src/{engine,bot-chat,service,quotes,http}.ts`; `src/shared/{bot-invoke (new),mcp-policy,mcp-tools,mcp}.ts`; MCP invoke tool surface `src/main/{mcp-server,mcp-service,assistant-desk,runtime,runtime-bot,account-desk-service,bot-remote}.ts`; the matching tests. | #580 `bot_command_invoke`: Stage A grounding + design note (no production code); Stage B build follows the Ember design review. | 2026-12-24 |
