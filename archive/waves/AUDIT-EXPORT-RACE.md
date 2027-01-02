# AUDIT REQUEST — read-only review, do NOT edit any file

You are auditing a small fix on the branch `fix/export-publish-race` in this
checkout. The production diff is:

    git diff 4ad1296..HEAD -- src/

(You may also read the surrounding code in src/main/highlights/service.ts and
src/main/highlights/auto-delete.ts, and the regression tests in
tests/highlights-export.test.ts and tests/highlights-auto-delete.test.ts.)

## What the change is intended to do

1. `exportRun` (service.ts): the export stamp (`exportedAt`/`exportBundle`)
   must be written from a freshly re-read review, never from the snapshot read
   at the top of the function, so a publish that completes mid-export cannot
   be regressed from `published` back to `rendered` (which would lose the
   persisted video id and allow a duplicate public upload on re-publish).
2. `sweepAutoDelete` (auto-delete.ts): (a) a sibling run whose review state
   is `published` must not block source-recording deletion — it is delivered
   and terminal; (b) the source-deletion rule must not run at all for
   non-file (twitch-vod) sources, which have no local recording (their
   source path is the empty string, and the sweep previously recorded a
   phantom deletion for that empty path).

## Your task

Audit the diff against that intent and against the surrounding code. Look
for: any path where the export write can still clobber a concurrent review
write; any state a sibling review can be in that the reference check now
handles wrongly (consider every ReviewState: draft, in-review, approved,
rendered, published, and a missing/corrupt review); any way the source rule
can still record or act on an empty path; regressions to the #444 behavior
pinned by the existing tests; and anything the diff changes beyond the stated
intent.

Write your verdict to AUDIT-EXPORT-RACE-VERDICT.md at the repo root: PASS,
PASS WITH NOTES, or FAIL, with each finding classified Blocker / Major /
Minor and tied to a file and line. Do not edit any other file. Do not commit.
