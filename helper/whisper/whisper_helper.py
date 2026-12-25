#!/usr/bin/env python3
"""Transcription helper. One JSON object per line on stdin and stdout.

stderr is a log, never the protocol. The process exits when stdin closes and
when the parent pid is gone. It does not listen on a socket.

The job-time path is fully offline: the transcribe op loads the model from
`--download-root` with `local_files_only=True`, so a missing model is a typed
load failure rather than a download that can stall. The only network path is
the explicit setup-time `--fetch-model <small|base>` mode, which downloads the
weights and exits.

--protocol-only answers the protocol without faster-whisper. The app never
passes it; tests do.

The client sends: {"id": N, "op": "transcribe", "audio": <wav path>, "model": "small"|"base"}.
The helper streams {"id": N, "event": "progress", "phase": "model"|"transcribe"} lines;
during iteration the transcribe lines also carry "doneSec" (last segment end) and,
when the model reports it, "totalSec" (recording duration), throttled to one per
2 wall-clock seconds. The final reply is {"id": N, "ok": true, "segments": [{start,
end, text, words: [{start, end, word}]}]} or {"id": N, "ok": false, "code":
"audio"|"model"|"internal", "message": ...}.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time

from whisper_errors import AudioProblem, HelperError, ModelProblem

# Mirrors WHISPER_MAX_LINE_BYTES in src/main/highlights/whisper-helper.ts.
MAX_LINE_CHARS = 1024 * 1024

MODELS = ("small", "base")

# How often (wall-clock) a transcribe may emit a progress line while iterating
# segments. One line always precedes the loop; the rest are throttled so a
# long recording's stdout stays a heartbeat, not a flood.
PROGRESS_INTERVAL_SEC = 2.0

# A loaded model, keyed by (model, download_root). Chunked transcription asks
# the same key many times; rebuilding the WhisperModel per op is the dominant
# waste and the helper process stays warm by design.
_MODEL_CACHE: dict[tuple[str, str], object] = {}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--parent-pid", type=int, default=0)
    parser.add_argument("--protocol-only", action="store_true")
    parser.add_argument("--download-root", default="")
    # Setup-time model download. The only mode that may use the network; the
    # app spawns it before a run and never from the job path.
    parser.add_argument("--fetch-model", choices=MODELS, default="")
    args = parser.parse_args(argv)
    # The watch covers the fetch too: a helper must not outlive the app that
    # started it, and a download is the longest thing it can be doing.
    _watch_parent(args.parent_pid)
    if args.fetch_model:
        return _fetch_model(args)
    _reply({"event": "ready", "proto": 1})
    while True:
        line = sys.stdin.readline(MAX_LINE_CHARS + 2)
        if line == "":
            return 0
        if len(line) > MAX_LINE_CHARS and not line.endswith("\n"):
            while line and not line.endswith("\n"):
                line = sys.stdin.readline(MAX_LINE_CHARS + 2)
            _reply({"ok": False, "code": "internal", "message": "Transcription failed."})
            continue
        text = line.strip()
        if len(text) > MAX_LINE_CHARS:
            _reply({"ok": False, "code": "internal", "message": "Transcription failed."})
            continue
        if not text:
            continue
        try:
            message = json.loads(text)
        except json.JSONDecodeError:
            _reply({"ok": False, "code": "internal", "message": "Transcription failed."})
            continue
        if not isinstance(message, dict):
            _reply({"ok": False, "code": "internal", "message": "Transcription failed."})
            continue
        op = message.get("op")
        if op == "shutdown":
            _reply(_with_id(message, {"ok": True}))
            return 0
        if op == "transcribe":
            try:
                payload = _transcribe(args, message)
            except HelperError as err:
                payload = {"ok": False, "code": err.code, "message": err.message}
            except Exception:
                sys.stderr.write("transcribe failed\n")
                payload = {"ok": False, "code": "internal", "message": "Transcription failed."}
        else:
            payload = {"ok": False, "code": "internal", "message": "Transcription failed."}
        _reply(_with_id(message, payload))


def _transcribe(args, message: dict) -> dict:
    audio = str(message.get("audio", ""))
    model = str(message.get("model", "small"))
    if model not in MODELS:
        model = "small"
    if not audio or not os.path.isfile(audio):
        raise AudioProblem()
    _reply(_with_id(message, {"event": "progress", "phase": "model"}))
    if args.protocol_only:
        return {"ok": True, "segments": _fake_segments()}
    whisper = _load_model(args, model)
    segments, info = whisper.transcribe(audio, word_timestamps=True)
    total_sec = getattr(info, "duration", None)
    total_sec = round(float(total_sec), 3) if total_sec is not None else None
    result: list[dict] = []
    interval = _progress_interval()
    # One progress line before the loop so the client knows the transcribe
    # phase began; the rest are throttled to at most one per `interval`.
    _progress(message, 0.0, total_sec)
    last_emit = time.monotonic()
    for segment in segments:
        words = [
            {"start": round(word.start, 3), "end": round(word.end, 3), "word": word.word}
            for word in (segment.words or [])
        ]
        result.append({"start": round(segment.start, 3), "end": round(segment.end, 3), "text": segment.text, "words": words})
        now = time.monotonic()
        if now - last_emit >= interval:
            last_emit = now
            _progress(message, segment.end, total_sec)
    return {"ok": True, "segments": result}


def _load_model(args, model: str):
    """Load (or reuse) the WhisperModel for `model` under `download_root`."""
    key = (model, args.download_root or "")
    cached = _MODEL_CACHE.get(key)
    if cached is not None:
        return cached
    try:
        from faster_whisper import WhisperModel  # noqa: PLC0415

        # Job time is offline: the model must already be in the download root.
        # Setup (`--fetch-model`) is the only place weights are downloaded.
        whisper = WhisperModel(
            model,
            device="cpu",
            compute_type="int8",
            download_root=args.download_root or None,
            local_files_only=True,
        )
    except Exception as err:  # noqa: BLE001
        problem = ModelProblem.from_load_error(err)
        stage = "download" if problem.download else "load"
        reason = " ".join(str(err).split())[:400]
        sys.stderr.write(f"model {stage} failed: {type(err).__name__}: {reason}\n")
        raise problem from err
    _MODEL_CACHE[key] = whisper
    return whisper


def _progress(message: dict, done_sec: float, total_sec: float | None) -> None:
    payload: dict = {"event": "progress", "phase": "transcribe", "doneSec": round(float(done_sec), 3)}
    if total_sec is not None:
        payload["totalSec"] = total_sec
    _reply(_with_id(message, payload))


def _progress_interval() -> float:
    raw = os.environ.get("STREAM_CLERIC_WHISPER_PROGRESS_INTERVAL", "").strip()
    try:
        value = float(raw) if raw else PROGRESS_INTERVAL_SEC
    except ValueError:
        return PROGRESS_INTERVAL_SEC
    if value <= 0:
        return PROGRESS_INTERVAL_SEC
    return min(value, 5.0)


def _fetch_model(args) -> int:
    """Setup-time model download. Coarse progress on stdout; failures on stderr."""
    _reply({"event": "progress", "phase": "model"})
    try:
        from faster_whisper import WhisperModel  # noqa: PLC0415

        # No local_files_only: this is the one place weights are fetched.
        WhisperModel(
            args.fetch_model,
            device="cpu",
            compute_type="int8",
            download_root=args.download_root or None,
            local_files_only=False,
        )
    except Exception as err:  # noqa: BLE001
        reason = " ".join(str(err).split())[:400]
        sys.stderr.write(f"model fetch failed: {type(err).__name__}: {reason}\n")
        return 1
    _reply({"event": "done"})
    return 0


def _fake_segments() -> list[dict]:
    return [
        {
            "start": 0.0,
            "end": 1.2,
            "text": "hello",
            "words": [{"start": 0.0, "end": 0.5, "word": "hello"}],
        }
    ]


def _with_id(message: dict, payload: dict) -> dict:
    if "id" in message and isinstance(message["id"], int) and not isinstance(message["id"], bool):
        payload = {"id": message["id"], **payload}
    return payload


def _reply(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def _watch_parent(pid: int) -> None:
    if pid <= 0:
        return
    if not _parent_alive(pid):
        os._exit(0)
    interval = _poll_seconds()

    def loop() -> None:
        while True:
            threading.Event().wait(interval)
            if not _parent_alive(pid):
                os._exit(0)

    threading.Thread(target=loop, name="parent", daemon=True).start()


def _poll_seconds() -> float:
    raw = os.environ.get("STREAM_CLERIC_WHISPER_PARENT_POLL", "").strip()
    try:
        value = float(raw) if raw else 1.0
    except ValueError:
        return 1.0
    if value <= 0:
        return 1.0
    return min(value, 5.0)


def _parent_alive(pid: int) -> bool:
    if pid <= 0:
        return True
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except BrokenPipeError:
        raise SystemExit(0)
