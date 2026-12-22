"""Errors the whisper helper reports. Messages stay fixed so a path never leaves the process."""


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
    message = "The transcription model could not be downloaded. Check the connection and try again."
