# Brief AP2-2A — Clip-pull & multi-source correctness (AP2 Wave 2, Batch 2A)

You are building Batch 2A of Adversarial Pass 2 remediation Wave 2 in the
checkout ~/ap2wave2-wave on branch `fix/ap2-2a-clips` (base: main @ 71ea5fd).
Read `collab/CONTEXT.md` first for standing rules and gates. This batch fixes
eight Majors — #796, #797, #798, #799, #800, #801, #802, #803 — plus #872
(clip-title cap, Minor, SUSPECT item T6-S3). Each issue's full text is on
GitHub (jay-conquers/stream-cleric); the obligations below are the binding
summary, grounded in the code at the base commit.

## Hard obligations for every fix

- A regression test that fails on the base commit for the stated reason and
  passes with your fix. The coordinator will spot-check red-on-base.
- Gates before you call it done: `npm run typecheck`,
  `npm run typecheck:packages`, `npm run lint` (0 errors, ≤136 warnings),
  `npm test` (full suite green; the standing macOS flakes are
  widget-registry and rvc-runtime timeouts — anything else failing is yours).
- Commit WIP at milestones on `fix/ap2-2a-clips`. Do NOT push, do NOT open a
  pull request, do NOT commit this brief file.
- End with a summary: per issue, what changed and which files.

## #796 — Bound session rows are never re-resolved (service.ts)

`HighlightsService.resolveSessions()` only resolves rows whose binding is not
`bound`; a binding persisted early is final even when it was made against an
incomplete VOD list (the correct VOD still processing; an earlier wrong VOD
the sole match). Fix: on each resolve pass that has a fresh VOD list,
re-check bound rows against the fresh `matchVod` result under ONLY these
rules:

1. Fresh match is `bound` to a different vodId AND the fresh match is an
   exact streamId match → replace the stored binding.
2. Fresh match is `bound` to a different vodId AND the stored binding's
   vodId no longer interval-matches any listed VOD → replace.
3. Fresh match is `ambiguous` AND the stored binding was not an exact
   streamId binding → clear the stored binding to unbound (persisted) and
   surface the ambiguous result in this listing's rows.
4. In every other case (same vodId, fresh vod-missing, ambiguous against a
   streamId-exact stored binding) → keep the stored binding untouched; do
   not rewrite the index for a kept binding.

Runs already started keep the snapshots they were built from; rebinding a
row affects future starts only. Do not touch run records.

Tests: (a) session binds to the sole early VOD; the correct VOD is published
later and the fresh matcher exact-matches it by streamId → the row rebinds.
(b) stored VOD stops interval-matching once its finalized duration lands and
a new sole match exists → rebinds. (c) unchanged list → binding unchanged.
(d) fresh vod-missing → stored binding kept.

## #797 — stream_id never recorded; known mismatch does not refuse (chat.ts, service/sessions, helix)

(a) Capture: the production archive path must record the live stream's
Twitch stream id on the session row. `Helix.getStreamInfo` already fetches
`/streams?user_id=…`; the row's stream `id` is currently discarded. Surface
the id through the existing seams in the codebase's provider pattern and get
it into `archiveSession(signals, endedAtMs, { streamId })` →
`SessionStore.writeSession` (both already accept it). The id must be the id
of the stream the archived session belongs to. Best-effort: any failure to
learn the id leaves `streamId` null and must never block or fail archiving —
interval binding remains the fallback.

(b) Matcher refusal: in `matchVod`, when `session.streamId` is known, a VOD
whose `streamId` is non-null and different must never bind that session —
exclude such VODs from the interval candidates. If exclusion leaves no
match, the result is vod-missing.

(c) Exact-match sanity: an exact streamId match binds only if the VOD's
window at least overlaps the session window; a streamId-equal VOD with zero
overlap must not bind (fall through to the interval path, with (b)'s
exclusion applied).

Tests: an archive-path test proving a row lands with `streamId` set when the
provider supplies one (use the existing service/chat test seams); matcher
tests for (b) sole-interval-match-with-wrong-streamId → vod-missing, and
(c) exact-match-zero-overlap → not bound, exact-match-with-overlap → bound.

## #798 — 2-minute start gate rejects record-before-live sessions (sessions.ts)

`intervalMatches` rejects `sessionStart < vodStart - TWO_MIN_MS` before the
overlap test, so a session that starts several minutes before the VOD
(record-before-live) reads vod-missing even when ≥80% — e.g. 97% — of it is
contained in the VOD. Fix: the ≥80% overlap test governs. A session passing
the overlap test must bind even when it starts more than 2 minutes before
the VOD start. The start gate may only reject a session the overlap test
also fails. Keep refusing <80% overlap. State in your summary what you did
with the end gate (FIVE_MIN_MS) and why.

Tests: the issue scenario (start several minutes early, 97% contained →
bound); a <80%-contained session still refuses; existing matcher fixtures
stay green.

## #799 — Re-archiving a session drops its binding and run link (sessions.ts)

`SessionStore.writeSession` replaces an existing row wholesale: binding,
runId/runIds, and streamId are lost when the same session is archived again
(a recording spanning two streams, or a recovery re-archive). Fix: when a
row with the same sessionId exists, the new row preserves the existing
row's bound binding, its runId/runIds, its streamId (unless the new write
supplies a non-undefined streamId), and its recovered flag. The new write's
startedAtMs/endedAtMs and signals file win.

Tests: write → bind + link a run → re-archive the same session → binding and
run links intact, endedAtMs updated; re-archive supplying a streamId updates
the streamId.

## #800 — Helix confirm polls have no in-flight deadline (runner.ts)

`confirmClips` checks the 120 s confirm budget only between
`provider.getClipsById` calls; each call carries the raw step signal, so one
hung poll hangs until the 30-minute step timeout. Fix: every poll call is
bounded in flight by the remaining budget — derive a per-call abort signal
that fires at the confirm deadline and combines with the step signal (either
aborting cuts the call). A poll cut by the budget timer is budget expiry:
the loop ends and the still-processing segments receive the existing
"still processing" stamp. It must NOT be recorded as a Twitch error, and
must NOT be treated as a step abort/cancel. Check `downloadClips`'
`getClipDownloads` polls for the same pattern against their 180 s window and
apply the same bound if it holds there; say in your summary whether it did.

Tests: a fake provider whose getClipsById never resolves until its signal
aborts → confirmation completes at the budget (fake clock, using the
runner's existing test seams) with still-processing stamps — not a hang, not
an error stamp, not a step failure.

## #801 — cleanSelection strips sourceKey from persisted proposals (proposal.ts)

`cleanSelection` rebuilds each pick as {startSec, endSec, reason}, dropping
`sourceKey`; `samePicks` compares ranges only. Consumers keyed by
(sourceKey, range) — publish description reasons and pool pickReason — then
miss or misattribute, and re-saving the same ranges with swapped sources
does not withdraw the proposal's authorship. Fix: `cleanSelection` preserves
each pick's sourceKey (normalized the same way the rest of the pipeline
normalizes it — see `normalizeSourceKey`), and `samePicks` compares
(sourceKey, startSec, endSec). Check the proposal read/parse path as well: a
sourceKey written must survive a write→read round trip; if the parser
rebuilds picks and drops it, fix it there too.

Tests: a write→read round trip proving sourceKey persists on every pick;
samePicks returns false for identical ranges with swapped sourceKeys and
true for identical (sourceKey, range) lists.

## #802 — Sticky render-spec locks in the 1080p30 fallback (render-spec.ts)

`ensureRenderSpec` returns the persisted spec forever, and
`sourceSpecsForRun` substitutes DEFAULT_RENDER_SOURCE (1920×1080@30) for any
source whose real spec is unresolvable at compute time — including a VOD
source whose clips step timed out or whose pool-seeded segment records carry
no dimensions. A later successful ensure still renders at the fallback for
the life of the run. Fix: a source that was defaulted because its real spec
was unresolvable must be recomputed once its real spec becomes resolvable —
persist enough state to know which sources were defaulted (or an equivalent
mechanism); sources with resolved real specs stay sticky exactly as today;
a source whose media is genuinely still missing keeps the fallback for that
render. Cover the pool-seeded case: if a vod source's ready tiles exist on
disk but its segment records carry no dimensions, resolve the spec from a
ready tile (probe it) rather than defaulting — or show your mechanism covers
that case another way, in your summary.

Tests: spec computed while the vod source is unresolvable → fallback
recorded for that source; media becomes ready → the next ensureRenderSpec
returns and persists the real spec for that source; a fully resolved spec
stays byte-stable across repeated ensures.

## #803 — Re-ensure re-transcribes everything; failure overwrites the good transcript (runner.ts)

`transcribeClips` re-runs ffmpeg + whisper for every ready tile on every
ensure (renderFinal and startReview both re-run the clips phase), and
`performClipsStep` writes the result unconditionally — so a failure on a
later ensure (segments: []) overwrites the previously good transcript.json /
clip-transcript.json with an empty one and marks the source degraded. Fix
both halves:

(a) Cache: a tile whose media is unchanged and whose transcription already
succeeded must not be re-run through ffmpeg/whisper on a later ensure.
Persist per-tile transcription results (segment record or per-tile artifact
— your choice, consistent with the store's durable-write patterns) keyed to
the tile's identity/media, and reuse them.

(b) No clobber: when a source's transcription fails in an ensure and a prior
transcript exists for that source, keep the prior segments — the write in
performClipsStep must not replace a non-empty persisted transcript with an
empty/failed result, and the source must not newly join the degraded set on
the strength of a failed re-ensure when a good transcript is on disk. When
no prior transcript exists, today's degrade behavior stands.

Tests: ensure 1 transcribes and persists; ensure 2 with whisper stubbed to
throw → the persisted transcripts still hold ensure 1's segments, and
whisper was not re-invoked for already-transcribed tiles (assert via the
fake's call count); a first-ensure transcription failure still degrades
exactly as today.

## #872 — Clip titles can reach ~179 chars; cap at 100 (clips.ts)

`clipTitle(name, dateYmd, rangeStartSec, rangeEndSec)` composes
`<name> highlight · <date> · <range>` with the VOD title unbounded (Twitch
VOD titles run to 140 chars). Twitch's only documented clip-title cap is 100
characters (web clip editor); the API limit is unknown. Fix: cap the
composed title at 100 characters by truncating the `name` segment,
preserving the ` highlight · <date> · <range>` suffix whole. A truncated
name must not leave a degenerate/empty title.

Tests: a 140-char name → composed title ≤100 chars with the suffix intact;
short titles byte-identical to today (existing title tests green).
