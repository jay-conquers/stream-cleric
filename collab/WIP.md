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
| Grok | cursor/ask-character-voices-6d13 | Ask character voices: `src/shared/ask-ai.ts`, `src/main/ask-service.ts`, `src/main/tts/builtin.ts`, `src/main/stages/chat.ts`, `src/renderer/components/AskView.tsx`. Not the unsaved-changes bar (`cursor/unsaved-changes-bar-50b4`, PR #304). | PR 5, plus the #306 review notes: Ask failure note, shared Hear it speaker, keep the failure note, plain-voice constant, shared engine-ready check | 2026-12-15 |
