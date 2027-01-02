# Brief MS-1 — Manifest v3: a run gains `sources[]` (issue #753, Batch 1 of 8)

You are building Batch MS-1 of Stream Cleric issue #753, "Highlights:
multi-stream compilation reels", in the checkout ~/multi-stream-wave on
branch `multi-stream/ms-1` (base: main @ f6f25bb). Read `collab/README.md`,
`collab/CONTEXT.md`, and the newest `collab/HANDOFF.md` entries first, and
add your branch + area to `collab/WIP.md` before coding (repo AGENTS.md).

This batch is the foundation for compilations: the job manifest goes from
one source to an array of keyed sources. **Nothing user-visible changes,
and no multi-source behavior is built yet** — every run created in this
batch still has exactly one source. Later batches (per-source prep, the
pool, multi-source clips/render, MCP forms) build on these types; they are
NOT part of this brief.

## The changes

### 1. Types — `src/shared/highlights.ts`

- Add:
  ```ts
  /** One source of a run, keyed for artifact paths, picks, and candidate ids. */
  export interface RunSource {
    /** Stable within the run: "s1", "s2", … in the order the user chose them. Never reused or renumbered. */
    key: string;
    source: JobSource; // the existing file | twitch-vod union, unchanged
  }
  ```
- `JobManifest`: `version: 3`; **replace** `source: JobSource` with
  `sources: RunSource[]`; add the additive optional field
  `noTranscriptSources?: string[]` (source keys whose transcription
  degraded — the per-source degradation *behavior* is a later batch; this
  batch only carries the field through the type and the parser so it can
  never be silently dropped).
- `HighlightsRunView`: add `sourceNames: string[]` and
  `sourceCount: number` (additive). `sourceKind` keeps its current type
  and carries the first source's kind; `sourcePath` keeps its current
  meaning (the first source's path, "" for a vod-first run).
- `HighlightsRunIndexRow`: `sourceKind` gains `"multi"`; add
  `sourceCount?: number`.

### 2. Naming — `src/main/highlights/source.ts` (the seam goes plural, it does not fork)

- Keep the four existing per-`JobSource` helpers (`sourceNameOf`,
  `sourceTitleOf`, `sourcePathOf`, `sourceStartMsOf`) with **exact**
  current semantics.
- Add `sourceDisplayName(source: JobSource): string` — the name run-level
  naming uses: for a file source, the recording's file name; for a
  twitch-vod source, the bound snapshot's `title` when present, otherwise
  the VOD's date (YYYY-MM-DD from `vodCreatedAtMs`, formatted the way the
  existing clip-title date formatting does it) — **never the raw vodId**.
- Add `sourcesOf(manifest: JobManifest): RunSource[]` — the one derivation
  of a manifest's sources.
- Add `primarySourceOf(manifest: JobManifest): JobSource` —
  `sources[0].source`, the wrapper for consumers that only ever see
  single-source runs in this batch.
- Add `sourceNamesOf(manifest): string[]` (each source's display name, in
  order) and `runSourceLabel(manifest): string` — one source → its display
  name; more than one → `"<first display name> + <N-1> more streams"`.

### 3. Parser and store — `src/main/highlights/job-store.ts`

- `parseManifest` accepts versions **1, 2, and 3**:
  - v1 upconverts exactly as today, then wraps: `sources: [{ key: "s1", source }]`.
  - v2: `parseSource(row.source)` as today, wrapped the same way.
  - v3: `row.sources` must be an array of length ≥ 1; every member an
    object with a non-empty string `key` and a `source` that passes the
    existing `parseSource`; **duplicate keys fail the whole parse**
    (return null), as does any malformed member or an empty array — a
    bad v3 manifest reads as absent/corrupt through the existing seams,
    never as a half-run.
  - The rebuild returns `version: 3` and carries `noTranscriptSources`
    when present (present-but-not-an-array-of-strings fails the parse,
    consistent with how malformed `cleanup`/`report` are treated).
  - Nothing writes v1/v2 again; there is no on-disk sweep migration.
- `createRun(source: JobSource)` keeps its signature and writes a v3
  manifest with the source wrapped as `s1`. (Plural run creation is a
  later batch.)
- `viewFromManifest`: `sourcePath`/`sourceKind` from the primary source
  via the seam; `sourceName` = `runSourceLabel(manifest)`; add
  `sourceNames` and `sourceCount`. Everything else unchanged.
- `closeClipsForSource` generalizes to
  `closeClipsForSources(sources: RunSource[], steps)`: the clips step is
  closed (same `CLIPS_CLOSED_DETAIL`) **only when no source is
  twitch-vod**. Update both call sites (the reconcile path in this file
  and `runner.ts`) to the plural form.

### 4. Every `manifest.source` consumer moves to the seam

Removing the field makes the compiler enumerate the sites. Resolve every
one through `sourcesOf` / `primarySourceOf` / the naming helpers —
**no consumer keeps a private derivation from the manifest**, and
single-source behavior stays exactly as today. The known direct readers
include: `runner.ts` (the source step's vod branch ~line 527; the clips
step's broadcaster/muted/duration reads ~lines 857–867; the
`closeClipsForSource` call ~line 1297), `service.ts` (~lines 846–847
clip pick states, ~1082 upload game name, ~1121 VOD identification,
~1316–1320 review picks, plus the publish/metadata/thumbnail paths),
`run-index.ts` (~line 47), `auto-delete.ts` (the source-path reference
check — keep its single-source semantics via the primary source; the
per-source generalization is a later batch, do NOT build it),
`auto-prepare.ts` (dedupe path), and any others the compiler surfaces
(proposal/brains, MCP, sessions/start paths).

**Explicitly out of scope for this batch:** per-source prep loops,
`sources/<key>/` artifact layout, selection/candidate `sourceKey`, the
pool, session multi-run membership, MCP changes, renderer changes beyond
what the view type forces. If a step's body branches on source kind, it
branches on the **primary** source exactly as it does today.

### 5. Run index — `src/main/highlights/run-index.ts`

- `runIndexRow`: a single-source run's row is byte-identical to today
  (`sourceNameOf`, its kind, no `sourceCount` key). A multi-source run's
  row carries `sourceName = runSourceLabel(manifest)`,
  `sourceKind: "multi"`, and `sourceCount`.
- `storedRow`: accept `"multi"` as a stored kind (today unknown kinds
  coerce to `"file"` — keep that coercion for anything else); keep
  `sourceCount` only when it is a positive integer, omitted otherwise
  (existing tests pin the exact key sets of single-source rows — they
  must not gain a key). `sameRow` compares `sourceCount` too. Rows
  written before this change (no `sourceCount`) parse as absent.

### 6. Close-guard — `src/main/highlights/job-state.ts` (`readActiveJob`)

- Generalize the post-report activity test: today only a `running`
  **clips** step counts a reported run as active. Change it to **any**
  step record with status `running` (the `isHeartbeatLive` precedent in
  `runner.ts`). Preserve the surrounding logic exactly: a run with no
  report is active unless the index already finished it; the
  any-step-running case bypasses both the report check and the index
  check, the way the clips case does today.
- `ActiveJob.sourceName` uses `runSourceLabel(manifest)`.

### 7. Export naming — `src/main/highlights/export.ts`

- `exportBasename` now picks `Pick<JobManifest, "createdAt" | "sources">`.
  Single-source output is byte-identical to today. For a multi-source
  run the basename is the first source's stem + ` +<N-1>` appended after
  the slug, per the design example: `2026-12-20-stream +6`. The stem
  derives from the first source's display name (§2).

## Tests

- Convert the v2 manifest literals in the highlights test files (about
  twelve files construct them) to the v3 shape:
  `version: 3, sources: [{ key: "s1", source: X }]`.
- `tests/highlights-manifest-v2.test.ts`: keep the v1/v2 parse coverage —
  it now asserts upconversion **to v3**; add v3 cases: a valid
  multi-source manifest parses with keys intact; empty `sources` → null;
  duplicate keys → null; a malformed member → null; manifests written by
  the store are v3; `noTranscriptSources` survives a parse/write round
  trip (the heartbeat rebuild must not drop it).
- New coverage for: the multi run-index row (kind `"multi"`,
  `sourceCount` stored and compared; an old row without it parses);
  `readActiveJob` returning a run whose **render** step is `running`
  under a finished report (this test must fail against the old
  clips-only test — it is the proving test for §6), and a reported run
  with nothing running staying inactive; the multi export basename; the
  view's `sourceNames`/`sourceCount` and the multi label.
- Tests that pinned a vod run's `sourceName` to the raw vodId are
  updated to the §2 derivation (title, else date) — that naming change
  is deliberate; list every such test you touched in your run report.

## Gates (all must pass before you call this done)

- `npm run typecheck` and `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, warnings ≤ 136 (the CI ratchet).
- `npm test` — full suite green (baseline at f6f25bb: ~3,720 tests).

Commit WIP at milestones on `multi-stream/ms-1`. Do not push and do not
open a pull request — the coordinator audits, pushes, and opens the PR.
In your final report: files changed, tests added/updated (including the
vodId-naming list), gate results with test counts, and anything you had
to decide that this brief did not specify.
