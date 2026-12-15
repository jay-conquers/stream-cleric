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
| Muse | feat/dashboard-foundation, feat/dashboard-readiness, feat/dashboard-stream-info, feat/dashboard-tonight, feat/dashboard-events, feat/dashboard-poll | src/shared/desk-tabs.ts, src/renderer/App.tsx, new src/renderer/components/DashboardView.tsx; later PRs also touch stream-info reuse, a small event log, and the polls panel | Building the main dashboard from issue #247 in 6 PRs (foundation, readiness, stream info, tonight strip, quick actions + recent events, quick poll + first-run) | 2026-12-14 |
