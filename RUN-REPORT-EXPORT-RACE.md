# Run report — export/publish race + #444 sweep fixes

**Branch:** `fix/export-publish-race` (base `7a8dee7`, the commit that added the red regression tests)
**Status:** implemented, gates run, committed on the branch. Not pushed; no PR; no release.

## What changed

Two pre-existing Highlights defects, one surgical fix each. The production diff is
confined to the two files named in the brief; the regression tests were not touched.

### `src/main/highlights/service.ts` — `exportRun` no longer clobbers a completed publish

`exportRun` read the review once at the top and wrote the export stamp back from that
same stale snapshot after `copyRunBundle` returned. A publish completing during the
copy regressed the review from `published` (with its persisted `publishedVideoId`)
back to `rendered`, which would let a later re-publish upload a duplicate public
video.

The write now mirrors `publish()`'s step 5: it re-reads the review immediately before
writing and spreads the fresh object, so the `exportedAt` / `exportBundle` stamp lands
on top of whatever the newest persisted state is. The comment above the write now says
the stamp lands on a fresh re-read, so a concurrent publish (or any other mid-export
review write) is never overwritten by a stale snapshot.

Nothing else in `exportRun` changed: the entry guard, the bundle copy
(`copyRunBundle` still receives the top-of-method `review`), the error mapping, and
the `sweepCleanup()` call after the write are untouched. `publish()` was not modified.

### `src/main/highlights/auto-delete.ts` — sweep source rules

- **`sourceBlocked` (published siblings):** a sibling run whose review is `published`
  previously fell into the `state !== "rendered"` branch and blocked source deletion
  forever with the false reason "has not been rendered yet". A published run is past
  rendered and delivered — it no longer holds the recording — so the loop now skips a
  `published` review before the rendered check, with an in-file comment saying why.
  The `sourceBlocked` doc comment was extended to state that a published review does
  not block.
- **`processRun` (non-file sources):** the source rule is now gated on
  `manifest.source.kind === "file"`. A twitch-vod run has no local recording
  (`sourcePathOf` returns `""`), and the sweep used to record a phantom
  `{ path: "", sizeBytes: 0, rule: "source" }` deletion for every VOD run on every
  sweep. The intermediates rule, the retention math, `hasDeletion`, and the manifest /
  review schema are unchanged.

## Tests

The two committed regression suites were the spec and were not modified:

- `tests/highlights-export.test.ts` — "export racing a publish (export/publish race)"
  fails on the base code (`expected 'rendered' to be 'published'`) and passes after
  the fix: the export stamp lands, the state stays `published`, and
  `publishedVideoId` / `publishedAt` survive.
- `tests/highlights-auto-delete.test.ts` — "does not block source deletion on a
  published sibling run" (base: the source survives with the false not-rendered skip)
  and "records no phantom source deletion for VOD-only runs" (base: the phantom
  `{ path: "", rule: "source" }` entry) both pass after the fix.

Base-tree run before the change: **3 failed / 28 passed (31)** in the two files.
After the change: **31 passed (31)**.

## Gates

Run in this checkout with `~/node-v22.14.0-darwin-arm64/bin` first in `PATH`
(node v22.14.0):

- `npx vitest run tests/highlights-export.test.ts tests/highlights-auto-delete.test.ts`
  — **31 passed / 31**.
- `npm run typecheck` — clean (exit 0).
- `npm run typecheck:packages` — clean (exit 0).
- `npm run lint` — **0 errors, 135 warnings** (under the 136 ratchet; neither touched
  file appears in the warning list, so no new warning).
- `npm test` — **3,719 passed / 1 failed, 3,720 total**. The only failure is
  `tests/rvc-helper.test.ts` → "character voice helper" → "does not wire the helper
  into speech or the page", the documented environment artifact of this Mac's
  `python3` 3.9.6 (the helper's annotations need 3.10+; the same suite is green under
  Python 3.12, per the v0.44.0 handoff entry and `RUN-REPORT-633.md`). It is unrelated
  to this change: the suite spawns the Python helper and touches neither Highlights
  file. Every Highlights suite, including both regression suites, passed.

## Deliberately left out

- No push, no PR, no release, no version bump, no CHANGELOG edit.
- `publish()` untouched; no retention math, `hasDeletion` semantics, manifest or review
  schema changes; no purging of existing cleanup records.
- No test edits: the committed regression tests are the spec.

## Coordinator addendum (audit + touch-up)

- Coordinator audited the full production diff line-by-line against the brief:
  exactly the specified changes, tests untouched, no scope creep.
- Independent Ember audit of the final diff (meta/muse-ember-1.1, cold,
  read-only; verdict file AUDIT-EXPORT-RACE-VERDICT.md): **PASS WITH NOTES** —
  0 Blockers, 0 Majors, 5 Minors, all residuals of pre-existing patterns
  (non-atomic read-modify-write shared with publish itself; corrupt-state
  handling) requiring in-flight-write timing coincidences or crafted/corrupt
  on-disk state. Not a send-back.
- Coordinator touch-up (this commit, two lines, closing Ember Minor 2 — the
  one minor inside this defects own class): the sweep source-rule gate now
  also requires a non-empty source path, so even a crafted manifest claiming
  kind "file" with path "" cannot record a phantom {path:""} deletion; and
  the export comment no longer overclaims for writes still in flight
  (Ember Minor 1 wording).
- Coordinator gates on the final tree: targeted suites repeated, typecheck x2,
  lint, and the full suite with Python 3.12 first in PATH (see the wave
  handoff for numbers).
