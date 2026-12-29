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
| Flash (ollama-cloud/deepseek-v4.1-flash) | `feat/903b-llm-door` | `src/shared/highlights-timeline.ts` (new), `src/shared/highlights-proposal.ts`, `src/shared/highlights-shortlist.ts` (exports), `src/main/highlights/{service,runner}.ts` (exports), `src/renderer/components/HighlightsView.tsx`, `src/renderer/styles.css`, `tests/highlights-{timeline,span,span-door,model,screen}.test.ts` | #903B: LLM span door with timeline, act summaries, refinement, taste examples, review span bar/split — branch complete, awaiting coordinator audit/merge. | 2026-12-28 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `fix/dashboard-directional` | `src/renderer/components/DashboardView.tsx`, `tests/dashboard-layout-editor.test.ts` | #911: swap the mirrored Chat Left/Right pair so each button sits on the side it selects; audit the layout editor for other directional pairs | 2026-12-28 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `fix/publish-thumbnails` | `src/shared/platform/youtube-api.ts`, `src/shared/platform/youtube-upload.ts`, `src/main/highlights/{upload,service,review,export}.ts`, `src/shared/highlights-{render,review}.ts`, `src/renderer/components/HighlightsView.tsx`, `tests/{highlights-publish,youtube-publish-identity,youtube-upload,highlights-render,highlights-review-service}.test.ts` | PR1 #912/#916/#917: publish thumbnail fixes (VOD identification listing, thumbnail retry + reasons, distinct VOD picker options) | 2026-12-28 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `fix/transcription-setup-feedback` | `src/shared/highlights.ts`, `src/main/highlights/service.ts`, `src/renderer/components/HighlightsView.tsx`, `tests/highlights-transcription-setup.test.ts`, `tests/highlights-screen.test.ts` | #906: report and show a settled transcription setup state, including already-set-up — branch complete, awaiting coordinator audit/merge | 2026-12-27 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `fix/shortlist-natural-windows` | `src/shared/highlights-shortlist.ts`, `tests/highlights-shortlist.test.ts` | Batch H2 #902: expand too-short snapped windows to neighbouring transcript segment boundaries instead of padding every candidate to exactly 10s — branch complete, awaiting coordinator audit/merge. | 2026-12-27 |
| V4 Pro (ollama-cloud/deepseek-v4-pro) | `fix/ap2-2b-hl6` | `src/main/highlights/{service,upload}.ts`, `src/shared/{platform/youtube-scope,highlights-review}.ts`, `src/main/mcp-server.ts`, `src/renderer/components/SettingsView.tsx`, `tests/{youtube-upload,highlights-publish,highlights-ms7,highlights-review-service,mcp-highlights-export}.test.ts` | AP2-2B: #791–#795 (HL6 publish integrity) | 2026-12-27 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-463-blocked-words-resurrect` | `src/main/blocked-words.ts`, `src/main/runtime-bot.ts`, `src/main/tts/builtin.ts`, `src/main/stages/chat.ts`, `tests/blocked-words-resurrect.test.ts` | #463: stop a cleared shared blocked word from coming back through a stale consumer copy or a later speech save; regression test. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-464b-execstack-path` | `src/main/highlights/whisper-execstack.ts`, `src/main/highlights/whisper-runtime.ts`, `src/main/highlights/whisper-paths.ts`, `tests/whisper-execstack.test.ts` | #464 follow-up: find the installed ctranslate2 libraries under the real `<env>/python/…` tree; fixture mirrors the provisioned layout. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `highlights-prefs/633` | `src/shared/highlights.ts`, `src/shared/highlights-proposal.ts`, `src/main/highlights/service.ts`, `src/shared/mcp-tools.ts`, `src/shared/mcp-policy.ts`, `src/main/mcp-server.ts`, `src/renderer/components/HighlightsView.tsx`, `tests/` | #633: one shared AI preferences field threaded into both prompt builders, a settings UI, and a guarded MCP read/write under the existing highlights grant. | 2026-12-25 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `fix/clips-heartbeat-race` | `src/shared/durable-write.ts`, `src/main/highlights/runner.ts`, `src/main/highlights/job-store.ts`, `tests/highlights-clips.test.ts` (+ regression test) | #443 machinery: quiesce in-flight heartbeat writes and make a deleted run directory a benign ENOENT, with a deterministic interleaving regression test. | 2026-12-25 |
