# Run report — HF-1: no network at job time (#655, batch 1 of 4)

Branch `fix/hf1-offline-transcription`, cut from `main` @ `3c5c9cd`.
Session `ses_d5558db25ffeF3P8fqAI5zNkkj`. Date 2026-12-24.
Nothing was pushed, no PR was opened, `collab/HANDOFF.md` was not touched
(batch reports land there when the wave merges, per the brief).

Commits on the branch:

| SHA | What |
|---|---|
| `e62d7d5` | WIP claim row in `collab/WIP.md` (first commit on the branch) |
| `7d1c789` | §1 — job time offline for the whisper helper (+ the fetch mode's Python half) |
| `2773851` | §2 — `whisperModelPresent` |
| `b7af816` | §3/§4 — setup-time resolution, fetch spawn, HF token store, IPC |
| `77f8ad7` | §5 — the runner asserts, it never provisions |
| `a240392` | §6 — the settings UI |
| `9eb0152` | §6 follow-up: the bridge method is checked for existence, not the promise it returns (oxlint `no-misused-promises`); no behaviour change |

---

## Why, restated in the code's terms

The job used to resolve both halves of transcription at job time: the Python
environment through `ensureInstalled()` inside the transcribe step, and the
model through an anonymous Hugging Face fetch inside `WhisperModel(...)` with
no `local_files_only`. The helper's environment was also the only whisper
environment without `HF_HUB_OFFLINE=1`. A stalled weight download therefore
looked like a helper that had stopped answering.

After this batch, a job can only assert. Setup is the one place that resolves
anything, and the one place that may use the network.

---

## 1. The helper can never touch the network at job time

- `src/main/highlights/whisper-helper.ts`
  - `helperEnv()` now sets `HF_HUB_OFFLINE: "1"` and keeps
    `HF_HUB_DISABLE_TELEMETRY: "1"` (plus `PYTHONNOUSERSITE`,
    `PYTHONUTF8`).
  - New `fetchHelperEnv(token?)` is the single documented exception: it builds
    from `helperEnv()` and deletes `HF_HUB_OFFLINE`, adding `HF_TOKEN` only
    when a stored token exists. Only the setup fetch uses it.
  - The module header no longer says the process downloads the model on first
    use.
- `helper/whisper/whisper_helper.py`
  - The transcribe path constructs
    `WhisperModel(model, device="cpu", compute_type="int8",
    download_root=args.download_root or None, local_files_only=True)`.
  - The docstring now states the job path is offline and names
    `--fetch-model` as the only network path.

## 2. Model presence check

- Home: `src/main/highlights/whisper-runtime.ts`. It already owns the install
  root, `fileInside()`, the marker reads, and the "is this installed" question;
  `whisper-helper.ts` imports from it, so putting the check there avoids a
  module cycle.
- `export function whisperModelPresent(root: string, model: WhisperModelName): boolean`
  - `models--Systran--faster-whisper-<model>/refs/main` → trimmed revision.
    A revision that is empty, over 200 chars, or contains `/`, `\`, or `..`
    is refused (it becomes a path segment).
  - `snapshots/<revision>/model.bin` must pass `fileInside(root, …)` (a regular
    file, or a symlink that resolves inside the root — the POSIX HF layout
    links into `blobs/`) and be ≥ `WHISPER_MODEL_MIN_BYTES` (50 MiB) by
    `statSync` size.
  - Any throw is `false`. Sync `fs` only; no network, no async.
- `WhisperRuntime.modelPresent(model)` is the same check against the
  instance's root (which is `whisperRuntimeRoot()`, the same
  `<userData>/whisper` directory `whisperModelsRoot()` returns).

## 3. Setup-time resolution in the service

`src/main/highlights/service.ts`:

- `transcriptionSetupState(): { envInstalled; model; modelPresent; hasToken }`
  — `runtime.isInstalled()`, `settings().whisperModel`,
  `runtime.modelPresent(model)`, and `readHfToken(configDir) !== ""`.
- `setupTranscription(onProgress?)` — `runtime.ensureInstalled(onProgress)`
  first (its own `WhisperInstallProgress` is mapped into the row's
  `{ phase, message }`), then, only when `runtime.modelPresent(model)` is
  false, one fetch. Returns `{ ok: true }` or
  `{ ok: false; code; message }` with the runtime's or the fetch's plain
  sentence. A second call with everything present does no network work
  (`ensureInstalled` returns early, the presence check skips the fetch).
  A concurrent second call is refused with "Transcription setup is already
  running."
- `transcriptionSetupProgress(): { running; message }` — the latest line, for
  the row's "Setting up…" text. The invoke cannot stream progress, so the
  renderer polls this while its setup call is in flight.
- Wiring: `src/main/ipc/highlights.ts` registers four channels
  (`app:highlights-transcription-state`, `-progress`, `-setup`, `-token`),
  `src/preload/index.ts` exposes them as
  `highlightsTranscriptionState/Progress/Setup/Token`, and
  `src/shared/api.ts` types them.
- `WHISPER_MODEL_MIN_BYTES` is exported so the tests and the check share one
  number.

### The fetch mode as built

**Python side** (`whisper_helper.py --fetch-model <small|base> [--download-root] [--parent-pid]`):
argparse `choices=MODELS`; prints `{"event":"progress","phase":"model"}`,
constructs `WhisperModel(name, device="cpu", compute_type="int8",
download_root=…, local_files_only=False)`, prints `{"event":"done"}`, returns
0. A failure prints `model fetch failed: <Type>: <reason>` to stderr and
returns 1 (so the process exits non-zero). `_watch_parent` now runs before
the fetch branch, so a download cannot outlive the app.

**TypeScript side** (`src/main/highlights/whisper-fetch.ts`):
- `fetchWhisperModel({ python, model, downloadRoot, token, onProgress, script?, spawnImpl?, timeoutMs? })`
- args come from `fetchModelArgs()`:
  `<script> --fetch-model <model> --download-root <root> --parent-pid <pid>`;
  the interpreter is the one `ensureInstalled` returned; the env is
  `fetchHelperEnv(token)`.
- stdout is parsed line by line: `progress` → the row's message, `done` set a
  flag. Success requires **exit 0 and the done line**; anything else is a
  failure.
- stderr keeps the last 4 KB; the failure sentence is
  `The transcription model could not be downloaded. Check the connection and
  try again. (<last line, path separators removed, 180 chars>)`.
- A 30-minute stall guard (`WHISPER_FETCH_TIMEOUT_MS`) kills the child and
  answers `… took too long. Check the connection and try again.`
- The stored token is stripped from the failure sentence
  (`[redacted]`) so it cannot reach the window inside an error line.
- The service seam is `HighlightsServiceOptions.fetchModel` (default
  `fetchWhisperModel`), so the service tests never spawn.

### Deviations from the brief, named

1. **`WhisperProvisioner` lost `ensureInstalled`.** The brief says "extend the
   WhisperProvisioner seam with `modelPresent`". Since the runner no longer
   provisions, keeping `ensureInstalled` in that interface would be a member
   the runner never calls — the brief's own "keep the seam honest". The seam
   is now `isInstalled()` + `modelPresent(model)`, and `WhisperRuntime` still
   has `ensureInstalled` for the service.
2. **The state and the fetch root are read through the runtime seam.**
   `transcriptionSetupState()` uses `runtime.modelPresent(...)` and the fetch
   uses `runtime.rootDir()`, not the free `whisperModelsRoot()` call. Both are
   the same `<userData>/whisper` directory in production; going through the
   runtime keeps one source of truth and lets tests point the whole feature at
   a temp root.
3. **`whisper_errors.py`'s download-class message changed too.** The brief
   names only `whisper-helper.ts` `FIXED`. But `publicMessage()` passes the
   Python-supplied message through, so changing the TS fallback alone would
   not have stopped a real job-time miss (`LocalEntryNotFoundError` is
   classified as a download) from saying "could not be downloaded. Check the
   connection". The helper's `ModelProblem` message is now "The transcription
   model could not be loaded from this computer." and
   `helper/whisper/tests/test_errors.py` pins it. The `download` flag and its
   stderr wording are unchanged.
4. **A progress read-through was added** (`transcriptionSetupProgress` plus one
   IPC channel). The brief's fixed `transcriptionSetupState()` shape has no
   progress field, and an `ipcRenderer.invoke` cannot stream; polling a tiny
   read is the smallest way to show "Setting up… (with the latest progress
   message)" without adding an `AppEvent` variant, a snapshot field, or an
   event channel.
5. **No MCP/desk (`assistant-desk.ts`) methods.** The brief's wiring clause is
   "through the desk layer the way other Highlights service methods are wired
   (assistant-desk.ts / ipc patterns …) so the renderer can call them". The
   renderer reaches Highlights only through the window IPC bridge, so the
   window channels are wired and no MCP tool was added: setup is a local,
   user-initiated action, and an MCP tool would carry its own gating,
   confirmation, and audit obligations that this batch does not ask for
   (and `highlights_setup` would be a live-class write with no confirmation
   sentence designed). Flagged rather than silently added.

## 4. Optional HF token

- `src/main/highlights/whisper-keys.ts`: `whisper-keys.json` in the service's
  config dir (the same `path.dirname(settings.file)` the Ask files use).
  Shape `{ v: 1, keys: { hf } }`, written with `writePrivateJson`
  (durable-write temp + fsync + rename, 0600, sealed when an OS key store is
  present) and read with `readJson` (which unseals). No `ensurePrivateDir`
  call: the durable writer creates and chmods the directory itself, which is
  how Ask's `writeKey` behaves.
- Added to `SECRET_FILE_NAMES` and to the config guard's `label()` so the
  file is treated as a credential everywhere those lists are consulted.
- `service.setHfToken(token)` trims, empty clears, and returns the state
  (`hasToken` only). `hasToken` is read from disk on every state call.
- The token's only use is `fetchModel({ token })` → `fetchHelperEnv` →
  `HF_TOKEN`. It is never logged, never written to a run directory, never put
  in `AppSettings`, and never returned: `TranscriptionSetupState` has no token
  field, and the fetch's failure sentence strips it.
- **No new `AppSettings` key was added**, so `src/main/ipc-args.ts`
  `asSettingsPatch` needed no change.

## 5. Job-time assertions in the runner

- `src/main/highlights/runner.ts`: `WhisperProvisioner` is
  `isInstalled()` + `modelPresent(model)`.
- The transcribe step's `ensureInstalled` block is gone. Inside the existing
  `if (this.runtime)` guard, in order:
  1. `!isInstalled()` →
     `The transcription environment is not installed. Open the Highlights
     settings and run transcription setup.`
  2. `!modelPresent(settings().whisperModel)` →
     `The transcription model is not downloaded. Open the Highlights settings
     and run transcription setup.`
  Both run before ffmpeg and before the helper. With no runtime wired the
  step behaves exactly as before.
- `noteProgress` (install progress on the step) is deleted with its import:
  nothing in the runner installs any more.
- `whisper-helper.ts` `FIXED.model` is now
  `The transcription model could not be loaded from this computer.`

## 6. Settings UI

`src/renderer/components/HighlightsView.tsx`, inside the existing
**Advanced — Transcription** disclosure, directly under the whisper model
picker:

- One status line: `Ready` when `envInstalled && modelPresent`, `Not set up`
  otherwise, `Setting up…` + the polled message while the invoke runs, and
  `Failed: <reason>` after a failure. A sentence under it explains that setup
  is what keeps a run offline.
- **Set up transcription** button (disabled while running, label flips to
  "Setting up…").
- Optional **Hugging Face token** password field, **Save token** and
  **Clear token** buttons, and a `Token saved.` / `Token cleared.` note. The
  field is cleared after every save; the stored value is never rendered back.
  Enter in the field saves.
- The whisper model `<select>` clears any failure (it belonged to the other
  model) and the effect re-reads the state when `highlights.whisperModel`
  changes; the button then resolves whichever model is selected at call time.
- All bridge calls are optional-chained like the view's existing
  `highlightsProposal?.()` call, so a partial test bridge does not break the
  page.
- No new CSS; it reuses `form-note`, `stacked-field`, `ghost`, `count`.

---

## Test additions (30 new vitest tests + 4 Python cases)

| File | Added |
|---|---|
| `tests/whisper-helper.test.ts` | `helperEnv()` has `HF_HUB_OFFLINE=1`; `fetchHelperEnv()` clears offline / adds only a stored token; the python suite now also runs `test_offline.py` (13 → 15 tests) |
| `helper/whisper/tests/test_offline.py` (new) | 4 cases driven against a stub `faster_whisper` on `PYTHONPATH` that records its constructor kwargs: transcribe passes `local_files_only=True` (+ device/compute/download_root), `--fetch-model` passes `local_files_only=False` and prints progress → done, a failed fetch exits non-zero with stderr and no done line, and a transcribe load failure's message says "loaded", never "download" |
| `tests/whisper-runtime.test.ts` | presence check: complete layout → true; missing `refs/main` → false; stub-size (2.6 MB) → false; no model dir → false; a revision that is a path → false; the POSIX symlink layout counts only inside the root; `WhisperRuntime.modelPresent` uses the same check (12 → 18) |
| `tests/highlights-job.test.ts` | environment missing → failed at transcribe with the environment sentence, no helper, no ffmpeg; model missing → same with the model sentence; the model asked about is the selected one; both present → the step proceeds (3 old provisioning tests replaced by 4) |
| `tests/highlights-transcription-setup.test.ts` (new) | state shape; no fetch when everything is present; fetch when absent (with the provisioned interpreter and the models root); the stored token reaches the fetch but never a returned object; a fetch failure's message surfaces; success-without-weights is a failure; an environment install failure surfaces; token store round-trip + 0600 + a fresh service reads it back; the progress lines carry no token; the four IPC channels reach the service and a non-string token clears (10) |
| `tests/whisper-fetch.test.ts` (new) | fetch args + env (no `HF_HUB_OFFLINE`, telemetry off, `HF_TOKEN` only when stored); anonymous when no token; exit 0 alone is not success and done + exit 1 is not either; failure sentence is path-free and names the last stderr line; the token is redacted from a failure sentence; the stall guard kills; a spawn that throws or returns null is a failure; `fetchModelArgs` (8) |
| `tests/highlights-screen.test.ts` | the row shows Not set up → click → Ready; a failed setup shows `Failed: <reason>`; the token field is a password, saves, clears, and never renders the value back (30 → 33) |
| `tests/window-ipc.test.ts` | the four new channels join the `highlights` area; the total moves 217 → 221 |
| `tests/highlights-run-index.test.ts` | the fake runtime gained `modelPresent()` (seam honesty) |

Not weakened to a source-text assertion: the Python behaviour is covered by
running the real script with a stub `faster_whisper` that records the kwargs
it received.

---

## Gates (run with `~/python3.12/bin` and `~/node-v22.14.0-darwin-arm64/bin`
first on `PATH`, on the final tree)

- `npm run typecheck` — clean (no output).
- `npm run typecheck:packages` — clean (no output).
- `npm run lint` (`oxlint --max-warnings 136`) — **0 errors, 134 warnings**,
  the same count as `main` (base 134; I first produced a 135th with a
  `set-state-in-effect` warning and removed it by moving that `setState` into
  the model picker's event handler).
- `npm test` — **3,143 passed / 1 failed of 3,144 tests, 292 of 293 files
  passed** (final run on this tree, 41s). The sole failure is
  `tests/widget-registry.test.ts > widget registries > checks, reviews, and
  confirms from the library in a browser` — the waived macOS timing flake
  listed under Standing rules in `collab/CONTEXT.md` ("checks, reviews, and
  confirms from the library in a browser" times out on macOS). Not caused by
  this batch: I ran that file in a pristine `main` @ `3c5c9cd` worktree on
  this machine and it fails there identically (1 failed / 14 passed), and it
  passed in an earlier full run on this branch.
  - The brief's named `character-voices` flake did **not** occur in any run
    here.
  - One earlier full run on the same tree (before the final two edits) showed
    a different sole failure: `tests/mcp-highlights-agent.test.ts > the app's
    own save un-parks > …` threw `ENOTEMPTY` from its `afterEach` temp-dir
    removal while the runtime logger was still writing — a cleanup race, no
    assertion. That file passes 63/63 in isolation on eight consecutive runs
    (five just now, three earlier); it is untouched by this batch. Recorded
    here so the next reader does not mistake it for a new break.
  - A mid-branch full run was fully green (293/293 files), and another mid-run
    flaked `tests/rvc-runtime.test.ts`'s download test (also a recorded load
    flake). This machine's full-suite runs are load-sensitive.

Targeted runs on the final tree: the eight touched/added suites
(`whisper-helper`, `whisper-runtime`, `highlights-job`,
`highlights-transcription-setup`, `whisper-fetch`, `highlights-screen`,
`window-ipc`, `highlights-run-index`) ran **134/134 passed**. The Python
suites (`test_protocol.py`, `test_errors.py`, `test_offline.py`) run from
`tests/whisper-helper.test.ts` and all exit 0.

## What is deliberately not done

- No `collab/HANDOFF.md` entry (the brief forbids it; the batch story lands
  there when the wave merges).
- No push, no PR, no tag.
- The WIP claim row stays in `collab/WIP.md` until the work lands, per that
  file's rules.
- The runner still has no auto-setup: a missing environment or model now fails
  the run with a sentence that points at the settings row, which is the batch's
  chosen behaviour (setup is a person's action, or the next batch's).
