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
| Ember (meta/muse-ember-1.1) via OpenCode | `feat/472-chat-recent-lockdown` | `src/main/server.ts`, `src/main/mcp-service.ts`, tests | #472 D7 lockdown: token-gate GET /api/chat/recent behind MCP tokens, redacted shape. | 2026-12-23 |
| Ember (meta/muse-ember-1.1) via OpenCode | `feat/476-dispatch-grant-recheck` | `src/main/mcp-server.ts`, tests | #476 (G1): re-check grants at dispatch; refuse batch bodies. | 2026-12-23 |
| Ember (meta/muse-ember-1.1) via OpenCode | `feat/477-confirm-sentences` | `src/shared/mcp-policy.ts`, `src/main/mcp-server.ts`, `src/main/runtime-chat.ts`, `src/main/action-desk-service.ts` (`src/main/actions` trigger path), tests | #477 (G2): confirm sentences name what is being approved; planners refuse embedded URLs; moderation target scrubbed of Cf; disabled action rules cannot be triggered. | 2026-12-23 |
| Ember (meta/muse-ember-1.1) via OpenCode | `feat/474-mcp-fuzz-suite` | tests only | #474 (F4): MCP policy fuzz enumeration + chat-injection fixture. | 2026-12-23 |
