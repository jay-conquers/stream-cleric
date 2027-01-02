# Brief — Highlights follow-on wave: #438 auto-prepare, #439 interrupted-run resume, #441 pending-reel lifecycle, #442 sentence-boundary snap

Repo: jay-conquers/stream-cleric. Branch: `feat/highlights-followon` from
latest main (HL1–HL4 merged). Four small, already-scoped issues in one
wave. Read the four issue bodies first (#438, #439, #441, #442) — they
are normative — plus `collab/README.md`, `collab/CONTEXT.md`, newest
`collab/HANDOFF.md`, `collab/WIP.md` (do NOT edit `collab/`).

## #439 — interrupted runs resume from their last completed step

As built: the startup reconcile marks a crashed run `interrupted` with a
report naming the step it died in (`failedStep`), but the in-flight step
keeps status `running`, and `HighlightsRunner.retryStep` only resumes
when a step has status `failed` — so interrupted runs cannot resume, and
HL3's Retry button (shown for report status `failed`) never offers it.

- Make resume work for interrupted runs: when no step is marked `failed`
  but the report names a `failedStep`, treat that step as the resume
  point (reset it to `pending`, clear the report, re-execute; completed
  steps are skipped as today). Keep the failed-run path byte-for-byte in
  behavior.
- The Highlights run card offers Retry for `interrupted` runs as well as
  `failed` ones.
- Tests: a crash-shaped manifest (step `running`, stale heartbeat, then
  reconciled to `interrupted`) resumes at the named step with earlier
  steps NOT re-executed (fake step seams, in the style of the existing
  job tests); the IPC path already exists (`app:highlights-retry`) —
  extend its coverage to the interrupted case.

## #441 — pending-reel lifecycle: discard + prep-WAV reclaim

- **Discard**: job-store method to remove a run's directory + manifest;
  service + IPC channel in the established style (`app:highlights-discard`
  or the naming the codebase would choose — stay consistent); a Discard
  affordance on the run card with a plain confirmation. Discarding a
  non-terminal (running) run refuses with a clear message (cancel first).
  Tests: discard removes the directory and the run from the list;
  discarding a running run refuses; discarding an unknown run errors
  cleanly.
- **WAV reclaim**: when a run reaches a terminal report (success /
  partial / failed / cancelled / interrupted-at-reconcile), remove the
  run dir's `audio.wav`. The scan step must then re-derive the WAV from
  the source (the same transcription-prep decode) when it is missing —
  a scan retry after reclaim still produces loudness windows. Tests:
  terminal run's directory has no `audio.wav`; scan with a missing WAV
  re-derives and returns peaks; reconcile-interrupted also reclaims.

## #438 — auto-prepare on stream end (Jay's ruling, Dec 22)

- Settings (additive, in `src/shared/highlights.ts` patterns): an
  auto-prepare flag, default **false**, plus two "offer seen" booleans,
  default false. All merge-safe for existing settings files.
- Trigger: in the stage wiring where the recorder's stop is observed
  (`onRecordStopped` in `src/main/stages/chat.ts`), when the flag is on
  and the output path is known, start a normal highlights run on that
  recording through the existing service. Guard against double-enqueue:
  if a non-terminal run already exists for that source path, skip and
  log. When the path is null, do nothing and log. Render/approval never
  auto-run (they can't — a run only preps through the shortlist).
- Offers — a one-line banner on the Highlights screen, with Enable and
  Dismiss, each shown at most once ever:
  (a) on the first open of the Highlights screen while the flag is off;
  (b) after the user's first manual reel build reaches the rendered
  state while the flag is still off.
  Either action (enable/dismiss) marks the corresponding seen flag.
  Enabling from an offer sets the auto-prepare flag through the normal
  settings patch path.
- Tests: trigger fires only when enabled + path known; duplicate stop
  does not double-enqueue; offers render exactly under their conditions
  and never after being seen; settings defaults/merge keep the flag off
  for existing files.

## #442 — clips must not cut mid-sentence (Jay, Dec 22)

- One pure, shared snap function: given a proposed `{startSec, endSec}`,
  the run's transcript (segments + word timestamps from
  `transcript.json`) and silence spans (from `scan.json`), return the
  snapped range:
  - IN point moves back to the start of the sentence containing it;
    OUT point extends/trims to the end of the sentence in progress.
  - Sentence boundaries: whisper segment boundaries first; inside a
    long segment, word timestamps + terminal punctuation (. ! ?).
  - The snap is bounded by a named constant (3–5 s — pick and record
    it); past the bound, fall back to the nearest silence-span edge
    inside the bound; if none, keep the proposed point.
  - After snapping, pad both ends by a named constant in the 0.2–0.4 s
    range, clamped to [0, recording duration].
  - Re-apply the 10–90 s clip bounds (the shortlist module's constants)
    after snapping: past max → trim OUT back to the latest sentence end
    inside the limit (hard clamp only if no boundary exists inside it);
    below min → extend at a boundary where possible.
- Enforcement at RENDER time in exactly one place where picks become
  render inputs, so HL4's preview cuts and the final reel all
  consume snapped ranges regardless of who proposed the timestamps.
  Find HL4's seam for that (its render-input mapping) and put the snap
  there; do not scatter copies.
- Tests (Jay's acceptance shape): a fixture with known sentence
  boundaries and deliberately mid-sentence proposed windows, asserting
  the ranges the render consumes land on boundaries; plus the fallback,
  pad/clamp, and max-re-trim cases from the issue.

## Pool removal + reel fidelity (Jay's scope ruling, Dec 22 — do FIRST in this wave)

HL4 shipped a StartingSoon **pool-clip** output (800×450/60 fps render
profile + `poolExportFolder` export + UI). That spec is Jay's personal
OBS channel workflow, NOT a product feature — it comes out entirely,
in this wave, before any release:

- Remove the pool render profile (`poolArgs` + POOL_* constants), the
  pool render loop, the pool export copy, the `poolExportFolder`
  setting (and its golden-fixture ripple), the pool section/outputs in
  the review UI and review view, the `pool/` entry in the media-read
  whitelist, pool artifacts in the delivery report, and their tests.
- The product output set after this wave is exactly: **the per-pick
  clips at source resolution** (the preview/intermediate cuts) **+ the
  assembled reel**. No replacement output, no Shorts/vertical anything,
  no UI hinting at either.

**Reel fidelity fix (same ruling):** the reel path must preserve the
source recording's resolution and framerate — no downscale. HL4's
intermediate args cap dimensions at 1920×1080 (`min(1920,iw)` /
`min(1080,ih)`), which downscales any >1080p source; remove the cap.
The only permitted dimension change is rounding to even width/height
(H.264/yuv420p requires it — at most 1 px). Framerate is already
untouched; keep it that way. The loudnorm/concat passes are stream
copy for video and stay so. Add/adjust a test asserting the
intermediate args contain no scaling cap (and no fps conversion).

## Rider (small, droppable): no-recording guidance copy (#443 interim)

Until Twitch clip-pull (#443) exists, the Highlights screen's
no-recordings state should guide the user to enable recording in OBS —
one or two plain lines in the existing empty state (e.g. that Stream
Cleric builds reels from local recordings, and where recording is
enabled in OBS settings). Copy only: no control may promise or hint at
Twitch pull. If this wave runs long, drop this rider first and say so
in the report.

## Must NOT

- No behavior changes beyond the above. No new npm dependencies. No
  edits to `collab/`. Do not push, do not open a PR.

## Gates (run all, report exact results)

`npm run typecheck`, `npm run typecheck:packages`, `npm run lint`
(0 errors; no warnings above the 135 baseline), `npm test` (full suite;
`widget-registry` is a known macOS flake).

## Builder instructions

- Commit WIP locally at milestones (one commit per issue is cleanest);
  do not push, do not open a PR, do not edit `collab/`.
- Write `RUN-REPORT.md` in the checkout root: files changed per issue,
  gate results, and every departure (reported, never silent).
