# RUN REPORT — BRIEF CU5 / #934 content-start boundary

Branch: `fix/934-content-start` (off main `8b482a2`, after CU3 / #938)
Commits: `4bb5711` (boundary in both pickers), `b628a73` (persist the observed stream-live start)
Not pushed; no pull request opened.

Issue #934 was read in full from the GitHub API before coding.

---

## 1. Observed-boundary data: what exists, and what I found

### What exists in the app

- **Session signals beside a recording.** The recorder writes
  `<recording>.signals.json` with `startedAtMs`, 5-second chat buckets, and
  platform events (`src/main/highlights/recorder.ts`,
  `src/shared/highlights-signals.ts`). This is the only per-recording session
  data the highlights pipeline already read.
- **The session start is not always the stream start.** `onRecordStarted`
  opens a session at record-start if none is open; `onStreamLive` only opens
  one when none exists. So on a record-before-live run (the Starting Soon
  case), the old file's `startedAtMs` was the recording start, not the go-live
  moment — no observed boundary.
- **No persisted OBS scene timeline.** `obs-scene` live facts exist only in
  the transient live feed (`src/shared/live-feed.ts`, `runtime-core.ts`); no
  scene-change history is written with a recording. So scene changes cannot
  be used as a boundary today.

### What I added to make the real boundary observable

The OBS stream-live edge is known at runtime, so it is now persisted:

- `SessionSignalsRecorder.noteStreamLive(atMs)` records the first stream-live
  edge of a session in the optional `streamStartedAtMs` field.
- `onStreamLive()` calls it even when the session was already opened by
  record-start — exactly the missing case.
- `parseHighlightSignals` accepts the field optionally, so old signals files
  remain valid; snapshots, copies, live flushes, and stop/snapshot writes all
  carry it.

### What I found locally

There is **no real run data for `6ab8783d` on this machine**. Evidence:

```
$ find /Users/jaredmooring -maxdepth 6 -type d -name '*6ab8783d*'
(no output)
$ find /Users/jaredmooring -maxdepth 7 -name 'job.json' -path '*highlights*'
/Users/jaredmooring/coldpass-fixtures/upgrade-v042/highlights/runs/73e5ac0d-.../job.json
/Users/jaredmooring/coldpass-fixtures/upgrade-v042/highlights/runs/281c8ac2-.../job.json
```

Those are cold-pass upgrade fixtures, not the Dec 29 run. For the real run,
the coordinator can check whether its existing signals file has a positive
`startedAtMs` relative to the recording's start. Because `6ab8783d` predates
this change, its signals file will not contain `streamStartedAtMs`; if the
recording opened the session before OBS went live, the observed source will be
`none` for that existing file and the configured lead-in is the correct
fallback. Future recordings made with this build will persist the real live
edge.

---

## 2. Mechanism: pre-boundary picks are impossible in both paths

### One boundary, recorded on the run

`src/shared/highlights-content-start.ts` defines:

```ts
type ContentStartSource = "observed" | "configured" | "none";
interface ContentStartRecord { source: ContentStartSource; startSec: number }
```

`observedContentStart()` maps the session/live start onto the recording's
clock (`sessionStartedAtMs - recordingStartedAtMs`). It refuses a value at or
below one second (clock noise), before the recording, or at/after the
recording's end. `resolveContentStart()` gives an observed boundary priority,
then a positive configured lead-in clamped to the recording, then `none`.

The runner resolves it once before prep, writes it to `job.json` as
`contentStart`, and logs:

```
highlights content start: observed|configured|none (N.NNNs)
```

A retry keeps the recorded boundary, so a setting changed after the run began
cannot move its picks.

### Script shortlist path

`buildSourceCandidates` now:

1. clips loudness, silence, scenes, signal buckets/events, and transcript to
   `contentStartSec` (`clipShortlistInputAtContentStart`); and
2. runs `buildShortlist` on that clipped input; and
3. applies `excludeCandidatesBeforeContentStart`, which drops any candidate
   that begins before the boundary.

So a pre-boundary candidate is not down-ranked — it is never constructed from
pre-boundary data, and any candidate that still starts in the head (for
example a sentence snap reaching backwards) is excluded whole. Compilation
sources resolve their own boundary so each recording's head is handled on its
own clock.

### LLM/model and agent proposal paths

The transcript **artifact stays whole**. What changes is the view handed to
the model:

1. `clipTranscriptAtContentStart` removes pre-boundary segments and clamps a
   straddling segment to the boundary (words included).
2. `buildTimelineView` / `buildActSummaries` accept a start offset, so the
   first timeline block and first act begin at content-start.
3. `parseSpanReply` and `validateProposedSpans` take a `minStartSec`; a span
   that starts before the boundary is refused. `parseRefinementReply` /
   `validateRefinedSpan` take the same floor, so a refinement cannot move a
   good span back into the head; a refused refinement falls back to the
   original span snapped to the clipped transcript.
4. The agent span door (`submitProposal` / `reviseProposal` with `spans`) uses
   the same validator and the same clipped transcript for snapping.

**Why this combination:** clipping the prompt makes the model unlikely to
name the head; the validator makes it impossible to land one even if the model
does. Validation alone would leave the old playback in front of the model as
apparently valid material, and clipping alone would trust model output. The
two together are the hard guarantee. The transcript artifact remains complete
for diagnosis, review, and any later re-processing.

With `source: "none", startSec: 0`, every helper is a no-op and the timeline
defaults to `startSec = 0`, so existing flows behave exactly as before.

---

## 3. New setting, traced end-to-end

New persisted field: **`leadInSkipSec`** (whole seconds, default **0**, clamped
0..3600). It is the fallback when no observed boundary exists.

Trace:

- **Control** — `src/renderer/components/HighlightsView.tsx`, Advanced →
  “Recording start” → input `data-testid="highlights-lead-in-skip"`; saves on
  blur/Enter, clamps, empty = 0.
- **IPC** — the existing `app:update-settings` argument sanitizer
  (`asSettingsPatch`) already forwards the `highlights` patch object; the
  field-level allowlist is the store normalizer below.
- **Store / sanitizer allowlist** — `highlightsFromPatch` in
  `src/shared/highlights.ts` rebuilds settings field by field and now reads
  `leadInSkipSec` through `leadInSkipFromPatch`; unknown keys are still
  dropped. `defaultHighlights()` returns 0. `SettingsStore.mergeSettings`
  persists it in `settings.json`.
- **Reload** — `SettingsStore.load()` merges through the same normalizer, so a
  relaunch reads the saved value.

Proving test: `tests/highlights-settings-persist.test.ts` — “saves the
Recording start lead-in skip, and the next launch shows it”: types 120 into
the real page control, goes through `asSettingsPatch`, the real `SettingsStore`
on a temp folder, then relaunches a fresh store/page and reads back
`leadInSkipSec: 120` and the input value `"120"`.

The field is **not** a nonzero default and does not affect a run whose
boundary is `none`.

---

## 4. Existing tests changed, and why

Only equality expectations/goldens needed the new default field; no existing
behavioral assertion changed.

| File | Change | Why |
| --- | --- | --- |
| `tests/highlights-auto-prepare.test.ts` | Added `leadInSkipSec: 0` to “defaults every new flag off”. | `defaultHighlights()` now includes the new setting. |
| `tests/mcp-highlights-agent.test.ts` | Added `leadInSkipSec: 0` to the pre-agent-mode round-trip equality. | Same default-shape reason. |
| `tests/fixtures/config/settings-0.5.0.expected.json` | Added `"leadInSkipSec": 0`. | Golden loaded settings now carry the default field. |
| `tests/fixtures/config/settings-0.8.1.expected.json` | Same. | Same. |
| `tests/fixtures/config/settings-hand-edited.expected.json` | Same. | Same. |
| `tests/fixtures/config/settings-invalid.expected.json` | Same. | Same. |

Added tests (no existing assertions rewritten):

- `tests/highlights-settings-persist.test.ts` — lead-in end-to-end test above.
- `tests/highlights-recorder.test.ts` — stream-live edge persisted once per
  session, survives a beside-recording snapshot, and resets on a new session.

The existing timeline, span, span-door, #938, job, multi-stream, and IPC tests
were run unchanged and stayed green, which is the no-behavior-change evidence
for `startSec = 0` / absent boundary.

---

## 5. New proving tests and red-on-base evidence

New file `tests/highlights-934-content-start.test.ts` (8 tests):

1. Observed wins over configured; configured clamps to the recording; a
   session at/before the recording is not observed; `none` is zero.
2. Run `6ab8783d` shape: head candidate `26–118` is excluded whole; the five
   later candidates keep exact ranges `200–260`, `300–360`, `400–460`,
   `500–560`, `600–660`. (The issue names Pick 1 exactly; the five genuine
   spans are represented by post-boundary fixture spans because the live run
   files are not on this machine.)
3. Clipping removes pre-boundary loudness/silence/scenes/signal events,
   zeroes pre-boundary buckets without shifting later ones, clamps a
   straddling transcript segment and its words, and leaves the source
   transcript array untouched.
4. Runner + configured lead-in: manifest records
   `{ source: "configured", startSec: 90 }`, log line present, every candidate
   starts at/after 90, a later candidate remains.
5. Runner + observed `streamStartedAtMs`: records
   `{ source: "observed", startSec: 90 }` and wins over a configured 15 s;
   candidates behave identically.
6. No boundary / zero lead-in: records `none, 0` and still produces a
   candidate before 90 s — today's behavior is unchanged.
7. LLM path: the model is handed a timeline starting at `[1:58]`, never the
   Starting Soon text; a reply containing `26–118` plus five genuine spans
   lands exactly the five, logs `6 proposed, 5 accepted, 1 refused`.
8. Manifest round-trip: `contentStart` survives `parseManifest`; a manifest
   without it still parses.

### Red on base

Because the new test file imports a module that does not exist on base, a
separate probe using only base APIs was run in a detached worktree at the
pre-change commit `8b482a2`:

```
$ git worktree add .../cu5-base 8b482a2
$ npx vitest run tests/highlights-934-red-probe.test.ts
 ❯ tests/highlights-934-red-probe.test.ts (3 tests | 3 failed)
   × does not emit a script candidate in the first 90 seconds
   × has a zero lead-in setting
   × refuses a model span that starts before the 90-second boundary
 Test Files  1 failed (1)
      Tests  3 failed (3)
```

The failures were the expected base behavior: `buildShortlist` emitted a
candidate starting before 90 s, `defaultHighlights().leadInSkipSec` was
`undefined`, and `parseSpanReply` accepted `{ startSec: 26, endSec: 118 }`.
The same seams are green after the change.

---

## 6. Gates — exact commands and results

| Command | Result |
| --- | --- |
| `npm run typecheck` | clean (exit 0) |
| `npm run typecheck:packages` | clean (exit 0) |
| `npm run lint` | exit 0; **135 warnings / 0 errors** (ratchet 136); `npm run lint 2>&1 \| grep -c "warning"` → `135` |
| `npm test` | **4,256 passed / 1 failed** (4,257 total). Sole failure: `tests/rvc-runtime.test.ts > base model checklist and setup states > surfaces received and total bytes from the runtime while downloading` — 20 s test timeout. Isolated rerun: `npx vitest run tests/rvc-runtime.test.ts -t "surfaces received and total bytes from the runtime while downloading"` → **1 passed / 27 skipped**. This is the pre-existing rvc download-progress flake in `collab/HANDOFF.md`, unrelated to highlights. The macOS `widget-registry` browser flake passed in this run. |
| `npm test -- tests/highlights-934-content-start.test.ts tests/highlights-recorder.test.ts tests/highlights-signals.test.ts` | 3 files passed, **34 passed** |
| `npm test -- tests/highlights-settings-persist.test.ts` | 1 file passed, **12 passed** |
| `npm test -- tests/highlights-934-content-start.test.ts tests/highlights-recorder.test.ts tests/highlights-signals.test.ts tests/highlights-settings-persist.test.ts tests/highlights-timeline.test.ts tests/highlights-span.test.ts tests/highlights-span-door.test.ts tests/highlights-938-llm-first.test.ts tests/highlights-job.test.ts tests/highlights-multi-stream.test.ts tests/ipc-args.test.ts tests/highlights-ms6.test.ts` | 12 files passed, **169 passed** |

No render-path file was touched.
