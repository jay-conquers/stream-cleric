#!/usr/bin/env python3
"""Character-voice helper. One JSON object per line on stdin and stdout.

stderr is a log, never the protocol. The process exits when stdin closes and
when the parent pid is gone. It does not listen on a socket and it does not
use the network.

--protocol-only answers the protocol without torch. The app never passes it.
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import re
import sys
import threading
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent
VENDOR = ROOT / "vendor" / "rvc_webui"
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(VENDOR))

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
os.environ["HF_DATASETS_OFFLINE"] = "1"
os.environ["PYTORCH_ENABLE_MPS_FALLBACK"] = "1"

from rvc_errors import AudioProblem, HelperError, ModelProblem, UnsafeModel  # noqa: E402
from rvc_safe_load import assert_allowed_pickle, checkpoint_pickle  # noqa: E402

WAV_NAME = re.compile(r"^stream-cleric-rvc-(in|out)-\d+-\d+-\d+\.wav$")

# Mirrors RVC_MAX_LINE_BYTES in src/main/tts/rvc-helper.ts: the TS side caps
# the lines it reads from the helper at 1 MiB, so the helper caps the lines
# it accepts at the same size. Counted in characters on the text stream;
# a multibyte line is bounded to a few times this in bytes.
MAX_LINE_CHARS = 1024 * 1024


def lower_priority() -> None:
    """Run below normal so a conversion does not take the game or the encoder.

    This runs before torch is imported. The CPU cost of that import is the
    cold start, and it should not sit at normal priority either.
    """
    try:
        os.nice(10)
    except (AttributeError, OSError):
        pass
    if os.name != "nt":
        return
    try:
        import ctypes

        handle = ctypes.windll.kernel32.GetCurrentProcess()
        # BELOW_NORMAL_PRIORITY_CLASS
        ctypes.windll.kernel32.SetPriorityClass(handle, 0x00004000)
    except Exception:
        return


def cap_threads() -> None:
    """One third of the cores, at least one. A value already set is the override."""
    cores = os.cpu_count() or 1
    cap = str(max(1, cores // 3))
    for key in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMEXPR_NUM_THREADS"):
        os.environ.setdefault(key, cap)


def main(argv: list[str] | None = None) -> int:
    lower_priority()
    cap_threads()
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--parent-pid", type=int, default=0)
    parser.add_argument("--device", default="auto")
    parser.add_argument("--precision", default="fp32")
    parser.add_argument("--voices", default="")
    parser.add_argument("--tmp", default="")
    parser.add_argument("--hubert", default="")
    parser.add_argument("--rmvpe", default="")
    parser.add_argument("--protocol-only", action="store_true")
    args = parser.parse_args(argv)
    if args.hubert:
        os.environ["STREAM_CLERIC_RVC_HUBERT"] = args.hubert
    if args.rmvpe:
        os.environ["STREAM_CLERIC_RVC_RMVPE"] = args.rmvpe
    _watch_parent(args.parent_pid)
    engine = None
    torch_version = ""
    devices = ["cpu"]
    device = "cpu"
    precision = "fp32"
    if not args.protocol_only:
        try:
            from engine import RvcEngine

            engine = RvcEngine(args.device, args.precision)
            engine.start()
            torch_version = engine.torch_version
            devices = list(engine.devices)
            device = engine.report_device
            precision = engine.effective_precision
        except Exception:
            sys.stderr.write("engine did not start\n")
            return 1
    _reply({"event": "ready", "proto": 1, "python": platform.python_version(), "torch": torch_version, "devices": devices, "device": device, "precision": precision})
    while True:
        line = sys.stdin.readline(MAX_LINE_CHARS + 2)
        if line == "":
            return 0
        if len(line) > MAX_LINE_CHARS and not line.endswith("\n"):
            # Over-long line: drain the rest of it so the next read starts at
            # a line boundary, answer with the fixed generic failure (an
            # over-long line carries no parseable id), and keep serving.
            while line and not line.endswith("\n"):
                line = sys.stdin.readline(MAX_LINE_CHARS + 2)
            _reply({"ok": False, "code": "internal", "message": "The voice engine failed."})
            continue
        text = line.strip()
        if len(text) > MAX_LINE_CHARS:
            _reply({"ok": False, "code": "internal", "message": "The voice engine failed."})
            continue
        if not text:
            continue
        try:
            message = json.loads(text)
        except json.JSONDecodeError:
            _reply({"ok": False, "code": "internal", "message": "The voice engine failed."})
            continue
        if not isinstance(message, dict):
            _reply({"ok": False, "code": "internal", "message": "The voice engine failed."})
            continue
        op = message.get("op")
        if op == "shutdown":
            _reply(_with_id(message, {"ok": True}))
            return 0
        try:
            if op == "unload":
                if engine is not None:
                    engine.unload()
                payload = {"ok": True}
            elif op == "inspect":
                payload = {"ok": True, **_inspect(engine, args, message)}
            elif op == "warmup":
                payload = {"ok": True, **_warmup(engine, args, message)}
            elif op == "evict":
                payload = {"ok": True, **_evict(engine, args, message)}
            elif op == "convert":
                payload = {"ok": True, **_convert(engine, args, message)}
            else:
                payload = {"ok": False, "code": "internal", "message": "The voice engine failed."}
        except HelperError as err:
            payload = {"ok": False, "code": err.code, "message": err.message}
        except Exception:
            sys.stderr.write("request failed\n")
            payload = {"ok": False, "code": "internal", "message": "The voice engine failed."}
        _reply(_with_id(message, payload))


def _inspect(engine, args, message: dict) -> dict:
    model = _inside(str(message.get("model", "")), args.voices)
    index = str(message.get("index", "") or "")
    if index:
        index = _inside(index, args.voices)
    _scan_file(model)
    if engine is None:
        return {"sr": 40000, "version": "v2", "f0": True, "indexOk": True}
    return engine.inspect(model, index)


def _warmup(engine, args, message: dict) -> dict:
    """The full cold path for one voice, with no budget. Its wav is thrown away."""
    model = _inside(str(message.get("model", "")), args.voices)
    index = str(message.get("index", "") or "")
    if index:
        index = _inside(index, args.voices)
    _scan_file(model)
    if engine is None:
        return {"sr": 40000}
    return engine.warmup(model, index, args.tmp)


def _evict(engine, args, message: dict) -> dict:
    """Drop one voice's loaded model. HuBERT and the other voices stay."""
    model = _inside(str(message.get("model", "")), args.voices)
    _scan_file(model)
    if engine is not None:
        engine.evict(model)
    return {}


def _convert(engine, args, message: dict) -> dict:
    model = _inside(str(message.get("model", "")), args.voices)
    index = str(message.get("index", "") or "")
    if index:
        index = _inside(index, args.voices)
    _scan_file(model)
    incoming = _wav(str(message.get("input", "")), args.tmp, "in")
    outgoing = _wav(str(message.get("output", "")), args.tmp, "out")
    pitch = _pitch(message.get("pitch", 0))
    if engine is None:
        _copy_practice(incoming, outgoing)
        return {"ms": 0, "sr": 40000, "device": "cpu"}
    import time

    started = time.perf_counter()
    budget = message.get("budgetMs")
    budget_ms = float(budget) if isinstance(budget, (int, float)) and not isinstance(budget, bool) and budget >= 0 else None
    result = engine.convert(
        model,
        index,
        incoming,
        outgoing,
        pitch,
        _number(message.get("indexRate", 0.5), 0.5),
        _number(message.get("protect", 0.33), 0.33),
        budget_ms,
    )
    result["ms"] = int((time.perf_counter() - started) * 1000)
    return result


def _scan_file(path: str) -> None:
    try:
        assert_allowed_pickle(checkpoint_pickle(path))
    except FileNotFoundError as err:
        raise ModelProblem() from err
    except UnsafeModel as err:
        raise UnsafeModel() from err


def _copy_practice(source: str, dest: str) -> None:
    """Protocol-only stand-in. It checks the wav and copies it. It does not convert."""
    try:
        with wave.open(source, "rb") as handle:
            rate = handle.getframerate()
            frames = handle.getnframes()
            blob = handle.readframes(frames)
            channels = handle.getnchannels()
            width = handle.getsampwidth()
    except Exception as err:
        raise AudioProblem() from err
    if rate <= 0 or channels < 1 or width != 2 or frames < int(rate * 0.05):
        raise AudioProblem()
    if not blob or blob.strip(b"\x00") == b"":
        raise AudioProblem()
    os.makedirs(os.path.dirname(dest) or ".", exist_ok=True)
    with open(source, "rb") as incoming, open(dest, "wb") as outgoing:
        outgoing.write(incoming.read())


def _inside(path: str, root: str) -> str:
    if not path or not root or "\x00" in path or "\x00" in root:
        raise HelperError("The voice engine failed.")
    if os.path.islink(path):
        raise HelperError("The voice engine failed.")
    root_real = os.path.realpath(root)
    if os.path.lexists(path):
        target = os.path.realpath(path)
    else:
        parent = os.path.realpath(os.path.dirname(os.path.abspath(path)))
        target = os.path.join(parent, os.path.basename(path))
    try:
        if os.path.commonpath([root_real, target]) != root_real:
            raise HelperError("The voice engine failed.")
    except ValueError as err:
        raise HelperError("The voice engine failed.") from err
    return target


def _wav(path: str, root: str, kind: str) -> str:
    target = _inside(path, root)
    match = WAV_NAME.match(os.path.basename(target))
    if match is None or match.group(1) != kind:
        raise AudioProblem()
    return target


def _pitch(value: object) -> int:
    try:
        number = int(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return 0
    return max(-12, min(12, number))


def _number(value: object, default: float) -> float:
    try:
        return float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return default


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
    if os.name == "nt":
        _watch_parent_windows(pid)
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


def _watch_parent_windows(pid: int) -> None:
    """Exit when this process object dies, even if stdin is blocked.

    os.kill(pid, 0) terminates a process on Windows. OpenProcess succeeding is
    not "still running": an exited process can still be opened until its pid is
    reused. The handle is taken once, while this pid is the process we were
    given, and WaitForSingleObject waits on that object.
    """
    import ctypes
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.GetExitCodeProcess.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD))
    kernel.GetExitCodeProcess.restype = wintypes.BOOL
    kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel.CloseHandle.restype = wintypes.BOOL

    query = 0x1000
    synchronize = 0x00100000
    still_active = 259
    wait_timeout = 0x102
    handle = kernel.OpenProcess(query | synchronize, False, pid)
    can_wait = bool(handle)
    if not handle:
        handle = kernel.OpenProcess(query, False, pid)
    if not handle:
        os._exit(0)
    code = wintypes.DWORD()
    if not kernel.GetExitCodeProcess(handle, ctypes.byref(code)) or code.value != still_active:
        kernel.CloseHandle(handle)
        os._exit(0)
    timeout_ms = max(50, int(_poll_seconds() * 1000))

    def loop() -> None:
        while True:
            if can_wait:
                waited = kernel.WaitForSingleObject(handle, timeout_ms)
                if waited != wait_timeout:
                    os._exit(0)
                continue
            threading.Event().wait(timeout_ms / 1000)
            if not kernel.GetExitCodeProcess(handle, ctypes.byref(code)) or code.value != still_active:
                os._exit(0)

    threading.Thread(target=loop, name="parent", daemon=True).start()


def _poll_seconds() -> float:
    raw = os.environ.get("STREAM_CLERIC_RVC_PARENT_POLL", "").strip()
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
