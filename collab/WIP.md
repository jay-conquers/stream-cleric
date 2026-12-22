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
| Muse | feat/403-safety-rail | src/renderer/components/SafetyRail.tsx (new), App.tsx, BotView.tsx, DashboardView.tsx, AskView.tsx, TtsView.tsx, styles.css, moderation/bot/chat tests | Simplification T1.1 (#403): moderation consolidates onto a Chat Safety rail; Bot loses the Moderation pane (Decision 2 = B) | 2026-12-22 |
