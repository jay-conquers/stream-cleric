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
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-463-blocked-words-resurrect` | `src/main/blocked-words.ts`, `src/main/runtime-bot.ts`, `src/main/tts/builtin.ts`, `src/main/stages/chat.ts`, `tests/blocked-words-resurrect.test.ts` | #463: stop a cleared shared blocked word from coming back through a stale consumer copy or a later speech save; regression test. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `qa/fix-464b-execstack-path` | `src/main/highlights/whisper-execstack.ts`, `src/main/highlights/whisper-runtime.ts`, `src/main/highlights/whisper-paths.ts`, `tests/whisper-execstack.test.ts` | #464 follow-up: find the installed ctranslate2 libraries under the real `<env>/python/…` tree; fixture mirrors the provisioned layout. | 2026-12-23 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `highlights-prefs/633` | `src/shared/highlights.ts`, `src/shared/highlights-proposal.ts`, `src/main/highlights/service.ts`, `src/shared/mcp-tools.ts`, `src/shared/mcp-policy.ts`, `src/main/mcp-server.ts`, `src/renderer/components/HighlightsView.tsx`, `tests/` | #633: one shared AI preferences field threaded into both prompt builders, a settings UI, and a guarded MCP read/write under the existing highlights grant. | 2026-12-25 |
| Flash (ollama-cloud/deepseek-v4.1-flash) | `fix/clips-heartbeat-race` | `src/shared/durable-write.ts`, `src/main/highlights/runner.ts`, `src/main/highlights/job-store.ts`, `tests/highlights-clips.test.ts` (+ regression test) | #443 machinery: quiesce in-flight heartbeat writes and make a deleted run directory a benign ENOENT, with a deterministic interleaving regression test. | 2026-12-25 |
| Muse (send-back) | `fix/ap2-hl6` | `src/main/highlights/upload.ts`, `src/main/highlights/service.ts`, `src/main/highlights/review.ts`, `src/shared/durable-write.ts`, `tests/highlights-publish.test.ts`, `tests/durable-write.test.ts`, `tests/highlights-clip-session.test.ts`, `NOTES-BF2.md` | BF2-SB1: the five Ember-audit items (F1 probe reconciliation, F2 initiation anchor, F3 lane-coalesce guard, Q2 persisted title, F5 delete writeReview) + red/green evidence in NOTES-BF2. | 2026-12-27 |
| DeepSeek V4 Pro (ollama-cloud/deepseek-v4-pro) | `fix/ap2-clips` | `src/main/twitch/helix.ts`, `src/main/highlights/clips.ts`, `src/main/highlights/runner.ts`, `tests/highlights-ap2-clips.test.ts`, `tests/helix.test.ts`, `NOTES-BF1.md` | BF1 send-back: page the reconciliation listing (Major 1), abort-recheck reconcile + stamp loops (Minor 2), widen clock slack to 300 s (Minor 1). Committed, not merged. | 2026-12-27 |
