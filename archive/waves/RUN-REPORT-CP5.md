# RUN REPORT — #443 CP-5: the clips step (create → confirm → download → transcribe)

Branch: `clip-pull/cp-5`. Not pushed, no PR.

## Result

A twitch-vod run entering review now runs a first-class clips phase under the
existing review lock, before previews: its picks' media is created on Twitch,
confirmed, downloaded, ffprobe-verified, and transcribed into the transcript
artifact the render step consumes. The phase is a long-running step with
heartbeat, progress, cancellation, and close-guard visibility, pinned by the
design's acceptance test. Partial failure is a persisted state, not an
exception; the approve gate refuses while any selected pick lacks ready media.
The bound session snapshot gains the VOD's title for clip titles and CP-6's
picker. File runs are untouched. Render-from-clip-media is NOT built (CP-6).

## Files changed

Source (11):

- `src/main/highlights/clips.ts` (new) — the pure segmentation geometry
  (`planTiles`, `clipTitle`, `formatClipClock`, `formatYmd`,
  `durationWithinTolerance`, `clipPickStates`), the durable `clips.json` map
  (`readSegmentMap`/`writeSegmentMap`), the `ClipsProvider` surface, the
  token-user resolution (`resolveClipEditor`), and the https-only
  `downloadClipUrl` helper. The named budgets live here in one place
  (`CLIPS_CONFIRM_BUDGET_MS`, `CLIPS_DOWNLOAD_WINDOW_MS`, `CLIPS_POLL_INTERVAL_MS`).
- `src/main/highlights/runner.ts` — `clips`/`fetchImpl`/`delayMs` deps; the
  `clips` step (`performClipsStep` + the create/confirm/download state machine
  + per-tile transcription); `startReview` runs `["clips","review"]` and
  `renderFinal` runs `["clips","render"]` for a twitch-vod source; the
  heartbeat and progress now refresh for any run with a running step
  (`isHeartbeatLive`), and `cancel` finishes a run that still has a running
  step rather than assuming a report means finished.
- `src/main/highlights/service.ts` — `clips` option wired into the runner;
  `startReview` precondition (token user vs broadcaster) before any create;
  `assertClipsReady` approve gate; `clipMediaState`/`persistClipMedia`
  (readiness + muted persisted into `review.json`); `startClipSession` carries
  the binding title.
- `src/main/highlights/job-state.ts` — `readActiveJob` counts a run in its
  clips phase as active (the same read the close-guard uses).
- `src/main/highlights/job-store.ts` — parses the optional `title` on a
  twitch-vod source.
- `src/main/highlights/sessions.ts` — the bound binding gains the VOD `title`;
  the matcher fills it; `storedBinding` tolerates rows without it.
- `src/main/highlights/source.ts` — `sourceTitleOf` (title falling back to the
  VOD id).
- `src/main/runtime.ts` — wires the `clips` provider to the broadcaster Helix
  session (`tokenUserId` from the auth state, the three clip methods from
  `helix`).
- `src/main/twitch/helix.ts` — `HelixClip` gains a `state` field (parsed from
  Twitch's `state`), which the confirm phase reads.
- `src/shared/highlights.ts` — `JobSource` twitch-vod variant gains optional
  `title`.
- `src/shared/highlights-review.ts` — `HighlightsReview` gains an optional
  `clips` section (`ClipPickState` per pick: `startSec`, `endSec`, `ready`,
  `muted`), parsed additively.

Tests (3 new + 3 changed):

- `tests/highlights-clips-geometry.test.ts` (new, 13 tests) — table-driven
  segmentation: single short pick, VOD start/end, two picks merging, a long
  pick tiling, the duration cap, the coverage invariant, deterministic ids,
  title/date/range formatting, duration tolerance, and `clipPickStates`.
- `tests/highlights-clips.test.ts` (new, 15 tests) — the state machine
  (create→confirm→download→ready; still-processing timeout; null-URL retries;
  window expiry; portrait failure; duration mismatch; crash-resume from a
  pre-written map with a create-count of 0), the machinery acceptance test
  (clips phase counted active + cancellable + heartbeat refresh), the token-user
  refusal (no create call), the no-provider refusal, readiness persistence +
  approve refusal, approve-when-ready, re-ensure-after-pick-change, and the
  muted flag.
- `tests/highlights-sessions.test.ts` — bound title carried and omitted when
  absent; the store tolerates a bound row without a title (2 new tests).
- `tests/highlights-clip-session.test.ts` — the manifest source assertion gains
  the `title`.
- `tests/helix.test.ts` — the `HelixClip` field assertions gain `state`.

## Disclosures (design decisions)

1. **The step-runner shape.** The clips phase is a first-class `clips` step run
   by the existing post-report machinery (`executePostStep`), with
   `startReview`/`renderFinal` running a two-step sequence (`clips` then
   `review`/`render`) under one controller for a twitch-vod source. Because
   the phase runs after prep has already written the run's report, I relaxed
   two report-gated guards rather than invent a parallel runner: `armHeartbeat`
   now refreshes the heartbeat for any run with a `running` step (not only a
   report-less run), and `noteProgress` no longer bails on a present report.
   `cancel` now finishes a run that still has a running step (a report alone no
   longer means "finished"), and `executePostStep`'s abort path lands the same
   `cancelled` record, so cancel and the in-flight step's abort are idempotent —
   the same shape prep cancellation already has.

2. **Where readiness and the muted flag live.** Per-pick readiness and the
   muted flag are persisted in `review.json` under an additive `clips` field
   (`{ picks: [{ startSec, endSec, ready, muted }] }`), written when a
   twitch-vod run enters review. The approve gate does NOT trust that persisted
   value: it re-derives readiness live from the current picks + segment map
   (`clipPickStates`), so a pick changed while the review is still `in-review`
   is caught at approve and the user is told to review again. This is the
   interpretation I chose for §5's "approve refuses while any selected pick
   lacks ready media": readiness is a property of the current selection, not a
   stale snapshot. `renderFinal` still re-ensures before rendering as a
   defensive, idempotent second line.

3. **What a twitch-vod `renderFinal` does after this batch.** It re-ensures the
   clips (the `clips` step runs first, incrementally — ready segments are
   untouched, a changed pick's new segments get created), then runs the
   existing `render` step, which for a twitch-vod source has no local media
   path and so fails with the existing "A clip could not be cut for the reel."
   (ffmpeg on an empty source). The run stays `approved`; nothing fakes a
   render. Render-from-clip-media is CP-6.

4. **`HelixClip.state`.** The confirm phase needs Twitch's clip `state` to know
   when a clip leaves processing, but CP-1's `HelixClip` dropped it. I added a
   nullable `state` field parsed from the wire. Confirm treats `state ===
   "ready"` as "left processing"; any other state (or a clip Twitch omits) is
   "still processing".

5. **Transcription is per unique tile, not literally per pick.** Adjacent picks
   in a merged span share tiles, so I transcribe each unique ready tile once,
   map its segments onto the VOD timeline (`vodOffsetSec − ffprobe duration` as
   the clip's zero), and write the flat `transcript.json` the render step
   consumes. This satisfies "concatenate per-pick transcripts in tile order"
   without re-transcribing shared media.

6. **A twitch-vod `review` step (previews) fails this batch.** Previews are cut
   from local media; a clip run has none yet (render-from-clip-media is CP-6),
   so the review step fails after the clips step succeeds. The clips step's
   outcome is independent and correct.

7. **Resume of failed segments.** A failed segment with a clip id but no local
   file (confirm timeout, download window expiry, download network failure) is
   resumed on a later ensure — confirm is idempotent, so it re-confirms (an
   already-ready clip confirms instantly) and re-downloads under a fresh
   window. A failed segment WITH a local file (portrait, duration mismatch) is
   left failed: those failures are properties of the clip itself, so
   re-processing would just re-fail.

8. **The download window is per ensure-run.** `CLIPS_DOWNLOAD_WINDOW_MS` is
   measured from a segment's first download request within one ensure pass and
   is not persisted, so a later ensure starts a fresh window.

## Gates

- `npm run typecheck` — clean (0 errors).
- `npm run typecheck:packages` — clean (0 errors).
- `npm run lint` — 0 errors, 133 warnings (≤ 136 ratchet).
- `npm test` — **3,584 total** (317 files). Baseline was 3,554; the 30 new tests
  are the geometry, state-machine, machinery, service-surface, and title-binding
  suites above. Runs land at 3,583/3,584 with the sole failure the standing
  waived `widget-registry` browser timeout ("checks, reviews, and confirms from
  the library in a browser", 30 000 ms); one run was fully green at 3,584/3,584.

## Test coverage added (30 tests)

- Geometry (table-driven): single short pick (one clip `[0,40]`), pick at VOD
  start/end, two picks merging into one clip covering both, a long pick tiling
  into two overlapping clips (2s tile overlap, 60s duration cap), the coverage
  invariant for a mixed set, deterministic segment ids, title/date/range
  formatting, the `max(2s, 10%)` duration tolerance, and `clipPickStates`.
- State machine: the full happy path (create→confirm→download→ready, title per
  Jay's ruling, transcript offset, `noTranscript` cleared); confirm budget
  expiry ("still processing", created exactly once); null-URL retries inside
  the window; download-window expiry; portrait failure; duration-mismatch
  failure; crash-resume from a pre-written map with a create-count of 0.
- Machinery: the clips phase counted active by the close-guard's read and
  cancellable; the heartbeat refreshes during the phase despite the report.
- Service surface: token-user refusal with no create call; no-provider refusal;
  readiness persisted and approve refused while not ready; approve-when-ready;
  re-ensure-after-pick-change creates only the new segment; muted flag on an
  overlapping pick.
- VOD title: bound match carries the title, omitted when the VOD has none, and
  the store tolerates a bound row without one.

---

## SB1 — Ember audit fix round (send-back)

The independent Ember audit (`AUDIT-CP5.md`) returned FAIL with 2 Major and 4
Minor findings plus 2 nits. Every finding is fixed below, each with a test that
fails without its fix.

### Per-finding disposition

1. **Major 1 — download redirects followed unrestricted (clips.ts).** FIXED.
   `downloadClipUrl` now fetches with `redirect: "manual"` and follows hops
   itself, capped at `MAX_DOWNLOAD_REDIRECTS` (5). Each hop's `Location` must be
   an absolute https URL whose host is not loopback, link-local, or a private IP
   literal (`localhost`, `127/8`, `::1`, `10/8`, `172.16/12`, `192.168/16`,
   `169.254/16`, `fe80::/10`); a failing hop refuses with a named reason.
   Tests: an https-hop chain succeeds; hops to http, `127.0.0.1`, and
   `192.168.1.5` each refuse; too many hops refuses.

2. **Major 2 — concurrent re-ensure duplicates creates (runner.ts).** FIXED.
   Chose **join** over refuse: `startReview`/`renderFinal` now funnel through a
   new `runPostSequence`, which returns the in-flight sequence's promise when one
   already exists for the run (an `inFlight` map beside the existing
   `controllers` map), so a second overlapping invoke resolves with the first's
   outcome instead of starting a second clips phase. Test: two concurrent
   `renderFinal` calls → `createCount === 1` and one id per segment.

3. **Minor 3 — poll errors fail the whole step (runner.ts).** FIXED.
   `getClipsById`/`getClipDownloads` are now guarded: a thrown provider error
   marks the affected segments `failed` with a reason naming the failure class
   ("The clip could not be confirmed — Twitch returned an error." / "The clip
   could not be downloaded — Twitch returned an error."), and the clips step
   ends `done` with the partial state recorded. Tests for both polls.

4. **Minor 4 — unbounded, unabortable transfer (clips.ts/runner.ts).** FIXED.
   `downloadClipUrl` takes the step's abort signal and the segment's window
   deadline (plus the runner's clock, so tests share it); the read loop checks
   both between chunks and aborts the transfer — deleting the partial — when
   either fires. A segment can only be marked ready by a transfer that completed
   inside its window while unaborted. Tests: a slow-drip body + short deadline,
   and an abort mid-transfer.

5. **Minor 5 — persisted `ready` trusted without revalidation (runner.ts).**
   FIXED. On ensure, a segment recorded `ready` whose `localFile` no longer
   exists is reset to `confirmed` (clip id kept, `localFile`/`durationSec`
   dropped) so it re-downloads — re-download only, never re-create. Test:
   pre-write a ready segment, delete its file, ensure → file re-downloaded,
   `createCount === 0`.

6. **Minor 6 — failure reasons mislabel outcomes (runner.ts).** FIXED. A
   permanent download refusal (non-https URL, redirect validation failure,
   window expiry) fails the segment immediately with its real reason — no
   full-window retry, never "did not finish in time". An aborted confirm loop no
   longer stamps untouched segments "still processing": only a budget expiry
   does. Tests for both.

7. **Nit 7 — persisted reasons sanitized (clips.ts).** FIXED. `writeSegmentMap`
   runs every `reason` through the shared `redactText` scrubber, so a provider
   error echoing a signed URL never persists it into `clips.json`. Test: a
   create error carrying a signed URL persists with no `https://`/`sig=`/secret.

8. **Nit 8 — detail counts stale segments (runner.ts).** FIXED. The clips step's
   ready/failed counts iterate the current tiles only. Test: a stale failed
   segment does not appear in the step detail.

### Files changed

- `src/main/highlights/clips.ts` — manual redirect validation,
  `ClipDownloadResult`/`ClipDownloadControls`, bounded + abortable transfer,
  reason sanitization on `writeSegmentMap`.
- `src/main/highlights/runner.ts` — `runPostSequence` in-flight join, ready
  revalidation, poll-error handling, permanent-refusal handling, abort-aware
  confirm stamping, per-tile detail counts.
- `tests/highlights-clips.test.ts` — 15 new tests.

### Gates

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, 134 warnings (≤ 136 ratchet).
- `npm test` — 3,598/3,599, sole failure the waived `widget-registry` browser
  timeout.

---

## SB2 — second Ember-verification fix round

The independent verification of the SB1 round (`AUDIT-CP5-SB1.md`) returned
FAIL with 1 Major and 3 Minor findings plus 2 nits (its Minors 3 and 5 were
marked FIXED and their paths were not touched beyond the residual nits
below). Each fix below has a test that fails without it (verified by stashing
the two source files: 27 of the new/changed tests fail, all pre-existing
tests still pass).

### Per-fix disposition

1. **Fix 1 — redirect/initial-URL host validation, comprehensively
   (clips.ts).** FIXED. One validator (`validateDownloadUrl`) now applies to
   the INITIAL url and to every redirect hop, and `isRestrictedDownloadHost`
   was rewritten: lowercase, strip ALL trailing dots, unwrap IPv6 brackets;
   block `localhost` and any `*.localhost`; IPv4 blocks 0.0.0.0/8, 127/8,
   10/8, 172.16/12, 192.168/16, 169.254/16; IPv6 literals are parsed into
   hextets (handling both the dotted mapped form and the URL parser's
   canonical `::ffff:7f00:1`) and block `::`, `::1`, fe80::/10, fc00::/7, and
   IPv4-mapped addresses judged by the IPv4 rules on the embedded address;
   an unparseable IPv6 literal is refused, never allowed. Tests: all of the
   audit's probed bypasses refused as hops (`[::ffff:127.0.0.1]`,
   `[::ffff:169.254.169.254]`, `0.0.0.0`, `[::]`, `[fd00::1]`, `sub.localhost`,
   `127.0.0.1..` — the blocked hop is never fetched) and as initial URLs
   (fetch count 0, loopback form included); legitimate public https hosts
   still pass (public-name chain, public IPv4-mapped IPv6, 172.32.0.1 just
   outside 172.16/12, trailing-dot name).
2. **Fix 2 — cross-sequence joins must not drop work (runner.ts).** FIXED.
   `runPostSequence` now keys the in-flight entry by its step sequence: an
   identical sequence still joins the same promise (SB1 dedupe test
   unchanged, `a === b`, create count 1); a different sequence chains after
   the in-flight tail settles (success, failure, or abort) and runs its own
   steps under a fresh controller/manifest read, so no two sequences for a
   run ever run concurrently and the no-duplicate-create guarantee holds
   across mixed sequences. Entry cleanup is identity-guarded and runs on
   both settle paths. Tests: `renderFinal` issued during an in-flight
   `startReview` → both sequences complete (review done, render done),
   create count equals the single-sequence count; after an abort, a later
   sequence runs fresh (no leaked entry).
3. **Fix 3 — transfer enforcement windows (clips.ts + runner.ts).** FIXED.
   The fetch now receives an abort signal (a per-fetch controller forwarded
   from the step signal, plus a deadline timer), and every pending operation
   — the fetch and each `reader.read()` — is raced against the signal and a
   deadline timer derived from the controls' clock; either interrupt cancels
   the reader/aborts the fetch and deletes the partial. The helper rechecks
   abort + deadline after the final read before renaming. The runner
   rechecks abort + deadline after the transfer (before the probe) and again
   after the probe await, before any stamp: an abort leaves the segment
   untouched at `confirmed`, an expiry fails it with the window reason.
   Tests: abort during a never-resolving fetch (signal delivered into the
   fetch, prompt cancelled result); abort during a stalled read (partial
   deleted); deadline during a stalled read; abort landing on the final read
   (partial never renamed); abort during the probe (segment stays
   `confirmed`, no `localFile`); window expiry during the probe (failed with
   the timeout reason).
4. **Fix 4 — the two nits.** FIXED. (a) Both poll-error catches
   (confirm/download) now check the abort state first and leave segment
   states untouched on abort — tests for both polls, each failing before the
   fix with a spurious `failed` stamp. (b) A persisted `ready` is trusted
   only with both a clip id and a local file: `clipPickStates` readiness
   requires both, and the ensure path resets an untrusted ready record — to
   `confirmed` when it has a clip id (missing/gone file → straight to
   re-download, no confirm poll, no re-create), else to `failed` with a
   named reason ("The clip record is missing its clip reference or
   downloaded file."), left failed for that ensure (the create phase skips
   it that pass; a later ensure retries it like any other no-id failure).
   Resets are persisted immediately so a corrupt record never survives on
   disk. Tests: readiness derivation for both missing-identity forms;
   clip-id/no-file reset re-downloads with zero creates and zero confirm
   polls; no-clip-id reset lands persisted `failed` with the named reason.

### Files changed

- `src/main/highlights/clips.ts` — unified initial/hop host validation with
  hextet parsing, readiness requiring clip id + local file, fetch/read
  interrupt racing, final-read recheck before rename.
- `src/main/highlights/runner.ts` — sequence-keyed serialization in
  `runPostSequence`, untrusted-ready reset (+ immediate persist, create
  phase skip), poll-error abort guards, before/after-probe rechecks.
- `tests/highlights-clips.test.ts` — 36 new tests (24 host-validation, 4
  transfer-window in the download suite, and 8 in an SB2 runner suite
  covering serialization, probe windows, and both nits; the SB1
  same-sequence join test is unchanged).
- `tests/highlights-clips-geometry.test.ts` — the ready fixture now carries
  a clip id + local file, plus both missing-identity readiness assertions.
- `collab/WIP.md` — SB2 claim row for this branch/area.

### Gates

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, 134 warnings (≤ 136 ratchet, unchanged).
- `npm test` — 3,634/3,635 (317 files; +36 new tests), sole failure the
  waived `widget-registry` browser timeout ("checks, reviews, and confirms
  from the library in a browser", 30 000 ms). The waived `rvc-runtime`
  download-progress flake did not occur. The clips suites pass repeatedly
  (targeted runs before/after the red-check, and inside the full suite).
