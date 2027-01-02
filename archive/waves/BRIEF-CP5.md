# BRIEF — #443 CP-5: the clips step (create → confirm → download → transcribe)

You are building batch CP-5 of the approved #443 clip-pull design (design v2,
§6.2–§6.4, §7) in the Stream Cleric repo. CP-1…CP-4 are merged: the Helix
clips methods exist, sessions archive and bind, manifests are v2, and a bound
session starts a draft run whose prep completes signals-only with the `clips`
step left pending. This batch gives the clips step its work: when a clip run
enters review, its picks' media is created on Twitch, confirmed, downloaded,
and transcribed. **An independent Ember audit of the provider/token diff
follows this build** — write the token-handling code like it will be read by
a security reviewer, because it will. Where this brief and your instincts
differ, the brief wins.

## Design facts you build on

- CP-1 Helix methods (broadcaster session): `createClipFromVod({ broadcasterId,
  editorId, vodId, vodOffsetSec, title, durationSec })` → `{ id, editUrl }`;
  `getClipsById(ids)` (chunks at 100; `state` may be non-ready);
  `getClipDownloads(clipIds)` (chunks at 10; URLs nullable; ids may be
  silently omitted). The endpoint is POST /helix/videos/clips; `vod_offset`
  is the clip's END; clips are public, permanent, and cannot be deleted via
  the API.
- Verified Helix behavior: after create returns, the clip processes
  asynchronously (seconds to ~a minute; failures never leave "processing").
  A clip with no downloadable asset yet returns a null URL or is omitted.
  Downloads are landscape-only for VOD-sourced clips in practice; portrait
  is live/vertical-sourced — assert landscape anyway (below).
- The CP-4 signals-only prep leaves a twitch-vod run in a reviewable draft
  state with candidates/picks and `noTranscript: true`.
- The report-gated machinery today: prep is the only long phase the runner
  heartbeats through; `startReview` does its work inside the review call
  with no heartbeat, no progress, no cancellation, and the service's
  active-run counting (which the #640 close-guard relies on) does not see a
  run sitting in review entry.

## 1. The machinery amendment (design §6.2 — do this first)

The clips phase runs as the first phase of `startReview`, synchronous under
the existing review lock, BEFORE transcription. Amend the machinery so the
phase is a first-class long-running step:

- The job store gains a long-running step runner for the clips phase:
  heartbeat + manifest persistence while the phase runs (follow the prep
  path's existing patterns — reuse, don't reinvent).
- The runner's active-step bookkeeping learns the clips phase: the run
  shows progress, and cancellation during the phase works the way prep
  cancellation works.
- The service's active-run counting includes a run in its clips phase, so
  the close-guard treats it as an active job.
- **Pin it with the design's acceptance test**: a clips phase stretched past
  one heartbeat interval (fake provider with a long delay, or fake timers —
  follow the existing test patterns) still shows the run active,
  cancellable, and counted active by the same read the close-guard uses.

File runs are untouched by the amendment: `startReview` for a file run
behaves exactly as today.

## 2. Preconditions (before ANY clip is created)

For a twitch-vod run entering review:

- Resolve the token user from the broadcaster Helix session (the same
  provider read CP-4 uses for the broadcaster id) and compare it to the
  manifest source's `broadcasterId`. Mismatch → refuse before any create,
  with a message naming that the signed-in Twitch account is not this
  channel. No provider / not signed in → refuse plainly, also before any
  create.
- The clips calls run through a clips provider surface on the service
  (extend the CP-2/CP-4 videos provider or add a sibling — follow the
  existing seam's shape) wired in `runtime.ts` to the broadcaster Helix
  session. `editorId` on create is the token user.

## 3. Segmentation (design §6.3 — table-driven tests)

From the run's current picks (each 10–90s on the VOD timeline):

- Fetch span per pick: `[max(0, start − 5), min(vodDurationSec, end + 5)]`
  (PAD = 5s each side).
- Merge overlapping/adjacent padded spans; tile each merged span into tiles
  of at most **58s of unique coverage** with **2s of overlap** between
  adjacent tiles.
- One clip per tile: `vod_offset` (integer seconds) = tile end + 5 (the
  pad); `duration` = min(60, tile length + 10). By construction every pick
  is fully covered by the union of its tiles' clips — slop lands only in
  the pads at span extremes, never inside a pick. (State this invariant in
  a comment and pin the geometry with table-driven tests: single short
  pick, pick at VOD start/end, two picks merging, a long pick tiling.)
- Clip title (Jay's ruling): `<name> highlight · <date> · <range>` where
  `<name>` is the VOD's title when known (see §6 below), `<date>` is the
  VOD creation date as `YYYY-MM-DD`, and `<range>` is the tile's padded
  fetch range as `MM:SS–MM:SS` on the VOD timeline.

## 4. The segment state machine (design §6.3)

- A durable segment map at `<runDir>/clips.json`, written through the
  existing private/durable JSON pattern after EVERY transition:
  `{ version: 1, segments: { [segmentId]: { clipId?, state, localFile?,
  durationSec?, reason? } } }`. Segment ids are deterministic from the
  tile geometry (same picks → same ids across resumes).
- Per segment: **create** (skip if the map already has a clip id — NEVER
  re-create a segment that has one; a create that fails BEFORE an id
  exists may be retried on a later ensure) → record the id immediately →
  **confirm**: poll `getClipsById` (batched across segments, ≤100/call)
  until the state leaves processing or the budget expires —
  `CLIPS_CONFIRM_BUDGET_MS` = 120_000 as a named constant in one place
  (spike-provisional) → expired = segment failed, reason "clip still
  processing" → **download**: poll `getClipDownloads` (batched ≤10/call);
  a null/absent URL means not-ready, never an error; on a URL, download
  via the injected fetch (https only; follow redirects) to the segment's
  file in the run dir, then ffprobe the file: duration within
  max(2s, 10%) of expected → **ready**; a portrait frame → segment failed,
  reason naming that portrait clips are not supported yet. The download
  window is `CLIPS_DOWNLOAD_WINDOW_MS` = 180_000 from the segment's first
  download request (named constant, same place); past it the segment is
  failed-for-this-run with the reason named. A failed segment keeps its
  clip id and state — a later ensure resumes it, never re-creates it.
- After all segments resolve: each unique tile is on disk exactly once.
  Transcribe the downloaded media PER PICK through the existing
  transcription machinery (the per-pick media is the tile files covering
  the pick; concatenate per-pick transcripts in tile order) into the
  transcript artifact the render step consumes, and set
  `noTranscript: false` on the manifest. A transcription failure for clip
  media degrades the way the existing machinery degrades (the run keeps
  `noTranscript: true` and the reason is in the report) — it does not fail
  the clips step's ready media.
- Muted segments: by the time the run is in review, every pick overlapping
  a muted segment from the manifest source carries the muted flag in the
  persisted review data (candidates/selection artifact the review reads).
  Pin with a test.
- **Partial failure is a state, not an exception**: segments that failed
  leave their picks not-ready; `startReview` still returns the run in
  review with per-pick readiness visible in the persisted review data.

## 5. Approve gate + re-ensure (design §6.3, §6.4)

- The approve/render path refuses while any selected pick lacks ready
  media, naming the picks/state (follow the existing refusal conventions).
  File runs are unaffected.
- Re-ensure: `startReview` ensures clips for the CURRENT picks
  incrementally (picks changed since the last ensure get their segments;
  ready segments are untouched). `renderFinal` re-ensures before rendering
  (a pick changed after review started still gets its media — subject to
  the CP-4 post-approval gate, which already refuses changes after
  approval). In this batch render-from-clip-media itself is NOT built
  (CP-6): `renderFinal` for a twitch-vod run re-ensures, then may refuse
  with the existing not-implemented-for-this-source behavior if that is
  what the code does today — do not fake a render. Say in your report
  exactly what a twitch-vod `renderFinal` does after this batch.

## 6. VOD title on the binding (small addition)

The bound binding snapshot gains the VOD's `title` (persisted; the store's
parser tolerates rows without it, defaulting to null/absent) so §3's clip
titles and CP-6's picker have a human name. When absent, titles fall back
to the run's derived source name. The matcher fills it from the same
`ArchivedVideo` row it already reads.

## Tests (all must pass; the coordinator red-checks a sample on base)

Use a fake clips provider + fake fetch + the existing media fakes — no
network, no real Twitch. Cover: segmentation geometry (table-driven);
the state machine (create→confirm→download→ready; still-processing
timeout; null-URL retries inside the window; window expiry; portrait
failure; duration-mismatch failure); the segment map (crash-resume
mid-step from a pre-written map; a segment with an id is NEVER re-created
— assert the fake provider's create count); the token-user refusal (no
create call made); the machinery acceptance test (§1); partial failure →
review with readiness + approve refused; re-ensure after a pick change
creates only the new segments; muted-flag on an overlapping pick;
transcription landing clears `noTranscript`. File-run suites unchanged
and green.

## Out of scope (later batches — do not build)

Render from clip media, the per-pick review UI, the picker/session UI
(CP-6); binding-resolution UI for ambiguous sessions (CP-6); any settings
surface (sanitizer allowlist untouched).

## House rules

- Repo collab rules: read `docs/collab/WIP.md`, claim the #443 CP-5 row
  BEFORE editing (commit the claim on this branch first), follow
  `docs/collab/AGENT-NOTES.md` (never hand-edit `package.json` /
  `package-lock.json`; tests use the Python helpers under `tests/`).
- No token, auth header, or signed download URL is ever logged or written
  outside the segment media files themselves. Download URLs are used
  once, in-memory, and never persisted into `clips.json` or the manifest.
- Gates before you finish: `npm run typecheck`, `npm run typecheck:packages`,
  `npm run lint` (0 errors), full `npm test` — report exact counts. The
  suite stood at 3,554 tests on main; the two standing waived flakes may
  appear (widget-registry browser timeout, rvc-runtime download-progress
  timeout) — name any failure you see, waived or not.
- Commit in logical steps on this branch (`clip-pull/cp-5`). Do NOT push
  and do NOT open a PR — the coordinator audits, pushes, and opens it.
- Write `RUN-REPORT-CP5.md` in the repo root and commit it last: files
  changed, design decisions you had to make (name them as disclosures —
  especially the step-runner shape, where readiness lives in the review
  data, and what twitch-vod `renderFinal` does), exact gate counts.
