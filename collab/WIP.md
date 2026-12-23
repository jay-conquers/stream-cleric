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
| OpenCode | `fix/462-tts-precision` | `src/main/overlay-speech-service.ts`, `tests/overlay-speech-service.test.ts` | #462: carry `characterVoicePrecision` through the TTS save sanitizer; regression test enumerates `DEFAULT_BUILTIN_TTS` keys | 2026-12-23 |
| OpenCode | `qa/fix-464-whisper-env` | `src/shared/whisper-release.ts`, `src/main/highlights/whisper-runtime.ts`, `src/main/highlights/whisper-helper.ts`, `helper/whisper/*`, `tests/whisper-*` | #464: repin PyAV 12.3.0, clear ctranslate2 execstack during provisioning, surface real helper errors/stderr | 2026-12-23 |
