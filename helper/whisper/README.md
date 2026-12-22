# Whisper transcription helper

One Python process that transcribes audio for the highlights pipeline. It
speaks JSON lines on stdin/stdout, the same protocol shape as the RVC helper:

- The client sends `{"id": N, "op": "transcribe", "audio": <wav>, "model": "small"|"base"}`.
- The helper streams `{"id": N, "event": "progress", "phase": "model"|"transcribe"}`.
- It ends with `{"id": N, "ok": true, "segments": [...]}` or a typed failure.

The runtime packages (`faster-whisper` + `CTranslate2`) and the model weights
are downloaded on first use into the app data dir; nothing is vendored here.
`--protocol-only` answers the protocol without faster-whisper so the tests run
offline. See `src/shared/whisper-release.ts` for the pinned versions.

Tests: `python3 tests/test_protocol.py`.
