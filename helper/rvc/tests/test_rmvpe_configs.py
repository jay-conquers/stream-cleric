"""RMVPE's vendored configs.config imports resolve and follow the GPU rules.

This is the #352 regression: infer/rmvpe.py imports ``configs.config`` for the
None-device and cuda-device branches, and the vendored slice used to have no
``configs`` package. The test never imports real torch; a fake module stands in
so it runs under CI's bare Python.
"""

from __future__ import annotations

import os
import sys
import types
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "vendor" / "rvc_webui"
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(VENDOR))

# configure_cuda_graph declines through its env check without probing torch.
os.environ["RVC_CUDA_GRAPH"] = "0"

GIB = 1024**3


class FakeDevice:
    """Minimal torch.device: parses "cpu" and "cuda:N"."""

    def __init__(self, spec: object = "cpu", index: int | None = None) -> None:
        text = str(spec)
        if ":" in text:
            text, _, raw = text.partition(":")
            index = int(raw)
        self.type = text.lower()
        self.index = index

    def __eq__(self, other: object) -> bool:
        if not isinstance(other, FakeDevice):
            return NotImplemented
        return (self.type, self.index) == (other.type, other.index)

    def __hash__(self) -> int:
        return hash((self.type, self.index))

    def __str__(self) -> str:
        return self.type if self.index is None else f"{self.type}:{self.index}"

    def __repr__(self) -> str:
        return f"device(type={self.type!r}, index={self.index!r})"


class FakeDtype:
    def __init__(self, name: str) -> None:
        self.name = name

    def __repr__(self) -> str:
        return f"torch.{self.name}"


# Reconfigured per test; the functions below read it at call time.
GPU = {
    "capability": (9, 0),
    "name": "Fake RTX",
    "memory": 16 * GIB,
}


def get_device_capability(idx: int) -> tuple[int, int]:
    return GPU["capability"]


def get_device_name(idx: int) -> str:
    return GPU["name"]


def get_device_properties(idx: int) -> types.SimpleNamespace:
    return types.SimpleNamespace(total_memory=GPU["memory"])


def _install_fake_torch() -> tuple[types.ModuleType, object]:
    torch = types.ModuleType("torch")
    torch.device = FakeDevice  # type: ignore[attr-defined]
    torch.float16 = FakeDtype("float16")  # type: ignore[attr-defined]
    torch.float32 = FakeDtype("float32")  # type: ignore[attr-defined]
    cuda = types.ModuleType("torch.cuda")
    cuda.is_available = lambda: True  # type: ignore[attr-defined]
    cuda.device_count = lambda: 1  # type: ignore[attr-defined]
    cuda.current_device = lambda: 0  # type: ignore[attr-defined]
    cuda.get_device_capability = get_device_capability  # type: ignore[attr-defined]
    cuda.get_device_name = get_device_name  # type: ignore[attr-defined]
    cuda.get_device_properties = get_device_properties  # type: ignore[attr-defined]
    torch.cuda = cuda  # type: ignore[attr-defined]
    previous = sys.modules.get("torch")
    sys.modules["torch"] = torch
    return torch, previous


def _restore_torch(previous: object) -> None:
    if previous is None:
        sys.modules.pop("torch", None)
    else:
        sys.modules["torch"] = previous  # type: ignore[assignment]


def _set_gpu(capability: tuple[int, int], memory: int, name: str = "Fake RTX") -> None:
    GPU["capability"] = capability
    GPU["memory"] = memory
    GPU["name"] = name


# Import under the fake torch. tools.cuda_graph needs only torch + stdlib at
# import time, so the fake is sufficient; torch_directml stays unimportable.
sys.modules.pop("configs", None)
sys.modules.pop("configs.config", None)
sys.modules.pop("tools.cuda_graph", None)
_TORCH, _PREVIOUS_TORCH = _install_fake_torch()
try:
    import configs.config as _config  # noqa: E402
    from configs.config import get_device_dtype_sm, infer_device, infer_dtype  # noqa: E402
finally:
    _restore_torch(_PREVIOUS_TORCH)


def test_config_imports_resolve() -> None:
    """Assertion 1: the regression. Pre-fix this raises ModuleNotFoundError."""
    from configs.config import get_device_dtype_sm, infer_device, infer_dtype

    assert get_device_dtype_sm is _config.get_device_dtype_sm
    assert infer_device is _config.infer_device
    assert infer_dtype is _config.infer_dtype


def test_modern_gpu_selects_cuda_fp16() -> None:
    """Assertion 2: the modern GPU at import time is cuda:0 / float16 / SM 9.0."""
    _set_gpu((9, 0), 16 * GIB)
    assert str(infer_device) == "cuda:0"
    assert infer_dtype is _TORCH.float16

    selected, dtype, sm, mem_gb = get_device_dtype_sm(0)
    assert selected == _TORCH.device("cuda:0")
    assert selected.type == "cuda" and selected.index == 0
    assert dtype is _TORCH.float16
    assert sm == 9.0
    assert abs(mem_gb - 16.4) < 1e-9


def test_pascal_selects_cuda_fp32() -> None:
    """Assertion 3: Pascal (SM 6.1) uses fp32 and the cuda device."""
    _set_gpu((6, 1), 8 * GIB)
    selected, dtype, sm, mem_gb = get_device_dtype_sm(0)
    assert selected == _TORCH.device("cuda:0")
    assert dtype is _TORCH.float32
    assert sm == 6.1
    assert abs(mem_gb - 8.4) < 1e-9
    # The module-level values were computed at import and do not change.
    assert str(infer_device) == "cuda:0"
    assert infer_dtype is _TORCH.float16


def test_weak_gpu_falls_back_to_cpu() -> None:
    """Assertion 4: an SM 5.0 GPU is below the rule and resolves to cpu/fp32."""
    _set_gpu((5, 0), 8 * GIB)
    selected, dtype, sm, mem_gb = get_device_dtype_sm(0)
    assert selected == _TORCH.device("cpu")
    assert selected.type == "cpu" and selected.index is None
    assert dtype is _TORCH.float32
    assert sm == 0.0
    assert mem_gb == 0.0


def test_rmvpe_call_site_imports() -> None:
    """Assertion 5: both import statements exactly as infer/rmvpe.py does them."""
    _set_gpu((9, 0), 16 * GIB)
    device = None
    if device is None:
        from configs.config import infer_device, infer_dtype

    device = "cuda:0"
    if str(device).startswith("cuda"):
        from configs.config import get_device_dtype_sm

    assert infer_device.type == "cuda"
    assert infer_dtype is _TORCH.float16
    assert get_device_dtype_sm(0)[0].type == "cuda"


def _main() -> None:
    test_config_imports_resolve()
    test_modern_gpu_selects_cuda_fp16()
    test_pascal_selects_cuda_fp32()
    test_weak_gpu_falls_back_to_cpu()
    test_rmvpe_call_site_imports()
    print("rmvpe configs checks passed")


if __name__ == "__main__":
    _main()
