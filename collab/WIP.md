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
| Flash (ollama-cloud/deepseek-v4.1-flash) | `bot-phase3/checklist` | `src/renderer/components/BotView.tsx`, `tests/bot-subtabs.test.ts` | #704 Batch D: the first-run setup checklist (R5) at the top of the Commands tab — four steps derived from existing state, no new persistence. | 2026-12-25 |
| (me) | `bot-phase3/regulars` | `src/shared/bot-model.ts`, `src/shared/bot-snapshot.ts`, `src/shared/bot-invoke.ts`, `src/shared/mcp-policy.ts`, `src/shared/mcp-tools.ts`, `packages/bot/src/{config,values,engine,chat-hook,bot-chat,bot-editing,change-log,service,http}.ts`, `src/main/{runtime-bot,account-desk-service,bot-remote,ipc/bot}.ts`, `src/shared/api.ts`, `src/preload/index.ts`, renderer `{BotView,bot-hooks,bot-editors,bot-library}.tsx`, tests + golden fixtures | #704 Batch C: the Regulars list (R14) — `BotFile.regulars`, `UserLevel "regular"`, filter `exemptRegulars`/`blacklistExemptRegulars`, `saveRegulars` save path. | 2026-12-25 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `bot-phase3/preset` | `src/shared/protection.ts`, `src/shared/bot-model.ts`, `packages/bot/src/config.ts`, `src/renderer/components/BotView.tsx`, `tests/protection.test.ts`, `tests/bot-service.test.ts`, `tests/bot-subtabs.test.ts` | #704 Batch B: the Off / Light / Standard / Strict / Custom protection preset (R12) on the Moderation tab. | 2026-12-25 |
| (open) | `bot-phase3/moderation` | `src/renderer/components/BotView.tsx`, `src/renderer/components/bot-library.tsx`, `src/renderer/App.tsx`, `tests/bot-subtabs.test.ts`, `tests/safety-rail.test.ts` | #704 Batch A: full Moderation tab (R11) + uniform filter shape (R13). | 2026-12-25 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-463-blocked-words-resurrect` | `src/main/blocked-words.ts`, `src/main/runtime-bot.ts`, `src/main/tts/builtin.ts`, `src/main/stages/chat.ts`, `tests/blocked-words-resurrect.test.ts` | #463: stop a cleared shared blocked word from coming back through a stale consumer copy or a later speech save; regression test. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-464b-execstack-path` | `src/main/highlights/whisper-execstack.ts`, `src/main/highlights/whisper-runtime.ts`, `src/main/highlights/whisper-paths.ts`, `tests/whisper-execstack.test.ts` | #464 follow-up: find the installed ctranslate2 libraries under the real `<env>/python/…` tree; fixture mirrors the provisioned layout. | 2026-12-23 |
