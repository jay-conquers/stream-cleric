"""Model-load error classification. No faster-whisper and no network."""

from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from whisper_errors import ModelProblem, is_download_failure  # noqa: E402

# The weights are fetched at setup time, so a failed load at job time never
# promises a download.
MODEL_MESSAGE = "The transcription model could not be loaded from this computer."


class FakeRequestsConnectionError(Exception):
    pass


FakeRequestsConnectionError.__module__ = "requests.exceptions"


class FakeHuggingFaceError(Exception):
    pass


FakeHuggingFaceError.__module__ = "huggingface_hub.errors"


def test_network_failures_are_downloads() -> None:
    failures = [
        ConnectionError("connection reset"),
        TimeoutError("timed out"),
        FakeRequestsConnectionError("proxy refused"),
        FakeHuggingFaceError("offline"),
    ]
    for err in failures:
        assert is_download_failure(err), f"{type(err).__name__} should be a download failure"
        problem = ModelProblem.from_load_error(err)
        assert problem.download is True
        assert problem.message == MODEL_MESSAGE


def test_load_failures_are_not_downloads() -> None:
    failures = [
        TypeError("open() got an unexpected keyword argument 'metadata_errors'"),
        ImportError("libctranslate2.so: cannot enable executable stack as shared object requires"),
        AttributeError("module 'av' has no attribute 'open'"),
        OSError("cannot enable executable stack as shared object requires: Invalid argument"),
    ]
    for err in failures:
        assert not is_download_failure(err), f"{type(err).__name__} should not be a download failure"
        problem = ModelProblem.from_load_error(err)
        assert problem.download is False
        assert problem.message != MODEL_MESSAGE
        assert "could not be loaded" in problem.message
        assert type(err).__name__ in problem.message
        assert len(problem.message) <= 160, problem.message


def test_load_detail_is_sanitized() -> None:
    err = TypeError("bad/thing\\inside " * 20)
    problem = ModelProblem.from_load_error(err)
    assert "/" not in problem.message
    assert "\\" not in problem.message
    assert "\n" not in problem.message
    assert len(problem.message) <= 160


def _main() -> None:
    test_network_failures_are_downloads()
    test_load_failures_are_not_downloads()
    test_load_detail_is_sanitized()
    print(f"whisper error checks passed (pid {os.getpid()})")


if __name__ == "__main__":
    _main()
