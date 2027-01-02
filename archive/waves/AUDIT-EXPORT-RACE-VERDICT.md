# Audit verdict — export/publish race (`fix/export-publish-race`)

## Verdict: PASS WITH NOTES

Blockers: 0 · Majors: 0 · Minors: 5 (all residuals below; none is reachable through ordinary app flows, and none contradicts the stated intent for app-reachable states).

Scope audited: `git diff 4ad1296..HEAD -- src/` (2 files, 3 hunks), against
`src/main/highlights/service.ts`, `src/main/highlights/auto-delete.ts`, and the
regression/pinned tests in `tests/highlights-export.test.ts` and
`tests/highlights-auto-delete.test.ts`. Evidence run by this audit:
`npx vitest run tests/highlights-export.test.ts tests/highlights-auto-delete.test.ts`
→ 31 passed / 31.

## Intent check

1. **Export stamp from a fresh read** — met for a publish that lands during the
   bundle copy: `src/main/highlights/service.ts:975` re-reads the review after
   `copyRunBundle` returns (`:969`) and stamps that object at `:976`, mirroring
   the pre-existing publish pattern at `:1043-1055`. Regression test
   `tests/highlights-export.test.ts:242-270` passes (state stays `published`,
   `publishedVideoId`/`publishedAt` survive, stamp lands).
2. **Published sibling does not block** — met for a normally-published sibling:
   `src/main/highlights/auto-delete.ts:190` continues before the
   not-rendered check (`:191`) and the not-exported check (`:194`). Test at
   `tests/highlights-auto-delete.test.ts:346-365` passes.
3. **Source rule never runs for non-file sources** — met for twitch-vod runs:
   the `manifest.source.kind === "file"` gate at `auto-delete.ts:75` is the
   only path to `deleteSource` (single call site `:78` → `:133`). The
   intermediates rule (`:71-73`) still runs for VOD runs, as intended. Test at
   `tests/highlights-auto-delete.test.ts:367-396` passes.

Nothing beyond intent changed in `src/`: no retention math, `hasDeletion`
semantics, schema, entry-guard (`service.ts:955`), or `publish()` changes.
Pre-existing phantom `{path: "", rule: "source"}` records already stored in old
manifests are not purged by this diff; the kind gate stops new ones.

Sibling-state table (`auto-delete.ts:183-196`, report present, file source):

| Sibling review | New behavior | Correct? |
| --- | --- | --- |
| `draft` / `in-review` / `approved` | blocks, "has not been rendered yet" (`:191-192`) | yes — still needs the recording |
| `rendered`, no `exportedAt` | blocks, "has not been exported yet" (`:194-195`) | yes |
| `rendered` + `exportedAt` | does not block (falls through) | yes (pre-existing) |
| `published` | does not block (`:190`), regardless of `exportedAt` | yes |
| missing file | does not block (`:187`) | pre-existing #444 pin (`tests/highlights-auto-delete.test.ts:289-301`) |
| corrupt/malformed | does not block (`:187`, `:202-209`) | pre-existing — see Minor 4 |

#444 regression pins all still pass, including: unexported runs ineligible
(`tests/highlights-auto-delete.test.ts:213-220`), retention window
(`:241-257`), no-report and rendered-unexported blocks (`:259-287`), re-skip
dedupe (`:303-316`), missing-source size-0 record (`:318-327`), and
intermediates-once (`:329-342`).

## Findings

### Minor 1 — Export read-modify-write is fresh but not atomic; a publish whose durable write is still in flight at the fresh read can still be regressed (narrowed, pre-existing pattern)

`src/main/highlights/service.ts:975-976` with `src/main/highlights/review.ts:31-34`
and `src/shared/durable-write.ts:113-141,167-209`.

`readReview` (`service.ts:975`) is synchronous, and the write is enqueued
synchronously right after, so no other JS can interleave between them. But the
enqueued write executes asynchronously on the threadpool (mkdir/open/write/
fsync/chmod/rename, `durable-write.ts:239-252`). If a publish's final write
(`service.ts:1047`) has been enqueued but its rename has not yet landed when the
export fresh-reads, the export reads the pre-publish `rendered` file, enqueues
second, and executes second — regressing `published` → `rendered` and losing
`publishedVideoId`, the exact harm the fix targets. A rarer variant: if the
publish job is still queued behind a third write when the export enqueues,
coalescing replaces the queued publish payload with the export bytes
(`durable-write.ts:127-136`), so the publish resolves without ever persisting
`published`. Symmetrically, a publish that fresh-reads before the export rename
lands can overwrite the `exportedAt` stamp (lost cleanup, no duplicate upload).

Why Minor, not blocking: the specified defect — a publish completing (its write
landed) during the bundle copy — is fixed; the residual window shrinks from the
whole copy to one small durable write, requires the publish's final write to be
in flight at that instant, and is identical in the pre-existing publish pattern
this diff mirrors (`service.ts:1046`). Closing it fully needs a serialized
per-run read-modify-write (lock or merge at write time inside the lane), which
is out of this diff's mandated scope. Note the comment at `service.ts:970-974`
("is never overwritten") slightly overclaims for in-flight writes.

### Minor 2 — An empty path can still be recorded if a manifest claims `kind: "file"` with `path: ""`

`src/main/highlights/auto-delete.ts:75,134,141,144-146`; enabled by
`src/main/highlights/job-store.ts:113` (and v1 upconvert `:72-74`), which accept
any string for a file path — unlike `vodId` at `:118`, non-empty is not required.

The `kind === "file"` gate stops twitch-vod phantoms, but a file manifest with
an empty path passes the gate: `sourcePathOf` returns `""`
(`src/main/highlights/source.ts:27-29`), `fs.existsSync("")` is false (verified),
so `auto-delete.ts:145` records the same phantom `{path: "", sizeBytes: 0,
rule: "source"}` deletion (or a `{path: ""}` skip at `:141` when blocked; VOD
siblings also match the empty path at `:182`). No file is ever deleted — the
`existsSync` gate precedes `rmSync` at `:155` — so the harm is a bogus cleanup
record that then suppresses the source rule via `hasDeletion` (`:90-92`).
Reachable only via a crafted/corrupt on-disk manifest; app flows supply a real
dialog path or the twitch-vod kind. Closing it: also require a non-empty source
path at `auto-delete.ts:75`, or reject `""` in `parseSource`.

### Minor 3 — `published` sibling with no report still blocks (report check precedes the published continue)

`src/main/highlights/auto-delete.ts:183-185` runs before the published continue
at `:190`, so a sibling in state `published` with no manifest report blocks
forever as "still going", against the unconditional wording at `:188-190`.
Unreachable through app flows: `published` is only written for a completed
rendered run (`service.ts:1018,1047-1055`), which carries a report, and a
malformed report makes `store.read` return null so the sibling is skipped
entirely (`job-store.ts:82-85` → `auto-delete.ts:180-181`). Same corrupt-state
class: `parseReview` accepts `published` with no `publishedVideoId`
(`src/shared/highlights-review.ts:165-166` — both fields independently
optional), and the sweep treats it as delivered; a hand-corrupted review could
thus clear a sibling that was never actually uploaded.

### Minor 4 — Corrupt sibling review is treated as no review and does not block (pre-existing, unchanged by this diff)

`src/main/highlights/auto-delete.ts:186-187` and `:202-209`.

Missing and malformed are indistinguishable here (`parseReview` null → continue).
A sibling genuinely still in `draft`/`in-review`/`approved` whose `review.json`
is corrupt would not hold the recording, and the sweep could delete the source
it still needs — while the service side reads that same corrupt file as a fresh
`draft` (`src/main/highlights/review.ts:22-29`). This is the pre-existing #444
choice for missing reviews (pinned at `tests/highlights-auto-delete.test.ts:289-301`),
unchanged by the diff, and app writes are atomic rename (`durable-write.ts:239-252`),
so corruption requires external damage. Recorded for completeness against the
"missing/corrupt" probe; not a diff regression.

### Minor 5 — Export fresh read maps a missing/corrupt review to a stamped `draft`

`src/main/highlights/service.ts:975-976`; `src/main/highlights/review.ts:22-29`.

`readReview` never throws: a missing/corrupt file reads as `defaultReview()`
(state `draft`, empty lines, no thumbnail/clip/publish fields). If the review
vanishes or corrupts between the entry guard (`service.ts:954-955`, state must
be `rendered`) and the fresh read, the export writes `draft` + `exportedAt` +
`exportBundle`, dropping the other fields, and the immediately following
`sweepCleanup()` (`:978`) keys eligibility only on `exportedAt` being a number
(`auto-delete.ts:66`) — so intermediates (and, retention permitting, the source)
could be deleted for a `draft` run. No app writer can move a run out of
`rendered` mid-export except publish (reject only fires from `in-review`/
`approved`, `src/shared/highlights-review.ts:108-110`; the other writers at
`service.ts:1274-1296` preserve state), so this needs external deletion/
corruption racing the copy. The old snapshot-based write behaved better in this
narrow corrupt case; the publish case in Minor 1's scope is unaffected.

## Bottom line

The diff does exactly what the brief/intent specify, in both files, with no
scope creep and no #444 regressions (31/31 in the two suites). The five minors
are residuals of pre-existing patterns (non-atomic read-modify-write shared by
every `writeReview` caller; parser acceptance of empty file paths; corrupt-state
handling) that require in-flight-write timing coincidences or crafted/corrupt
on-disk state. None blocks accepting this change as fixing the stated defects.
