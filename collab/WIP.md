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
| Grok | cursor/character-voice-latency-69df | Character-voice latency: `src/main/tts/builtin.ts`, `src/main/tts/builtin-queue.ts`, `src/main/tts/character-voice-service.ts`, `src/main/tts/rvc-helper.ts`, `src/main/stages/chat.ts`, `helper/rvc/rvc_helper.py`, `helper/rvc/engine.py`. Not the unsaved-changes bar (`cursor/unsaved-changes-bar-50b4`, PR #304) and not the Speech or Ask renderers. | PR 6: prefetch the next line, synthesis ahead of the presentation lock, one budget for inspect and convert, breaker note, helper priority and thread cap, temp sweep, Hear it cache, inspect on Ask accept and when a character line is queued | 2026-12-16 |
