# Vendored inference

`vendor/rvc_webui` is a pinned slice of RVC WebUI commit `81eed5e8f68b6bed1789f682fe78cdd324495afc`: `infer/`, `tools/`, `configs/`, and the upstream `LICENSE`.

`configs/` carries the device/dtype selection parts of upstream `configs/config.py` (`get_device_dtype_sm`, `infer_device`, `infer_dtype`, and the cuda-graph configuration call). The training/WebUI-only `Config` class and the JSON model configs were not vendored because nothing in the slice references them. `configs/__init__.py` was added because the slice uses regular packages; upstream is a namespace package.

`engine.py` is the only module that imports the slice. Replacing the slice means keeping that module's `start`, `inspect`, `convert`, and `unload` methods, and keeping checkpoint loads on `rvc_safe_load.load_weights`.

Pitch stays RMVPE, from `rmvpe.pt`. The ONNX pitch branch in `infer/rmvpe.py` stays off. Do not add praat-parselmouth, pyworld, torchcrepe, torchfcpe, or fairseq to make another pitch method work.

`rvc_helper.py --protocol-only` is a test hook. The app does not pass it.
