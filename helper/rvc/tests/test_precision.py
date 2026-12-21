"""Precision selection: the pipeline window and the effective precision.

fp32 is the default and keeps the 1/6/38/41 window. fp16 uses upstream's
3/10/60/65 window and only applies when the helper landed on a CUDA or ROCm
GPU — the same rule the #392 spike measured. This test never imports real
torch; a fake module stands in, the way test_rmvpe_configs.py does it.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import types
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from engine import RvcEngine, _Runtime  # noqa: E402

FULL_WINDOW = (1, 6, 38, 41)
HALF_WINDOW = (3, 10, 60, 65)


class FakeCuda:
    """Minimal torch.cuda: availability plus the empty_cache _to_cpu calls."""

    def __init__(self, available: bool) -> None:
        self._available = available

    def is_available(self) -> bool:
        return self._available

    def empty_cache(self) -> None:
        return None


class FakeVersion:
    def __init__(self, hip: str | None) -> None:
        self.hip = hip


class FakeMps:
    def __init__(self, available: bool) -> None:
        self._available = available

    def is_available(self) -> bool:
        return self._available


class FakeBackends:
    def __init__(self, mps: bool) -> None:
        self.mps = FakeMps(mps)


def _fake_torch(cuda: bool, mps: bool, hip: bool = False) -> types.ModuleType:
    torch = types.ModuleType("torch")
    torch.__version__ = "0.0-fake"  # type: ignore[attr-defined]
    torch.set_num_threads = lambda _n: None  # type: ignore[attr-defined]
    torch.set_num_interop_threads = lambda _n: None  # type: ignore[attr-defined]
    torch.version = FakeVersion("7.2-fake" if hip else None)  # type: ignore[attr-defined]
    torch.cuda = FakeCuda(cuda)  # type: ignore[attr-defined]
    torch.backends = FakeBackends(mps)  # type: ignore[attr-defined]
    return torch


def _restore(previous: object) -> None:
    if previous is None:
        sys.modules.pop("torch", None)
    else:
        sys.modules["torch"] = previous  # type: ignore[assignment]


def test_runtime_window_follows_half() -> None:
    full = _Runtime("cuda:0")
    assert full.is_half is False
    assert (full.x_pad, full.x_query, full.x_center, full.x_max) == FULL_WINDOW

    half = _Runtime("cuda:0", is_half=True)
    assert half.is_half is True
    assert (half.x_pad, half.x_query, half.x_center, half.x_max) == HALF_WINDOW


def test_fp16_with_gpu_is_half() -> None:
    previous = sys.modules.get("torch")
    sys.modules["torch"] = _fake_torch(cuda=True, mps=False)
    try:
        engine = RvcEngine("auto", "fp16")
        engine.start()
        assert engine.torch_device == "cuda:0"
        assert engine._runtime.is_half is True
        assert engine.effective_precision == "fp16"
        assert (engine._runtime.x_pad, engine._runtime.x_query, engine._runtime.x_center, engine._runtime.x_max) == HALF_WINDOW
    finally:
        _restore(previous)


def test_fp16_with_rocm_gpu_is_half() -> None:
    """ROCm reports as cuda:0 too, so the GPU device check covers it."""
    previous = sys.modules.get("torch")
    sys.modules["torch"] = _fake_torch(cuda=True, mps=False, hip=True)
    try:
        engine = RvcEngine("rocm", "fp16")
        engine.start()
        assert engine.report_device == "rocm:0"
        assert engine.torch_device == "cuda:0"
        assert engine.effective_precision == "fp16"
    finally:
        _restore(previous)


def test_fp16_with_cpu_is_fp32() -> None:
    previous = sys.modules.get("torch")
    sys.modules["torch"] = _fake_torch(cuda=True, mps=False)
    try:
        engine = RvcEngine("cpu", "fp16")
        engine.start()
        assert engine.torch_device == "cpu"
        assert engine._runtime.is_half is False
        assert engine.effective_precision == "fp32"
        assert (engine._runtime.x_pad, engine._runtime.x_query, engine._runtime.x_center, engine._runtime.x_max) == FULL_WINDOW
    finally:
        _restore(previous)


def test_fp16_with_mps_is_fp32() -> None:
    previous = sys.modules.get("torch")
    sys.modules["torch"] = _fake_torch(cuda=False, mps=True)
    try:
        engine = RvcEngine("auto", "fp16")
        engine.start()
        assert engine.torch_device == "mps"
        assert engine._runtime.is_half is False
        assert engine.effective_precision == "fp32"
    finally:
        _restore(previous)


def test_fp32_with_gpu_stays_fp32() -> None:
    previous = sys.modules.get("torch")
    sys.modules["torch"] = _fake_torch(cuda=True, mps=False)
    try:
        engine = RvcEngine("auto")
        engine.start()
        assert engine.torch_device == "cuda:0"
        assert engine.effective_precision == "fp32"
        assert (engine._runtime.x_pad, engine._runtime.x_query, engine._runtime.x_center, engine._runtime.x_max) == FULL_WINDOW
    finally:
        _restore(previous)


def test_garbage_precision_request_is_fp32() -> None:
    previous = sys.modules.get("torch")
    sys.modules["torch"] = _fake_torch(cuda=True, mps=False)
    try:
        for requested in ("FP16", "fp16 ", "", "half", None, 0, True):
            engine = RvcEngine("auto", requested)  # type: ignore[arg-type]
            engine.start()
            assert engine.effective_precision == "fp32", requested
            assert engine._runtime.is_half is False, requested
    finally:
        _restore(previous)


def test_cpu_fallback_drops_to_fp32() -> None:
    previous = sys.modules.get("torch")
    sys.modules["torch"] = _fake_torch(cuda=True, mps=False)
    try:
        engine = RvcEngine("auto", "fp16")
        engine.start()
        assert engine.effective_precision == "fp16"
        engine._to_cpu()
        assert engine.torch_device == "cpu"
        assert engine.effective_precision == "fp32"
        assert engine._runtime.is_half is False
        assert (engine._runtime.x_pad, engine._runtime.x_query, engine._runtime.x_center, engine._runtime.x_max) == FULL_WINDOW
    finally:
        _restore(previous)


def test_protocol_only_ready_reports_precision(tmp_path: Path) -> None:
    """--protocol-only has no torch, so the honest reply is fp32."""
    env = os.environ.copy()
    env["STREAM_CLERIC_RVC_PARENT_POLL"] = "0.05"
    proc = subprocess.Popen(
        [
            sys.executable,
            str(ROOT / "rvc_helper.py"),
            "--protocol-only",
            "--parent-pid",
            str(os.getpid()),
            "--voices",
            str(tmp_path),
            "--tmp",
            str(tmp_path),
            "--device",
            "cpu",
            "--precision",
            "fp16",
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    try:
        assert proc.stdout is not None
        ready = json.loads(proc.stdout.readline())
        assert ready["event"] == "ready"
        assert ready["precision"] == "fp32"
        assert proc.stdin is not None
        proc.stdin.write(json.dumps({"id": 1, "op": "shutdown"}) + "\n")
        proc.stdin.flush()
        assert proc.stdout.readline()
        assert proc.wait(timeout=5) == 0
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)


def _main() -> None:
    from tempfile import TemporaryDirectory

    test_runtime_window_follows_half()
    test_fp16_with_gpu_is_half()
    test_fp16_with_rocm_gpu_is_half()
    test_fp16_with_cpu_is_fp32()
    test_fp16_with_mps_is_fp32()
    test_fp32_with_gpu_stays_fp32()
    test_garbage_precision_request_is_fp32()
    test_cpu_fallback_drops_to_fp32()
    with TemporaryDirectory() as tmp:
        test_protocol_only_ready_reports_precision(Path(tmp))
    print("precision checks passed")


if __name__ == "__main__":
    _main()
