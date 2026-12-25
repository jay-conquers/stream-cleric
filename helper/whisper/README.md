# Whisper transcription helper

One Python process that transcribes audio for the highlights pipeline. It
speaks JSON lines on stdin/stdout, the same protocol shape as the RVC helper:

- The client sends `{"id": N, "op": "transcribe", "audio": <wav>, "model": "small"|"base"}`.
- The helper streams `{"id": N, "event": "progress", "phase": "model"|"transcribe"}`.
- It ends with `{"id": N, "ok": true, "segments": [...]}` or a typed failure.

The runtime packages (`faster-whisper` + `CTranslate2`) and the model weights
are fetched at setup time (`--fetch-model small|base`) into the app data dir;
nothing is vendored here. Job time is offline: the transcribe path loads the
weights with `local_files_only=True` and the app runs the helper with
`HF_HUB_OFFLINE=1`. `--protocol-only` answers the protocol without
faster-whisper so the tests run offline. See `src/shared/whisper-release.ts`
for the pinned versions.

Tests: `python3 tests/test_protocol.py`, `python3 tests/test_errors.py`,
`python3 tests/test_offline.py`.
