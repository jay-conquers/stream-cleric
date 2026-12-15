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
| Muse | feat/dashboard-layout, feat/dashboard-mod-panel, feat/dashboard-obs-health, feat/dashboard-hype-train | Dashboard wave 2: `src/shared/dashboard.ts`, `DashboardView` + panel components, settings plumbing (`types.ts`, `api.ts`, `main/settings.ts`, `main/ipc-args.ts`), `src/main/obs/*`, `src/main/live-readings-service.ts`, `src/main/twitch/notices.ts`, `src/shared/hype-train.ts` / `stream-event.ts` | Modular dashboard framework (PR A), then the three filed panels: mod attention (#254), OBS stream health (#255), Hype Train indicator with the gate widened per Jay's decision (#256) | 2026-12-14 |
