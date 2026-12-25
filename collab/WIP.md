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
| Flash (ollama-cloud/deepseek-v4.1-flash) | `bot-phase6/log-view` | `src/shared/bot-snapshot.ts`, `packages/bot/src/service.ts`, `src/renderer/components/BotLogView.tsx` (new), `src/renderer/components/BotView.tsx`, `src/renderer/components/bot-library.tsx`, `tests/bot-log-view.test.ts` (new), `tests/bot-change-log.test.ts`, `tests/bot-subtabs.test.ts` | BP6-B / R24: one searchable, time-ordered Activity view over the bot log, platform mod log, and config change audit. | 2026-12-25 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `bot-phase6/quotes` | `src/renderer/components/BotView.tsx`, `tests/bot-subtabs.test.ts`, `tests/bot-library-error.test.ts` | BP6-A / R23: Quotes becomes a third Commands sub-view (Custom / Default / Quotes); move the quotes UI out of the stacked position. | 2026-12-25 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-463-blocked-words-resurrect` | `src/main/blocked-words.ts`, `src/main/runtime-bot.ts`, `src/main/tts/builtin.ts`, `src/main/stages/chat.ts`, `tests/blocked-words-resurrect.test.ts` | #463: stop a cleared shared blocked word from coming back through a stale consumer copy or a later speech save; regression test. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-464b-execstack-path` | `src/main/highlights/whisper-execstack.ts`, `src/main/highlights/whisper-runtime.ts`, `src/main/highlights/whisper-paths.ts`, `tests/whisper-execstack.test.ts` | #464 follow-up: find the installed ctranslate2 libraries under the real `<env>/python/…` tree; fixture mirrors the provisioned layout. | 2026-12-23 |
