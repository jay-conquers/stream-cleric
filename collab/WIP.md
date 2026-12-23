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
| Muse (Phase 1 wave) | feat/500-stream-info | src/main/mcp-server.ts, src/shared/mcp-tools.ts, src/main/mcp-service.ts, src/main/assistant-desk.ts, tests/mcp* | #500: stream_info_read + category_search (both read class) — desk seam to the stream-info service; tags reconciled with live_values_read. | 2026-12-23 |
| Muse (Phase 1 wave) | feat/501-connect-ux | src/renderer/components/McpSettings.tsx, scripts/mcp-stdio.mjs, electron-builder.yml, docs/design/mcp-server.md, tests/mcp* | #501: Copy client config button (reveal-flow token only), shim bundled in app resources + real path in Settings, shim residuals (timeout, stale session, win32 token-file check, port-squat bearer verification), D7 doc amendments. | 2026-12-23 |
