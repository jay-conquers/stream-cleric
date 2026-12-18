# Stream Cleric — Character Voices (RVC)

Prepared Dec 15, 2026. This file is the source of truth for the character-voice work. The decisions below were approved by Jay on Dec 15, 2026. Where they differ from the plan, they win.

As of this document, #290, #291, #292, and #294 are merged. The plan text below was written against main at v0.32.0.

## Decisions (Jay, Dec 15, 2026)

1. **Base models (HuBERT/ContentVec, RMVPE).** Re-checked 2026-12-16. Upstream RVC WebUI issue #2506 is still open. The comments through 2026-12-11 ask the license question again. No maintainer has answered. The app does not download these files. The supported path is the folder a person already has. The app checks the pinned checksums and copies the files in. It does not fetch them.
2. **Runtime install.** The runtime installs on first use, triggered by the user. It is never bundled in installers.
3. **v1 hardware.** CPU everywhere. NVIDIA CUDA on Windows and Linux. **AMD ROCm on Linux is in v1** (Jay's PC is an AMD Radeon RX 9070 XT, RDNA4, 16 GB, on Arch Linux). Apple CPU/MPS on Mac (MacBook Air). MLX is not shipped.
4. **Too slow or failed.** If a character voice can't be produced in time, speak the plain voice and note it in the panel. Ask answers are never dropped because of RVC.
5. **Voices folder.** Beside the sounds folder. Linux `~/Streaming/StreamCleric-Assets/Character Voices`. Windows and macOS use Music, then Documents. Changeable in settings.
6. **Testing.** Jay will train a model on his own voice and keep it outside the repo. CI uses only synthetic structural fixtures. No third-party or branded models, names, or examples anywhere in code, UI, tests, or docs.
7. **Rollout.** Ship as "Character voices (experimental)" in the next minor release, behind the setup step. Drop the label once PR 6 is proven on stream.
8. **DirectML removed (Jay, Dec 15, 2026).** The experimental Windows GPU (DirectML) engine variant added in PR 7 is removed on Jay's decision on 2026-12-15. Its lock pinned PyTorch 2.4.1 (forced by torch-directml 0.2.5.dev240914), which sits in the CVE-2025-32434 range (the `weights_only` bypass fixed in PyTorch 2.6.0), and no torch-directml build exists for a patched PyTorch, so that variant could not be made safe. The device architecture (cpu/cuda/rocm/mps) stays shaped so a future Windows GPU backend can slot in. A saved `characterDevice` of `directml` now loads as `auto`.

**Hard rule.** No in-app search, browsing, or downloading of character voice models. The app only supports the file types (`.pth` plus an optional `.index`, and zip bundles) in a watched folder, plus an import button that copies files in. Any valid model in the folder shows up automatically. The base models in decision 1 are generic weights, not character voices. As of the 2026-12-16 re-check they are not downloaded either.

## Release checklist

Re-checked 2026-12-16. Upstream RVC WebUI issue #2506 is still open. No maintainer has answered, so the app does not download the HuBERT or RMVPE weights. The supported path is the folder a person already has. The longer checklist for the first public release is `docs/character-voices-release.md`.

## PR 3 pins

Recorded 2026-12-15. These are the installer pins. Phase 0 has still not measured speed, so none of these sizes is a timing result.

- Python is CPython 3.12.16 from python-build-standalone release 20261211 (`install_only_stripped`). Linux x64 is 31,012,386 bytes, Windows x64 is 22,405,108 bytes, and macOS arm64 is 22,738,866 bytes. The Linux sha256 was checked against the archive bytes the same day. The Windows and macOS sha256 values are the GitHub release asset digests.
- CPU and NVIDIA used PyTorch 2.7.1 until the 2026-12-16 bump below. NVIDIA stays on the cu128 index from the plan.
- AMD used PyTorch 2.9.1+rocm7.2 and Triton 3.5.1 from `repo.radeon.com` until the same bump. AMD's ROCm 7.2 support matrix lists the Radeon RX 9070 XT with PyTorch 2.9.1. The pytorch.org rocm7.2 index does not publish that 2.9.1 wheel. Those two wheel hashes were computed from the downloaded files.
- **PyTorch 2.10.0 bump (2026-12-16).** Every shipped engine variant is now PyTorch 2.10.0 (AMD: 2.10.0+rocm7.2.4 with Triton 3.6.0+rocm7.2.4 from `repo.radeon.com/rocm/manylinux/rocm-rel-7.2.4/`). The bump remediates CVE-2026-24747 (GHSA-63cw-57p8-fm3p, CVSS 8.8), a `torch.load(weights_only=True)` bypass affecting every PyTorch release up to 2.9.1 and patched in 2.10.0. The locks in `helper/rvc/locks/` were regenerated with uv; the AMD wheel hashes were computed from the downloaded files. No real engine install was run for this bump; Jay's real-install test pass is still owed. The CUDA compute-capability floor below was established for the 2.7.1 build and is kept unchanged for 2.10.0 pending verification of the 2.10.0 build arch list.
- **Linux AMD moved to PyTorch 2.11.0 (2026-12-17, issue #342).** Only the Linux x64 AMD variant moves: it now installs the self-contained `torch 2.11.0+rocm7.2` wheel from `download.pytorch.org`, because the `repo.radeon.com` lightweight wheel (`2.10.0+rocm7.2.4.lw`) links against ROCm libraries it does not bundle, so `import torch` fails with `libroctx64.so.4` missing on a stock machine. Verified on the Radeon RX 9070 XT: the helper self-test prints its ready banner on `rocm:0`. Triton 3.6.0 still comes from `repo.radeon.com`, and `triton-rocm` 3.6.0 comes from `download.pytorch.org`. Every other variant remains on PyTorch 2.10.0.
- The other packages are hash-pinned for each OS and variant in `helper/rvc/locks/`. The confirmation list uses the sum of one CPython 3.12 wheel per locked package, taken from the package index file sizes. Those sums are measured. They are not estimates.
- Base model checksums are still the files from Hugging Face `lj1995/VoiceConversionWebUI` at commit `e6d0c1a17da07c33557852f9dfa2bd44cc75737d`: HuBERT `config.json`, `preprocessor_config.json`, and `pytorch_model.bin`, plus `rmvpe.pt`. The app does not download them. A folder the person already has is checked against those checksums, then copied. The install records each file's sha256, size, and mtime. Opening the page compares size and mtime only. A mismatch says the base models need repair, and Repair hashes them again. Repair does not download replacements.
- Before a download, the installer asks for 1.5 times the listed size in free space on that volume. A short disk stops before the download. A full disk during pip says the disk is full.
- Replacing the engine renames the old tree to `rvc.old` first. If that rename is the last thing that happens, the next open puts `rvc.old` back. A leftover `rvc.old` is removed once the new tree is valid.

## Resource note

Show one of these lines, in the same muted note style as the rest of the Speech page. Not a dialog, and not more than once on the setup card.

- GPU engine: Uses your graphics card while converting voices, which may affect game or stream performance.
- CPU engine: No supported GPU, so voices convert on the CPU. This uses a lot of CPU while speaking and can affect your game or stream.

Auto uses NVIDIA only when `nvidia-smi` reports compute capability 7.5 or higher. That was the floor of the PyTorch 2.7.1 CUDA 12.8 build (7.5, 8.0, 8.6, 9.0, 10.0, and 12.0+PTX; Ada 8.9 is covered by the 8.x cubin), and it is kept unchanged for the PyTorch 2.10.0 wheels pending verification of their build arch list. Auto uses AMD only for a discrete GPU whose KFD `gfx_target_version` is gfx1201, gfx1200, gfx1100, gfx1101, or gfx1030. gfx1102 is not on the ROCm 7.2 Radeon matrix. Ryzen integrated graphics, including gfx1036 on the 9800X3D, stay on the CPU engine. Picking a GPU the detection does not support still offers that download, with one caution line first.

A real install still has to be run on Jay's machines. CI never downloads Python, PyTorch, or the base models.

## PR 4 speech controls

The Speech page's More voice section has the character-voice dropdown, the pitch slider, Hear it, Add character voice, Open voices folder, and Rescan. Hear it speaks with the dropdown and slider values that are not saved yet. Save voice writes them. A queued line with a character voice warms the helper, then conversion runs after the base wav. Any failure from section 8 plays that base wav and leaves the reason on the panel. The same wav is what the overlay and the local output device play. Copy log is not a button yet.

## PR 5 ask characters

Each Ask character stores `characterVoice` and `characterPitch` on its persona. There is no `ask.json` version bump. An old file leaves both empty: `""` follows the Speech page character voice, and a null pitch follows the Speech page pitch. `"-"` forces the plain voice. Any other value is a voice id. Those two fields travel through `ResolvedAskPersona`, `AskSpeechPlan`, `AskClip`, and `SpokenLine.ask`. `clipSettings()` resolves them against the current Speech settings.

The character sheet, under Voice, has the same dropdown, pitch slider, rights note, and resource line as the Speech page. The dropdown adds "Same as Speech page" and "Plain voice". Until the engine is set up, the dropdown and the slider are disabled and the line says "Set up character voices to use this." Hear it speaks the unsaved dropdown and slider, and the character's own speaker and voice file when those are set. It does not save the character.

A missing file falls back to the plain voice. The Ask sheet says "That character voice file is not in your voices folder. The plain voice is used." The Speech panel keeps the shorter reason from the converter.

Accepting a question for a character that will use a voice starts the helper before the provider call, so the answer's conversion is warm in the common case. Two characters with different voices share that helper. It stops when the Speech voice is cleared only if no Ask character still names a voice of its own. An empty Ask voice follows Speech, so it does not keep the helper running by itself.

A same-named import asks before it replaces the file. Copy log is still not a button. The cold-start budget landed in PR 6.

## PR 6 latency

The base wav is synthesized and, when the line has a character voice, converted before the presentation lock is taken. The lock covers playback only. A line that belongs to an alert still does not take the lock. While one line plays, the next queued line is synthesized and converted, so a conversion faster than playback does not leave a gap. Only that next line is prepared. Live lines are not cached.

Inspect and convert share one deadline: `max(10 s, 2 × audio length)`, capped at 30 s. Phase 0 has not measured a replacement, so those numbers stay. If the inspection was cached before the line (Ask question accepted, or the line was queued), the deadline is only for the conversion. Two conversion budget misses pause character voices for two minutes. The panel then says the voice is paused and the plain voice is used. A slow inspection still does not trip that pause.

Hear it keeps the last 8 results in memory, keyed by the spoken text, the base voice, the voice id, the pitch, and the index rate. The helper process lowers its priority before torch is imported, on every device, and caps threads at one third of the cores. `OMP_NUM_THREADS` overrides that cap. Temp wavs named `stream-cleric-rvc-*` are swept when the service starts, when an inspection is warmed, and before each conversion.

## PR 2 helper choice

Phase 0 has not run. Measured real-time factor, cold start, and RAM/VRAM stay **TODO** until that spike. Nothing below is a timing result.

The vendored inference base is the MIT-licensed RVC WebUI (`RVC-Project/Retrieval-based-Voice-Conversion-WebUI`) at commit `81eed5e8f68b6bed1789f682fe78cdd324495afc` (2026-08-04). That commit targets Python 3.12 and loads HuBERT through Transformers, not fairseq. Applio was the other candidate. Its code is also MIT, but the official tree adds a Terms of Use on top of the license and is a full training and Gradio app. The WebUI `infer/` tree is already an inference subset, so that is what `helper/rvc/vendor/rvc_webui` contains.

What was kept: the synthesizer, HuBERT wrapper, RMVPE, and the conversion pipeline. What was dropped before it was copied in: training, the Gradio app, fairseq, parselmouth, pyworld, torchcrepe, and torchfcpe. Pitch is RMVPE only. The pipeline is behind `helper/rvc/engine.py`, so the spike can swap the vendor without rewriting the JSON-lines process.

Checkpoints load only through `helper/rvc/rvc_safe_load.py`. That walk refuses any pickle global that is not on a fixed tensor allow-list, and the only `torch.load` call passes `weights_only=True`. A failure is a refusal. There is no second attempt. Node never unpickles. fp32 is used on every device until Phase 0 measures a half-precision path. A GPU out-of-memory error retries once on CPU.

The helper reports `cpu`, `cuda:0`, `rocm:0`, or `mps`. PyTorch still names a ROCm device `cuda:0` internally; `rocm:0` is only the protocol string. The Node-side budget miss uses the code `slow`, which the plan's helper error list did not name. A bad index is ignored (`indexOk: false`) and the line still converts. The Speech page row stays "Needs setup" after a successful inspection; the sample rate is stored beside it for a later PR. CI runs the fake helper and the Python safety checks. It does not install torch or download base models.

Concrete limits used by the folder scanner (PR 1):

- `.pth`: 1 KB–500 MB. Must be a zip (`PK\x03\x04`) that names a `data.pkl` member. The member is not inflated and is never unpickled.
- `.index`: 1 byte–2 GB. No content parse in the app process.
- Voice zip: at most 32 entries; declared uncompressed total at most 500 MB + 2 GB + 1 MB; only `.pth`, `.index`, `.txt`, and `.json` are written. Path traversal, zip64, encryption, symlink entries, and an inflate that would pass the cap are refused and the partial folder is removed.
- Partial downloads (`.crdownload`, `.part`, and a file whose size is still changing) are ignored. A file that has already been still for 2 seconds is listed on the next scan. A just-written file is listed after it has kept the same size for 2 seconds.
- The watcher is non-recursive, debounced 500 ms, on the folder root and each immediate subfolder.
- Symlinks inside the folder are ignored and not followed.
- Voice id is the relative path without extension, one segment or `Folder/Name`. Each segment matches `^[A-Za-z0-9._ -]{1,80}$` and is not `.` or `..`.

## 1. Summary

Add optional character voices to Stream Cleric: the user drops RVC voice-model files (pth plus an optional index) into a folder the app watches. Any valid model appears in a Character voice dropdown. The normal voice picker is unchanged. A line is spoken by the base voice first (Piper, system voice, or espeak), and the finished WAV is then passed through RVC (Retrieval-based Voice Conversion) to sound like the chosen character. It works for the Speech page (`!tts` and alerts) and per Ask character (`!ask <name> <question>`).

- No in-app search, browsing, or downloading of character voices. The app only supports the file types. Users get models themselves and are told, in the app, that they are responsible for having the rights to anything they load.
- A local helper process (Python) starts only when a character voice is needed and keeps the shared engine models warm; after an hour with no character voice it unloads everything and stops. It talks to the app over stdin/stdout as JSON lines, the same style the Piper pool already uses.
- The helper is not bundled in the installers. A user-triggered "Set up character voices" step installs a pinned Python and a pinned set of packages, mirroring the existing "Install Piper" flow (`TtsLibrary.installPiper` with pinned SHA-256 checks). The two generic base models are not downloaded. The person places them.
- If anything fails (not set up, model unreadable, helper crash, too slow, out of memory) the line is spoken in the plain base voice and the Speech page shows a short reason. Ask answers are never dropped because of RVC.
- Rollout is 7 cloud-agent-sized PRs after a no-app-changes Phase 0 spike. The spike measures real speed on Jay's machines and settles two unknowns: which RVC inference code to vendor, and whether community pth files load safely.

The three things most likely to bite, in order: (1) pth files are Python pickles, so loading a stranger's model can run code; (2) the base-model weights (HuBERT, RMVPE) have an unclear license; (3) CPU-only machines and Macs may convert slower than real time, which backs up the Ask queue.

## 2. User flow

### 2.1 First time

- Speech page → More voice → Character voice section. It says "Character voices are off until set up" with two buttons: Set up character voices and Open voices folder.
- Set up character voices shows what will be downloaded, where from, and how big (CPU ≈ 0.8–1.2 GB, NVIDIA GPU ≈ 4–7 GB; ROCm is larger, see section 6) and asks for a click to confirm. Progress and Cancel are shown, then "Ready — running on CPU", "Ready — running on NVIDIA GPU", or "Ready — running on AMD GPU".
- Open voices folder opens the per-OS folder in the file manager (created if missing).
- The user downloads voice models themselves and drops them in. The dropdown updates by itself within about a second after a file has finished landing (and has a Rescan link as a fallback). A file that is still growing is ignored until it has been still for 2 seconds.
- A short note sits under the dropdown: "Character voices are converted on your computer from files you add. You are responsible for having the right to use every voice you load. Stream Cleric does not provide, search for, or download character voices."

### 2.2 Using it

- Character voice dropdown: "None (plain voice)" plus every model found, labeled by file name.
- Pitch slider: −12 to +12 semitones, 0 by default (helps when the base voice and the character differ in range).
- Hear it button: speaks a short sample through the full chain (base voice → RVC) using the unsaved dropdown and slider values. While the helper is starting it says "Starting the voice engine…".
- Add character voice… button: file picker for pth, index, or zip. Files are checked and copied into the folder.
- Ask: in the character sheet (the #292 redesign, now merged), under Voice, the same dropdown, pitch slider, and a small Hear it. Default is "Same as Speech page", so existing characters are unchanged.

### 2.3 Live behavior

When a viewer uses `!ask` with a character that has a character voice, the app warms the helper while the AI answer is being generated, so the first conversion does not pay the cold start. If the helper is not ready, is too slow, or fails, the line is spoken in the plain voice and the panel says so.

## 3. What exists today (code map)

Verified against the repo when this plan was written.

| Area | File | What matters |
| --- | --- | --- |
| Voice production | `src/main/tts/speak.ts` | `synthesizeLine(text, settings, pool)` returns `{ wav, engine }`. Engines: Piper (warm pool, else one-shot), system voice, espeak. This is the seam for RVC. |
| Speech orchestration | `src/main/tts/builtin.ts` | `BuiltinSpeech.speak()` takes the presentation lock, calls synthesize, then playback. `clipSettings()` merges Ask overrides. `warmQueued()` pre-warms Piper models. |
| Queue | `src/main/tts/builtin-queue.ts` | `SpokenLine`, including `ask?: { volume, gainDb, voice, modelPath, cardX, cardY, onDone }`. |
| Piper pool | `src/main/tts/piper-pool.ts` | JSON-lines process pool, cap 3, 10-minute idle stop. The pattern to copy for the RVC helper. |
| Installer pattern | `src/main/tts/delivery.ts`, `src/shared/piper-release.ts`, `src/shared/safe-archive.ts` | Downloads Piper from an official release, checks SHA-256, unpacks safely. |
| Wiring | `src/main/stages/chat.ts` | Builds `BuiltinSpeech` and `TtsLibrary`. `speakAsk()` maps Ask clips to `speakDirect()`. |
| IPC | `src/main/ipc/speech.ts`, `src/main/ipc/ask.ts` | `app:tts-library`, `app:tts-settings`, `app:ask-test`. Ask IPC already uses a native file dialog. |
| Settings | `src/shared/tts-builtin.ts`, `src/main/tts/settings-file.ts` | `BuiltinTtsSettings`, `normalizeBuiltinTts()`, saved to `tts.json`. |
| Ask schema | `src/shared/ask-ai.ts` | `AskPersona`, `resolveAskPersona()`, `ASK_SPEAK_FRESH_MS = 90_000`, `ASK_FILE_VERSION = 2`. |
| Ask delivery | `src/main/ask-service.ts` | `AskClip`, `clipsFor()`, `pump()`, `voiceNoteFor()`. |
| UI | `src/renderer/components/TtsView.tsx`, `AskView.tsx` | Speech voice picker and the More voice disclosure. Ask has a character sheet. |
| Paths | `src/shared/paths.ts` | `defaultAssetFolder()`, and `defaultCharacterVoicesFolder()` beside it. |
| Packaging | `electron-builder.yml` | asar, no extraResources for this feature yet. Linux AppImage x64, Windows NSIS x64, macOS DMG arm64. All unsigned. |

Findings that shape the design:

- Audio is a finished WAV before it reaches the overlay. RVC is a WAV-to-WAV stage after `synthesizeLine`, with no overlay changes.
- Synthesis and conversion happen before the presentation lock. Playback still holds it, so a line is not spoken over an alert.
- Ask freshness is checked when an answer is picked from the ready list (`pump()`), not while it is being spoken. A slow conversion does not expire its own answer, but it keeps `busy` set, so answers waiting behind it age toward 90 s.
- The folder watcher is new code (PR 1).
- The app already has the precedent for a user-triggered runtime download with pinned checksums (Piper).
- Ask personas already carry `voice` and `voiceModel` (Piper). A character voice is a new, separate field.

## 4. RVC options research

### 4.1 Candidates

| Option | State (Dec 15, 2026) | Fit |
| --- | --- | --- |
| rvc-python (daswer123) | Last release 0.1.5, Nov 2024. Pins old fairseq and numpy. Offers CLI, a Python module, and a FastAPI server. | Not the dependency. Old pins are fragile. The HTTP server is unnecessary. Its API shape (load model, pitch, index rate, protect) is a good reference. |
| inferrvc | v1.0, Jan 2025. Small API. HuBERT/RMVPE via huggingface_hub. Still depends on fairseq. | Good reference for a minimal API. Same fairseq risk. |
| RVC WebUI | MIT. Current README targets Python 3.12 and loads HuBERT in Hugging Face format, not fairseq. Base models from `lj1995/VoiceConversionWebUI`. | Best source of the reference inference pipeline to vendor. |
| Applio | MIT code and weights, plus a short Terms of Use. Inference CLI `python core.py infer`. More maintained than the original, heavier (Gradio, training). | Alternative vendoring base. |
| tts-with-rvc | Heavy pins. | Poor shared environment. |
| Apple MLX port | Fork of Applio. On an M3 Max, PyTorch MPS was about 1.2× real time and MLX about 10× real time for one published clip. | Not shipped. See PR 7 evaluations. |
| ONNX | The HF repo has `rmvpe.onnx`. Every user model would still need converting, and index retrieval still needs Python. | Not shipped. See PR 7 evaluations. |

PR 2 vendored the RVC WebUI inference subset named in "PR 2 helper choice" above. Pitch is RMVPE only, so pyworld, praat-parselmouth, and torchcrepe are not in the tree. Notices are in `helper/rvc/THIRD_PARTY_NOTICES.md`. Stream Cleric is AGPL-3.0-only; the MIT code stays MIT in that folder. Phase 0 can still swap the vendor through `helper/rvc/engine.py`.

### 4.2 Base models (not character voices)

| File | Size | Source | License |
| --- | --- | --- | --- |
| `hubert_base.pt` (or the HF-format HuBERT folder) | 189.5 MB | HF `lj1995/VoiceConversionWebUI` | Unclear. The repo is tagged MIT but has no license file or model card for the weights. |
| `rmvpe.pt` | 181.2 MB | same | Unclear, same reason. Original RMVPE project credits yxlllc and RVC-Boss. |

RVC WebUI issue #2506 is open. Decision 1 is the rule: user-clicked download of those two files with pinned checksums and the source shown, plus a folder for people who already have them. Re-check the license before the first public release. If redistribution or download is refused, or the question is still unanswered at release time, ship the manual folder only.

### 4.3 Hardware and speed

| Platform | Backend | Notes |
| --- | --- | --- |
| Windows x64 | CPU and NVIDIA CUDA. | The PyPI Windows torch wheel is CPU-only. CUDA needs the PyTorch index. |
| Linux x64 | CPU, NVIDIA CUDA, and AMD ROCm in v1. | Jay's machine is an AMD Radeon RX 9070 XT (RDNA4, 16 GB) on Arch Linux. The ROCm wheel is large (about 4.5 GB for the 6.3 wheel measured for this plan). |
| macOS arm64 | CPU and MPS. MLX is not shipped. | The Mac in use is a MacBook Air. MPS is correct and not fast on the published M3 Max figure (about 1.2× real time). Set `PYTORCH_ENABLE_MPS_FALLBACK=1`. |

Speed numbers for CPU and CUDA still need the Phase 0 spike on the Arch PC (CPU and ROCm), the MacBook Air (CPU and MPS), and a Windows CPU runner. Do not promise a latency number before that. Keep lines short: published MPS figures were about 600 MB for 5 seconds of audio and about 2.5 GB for a 5-minute clip.

Rough resource estimates, to be replaced by Phase 0: VRAM 1–2.5 GB while converting; RAM 1.5–3 GB for the helper (on top of the Piper pool); installed size about 0.8–1.2 GB for CPU, 4–7 GB for NVIDIA, and larger for ROCm. CPU conversion must run at below-normal priority with a capped thread count.

## 5. Architecture

### 5.1 Pipeline

- Text is prepared exactly as today (`prepareTtsText`, pronunciations, length limits).
- `synthesizeLine()` makes a base WAV. Unchanged.
- If the line has a character voice, `CharacterVoiceService.convert(wav, voiceId, pitch)` returns a converted WAV or an error. On error the original WAV is used and the reason is recorded.
- Unchanged from here: `holdWav`, overlay `tts-show`, optional `playLocal`.

New seam in `BuiltinSpeech`: a constructor dependency `convertVoice?` (injectable for tests), called in `speak()` right after synthesize. `SpeechProducer` is unchanged. Add `characterApplied: boolean` for the log line and the panel.

### 5.2 Voices folder

`defaultCharacterVoicesFolder()` in `src/shared/paths.ts` sits beside `defaultAssetFolder()`.

| OS | Default voices folder | Helper runtime and base models |
| --- | --- | --- |
| Linux | `~/Streaming/StreamCleric-Assets/Character Voices` | `~/.config/Stream Cleric/tts/rvc` |
| Windows | `%USERPROFILE%\Music\StreamCleric-Assets\Character Voices` (Documents if no Music) | `%APPDATA%\Stream Cleric\tts\rvc` |
| macOS | `~/Music/StreamCleric-Assets/Character Voices` (Documents if no Music) | `~/Library/Application Support/Stream Cleric/tts/rvc` |

- `characterVoicesDir` overrides the voices folder (empty = default), with a folder picker in a later PR.
- The multi-GB runtime and base models live in the app data folder, not the visible voices folder.
- Layout: `Name.pth` plus optional `Name.index` in the folder root, paired by stem. A subfolder holds one or more `.pth` files and indexes. Pairing is same stem, otherwise the only `.index` in that folder when exactly one model is still unpaired, otherwise none.
- `Name.zip` bundles unpack once into a folder of the same name. The zip is left in place. A marker file (`.stream-cleric-unpacked.json`, size and mtime) prevents re-unpacking. The marker also lists the files the unpack wrote; when a changed zip is unpacked again, only those recorded files are removed — anything else in the folder is the user's and stays, and a marker with no file list (written before the list existed) removes nothing. A folder that already exists without that marker is left alone.
- Voice id = relative path without extension, for example `Name` or `Folder/Name`. If the file later vanishes, the list shows `Name (missing)` and the line falls back to the plain voice.

### 5.3 Scan, validation, watching

`src/main/tts/character-voices.ts` scans. `src/shared/character-voice.ts` holds ids, clamps, and the panel types. Limits are at the top of this document.

- Scan on app start, on rescan, and on watcher events. Opening the Speech page reads the last scan; the page already polls about once a second.
- Watch with `fs.watch` on the root (non-recursive) plus each immediate subfolder, debounced 500 ms. Rescan is the fallback when a network folder does not emit events.
- Cheap validation only. No Python. No unpickle.
- Deep validation (sample rate, v1/v2, f0, index dimension) is the helper's job on first use, cached in `character-voices.json` by id plus size and mtime. Scanning never starts Python.
- States: Ready, Needs setup (runtime not installed), Unsafe format, Unsupported, Index ignored, Missing. Until the runtime exists, a structurally valid file is Needs setup.

### 5.4 Helper process

PR 2. `helper/rvc/rvc_helper.py` plus vendored code, shipped via `extraResources` so Python can read it outside asar. `src/main/tts/rvc-helper.ts` follows `PiperPool`: injectable session, serialized requests, idle sweep, kill on quit. Spawn with `child_process.spawn` (not `utilityProcess`), arguments as an array, `windowsHide: true`, own process group.

- Start on first need or a warm hint. Keep the engine warm with at most one resident voice; release after an hour with no character-voice line. Stop on quit and when the user switches to None everywhere. Restart once on crash, then back off for 60 seconds and use the plain voice.
- The process runs below normal priority from startup, before torch is imported. Threads are capped at one third of the cores. `OMP_NUM_THREADS` overrides that cap. See PR 6.
- No network: `HF_HUB_OFFLINE=1` and `TRANSFORMERS_OFFLINE=1`. No listening socket. Stdio only.

Protocol: one JSON object per line. stderr is a log, never protocol.

| Direction | Message |
| --- | --- |
| helper → app | `{"event":"ready","proto":1,"python":"3.12.x","torch":"…","devices":["cuda:0","cpu"],"device":"cuda:0"}` |
| app → helper | `{"id":7,"op":"inspect","model":"…/Name.pth","index":"…/Name.index"}` → `{ok, sr, version, f0, indexOk}` |
| app → helper | `{"id":8,"op":"convert",…,"pitch":2,"indexRate":0.5,"protect":0.33}` → `{ok, ms, sr, device}` |
| either | `{ok:false, code:"oom"\|"model"\|"unsafe"\|"index"\|"audio"\|"internal", message}` |
| app → helper | `{"op":"unload"}`, `{"op":"shutdown"}`. Helper also exits on stdin EOF. |

Audio travels as temp WAV paths named `stream-cleric-rvc-*`, swept like speech WAVs. Output is 16-bit PCM with a peak limit, loudness matched to the input. The helper also exits when `--parent-pid` is no longer running. On Windows that check uses `OpenProcess`; `os.kill(pid, 0)` is not used there because it terminates the process.

### 5.5 Runtime install

PR 3. Mirror `TtsLibrary.installPiper()`. Phases idle → downloading → checking → extracting → installing → ready / error. Retries, cancel, and an `installed.json` marker.

- Python: python-build-standalone CPython 3.12, SHA-256 pinned in `src/shared/rvc-release.ts`.
- Packages: `python -m pip install --require-hashes` with lock files. Variants: `cpu`, `cu128` (NVIDIA), and `rocm` (Linux AMD). The device is auto-picked and the user can change it. macOS uses the CPU wheel, which includes MPS.
- Base models: decision 1, after the 2026-12-16 re-check. They are not downloaded. The person places them, and the app checks the pinned SHA-256 before copying them into `…/tts/rvc/base-models`. The helper reports "base models missing" until both exist.
- Self-test: the helper's ready event. A real conversion is first tested when the user presses Hear it.
- Uninstall: "Remove character voice engine" deletes `…/tts/rvc` only, never the voices folder.
- Unsupported combinations (Linux arm64, Intel Mac, 32-bit) hide the setup button and say why.

### 5.6 Caching and latency

- In the helper: HuBERT and RMVPE loaded once per helper lifetime. Voice model and index LRU of 3.
- In Node: `character-voices.json` for validation results. The last 8 Hear it results may be cached in memory. Live chat lines are not cached.
- Warm hints: when a `!ask` question is accepted for a character voice, start the helper while the model runs. On the Speech page, warm when a line with a character voice is queued.
- Targets, to be replaced by Phase 0 measurements:

| Case | Target |
| --- | --- |
| Hear it, helper warm, about a 4 s sample | ≤ 3 s on GPU, ≤ 8 s on CPU |
| Cold start | ≤ 20 s, hidden under the model wait for Ask. Hear it shows a progress state. |
| 10 s line, warm | GPU ≤ 2.5 s. CPU ≤ 15 s. Slower shows a "Slow on this computer" tip. |
| Hard per-line budget | `max(10 s, 2 × estimated audio length)`, capped at 30 s, then the plain voice. |
| Sustained throughput | conversion plus Piper time must stay below playback time. |

The 90 s Ask freshness window is checked before speech. While a line is playing, `busy` stays true. Conversion of the next queued line happens during playback and does not release that answer early. Rules: the per-line budget; after two consecutive conversion budget misses, bypass the character voice for 2 minutes and say why. A slow inspection does not count toward that pause.

### 5.7 Safety of model files

- pth files are Python pickles. The helper refuses a global that is not on its tensor allow-list, then loads with `torch.load(..., weights_only=True)`. If Phase 0 finds that real files fail that check, extend the allow-list with specific tensor types. Never fall back to unsafe loading. The Node process never unpickles.
- Index files are binary. Load from a byte buffer after a size check. On Windows, read bytes and use `deserialize_index` so a non-ASCII path does not break the reader.
- Zip import uses `safeChildPath` plus the caps at the top of this document.
- The helper has no network and no listening port. Paths sent to it are inside the voices folder or the temp dir, checked in Node first.
- UI and docs use no brand or franchise names. Neutral words such as "Narrator" or "Robot" are fine. Jay's own test model stays outside the repo.

### 5.8 Hosted mode and external TTS

Character voices are desktop-only. The hosted bot does not run them. When Speech is `mode: "external"`, the Character voice section is hidden. The Speech page's existing note that voice setup stays on the desktop app covers the hosted web view.

## 6. Per-OS packaging and hardware

| Item | Linux x64 | Windows x64 | macOS arm64 |
| --- | --- | --- | --- |
| Ships in the installer | helper scripts only, via extraResources | same | same |
| Python | about 31 MB download | about 22 MB | about 23 MB |
| torch CPU | about 176 MB | about 216 MB | about 69 MB (includes MPS) |
| torch GPU | CUDA wheel plus NVIDIA libs; ROCm wheel is multi-GB and is a v1 variant | CUDA wheel | MPS is in the CPU wheel |
| Base models | about 371 MB | same | same |

GPU selection order: user override → CUDA (NVIDIA) → ROCm (Linux AMD) → MPS (macOS) → CPU. On a graphics-card out-of-memory error the helper retries once on CPU, stays on CPU, and the app logs that once. MLX is not shipped.

Gotchas: torch wheels need glibc ≥ 2.28; the AppImage is read-only so the runtime lives in app data. Antivirus may flag an embedded Python; spawn with `windowsHide` and keep paths short. Files the app writes itself should not carry a quarantine flag; confirm that on the MacBook Air. Set the MPS fallback environment variable.

## 7. Settings and data schema

### 7.1 tts.json

All new fields are optional on load. `normalizeBuiltinTts()` supplies defaults so an old file keeps working.

| Field | Type / default | Notes |
| --- | --- | --- |
| `characterVoice` | string, `""` | Voice id, or empty for none. |
| `characterPitch` | int −12..12, `0` | Semitones. |
| `characterIndexRate` | number 0..1, `0.5` | Hidden under More voice. Tune in Phase 0. |
| `characterDevice` | `auto`, `cpu`, `cuda`, `rocm`, `mps` (default `auto`) | A saved value that is no longer offered, such as `directml`, loads as `auto`. |
| `characterVoicesDir` | string, `""` | Empty = per-OS default. |

### 7.2 ask.json

- `characterVoice`: `""` = same as the Speech page (including its character voice), `"-"` = force the plain voice, otherwise a voice id.
- `characterPitch`: number or null. Null inherits the Speech page pitch.
- Carry through `ResolvedAskPersona` → `AskSpeechPlan` → `AskClip` → `SpokenLine.ask` → `clipSettings()`.
- No `ASK_FILE_VERSION` bump. An older app that re-saves `ask.json` drops the new fields. Imports leave the fields empty.
- `voiceNoteFor()`: a missing character voice shows "That character voice file is not in your voices folder. The plain voice is used."

### 7.3 New files

- `character-voices.json` next to `tts.json`: structural scan now; deep-validation results, runtime state, and the consecutive-failure counter as later PRs fill them in. It is a private JSON file (mode 0600 on POSIX). Ids and sizes only, no absolute paths. The scan writes it synchronously because the file is small.
- `…/tts/rvc/installed.json`: runtime marker, like Piper's.

### 7.4 Panel and IPC

`TtsPanel.characters` is `{ folder, runtime: { phase, message, device, sizeMb }, voices: [{ id, label, status, note }], lastNote }`.

`src/main/ipc/character-voice.ts` channel `app:character-voice`:

- PR 1: `list`, `rescan`, `open-folder`, `import`.
- Later: `install`, `cancel-install`, `remove-runtime`, `preview`.

Import uses `dialog.showOpenDialog`, the same idea as `app:ask-pick`. The renderer does not send a path. Follow the existing sender check and argument checks.

## 8. Error states and fallbacks

| Situation | What the user sees | Behavior |
| --- | --- | --- |
| Runtime not installed | "Needs setup" on the row | Plain voice. |
| Unsupported OS/arch | The section says why | Setup controls hidden. |
| Install failure | Phase error, Try again | Partial runtime folder removed. |
| Helper will not start | "The voice engine did not start", Repair, Copy log | Plain voice. Circuit breaker. |
| Base models missing | Where to put them, or the download button while decision 1 still allows it | Plain voice. |
| Unsafe or unsupported model | Row marked Unsafe format or Unsupported | Not used. Plain voice if somehow selected. |
| Index mismatch | "Index ignored (does not match this voice)" | Converts without the index. |
| Voice file removed | `Name (missing)` | Plain voice. |
| GPU out of memory | "Switched to CPU for this line" | Retry once on CPU, else plain voice. |
| Per-line budget exceeded | "Character voice was too slow; used the plain voice" | Plain voice. Circuit breaker after 2 misses. |
| Helper crash mid-line | Panel note | Restart once, else plain voice. |
| Pitch or index rate out of range | none | Clamped in `normalizeBuiltinTts()` and the helper. |

Every fallback is logged with the reason code only. Do not log absolute paths from the user's drive. The voice id is enough.

## 9. Tests

CI uses synthetic zip fixtures only. No third-party model, no branded name, no example that names a real person or a franchise. Jay's own model stays outside the repo and is for manual Hear it, not for CI.

- Unit: id rules, clamps, old `tts.json` unchanged, folder scan (flat pair, subfolder, ambiguous index, zip unpack, partial download, symlink, path traversal, oversize zip, too many entries), watcher debounce with a fake clock, growing file ignored until it is still.
- The scan tests assert that no process is spawned.
- Fake-helper protocol tests run in `npm test`. The same command runs the Python safety checks (unsafe pickle, stdin EOF, parent exit). Those checks do not import torch. A real conversion still needs the manual environment in `helper/rvc/README.md`.
- Later PRs: `BuiltinSpeech` fallback, Ask fields, installer checksum and cancel, UI dropdown and the rights note.
- `tests/architecture.test.ts` still applies to new files. `src/shared/character-voice.ts` must not import Node, because the window imports it.

## 10. Phased rollout

Each PR follows collab: claim in `collab/WIP.md`, read the newest HANDOFF entries, log a HANDOFF entry, keep the CI ratchets. #292 has merged, so PR 4 and PR 5 may edit `TtsView.tsx` and `AskView.tsx`.

### Phase 0 — Spike (no app changes)

Prototype the helper outside the app. Compare vendoring RVC WebUI vs Applio on Python 3.12. Test `weights_only` against real files Jay supplies locally (those files never enter the repo). Measure real-time factor, cold start, and RAM/VRAM on the Arch PC (CPU and ROCm), the MacBook Air (CPU and MPS), and a Windows CPU runner. Draft the hash-pinned lock files, including the ROCm variant.

Acceptance: measured numbers replace the estimates in sections 4.3 and 5.6; a go/no-go on RMVPE-only; the chosen vendor base; draft lock files. Nothing user-visible ships.

### PR 1 — Voices folder, registry, and settings (inert)

`src/shared/character-voice.ts`. `src/main/tts/character-voices.ts` (scan, pairing, cheap validation, zip unpack, watcher, import copy). `defaultCharacterVoicesFolder()`. New `tts.json` fields including `rocm` on `characterDevice`. `character-voices.json`. IPC `list`, `rescan`, `open-folder`, `import`. `TtsPanel.characters`. No UI beyond a read-only list in the Speech page's More voice disclosure.

Acceptance: a pair, a subfolder, and a zip show three voices after the debounce once the files are stable. Partial downloads are ignored. Traversal and oversize zips are refused. An old `tts.json` loads unchanged. Nothing spawns a process. Gates stay green.

### PR 2 — Helper process and protocol (not wired to the UI)

`helper/rvc`, `src/main/tts/rvc-helper.ts`, `CharacterVoiceService.convert()`, fake-helper tests, `extraResources` in `electron-builder.yml`.

Acceptance: every protocol path is covered with a fake helper. Unsafe pickles are refused. The helper exits when the parent dies. Installers still build with only the small helper folder added.

### PR 3 — Runtime installer and status card

`src/main/tts/rvc-runtime.ts`, pins, lock files for cpu, cu128, and rocm. Base models per decision 1. Install, cancel, and remove. Status card on the Speech page with the download-size confirmation.

Acceptance: one click to Ready on Linux (including the ROCm path on Jay's machine), Windows, and macOS. Checksum mismatch and offline leave no partial install. Removing the engine leaves the voices folder. Unsupported platforms explain why.

### PR 4 — Speech page controls

Dropdown, pitch slider, Hear it, Add character voice…, Open voices folder, rights note, Rescan. `convertVoice` in `BuiltinSpeech.speak()` with the plain-voice fallback and a panel note. Preview uses unsaved values. Warm on queue.

Acceptance: a converted line reaches the overlay and the local device. Every section 8 failure falls back to the plain voice with a note. No branded text.

### PR 5 — Ask characters

Persona fields and the resolution chain. Character voice UI on the character sheet. `voiceNoteFor()` for a missing file. Warm when the question is accepted.

Acceptance: each character can have its own voice. `""` follows Speech. `"-"` forces plain. An old `ask.json` loads the same as before. Two characters with different voices alternate without a helper restart.

### PR 6 — Latency and queue behavior

Convert the next queued line while the current one plays. Move synthesis ahead of the presentation lock. Per-line budget and circuit breaker from the Phase 0 numbers. Below-normal priority and thread cap. Temp-file sweep.

Acceptance: with a slow fake helper, alerts still play on time. A burst of Ask answers is spoken back to back when conversion is faster than playback. Answers that wait past 90 s still fall back to chat. Behavior with character voices off is unchanged.

### PR 7 — Hardening and extras

CUDA and ROCm share one memory guard. A graphics-card out-of-memory error retries once on CPU, then stays on CPU. The panel says "Switched to CPU for this line" when that retry produces audio, or the plain-voice reason when it does not. The app log records that out-of-memory result once for the run, not again on the next line. Loading a voice or the base model no longer hides an out-of-memory error as a bad model file. The helper sets `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` when it is not already set. That applies to CUDA and to ROCm, which PyTorch still names as CUDA internally.

Windows GPU (DirectML) was a manual engine choice on 64-bit Windows in PR 7. It was removed on Jay's decision on 2026-12-15 (decision 8 above): its package pin was PyTorch 2.4.1 plus torch-directml 0.2.5.dev240914, because that plugin does not install on the PyTorch 2.7.1 pin used by the other engines, and that 2.4.1 pin sits in the CVE-2025-32434 range with no patched torch-directml available. An inspection that runs out of memory reports `oom`, the same code as a conversion. Pitch still uses `rmvpe.pt`. The ONNX pitch branch in the vendored file stays off.

Apple MLX is not shipped. ONNX is not shipped. The notes are under "PR 7 evaluations" below. Docs are `docs/tts.md`, a README line, and the changelog. Notices are `helper/rvc/THIRD_PARTY_NOTICES.md`. The release checklist is `docs/character-voices-release.md`.

Acceptance: the support matrix matches what CI actually runs. Docs have no branded examples and include the rights wording. Release notes mention the optional large download.

## PR 7 evaluations

### Support matrix

CI never downloads Python, PyTorch, or a voice model. It uses the fake helper and synthetic fixtures. None of these rows has been run on Jay's computers.

| Engine | Install choice | What CI checks | Real hardware |
|---|---|---|---|
| CPU | Linux x64, Windows x64, macOS arm64. Auto when no supported GPU is found. | Variant choice and a fake install. The lock file contains the pinned torch hash. | Not run. |
| NVIDIA CUDA 12.8 | Linux x64 and Windows x64. Auto when the reported compute capability is 7.5 or newer. | Choice from sample `nvidia-smi` text. Lock hash present. | Not run. |
| AMD ROCm 7.2 | Linux x64. Auto for a discrete GPU on gfx1201, gfx1200, gfx1100, gfx1101, or gfx1030. | Choice from sample KFD text. Lock hash present. | Not run on the Radeon RX 9070 XT. |
| Apple CPU and MPS | macOS arm64. The CPU wheel includes MPS. Auto uses MPS. | Choice sets the device to `mps`. Lock hash present. | Not run on the MacBook Air. |
| DirectML | Removed on 2026-12-15 (decision 8). Not installed. | None. | Not run. |
| Apple MLX | Not installed. | None. | Not run. |
| ONNX | Not installed. | None. | Not run. |

### Apple MLX

The helper is PyTorch. An MLX port would replace the synthesizer, HuBERT, pitch, and the index lookup. The published MLX numbers are one clip on an M3 Max, from that project's author, and they are not a measurement on the MacBook Air. The vendored slice does not run under MLX. It does not clearly work here, so it is not shipped.

### ONNX

The vendored pitch file can load an ONNX pitch weight on a `privateuseone` device. That needs a second file, `rmvpe.onnx`, from the same upstream repo whose license is still unclear (issue #2506). A character voice file would still be a PyTorch checkpoint, and the index lookup would still be Python. The ONNX branch stays in the vendored file and is switched off. Pitch uses `rmvpe.pt` on every device.

### Base-model license

Re-checked 2026-12-16 against RVC WebUI issue #2506. The issue is open. The two comments, from 2026-10-29 and 2026-12-11, repeat the question. Neither is an answer from a maintainer. The Hugging Face repo is tagged MIT and has no license file or model card for the weights. The app does not download them. A person who already has the HuBERT folder and `rmvpe.pt` uses **I already have them**. The app checks the pinned checksums.

Suggested order: Phase 0, then PR 1 and PR 2 in parallel, then PR 3, PR 4, PR 5, PR 6, PR 7. PRs 1–5 ship as "Character voices (experimental)" behind the setup step. Nothing changes for anyone who never sets it up.

## 11. Decided questions

These replace the open questions. The short form is at the top of this file.

1. **Base models.** User-clicked, one-time download of the two generic files from the upstream Hugging Face repo, pinned checksums, source shown, plus an "I already have them" folder. Re-check issue #2506 before the first public release. If that fails, manual folder only.
2. **Install model.** First use, triggered by the user. Never bundled.
3. **v1 hardware.** CPU everywhere, NVIDIA CUDA on Windows and Linux, AMD ROCm on Linux (RX 9070 XT, 16 GB, Arch), Apple CPU/MPS on the MacBook Air. MLX is not shipped. DirectML was removed on 2026-12-15 (decision 8).
4. **Too slow.** Speak the plain voice and note it in the panel.
5. **Folder.** Beside the sounds folder. Changeable in settings.
6. **Test model.** Jay trains one on his own voice and keeps it outside the repo. CI uses synthetic structural fixtures only. No third-party or branded models, names, or examples in code, UI, tests, or docs.
7. **Label.** "Character voices (experimental)" in the next minor release. Drop it once PR 6 is proven on stream.

## 12. Risks

| Risk | Likelihood / impact | Mitigation |
| --- | --- | --- |
| A hostile pth runs code on load | Medium / high | `weights_only` or an allow-list unpickler. Never plain pickle. The app process does not unpickle. No in-app model fetching. |
| Base-model license forbids download | Medium / medium | Decision 1. Manual folder if the re-check fails. Fail closed. |
| Conversion slower than real time backs up Ask | High on weak hardware / medium | Phase 0 numbers, per-line budget, circuit breaker, prefetch in PR 6. |
| Conversion steals CPU/GPU from the game | Medium / high | Below-normal priority, thread cap, idle stop, GPU only when chosen. |
| Pins or wheels disappear | Medium / medium | Hash-pinned lock files, pinned Python, Repair. |
| Antivirus or macOS blocks the runtime | Medium / medium | Repair and copy-log. The installers are already unsigned by design. |
| Upstream RVC projects go quiet | Medium / low | Vendor a pinned copy with notices. Inference only. |
| Rights and impersonation | Medium / medium | File types only. No search or download of character voices. Plain responsibility note. No branded examples. |
| The presentation lock delays alerts | High if untreated / medium | PR 6 moves synthesis ahead of the lock. |
| Disk use (multi-GB, especially ROCm) | Medium / low | Show sizes before install. Remove engine deletes only the runtime. |
| An older app drops new ask.json fields on save | Low / low | Documented. No version bump. |

## 13. Sources and assumptions

- Repo: jay-conquers/stream-cleric at v0.32.0, with #290, #291, #292, and #294 merged by the time this file landed.
- RVC WebUI README and issue #2506. rvc-python README. inferrvc. Applio README, Terms of Use, and CLI docs. The MLX fork's published benchmark (the author's numbers). PyTorch docs for MPS. Electron docs for the utility-process stdin limitation.
- File sizes in section 4 were measured from package indexes and the Hugging Face file listing when the plan was drafted. Phase 0 replaces every estimate it depends on.
- Not done when the plan was drafted: no conversion timed on Jay's hardware. That is what Phase 0 is for.
