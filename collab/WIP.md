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
| Flash (ollama-cloud/deepseek-v4.1-flash) | `fix/465-qa-nits` | `src/renderer/components/ObsConnectionForm.tsx`, `src/renderer/components/bot-library.tsx` + bot view, `src/renderer/components/AskView.tsx`, `src/renderer/components/McpSettings.tsx`, whisper retry path if it lands | #465 QA nits 1–5, each fixed or dispositioned | 2026-12-24 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-463-blocked-words-resurrect` | `src/main/blocked-words.ts`, `src/main/runtime-bot.ts`, `src/main/tts/builtin.ts`, `src/main/stages/chat.ts`, `tests/blocked-words-resurrect.test.ts` | #463: stop a cleared shared blocked word from coming back through a stale consumer copy or a later speech save; regression test. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-464b-execstack-path` | `src/main/highlights/whisper-execstack.ts`, `src/main/highlights/whisper-runtime.ts`, `src/main/highlights/whisper-paths.ts`, `tests/whisper-execstack.test.ts` | #464 follow-up: find the installed ctranslate2 libraries under the real `<env>/python/…` tree; fixture mirrors the provisioned layout. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `fix/556-speech-liveness` | `src/overlay/tts.ts` + new speech socket policy module, `src/main/server.ts`, `src/shared` ping helper, `src/main/tts/builtin.ts`, related tests | #556 speech socket liveness (heartbeat/reconnect), server logging of speech-overlay connect/disconnect and no-listener speech lines. | 2026-12-24 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `fix/447-reconcile-settle` | `src/main/highlights/job-store.ts`, `tests/highlights-job.test.ts` (+ highlights-run-index tests if the index is touched) | #447: settle review/render steps left `running` by a crash mid-step at reconcile. | 2026-12-24 |
