"""Job-time is offline, setup-time is the only fetch.

Runs the real helper script against a stub `faster_whisper` package on
PYTHONPATH. The stub records its constructor kwargs, so the assertions are
about what the script actually passed: `local_files_only=True` on the
transcribe path and `local_files_only=False` on `--fetch-model`. No network
and no real weights.

Run directly: `python3 tests/test_offline.py`.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HELPER = ROOT / "whisper_helper.py"

STUB = '''
import json
import os


class _Word:
    start = 0.0
    end = 0.5
    word = "hello"


class _Segment:
    start = 0.0
    end = 1.0
    text = "hello"
    words = [_Word()]


class WhisperModel:
    def __init__(self, model_size_or_path, **kwargs):
        if os.environ.get("STUB_FAIL"):
            raise RuntimeError("stub could not open the weights")
        with open(os.environ["STUB_RECORD"], "w", encoding="utf-8") as record:
            json.dump({"model": model_size_or_path, "kwargs": kwargs}, record)

    def transcribe(self, audio, **kwargs):
        return [_Segment()], None
'''


def _write_stub(root: Path) -> Path:
    stub_dir = root / "stub"
    stub_dir.mkdir()
    (stub_dir / "faster_whisper.py").write_text(STUB, encoding="utf-8")
    return stub_dir


def _env(stub_dir: Path, record: Path) -> dict[str, str]:
    env = os.environ.copy()
    env["PYTHONPATH"] = f"{stub_dir}{os.pathsep}{env.get('PYTHONPATH', '')}"
    env["STUB_RECORD"] = str(record)
    env.pop("STUB_FAIL", None)
    return env


def _read(proc: subprocess.Popen[str]) -> dict:
    assert proc.stdout is not None
    line = proc.stdout.readline()
    assert line, f"helper closed stdout (stderr: {proc.stderr.read() if proc.stderr else ''})"
    return json.loads(line)


def test_transcribe_loads_local_only() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        stub_dir = _write_stub(root)
        record = root / "record.json"
        audio = root / "audio.wav"
        audio.write_bytes(b"\x00\x00\x00\x00")
        models = root / "models"
        proc = subprocess.Popen(
            [sys.executable, str(HELPER), "--parent-pid", "0", "--download-root", str(models)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=_env(stub_dir, record),
        )
        try:
            assert _read(proc)["event"] == "ready"
            assert proc.stdin is not None
            proc.stdin.write(json.dumps({"id": 1, "op": "transcribe", "audio": str(audio), "model": "small"}) + "\n")
            proc.stdin.flush()
            progress = _read(proc)
            assert progress == {"id": 1, "event": "progress", "phase": "model"}, progress
            transcoding = _read(proc)
            assert transcoding == {"id": 1, "event": "progress", "phase": "transcribe"}, transcoding
            result = _read(proc)
            assert result["ok"] is True, result
            assert result["segments"][0]["text"] == "hello"
        finally:
            if proc.stdin:
                proc.stdin.close()
            proc.wait(timeout=10)
        seen = json.loads(record.read_text(encoding="utf-8"))
        assert seen["model"] == "small", seen
        kwargs = seen["kwargs"]
        assert kwargs.get("local_files_only") is True, kwargs
        assert kwargs.get("device") == "cpu", kwargs
        assert kwargs.get("compute_type") == "int8", kwargs
        assert kwargs.get("download_root") == str(models), kwargs


def test_fetch_model_downloads_and_reports() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        stub_dir = _write_stub(root)
        record = root / "record.json"
        models = root / "models"
        proc = subprocess.run(
            [sys.executable, str(HELPER), "--fetch-model", "base", "--download-root", str(models)],
            capture_output=True,
            text=True,
            timeout=60,
            env=_env(stub_dir, record),
        )
        assert proc.returncode == 0, proc.stderr
        lines = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
        assert lines == [{"event": "progress", "phase": "model"}, {"event": "done"}], lines
        seen = json.loads(record.read_text(encoding="utf-8"))
        assert seen["model"] == "base", seen
        assert seen["kwargs"].get("local_files_only") is False, seen
        assert seen["kwargs"].get("download_root") == str(models), seen


def test_fetch_model_failure_is_nonzero_with_stderr() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        stub_dir = _write_stub(root)
        record = root / "record.json"
        env = _env(stub_dir, record)
        env["STUB_FAIL"] = "1"
        proc = subprocess.run(
            [sys.executable, str(HELPER), "--fetch-model", "small", "--download-root", str(root / "models")],
            capture_output=True,
            text=True,
            timeout=60,
            env=env,
        )
        assert proc.returncode != 0
        assert "model fetch failed" in proc.stderr, proc.stderr
        assert proc.stdout.strip().splitlines() == ['{"event":"progress","phase":"model"}'], proc.stdout
        assert not record.exists()


def test_transcribe_load_failure_does_not_promise_a_download() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        stub_dir = _write_stub(root)
        record = root / "record.json"
        audio = root / "audio.wav"
        audio.write_bytes(b"\x00\x00\x00\x00")
        env = _env(stub_dir, record)
        env["STUB_FAIL"] = "1"
        proc = subprocess.Popen(
            [sys.executable, str(HELPER), "--parent-pid", "0", "--download-root", str(root / "models")],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=env,
        )
        try:
            assert _read(proc)["event"] == "ready"
            assert proc.stdin is not None
            proc.stdin.write(json.dumps({"id": 7, "op": "transcribe", "audio": str(audio), "model": "small"}) + "\n")
            proc.stdin.flush()
            assert _read(proc)["event"] == "progress"
            failed = _read(proc)
            assert failed["id"] == 7
            assert failed["ok"] is False
            assert failed["code"] == "model"
            assert "download" not in failed["message"].lower(), failed
            assert "loaded" in failed["message"], failed
        finally:
            if proc.stdin:
                proc.stdin.close()
            proc.wait(timeout=10)


def _main() -> None:
    test_transcribe_loads_local_only()
    test_fetch_model_downloads_and_reports()
    test_fetch_model_failure_is_nonzero_with_stderr()
    test_transcribe_load_failure_does_not_promise_a_download()
    print(f"whisper offline checks passed (pid {os.getpid()})")


if __name__ == "__main__":
    _main()
