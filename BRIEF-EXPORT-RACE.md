# BRIEF — export/publish race + #444 sweep fixes

Two pre-existing defects in shipped Highlights code, surfaced by the multi-stream
design review (design memo section 15). Regression tests for both are ALREADY
WRITTEN and committed on this branch (commit 7a8dee7) and FAIL on the current
code. Your job: make them pass with minimal, surgical production changes.

## Defect 1 — exportRun clobbers a completed publish (src/main/highlights/service.ts)

`exportRun` reads the review once at the top, awaits `copyRunBundle`, then
writes back that stale object:

    await writeReview(dir, { ...review, exportedAt: this.now(), exportBundle: result.bundleName });

If a publish completes during the copy, this write regresses the review from
`published` (with its persisted `publishedVideoId`) back to the stale
`rendered` snapshot — and a later re-publish would upload a DUPLICATE public
video. `publish()` in the same file already does this correctly (its step 5:
persist from a FRESHLY re-read review). Mirror it exactly:

    const fresh = readReview(dir);
    await writeReview(dir, { ...fresh, exportedAt: this.now(), exportBundle: result.bundleName });

Update the comment above the write to say the stamp lands on a fresh re-read
so a concurrent publish (or any other mid-export review write) is never
overwritten by a stale snapshot. Nothing else in `exportRun` changes: the
entry guard, the bundle copy, the error mapping, and the `sweepCleanup()`
call after the write all stay as they are.

## Defect 2 — auto-delete sweep (src/main/highlights/auto-delete.ts)

(a) `sourceBlocked`: a sibling run whose review state is `published` falls
into the `state !== "rendered"` branch and blocks source deletion FOREVER
with the false reason "has not been rendered yet". A published run is
delivered and terminal — it no longer holds the recording. Before the
rendered check, add:

    if (otherReview.state === "published") continue;

with a comment in the file voice explaining that a published run is past
rendered and delivered, so it never blocks. Also extend the `sourceBlocked`
doc comment to state that a published review does not block.

(b) `processRun`: the source rule must be skipped entirely for non-file
sources. A twitch-vod run has no local recording (`sourcePathOf` returns
""), and the sweep currently records a phantom
`{ path: "", sizeBytes: 0, rule: "source" }` deletion for it. Gate the
source block on the source kind:

    if (options.settings.autoDeleteSource && manifest.source.kind === "file" && !hasDeletion(manifest, "source")) {

## Must-nots

- Do NOT modify the tests (tests/highlights-export.test.ts,
  tests/highlights-auto-delete.test.ts) — they are the spec.
- Do NOT change any other behavior: nothing in `publish()`, no retention
  math changes, no `hasDeletion` semantics changes, no manifest or review
  schema changes, no purging of existing cleanup records.
- Production diff stays inside the two named files.

## Gates (run and report honestly)

With ~/node-v22.14.0-darwin-arm64/bin first in PATH:
- `npx vitest run tests/highlights-export.test.ts tests/highlights-auto-delete.test.ts` — all 31 tests pass.
- `npm run typecheck` and `npm run typecheck:packages` — both clean.
- `npm run lint` — no new errors.

## Deliverable

- Write RUN-REPORT-EXPORT-RACE.md at the repo root: per-file what changed
  and the gate results.
- Commit everything (this brief, your report, the two production files) on
  the current branch with a clear message. Do NOT push and do NOT open a PR.
