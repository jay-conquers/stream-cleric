"""Errors the whisper helper reports. Messages carry no filesystem path."""

from __future__ import annotations

# Exception families that mean the pinned model could not be fetched from
# Hugging Face. Anything else (TypeError, ImportError, an ABI/OSError from a
# shared library) is a load failure, not a network problem.
_NETWORK_ROOTS = frozenset(
    {
        "aiohttp",
        "httpcore",
        "httpx",
        "huggingface_hub",
        "requests",
        "socket",
        "ssl",
        "urllib",
        "urllib3",
    }
)

_NETWORK_NAMES = frozenset(
    {
        "ChunkedEncodingError",
        "ConnectionError",
        "ConnectionTimeout",
        "ConnectTimeout",
        "gaierror",
        "HfHubHTTPError",
        "HTTPError",
        "IncompleteRead",
        "LocalEntryNotFoundError",
        "MaxRetryError",
        "NameResolutionError",
        "NewConnectionError",
        "OfflineModeIsEnabled",
        "PoolTimeout",
        "ProtocolError",
        "ProxyError",
        "ReadTimeout",
        "RemoteDisconnected",
        "SSLError",
        "Timeout",
        "TimeoutError",
        "URLError",
        "WriteTimeout",
    }
)


def is_download_failure(err: BaseException) -> bool:
    """True only for an exception raised while fetching the model weights."""
    for cls in type(err).__mro__:
        if cls is object:
            break
        if cls.__name__ in _NETWORK_NAMES:
            return True
        root = (getattr(cls, "__module__", "") or "").split(".", 1)[0]
        if root in _NETWORK_ROOTS:
            return True
    return False


def _load_message(err: BaseException) -> str:
    name = (type(err).__name__ or "Error")[:32]
    detail = " ".join(str(err).split()).replace("/", " ").replace("\\", " ")
    if len(detail) > 64:
        detail = detail[:61].rstrip() + "..."
    if detail:
        return f"The transcription model could not be loaded ({name}: {detail})."
    return f"The transcription model could not be loaded ({name})."


class HelperError(Exception):
    code = "internal"
    message = "Transcription failed."

    def __init__(self, message: str | None = None):
        super().__init__(message or self.message)
        if message:
            self.message = message


class AudioProblem(HelperError):
    code = "audio"
    message = "That recording could not be transcribed."


class ModelProblem(HelperError):
    code = "model"
    # Job time is offline: the weights are fetched at setup, so a model that
    # cannot be opened here was never downloaded or cannot be read on this
    # computer. Never promise a download from the transcribe path.
    message = "The transcription model could not be loaded from this computer."

    def __init__(self, message: str | None = None, *, download: bool = False):
        super().__init__(message)
        self.download = download

    @classmethod
    def from_load_error(cls, err: BaseException) -> "ModelProblem":
        """A genuine download failure, or the real non-network load error."""
        if is_download_failure(err):
            return cls(download=True)
        return cls(_load_message(err))
