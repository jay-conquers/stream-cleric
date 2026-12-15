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
| Grok | cursor/dashboard-alerts-ux-4869 | Dashboard, first-run, Events/Alerts, sound-timer volume. Files: `src/shared/dashboard.ts`, `src/shared/alerts.ts`, `src/main/event-alerts.ts`, `src/renderer/components/DashboardView.tsx`, `SetupGuide.tsx`, `TonightStrip.tsx`, `PlatformPicker.tsx`, `EventAlertsView.tsx`, `EventsView.tsx`, `ActionsView.tsx`, `SoundTimersView.tsx`, `src/renderer/App.tsx` (setup-focus + sound-timer jump only), `src/renderer/styles.css` (first-run checkbox, setup step, alert focus ring, switch note). Not Ask, not Settings copy, not Bot. | PR #291. Guide owns the dashboard until a platform is connected; All alerts is a mute; alert label collisions; platform card words; sound-timer volume; first-run checkmark. Not merged. | 2026-12-15 |
