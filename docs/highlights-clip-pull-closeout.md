# Highlights clip-pull closeout — #443

Evidence for the coordinator to close the clip-pull wave. The design of
record is the approved #443 design v2 (batch plan §10, residuals §11); CP-1
through CP-6 built it and are merged. CP-7 wrote the user documentation and
this record. **No behavior changed in CP-7.**

The wave makes Highlights work when there is no local recording: pick a past
stream under **Past streams**, review the shortlist the app builds from the
stream's saved signals and markers, and the app creates clips on Twitch,
downloads them, and renders the reel through the existing approval flow.

## Where it shipped

| Batch | PR | Merge commit | What it landed |
|---|---|---|---|
| CP-1 | #731 | `9944d80` | `channel:manage:clips` in the broadcaster scope list, the Accounts per-scope notice, and four typed Helix methods: archived VODs, create-clip-from-VOD, clip lookup, and clip downloads |
| CP-2 | #735 | `ad538c2` | Signal bucket slicing; stream-gated session archiving; the `SessionStore` (newest 50 streams / 30 days, a started run's row kept); VOD binding (exact stream id, then a 2-minute / 5-minute / 80% interval test); provider wiring and the session reads |
| CP-3 | #738 | `d7863ca` | `JobManifest` v2 with a discriminated `source` (`file` or `twitch-vod`), v1 upconvert on read, the `clips` report step, and every `sourcePath` consumer migrated |
| CP-4 | #739 | `490642b` | `startClipSession` (idempotent start, session `runId` link), signals-only prep for a `twitch-vod` run, the MCP `highlights_run_start` session payload, `app:highlights-start-session`, and the post-approval selection gate |
| CP-5 | #740 | `32d9001` | The clips step — create → confirm → download → transcribe — its geometry and durable `clips.json` map, the approve gate and re-ensure, and the VOD title on the bound session. SB1 and SB2 landed on this PR before the merge |
| CP-6 | #741 | `9c2d4e3` | The picker switch-on (**Past streams**: bound, `vod-missing`, `ambiguous`, already-started, and reconnect states), the per-pick media plan, review and render from downloaded clip media, per-pick review rows and the hard-limit copy |

Run reports for each batch live at the repository root: `RUN-REPORT-CP1.md`
through `RUN-REPORT-CP6.md`. The CP-5 report carries the SB1 and SB2
sections. The design's batch obligations, acceptance tests, and §11
residuals are in the wave papers, not this repository.

## The audit trail

**CP-1 — Ember audit: PASS WITH NOTES, five findings fixed.** The findings
were the Accounts notice copy, `parseMutedSegments` strictness (a malformed
list drops the row rather than guessing), input guards before any Helix
request (whole-second duration, named-field errors, minimum clip length),
removing silent zero/empty coercions from the parsers (`parseTwitchDuration`
and the typed clip fields are nullable), and the `getClipsById` contract
(omitted ids are absent; match by id, never position; dedupe before
chunking). All five shipped with tests on the CP-1 branch. Evidence:
`RUN-REPORT-CP1.md` under "Send-back fixes".

**CP-5 — Ember audit: FAIL → SB1 → verification FAIL (narrower) → SB2.**
The first audit raised 2 Major, 4 Minor, and 2 nits; SB1 fixed all of them.
The verification of SB1 raised 1 Major, 3 Minor, and 2 nits; SB2 fixed all of
those. The rounds hardened four invariants that now hold:

- **The token-user check runs before any create.** `resolveClipEditor`
  refuses when the signed-in account is not the broadcaster, and the
  service's `startReview` precondition applies it before the clips step can
  create anything. A create can never run under the wrong user.
- **A segment is never re-created.** Create runs only for a segment with no
  clip id. A persisted `ready` that lost its local file resets to
  `confirmed` and re-downloads; a persisted `ready` with no clip id resets to
  `failed` with a named reason. The ensure pass never turns either into a
  second create.
- **Download host validation is fail-closed.** One validator applies to the
  initial URL and to every redirect hop: absolute https only, and no
  loopback, link-local, private, or `*.localhost` host. IPv6 literals are
  parsed into hextets and judged, and an unparseable literal is refused,
  never allowed. Redirects are followed manually with a capped hop count.
- **Post-step sequences are serialized.** `runPostSequence` joins an
  identical in-flight sequence and chains a different one after the tail
  settles, so two sequences for one run never execute concurrently and no
  caller's work is silently dropped. The no-duplicate-create guarantee holds
  across mixed review/render calls, and an abort leaves no leaked entry.

SB1 also bounded the transfer against the step's abort signal and the
segment's window deadline, made poll errors fail only the affected segments,
stopped mislabeling permanent refusals, scrubbed persisted reasons, and
counted only current tiles in the step detail. SB2 completed the host
validator across both initial and hop URLs, keyed the serialization by step
sequence, rechecked abort and deadline after the transfer and after the
probe, and tightened the trusted-`ready` reset. Evidence: the SB1 and SB2
sections of `RUN-REPORT-CP5.md`; the pins are in
`tests/highlights-clips.test.ts` (host validation, transfer windows,
serialization, poll errors, create-once, re-download-only) and
`tests/highlights-clips-geometry.test.ts` (coverage, readiness, muted
overlap).

## The live spike (ran and passed, Dec 29, 2026)

The spike ran against a real past stream and passed; its result is recorded
in the spike comment on issue #443. It confirmed the whole path end to end
and drew one new finding: two creates about a second apart returned HTTP 429,
while creates about a minute apart succeeded.

The spike confirmed the matcher and budget constants below against one real
past stream. They remain the calibrated set; a later spike that disagrees
should update them in place rather than add a second source of truth.

The constants each live in exactly one place, so calibration is a small
change:

- **Binding tolerances** — `src/main/highlights/sessions.ts`:
  `TWO_MIN_MS` (2 minutes), `FIVE_MIN_MS` (5 minutes), and `MIN_OVERLAP`
  (0.8 = 80%). These are the matcher's interval test, used after the exact
  stream-id match.
- **Confirm and download budgets** — `src/main/highlights/clips.ts`:
  `CLIPS_CONFIRM_BUDGET_MS` (120 seconds) and `CLIPS_DOWNLOAD_WINDOW_MS`
  (180 seconds), with `CLIPS_POLL_INTERVAL_MS` (2 seconds) beside them. The
  same file holds the segmentation constants (`CLIP_PAD_SEC`,
  `CLIP_TILE_MAX_SEC`, `CLIP_TILE_OVERLAP_SEC`, `CLIP_MAX_SEC`) and
  `durationWithinTolerance`.
- **Create pacing and 429 retry (Dec 29 completion wave)** — the same file:
  `CLIPS_CREATE_INTERVAL_MS` (60 seconds, from the spike's successful
  spacing), `CLIPS_CREATE_429_BACKOFF_MS` (5 seconds, doubled per retry), and
  `CLIPS_CREATE_429_MAX_RETRIES` (3).

The spike confirmed, against one real VOD:

- the binding tolerance actually matches the stream it should, with the
  pre-stream/post-stream drift a real stream has;
- 120 seconds is enough for Twitch to finish processing the created clips;
- 180 seconds is enough to download each clip at the size and speed the
  channel actually gets;
- the tile geometry and the `max(2s, 10%)` duration tolerance hold for real
  clip durations;
- the muted-section flag and the per-pick review badge agree with the VOD's
  muted segments;
- the whole path — create, confirm, download, transcribe, review, render —
  completes, the clips are public on the channel, and the reel plays.

## §11 residuals — deliberately not in v1

- **Portrait support.** Only landscape streams are clipped. A portrait clip
  is refused with "Portrait clips are not supported yet." The picker says
  landscape streams only.
- **Ambiguous-binding resolution UI.** When several VODs match a session, the
  row says so and cannot be started. There is no picker to choose the right
  VOD; the matcher reports the candidates but the user cannot resolve them.
- **An MCP tool to LIST sessions.** Starting by session id shipped in CP-4
  (`highlights_run_start` takes a `sessionId`), but no tool lists the archived
  sessions a caller could name.
- **Transcript sentence-snapping for clip renders.** A clip run renders the
  selected pick ranges; it does not snap cuts to transcript sentence
  boundaries the way a local-recording run does. The transcript still supplies
  the per-pick review snippets.
- **Hosted mirrors of the session archive and clips step.** Both are local
  state in this release. Mirroring them for hosted mode is pre-launch hosting
  work, not part of the desktop wave.
- **Per-segment create retry beyond the ensure pass.** A create that failed
  before an id existed is retried on a later ensure. A segment that failed
  after an id exists (confirm timeout, download failure, portrait, duration
  mismatch) is resumed by the rules above but is not retried separately
  within the same pass. *Revisited by the Dec 29 completion wave on new spike
  evidence: a create rejected with a 429 is now retried in-step with bounded
  backoff. The ensure/reconcile rules and every other failure stay as above.*

## Closeout status

The clip path is code-complete and merged (CP-1 through CP-6). CP-7 changes
only documentation, the stale-comment fixes, and the work-in-progress release.
The one-VOD live spike above ran and passed on Dec 29, 2026, so the #443
design is now fully verified. No release was cut by this wave.

---

## Dec 29, 2026 — spike + completion wave

The one-VOD live spike ran and passed; its result is recorded in the spike
comment on [#443](https://github.com/jay-conquers/stream-cleric/issues/443).
It drew one correction to the clip-create path: two creates about a second
apart returned HTTP 429, while creates about a minute apart succeeded.

The completion wave closed three gaps on top of the merged CP-1..CP-6 build:

- **Create pacing + 429 backoff.** `ensureClips` spaces successive creates by
  `CLIPS_CREATE_INTERVAL_MS` (60 seconds), measured from the previous
  attempt's start, and retries a 429 rejection in-step with bounded
  exponential backoff. Exhaustion fails the segment with a plain rate-limit
  reason and keeps the durable attempt marker; ensure/reconcile semantics are
  unchanged.
- **Created clips are a deliverable.** Each created clip's public
  `clips.twitch.tv` page URL is persisted beside its clip id (never a signed
  download URL), and the publish/completion view lists a rendered or
  published VOD run's created clips with their title, VOD range, and link.
- **Disclosure copy, deliverable framing.** The Past streams note and the
  compilation start confirmation plainly state that clips are created on the
  user's Twitch channel, stay there as theirs, cannot be deleted by the app,
  and that only landscape streams work for now.

Verification for this wave is in `tests/highlights-clips.test.ts`,
`tests/highlights-review-service.test.ts`, and `tests/highlights-screen.test.ts`,
plus the full suite; see `RUN-REPORT-443B.md` on the
`feat/443-clip-pull-completion` branch.
