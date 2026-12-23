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
| Flash via OpenCode (ollama-cloud/deepseek-v4.1-flash) | `feat/audit-hardening-relay-log` | `packages/relay`, `tests/relay-log.test.ts` | #487: give the relay a persistent rotating log (secret-presence startup summary; webhook signature, public-key, client auth/connect/drop, buffer-cap, and donation accept/reject log points). | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-463-blocked-words-resurrect` | `src/main/blocked-words.ts`, `src/main/runtime-bot.ts`, `src/main/tts/builtin.ts`, `src/main/stages/chat.ts`, `tests/blocked-words-resurrect.test.ts` | #463: stop a cleared shared blocked word from coming back through a stale consumer copy or a later speech save; regression test. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-464b-execstack-path` | `src/main/highlights/whisper-execstack.ts`, `src/main/highlights/whisper-runtime.ts`, `src/main/highlights/whisper-paths.ts`, `tests/whisper-execstack.test.ts` | #464 follow-up: find the installed ctranslate2 libraries under the real `<env>/python/…` tree; fixture mirrors the provisioned layout. | 2026-12-23 |
| GLM 5.4 via OpenCode (ollama-cloud/glm-5.4) | `feat/audit-hardening-bot-log` | `packages/bot` (bot-state, service, store), bot test files | Audit hardening PR 3: #483 mod log cap 1,000 + persisted `bot-log.json` + before/after; #488 `bot-changes.json` change record at the mutation layer with hook-URL path redaction. | 2026-12-23 |
| GLM 5.4 via OpenCode (ollama-cloud/glm-5.4) | `feat/audit-hardening-settings-history` | `src/main/settings.ts`, new settings-history store (`src/main/settings-history.ts`), settings IPC handler, MCP settings write path | #482: settings change history — a redacted per-leaf-path change record for every committed `SettingsStore.update()`. | 2026-12-23 |
