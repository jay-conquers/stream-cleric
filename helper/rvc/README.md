# Character voice helper

This process converts a wav through a Retrieval-based Voice Conversion model. The app starts it when a line is queued with a character voice, then converts the base wav. If conversion fails, the app plays that base wav. It talks JSON lines over stdin and stdout.

The installers ship this folder and nothing else from the feature. Python, PyTorch, and the base models are not in the installer.

## Dev environment

Use Python 3.12. CI does not create this environment and does not download torch or the base models.

```bash
python3.12 -m venv .venv-rvc
. .venv-rvc/bin/activate
python -m pip install torch torchaudio numpy scipy librosa soundfile faiss-cpu transformers
```

`requirements-dev.txt` names those packages. It is not a lock file. The app installs from `locks/`, which is hash-pinned per system. CI does not run that install.

Put the two generic base models where you want them and point the helper at them. Stream Cleric does not download them. The license question upstream is still unanswered, so the app only accepts a folder you already have.

- `STREAM_CLERIC_RVC_HUBERT` — directory with the Transformers HuBERT `config.json` and weights
- `STREAM_CLERIC_RVC_RMVPE` — path to `rmvpe.pt`
- `STREAM_CLERIC_RVC_PYTHON` — the venv interpreter, when the app launches the helper

The helper sets `HF_HUB_OFFLINE=1` and `TRANSFORMERS_OFFLINE=1`. It has no listening socket. It lowers its process priority before importing torch, and it caps threads at one third of the cores. Set `OMP_NUM_THREADS` to override that cap. A graphics-card engine that runs out of memory stays on CPU until that process stops. Starting it again, including after the idle stop, picks the graphics card again. A conversion whose remaining time cannot cover a second attempt does not retry inside that request.

The app passes `--precision fp32|fp16`; the default is fp32. fp16 loads only when the helper lands on a CUDA or ROCm GPU — CPU and MPS always run fp32 — and the ready line reports the precision that actually loaded. fp32 keeps the 1/6/38/41 pipeline window; fp16 uses 3/10/60/65.

A voice file belongs in the character voices folder (a `.pth` plus an optional `.index`). Keep any model you train outside the git repo.

## Safety

`rvc_safe_load.py` is the only checkpoint loader. It refuses a pickle global that is not on its tensor list, then calls `torch.load(..., weights_only=True)`. It never calls `pickle.load`. A failure is a refusal.

## Process lifetime

The helper exits when stdin closes and when `--parent-pid` is no longer alive. On Windows the parent check uses `OpenProcess`.

## Tests

The fake helper and these checks run under `npm test`:

```bash
python3 helper/rvc/tests/test_safe_load.py
python3 helper/rvc/tests/test_protocol.py
python3 helper/rvc/tests/test_rmvpe_configs.py
python3 helper/rvc/tests/test_precision.py
```

`pytest helper/rvc/tests` collects the same functions. No test here requires a real torch install.

`--protocol-only` answers the protocol without the inference code. The app does not pass that flag.
