# BRIEF — #443 CP-3: JobManifest v2 surgery (Fork A)

You are building batch CP-3 of the approved #443 clip-pull design (design v2,
§4.1–4.3 and the §10 batch plan) in the Stream Cleric repo. Read the design
memo sections §4.1, §4.2, §4.3 before writing code:
`docs/design/` does not hold it — the coordinator's copy is summarized below in
full; the binding decisions are quoted. Where this brief and your instincts
differ, the brief wins.

## The change

`JobManifest` becomes version 2. `sourcePath: string` is REPLACED by a
discriminated source:

```ts
type JobSource =
  | { kind: "file"; path: string; startMs: number }
  | { kind: "twitch-vod"; vodId: string; broadcasterId: string;
      sessionStartedAtMs: number; vodCreatedAtMs: number;
      vodDurationSec: number;
      mutedSegments: { offsetSec: number; durationSec: number }[] | null };
```

- The parser accepts v1 and v2 manifests. A v1 manifest upconverts IN MEMORY
  at parse: `{ kind: "file", path: v1.sourcePath, startMs: v1.startedAtMs }`.
  Nothing ever writes v1 — every save goes through the existing durable save
  path and writes v2.
- A missing or malformed `source` makes the manifest invalid, with the same
  strictness the parser applies to other required fields today.
- A new step id `"clips"` ("Fetching clips from Twitch") joins the closed
  report step union, ordered between `"shortlist"` and `"render"`. File runs
  close it out during prep (the prep report for a file run shows the clips
  step as skipped/closed, using the report's existing status vocabulary), so
  reports stay uniform when clip runs arrive in CP-5.

## The §4.3 consumer migration — every row is in scope

`sourcePath` is read in more places than the manifest definition. Migrate ALL
of these (grep for `sourcePath` across `src/` and `tests/` and account for
every hit in your run report):

1. **JobStore** (`src/main/highlights/job-store.ts`): load accepts both
   versions; start/run-dir creation takes the source object. File behavior
   (dir naming from the recording path) is unchanged in this batch.
2. **Run index** (`run-index.ts`): rows persist the derived `sourceName` and
   `sourceKind` at write time instead of deriving the name from `sourcePath`
   at read time. Reading an index written by an older version (rows without
   the new fields) must still work — derive as today for those rows.
3. **`readActiveJob`** (used by the #640 close-guard): the job start comes
   from `source.startMs` for file sources.
4. **Auto-prepare dedupe** (`auto-prepare.ts`): file sources only — behavior
   unchanged (no clip runs exist yet).
5. **Desk pending-start matching** (`src/main/desk.ts`): match by run id
   ONLY; the `sourcePath` equality fallback is deleted.
6. **Desk run rows**: the displayed name comes from the manifest's derived
   `sourceName`.
7. **`service.pending()` rows**: same — `sourceName`.
8. **Prompt source names** (`shortlist.ts` / `prep.ts`): the source label
   flows from the manifest (`ShortlistInput` / `PromptAudioRef` carry the
   derived name). For file sources the produced strings are EXACTLY today's
   (the recording file's name, and copy that says "the recording"). The
   clip-run wording ("the stream") arrives with clip runs in CP-5 — plumb
   the label now, change no file-run string.
9. **MCP `highlights_start`** (`src/main/mcp-server.ts`): external behavior
   unchanged in this batch (the discriminated start payload is CP-4). Its
   internal reads of the manifest source follow the new shape.
10. **MCP run rows** (`highlights_runs` / `highlights_status`): the name
    comes from `sourceName`; strings for file runs identical to today.
11. **Export bundle** (`src/main/highlights/export.ts`): the bundle file
    name derives from `sourceName`; identical for file runs.

`HighlightsRunView` gains `sourceName: string` and
`sourceKind: "file" | "twitch-vod"`, derived once from the manifest. (A clip
run would carry `sourcePath: ""` on the view so the desk's path joins keep
working — no clip runs can be created in this batch; do not build creation.)

## The hard constraint

**File-run behavior is byte-identical everywhere user-visible**: UI strings,
MCP tool output, prompt text, export names, run-row names, dedupe behavior.
The existing test suite is the proof. Existing tests that construct manifests
with a `sourcePath` literal will need the v2 shape — that mechanical fixture
update is expected and allowed; do NOT weaken or delete a behavior assertion
to make a test pass. Every existing-test change gets a named reason in your
run report.

## New tests (all must pass; the coordinator red-checks a sample on base)

- A v1 manifest fixture (literal JSON as today's writer produces it) loads
  through the parser AND through the store, upconverted to a file source with
  `startMs` from `startedAtMs`.
- A v2 manifest round-trips (write → read → equal source).
- A manifest with a malformed/missing source is rejected like other invalid
  manifests.
- A file run's prep report contains the `clips` step in its closed/skipped
  state.
- Run-index: an old-format index row (no persisted sourceName) still reads
  with the name derived as today; a new row persists sourceName/sourceKind.

## Out of scope (later batches — do not build)

Creating clip runs or a clips step that does work (CP-5); MCP start payload
discrimination and session start (CP-4); any picker/UI switch-on (CP-6);
session→run linkage. Nothing user-visible changes in this batch.

## House rules

- Repo collab rules: read `docs/collab/WIP.md`, claim the #443 CP-3 row
  BEFORE editing (commit the claim on this branch first), follow
  `docs/collab/AGENT-NOTES.md` (never hand-edit `package.json` /
  `package-lock.json` — flag a needed bump in your report instead; tests use
  the Python helpers under `tests/`).
- Gates before you finish: `npm run typecheck`, `npm run typecheck:packages`,
  `npm run lint` (0 errors), full `npm test` — report exact counts. The suite
  stood at 3,530 tests on main; two standing waived flakes may appear
  (widget-registry browser timeout, rvc-runtime download-progress timeout) —
  name any failure you see, waived or not.
- Commit in logical steps on this branch (`clip-pull/cp-3`). Do NOT push and
  do NOT open a PR — the coordinator audits, pushes, and opens it.
- Write `RUN-REPORT-CP3.md` in the repo root and commit it last: files
  changed, every `sourcePath` grep hit and how it was migrated, every
  existing-test change with its reason, design decisions you had to make
  (name them as disclosures), exact gate counts.
