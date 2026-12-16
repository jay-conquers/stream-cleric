"""Read an index from a byte buffer.

faiss' path reader breaks on some non-ASCII Windows paths. The bytes are not a pickle.
"""

from __future__ import annotations

import os

INDEX_MAX_BYTES = 2 * 1024 * 1024 * 1024
# Bounds for the deserialized header, checked before anything materialises the
# vectors (the vendored pipeline calls reconstruct_n(0, index.ntotal)). A voice
# index for this app has dimension 256 (v1) or 768 (v2) and is built from one
# speaker's training set — at 50 HuBERT features a second, the element ceiling
# still allows roughly two hours of source audio at dimension 768, while the
# materialised fp32 vectors can never exceed 1 GiB.
INDEX_MAX_DIMENSION = 1024
INDEX_MAX_VECTORS = 1_000_000
INDEX_MAX_ELEMENTS = 1 << 28


def check_index_bounds(index) -> None:
    """Refuse an index whose header claims more than the ceilings above."""
    try:
        dimension = int(index.d)
        total = int(index.ntotal)
    except Exception as err:
        raise OSError("index bounds") from err
    if (
        dimension < 1
        or dimension > INDEX_MAX_DIMENSION
        or total < 0
        or total > INDEX_MAX_VECTORS
        or total * dimension > INDEX_MAX_ELEMENTS
    ):
        raise OSError("index bounds")


def load_faiss_index(path: str):
    size = os.path.getsize(path)
    if size < 1 or size > INDEX_MAX_BYTES:
        raise OSError("index size")
    with open(path, "rb") as handle:
        blob = handle.read(size + 1)
    if len(blob) != size:
        raise OSError("index size")
    import faiss
    import numpy as np

    index = faiss.deserialize_index(np.frombuffer(blob, dtype=np.uint8))
    check_index_bounds(index)
    return index
