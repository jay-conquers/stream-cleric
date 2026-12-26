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
| Flash (ollama-cloud/deepseek-v4.1-flash) | `hl6/433-ui` | `src/renderer/components/HighlightsView.tsx`, `src/renderer/components/settings/AccountsSection.tsx`, `src/renderer/components/OptionalCountPrompt.tsx`, `src/renderer/components/SettingsView.tsx`, `src/renderer/components/settings/settings-context.ts`, `tests/` | #433 Batch 2: publish UI, dual thumbnail picks, YouTube upload-allow prompt (renderer only) | 2026-12-25 |
| DeepSeek V4 Pro (ollama-cloud) | `hl6/433` | `src/shared/platform/youtube-scope.ts`, `youtube-upload.ts` (new), `src/shared/optional-counts.ts`, `src/main/youtube/desk.ts`, `src/shared/youtube/desk-state.ts`, `src/shared/highlights-review.ts`, `src/main/highlights/{upload,service}.ts`, `src/main/runtime.ts`, `src/shared/api.ts`, `src/main/assistant-desk.ts`, `src/main/ipc/highlights.ts`, `src/preload/index.ts`, `tests/` | #433 Batch 1: Highlights upload core (BYO YouTube resumable upload + thumbnails.set + publish) | 2026-12-25 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-463-blocked-words-resurrect` | `src/main/blocked-words.ts`, `src/main/runtime-bot.ts`, `src/main/tts/builtin.ts`, `src/main/stages/chat.ts`, `tests/blocked-words-resurrect.test.ts` | #463: stop a cleared shared blocked word from coming back through a stale consumer copy or a later speech save; regression test. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-464b-execstack-path` | `src/main/highlights/whisper-execstack.ts`, `src/main/highlights/whisper-runtime.ts`, `src/main/highlights/whisper-paths.ts`, `tests/whisper-execstack.test.ts` | #464 follow-up: find the installed ctranslate2 libraries under the real `<env>/python/…` tree; fixture mirrors the provisioned layout. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `highlights-prefs/633` | `src/shared/highlights.ts`, `src/shared/highlights-proposal.ts`, `src/main/highlights/service.ts`, `src/shared/mcp-tools.ts`, `src/shared/mcp-policy.ts`, `src/main/mcp-server.ts`, `src/renderer/components/HighlightsView.tsx`, `tests/` | #633: one shared AI preferences field threaded into both prompt builders, a settings UI, and a guarded MCP read/write under the existing highlights grant. | 2026-12-25 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `fix/clips-heartbeat-race` | `src/shared/durable-write.ts`, `src/main/highlights/runner.ts`, `src/main/highlights/job-store.ts`, `tests/highlights-clips.test.ts` (+ regression test) | #443 machinery: quiesce in-flight heartbeat writes and make a deleted run directory a benign ENOENT, with a deterministic interleaving regression test. | 2026-12-25 |
