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
| Muse (wave 399-fp16) | feat/399-fp16-toggle | Speech settings + RVC helper: src/shared/tts-builtin.ts, src/main/tts/rvc-helper.ts, src/main/stages/chat.ts, src/renderer/components/TtsView.tsx, helper/rvc/ | Issue #399 fp32/fp16 precision toggle (OpenCode build, Muse coordinating) | 2026-12-21 |
