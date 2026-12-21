"""Thin adapter over the vendored inference code.

Pitch is RMVPE only. HuBERT and RMVPE stay loaded for the life of the process.
Voice models are an LRU of three. Precision follows the stored setting: fp32 by
default, fp16 only when asked and the helper landed on a CUDA or ROCm GPU, so
CPU and MPS always run fp32. This module imports torch only inside start().
"""

from __future__ import annotations

import math
import os
from collections import OrderedDict
from typing import Any

from rvc_errors import AudioProblem, BaseModelsMissing, HelperError, ModelProblem, OutOfMemory
from rvc_safe_load import is_oom, load_weights

SR_NAMES = {"32k": 32000, "40k": 40000, "48k": 48000}
# The WebUI form's usual mix. Not a measured latency.
RMS_MIX = 0.25


class _Runtime:
    def __init__(self, device: str, is_half: bool = False):
        self.device = device
        self.is_half = is_half
        if is_half:
            # Half-precision window from the upstream device config, the same
            # one the #392 spike measured.
            self.x_pad = 3
            self.x_query = 10
            self.x_center = 60
            self.x_max = 65
        else:
            # fp32 window from the upstream device config.
            self.x_pad = 1
            self.x_query = 6
            self.x_center = 38
            self.x_max = 41


class _Voice:
    def __init__(self, ident: tuple[str, int, int], net: Any, sr: int, version: str, f0: bool):
        self.ident = ident
        self.net = net
        self.sr = sr
        self.version = version
        self.f0 = f0


class RvcEngine:
    def __init__(self, prefer: str, precision: str = "fp32"):
        self.prefer = prefer if prefer in {"auto", "cpu", "cuda", "rocm", "mps"} else "auto"
        # Only the exact stored string asks for half precision.
        self.precision = "fp16" if precision == "fp16" else "fp32"
        self.torch_version = ""
        self.torch_device = "cpu"
        self.report_device = "cpu"
        self.devices: list[str] = ["cpu"]
        self._voices: OrderedDict[str, _Voice] = OrderedDict()
        # Voice idents whose full warm-up (synthesizer, HuBERT, RMVPE, one
        # throwaway conversion) finished while they were loaded. Cleared with
        # the models: unload() and the CPU fallback.
        self._warmed: set[tuple[str, int, int]] = set()
        self._hubert = None
        # HuBERT load failures, keyed by the base-model folder and the file
        # identity of the base models at the time of the failure: a
        # missing/corrupt base model fails every line fast instead of paying
        # the failed load again per line, but placing or fixing the files
        # while the helper runs changes the identity and the next line
        # retries. Cleared by unload() and by the CPU fallback (a device
        # change may succeed).
        self._hubert_failures: dict[str, tuple[tuple, BaseException]] = {}
        self._runtime = _Runtime("cpu")
        self._fell_back = False

    def start(self) -> None:
        # Pair with helperEnv in src/main/tts/rvc-helper.ts. An empty value counts as unset.
        if not os.environ.get("PYTORCH_CUDA_ALLOC_CONF"):
            os.environ["PYTORCH_CUDA_ALLOC_CONF"] = "expandable_segments:True"
        os.environ["HF_HUB_OFFLINE"] = "1"
        os.environ["TRANSFORMERS_OFFLINE"] = "1"
        os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
        os.environ["HF_DATASETS_OFFLINE"] = "1"
        os.environ["PYTORCH_ENABLE_MPS_FALLBACK"] = "1"
        try:
            import torch
        except ImportError as err:
            raise RuntimeError("torch missing") from err
        self.torch_version = str(torch.__version__)
        torch.set_num_threads(_thread_cap())
        try:
            torch.set_num_interop_threads(1)
        except RuntimeError:
            pass
        hip = bool(getattr(torch.version, "hip", None))
        cuda = bool(torch.cuda.is_available()) and not hip
        rocm = bool(torch.cuda.is_available()) and hip
        mps = bool(getattr(getattr(torch.backends, "mps", None), "is_available", lambda: False)())
        self.devices = []
        if cuda:
            self.devices.append("cuda:0")
        if rocm:
            self.devices.append("rocm:0")
        if mps:
            self.devices.append("mps")
        self.devices.append("cpu")
        chosen = _pick(self.prefer, cuda, rocm, mps)
        if chosen is None:
            raise RuntimeError("device missing")
        self.report_device = chosen
        self.torch_device = "cuda:0" if chosen.startswith("rocm") or chosen.startswith("cuda") else chosen
        # Half precision needs both the request and the GPU device: CPU and
        # MPS resolve to fp32 whatever the setting says.
        self._runtime = _Runtime(self.torch_device, self.precision == "fp16" and self.torch_device == "cuda:0")

    @property
    def effective_precision(self) -> str:
        """What actually loaded: fp16 only when the runtime window is half."""
        return "fp16" if self._runtime.is_half else "fp32"

    def inspect(self, model: str, index: str) -> dict[str, Any]:
        try:
            described = _describe(load_weights(model))
        except HelperError:
            raise
        except Exception as err:
            if _oom(err):
                raise OutOfMemory() from err
            raise
        described["indexOk"] = _index_ok(index, described["version"]) if index else True
        return described

    def warmup(self, model: str, index: str, tmp: str) -> dict[str, Any]:
        """Pay the cold path for one voice now, outside any line budget.

        The voice (synthesizer build), HuBERT, RMVPE, and the pipeline's
        first-run kernels are all loaded by one short throwaway conversion
        through the same _convert path a line uses; its wav is discarded.
        Idempotent for a voice that is still loaded and warm: a second call
        returns at once. Failures use the usual codes and are not marked
        warm, so a later call retries.
        """
        stat = os.stat(model)
        ident = (model, stat.st_size, stat.st_mtime_ns)
        current = self._voices.get(model)
        if current is not None and current.ident == ident and ident in self._warmed:
            return {"sr": current.sr, "device": self.report_device}
        try:
            self._warm(model, index, tmp)
        except HelperError:
            raise
        except Exception as err:
            if _oom(err):
                raise OutOfMemory() from err
            raise
        voice = self._voices.get(model)
        return {"sr": voice.sr if voice is not None else 0, "device": self.report_device}

    def _warm(self, model: str, index: str, tmp: str) -> None:
        if not _base_models_present():
            raise BaseModelsMissing()
        voice = self._voice(model)
        self._hubert_model()
        folder = _warm_folder(tmp)
        try:
            source = os.path.join(folder, "in.wav")
            target = os.path.join(folder, "out.wav")
            _write_tone(source)
            # The same path a line takes, with the app's default index rate
            # and protect. _convert validates and loads the index itself.
            self._convert(model, index, source, target, 0, 0.5, 0.33)
        finally:
            _remove_folder(folder)
        self._warmed.add(voice.ident)

    def convert(
        self,
        model: str,
        index: str,
        input_path: str,
        output_path: str,
        pitch: int,
        index_rate: float,
        protect: float,
        budget_ms: float | None = None,
    ) -> dict[str, Any]:
        import time

        started = time.perf_counter()
        self._fell_back = False
        oom: BaseException | None = None
        try:
            return self._convert(model, index, input_path, output_path, pitch, index_rate, protect)
        except Exception as err:
            if not _oom(err) or self.torch_device == "cpu":
                if _oom(err):
                    raise OutOfMemory() from err
                raise
            oom = err
        self._to_cpu()
        used_ms = (time.perf_counter() - started) * 1000
        # A second attempt of about the same length will not finish inside the line's budget.
        # The engine stays on CPU for the next line. A new process picks the GPU again.
        if budget_ms is not None and budget_ms - used_ms < used_ms:
            raise OutOfMemory() from oom
        try:
            result = self._convert(model, index, input_path, output_path, pitch, index_rate, protect)
        except Exception as err:
            if _oom(err):
                raise OutOfMemory() from err
            raise
        result["device"] = "cpu"
        result["fellBack"] = True
        return result

    def evict(self, model: str) -> None:
        """Drop one loaded voice. HuBERT, RMVPE, and the other voices stay.

        The voice's warm mark goes with it, so a later line for that voice is
        cold again (its misses do not count). Evicting a voice that is not
        loaded is a no-op success.
        """
        self._voices.pop(model, None)
        for ident in [ident for ident in self._warmed if ident[0] == model]:
            self._warmed.discard(ident)

    def unload(self) -> None:
        self._voices.clear()
        self._warmed.clear()
        self._hubert = None
        self._hubert_failures.clear()

    def _convert(
        self,
        model: str,
        index: str,
        input_path: str,
        output_path: str,
        pitch: int,
        index_rate: float,
        protect: float,
    ) -> dict[str, Any]:
        if not _base_models_present():
            raise BaseModelsMissing()
        import numpy as np

        audio = _read_wav(input_path)
        voice = self._voice(model)
        use_index = index if index and _index_ok(index, voice.version) else ""
        rate = _clamp(index_rate, 0.0, 1.0, 0.5)
        guard = _clamp(protect, 0.0, 0.5, 0.33)
        hubert = self._hubert_model()
        from infer.vc.pipeline import Pipeline

        pipe = Pipeline(voice.sr, self._runtime)
        try:
            rendered = pipe.pipeline(
                hubert,
                voice.net,
                0,
                audio,
                [0, 0, 0],
                int(pitch),
                "rmvpe",
                use_index,
                rate if use_index else 0.0,
                1 if voice.f0 else 0,
                voice.sr,
                voice.sr,
                RMS_MIX,
                voice.version,
                guard,
            )
        except HelperError:
            raise
        except Exception as err:
            if _oom(err):
                raise
            if isinstance(err, FileNotFoundError):
                raise BaseModelsMissing() from err
            raise ModelProblem() from err
        _write_wav(output_path, voice.sr, np.asarray(rendered))
        return {"sr": voice.sr, "device": self.report_device, "fellBack": self._fell_back}

    def _voice(self, model: str) -> _Voice:
        stat = os.stat(model)
        ident = (model, stat.st_size, stat.st_mtime_ns)
        current = self._voices.get(model)
        if current is not None and current.ident == ident:
            self._voices.move_to_end(model)
            return current
        loaded = self._load_voice(model, ident)
        self._voices[model] = loaded
        self._voices.move_to_end(model)
        while len(self._voices) > 3:
            self._voices.popitem(last=False)
        return loaded

    def _load_voice(self, model: str, ident: tuple[str, int, int]) -> _Voice:
        import torch
        from infer.module.models import (
            SynthesizerTrnMs256NSFsid,
            SynthesizerTrnMs256NSFsid_nono,
            SynthesizerTrnMs768NSFsid,
            SynthesizerTrnMs768NSFsid_nono,
        )

        try:
            checkpoint = load_weights(model)
            described = _describe(checkpoint)
            weight = checkpoint["weight"]
            config = list(checkpoint["config"])
            speakers = int(weight["emb_g.weight"].shape[0])
            if speakers < 1:
                raise ModelProblem()
            config[-3] = speakers
            classes = {
                ("v1", True): SynthesizerTrnMs256NSFsid,
                ("v1", False): SynthesizerTrnMs256NSFsid_nono,
                ("v2", True): SynthesizerTrnMs768NSFsid,
                ("v2", False): SynthesizerTrnMs768NSFsid_nono,
            }
            net = classes[(described["version"], described["f0"])](*config, is_half=self._runtime.is_half)
            if hasattr(net, "enc_q"):
                del net.enc_q
            net.load_state_dict(weight, strict=False)
            net = (net.half() if self._runtime.is_half else net.float()).eval().to(self.torch_device)
        except HelperError:
            raise
        except Exception as err:
            if _oom(err):
                raise
            raise ModelProblem() from err
        return _Voice(ident, net, described["sr"], described["version"], described["f0"])

    def _hubert_model(self):
        if self._hubert is not None:
            return self._hubert
        folder = os.environ.get("STREAM_CLERIC_RVC_HUBERT", "").strip()
        key = os.path.realpath(folder) if folder else ""
        identity = _base_model_identity()
        cached = self._hubert_failures.get(key)
        if cached is not None and cached[0] == identity:
            raise cached[1]
        if not _base_models_present():
            raise BaseModelsMissing()
        from infer.hubert import load_hubert_model

        try:
            self._hubert = load_hubert_model(self.torch_device, is_half=self._runtime.is_half)
        except FileNotFoundError as err:
            raise self._remember_hubert_failure(key, identity, BaseModelsMissing()) from err
        except HelperError as err:
            raise self._remember_hubert_failure(key, identity, err)
        except Exception as err:
            raise self._remember_hubert_failure(key, identity, err)
        return self._hubert

    def _remember_hubert_failure(self, key: str, identity: tuple, err: BaseException) -> BaseException:
        self._hubert_failures[key] = (identity, err)
        return err

    def _to_cpu(self) -> None:
        self.torch_device = "cpu"
        self.report_device = "cpu"
        self._runtime = _Runtime("cpu")
        self._voices.clear()
        self._warmed.clear()
        self._hubert = None
        self._hubert_failures.clear()
        self._fell_back = True
        try:
            import torch

            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            return


def _thread_cap() -> int:
    raw = os.environ.get("OMP_NUM_THREADS", "")
    try:
        chosen = int(raw)
    except ValueError:
        chosen = 0
    if chosen >= 1:
        return chosen
    cores = os.cpu_count() or 1
    return max(1, cores // 3)


def _pick(prefer: str, cuda: bool, rocm: bool, mps: bool) -> str | None:
    if prefer == "cpu":
        return "cpu"
    if prefer == "cuda":
        return "cuda:0" if cuda else None
    if prefer == "rocm":
        return "rocm:0" if rocm else None
    if prefer == "mps":
        return "mps" if mps else None
    if cuda:
        return "cuda:0"
    if rocm:
        return "rocm:0"
    if mps:
        return "mps"
    return "cpu"


def _describe(checkpoint: Any) -> dict[str, Any]:
    if not isinstance(checkpoint, dict):
        raise ModelProblem()
    config = checkpoint.get("config")
    weight = checkpoint.get("weight")
    if not isinstance(config, (list, tuple)) or not config or not isinstance(weight, dict):
        raise ModelProblem()
    if "emb_g.weight" not in weight:
        raise ModelProblem()
    version = checkpoint.get("version", "v1")
    if version not in {"v1", "v2"}:
        raise ModelProblem()
    f0_raw = checkpoint.get("f0", 1)
    if f0_raw not in {0, 1, True, False}:
        raise ModelProblem()
    return {"sr": _sample_rate(config[-1]), "version": version, "f0": bool(int(f0_raw))}


def _sample_rate(value: Any) -> int:
    if isinstance(value, str) and value in SR_NAMES:
        return SR_NAMES[value]
    if value in {32000, 40000, 48000}:
        return int(value)
    raise ModelProblem()


def _index_ok(path: str, version: str) -> bool:
    if not path:
        return True
    try:
        from rvc_index import load_faiss_index

        index = load_faiss_index(path)
    except Exception:
        return False
    expected = 256 if version == "v1" else 768
    try:
        return int(index.d) == expected
    except Exception:
        return False


def _base_model_identity() -> tuple:
    """File identity (name, size, mtime_ns) of the base-model files.

    Covers every file under the HuBERT folder plus the RMVPE file, so a
    base model that is placed, replaced, or repaired while the helper runs
    produces a different identity and invalidates a cached load failure.
    """
    parts: list[tuple[str, int, int]] = []
    hubert = os.environ.get("STREAM_CLERIC_RVC_HUBERT", "").strip()
    if hubert:
        for root, _dirs, files in os.walk(hubert):
            for name in files:
                path = os.path.join(root, name)
                try:
                    stat = os.stat(path)
                except OSError:
                    continue
                parts.append((os.path.relpath(path, hubert), stat.st_size, stat.st_mtime_ns))
    rmvpe = os.environ.get("STREAM_CLERIC_RVC_RMVPE", "").strip()
    if rmvpe:
        try:
            stat = os.stat(rmvpe)
            parts.append((os.path.basename(rmvpe), stat.st_size, stat.st_mtime_ns))
        except OSError:
            pass
    return tuple(sorted(parts))


def _base_models_present() -> bool:
    hubert = os.environ.get("STREAM_CLERIC_RVC_HUBERT", "").strip()
    rmvpe = os.environ.get("STREAM_CLERIC_RVC_RMVPE", "").strip()
    if not hubert or not rmvpe:
        return False
    return os.path.isfile(os.path.join(hubert, "config.json")) and os.path.isfile(rmvpe)


def _read_wav(path: str):
    import wave

    import numpy as np

    try:
        with wave.open(path, "rb") as handle:
            channels = handle.getnchannels()
            width = handle.getsampwidth()
            rate = handle.getframerate()
            frames = handle.readframes(handle.getnframes())
    except Exception as err:
        raise AudioProblem() from err
    if channels not in {1, 2} or width != 2 or rate <= 0 or not frames or len(frames) % 2:
        raise AudioProblem()
    try:
        audio = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
    except Exception as err:
        raise AudioProblem() from err
    if channels == 2:
        audio = audio.reshape(-1, 2).mean(axis=1)
    if audio.size < int(rate * 0.05) or float(np.max(np.abs(audio))) < 1e-4:
        raise AudioProblem()
    if rate != 16000:
        import librosa

        audio = librosa.resample(audio, orig_sr=rate, target_sr=16000)
    return np.ascontiguousarray(audio, dtype=np.float32)


def _write_wav(path: str, rate: int, audio) -> None:
    import wave

    import numpy as np

    clipped = np.clip(np.asarray(audio), -32768, 32767).astype("<i2")
    with wave.open(path, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(clipped.tobytes())


WARM_TONE_RATE = 16000
WARM_TONE_SECONDS = 0.4
WARM_TONE_HZ = 220.0


def _warm_folder(tmp: str) -> str:
    """A fresh folder inside the helper's temp area, removed by the caller."""
    import tempfile

    return tempfile.mkdtemp(dir=tmp or None, prefix="stream-cleric-rvc-warmup-")


def _remove_folder(folder: str) -> None:
    import shutil

    shutil.rmtree(folder, ignore_errors=True)


def _write_tone(path: str) -> None:
    """The throwaway warm-up input: a short 16 kHz sine.

    Not silence: _read_wav refuses a near-silent wav as unreadable audio, and
    a real line's audio is never silent either.
    """
    import math
    import struct
    import wave

    frames = int(WARM_TONE_RATE * WARM_TONE_SECONDS)
    step = 2.0 * math.pi * WARM_TONE_HZ / WARM_TONE_RATE
    samples = [int(8000 * math.sin(step * index)) for index in range(frames)]
    with wave.open(path, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(WARM_TONE_RATE)
        handle.writeframes(struct.pack(f"<{frames}h", *samples))


def _clamp(value: float, low: float, high: float, default: float | None = None) -> float:
    # Mirrors the TS side (normalizeCharacterIndexRate / clampProtect): any
    # non-finite value — NaN or an infinity, both of which comparisons would
    # otherwise pass straight through — resolves to the parameter's default.
    if default is None:
        default = (low + high) / 2
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(number):
        return default
    if number < low:
        return low
    if number > high:
        return high
    return number


# The canonical OOM recogniser lives in rvc_safe_load (this module already
# depends on it for load_weights); _oom is that shared function, not a copy,
# so the safe-load passthrough and the engine's CPU fallback cannot drift.
_oom = is_oom
