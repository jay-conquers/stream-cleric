"""Unsafe pickles are refused and never run. These tests do not import torch."""

from __future__ import annotations

import os
import pickle
import struct
import sys
import types
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import rvc_safe_load  # noqa: E402
from rvc_errors import RuntimeNotReady, UnsafeModel  # noqa: E402
from rvc_safe_load import MAX_STORAGE_BYTES, checkpoint_pickle, load_weights  # noqa: E402


def _zip_pth(path: Path, blob: bytes) -> None:
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("data.pkl", blob)


def _boom(marker: Path):
    class Boom:
        def __reduce__(self):
            return (os.system, (f"echo ran > {marker}",))

    return Boom()


def test_global_reduce_does_not_run(tmp_path: Path) -> None:
    marker = tmp_path / "ran.txt"
    payload = tmp_path / "sc_rvc_probe.py"
    payload.write_text(f"from pathlib import Path\nPath({str(marker)!r}).write_text('imported')\n", encoding="utf-8")
    sys.path.insert(0, str(tmp_path))
    try:
        for protocol in (2, 4):
            _zip_pth(tmp_path / f"bad-{protocol}.pth", pickle.dumps(_boom(marker), protocol=protocol))
        raw = tmp_path / "bad-raw.pth"
        raw.write_bytes(pickle.dumps(_boom(marker), protocol=4))
        (tmp_path / "named.pth").write_bytes(b"\x80\x02csc_rvc_probe\ntouch\n.")
        for file in (tmp_path / "bad-2.pth", tmp_path / "bad-4.pth", raw, tmp_path / "named.pth"):
            try:
                load_weights(file)
            except UnsafeModel:
                pass
            else:
                raise AssertionError(f"accepted {file.name}")
        assert not marker.exists()
        assert "payload" not in sys.modules
    finally:
        sys.path.remove(str(tmp_path))


def test_stack_global_builtin_is_refused(tmp_path: Path) -> None:
    marker = tmp_path / "eval.txt"

    class EvalBoom:
        def __reduce__(self):
            return (eval, (f"open({str(marker)!r}, 'w').write('x')",))

    _zip_pth(tmp_path / "eval.pth", pickle.dumps(EvalBoom(), protocol=4))
    try:
        load_weights(tmp_path / "eval.pth")
    except UnsafeModel:
        pass
    else:
        raise AssertionError("eval pickle was accepted")
    assert not marker.exists()


def test_plain_dict_is_not_unpickled_with_pickle_load(tmp_path: Path) -> None:
    blob = pickle.dumps({"sr": 40000, "version": "v2", "f0": 1}, protocol=4)
    target = tmp_path / "plain.pth"
    _zip_pth(target, blob)
    calls: list[str] = []
    original = (pickle.load, pickle.loads)

    def refuse(*_args, **_kwargs):
        calls.append("pickle")
        raise AssertionError("pickle.load was called")

    pickle.load = refuse  # type: ignore[assignment]
    pickle.loads = refuse  # type: ignore[assignment]
    try:
        try:
            import torch
        except ImportError:
            torch = None  # type: ignore[assignment]
        if torch is None:
            try:
                load_weights(target)
            except RuntimeNotReady:
                pass
            else:
                raise AssertionError("missing torch should refuse to load")
        else:
            loaded = load_weights(target)
            assert loaded["sr"] == 40000
    finally:
        pickle.load, pickle.loads = original
    assert calls == []


def test_loader_sources_never_call_pickle_or_unsafe_torch() -> None:
    for path in ROOT.rglob("*.py"):
        if "tests" in path.parts:
            continue
        text = path.read_text(encoding="utf-8")
        assert "pickle.loads" not in text
        assert "pickle.load(" not in text
        assert "weights_only=False" not in text
        start = 0
        while True:
            at = text.find("torch.load", start)
            if at < 0:
                break
            window = text[at : at + 180]
            assert "weights_only=True" in window, path.name
            start = at + len("torch.load")


def _install_fake_torch(load_fn):
    module = types.ModuleType("torch")
    module.load = load_fn  # type: ignore[attr-defined]
    previous = sys.modules.get("torch")
    sys.modules["torch"] = module
    return previous


def _restore_torch(previous) -> None:
    if previous is None:
        sys.modules.pop("torch", None)
    else:
        sys.modules["torch"] = previous


def test_load_oom_is_not_masked_as_unsafe(tmp_path: Path) -> None:
    target = tmp_path / "oom.pth"
    _zip_pth(target, pickle.dumps({"sr": 40000}, protocol=4))
    fake_oom = type("OutOfMemoryError", (RuntimeError,), {})

    def raise_typed_oom(*_args, **_kwargs):
        raise fake_oom("CUDA out of memory. Tried to allocate 2.00 GiB")

    def raise_wrapped_oom(*_args, **_kwargs):
        raise RuntimeError("CUDA out of memory: tried to allocate 2.00 GiB")

    def raise_memory_error(*_args, **_kwargs):
        raise MemoryError()

    def raise_corrupt(*_args, **_kwargs):
        raise RuntimeError("PytorchStreamReader failed reading zip archive")

    previous = _install_fake_torch(raise_typed_oom)
    try:
        for load_fn, expected in (
            (raise_typed_oom, fake_oom),
            (raise_wrapped_oom, RuntimeError),
            (raise_memory_error, MemoryError),
        ):
            sys.modules["torch"].load = load_fn  # type: ignore[attr-defined]
            try:
                load_weights(target)
            except UnsafeModel:
                raise AssertionError("load-time OOM was masked as UnsafeModel") from None
            except expected:
                pass
            else:
                raise AssertionError("load-time OOM did not surface")
        sys.modules["torch"].load = raise_corrupt  # type: ignore[attr-defined]
        try:
            load_weights(target)
        except UnsafeModel:
            pass
        else:
            raise AssertionError("a non-OOM load failure was not wrapped as UnsafeModel")
    finally:
        _restore_torch(previous)


def _zip_with_storage(path: Path, blob: bytes, storage: bytes) -> None:
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("archive/data.pkl", blob)
        archive.writestr("archive/data/0", storage)


def _declare_entry_size(path: Path, entry: str, declared: int) -> None:
    """Rewrite one entry's declared uncompressed size in the central directory."""
    data = bytearray(path.read_bytes())
    at = 0
    while True:
        at = data.find(b"PK\x01\x02", at)
        if at < 0:
            raise AssertionError(f"entry {entry} not in central directory")
        name_len, extra_len, comment_len = struct.unpack_from("<HHH", data, at + 28)
        name = bytes(data[at + 46 : at + 46 + name_len]).decode()
        if name == entry:
            struct.pack_into("<I", data, at + 24, declared)
            path.write_bytes(bytes(data))
            return
        at += 46 + name_len + extra_len + comment_len


def test_storage_sizes_are_summed_before_load(tmp_path: Path) -> None:
    blob = pickle.dumps({"sr": 40000}, protocol=4)
    over = tmp_path / "over.pth"
    _zip_with_storage(over, blob, b"x" * 16)
    _declare_entry_size(over, "archive/data/0", MAX_STORAGE_BYTES + 1)
    try:
        checkpoint_pickle(over)
    except UnsafeModel:
        pass
    else:
        raise AssertionError("storage entries over the ceiling were accepted")

    under = tmp_path / "under.pth"
    _zip_with_storage(under, blob, b"x" * 16)
    assert checkpoint_pickle(under) == blob
    seen: dict[str, object] = {}

    def capture(stream, **kwargs):
        seen["kwargs"] = kwargs
        return {"sr": 40000}

    previous = _install_fake_torch(capture)
    try:
        assert load_weights(under) == {"sr": 40000}
    finally:
        _restore_torch(previous)
    assert seen["kwargs"] == {"map_location": "cpu", "weights_only": True}


def test_load_parses_the_walked_bytes(tmp_path: Path) -> None:
    target = tmp_path / "swap.pth"
    _zip_pth(target, pickle.dumps({"sr": 40000}, protocol=4))
    walked = target.read_bytes()
    seen: dict[str, object] = {}

    def capture(stream, **_kwargs):
        if isinstance(stream, (str, os.PathLike)):
            seen["data"] = Path(stream).read_bytes()
        else:
            seen["data"] = stream.read()
        return {"sr": 40000}

    real_assert = rvc_safe_load.assert_allowed_pickle

    def swap_after_walk(blob: bytes) -> None:
        real_assert(blob)
        # The file on disk changes after the walk, before the load.
        _zip_pth(target, pickle.dumps({"sr": 48000}, protocol=4))

    previous = _install_fake_torch(capture)
    rvc_safe_load.assert_allowed_pickle = swap_after_walk
    try:
        assert load_weights(target) == {"sr": 40000}
    finally:
        rvc_safe_load.assert_allowed_pickle = real_assert
        _restore_torch(previous)
    assert seen["data"] == walked, "torch.load did not parse the bytes the walker walked"


def _main() -> None:
    import tempfile

    with tempfile.TemporaryDirectory() as raw:
        folder = Path(raw)
        test_global_reduce_does_not_run(folder)
        test_stack_global_builtin_is_refused(folder)
        test_plain_dict_is_not_unpickled_with_pickle_load(folder)
        for name, run in (
            ("oom", test_load_oom_is_not_masked_as_unsafe),
            ("storage", test_storage_sizes_are_summed_before_load),
            ("swap", test_load_parses_the_walked_bytes),
        ):
            sub = folder / name
            sub.mkdir()
            run(sub)
    test_loader_sources_never_call_pickle_or_unsafe_torch()
    print("safe-load checks passed")


if __name__ == "__main__":
    _main()
