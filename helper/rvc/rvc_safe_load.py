"""Load a voice checkpoint without running it.

A .pth is a pickle, often wrapped in a zip. This module does not call the
pickle module's loader or Unpickler. It walks the opcodes, refuses any
global that is not on the list below, and only then calls
torch.load(..., weights_only=True). A failure is a refusal. There is no
second load with weights_only left off.
"""

from __future__ import annotations

import io
import os
import zipfile
from pathlib import Path

from rvc_errors import RuntimeNotReady, UnsafeModel

MAX_PICKLE_BYTES = 500 * 1024 * 1024
MAX_ZIP_ENTRIES = 65_535
MAX_OPCODES = 2_000_000
# Ceiling on the summed declared (uncompressed) sizes of a checkpoint zip's
# non-pickle entries — the tensor storages the torch loader will materialise. The
# checkpoint file itself is already refused above MAX_PICKLE_BYTES, and torch
# writes storage entries uncompressed, so no checkpoint this loader accepts
# can legitimately declare more storage than the pickle cap. A larger
# declared total can only come from a crafted archive (audit 06-M2).
MAX_STORAGE_BYTES = MAX_PICKLE_BYTES

# Names a tensor checkpoint from torch.save uses. Numpy rebuilders are absent.
# An unknown global is refused. torch.load(weights_only=True) is the second gate.
ALLOWED_GLOBALS = frozenset(
    {
        "collections.OrderedDict",
        "collections.Counter",
        "_codecs.encode",
        "builtins.bytearray",
        "builtins.set",
        "builtins.complex",
        "torch.nn.parameter.Parameter",
        "torch.serialization._get_layout",
        "torch.Size",
        "torch.Tensor",
        "torch.device",
        "torch._utils._rebuild_parameter",
        "torch._utils._rebuild_parameter_with_state",
        "torch._utils._rebuild_qtensor",
        "torch._utils._rebuild_tensor",
        "torch._utils._rebuild_tensor_v2",
        "torch._utils._rebuild_tensor_v3",
        "torch._utils._rebuild_sparse_tensor",
        "torch._utils._rebuild_meta_tensor_no_storage",
        "torch._utils._rebuild_nested_tensor",
        "torch._utils._rebuild_wrapper_subclass",
        "torch._tensor._rebuild_from_type_v2",
        "torch.FloatStorage",
        "torch.HalfStorage",
        "torch.DoubleStorage",
        "torch.LongStorage",
        "torch.IntStorage",
        "torch.ShortStorage",
        "torch.CharStorage",
        "torch.ByteStorage",
        "torch.BoolStorage",
        "torch.BFloat16Storage",
        "torch.ComplexFloatStorage",
        "torch.ComplexDoubleStorage",
        "torch.QUInt8Storage",
        "torch.QInt8Storage",
        "torch.QInt32Storage",
        "torch.storage.UntypedStorage",
        "torch.storage.TypedStorage",
        "torch.UntypedStorage",
        "torch.per_tensor_affine",
        "torch.per_tensor_symmetric",
        "torch.per_channel_affine",
        "torch.per_channel_symmetric",
        "torch.per_channel_affine_float_qparams",
        "torch.float32",
        "torch.float16",
        "torch.float64",
        "torch.bfloat16",
        "torch.int64",
        "torch.int32",
        "torch.int16",
        "torch.int8",
        "torch.uint8",
        "torch.bool",
        "torch.complex64",
        "torch.complex128",
    }
)

_MARK = object()
_TAG = object()
_REFUSE = frozenset({"INST", "OBJ", "PERSID", "EXT1", "EXT2", "EXT4"})
_STRINGS = frozenset({"STRING", "UNICODE", "SHORT_BINUNICODE", "BINUNICODE", "BINUNICODE8"})
_ATOMS = frozenset(
    {
        "NONE",
        "NEWTRUE",
        "NEWFALSE",
        "INT",
        "BININT",
        "BININT1",
        "BININT2",
        "LONG",
        "LONG1",
        "LONG4",
        "FLOAT",
        "BINFLOAT",
        "BINSTRING",
        "SHORT_BINSTRING",
        "BINBYTES",
        "SHORT_BINBYTES",
        "BINBYTES8",
        "BYTEARRAY8",
    }
)
# pop count, then whether to push a non-string tag. False leaves the container in place.
_SIMPLE = {
    "APPEND": (1, False),
    "POP": (1, False),
    "SETITEM": (2, False),
    "BUILD": (1, False),
    "TUPLE1": (1, True),
    "TUPLE2": (2, True),
    "TUPLE3": (3, True),
    "REDUCE": (2, True),
    "NEWOBJ": (2, True),
    "NEWOBJ_EX": (3, True),
    "BINPERSID": (1, True),
    "READONLY_BUFFER": (1, True),
}
_MARK_DROP = frozenset({"APPENDS", "SETITEMS", "ADDITEMS", "POP_MARK"})
_MARK_PUSH = frozenset({"LIST", "DICT", "TUPLE", "FROZENSET"})


def load_weights(path: str | os.PathLike[str]):
    """Return the checkpoint object, or raise UnsafeModel / RuntimeNotReady."""
    # Read the file once. The opcode walk and the torch loader both work on these
    # bytes, so a file swapped on disk between the walk and the load cannot
    # smuggle an unwalked checkpoint past the walker (audit 06-L3).
    blob = _read_checkpoint(path)
    assert_allowed_pickle(_pickle_from_blob(blob))
    try:
        import torch
    except ImportError as err:
        raise RuntimeNotReady() from err
    try:
        return torch.load(io.BytesIO(blob), map_location="cpu", weights_only=True)
    except Exception as err:
        # An out-of-memory load is not an unsafe model. Re-raise it untouched
        # so engine.py's _oom classification can run its CPU fallback instead
        # of reporting the model as dangerous (audit 05-M1).
        if is_oom(err):
            raise
        raise UnsafeModel() from err


# Allocation-failure wording only: a looser match would reclassify genuine
# errors as OOM and trigger a pointless CPU retry.
_OOM_PHRASES = (
    "failed to allocate",
    "cannot allocate memory",
    "unable to allocate",
    "memory allocation failed",
)


def is_oom(err: BaseException) -> bool:
    """The one OOM recogniser, shared by this module and engine._oom.

    This is the canonical implementation: engine imports it instead of
    keeping a copy, so the two call sites cannot drift. The exception
    re-raised by load_weights above is classified by the engine with this
    same function. torch surfaces CUDA OOM as torch.cuda.OutOfMemoryError,
    a RuntimeError subclass whose message carries the wording checked
    below.
    """
    # torch's OutOfMemoryError (and its CUDA subclass) plus Python's own
    # MemoryError, raised by numpy/system allocations.
    if type(err).__name__ in {"OutOfMemoryError", "CudaOutOfMemoryError", "MemoryError"}:
        return True
    if isinstance(err, MemoryError):
        return True
    text = str(err).lower()
    # Squash separators/spacing so "out of memory", "out_of_memory" and the
    # ROCm "hipErrorOutOfMemory" style all match the one phrase. CUDA, ROCm
    # and MPS ("MPS backend out of memory") all use this wording.
    if "outofmemory" in text.replace("_", "").replace(" ", ""):
        return True
    return any(phrase in text for phrase in _OOM_PHRASES)


_is_oom = is_oom


def _read_checkpoint(path: str | os.PathLike[str]) -> bytes:
    file = Path(path)
    size = file.stat().st_size
    if size < 1 or size > MAX_PICKLE_BYTES:
        raise UnsafeModel()
    return file.read_bytes()


def _pickle_from_blob(blob: bytes) -> bytes:
    if blob[:4] == b"PK\x03\x04":
        return _zip_pickle(blob)
    if blob[:1] == b"\x80":
        return blob
    raise UnsafeModel()


def checkpoint_pickle(path: str | os.PathLike[str]) -> bytes:
    return _pickle_from_blob(_read_checkpoint(path))


def assert_allowed_pickle(blob: bytes) -> None:
    if len(blob) > MAX_PICKLE_BYTES:
        raise UnsafeModel()
    import pickletools

    stack: list[object] = []
    memo: dict[int, object] = {}
    saw_stop = False
    count = 0
    try:
        opcodes = pickletools.genops(io.BytesIO(blob))
        for op, arg, _pos in opcodes:
            count += 1
            if count > MAX_OPCODES:
                raise UnsafeModel()
            if op.name == "STOP":
                saw_stop = True
                break
            _step(op.name, arg, stack, memo)
    except UnsafeModel:
        raise
    except Exception as err:
        raise UnsafeModel() from err
    if not saw_stop:
        raise UnsafeModel()


def _step(name: str, arg: object, stack: list[object], memo: dict[int, object]) -> None:
    if name in _REFUSE:
        raise UnsafeModel()
    if name == "PROTO":
        if not isinstance(arg, int) or arg < 0 or arg > 5:
            raise UnsafeModel()
        return
    if name == "FRAME":
        return
    if name == "GLOBAL":
        _allow_global(arg)
        stack.append(_TAG)
        return
    if name == "STACK_GLOBAL":
        qual = _pop(stack)
        module = _pop(stack)
        if not isinstance(module, str) or not isinstance(qual, str):
            raise UnsafeModel()
        _allow_pair(module, qual)
        stack.append(_TAG)
        return
    if name in _STRINGS:
        stack.append(arg if isinstance(arg, str) else _TAG)
        return
    if name in _ATOMS or name in {"EMPTY_LIST", "EMPTY_DICT", "EMPTY_TUPLE", "EMPTY_SET", "NEXT_BUFFER"}:
        stack.append(_TAG)
        return
    if name == "MARK":
        stack.append(_MARK)
        return
    if name == "DUP":
        item = _pop(stack)
        stack.append(item)
        stack.append(item)
        return
    if name in {"PUT", "BINPUT", "LONG_BINPUT"}:
        if not stack or stack[-1] is _MARK:
            raise UnsafeModel()
        memo[_memo_key(arg)] = stack[-1]
        return
    if name == "MEMOIZE":
        if not stack or stack[-1] is _MARK:
            raise UnsafeModel()
        memo[len(memo)] = stack[-1]
        return
    if name in {"GET", "BINGET", "LONG_BINGET"}:
        key = _memo_key(arg)
        if key not in memo:
            raise UnsafeModel()
        stack.append(memo[key])
        return
    if name in _MARK_DROP:
        _pop_mark(stack)
        return
    if name in _MARK_PUSH:
        _pop_mark(stack)
        stack.append(_TAG)
        return
    simple = _SIMPLE.get(name)
    if simple is None:
        raise UnsafeModel()
    pops, push = simple
    for _ in range(pops):
        _pop(stack)
    if push:
        stack.append(_TAG)


def _pop(stack: list[object]) -> object:
    if not stack or stack[-1] is _MARK:
        raise UnsafeModel()
    return stack.pop()


def _pop_mark(stack: list[object]) -> None:
    while stack:
        if stack.pop() is _MARK:
            return
    raise UnsafeModel()


def _memo_key(arg: object) -> int:
    if isinstance(arg, int):
        return arg
    if isinstance(arg, str) and arg.strip().lstrip("-").isdigit():
        return int(arg)
    raise UnsafeModel()


def _allow_global(arg: object) -> None:
    if not isinstance(arg, str) or " " not in arg:
        raise UnsafeModel()
    module, qual = arg.rsplit(" ", 1)
    _allow_pair(module, qual)


def _allow_pair(module: str, qual: str) -> None:
    if not module or not qual or f"{module}.{qual}" not in ALLOWED_GLOBALS:
        raise UnsafeModel()


def _zip_pickle(blob: bytes) -> bytes:
    try:
        archive = zipfile.ZipFile(io.BytesIO(blob))
    except zipfile.BadZipFile as err:
        raise UnsafeModel() from err
    with archive:
        infos = archive.infolist()
        if len(infos) > MAX_ZIP_ENTRIES:
            raise UnsafeModel()
        chosen: zipfile.ZipInfo | None = None
        storage_bytes = 0
        for info in infos:
            name = info.filename.replace("\\", "/")
            parts = [part for part in name.split("/") if part not in ("", ".")]
            if not parts or any(part == ".." for part in parts):
                raise UnsafeModel()
            if name != "data.pkl" and not name.endswith("/data.pkl"):
                # Every other entry is a tensor storage (or small container
                # metadata). Sum the declared sizes before the load can
                # materialise them, and refuse an archive whose storages
                # declare more than any accepted checkpoint can hold.
                storage_bytes += info.file_size
                if storage_bytes > MAX_STORAGE_BYTES:
                    raise UnsafeModel()
                continue
            if chosen is not None:
                raise UnsafeModel()
            if info.file_size > MAX_PICKLE_BYTES:
                raise UnsafeModel()
            chosen = info
        if chosen is None:
            raise UnsafeModel()
        with archive.open(chosen, "r") as handle:
            data = handle.read(MAX_PICKLE_BYTES + 1)
    if len(data) > MAX_PICKLE_BYTES or not data:
        raise UnsafeModel()
    return data
