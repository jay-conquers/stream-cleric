# BRIEF — #443 CP-4: session start, signals-only prep, MCP start parity

You are building batch CP-4 of the approved #443 clip-pull design (design v2)
in the Stream Cleric repo. CP-1 (Helix clips surface), CP-2 (session archive
+ VOD binding) and CP-3 (JobManifest v2) are merged. This batch makes a bound
session startable as a draft highlights run — through the desk IPC and MCP —
with prep running signals-only. **No visible picker yet** (that is CP-6): the
desk gains an IPC action and API wrapper, but no UI consumes them in this
batch. Where this brief and your instincts differ, the brief wins.

## Design facts you build on (already in the tree)

- `JobSource` discriminated union + manifest v2 (`src/shared/highlights.ts`),
  derivation helpers in `src/main/highlights/source.ts`.
- `SessionStore` (`src/main/highlights/sessions.ts`): rows carry `binding`
  (only `unbound`/`bound` persist) and an optional `runId`; the service's
  `listSessions()` resolves bindings transiently (`vod-missing`/`ambiguous`
  are recomputed, never cached); `archiveSession` / `readSessionSignals`
  exist. The store is service-owned; the service is the only writer.
- The `"clips"` report step exists; file runs close it out at prep.
- The HF-4 signals-only degradation already exists in prep: a file run whose
  transcription cannot run still produces candidates and finishes prep with
  `noTranscript` set. For clip runs this degraded shape is the NORMAL prep
  outcome (design §6.1).

## What to build

### 1. Session → draft run (`startClipSession`)

A service method (name it `startClipSession(sessionId)`) that:

- Looks the session up through the same binding resolution `listSessions()`
  uses. Refusals, each NAMED and distinct (follow the service's existing
  error conventions; the MCP mapping in §3 pins the codes):
  - unknown session id → not found;
  - binding `unbound` (no provider / not resolvable yet) → refused, naming
    that the session has no VOD binding yet;
  - binding `vod-missing` → refused with the design's reason string (the
    session store's `VOD_MISSING_REASON`);
  - binding `ambiguous` → refused, naming that several VODs match and a
    choice is needed (the user-side resolution UI is CP-6; no resolution
    mechanism in this batch).
- On a `bound` session: creates a draft run whose manifest source is the
  `twitch-vod` variant built from the bound row's snapshot (`vodId`,
  `broadcasterId` from the binding resolution, `sessionStartedAtMs` from the
  session, `vodCreatedAtMs`, `vodDurationSec`, `mutedSegments`), records the
  new `runId` on the session row (a new SessionStore method; the row's
  `runId` is what exempts it from pruning), and starts prep (see §2).
- Starting a session that already has a `runId` whose run still exists:
  return that run instead of creating a second one (idempotent start). If
  the recorded run is gone, start fresh and overwrite the link.

### 2. Signals-only prep for clip runs

Prep for a `twitch-vod` run must run WITHOUT any local recording:

- Duration comes from the manifest source (`vodDurationSec`); no ffprobe,
  no file reads of a recording.
- Signals come from the archived session (`readSessionSignals`), mapped with
  the CP-2 mapper using the session start as source zero (candidate times
  are VOD-timeline seconds).
- No thumbnails at prep (they are deferred to the per-pick review in CP-6)
  and no transcription (there is no media yet): the run finishes prep in the
  signals-only shape with candidates present and `noTranscript: true` set —
  that is SUCCESS for a clip run, not an error or a stalled state. Reuse the
  existing signals-only machinery/outcome rather than inventing a parallel
  one; the run must reach the same reviewable draft state a signals-only
  file run reaches.
- The `clips` step is NOT closed out for a twitch-vod run (it has real work
  in CP-5); it stays pending/open in the prep report.
- File-run prep is byte-identical to today. Branch on the source kind at the
  points that touch media; do not fork the whole prep pipeline.

### 3. MCP `highlights_start` discriminated payload (design §6.5)

- The payload takes EXACTLY ONE of `{ sourceId }` (today's file start) or
  `{ sessionId }` (new). Both present, or neither → `INVALID_PARAMS` naming
  the exactly-one rule.
- `{ sessionId }`: unknown session → `NOT_FOUND` naming the session;
  unbound/vod-missing/ambiguous → a refusal whose message names the binding
  state (map the service refusals from §1; keep the tool's existing error
  vocabulary — do not invent new error codes if a fitting one exists; if
  none fits, say so in your report rather than silently adding one).
- MCP session starts behave EXACTLY as MCP file starts with respect to the
  prep-mode setting: today MCP starts run prep immediately regardless of the
  setting (the desk is the only surface that consults it). Do NOT fix that
  prep-mode gap for one source only — parity is the requirement, and a named
  test pins it: a session start through MCP starts prep the same way a file
  start through MCP does.
- The tool description updates to name the session variant (descriptions are
  contract; keep the file variant's wording intact and add the session
  alternative).

### 4. Desk IPC (no UI)

- A desk action `app:highlights-start-session` (IPC channel + handler,
  following the existing highlights IPC patterns) that calls
  `startClipSession` and resolves the run id, mirroring how
  `app:highlights-start` works after CP-3. Refusals surface through the same
  error path other highlights actions use.
- The preload/`StreamClericApi` wrapper for it, typed. No renderer component
  changes; nothing user-visible.

### 5. Selection saves for clip runs + the post-approval gate (design §6.5, §8)

- `saveSelection` (the service path both desk and MCP use) must work for a
  twitch-vod run in draft/in-review: no file-path assumptions anywhere in
  the save path; a selection saved on a clip-run draft persists and reads
  back (pin with a test).
- **Post-approval gate**: `saveSelection` on a run whose state is approved
  (or beyond) is REFUSED at the service, for BOTH source kinds — today the
  desk's save path is ungated and only the UI disables editing. The refusal
  names the state. (Design §8: pick changes after approval would invalidate
  the approval.) Pin with tests for both transports' shared path (one
  service-level test is enough if both transports demonstrably route through
  it — say which in your report).

## Tests (all must pass; the coordinator red-checks a sample on base)

- Session start: bound session → draft run exists with the twitch-vod
  manifest source built from the binding snapshot; session row carries the
  runId; prep completes signals-only (candidates present, `noTranscript`
  true, clips step NOT closed).
- Refusals: unknown session; unbound; vod-missing (reason string named);
  ambiguous.
- Idempotent start: second start returns the same run.
- MCP payload: both/neither → INVALID_PARAMS; unknown session → NOT_FOUND;
  unbound session → refusal naming the state; MCP prep-mode parity test.
- saveSelection on a clip-run draft persists; saveSelection on an approved
  run (file AND clip) refused.
- File-run regression: the existing suite unchanged and green.

## Out of scope (later batches — do not build)

Creating/fetching clips (CP-5 — the clips step stays open), clip-media
render, picker/session UI and binding-resolution UI (CP-6), any new settings
surface (so the `app:update-settings` sanitizer allowlist is untouched by
this batch).

## House rules

- Repo collab rules: read `docs/collab/WIP.md`, claim the #443 CP-4 row
  BEFORE editing (commit the claim on this branch first), follow
  `docs/collab/AGENT-NOTES.md` (never hand-edit `package.json` /
  `package-lock.json`; tests use the Python helpers under `tests/`).
- Gates before you finish: `npm run typecheck`, `npm run typecheck:packages`,
  `npm run lint` (0 errors), full `npm test` — report exact counts. The suite
  stood at 3,538 tests on main; the two standing waived flakes may appear
  (widget-registry browser timeout, rvc-runtime download-progress timeout) —
  name any failure you see, waived or not.
- Commit in logical steps on this branch (`clip-pull/cp-4`). Do NOT push and
  do NOT open a PR — the coordinator audits, pushes, and opens it.
- Write `RUN-REPORT-CP4.md` in the repo root and commit it last: files
  changed, design decisions you had to make (name them as disclosures —
  especially the refusal error shapes and where the source-kind branch lives
  in prep), exact gate counts.
