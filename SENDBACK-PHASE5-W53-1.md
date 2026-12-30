# SENDBACK 1 — Phase 5 Wave 5.3 (stream-cleric, branch `wave/phase5-53-hosted-file-job`)

Coordinator audit of the W5.3 build. Most of the wave audited clean — the
client route shapes, entitlement derivation, prep pipeline, translation,
quiet-source handling, scan translation, and the reconcile skip are all
accepted as built; do not churn them. Three items need fixing:

## 1. `completeUpload` body does not match the shipped server (blocking)

The coordinator read the shipped control-plane handler
(`src/jobs/handler.ts`, `uploads/complete`): it reads exactly one field —

```ts
const sourceKey = stringField(body, 'sourceKey');
if (sourceKey === null) throw new JobsServiceError(400, 'invalid_request');
```

The client currently sends `{ key, objectKey }`, which the real server
rejects with 400 on every upload completion. Fix
`CantripClient.completeUpload` to POST `{ sourceKey }` (one call per
object, as now) and update `tests/cantrip-hosted-client.test.ts` to pin
that exact body. (The uploads request body `{}` is correct: the handler
reads `body.declarations`, which is optional and defaults empty for
file-only jobs — no change there.)

## 2. Confirm must not block until transcription finishes

`confirmHostedRun` currently resolves only after the job reaches
`awaiting_selection` and ingest completes, so the quote panel's Start
appears to hang through upload + transcription. Restructure:

- `confirmHostedRun(runId)` submits the job, arms the drive, and resolves
  once the job exists and the drive is running in the background
  (service-owned, not owned by the IPC call).
- The drive is the existing sequence — uploads (with retries + sidecar
  flags) → poll → candidates ingest — unchanged in behaviour.
- `reattachHostedRuns()` resumes through the same drive entry point.
- The quote panel closes on confirm resolution; the run card's hosted
  block remains the progress surface.
- Tests: the orchestrator suite must still prove the full leg end to end.
  Expose whatever completion handle the tests need (e.g. a drive promise
  the service tracks per run) and assert confirm resolves before the
  drive finishes while the drive still lands the artifacts.

## 3. A server-`completed` job is not a local success (yet)

When the drive observes the job already `completed` (possible when picks
were submitted through another door), the current code lands a local-style
success report even though no reel has been downloaded — Wave 5.4 owns
result download. Change: do not write a success report and do not advance
the manifest past the shortlist step; land the hosted stage as completed
with a detail along the lines of "Finished on Cantrip — the reel download
is the next step." The run must not present as a finished local render.

## Gates

Same as the wave brief: build, typecheck, typecheck:packages, lint
(136 ratchet), full `npm test` — report counts exactly as they come out
(the two known macOS flakes, rvc-runtime and widget-registry, are waived;
say if anything else fails).

## Working rules

- Commit on the same branch `wave/phase5-53-hosted-file-job`. Do NOT push,
  do NOT open a PR.
- Append a "Sendback 1" section to `RUN-REPORT-PHASE5-W53.md` covering the
  three fixes and the gate results.
