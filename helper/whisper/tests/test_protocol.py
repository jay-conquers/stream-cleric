"""Protocol, stdin EOF, and parent-pid exit. No faster-whisper and no model download."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HELPER = ROOT / "whisper_helper.py"


def _helper(parent: int) -> subprocess.Popen[str]:
    env = os.environ.copy()
    env["STREAM_CLERIC_WHISPER_PARENT_POLL"] = "0.05"
    return subprocess.Popen(
        [sys.executable, str(HELPER), "--protocol-only", "--parent-pid", str(parent)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )


def _read(proc: subprocess.Popen[str]) -> dict:
    assert proc.stdout is not None
    line = proc.stdout.readline()
    assert line, "helper closed stdout"
    return json.loads(line)


def _send(proc: subprocess.Popen[str], payload: dict) -> dict:
    assert proc.stdin is not None
    proc.stdin.write(json.dumps(payload) + "\n")
    proc.stdin.flush()
    return _read(proc)


def test_ready_and_segments(tmp_path: Path) -> None:
    audio = tmp_path / "audio.wav"
    audio.write_bytes(b"\x00\x00\x00\x00")
    proc = _helper(os.getpid())
    try:
        ready = _read(proc)
        assert ready["event"] == "ready"
        assert ready["proto"] == 1
        progress = _send(proc, {"id": 1, "op": "transcribe", "audio": str(audio), "model": "small"})
        assert progress["id"] == 1
        assert progress["event"] == "progress"
        assert progress["phase"] == "model"
        result = _read(proc)
        assert result["id"] == 1
        assert result["ok"] is True
        assert result["segments"][0]["text"] == "hello"
        assert result["segments"][0]["words"][0]["word"] == "hello"
    finally:
        proc.stdin.close()
        proc.wait(timeout=5)


def test_bad_audio_path_keeps_process_alive(tmp_path: Path) -> None:
    proc = _helper(os.getpid())
    try:
        _read(proc)
        refused = _send(proc, {"id": 2, "op": "transcribe", "audio": str(tmp_path / "missing.wav"), "model": "small"})
        assert refused == {"id": 2, "ok": False, "code": "audio", "message": "That recording could not be transcribed."}
        # The process is still alive: a second request is answered.
        audio = tmp_path / "audio.wav"
        audio.write_bytes(b"\x00\x00\x00\x00")
        _send(proc, {"id": 3, "op": "transcribe", "audio": str(audio), "model": "base"})
        result = _read(proc)
        assert result["id"] == 3
        assert result["ok"] is True
    finally:
        proc.stdin.close()
        proc.wait(timeout=5)


def test_bad_json_and_unknown_op(tmp_path: Path) -> None:
    proc = _helper(os.getpid())
    try:
        _read(proc)
        assert proc.stdin is not None
        proc.stdin.write("not json\n")
        proc.stdin.flush()
        assert _read(proc) == {"ok": False, "code": "internal", "message": "Transcription failed."}
        unknown = _send(proc, {"id": 4, "op": "nope"})
        assert unknown == {"id": 4, "ok": False, "code": "internal", "message": "Transcription failed."}
    finally:
        proc.stdin.close()
        proc.wait(timeout=5)
