# Third-party notices — character voice helper

Stream Cleric is AGPL-3.0-only. The files under `vendor/rvc_webui/` are MIT-licensed code from RVC WebUI. They stay under that MIT license. This file is the notice that license requires.

## RVC WebUI

- Project: https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI
- Commit: `81eed5e8f68b6bed1789f682fe78cdd324495afc` (2026-08-04)
- Copyright (c) 2023 liujing04
- Copyright (c) 2023 源文雨
- Copyright (c) 2023 Ftps
- License: MIT. The full text is `vendor/rvc_webui/LICENSE`.

Vendored paths:

- `infer/hubert.py`
- `infer/rmvpe.py`
- `infer/module/attentions.py`
- `infer/module/commons.py`
- `infer/module/models.py`
- `infer/module/modules.py`
- `infer/module/transforms.py`
- `infer/vc/pipeline.py`
- `tools/cuda_graph.py`

Stream Cleric patches, so the spike can tell them from the untouched files:

- `infer/vc/pipeline.py` keeps RMVPE and drops the other pitch methods. Index files are read as bytes.
- `infer/rmvpe.py` and `infer/hubert.py` load weights only through `infer/weights.py`.
- `infer/weights.py` is not upstream. It calls Stream Cleric's `rvc_safe_load.py`.

Not included, on purpose: training, the Gradio app, fairseq, praat-parselmouth, pyworld, torchcrepe, and torchfcpe.

`infer/rmvpe.py` keeps an ONNX pitch branch from that commit and does not use it. Pitch loads `rmvpe.pt` through `infer/weights.py` on every device.

## RMVPE

The pitch implementation in `infer/rmvpe.py` is part of the RVC WebUI slice above. That project credits the RMVPE method to yxlllc and RVC-Boss. The weight file is not in this folder.

## Base model weights

Re-checked 2026-12-16. [RVC WebUI issue #2506](https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI/issues/2506) is open. The comments ask about the license of the HuBERT and RMVPE weights. No maintainer has answered. The Hugging Face repo `lj1995/VoiceConversionWebUI` is tagged MIT and has no license file or model card for those weights. Stream Cleric does not download them. A person who already has them can point the app at that folder. The app checks the pinned checksums.

## Packages the helper imports when a person sets it up

These are not vendored and are not installed by CI. Their licenses apply when the runtime installs them: PyTorch, torchaudio, NumPy, SciPy, librosa, soundfile, faiss, and Transformers. The experimental Windows GPU engine also installs torch-directml 0.2.5.dev240914 and the PyTorch 2.4.1 CPU wheel that plugin requires. The other engines stay on PyTorch 2.7.1.
