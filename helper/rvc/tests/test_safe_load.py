"""Unsafe pickles are refused and never run. These tests do not import torch."""

from __future__ import annotations

import os
import pickle
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from rvc_errors import RuntimeNotReady, UnsafeModel  # noqa: E402
from rvc_safe_load import load_weights  # noqa: E402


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


def _main() -> None:
    import tempfile

    with tempfile.TemporaryDirectory() as raw:
        folder = Path(raw)
        test_global_reduce_does_not_run(folder)
        test_stack_global_builtin_is_refused(folder)
        test_plain_dict_is_not_unpickled_with_pickle_load(folder)
    test_loader_sources_never_call_pickle_or_unsafe_torch()
    print("safe-load checks passed")


if __name__ == "__main__":
    _main()
