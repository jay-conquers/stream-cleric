"""Protocol, stdin EOF, and parent-pid exit. No torch and no base models."""

from __future__ import annotations

import json
import os
import pickle
import subprocess
import sys
import wave
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HELPER = ROOT / "rvc_helper.py"


def _helper(voices: Path, tmp: Path, parent: int) -> subprocess.Popen[str]:
    env = os.environ.copy()
    env["STREAM_CLERIC_RVC_PARENT_POLL"] = "0.05"
    env["HF_HUB_OFFLINE"] = "1"
    return subprocess.Popen(
        [
            sys.executable,
            str(HELPER),
            "--protocol-only",
            "--parent-pid",
            str(parent),
            "--voices",
            str(voices),
            "--tmp",
            str(tmp),
            "--device",
            "cpu",
        ],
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


def _wav(path: Path, frames: int, silent: bool) -> None:
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(16000)
        sample = b"\x00\x00" if silent else b"\x00\x10"
        handle.writeframes(sample * frames)


def _model(path: Path, bad: bool) -> None:
    if bad:

        class Boom:
            def __reduce__(self):
                return (os.system, ("echo ran",))

        blob = pickle.dumps(Boom(), protocol=4)
    else:
        blob = pickle.dumps({"sr": 40000, "version": "v2"}, protocol=4)
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("data.pkl", blob)


def test_protocol_paths(tmp_path: Path) -> None:
    voices = tmp_path / "voices"
    tmp = tmp_path / "tmp"
    voices.mkdir(parents=True)
    tmp.mkdir()
    good = voices / "plain.pth"
    bad = voices / "bad.pth"
    _model(good, bad=False)
    _model(bad, bad=True)
    outside = tmp_path / "outside.pth"
    _model(outside, bad=False)
    proc = _helper(voices, tmp, os.getpid())
    try:
        ready = _read(proc)
        assert ready["event"] == "ready"
        assert ready["proto"] == 1
        assert ready["device"] == "cpu"
        inspected = _send(proc, {"id": 7, "op": "inspect", "model": str(good), "index": ""})
        assert inspected["ok"] is True
        assert inspected["id"] == 7
        assert inspected["version"] == "v2"
        refused = _send(proc, {"id": 8, "op": "inspect", "model": str(bad), "index": ""})
        assert refused == {"id": 8, "ok": False, "code": "unsafe", "message": "Unsafe or unsupported file."}
        escaped = _send(proc, {"id": 9, "op": "inspect", "model": str(outside), "index": ""})
        assert escaped["ok"] is False
        assert "/" not in escaped["message"] and "\\" not in escaped["message"]
        incoming = tmp / "stream-cleric-rvc-in-1-2-3.wav"
        outgoing = tmp / "stream-cleric-rvc-out-1-2-3.wav"
        _wav(incoming, 16000, silent=False)
        converted = _send(
            proc,
            {
                "id": 10,
                "op": "convert",
                "model": str(good),
                "index": "",
                "input": str(incoming),
                "output": str(outgoing),
                "pitch": 99,
                "indexRate": 2,
                "protect": 1,
            },
        )
        assert converted["ok"] is True
        assert converted["id"] == 10
        assert outgoing.is_file() and outgoing.stat().st_size > 44
        short = tmp / "stream-cleric-rvc-in-1-2-4.wav"
        short_out = tmp / "stream-cleric-rvc-out-1-2-4.wav"
        _wav(short, 10, silent=False)
        audio = _send(
            proc,
            {"id": 11, "op": "convert", "model": str(good), "input": str(short), "output": str(short_out), "pitch": 0},
        )
        assert audio["ok"] is False and audio["code"] == "audio"
        silent = tmp / "stream-cleric-rvc-in-1-2-5.wav"
        silent_out = tmp / "stream-cleric-rvc-out-1-2-5.wav"
        _wav(silent, 16000, silent=True)
        quiet = _send(
            proc,
            {"id": 12, "op": "convert", "model": str(good), "input": str(silent), "output": str(silent_out), "pitch": 0},
        )
        assert quiet["code"] == "audio"
        unsafe_out_in = tmp / "stream-cleric-rvc-in-1-2-6.wav"
        unsafe_out = tmp / "stream-cleric-rvc-out-1-2-6.wav"
        _wav(unsafe_out_in, 16000, silent=False)
        blocked = _send(
            proc,
            {"id": 13, "op": "convert", "model": str(bad), "input": str(unsafe_out_in), "output": str(unsafe_out), "pitch": 0},
        )
        assert blocked["code"] == "unsafe"
        assert not unsafe_out.exists()
        unloaded = _send(proc, {"id": 14, "op": "unload"})
        assert unloaded["ok"] is True
        evicted = _send(proc, {"id": 15, "op": "evict", "model": str(good)})
        assert evicted == {"id": 15, "ok": True}
        closed = _send(proc, {"id": 16, "op": "shutdown"})
        assert closed["ok"] is True
        assert proc.wait(timeout=5) == 0
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)


def test_stdin_eof_exits(tmp_path: Path) -> None:
    voices = tmp_path / "voices"
    tmp = tmp_path / "tmp"
    voices.mkdir(parents=True)
    tmp.mkdir()
    proc = _helper(voices, tmp, os.getpid())
    assert _read(proc)["event"] == "ready"
    assert proc.stdin is not None
    proc.stdin.close()
    assert proc.wait(timeout=5) == 0


def test_dead_parent_exits(tmp_path: Path) -> None:
    """The helper is blocked on stdin when the watched process dies."""
    voices = tmp_path / "voices"
    tmp = tmp_path / "tmp"
    voices.mkdir(parents=True)
    tmp.mkdir()
    parent = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    proc = _helper(voices, tmp, parent.pid or 0)
    try:
        assert _read(proc)["event"] == "ready"
        parent.kill()
        parent.wait(timeout=5)
        assert proc.wait(timeout=5) == 0
    finally:
        if parent.poll() is None:
            parent.kill()
            parent.wait(timeout=5)
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)


def test_already_dead_parent_exits(tmp_path: Path) -> None:
    voices = tmp_path / "voices"
    tmp = tmp_path / "tmp"
    voices.mkdir(parents=True)
    tmp.mkdir()
    parent = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    parent.kill()
    parent.wait(timeout=5)
    proc = _helper(voices, tmp, parent.pid or 0)
    try:
        assert proc.wait(timeout=5) == 0
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)


def test_thread_cap_keeps_an_override() -> None:
    sys.path.insert(0, str(ROOT))
    import rvc_helper

    saved = {key: os.environ.get(key) for key in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMEXPR_NUM_THREADS")}
    try:
        for key in saved:
            os.environ.pop(key, None)
        rvc_helper.cap_threads()
        expect = str(max(1, (os.cpu_count() or 1) // 3))
        assert os.environ["OMP_NUM_THREADS"] == expect
        os.environ["OMP_NUM_THREADS"] = "2"
        rvc_helper.cap_threads()
        assert os.environ["OMP_NUM_THREADS"] == "2"
    finally:
        for key, value in saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
    source = HELPER.read_text(encoding="utf-8")
    main = source.split("def main", 1)[1].split("def _inspect", 1)[0]
    nice = main.find("lower_priority()")
    cap = main.find("cap_threads()")
    engine = main.find("from engine import")
    assert nice != -1 and cap != -1 and engine != -1
    assert nice < engine and cap < engine


def test_inspect_oom_and_budget() -> None:
    sys.path.insert(0, str(ROOT))
    import engine

    class Engine(engine.RvcEngine):
        def __init__(self) -> None:
            super().__init__("cuda")
            self.torch_device = "cuda:0"
            self.calls = 0

        def _convert(self, *args, **kwargs):
            import time

            time.sleep(0.01)
            self.calls += 1
            if self.calls == 1:
                raise RuntimeError("CUDA out of memory")
            return {"sr": 40000, "device": "cpu", "fellBack": False}

        def _to_cpu(self) -> None:
            self.torch_device = "cpu"
            self.report_device = "cpu"
            self._fell_back = True

    tight = Engine()
    try:
        tight.convert("m", "", "in", "out", 0, 0.5, 0.33, 0)
        raise AssertionError("expected oom")
    except engine.OutOfMemory:
        pass
    assert tight.calls == 1
    assert tight.torch_device == "cpu"

    wide = Engine()
    result = wide.convert("m", "", "in", "out", 0, 0.5, 0.33, 60_000)
    assert wide.calls == 2
    assert result["fellBack"] is True

    def boom(_path: str):
        raise RuntimeError("CUDA out of memory")

    engine.load_weights = boom
    try:
        engine.RvcEngine("cpu").inspect("voice.pth", "")
        raise AssertionError("expected oom")
    except engine.OutOfMemory:
        pass


def test_oom_is_not_a_bad_model() -> None:
    sys.path.insert(0, str(ROOT))
    from engine import _oom, _pick

    class OutOfMemoryError(RuntimeError):
        pass

    assert _oom(OutOfMemoryError("cuda"))
    assert _oom(RuntimeError("CUDA out of memory"))
    assert not _oom(RuntimeError("bad checkpoint"))
    assert _pick("auto", True, False, False) == "cuda:0"
    assert _pick("cuda", False, False, False) is None
    assert _pick("cpu", True, True, True) == "cpu"
    test_inspect_oom_and_budget()


def test_index_bounds(tmp_path: Path) -> None:
    """06-M1: an oversized index header is refused at load, before reconstruct_n."""
    sys.path.insert(0, str(ROOT))
    import types

    import rvc_index

    tmp_path.mkdir(parents=True, exist_ok=True)

    class Stub:
        def __init__(self, dimension: int, total: int) -> None:
            self.d = dimension
            self.ntotal = total
            self.reconstructed = False

        def reconstruct_n(self, start: int, count: int) -> None:
            self.reconstructed = True

    holder: dict = {}
    fake = types.ModuleType("faiss")
    fake.deserialize_index = lambda _blob: holder["index"]  # type: ignore[attr-defined]
    # load_faiss_index imports numpy only to wrap the blob for faiss; CI has
    # no numpy, so stub it the same way faiss is stubbed (frombuffer is the
    # only call, and the fake faiss ignores the wrapped value).
    fake_np = types.ModuleType("numpy")
    fake_np.uint8 = "uint8"  # type: ignore[attr-defined]
    fake_np.frombuffer = lambda blob, dtype=None: blob  # type: ignore[attr-defined]
    saved = sys.modules.get("faiss")
    saved_np = sys.modules.get("numpy")
    sys.modules["faiss"] = fake
    sys.modules["numpy"] = fake_np
    try:
        path = tmp_path / "voice.index"
        path.write_bytes(b"12345678")
        for dimension, total in ((768, 10**9), (8192, 10), (768, 400_000), (256, 2_000_000)):
            holder["index"] = Stub(dimension, total)
            try:
                rvc_index.load_faiss_index(str(path))
                raise AssertionError(f"expected refusal for d={dimension} ntotal={total}")
            except OSError:
                pass
            assert holder["index"].reconstructed is False
        holder["index"] = Stub(768, 1000)
        assert rvc_index.load_faiss_index(str(path)) is holder["index"]
        holder["index"] = Stub(256, 100_000)
        assert rvc_index.load_faiss_index(str(path)) is holder["index"]
    finally:
        if saved is None:
            sys.modules.pop("faiss", None)
        else:
            sys.modules["faiss"] = saved
        if saved_np is None:
            sys.modules.pop("numpy", None)
        else:
            sys.modules["numpy"] = saved_np


def test_overlong_line_is_refused_and_resyncs(tmp_path: Path) -> None:
    """06-L1: a valid-JSON line over the cap gets the generic failure; the next line is served."""
    voices = tmp_path / "voices"
    tmp = tmp_path / "tmp"
    voices.mkdir(parents=True)
    tmp.mkdir()
    proc = _helper(voices, tmp, os.getpid())
    try:
        assert _read(proc)["event"] == "ready"
        assert proc.stdin is not None
        padded = json.dumps({"id": 5, "op": "unload", "pad": "x" * (1024 * 1024)}) + "\n"
        assert len(padded) > 1024 * 1024
        proc.stdin.write(padded)
        proc.stdin.flush()
        refused = _read(proc)
        assert refused == {"ok": False, "code": "internal", "message": "The voice engine failed."}
        served = _send(proc, {"id": 6, "op": "unload"})
        assert served == {"id": 6, "ok": True}
        closed = _send(proc, {"id": 7, "op": "shutdown"})
        assert closed["ok"] is True
        assert proc.wait(timeout=5) == 0
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)


def test_clamp_nonfinite() -> None:
    """06-L2: NaN and infinities resolve to the parameter default, like the TS side."""
    sys.path.insert(0, str(ROOT))
    from engine import _clamp

    nan = float("nan")
    inf = float("inf")
    assert _clamp(nan, 0.0, 1.0, 0.5) == 0.5
    assert _clamp(nan, 0.0, 0.5, 0.33) == 0.33
    assert _clamp(inf, 0.0, 1.0, 0.5) == 0.5
    assert _clamp(-inf, 0.0, 1.0, 0.5) == 0.5
    assert 0.0 <= _clamp(nan, 0.0, 1.0) <= 1.0
    assert _clamp(2.0, 0.0, 1.0, 0.5) == 1.0
    assert _clamp(-1.0, 0.0, 1.0, 0.5) == 0.0
    assert _clamp(0.25, 0.0, 1.0, 0.5) == 0.25


def test_voice_lru_uses_mtime_ns(tmp_path: Path) -> None:
    """06-L6: a same-size, same-second replacement with a new mtime_ns reloads."""
    sys.path.insert(0, str(ROOT))
    import engine

    tmp_path.mkdir(parents=True, exist_ok=True)
    path = tmp_path / "voice.pth"
    path.write_bytes(b"12345678")
    base_ns = 1_700_000_000_000_000_000
    os.utime(path, ns=(base_ns, base_ns))
    eng = engine.RvcEngine("cpu")
    loads: list = []

    def fake_load(model: str, ident):
        loads.append(ident)
        return engine._Voice(ident, object(), 40000, "v2", True)

    eng._load_voice = fake_load  # type: ignore[method-assign]
    eng._voice(str(path))
    eng._voice(str(path))
    assert len(loads) == 1
    path.write_bytes(b"87654321")
    os.utime(path, ns=(base_ns, base_ns + 500_000_000))
    eng._voice(str(path))
    assert len(loads) == 2


def test_voice_lru_holds_three(tmp_path: Path) -> None:
    """The loaded pool is three: a fourth distinct voice evicts the least recently used."""
    sys.path.insert(0, str(ROOT))
    import engine

    tmp_path.mkdir(parents=True, exist_ok=True)
    eng = engine.RvcEngine("cpu")
    loads: list = []

    def fake_load(model: str, ident):
        loads.append(model)
        return engine._Voice(ident, object(), 40000, "v2", True)

    eng._load_voice = fake_load  # type: ignore[method-assign]
    paths = []
    for name in ("one", "two", "three", "four"):
        path = tmp_path / f"{name}.pth"
        path.write_bytes(b"12345678")
        paths.append(str(path))
    for index in range(3):
        eng._voice(paths[index])
    assert list(eng._voices) == paths[:3]
    # Touching the oldest keeps it: after one, two, three, zero, the second
    # is the least recently used and the fourth load evicts only it.
    eng._voice(paths[0])
    eng._voice(paths[3])
    assert list(eng._voices) == [paths[2], paths[0], paths[3]]
    assert len(loads) == 4
    # Every remaining voice is still the one it loaded, not a reload.
    eng._voice(paths[0])
    assert len(loads) == 4


def test_oom_phrasings() -> None:
    """06-L7: ROCm/MPS/allocation phrasings match; a generic error does not."""
    sys.path.insert(0, str(ROOT))
    from engine import _oom

    assert _oom(RuntimeError("HIP out of memory: tried to allocate 2.00 GiB"))
    assert _oom(RuntimeError("hipErrorOutOfMemory"))
    assert _oom(RuntimeError("MPS backend out of memory (MPS allocated: 1.00 GiB, other allocations: 512 MiB)"))
    assert _oom(RuntimeError("Unable to allocate 2.00 GiB for an array with shape (1000, 1000)"))
    assert _oom(MemoryError("cannot allocate"))
    assert not _oom(RuntimeError("bad checkpoint"))
    assert not _oom(RuntimeError("invalid argument: expected a tensor"))


def test_hubert_failure_is_cached(tmp_path: Path) -> None:
    """06-I1: a failed HuBERT load is attempted once per process, not once per line."""
    sys.path.insert(0, str(ROOT))
    import types

    import engine

    tmp_path.mkdir(parents=True, exist_ok=True)
    hubert_dir = tmp_path / "hubert"
    hubert_dir.mkdir()
    (hubert_dir / "config.json").write_text("{}", encoding="utf-8")
    rmvpe = tmp_path / "rmvpe.pt"
    rmvpe.write_bytes(b"x")
    saved_env = {key: os.environ.get(key) for key in ("STREAM_CLERIC_RVC_HUBERT", "STREAM_CLERIC_RVC_RMVPE")}
    os.environ["STREAM_CLERIC_RVC_HUBERT"] = str(hubert_dir)
    os.environ["STREAM_CLERIC_RVC_RMVPE"] = str(rmvpe)
    calls = {"count": 0}
    package = types.ModuleType("infer")
    package.__path__ = []  # type: ignore[attr-defined]
    hubert_module = types.ModuleType("infer.hubert")

    def load_hubert_model(_device, is_half=False):
        calls["count"] += 1
        raise RuntimeError("corrupt base model")

    hubert_module.load_hubert_model = load_hubert_model  # type: ignore[attr-defined]
    saved_modules = {name: sys.modules.get(name) for name in ("infer", "infer.hubert")}
    sys.modules["infer"] = package
    sys.modules["infer.hubert"] = hubert_module
    try:
        eng = engine.RvcEngine("cpu")
        for _ in range(2):
            try:
                eng._hubert_model()
                raise AssertionError("expected the load to fail")
            except RuntimeError:
                pass
        assert calls["count"] == 1
        eng.unload()
        try:
            eng._hubert_model()
            raise AssertionError("expected the load to fail")
        except RuntimeError:
            pass
        assert calls["count"] == 2
    finally:
        for name, module in saved_modules.items():
            if module is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = module
        for key, value in saved_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


def test_hubert_failure_cache_invalidates_on_file_change(tmp_path: Path) -> None:
    """A cached HuBERT failure must not outlive the files it failed on:
    placing the missing model file changes the identity and the next line
    retries (and can succeed) without a helper restart."""
    sys.path.insert(0, str(ROOT))
    import types

    import engine

    tmp_path.mkdir(parents=True, exist_ok=True)
    hubert_dir = tmp_path / "hubert"
    hubert_dir.mkdir()
    (hubert_dir / "config.json").write_text("{}", encoding="utf-8")
    rmvpe = tmp_path / "rmvpe.pt"
    rmvpe.write_bytes(b"x")
    saved_env = {key: os.environ.get(key) for key in ("STREAM_CLERIC_RVC_HUBERT", "STREAM_CLERIC_RVC_RMVPE")}
    os.environ["STREAM_CLERIC_RVC_HUBERT"] = str(hubert_dir)
    os.environ["STREAM_CLERIC_RVC_RMVPE"] = str(rmvpe)
    calls = {"count": 0}
    package = types.ModuleType("infer")
    package.__path__ = []  # type: ignore[attr-defined]
    hubert_module = types.ModuleType("infer.hubert")

    def load_hubert_model(_device, is_half=False):
        calls["count"] += 1
        if not (hubert_dir / "pytorch_model.bin").exists():
            raise FileNotFoundError("pytorch_model.bin")
        return "hubert-model"

    hubert_module.load_hubert_model = load_hubert_model  # type: ignore[attr-defined]
    saved_modules = {name: sys.modules.get(name) for name in ("infer", "infer.hubert")}
    sys.modules["infer"] = package
    sys.modules["infer.hubert"] = hubert_module
    try:
        eng = engine.RvcEngine("cpu")
        for _ in range(2):
            try:
                eng._hubert_model()
                raise AssertionError("expected the load to fail")
            except engine.BaseModelsMissing:
                pass
        # Unchanged files: the failure was cached, the load ran once.
        assert calls["count"] == 1
        (hubert_dir / "pytorch_model.bin").write_bytes(b"model")
        assert eng._hubert_model() == "hubert-model"
        assert calls["count"] == 2
    finally:
        for name, module in saved_modules.items():
            if module is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = module
        for key, value in saved_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


def test_engine_evict(tmp_path: Path) -> None:
    """evict drops one voice and its warm mark; HuBERT and the other voices stay."""
    sys.path.insert(0, str(ROOT))
    import engine

    tmp_path.mkdir(parents=True, exist_ok=True)
    eng = engine.RvcEngine("cpu")
    loads: list = []

    def fake_load(model: str, ident):
        loads.append(model)
        return engine._Voice(ident, object(), 40000, "v2", True)

    eng._load_voice = fake_load  # type: ignore[method-assign]
    one_path = tmp_path / "one.pth"
    two_path = tmp_path / "two.pth"
    one_path.write_bytes(b"12345678")
    two_path.write_bytes(b"12345678")
    one = eng._voice(str(one_path))
    two = eng._voice(str(two_path))
    eng._warmed.update({one.ident, two.ident})
    hubert = object()
    eng._hubert = hubert

    eng.evict(str(one_path))
    assert list(eng._voices) == [str(two_path)]
    assert one.ident not in eng._warmed
    assert two.ident in eng._warmed
    assert eng._hubert is hubert
    assert len(loads) == 2
    # Evicting a voice that is not loaded, or never was, is a no-op success.
    eng.evict(str(one_path))
    eng.evict(str(tmp_path / "never.pth"))
    assert list(eng._voices) == [str(two_path)]
    assert two.ident in eng._warmed
    # Only the evicted voice reloads; the other one is still the same object.
    eng._voice(str(one_path))
    assert len(loads) == 3
    eng._voice(str(two_path))
    assert len(loads) == 3


def test_engine_warmup(tmp_path: Path) -> None:
    """Engine.warmup pays the cold path once: voice, HuBERT, one throwaway convert."""
    sys.path.insert(0, str(ROOT))
    import engine

    tmp_path.mkdir(parents=True, exist_ok=True)
    voices = tmp_path / "voices"
    tmp = tmp_path / "tmp"
    voices.mkdir()
    tmp.mkdir()
    model = voices / "voice.pth"
    model.write_bytes(b"12345678")
    hubert = tmp_path / "hubert"
    hubert.mkdir()
    (hubert / "config.json").write_text("{}", encoding="utf-8")
    rmvpe = tmp_path / "rmvpe.pt"
    rmvpe.write_bytes(b"x")
    saved_env = {key: os.environ.get(key) for key in ("STREAM_CLERIC_RVC_HUBERT", "STREAM_CLERIC_RVC_RMVPE")}
    os.environ["STREAM_CLERIC_RVC_HUBERT"] = str(hubert)
    os.environ["STREAM_CLERIC_RVC_RMVPE"] = str(rmvpe)
    order: list = []

    def fake_voice(path: str):
        order.append("voice")
        stat = os.stat(path)
        loaded = engine._Voice((path, stat.st_size, stat.st_mtime_ns), object(), 40000, "v2", True)
        eng._voices[path] = loaded
        return loaded

    def fake_hubert():
        order.append("hubert")
        return object()

    def fake_convert(model_path, index, source, target, pitch, index_rate, protect):
        order.append("convert")
        with wave.open(source, "rb") as handle:
            assert handle.getframerate() == 16000
            assert handle.getnchannels() == 1
            assert handle.getsampwidth() == 2
            frames = handle.getnframes()
            assert frames >= int(16000 * 0.05)
            raw = handle.readframes(frames)
        samples = [abs(int.from_bytes(raw[at : at + 2], "little", signed=True)) for at in range(0, len(raw), 2)]
        assert max(samples) > 100, "the warm-up input must not be silent: _read_wav refuses it"
        assert os.path.commonpath([str(tmp), source]) == str(tmp)
        return {"sr": 40000, "device": "cpu", "fellBack": False}

    eng = engine.RvcEngine("cpu")
    eng._voice = fake_voice  # type: ignore[method-assign]
    eng._hubert_model = fake_hubert  # type: ignore[method-assign]
    eng._convert = fake_convert  # type: ignore[method-assign]
    try:
        assert eng.warmup(str(model), "", str(tmp)) == {"sr": 40000, "device": "cpu"}
        assert order == ["voice", "hubert", "convert"]
        # The throwaway wav and its folder are gone.
        assert list(tmp.iterdir()) == []
        # Idempotent while the voice stays loaded.
        assert eng.warmup(str(model), "", str(tmp)) == {"sr": 40000, "device": "cpu"}
        assert order == ["voice", "hubert", "convert"]
        # unload() drops the models and the warm mark together.
        eng.unload()
        eng.warmup(str(model), "", str(tmp))
        assert order.count("convert") == 2
        # A failed warm-up is mapped and does not mark the voice warm.
        def oom(*_args, **_kwargs):
            raise RuntimeError("CUDA out of memory")

        eng._convert = oom  # type: ignore[method-assign]
        eng.unload()
        try:
            eng.warmup(str(model), "", str(tmp))
            raise AssertionError("expected oom")
        except engine.OutOfMemory:
            pass
        assert eng._warmed == set()
        assert list(tmp.iterdir()) == []
    finally:
        for key, value in saved_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


def test_warmup_op(tmp_path: Path) -> None:
    """The warmup op drives the engine and maps a failure to its usual code."""
    sys.path.insert(0, str(ROOT))
    import contextlib
    import io

    import engine
    import rvc_helper

    voices = tmp_path / "voices"
    tmp = tmp_path / "tmp"
    voices.mkdir(parents=True)
    tmp.mkdir()
    good = voices / "plain.pth"
    bad = voices / "bad.pth"
    boom = voices / "boom.pth"
    oom = voices / "oom.pth"
    for path in (good, boom, oom):
        _model(path, bad=False)
    _model(bad, bad=True)
    calls: list = []

    class FakeEngine:
        torch_version = "0"
        devices = ["cpu"]
        report_device = "cpu"
        effective_precision = "fp32"

        def __init__(self, prefer: str, precision: str = "fp32") -> None:
            self.prefer = prefer
            self.precision = precision

        def start(self) -> None:
            calls.append("start")

        def warmup(self, model: str, index: str, folder: str) -> dict:
            calls.append((os.path.basename(model), index, folder))
            if os.path.basename(model) == "boom.pth":
                raise engine.ModelProblem()
            if os.path.basename(model) == "oom.pth":
                raise engine.OutOfMemory()
            return {"sr": 40000, "device": "cpu"}

    lines = [
        {"id": 1, "op": "warmup", "model": str(good), "index": ""},
        {"id": 2, "op": "warmup", "model": str(boom), "index": ""},
        {"id": 3, "op": "warmup", "model": str(oom), "index": ""},
        {"id": 4, "op": "warmup", "model": str(bad), "index": ""},
        {"id": 5, "op": "warmup", "model": str(tmp_path / "outside.pth"), "index": ""},
        {"id": 6, "op": "shutdown"},
    ]
    saved = (engine.RvcEngine, rvc_helper.lower_priority, sys.stdin)
    engine.RvcEngine = FakeEngine  # type: ignore[assignment]
    rvc_helper.lower_priority = lambda: None  # type: ignore[assignment]
    sys.stdin = io.StringIO("\n".join(json.dumps(item) for item in lines) + "\n")
    out = io.StringIO()
    try:
        with contextlib.redirect_stdout(out):
            code = rvc_helper.main(["--parent-pid", "0", "--device", "cpu", "--voices", str(voices), "--tmp", str(tmp)])
    finally:
        engine.RvcEngine, rvc_helper.lower_priority, sys.stdin = saved
    replies = [json.loads(line) for line in out.getvalue().splitlines()]
    assert code == 0
    assert replies[0]["event"] == "ready"
    assert calls[0] == "start"
    assert calls[1] == ("plain.pth", "", str(tmp))
    assert replies[1] == {"id": 1, "ok": True, "sr": 40000, "device": "cpu"}
    assert replies[2] == {"id": 2, "ok": False, "code": "model", "message": "That character voice could not be read."}
    assert replies[3]["ok"] is False and replies[3]["code"] == "oom"
    assert replies[4]["ok"] is False and replies[4]["code"] == "unsafe"
    assert replies[5]["ok"] is False and "/" not in replies[5]["message"] and "\\" not in replies[5]["message"]
    assert replies[6] == {"id": 6, "ok": True}


def test_evict_op(tmp_path: Path) -> None:
    """The evict op drops one voice and keeps warmup a conversion-class op."""
    sys.path.insert(0, str(ROOT))
    import contextlib
    import io

    import engine
    import rvc_helper

    voices = tmp_path / "voices"
    tmp = tmp_path / "tmp"
    voices.mkdir(parents=True)
    tmp.mkdir()
    good = voices / "plain.pth"
    missing = voices / "missing.pth"
    _model(good, bad=False)
    calls: list = []

    class FakeEngine:
        torch_version = "0"
        devices = ["cpu"]
        report_device = "cpu"
        effective_precision = "fp32"

        def __init__(self, prefer: str, precision: str = "fp32") -> None:
            self.prefer = prefer
            self.precision = precision

        def start(self) -> None:
            calls.append("start")

        def warmup(self, model: str, index: str, folder: str) -> dict:
            calls.append(("warmup", os.path.basename(model), index, folder))
            return {"sr": 40000, "device": "cpu"}

        def evict(self, model: str) -> None:
            calls.append(("evict", os.path.basename(model)))

    lines = [
        {"id": 1, "op": "evict", "model": str(good)},
        {"id": 2, "op": "evict", "model": str(tmp_path / "outside.pth")},
        {"id": 3, "op": "evict", "model": str(missing)},
        {"id": 4, "op": "warmup", "model": str(good), "index": ""},
        {"id": 5, "op": "evict", "model": str(good)},
        {"id": 6, "op": "shutdown"},
    ]
    saved = (engine.RvcEngine, rvc_helper.lower_priority, sys.stdin)
    engine.RvcEngine = FakeEngine  # type: ignore[assignment]
    rvc_helper.lower_priority = lambda: None  # type: ignore[assignment]
    sys.stdin = io.StringIO("\n".join(json.dumps(item) for item in lines) + "\n")
    out = io.StringIO()
    try:
        with contextlib.redirect_stdout(out):
            code = rvc_helper.main(["--parent-pid", "0", "--device", "cpu", "--voices", str(voices), "--tmp", str(tmp)])
    finally:
        engine.RvcEngine, rvc_helper.lower_priority, sys.stdin = saved
    replies = [json.loads(line) for line in out.getvalue().splitlines()]
    assert code == 0
    assert replies[0]["event"] == "ready"
    assert replies[1] == {"id": 1, "ok": True}
    assert calls[1] == ("evict", "plain.pth")
    # A path outside the voices folder is the generic refusal.
    assert replies[2]["ok"] is False and replies[2]["code"] == "internal"
    # A missing model is a model error, like inspect.
    assert replies[3]["ok"] is False and replies[3]["code"] == "model"
    assert replies[4] == {"id": 4, "ok": True, "sr": 40000, "device": "cpu"}
    assert calls[2] == ("warmup", "plain.pth", "", str(tmp))
    assert replies[5] == {"id": 5, "ok": True}
    assert calls[3] == ("evict", "plain.pth")
    assert replies[6] == {"id": 6, "ok": True}


def _main() -> None:
    import tempfile

    test_thread_cap_keeps_an_override()
    test_oom_is_not_a_bad_model()
    test_clamp_nonfinite()
    test_oom_phrasings()
    with tempfile.TemporaryDirectory() as raw:
        folder = Path(raw)
        test_protocol_paths(folder / "proto")
        test_stdin_eof_exits(folder / "eof")
        test_dead_parent_exits(folder / "parent")
        test_already_dead_parent_exits(folder / "already")
        test_index_bounds(folder / "index")
        test_overlong_line_is_refused_and_resyncs(folder / "long")
        test_voice_lru_uses_mtime_ns(folder / "lru")
        test_voice_lru_holds_three(folder / "lru-three")
        test_hubert_failure_is_cached(folder / "hubert")
        test_hubert_failure_cache_invalidates_on_file_change(folder / "hubert2")
        test_engine_warmup(folder / "warm-engine")
        test_engine_evict(folder / "evict-engine")
        test_warmup_op(folder / "warm-op")
        test_evict_op(folder / "evict-op")
    print("protocol checks passed")


if __name__ == "__main__":
    _main()
