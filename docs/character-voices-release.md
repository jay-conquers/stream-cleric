# Character voices release checklist

Character voices (experimental) are optional. A person who never sets them up keeps the speech they already have.

You are responsible for having the right to use every voice you load. Stream Cleric does not provide, search for, or download character voices.

The engine download is optional: about 400 MB for CPU, about 2.2 GB for AMD, and about 4 GB for NVIDIA. The two generic base model files are not part of that download. Stream Cleric does not provide or link them. If you already have them, choose I already have them.

## Base models

Re-checked 2026-12-16. Upstream issue [#2506](https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI/issues/2506) is still open. The comments ask whether the weights can be redistributed or downloaded. No maintainer has answered. The Hugging Face repo is tagged MIT and has no license file or model card for the weights.

The supported path is a folder you already have. After the engine is installed, choose **I already have them**. The app checks the pinned checksums and copies the files. It does not fetch them.

## What CI runs

CI does not download Python, PyTorch, or a voice model. Tests use a fake helper and synthetic files. A real install has not been run on Jay's computers.

Every shipped engine is pinned to PyTorch 2.10.0. The bump from 2.7.1 (CPU/NVIDIA) and 2.9.1 (AMD) remediates CVE-2026-24747 (GHSA-63cw-57p8-fm3p), a `torch.load(weights_only=True)` bypass affecting every PyTorch release up to 2.9.1. No real engine install was run for the bump; the real-install pass below is still owed.

| Engine | How it is chosen | Checked in CI | Still needs a real machine |
|---|---|---|---|
| CPU | Auto when no supported GPU is found. Linux x64, Windows x64, macOS arm64. | Variant choice and a fake install. The lock file contains the pinned torch hash. | Arch PC, a Windows PC, and the MacBook Air. |
| NVIDIA CUDA 12.8 | Auto on Linux and Windows when compute capability is 7.5 or newer. | Choice from sample GPU text. Lock hash present. The wheel is not downloaded. | A Windows or Linux NVIDIA GPU, if one is available. |
| AMD ROCm 7.2.4 | Auto on Linux for a discrete GPU on gfx1201, gfx1200, gfx1100, gfx1101, or gfx1030. | Choice from sample device text. Lock hash present. | The Arch PC and the Radeon RX 9070 XT. |
| Apple CPU and MPS | Auto on Apple Silicon. The CPU wheel includes MPS. | Choice sets the Apple GPU device. Lock hash present. | The MacBook Air. |
| DirectML | Removed on Jay's decision on 2026-12-15. Its forced PyTorch 2.4.1 pin sits in the CVE-2025-32434 range and no torch-directml build exists for a patched PyTorch. | Not installed. | Do not treat this as a supported engine. |
| Apple MLX | Not installed. | Not run. The helper is PyTorch, and the published speed figure is not from this Mac. | Do not treat this as a supported engine. |
| ONNX | Not installed. The vendored pitch branch that would load an ONNX file stays off. | Not run. | Do not treat this as a supported engine. |

## Before the first public release that includes this

- Confirm the rights sentence is on the Speech page and the Ask character sheet.
- Confirm the resource line is one muted line, not a dialog.
- Install the CPU engine, place the base model files, add a voice trained on your own voice, and use Hear it.
- Repeat Hear it and one spoken Ask answer on the Arch PC for CPU and for the AMD engine, on a Windows PC for CPU and for NVIDIA if a card is available, and on the MacBook Air for CPU and the Apple GPU.
- On Windows, graphics-card support is the NVIDIA engine. There is no DirectML engine.
- Kill the helper while a line is converting and confirm the plain voice plays.
- Remove the engine and confirm the voices folder is still there.
- Confirm the app never offers a search, a browse list, or a download of character voices.
