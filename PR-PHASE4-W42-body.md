# Phase 4, Wave 4.2 — the worker node (F6 toolchain pin + stage-unit runner)

The hosted highlights worker as a standalone node program in
`src/main/worker/`: a composition root that pins and asserts **one shared
Whisper + ffmpeg toolchain per node** (F6), and a runner that claims
stage units (one source's transcribe or render) from the job service,
executes them against that toolchain, and checkpoints results with the
§4.1 cost-metering fields. Outbound-only, substrate-agnostic — it names
no hosting provider, because the Wave 4.2 pricing verification found
Fly.io's GPU product no longer exists (discontinued Aug 1, 2026) and the
substrate pick is being re-ruled behind the provisioning seam; this node
runs unchanged on whatever substrate is picked.

```
   env ──► createWorker ──► assertWorkerToolchain ──fail loud──► exit 1
                              │ (one MediaRunner + one WhisperHelper,
                              │  built once, handed down as values)
                              ▼
   job service ◄──claim── WorkerRunner ──heartbeat (⅓ lease window)
        ▲                      │ execute one unit at a time
        └──checkpoint──────────┤  transcribe: download → prep → whisper
           (metering §4.1)     │    chunks → scan → shortlist → PUT envelope
                               │  render: download → cut picks → concat
                               │    → PUT reel bytes
                               └ scratch <root>/<unitId>/ wiped in finally
```

## What changed

- **`worker/toolchain.ts`** — `resolveWorkerToolchain` +
  `assertWorkerToolchain`: fails loud with a named `WorkerToolchainError`
  (`not_configured` / `missing` / `hash_mismatch` / `model_mismatch`)
  before any claim. Verification reuses the acquisition modules' own
  primitives — `findFfmpegTools` (extracted verbatim from
  `MediaRunner`'s private finder), the `installed.json` archive list
  checked with `hashMatches` against `FFMPEG_SHA256`, and
  `readWhisperMarker` / `whisperInstalledAt` / `whisperModelPresent` for
  the whisper side. Success yields a `toolchainHash` (pinned digests +
  model id + marker digest) that every checkpoint stamps.
- **`worker/job-service.ts`** — the client side of the design's worker
  surface: `claim` / `heartbeat` / `checkpoint`, a scripted in-memory
  stub (records every call, can expire leases), and an HTTP client for
  the production `/worker/*` paths (Waves 4.3/4.4 serve them). A lease
  carries identifiers + presigned URLs only — no credentials, no
  bucket-wide access, no platform credentials, no LLM key; the module
  doc says so.
- **`worker/runner.ts`** — one unit at a time; heartbeat at ⅓ of the
  lease window; lease loss aborts through the unit's AbortSignal, wipes
  scratch, records nothing further; the runner never retries (attempts
  are the service's). Transcribe mirrors the desktop runner's sequence
  with the same primitives (`transcriptionPrepArgs`,
  `transcriptionChunkArgs`, `WhisperHelper.transcribe`, `scanSignals`,
  `buildShortlist`); render cuts the lease's picks with
  `intermediateArgs` and concats via `concatReel`. A lease whose
  `whisperModel` differs from the node's pinned model fails the unit —
  the F6 guard at the unit boundary.
- **`worker/main.ts`** — the composition root: config → toolchain
  assertion first → the one shared media/whisper pair → HTTP service (or
  the stub for local runs). Not wired into the desktop app; the control
  plane's worker image bundles it in Wave 4.4.
- **Extractions (behavior-preserving, diff-verified):** `findFfmpegTools`
  exported from `media.ts`; `readWhisperMarker` exported from
  `whisper-runtime.ts`; `offsetSegment` moved byte-for-byte from the
  desktop runner into `shared/highlights-shortlist.ts`, its type's home.
  No other desktop file changed behavior.

## Evidence

- 24 new tests, all green: toolchain (unset/missing/tampered/wrong-model
  + stable hash), job service (stub ordering/recording/expiry; HTTP
  paths + bearer + 500 mapping against a local fake), runner (transcribe
  and render end-to-end with metering assertions; lease expiry mid-unit
  → scratch wiped, no checkpoint, next unit claimed; executor throw →
  one named `failed` checkpoint; `maxActive === 1`), composition root
  (bad toolchain fails before the job service is constructed).
- Coordinator gates, re-run independently: typecheck ×2 clean; lint exit
  0 at **134 warnings** (ratchet 136); build exit 0; full suite
  **4,377/4,378** — the sole failure is the documented
  `tests/widget-registry.test.ts` macOS Puppeteer flake, reproduced
  identically at the Wave 4.1 base.

## Audit notes carried forward (not defects in this wave)

- A render unit produces the **per-source** reel from that source's
  picks (the design's dispatch granularity is one source's one stage);
  final compilation assembly across sources — and where loudnorm
  applies — is a named open seam for Wave 4.4's completion flow.
- A transcribe unit that fails retries at the service level and refunds
  per §3.4; the desktop's per-source degrade-to-no-transcript behavior
  stays a desktop behavior.

## Merge danger & blast radius

- **Danger: low.** Desktop runtime paths are untouched except the three
  verified extractions (existing media/whisper/runner suites pass
  unedited). All worker code is new, unreferenced by the desktop build,
  and fails loud at startup when its toolchain is wrong.
- Model provenance: built by DeepSeek V4.1 Flash via OpenCode on the Mac
  (one run, no send-backs), audited line-by-line by the coordinator with
  gates re-run independently; spend $0.225 of the Ollama pool.
