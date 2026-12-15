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
| Grok | cursor/character-voices-registry-d3cf | Character voices PR 1: `src/shared/character-voice.ts`, `src/shared/paths.ts`, `src/shared/tts-builtin.ts`, `src/shared/tts.ts`, `src/shared/safe-archive.ts`, `src/main/tts/character-voices.ts`, `src/main/ipc/character-voice.ts`, Speech page list, `docs/design/character-voices.md` | Inert voices folder, registry, and settings. No runtime and no process. | 2026-12-15 |
