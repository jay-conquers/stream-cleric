"""Errors the helper reports. Messages stay fixed so a path never leaves the process."""


class HelperError(Exception):
    code = "internal"
    message = "The voice engine failed."

    def __init__(self, message: str | None = None):
        super().__init__(message or self.message)
        if message:
            self.message = message


class UnsafeModel(HelperError):
    code = "unsafe"
    message = "Unsafe or unsupported file."


class RuntimeNotReady(HelperError):
    code = "internal"
    message = "The voice engine runtime is not installed."


class ModelProblem(HelperError):
    code = "model"
    message = "That character voice could not be read."


class BaseModelsMissing(ModelProblem):
    message = "Base models missing."


class AudioProblem(HelperError):
    code = "audio"
    message = "That audio could not be converted."


class OutOfMemory(HelperError):
    code = "oom"
    message = "The voice engine ran out of memory."
