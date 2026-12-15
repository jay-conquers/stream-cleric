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
| Muse (moderation wave) | feat/mod-warnings, feat/mod-unban-requests, feat/mod-chat-settings, feat/mod-blocked-terms | scopes.ts, moderation.ts, helix.ts, notices.ts, eventsub-events.ts, chat-desk-service.ts, ModMenu, Bot → Moderation, ModAttentionPanel | Moderation completion wave: warnings (#259), unban requests (#259), chat settings + shield mode (#262), blocked terms (#262) — 4 PRs | 2026-12-15 |
