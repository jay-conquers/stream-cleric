# Run report — #443 clip-pull completion wave (443B)

Branch: `feat/443-clip-pull-completion`, cut from main `679a4d8`.
No PR opened; the coordinator reviews, rebases, and opens it.

## What changed, per gap

### GAP 1 — create pacing + 429 backoff

**Files:** `src/main/highlights/clips.ts`, `src/main/highlights/runner.ts`,
`tests/highlights-clips.test.ts`, `tests/highlights-ap2-2a-clips.test.ts`,
`tests/highlights-ms5.test.ts`.

- `clips.ts` adds the three constants below and `isClipRateLimitError()`
  (a `status === 429` check, so the runner does not need to import Helix).
- `runner.ensureClips` now calls a new `createClipWithRetry()` for each
  create. It waits out the pacing interval measured from the previous
  attempt's **start** (time-based like the #835 poll pacing), then calls the
  provider. A 429 rejection is retried in-step with bounded exponential
  backoff. Non-429 errors are not retried, exactly as before.
- The durable attempt marker is still persisted before the first attempt and
  is never deleted in the failure path, so an ambiguous outcome remains owned
  by reconciliation. The ensure/reconcile behaviour is otherwise unchanged.
- When the bounded retries are exhausted, the segment fails with
  `Twitch is rate limiting clip creation. Try again in a few minutes.` rather
  than the raw HTTP message, and keeps its marker.
- Tests: two picks/two tiles create at least `CLIPS_CREATE_INTERVAL_MS` apart
  on an injected clock; a 429-then-202 sequence ends `created`/`ready` with
  the marker cleared; persistent 429 makes exactly
  `1 + CLIPS_CREATE_429_MAX_RETRIES` calls, ends `failed` with the plain
  reason, no clip id, and the marker retained at `BASE`.
- Two existing multi-tile harnesses (`ap2-2a-clips`, `ms5`) inject an instant
  `delayMs`, because pacing is not their subject and they otherwise wait a
  real minute per extra create.

**Constants and why:**

- `CLIPS_CREATE_INTERVAL_MS = 60_000`. The Dec 29 live spike drew a 429 from
  two creates ~1 s apart and succeeded with creates ~1 min apart. Helix's
  published per-minute request bucket does not explain a clip-create 429 that
  fast, so the interval is the observed successful spacing, not the documented
  allowance. It is a single named constant in `clips.ts` with the spike cited
  in the comment.
- `CLIPS_CREATE_429_BACKOFF_MS = 5_000`, doubled per retry (5 s, 10 s, 20 s).
- `CLIPS_CREATE_429_MAX_RETRIES = 3` (four attempts total). Bounded, and it
  keeps the worst case (~3 min for one segment) well inside the 30-minute
  step timeout even though each retry is also paced to the interval.

### GAP 2 — created clips are a deliverable

**Files:** `src/main/highlights/clips.ts`, `src/main/highlights/runner.ts`,
`src/main/highlights/service.ts`, `src/shared/highlights-review.ts`,
`src/renderer/components/HighlightsView.tsx`,
`tests/highlights-clips.test.ts`, `tests/highlights-review-service.test.ts`,
`tests/highlights-screen.test.ts`.

- `SegmentRecord` gains additive optional `url`. Old `clips.json` files parse
  unchanged (absent `url` stays absent).
- `clipPublicUrl(clipId, rowUrl?)` trusts a row URL only when it is an https
  `clips.twitch.tv` page; anything else falls back to
  `https://clips.twitch.tv/<clipId>`. This is the guard that keeps a signed
  download URL from ever being persisted through this field.
- The runner writes the public URL when a create succeeds (canonical page),
  when an orphan is adopted during reconciliation (row URL), and again at
  confirm when Twitch returns the ready clip row (row URL wins, canonical page
  otherwise). Download URLs remain consumed in memory by `downloadClipUrl`.
- `HighlightsReviewView` gains optional `createdClips` with
  `{ url, title, startSec, endSec, sourceKey? }`. `service.reviewView()`
  derives it from each twitch-vod source's segment map and the current picks,
  so a completed run reopened later still shows its clips. The URL is
  re-validated through `clipPublicUrl` on read.
- `HighlightsView` adds a "Clips on your channel" list inside the existing
  rendered/published review area: each clip's title links to its public page,
  with its VOD range beside it and one plain line that the clips stay on the
  user's channel. No new screen.
- Tests: confirm persists the row URL; a row without a URL falls back to the
  canonical page; the review view surfaces a completed VOD run's created clips
  (title/range/link); a record written before the field existed still shows
  the canonical page; a signed download URL accidentally stored in `url` is
  never surfaced; the renderer renders the links for a rendered run and shows
  no block before any clip exists.

### GAP 3 — disclosure copy, deliverable framing

**Files:** `src/renderer/components/HighlightsView.tsx`,
`tests/highlights-screen.test.ts`.

- Past streams note (`highlights-past-streams-limits`): "Running highlights
  from a past stream creates public clips on your Twitch channel. Those clips
  stay on your channel — they're yours, and most people keep them. The app
  can't delete clips once they're made, and only landscape streams work for
  now."
- Compilation start confirmation: the same four facts in the same voice,
  compacted into the message.
- No other source-choice or clips-reporting spot needed new copy: a single
  past stream starts from the button beside the note above, and the clips
  outcome is reported from generated step detail. The new created-clips block
  adds one line that the clips stay on the channel.
- The existing screen test now also asserts "stay on your channel"; a new test
  opens the compilation confirmation and checks the four facts.

### Docs

`docs/highlights-clip-pull-closeout.md`:

- Appends the required "Dec 29, 2026 — spike + completion wave" section,
  linking `#443` and recording that the spike ran and passed and that this
  wave closed the three gaps.
- Minimal consistency edits so the document does not still call the spike
  pending: its heading/lead paragraph and the closeout-status paragraph now
  say it ran and passed; the §11 create-retry residual notes that GAP 1
  revisits it on the new evidence. No behaviour claims beyond the diff.

## Test results (verbatim)

Commands were run on the code tree at `94af343` (the parent of this report's
docs commit); the only change after them is documentation.

`npm run typecheck`:

```
> stream-cleric@0.47.3 typecheck
> tsc --noEmit
```

(clean, exit 0)

`npm run typecheck:packages`:

```
> stream-cleric@0.47.3 typecheck:packages
> tsc --noEmit -p tsconfig.packages.json
```

(clean, exit 0)

Touched clips + highlights files
(`highlights-clips`, `highlights-ap2-2a-clips`, `highlights-ms5`,
`highlights-review-service`, `highlights-screen`):

```
 Test Files  5 passed (5)
      Tests  221 passed (221)
```

Full `npm test`:

```
 Test Files  1 failed | 352 passed (353)
      Tests  1 failed | 4245 passed (4246)
```

The one failure is pre-existing on main and is **not** from this branch:
`tests/rvc-helper.test.ts > character voice helper > does not wire the helper
into speech or the page` runs `python3 helper/rvc/tests/test_safe_load.py`;
this Mac's `python3` is 3.9 and `helper/rvc/rvc_errors.py` uses `str | None`
(PEP 604), which raises `TypeError: unsupported operand type(s) for |`.
Proof: a clean worktree at main `679a4d8` (same node_modules) fails the same
test with the same traceback (`35 passed / 1 failed`). This matches the
standing handoff note that the file passes under Python 3.12.

`npm run lint` (`oxlint --max-warnings 136`):

```
warnings: 135
errors:   0
```

Exit 0, under the 136 cap; no new warning introduced.

## #938 interplay — verified

No pre-pull LLM pass engages for a `twitch-vod` source:

- Prep writes the honest `{ segments: [], noTranscript: true }` transcript for
  a VOD source (`runner.performTranscribeWork`) and never calls a model.
- The only model selection door is `service.proposeSelection`, reached from
  the explicit "propose picks" action / MCP / assistant desk, never from prep
  or from `startReview`. On a pre-pull VOD draft its span door finds no
  transcript and falls through to the candidate door over the signals
  shortlist, which is #938's stated design.
- `approve`/`renderFinal` do not call the propose path.

No CU3-era change made the propose path attempt VOD runs automatically, so no
fix was needed and none was made.

## Deliberately not done

- Did not move the clips phase, change create-once/reconcile semantics, or
  create a clip for a candidate or a speculative pick.
- Did not retry any non-429 create failure in-step.
- Did not persist or surface signed download URLs anywhere.
- Did not add a new screen or a new navigation path for created clips.
- Did not change the local-recording path. The only shared-file changes are
  additive (`createdClips` on the review view, `url` on a segment record), and
  the test-harness delay injections are on VOD clip tests.
- Did not surface created clips at first review / in draft; they appear in the
  publish/completion block for rendered and published runs, per the brief.
- Did not open a PR, push, or edit the version/release files.
- Did not fix the pre-existing Python-3.9 `rvc-helper` failure.

## Where I was unsure the brief's reading was right

1. **The GAP 2 timing fact conflicts with the shipped flow.** The brief says
   clips are created *after* review approval and do not exist at first review.
   In this code the clips phase runs during `service.startReview`, *before*
   previews are built and before `approve`; that is why the approve gate can
   check ready clip media at all. I followed the rest of GAP 2 (persist the
   public URL, surface in the publish/completion area, keep it for a reopened
   run) and did **not** move the phase, because the brief also lists the
   post-review placement as already shipped and correct and the hard rules say
   not to rebuild/relocate it. Coordinator: if the intent really is to create
   clips only after `approve`, that is a separate behavioural change and needs
   a decision before this wave merges.
2. **Pacing scope across sources.** The brief says "successive create calls in
   one ensure". A multi-source VOD run calls `ensureClips` once per source, so
   creates in source 2 are not paced against the last create of source 1. I
   scoped to the literal wording; a run-level pacer would be a small follow-up
   if the coordinator wants cross-source spacing too.
3. **Do retries count as creates for pacing?** I treated every attempt
   (including 429 retries) as a create call, so retries are also ≥ the
   interval apart and the backoff acts as a floor. This is the conservative
   reading of "minimum interval between successive create calls"; the
   alternative (pace only between segments) would be closer to a plain
   exponential backoff and would exhaust persistent 429s faster.
4. **Disclosure breadth.** I updated the two named spots. The single-stream
   start button has no confirmation dialog, so its disclosure stays the
   section note above it. I did not add copy to step-detail strings the runner
   generates.

## Notes for the coordinator

- WIP row was claimed at the start of the branch (`collab/WIP.md`) and already
  reads "branch complete, awaiting coordinator audit/merge".
- Rebase onto latest main before the PR; re-run all gates after the rebase.
