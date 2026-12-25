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

# A stub that yields segments over time (a lazy generator) and reports a
# duration, and counts its WhisperModel constructions so the cache is covered.
PROGRESS_STUB = '''
import os
import time


class _Info:
    duration = 30.0


class _Segment:
    def __init__(self, start, end):
        self.start = start
        self.end = end
        self.text = "segment"
        self.words = [type("_W", (), {"start": start, "end": start + 0.5, "word": "word"})()]


class WhisperModel:
    def __init__(self, model_size_or_path, **kwargs):
        with open(os.environ["STUB_COUNT"], "a", encoding="utf-8") as f:
            f.write("1\\n")

    def transcribe(self, audio, **kwargs):
        def gen():
            delay = float(os.environ.get("STUB_DELAY", "0.05"))
            for i in range(4):
                time.sleep(delay)
                start = i * 5.0
                yield _Segment(start, start + 5.0)
        return gen(), _Info()
'''


def _write_stub(root: Path) -> Path:
    stub_dir = root / "stub"
    stub_dir.mkdir()
    (stub_dir / "faster_whisper.py").write_text(STUB, encoding="utf-8")
    return stub_dir


def _write_progress_stub(root: Path) -> Path:
    stub_dir = root / "stub-progress"
    stub_dir.mkdir()
    (stub_dir / "faster_whisper.py").write_text(PROGRESS_STUB, encoding="utf-8")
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
            assert transcoding == {"id": 1, "event": "progress", "phase": "transcribe", "doneSec": 0.0}, transcoding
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


def _progress_env(stub_dir: Path, count: Path) -> dict[str, str]:
    env = os.environ.copy()
    env["PYTHONPATH"] = f"{stub_dir}{os.pathsep}{env.get('PYTHONPATH', '')}"
    env["STUB_COUNT"] = str(count)
    env["STUB_DELAY"] = "0.05"
    env["STREAM_CLERIC_WHISPER_PROGRESS_INTERVAL"] = "0.01"
    return env


def _spawn_progress(env: dict[str, str], models: Path) -> subprocess.Popen[str]:
    return subprocess.Popen(
        [sys.executable, str(HELPER), "--parent-pid", "0", "--download-root", str(models)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )


def _drain_transcribe(proc: subprocess.Popen[str]) -> dict:
    while True:
        line = _read(proc)
        if line.get("event") == "progress":
            continue
        return line


def test_transcribe_emits_progress_during_iteration() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        stub_dir = _write_progress_stub(root)
        count = root / "count.txt"
        audio = root / "audio.wav"
        audio.write_bytes(b"\x00\x00\x00\x00")
        env = _progress_env(stub_dir, count)
        proc = _spawn_progress(env, root / "models")
        try:
            assert _read(proc)["event"] == "ready"
            assert proc.stdin is not None
            proc.stdin.write(json.dumps({"id": 1, "op": "transcribe", "audio": str(audio), "model": "small"}) + "\n")
            proc.stdin.flush()
            done_values: list[float] = []
            total_values: list[float] = []
            result: dict | None = None
            while True:
                line = _read(proc)
                if line.get("event") == "progress" and line.get("phase") == "model":
                    continue
                if line.get("event") == "progress" and line.get("phase") == "transcribe":
                    done_values.append(line["doneSec"])
                    if "totalSec" in line:
                        total_values.append(line["totalSec"])
                    continue
                result = line
                break
            assert result is not None and result["ok"] is True, result
            assert done_values, "no transcribe progress lines"
            assert done_values[0] == 0.0, done_values
            assert done_values == sorted(done_values), done_values
            assert any(value > 0 for value in done_values), done_values
            assert total_values and all(value == 30.0 for value in total_values), total_values
        finally:
            if proc.stdin:
                proc.stdin.close()
            proc.wait(timeout=10)


def test_transcribe_reuses_the_loaded_model() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        stub_dir = _write_progress_stub(root)
        count = root / "count.txt"
        audio = root / "audio.wav"
        audio.write_bytes(b"\x00\x00\x00\x00")
        env = _progress_env(stub_dir, count)
        proc = _spawn_progress(env, root / "models")
        try:
            assert _read(proc)["event"] == "ready"
            assert proc.stdin is not None
            proc.stdin.write(json.dumps({"id": 1, "op": "transcribe", "audio": str(audio), "model": "small"}) + "\n")
            proc.stdin.flush()
            assert _drain_transcribe(proc)["ok"] is True
            proc.stdin.write(json.dumps({"id": 2, "op": "transcribe", "audio": str(audio), "model": "small"}) + "\n")
            proc.stdin.flush()
            assert _drain_transcribe(proc)["ok"] is True
        finally:
            if proc.stdin:
                proc.stdin.close()
            proc.wait(timeout=10)
        constructions = count.read_text(encoding="utf-8").count("1")
        assert constructions == 1, f"WhisperModel constructed {constructions} times, expected 1 (cache)"


def _main() -> None:
    test_transcribe_loads_local_only()
    test_fetch_model_downloads_and_reports()
    test_fetch_model_failure_is_nonzero_with_stderr()
    test_transcribe_load_failure_does_not_promise_a_download()
    test_transcribe_emits_progress_during_iteration()
    test_transcribe_reuses_the_loaded_model()
    print(f"whisper offline checks passed (pid {os.getpid()})")


if __name__ == "__main__":
    _main()
