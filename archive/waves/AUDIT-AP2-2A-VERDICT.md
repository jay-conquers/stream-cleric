VERDICT: PASS WITH NOTES

Audit scope: `git diff 71ea5fd..HEAD` on `fix/ap2-2a-clips` (HEAD `4f0d884`), read-only.
Bugs claimed: #796, #797, #798, #799, #800, #801, #802, #803, #872.
Tests run by the auditor: `tests/highlights-ap2-2a-clips.test.ts` (24 passed),
plus the touched neighbors `highlights-sessions` / `highlights-clip-session` /
`highlights-ms5` (43 passed) and `highlights-ms6` (18 passed). Full suite and
typecheck/lint left to the coordinator per the brief.

## Blocker

No findings.

## Major

### M1. #803: a per-source timeout still overwrites the merged root transcript and drops a previously good source's segments

- `src/main/highlights/runner.ts:1352-1356` — on a per-source (child-controller)
  timeout in `performClipsStep`, the loop `continue`s before the #803
  prior-transcript handling at `runner.ts:1367-1379` ever runs.
- `src/main/highlights/runner.ts:1383-1385` — the multi-source root
  `transcript.json` is then rewritten unconditionally from `allSegments`,
  which never received the timed-out source's prior segments.
- Failure scenario: multi-source run; source B transcribed successfully in an
  earlier ensure (its `clip-transcript.json` holds good segments, B not in
  `noTranscriptSources`). A re-ensure hangs in B (e.g. a provider/media call
  that ignores the signal — the same hang class as #800) until the per-source
  timeout fires. The step continues, B is neither newly degraded nor
  prior-kept, and the root `transcript.json` is rewritten without B's
  segments. Downstream scan/shortlist then read a root transcript that is
  missing B entirely while the step outcome reports B as not degraded. The
  per-source file survives, so a later successful ensure rebuilds the root —
  recoverable, but it contradicts the batch claim that a failed re-ensure
  with a non-empty prior transcript keeps the prior segments. (Single-source
  is unaffected: the root write is guarded by `sources.length > 1`.)

### M2. Tests: the headline #798 test passes on the base commit, and several fix branches have no test

- `tests/highlights-ap2-2a-clips.test.ts:304-311` — the record-before-live
  test starts the session exactly 2 minutes before the VOD
  (`BASE - 2 * MIN`). The base gate was
  `sessionStart < vodStart - TWO_MIN_MS` (`71ea5fd:sessions.ts`,
  `intervalMatches`), which is false at exactly −2 min, and overlap is ~97%,
  so this test **passes on base** and provides no regression protection for
  the gate removal: reintroducing the old gates verbatim would keep it green.
  The fix itself is correct by inspection; the test needs a start several
  minutes before (e.g. −10 min, still ≥80% contained).
- Branches with no test that would fail on base:
  - #796 rule 3 (fresh `ambiguous` clears a non-exact stored binding) and its
    exact-stored counterpart — `recheckBound` clear path
    (`src/main/highlights/sessions.ts:163-165`) is exercised by no test.
  - #797 chat-level capture: the test at
    `tests/highlights-ap2-2a-clips.test.ts:290-296` calls
    `service.archiveSession` with `streamId` directly (that seam already
    worked on base); `ChatOverlayEngine.archiveSession` stamping
    `ctx.streamId()` (`src/main/stages/chat.ts:893`) has no test.
  - #800 download-poll cut: only the confirm poll is tested; the
    `getClipDownloads` budget-cut path (`runner.ts:1767-1769`) is untested.
  - #802 probe fallback: no test drives the `RenderSpecProbe` seam
    (`src/main/highlights/render-spec.ts:131-133`) or the first-ready-record
    behavior (see Minor m2); the recompute test resolves via persisted
    dimensions only.
  - #803 combinations: multi-source root transcript, timeout path (M1), and
    partial-failure cache behavior are untested.

## Minor

### m1. #797: the recovered path does stamp a streamId, and a null stamp wipes a preserved one on re-archive

- `src/main/stages/chat.ts:888-894` — `archiveSession` unconditionally stamps
  `ctx.streamId?.() ?? null`, including for the recovered handover at
  `chat.ts:897-900` (opts `{ recovered: true }` is spread but not consulted).
  The audit brief's premise that "the recovered path passes no streamId" is
  not what the code does.
- `src/main/highlights/sessions.ts:251-252` — because chat always supplies
  the key (possibly `null`), a re-archive overwrites a previously captured
  `streamId` with `null` instead of preserving it per #799's intent.
- Failure scenarios:
  1. Wrong stamp (latent race): app crashes during stream A; restarted while
     stream B is live. If `refreshStream` populates the runtime cache
     (`runtime-core.ts:1315`, 60 s poll in `stream-info-service.ts:125-130`)
     before `consumeRecoveredSession`'s unlink resolves, A's recovered
     session is stamped with B's id. The matcher (#797b) then permanently
     excludes A's real VOD (`streamId` differs) and B does not overlap, so
     the row is `vod-missing` forever. In practice startup order (stages
     start at `runtime.ts:287` before `refreshStream` at `runtime.ts:301`,
     plus two Helix calls) makes the recovered unlink win almost certainly —
     correctness currently depends on that ordering luck, not on the code.
     The same shape exists, even narrower, on the async
     `closeSession().then(...)` archive path (`chat.ts:858-860`): a poll
     landing a new stream's id during the file-I/O await would stamp the new
     id on the closing session.
  2. Null wipe (more reachable): a session archived with a good `streamId`,
     then re-archived via the recovered handover at startup (cache still
     empty → `null`), loses the captured id. Fallback is interval binding,
     so this degrades to pre-#797 behavior rather than mis-binding.
- Suggested hardening (not applied, read-only audit): skip the stamp when
  `opts.recovered`, and treat an explicit `null` from chat as "not supplied"
  for preservation purposes.

### m2. #802: first-ready-record decides; a probe failure now hides dimensions on later records that the old code would find

- `src/main/highlights/render-spec.ts:124-136` — the loop breaks after the
  first ready record even when that record has no dimensions and probing its
  file fails/returns null. Base code scanned all ready records and returned
  the first carrying dimensions.
- Failure scenario: mixed segment map (pool-seeded ready records carry no
  dimensions — `src/main/highlights/assembly.ts:72-77` — alongside downloaded
  records that do). If the first ready record is a seeded tile whose pool
  file was deleted or is unprobeable, the source is `defaultedSources`
  forever even though a later record persists width/height, because every
  `ensureRenderSpec` repeats the same first-record failure. Outcome is a
  permanently defaulted canvas (render still works, scaled), not a breakage,
  and the trigger needs both a mixed map and a dead first file — in the
  common case the probe succeeds and answers correctly. Continuing the scan
  on probe failure would restore the old robustness.

### m3. #796: stored-VOD absence from the fresh list is treated as "no longer matches" (rules 2 and 3)

- `src/main/highlights/sessions.ts:132-135,160` — `vodStillIntervalMatches`
  returns false when the stored VOD is absent (e.g. pushed out of the
  newest-100 fetch at `service.ts:2913`, #837), so rule 2 rebinds to a sole
  fresh interval match; `sessions.ts:163-165` — absence also makes
  `isExactStreamIdMatch` false, so rule 3 clears the binding on a fresh
  `ambiguous`.
- Assessment: this is the brief's rule text implemented literally ("no
  longer interval-matches any **listed** VOD"), and the blast radius is
  mathematically small: a fresh sole match must still contain ≥80% of the
  session, which (for disjoint sequential VOD windows) cannot co-exist with
  the stored VOD also containing ≥80% — so a wrong rebind needs genuinely
  overlapping VOD windows. The rule-3 clear is the sharper edge (correct
  binding discarded while the row is merely out of the fetch window), but
  it is not permanent: once the stored VOD reappears as sole match, the
  unbound path rebinds it. Acceptable as-is given #837 is tracked
  separately; noted so the coordinator accepts it knowingly. No test covers
  the absence case.

## Nit

### n1. #800 download loop: expiry check uses the loop-top timestamp, costing one extra poll cycle after a budget cut

- `src/main/highlights/runner.ts:1744,1787-1794` — `nowMs` is captured before
  the poll. When a hung `getClipDownloads` is cut at the earliest window
  deadline, rows are reported empty, but the per-entry expiry check compares
  against the stale `nowMs`, so entries survive one more iteration (a 2 s
  paced delay, then an immediately-aborted poll) before failing. Bounded
  and terminating; the transfer itself re-enforces the deadline with a fresh
  clock (`downloadClipUrl` controls), so no correctness loss. Refreshing
  `nowMs` after the poll would remove the wasted cycle.

### n2. #803 transcription cache: non-atomic write, model not in the key, stale entries never evicted

- `src/main/highlights/runner.ts:1908,2094-2098` via `writeArtifact`
  (`runner.ts:2071-2074`) — plain `writeFileSync`, no temp+rename. A crash
  mid-write truncates the JSON, but `readTileTranscriptCache`
  (`runner.ts:2077-2091`) treats malformed as empty and re-transcribes, so
  the failure mode is wasted work, not corruption. (A cache-write throw,
  e.g. ENOSPC, would propagate as a transcription failure and discard a
  just-completed transcription — same disk failure would likely break the
  transcript write too.)
- The key is `(tileId, clipId)` only (`runner.ts:1887`): switching the
  whisper model between ensures silently reuses the old model's segments
  for cached tiles (mixed-model transcript). The brief specified this key,
  so this is a known trade-off, flagged for awareness.
- Entries for tiles no longer in the pick set are retained forever
  (cache is loaded whole and only overwritten per tile); the file grows
  with pick churn. Cosmetic.

### n3. `ensureRenderSpec` trusts persisted `defaultedSources` keys against the manifest

- `src/main/highlights/render-spec.ts:198-204` — if a persisted spec lists a
  `defaultedSources` key that is not a manifest source (only reachable via
  a hand-edited/corrupt `render-spec.json`; `parseRenderSpec` does not
  cross-check), `merged[key]` becomes `undefined` and `computeRenderSpec`
  (`src/shared/highlights-render.ts:134-143`) throws dereferencing it.
  Robustness nit only.

### n4. `resolveSessions` now reports `providerOk:false` for an all-bound listing when the VOD fetch fails

- `src/main/highlights/service.ts:2744-2745` — previously an all-bound
  listing skipped the fetch and reported `clipsScope()`; now picker
  `clipsReady` (`service.ts:2737`) goes false on a Twitch outage even though
  bound rows are usable and `startClipSession` still works (it ignores
  `providerOk`). Consistent with re-checking on every listing; UI-only.

### n5. #872 title truncation can split a surrogate pair

- `src/main/highlights/clips.ts:148` — `name.slice(0, budget)` counts UTF-16
  code units; a VOD title with an emoji straddling the budget boundary
  yields a lone surrogate in the clip title. Suffix and length cap are
  otherwise correct (see Q7/Q8 notes). Extremely narrow.

## Answers to the brief's questions

**1. #796 rule 2 with absent stored VOD.** Implemented as briefed; treated
as non-matching. Risk is bounded by the ≥80% sole-match requirement (see
m3): a fresh sole match and a correct stored VOD cannot both contain ≥80%
of the session unless their windows overlap substantially, which sequential
archive VODs do not. The related rule-3 clear on absence is the sharper
edge but self-heals when the VOD re-enters the fetch window. I would not
block on this; I would accept it explicitly alongside #837. (Minor m3.)
Related observation: `vodStillIntervalMatches` ignores the #797b streamId
exclusion, so a stored VOD whose window still geometrically matches is kept
even if its now-known `streamId` differs from the session's — only matters
with overlapping VOD windows and a fresh sole interval match elsewhere;
rule 1 (exact fresh match) rescues the common case.

**2. #797 capture staleness.** Normal paths are safe: the synchronous
snapshot archive (`chat.ts:851-854`) reads the cache in the same tick as
the stop edge, and an offline poll writes `streamId: null`
(`helix.ts:115`), so a refreshed cache can only lose the id, not substitute
another. Two latent paths remain (Minor m1): the recovered handover does
stamp whatever the cache holds at startup (contrary to the brief's premise),
and the async `closeSession().then` path reads the cache after an await.
Both windows are tiny and startup ordering favors the safe outcome, but
nothing in the code guarantees it. Also, chat always supplies the key, so a
`null` stamp defeats #799 preservation on re-archive.

**3. #798 false-bind risk.** ≥80% containment alone is sufficient in
practice. The overlap is measured as a fraction of the *session*, so a
short wrong VOD inside a long session can never bind; two disjoint VODs
cannot each contain ≥80% (their overlaps would sum past the session
length), so an adjacent-but-wrong bind requires the wrong VOD's window to
cover almost the whole session — i.e. it almost certainly is the session's
broadcast. Genuinely overlapping VOD windows surface as `ambiguous` rather
than a silent wrong bind. Residual risk is confined to very short sessions
and overlapping windows Twitch rarely produces for `type=archive`. No
finding on the code; the test gap is M2.

**4. #802.** First-ready-decides is a real but narrow regression (Minor
m2): probe success makes it a non-issue in the common mixed-map case
(pool-seeded tiles probe from their pool file). Async conversion is
complete — `ensureRenderSpec`/`sourceSpecsForRun` have exactly three
production callers, all awaited and probe-wired (`runner.ts:843,853,1390`),
verified by repo-wide grep; no sync caller remains. The recompute path
preserves canvas/fps invariants: merged specs go through
`computeRenderSpec` (even dimensions, 1920×1080 proportional cap, fps =
max capped at 60), resolved sources stay sticky, and both preview and
final passes re-cut every intermediate with the current spec
(`runner.ts:1103-1117`), so a canvas change between the defaulted and
resolved computes never mixes specs within one reel. One robustness nit:
n3. Note also that a defaulted source triggers a fresh per-source
resolution (including ffprobe of the first ready tile) on every ensure
until it resolves — acceptable, bounded by the defaulted state.

**5. #803.** Same `(tileId, clipId)` with different media: not realistically
reachable — tile id encodes geometry deterministically, `vodOffsetSec`/
duration derive from it, the download destination is deterministic per
tile, and a Twitch clip's media does not change under its id. The cached
offset reuses the `clipStart` computed at cache time (`runner.ts:1898-1899`);
it could only go stale if the measured `durationSec` for the same clip
changed between downloads, which implies a different file under the same
id. Cache-on-success-only holds: `cacheDirty` is written after the full
loop (`runner.ts:1908`), so a mid-pass throw leaves the prior cache file
untouched. The remaining overwrite path is the merged root on the timeout
branch (Major M1), plus a benign variant: a *successful but empty*
transcription (no ready tiles) overwrites a prior per-source transcript —
not guarded, though arguably correct since a silent clip legitimately
transcribes empty. Atomicity: not atomic, but self-healing (Nit n2).
Also note the prior-kept branch actively *un-degrades* a source
(`runner.ts:1373`), slightly stronger than "does not newly degrade" —
defensible since a non-empty transcript is on disk.

**6. #800 cleanup and pacing.** Cleanup is complete on every path I could
trace: confirm cleans up in the catch (`runner.ts:1650`) and after success
(`runner.ts:1662`); download cleans up in the catch (`runner.ts:1765`) and
after success (`runner.ts:1782`) — the budget-cut fall-through cleans up
twice, which is harmless (`clearTimeout`/`removeEventListener` are
idempotent). Budget vs abort discrimination checks the step signal first,
then `poll.signal.aborted` (`runner.ts:1652-1653`, `1766-1769`), so a cut
is never mis-stamped as a Twitch error and an abort never mutates. The
Helix implementations forward the combined signal to `fetch`
(`helix.ts:694,825`), so a hung request is actually cut in flight; a
provider that ignored the signal would still hang to the step timeout,
but that is outside the provider contract. Download pacing: a budget cut
reports no URLs, every remaining entry goes to `next`, and
`next.length === remaining.length` triggers the 2 s delay
(`runner.ts:1864`); expiry then fails the entries within one further
iteration (Nit n1). The loop cannot spin unpaced on repeated cuts —
windows are anchored per entry at first sight, so expiry is reached in
bounded time. Confirm has the same property (cut → `break`, `runner.ts:1653`).

**7. Single-source invariance.** Verified at each shared touch point:
render dispatch for `sources.length === 1` is untouched and never calls
`ensureRenderSpec` (`runner.ts:839-842,849-852`); the clips-step
`ensureRenderSpec` call is inside the `> 1` guard (`runner.ts:1383-1390`);
`cleanSelection`/`samePicks` canonicalize `s1` to omitted
(`highlights-source-key.ts:24-27`), so single-source proposal bytes are
unchanged; the single-source transcript file is still the root
`transcript.json` written from the same segments (`runner.ts:1363-1366`),
with the cache file purely additive. Matcher/session changes (#796–#799)
apply to single-source sessions by design — those are the fixes, not
collateral behavior change. Remaining accepted deltas for single-source:
every listing re-fetches the VOD list (#796, with Nit n4), clip titles are
capped (#872), and polls gain deadlines (#800) — all intended.

**8. Tests.** Mostly behavioral: rows/bindings persisted, proposal file
round-trip and withdrawal state, segment-map stamps, transcript file
contents, render-spec file contents, whisper invocation counts as the
cache observable. Implementation-flavored assertions are minor (provider
call counts in #796's unchanged-list test; `observedSignal.aborted` at the
provider seam in #800). Gaps are collected as Major M2: #798's headline
test passes on base (boundary exactly at the old 2-minute gate), and
#796 rule 3, #797 chat capture, #800 download cut, #802 probe fallback,
and #803 multi-source/timeout combinations lack red-on-base tests. All
other new tests fail on base for the stated reason by inspection (e.g.
#797 archive-row test passes on base since the store seam pre-existed —
the untested part is precisely the new chat wiring).

## Could not verify

- Red-on-base execution: I verified the #798 base-pass by reading the base
  `intervalMatches` at `71ea5fd`, not by running the test suite against a
  base checkout (the read-only constraint allows only this one written
  file). Other tests' red-on-base status is by inspection of the diff.
- Live Twitch behavior: whether archived-video rows reliably carry
  `stream_id`, and whether the 100-char web-editor cap is the operative
  limit for `POST /videos/clips` — both assumed from the brief/code
  comments, not observable from this repo.
- Real ffprobe behavior on pool-seeded tile files (the #802 probe path)
  and real whisper/ffmpeg timing — no media fixtures were exercised.
- Full gates (`typecheck`, `lint`, full `npm test`) — intentionally not
  run per the brief; the coordinator owns them.
- Whether any other consumer reads `clip-tiles-transcript.json` or depends
  on `resolveSessions` fetch counts outside the greps above — repo-wide
  grep found none, but renderer/IPC surfaces were only spot-checked.
