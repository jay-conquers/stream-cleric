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
| Flash (ollama-cloud/deepseek-v4.1-flash) | `highlights-prefs/633` | `src/shared/highlights.ts`, `src/shared/highlights-proposal.ts`, `src/main/highlights/service.ts`, `src/shared/mcp-tools.ts`, `src/shared/mcp-policy.ts`, `src/main/mcp-server.ts`, `src/renderer/components/HighlightsView.tsx`, `tests/` | #633: one shared AI preferences field threaded into both prompt builders, a settings UI, and a guarded MCP read/write under the existing highlights grant. | 2026-12-25 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `clip-pull/cp-1` | `src/shared/scopes.ts`, `src/renderer/settings-form.ts`, `src/renderer/components/settings/AccountsSection.tsx`, `src/main/twitch/helix.ts`, `tests/helix.test.ts`, `tests/settings-screen.test.ts`, `tests/moderation.test.ts` | #443 CP-1: clips scope, Accounts per-scope line, and four typed Helix clip/VOD methods. | 2026-12-25 |
| (deepseek-v4-pro) | `clip-pull/cp-2` | `src/shared/highlights-signals.ts`, `src/main/highlights/recorder.ts`, `src/main/highlights/sessions.ts` (new), `src/main/highlights/service.ts`, `src/main/stages/chat.ts`, `src/main/runtime.ts`, `src/main/mcp-server.ts`, `tests/` | #443 CP-2: bucket slicing (B1), stream-gated sessions + archive store + VOD binding. | 2026-12-25 |
| (deepseek-v4-pro) | `clip-pull/cp-3` | `src/shared/highlights.ts`, `src/main/highlights/job-store.ts`, `src/main/highlights/runner.ts`, `src/main/highlights/run-index.ts`, `src/main/highlights/job-state.ts`, `src/main/highlights/auto-prepare.ts`, `src/main/highlights/auto-delete.ts`, `src/main/highlights/export.ts`, `src/main/highlights/service.ts`, `src/shared/mcp-tools.ts`, `src/renderer/components/HighlightsView.tsx`, `tests/` | #443 CP-3: JobManifest v2 surgery — discriminated source, v1 upconvert, `clips` step, full consumer migration. | 2026-12-25 |
| (deepseek-v4-pro) | `clip-pull/cp-4` | `src/main/highlights/service.ts`, `src/main/highlights/sessions.ts`, `src/main/highlights/runner.ts`, `src/shared/highlights.ts`, `src/shared/mcp-policy.ts`, `src/shared/mcp-tools.ts`, `src/main/mcp-server.ts`, `src/main/mcp-service.ts`, `src/main/assistant-desk.ts`, `src/main/ipc/highlights.ts`, `src/shared/api.ts`, `src/preload/index.ts`, `tests/` | #443 CP-4: `startClipSession`, signals-only twitch-vod prep, MCP `highlights_run_start` session payload, `app:highlights-start-session` IPC, post-approval selection gate. | 2026-12-25 |
| (deepseek-v4-pro) | `clip-pull/cp-5` | `src/main/twitch/helix.ts`, `src/main/highlights/clips.ts` (new), `src/main/highlights/runner.ts`, `src/main/highlights/job-store.ts`, `src/main/highlights/job-state.ts`, `src/main/highlights/sessions.ts`, `src/main/highlights/service.ts`, `src/main/highlights/source.ts`, `src/main/runtime.ts`, `src/shared/highlights.ts`, `src/shared/highlights-review.ts`, `tests/` | #443 CP-5: the clips step — create → confirm → download → transcribe, report-gated machinery amendment, approve gate + re-ensure, VOD title binding. | 2026-12-25 |
| Muse Ember | `clip-pull/cp-5` | `src/main/highlights/clips.ts`, `src/main/highlights/runner.ts`, `tests/highlights-clips.test.ts`, `tests/highlights-clips-geometry.test.ts`, `RUN-REPORT-CP5.md` | #443 CP-5 SB2: host validation (initial + every hop), serialize cross-sequence joins, transfer abort/deadline windows, poll-error abort + ready-record reset nits (continuation of the cp-5 row above). | 2026-12-25 |
