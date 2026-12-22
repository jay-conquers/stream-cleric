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
| Muse | feat/409-voice-dedupe | src/renderer/components/VoiceCatalogBrowser.tsx (new), TtsView.tsx, AskView.tsx, CharacterVoicePicker.tsx, voice/ask/tts tests | Simplification T1.7 (#409): one shared voice catalogue browser + one engine-switch editor for Speech and Ask (UI dedupe only, gated on the write-semantics check) | 2026-12-22 |
| Muse (structural coordinator) | feat/412-bot-slim | src/renderer/components/BotView.tsx, src/renderer/App.tsx (bot pane state only), src/shared/desk-tabs.ts (BOT_PANES only), styles.css, bot tests | Simplification S2 (#412): slim Bot — one screen, no pane nav (Decision 2B) | 2026-12-22 |
