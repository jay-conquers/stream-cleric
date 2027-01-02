# RUN-REPORT-HF-2 — Supervised helper: progress, respawn, chunked resume (#655, batch 2 of 4)

- **Branch:** `fix/hf2-supervised-helper` (from `main` @ `2ac4fdb`).
- **Session:** `ses_d55305d7fffeU0oenm0ssyLVxK`.
- **Agent:** DeepSeek V4 Pro (ollama-cloud/deepseek-v4-pro) via OpenCode.
- Not pushed, no PR, `collab/HANDOFF.md` untouched. WIP row claimed and kept
  throughout (not cleared — the branch is unmerged).

## Per-section summary

### 1. Progress during transcription (Python helper — `helper/whisper/whisper_helper.py`)

`_transcribe` now captures `info` from `whisper.transcribe(...)` and emits a
transcribe-phase progress line **before** iterating the lazy segment generator
(`doneSec: 0.0`), then at most one more line per 2 wall-clock seconds while
iterating, with `doneSec` = the last segment's end and `totalSec` =
`info.duration` (both rounded to 3 decimals, `totalSec` omitted when the model
reports no duration). The line shape is
`{"id": N, "event": "progress", "phase": "transcribe", "doneSec": <sec>, "totalSec": <sec>}`.
The model-load and final-reply shapes are unchanged; this is additive only.

The model is cached across ops in one process: a module-level `_MODEL_CACHE`
keyed by `(model, download_root)` reuses the `WhisperModel` instead of
reconstructing it. `--fetch-model` still constructs its own `WhisperModel`
directly and never touches the cache.

The throttle interval reads `STREAM_CLERIC_WHISPER_PROGRESS_INTERVAL` (default
`2.0`, clamped to `(0, 5]`), mirroring the existing
`STREAM_CLERIC_WHISPER_PARENT_POLL` test seam, so the progress test runs fast.

### 2. Liveness + one respawn (TS helper — `src/main/highlights/whisper-helper.ts`)

- `WHISPER_START_MS` remains the ready/start wait. New `WHISPER_LIVENESS_MS`
  (`120_000`, options override via `livenessMs`) is used for in-request reads
  inside `perform()` (now `attempt()`).
- `WhisperProgress` gains optional `doneSec` / `totalSec`; `parseReply` passes
  them through when numeric.
- New failure code `"stalled"` added to `WhisperCode`, `CODES`, and `FIXED`
  ("The transcription helper stopped answering.").

**Respawn rule as built** (see below for the narrowing vs the brief): a
request that dies with no typed result — read timeout (stall) or session exit
mid-request — drops the session and re-acquires once, then re-issues the same
request. A typed result (ok or any helper error code, including `protocol`) is
never retried. On the second untyped death a stall returns `"stalled"` (with
the stderr tail as `detail` via the existing `recordStderr` path) and an exit
returns the existing `internal` failure. The #465 rule is preserved: any failed
transcribe drops the session so a later retry starts fresh.

### 3. Chunked transcription with on-disk resume (`src/main/highlights/runner.ts` + `media.ts`)

The transcribe step (env/model assertions unchanged) now transcribes
`audio.wav` in chunks of `TRANSCRIBE_CHUNK_SEC = 300` seconds:

- Chunk count = `max(1, ceil(probeDurationMs / 300_000))`, read from the source
  step's `probe.json`. A short recording is exactly one chunk.
- Chunk audio is cut from `audio.wav` with ffmpeg via a new
  `transcriptionChunkArgs(audio, startSec, durationSec, outWav)` builder in
  `media.ts` (same 16 kHz mono PCM shape as `transcriptionPrepArgs`; `-ss`
  before `-i`, sample-accurate on PCM).
- Each finished chunk persists `transcript-chunk-<i>.json` =
  `{ startSec, segments }` with segment and word times already offset by the
  chunk's start (`offsetSegment`). A chunk file that exists and parses at step
  start (`readChunk`) is **reused**, not re-transcribed — this is what makes
  `retryStep` resume instead of restart.
- Each chunk runs `whisper.transcribe` with an `onProgress` handler that records
  the step detail via a new `noteProgress` method (the shape HF-1 removed):
  `Transcribing chunk <i+1> of <N>` plus ` (<doneSec>s)` when the helper
  reports it. The store write refreshes the heartbeat at the same time.
- When every chunk is done their segments are concatenated in chunk order into
  `transcript.json` in the existing `{ segments }` shape. `scan` and `shortlist`
  are untouched (`scan` still uses the full `audio.wav`).

### 4. Stage-transition logging (`runner.ts` + `service.ts`)

`HighlightsRunnerDeps` gains `log?: (message: string) => void`; the service
passes its existing `log` through to the runner. One line each, no secrets and
no transcript text: run started (run id + source file name), each step started /
done / failed (step + reason on failure, across both `runStep` and the
review/render `executePostStep`), run finished (status + summary), and retry
started.

## Respawn rule as built — narrowing vs the brief

One deliberate narrowing, named: the respawn is skipped when the untyped death
was caused by a **caller abort or close** (`signal?.aborted || gen !== closeGen`).
On abort the session is dropped and the request returns the ordinary `internal`
failure rather than respawning. This preserves the existing "closes the session
when a request's signal aborts" behavior (the abort handler drops the session,
which the read loop then observes as a death) and avoids re-issuing a request
the caller explicitly cancelled. The brief's stall/exit semantics are otherwise
implemented exactly: first untyped death → one respawn; second untyped death →
`stalled` (stall) or `internal` (exit); typed results (ok or any helper error
code, including the `protocol` flood code) are never retried.

## Chunk/resume semantics as built

- A chunk is `TRANSCRIBE_CHUNK_SEC` (300s) of the prepared 16 kHz mono
  `audio.wav`; chunk `i` spans `[i*300, min((i+1)*300, duration))` in recording
  time (ffmpeg truncates the final chunk at EOF).
- `transcript-chunk-<i>.json` is written only after chunk `i` transcribes, and
  holds absolute (offset) times, so `retryStep` at a failed `transcribe` reuses
  chunks 0..i-1 from disk and transcribes only the missing/remaining chunks.
- The final `transcript.json` is the ordered concatenation of all chunks'
  segments, at absolute recording time — identical downstream shape to before
  (plus the new per-chunk files).
- Prep WAV reclaim and scan/shortlist behavior are unchanged.

## Test additions

- **TS helper** (`tests/whisper-helper.test.ts`, +4): respawns once and returns
  the second session's result when the first stalls; returns `stalled` when both
  attempts stall (with the honest message); does not retry a typed helper error;
  forwards `doneSec`/`totalSec` on progress lines. (The `Scripted` fake gained
  `stall` and `progress` modes.)
- **Python helper** (`helper/whisper/tests/test_offline.py`, +2, run via the
  existing `spawnSync` in `whisper-helper.test.ts`): with a stub
  `faster_whisper` that yields segments over time, transcribe progress lines
  appear with non-decreasing `doneSec` and `totalSec` equal to the stub's
  duration; two transcribe ops with the same model construct `WhisperModel`
  once (cache). The existing `test_transcribe_loads_local_only` assertion was
  updated for the additive `doneSec: 0.0` on the transcribe phase line.
- **Runner** (`tests/highlights-job.test.ts`, +3): a 3-chunk run whose helper
  fails `stalled` on chunk 2 → report failed at transcribe with the stalled
  reason, `transcript-chunk-0.json`/`-1.json` on disk and `-2.json` absent;
  `retryStep` re-transcribes only the missing chunk (asserts the exact
  `chunk-2.wav` asked of the helper) and the final `transcript.json` holds all
  chunks at absolute times `[5, 305, 605]`; a failing run emits log lines for
  run start, step start, step failure, and run finish.

## Gate results (PATH: `~/node-v22.14.0-darwin-arm64/bin` and `~/python3.12/bin` first)

- `npm run typecheck` — **clean**.
- `npm run typecheck:packages` — **clean**.
- `npm run lint` — **0 errors, 134 warnings** (base count is 134; no new warnings).
- `npm test` — **3,151 passed / 1 failed (3,152 tests; 292/293 files)**. The
  single failure is `tests/widget-registry.test.ts` → "checks, reviews, and
  confirms from the library in a browser", a 30s browser timeout — the standing
  macOS widget-registry flake documented in `collab/CONTEXT.md` (Jay's standing
  waiver), not the character-voices load flake. It also fails in isolation and
  is in an untouched area (overlay/widget packaging, Puppeteer), unrelated to
  this batch's highlights changes.
