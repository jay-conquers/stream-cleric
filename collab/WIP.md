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
| Flash (ollama-cloud/deepseek-v4.1-flash) | `walkthrough-fix/w2-space-layout` | `src/renderer/styles.css`, `src/renderer/components/SettingsView.tsx`, `src/renderer/components/settings/IntegrationsSection.tsx`, `src/renderer/components/HighlightsView.tsx`, `src/renderer/components/ChatOverlayView.tsx`, `src/renderer/components/OverlayCanvas.tsx`, related tests | W2 #692: space & layout pass — settings full-height sections (#18), Highlights advanced disclosure (#11) + recordings cap (#13), Overlay canvas/list side-by-side (#7) + header pairings (#8), Integrations reorg (#19a). Layout only. | 2026-12-25 |
| V4 Pro (ollama-cloud/deepseek-v4-pro) | `walkthrough-fix/w1-dashboard-grid` | `src/shared/dashboard.ts`, `src/renderer/components/DashboardView.tsx`, `src/renderer/styles.css`, `tests/dashboard.test.ts`, `tests/fixtures/config/settings-*.expected.json` | W1 #692: Android-widget-style dashboard grid — per-panel square/wide sizing, drag-and-drop reorder, chat-side choice. Layout only. | 2026-12-25 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-463-blocked-words-resurrect` | `src/main/blocked-words.ts`, `src/main/runtime-bot.ts`, `src/main/tts/builtin.ts`, `src/main/stages/chat.ts`, `tests/blocked-words-resurrect.test.ts` | #463: stop a cleared shared blocked word from coming back through a stale consumer copy or a later speech save; regression test. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-464b-execstack-path` | `src/main/highlights/whisper-execstack.ts`, `src/main/highlights/whisper-runtime.ts`, `src/main/highlights/whisper-paths.ts`, `tests/whisper-execstack.test.ts` | #464 follow-up: find the installed ctranslate2 libraries under the real `<env>/python/…` tree; fixture mirrors the provisioned layout. | 2026-12-23 |
