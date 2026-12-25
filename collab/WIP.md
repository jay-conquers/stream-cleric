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
| Flash (ollama-cloud/deepseek-v4.1-flash) | `sa/3-page-plumbing` | `src/main/server.ts`, `src/main/stages/chat.ts`, `src/main/redeems/*`, `src/main/widget-host.ts`, `src/overlay/*`, `src/shared/overlay-*`, `src/renderer/*overlay*`, `tests/overlay-*` | SA-3: page plumbing (document auth, sentinel tickets, client sockets, recovery, keyed URLs, Rotate) then the enforcement flip as the final commit | 2026-12-24 |
| V4 Pro (ollama-cloud/deepseek-v4-pro) | `sa/2f-audit-fixes` | `src/main/widget-host.ts`, `src/main/server.ts`, `src/main/stages/chat.ts`, `src/main/redeems/combined-overlay.ts`, `src/overlay/layout.ts`, `src/shared/widget-ticket-shell.ts`, `src/main/overlay-tickets.ts`, `docs/design/socket-auth.md`, `tests/overlay-widget-binding.test.ts` | SA-2F: Ember audit fixes (F1-F4, F6-F8) for the SA-2 widget binding | 2026-12-24 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-463-blocked-words-resurrect` | `src/main/blocked-words.ts`, `src/main/runtime-bot.ts`, `src/main/tts/builtin.ts`, `src/main/stages/chat.ts`, `tests/blocked-words-resurrect.test.ts` | #463: stop a cleared shared blocked word from coming back through a stale consumer copy or a later speech save; regression test. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-464b-execstack-path` | `src/main/highlights/whisper-execstack.ts`, `src/main/highlights/whisper-runtime.ts`, `src/main/highlights/whisper-paths.ts`, `tests/whisper-execstack.test.ts` | #464 follow-up: find the installed ctranslate2 libraries under the real `<env>/python/…` tree; fixture mirrors the provisioned layout. | 2026-12-23 |
