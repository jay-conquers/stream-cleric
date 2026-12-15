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
| Grok | cursor/rvc-helper-protocol-c961 | Character voices PR 2: `helper/rvc`, `src/main/tts/rvc-helper.ts`, `src/main/tts/character-voice-service.ts`, `electron-builder.yml` extraResources, `docs/design/character-voices.md` | Helper process and JSON-lines protocol. Not wired to the UI or to `BuiltinSpeech.speak()`. | 2026-12-15 |
| Muse | `claude/character-voice-review-fixes` | `src/main/tts/rvc-helper.ts`, `src/main/tts/character-voice-service.ts`, `src/main/tts/character-voices.ts`, `tests/rvc-helper.test.ts`, `tests/character-voices.test.ts` | Fix the three findings from Muse's post-merge review of #296/#298: cached helper inspection (per-kind breaker misses), non-destructive zip unpack, bounded helper protocol buffers and queue. #298 is merged, so this builds on it, not beside it. | 2026-12-15 |
