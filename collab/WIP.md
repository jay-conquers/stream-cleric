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
| Flash (ollama-cloud/deepseek-v4.1-flash) | `bot-phase2/editor` | `src/renderer/components/BotView.tsx`, `src/renderer/styles.css`, `tests/bot-subtabs.test.ts` | #698 BP2-B (R8): basic/Advanced command editor, per-user cooldown + aliases fields, clickable Variables helper. | 2026-12-25 |
| V4 Pro (ollama-cloud/deepseek-v4-pro) | `bot-phase2/counters` | `src/shared/bot-model.ts`, `packages/bot/src/{engine,config,change-log,bot-chat}.ts`, `src/renderer/components/BotView.tsx`, `tests/{bot,bot-service,bot-subtabs}.test.ts` | #698 BP2-C (R25): counter command type — `counter` flag, `counterSet` decision, mod `+`/`-`/`= N` adjustments, editor checkbox + row meta. | 2026-12-25 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `bot-phase2/tts-ask-config` | `src/renderer/components/BotView.tsx`, `src/renderer/styles.css`, `tests/bot-subtabs.test.ts` | #698 BP2-D (R10): !tts and !ask configuration rows in Commands → Default (Voice commands group), same stores as the Voice pages. | 2026-12-25 |
