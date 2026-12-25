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
| V4 Pro (ollama-cloud/deepseek-v4-pro) | `sa/2-widget-binding` | `src/main/overlay-tickets.ts`, `src/main/server.ts`, `src/main/widget-host.ts`, `src/main/stages/chat.ts`, `src/main/redeems/combined-overlay.ts`, `src/overlay/layout.ts`, `src/shared/widget-ticket-shell.ts` (new), `tests/overlay-widget-binding.test.ts` (new) | SA-2: widget instance binding — pre-mint widget tickets at layout send, host stamp verification, shell stamp/hold/refresh/swallow, doc no-data check seam | 2026-12-24 |
| V4 Pro (ollama-cloud/deepseek-v4-pro) | `sa/1f-audit-fixes` | `src/main/overlay-auth.ts`, `src/main/overlay-tickets.ts`, `src/main/server.ts`, `src/shared/redact.ts`, `src/main/runtime-core.ts`, `src/shared/durable-write.ts`, `tests/overlay-socket-auth.test.ts`, `tests/redact-text.test.ts`, `tests/durable-write.test.ts`, `tests/fw6-overlay-desktop.test.ts`, `docs/design/socket-auth-ember-audit-sa1.md`, `RUN-REPORT-SA-1F.md` | SA-1F: land the six Ember-audit fixes + should-fixes for the SA-1 ticket core; then SA-1F send-back 1 (writeAtomically tmp-name race). | 2026-12-24 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-463-blocked-words-resurrect` | `src/main/blocked-words.ts`, `src/main/runtime-bot.ts`, `src/main/tts/builtin.ts`, `src/main/stages/chat.ts`, `tests/blocked-words-resurrect.test.ts` | #463: stop a cleared shared blocked word from coming back through a stale consumer copy or a later speech save; regression test. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-464b-execstack-path` | `src/main/highlights/whisper-execstack.ts`, `src/main/highlights/whisper-runtime.ts`, `src/main/highlights/whisper-paths.ts`, `tests/whisper-execstack.test.ts` | #464 follow-up: find the installed ctranslate2 libraries under the real `<env>/python/…` tree; fixture mirrors the provisioned layout. | 2026-12-23 |
