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
| Muse | claude/audit-moderation-runtime | src/main/runtime-core.ts, src/main/twitch/helix.ts, src/shared/unban-requests.ts, src/renderer/components/BlockedTermsPanel.tsx, tests (desk-moderation, helix, unban-requests) | Hardening audit fixes 02-M1, 02-M4, 02-L3, 02-L4, 02-L5, 02-L6: honest/merge-safe moderation refreshes, paged-list dedupe+truncation, trailing refresh, write-response fallback, in-flight resolve/remove guards | 2026-12-15 |
| Muse | claude/audit-dashboard-renderer | src/renderer/components/StreamInfoCards.tsx, QuickPollPanel.tsx, DashboardView.tsx, src/shared/dashboard.ts, src/renderer/App.tsx, tests/dashboard*.test.ts | Hardening audit Wave E: 01-L1 editor draft protection, 01-L3 quick-poll announce restore, 01-L4 per-value layout parsing, 01-I1 setup titles filtered by enabled platforms, 01-I2 shared settings-save sequence | 2026-12-15 |
| Muse | claude/audit-dashboard-honesty | src/shared/dashboard.ts, src/main/live-readings-service.ts, src/main/obs/client.ts, src/main/runtime-chat.ts, tests (dashboard, live-readings-service, obs-websocket) | Hardening audit fixes 01-M2 (muted alerts fail readiness), 01-M3 (OBS health staleness watchdog), 01-L2 (OBS pending-request sweep) | 2026-12-15 |
| Muse | claude/audit-rumble-parser | src/shared/rumble/ (api.ts, chat.ts, poll.ts redirect validator), tests/rumble-poll.test.ts | Hardening audit Wave E: parser collection ceilings (03-L1), gift video-id fidelity (03-L2), URL port/userinfo rejection in both validators (03-L3), 64-bit chat line ids (03-L4), missing totals read as unknown (03-I1) | 2026-12-15 |
| Muse | claude/audit-rumble-poller | src/shared/rumble/poll.ts, src/shared/capped-response.ts, src/main/runtime-core.ts (publishRumble only), tests/rumble-poll.test.ts | Hardening audit 03 fixes: poll fetch/body timeout (M1), generation-check in-flight polls + prompt restart retry (M2/I2), re-seed on re-enable (M3), emit rumble-poll ok:false on error (M4) | 2026-12-15 |
| Muse | claude/audit-speech-lifecycle | src/main/tts/piper-pool.ts, src/main/tts/builtin.ts, src/main/tts/builtin-queue.ts, src/main/stages/chat.ts (stop only), tests/piper-pool.test.ts, tests/tts-speak.test.ts | Hardening audit fixes 04-M2/L1/L2 (Piper pool idle timer, busy-slot protection, temp-wav cleanup), 05-L7/L10/I2 (prepare-ahead prune, preview key device, shared raw offer type). PR opened, not merged — Jay merges. | 2026-12-15 |
| Muse | claude/audit-ask-hygiene | src/shared/ask-ai.ts, src/main/ask-service.ts, src/renderer/components/AskView.tsx, ask tests | Hardening audit Wave E: Ask hygiene fixes 04-L3–L7 + 04-small-1 (answer intake normalisation, reasoning-token pricing, independent persona rolls, memory cap clamps, cooldown refunds, delete-character leave guard) | 2026-12-15 |
| Muse | claude/audit-ask-freshness | ask-service.ts, stages/chat.ts (speakAsk, convertCharacter), tts/builtin.ts, tts/builtin-queue.ts | Audit Wave D: 04-M1 Ask freshness re-checked at speech dequeue + 05-I1 convertCharacter uses shared characterEngineReady | 2026-12-15 |
| Muse | claude/audit-ask-delivery | src/main/ask-service.ts, src/main/close-prompt.ts, src/main/index.ts, tests/ask-service.test.ts, tests/close-prompt.test.ts | Audit 04-M3 (observe Ask fallback delivery before keeping cooldown) + 04-M4 (late close-prompt answer re-arms/closes) | 2026-12-15 |
| Muse | claude/audit-rvc-deadline | src/main/tts/rvc-helper.ts, src/main/tts/character-voice-service.ts, tests/rvc-helper.test.ts | Audit 05-M2/L3/L6: one wall-clock deadline per line (startup + retry charged), inspection-slow lines count toward breaker via service missedBudget, temp-wav write inside cleanup try | 2026-12-15 |
| Muse | claude/audit-rvc-close-drain | src/main/tts/rvc-helper.ts, tests/rvc-helper.test.ts | Audit 05-L8: drain the RVC helper queue on close() so queued work fails fast instead of respawning the helper | 2026-12-15 |
| Muse | claude/audit-voice-registry | src/main/tts/character-voices.ts, src/main/ipc/character-voice.ts, src/main/stages/chat.ts, tests/character-voices.test.ts | Audit fixes 05-M5/L1/L2/L11/I4: failure-safe zip re-unpack, index mtime in inspection validity + stability gate, intra-batch import conflicts, keep-existing wording | 2026-12-15 |
| Muse | claude/audit-rvc-runtime-lifecycle | src/main/tts/rvc-runtime.ts, src/main/tts/rvc-install-support.ts, src/main/stages/chat.ts, tests/rvc-runtime.test.ts | Hardening audit fixes 05-M3/M4/L4/L5/L9: complete remove sweep, helper quiesce hook, stranded base-model hold recovery, variant-aware free-space check, download size cap, pure view() | 2026-12-15 |
| Muse | claude/audit-python-safeload | helper/rvc/rvc_safe_load.py, helper/rvc/tests/test_safe_load.py | Audit Wave D fixes 05-M1 (OOM passthrough), 06-M2 (storage-size ceiling), 06-L3 (load walked bytes) | 2026-12-15 |
| Muse | claude/audit-drop-directml | rvc-release.ts, character-voice.ts, rvc-runtime/install-support/installed, engine.py, TtsView, locks, character-voice docs/tests | Remove the experimental DirectML voice engine variant (audit H2, Jay's 2026-12-15 decision) | 2026-12-15 |
| Muse | claude/audit-torch-2-10 | src/shared/rvc-release.ts, helper/rvc/locks/, character-voice docs/tests | Bump every shipped character-voice engine variant to PyTorch 2.10.0 for CVE-2026-24747 (stacked on claude/audit-drop-directml) | 2026-12-15 |
| Muse | claude/audit-h1-helper-root | src/main/tts/rvc-helper.ts, src/main/stages/chat.ts, tests/rvc-runtime.test.ts | Fix audit H1: production passes the tts parent dir as the helper's runtime root, so the installed engine under tts/rvc is never found; rename the option to engineRoot, pass tts/rvc, add a production-wiring test | 2026-12-15 |
| Muse | claude/audit-helper-robustness | helper/rvc/rvc_index.py, helper/rvc/rvc_helper.py, helper/rvc/engine.py, helper/rvc/tests/test_protocol.py | Hardening-audit fixes 06-M1 (index bounds), 06-L1 (stdin line cap), 06-L2 (NaN clamp), 06-L6 (voice LRU mtime_ns), 06-L7 (broader _oom), 06-I1-notes (HuBERT negative cache) | 2026-12-15 |
