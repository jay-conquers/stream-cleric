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
| Grok | cursor/speech-character-voice-7b0c | Speech page character voice: `src/renderer/components/TtsView.tsx`, `src/main/tts/builtin.ts`, `src/main/tts/builtin-queue.ts`, `src/main/stages/chat.ts`, `src/main/ipc/character-voice.ts`, preview op | PR 4 dropdown, pitch, Hear it, import, and plain-voice fallback | 2026-12-15 |
