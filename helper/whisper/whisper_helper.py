#!/usr/bin/env python3
"""Transcription helper. One JSON object per line on stdin and stdout.

stderr is a log, never the protocol. The process exits when stdin closes and
when the parent pid is gone. It does not listen on a socket and, except for
the pinned model download, does not use the network.

--protocol-only answers the protocol without faster-whisper. The app never
passes it; tests do.

The client sends: {"id": N, "op": "transcribe", "audio": <wav path>, "model": "small"|"base"}.
The helper streams {"id": N, "event": "progress", "phase": "model"|"transcribe"} lines,
then a final {"id": N, "ok": true, "segments": [{start, end, text, words: [{start, end, word}]}]}
or {"id": N, "ok": false, "code": "audio"|"model"|"internal", "message": ...}.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading

from whisper_errors import AudioProblem, HelperError, ModelProblem

# Mirrors WHISPER_MAX_LINE_BYTES in src/main/highlights/whisper-helper.ts.
MAX_LINE_CHARS = 1024 * 1024

MODELS = ("small", "base")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--parent-pid", type=int, default=0)
    parser.add_argument("--protocol-only", action="store_true")
    parser.add_argument("--download-root", default="")
    args = parser.parse_args(argv)
    _watch_parent(args.parent_pid)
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
    try:
        from faster_whisper import WhisperModel  # noqa: PLC0415

        whisper = WhisperModel(model, device="cpu", compute_type="int8", download_root=args.download_root or None)
    except Exception as err:  # noqa: BLE001
        problem = ModelProblem.from_load_error(err)
        stage = "download" if problem.download else "load"
        reason = " ".join(str(err).split())[:400]
        sys.stderr.write(f"model {stage} failed: {type(err).__name__}: {reason}\n")
        raise problem from err
    _reply(_with_id(message, {"event": "progress", "phase": "transcribe"}))
    segments, _info = whisper.transcribe(audio, word_timestamps=True)
    result: list[dict] = []
    for segment in segments:
        words = [
            {"start": round(word.start, 3), "end": round(word.end, 3), "word": word.word}
            for word in (segment.words or [])
        ]
        result.append({"start": round(segment.start, 3), "end": round(segment.end, 3), "text": segment.text, "words": words})
    return {"ok": True, "segments": result}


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
