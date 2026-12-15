"""Read an index from a byte buffer.

faiss' path reader breaks on some non-ASCII Windows paths. The bytes are not a pickle.
"""

from __future__ import annotations

import os

INDEX_MAX_BYTES = 2 * 1024 * 1024 * 1024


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

    return faiss.deserialize_index(np.frombuffer(blob, dtype=np.uint8))
