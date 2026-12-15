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
| Grok | `cursor/rumble-poller-hardening-3aa4` | `src/shared/rumble/poll.ts`, `src/shared/capped-response.ts`, `src/main/bot-remote.ts`, `tests/rumble-poll.test.ts` | Rumble poller: refuse off-site redirects, cap the response body | 2026-12-15 |
| Grok | cursor/ask-personas-5e98 | Ask AI (src/shared/ask-ai.ts, ask-import, ask-service, ask-desk, ask-board, Ask page), built-in Piper voice pool (src/main/tts), docs | Multiple Ask personas, shared memory, anti-loop, per-persona TTS voice | 2026-12-15 |
| Muse | `claude/ask-freshness-fallback` | `src/shared/ask-ai.ts`, `src/main/ask-service.ts`, `tests/ask-ai.test.ts`, `tests/ask-service.test.ts` | Ask speech-queue freshness rule: stale or queue-dropped answers post to chat as text (issues #279, #281, PR to come) | 2026-12-15 |
