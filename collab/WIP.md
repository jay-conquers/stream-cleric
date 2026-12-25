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
| Flash (ollama-cloud/deepseek-v4.1-flash) | `walkthrough-fix/w4-functional` | `src/shared/desk-tabs.ts`, `src/renderer/components/EventsView.tsx` / `EventAlertsView.tsx`, `src/renderer/components/VoiceView.tsx`, `src/renderer/components/ChatOverlayView.tsx`, `src/renderer/components/HighlightsView.tsx`, related tests | W4 #692 functional fixes: #9 Alerts default + rename to "Alerts & Rewards", #15 Voice tabs on top, #5 Chat-look live preview, #14 Highlights Runs above Recordings + Moments failed note. | 2026-12-25 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `walkthrough-fix/w3-copy-tooltips` | `src/renderer/components/ChatOverlayView.tsx`, `src/renderer/components/EventAlertsView.tsx` / `EventsView.tsx`, `src/renderer/components/HighlightsView.tsx`, `src/renderer/components/AskView.tsx`, `src/renderer/components/settings/IntegrationsSection.tsx`, new `SupportSection.tsx`, `src/renderer/settings-form.ts`, `src/renderer/components/SettingsView.tsx`, related tests | W3 #692: copy & tooltip pass — audio-pane summary+title pattern (#6), Custom actions purpose line (#10), Highlights folder field tooltips (#12), Ask disclaimer (#16), Donations → its own Support / Donations section (#19b). Copy/move only. | 2026-12-25 |
| V4 Pro (ollama-cloud/deepseek-v4-pro) | `walkthrough-fix/w1-dashboard-grid` | `src/shared/dashboard.ts`, `src/renderer/components/DashboardView.tsx`, `src/renderer/styles.css`, `tests/dashboard.test.ts`, `tests/fixtures/config/settings-*.expected.json` | W1 #692: Android-widget-style dashboard grid — per-panel square/wide sizing, drag-and-drop reorder, chat-side choice. Layout only. | 2026-12-25 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-463-blocked-words-resurrect` | `src/main/blocked-words.ts`, `src/main/runtime-bot.ts`, `src/main/tts/builtin.ts`, `src/main/stages/chat.ts`, `tests/blocked-words-resurrect.test.ts` | #463: stop a cleared shared blocked word from coming back through a stale consumer copy or a later speech save; regression test. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-464b-execstack-path` | `src/main/highlights/whisper-execstack.ts`, `src/main/highlights/whisper-runtime.ts`, `src/main/highlights/whisper-paths.ts`, `tests/whisper-execstack.test.ts` | #464 follow-up: find the installed ctranslate2 libraries under the real `<env>/python/…` tree; fixture mirrors the provisioned layout. | 2026-12-23 |
