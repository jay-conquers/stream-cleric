# RUN REPORT — HF-4 signals-only degradation (#655, batch 4 of 4)

Branch: `fix/hf4-signals-only`, created from `main` @ `60c8ed8`.
Session: `ses_d54e4b5a3ffeHYDNOmNKVV2ixD` (Flash, `ollama-cloud/deepseek-v4.1-flash`).
No push, no PR, no `collab/HANDOFF.md` edit.

## Classification as built

- `StepError` now carries an optional `code?: WhisperCode`. The code is set where
  the failure is created and is never derived from message text.
- The transcribe step carries the helper's typed failure code from
  `WhisperFailure` (`transcribed.code`) into `StepError`.
- HF-1's setup assertions now carry the same codes: environment not installed
  → `"env"`, selected model not downloaded → `"model"`.
- The degrade set is exactly `stalled`, `model`, and `env`
  (`TRANSCRIPTION_UNAVAILABLE_CODES` in `src/main/highlights/runner.ts`).
  `audio`, `unsafe`, `internal`, and `protocol` never degrade; `busy` is not a
  degrade case either (it is transient, not a statement that transcription is
  unavailable or that the recording is broken).

## Degrade branch — observable marks

When the transcribe step fails with an unavailable code **and** the existing
`readSignals` logic finds a signals file that parses and overlaps the recording
(using `sourceStartMs` and the source step's `probe.json` duration):

- the transcribe step ends `done` with
  `detail: "Skipped: transcription unavailable — signals only."` and the run log
  line is `highlights step done: transcribe: Skipped: transcription unavailable — signals only.`;
- `transcript.json` is written as `{ "segments": [], "noTranscript": true }`;
- the manifest gains `noTranscript: true` (`JobManifest.noTranscript`,
  preserved by `parseManifest` and surfaced by `viewFromManifest`);
- `candidates.json` carries `noTranscript: true` beside `candidates`;
- the success summary is
  `The run finished without a transcript (transcription was unavailable), so candidates were built from activity signals alone.`
  The quiet-run summary stays unchanged when there are also no candidates.
- If no usable signals exist, the original transcribe failure stands exactly as
  before.
- A degraded run's transcribe step is `done`, so `retryStep` does not re-attempt
  transcription for that run. A code comment at the branch states this; fixing
  setup and starting a fresh run is the user's path back to transcription.

The run view renders a visible badge on the run, and the review header carries
the same mark, wording: **“No transcript — built from activity signals”**.

## Downstream verification

- `buildShortlist` with an empty transcript: already covered by the existing
  empty-input test; added a signals-only test proving candidates still seed from
  activity signals with `transcript: []`.
- `snapPicksForRender` with no segments: added an explicit empty-transcript test.
  It falls back to the padded/unsnapped ranges and never throws.
- Runner review path over an empty transcript: added a test that runs a real
  `startReview` over `{ "segments": [] }` with a saved pick; the review step ends
  `done` and preview ffmpeg calls are made.
- Review/proposal flow reading an empty `transcript.json`: `service.readTranscript`
  returns `[]` for an empty segment list, and selection/titling prompts consume
  that list normally. Existing proposal-contention and selection IPC suites pass.
- Flag survival: the manifest field round-trips through `parseManifest`, every
  write that spreads the manifest, and `viewFromManifest`; it is not dropped by
  heartbeat/progress writes, retries, or the final report write.

## Test additions

11 new tests:

- `tests/highlights-job.test.ts` (7):
  - stalled helper + usable signals → success; manifest/view/step/candidates/
    transcript/summary all carry the signals-only shape;
  - environment assertion failure + usable signals → same degrade branch
    (proves the `"env"` carriage);
  - stalled with no signals file → original failure;
  - stalled with non-overlapping signals → original failure;
  - `audio` failure with signals present → original failure, no flag;
  - retry of a degraded run does not re-run transcription;
  - review over an empty transcript renders previews without throwing.
- `tests/highlights-snap.test.ts` (1): picks over an empty transcript produce
  unsnapped padded ranges.
- `tests/highlights-shortlist.test.ts` (1): candidates are built from activity
  signals with an empty transcript.
- `tests/highlights-screen.test.ts` (2): visible no-transcript badge on the run
  and in the review header.

## Gates (final tree, `~/node-v22.14.0-darwin-arm64/bin` and `~/python3.12/bin` first on PATH)

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — **0 errors, 134 warnings** (base measured on `main` @ `60c8ed8`:
  **0 errors, 134 warnings**; no new warnings).
- `npm test` — **3,178 passed / 3,179 total**; **294 passed files / 295 total**.
  Sole failure: `tests/widget-registry.test.ts > widget registries > checks,
  reviews, and confirms from the library in a browser` — the standing waived
  browser-timeout flake (30,000 ms). No other test or file failed.

## Deviations from the brief

None. Implementation notes, not deviations:

- The run badge is driven by `HighlightsRunView.noTranscript`; the review header
  receives the same flag from the selected run rather than adding a separate
  field to `HighlightsReviewView`.
- `candidates.json` writes its `noTranscript` mark from the manifest flag, which
  is the same fact the transcript file records.
- `collab/HANDOFF.md` was deliberately not edited, per the run instruction.
