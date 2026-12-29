# SENDBACK — PR1 (fix/publish-thumbnails): one gap in the pre-change transition

Coordinator audit of de4a823: #916, #917, and the rest of #912 verified against the brief — the listing rewrite, retry/backoff/logging, error detail, quad midpoints, VOD pair generation, shortfall note, view wiring, publish fallback, and export addition are all correct. One defect remains:

## The gap: `chooseVodThumbnail` breaks VOD picks on pre-change draft runs

Your transition story covers pre-change runs in the view (shared-pair fallback when `vodThumbnailOptions` is absent) and at publish (legacy file fallback). It misses `chooseVodThumbnail` (single-source, `src/main/highlights/service.ts`): the new refusal fires whenever `thumbnails/vod-<option>.jpg` is missing — including a run generated BEFORE this change, whose thumbnails exist only as the shared pair. On such a run (still in draft/in-review), the picker shows the legacy options but every pick is refused with "The VOD thumbnail options have not been generated", which is also factually wrong for that run — its options WERE generated, in the old shape.

## Required fix

In the single-source branch of `chooseVodThumbnail`, distinguish the two cases using the review record:

- **Post-change generation happened** (the record carries `thumbnailOptionsNote`, or vod pair files were expected): keep today's refusal when the vod file is missing.
- **Pre-change run** (no `thumbnailOptionsNote` on the record AND no vod pair files exist): accept the pick when the legacy shared file `thumbnails/<option>.jpg` exists — the same fallback publish already uses. Refuse only when neither file exists, with the existing message.

Add a proving test in `tests/highlights-review-service.test.ts`: a pre-change-shaped run (shared pair on disk, no vod files, no note) accepts a VOD pick; a post-change shortfall run (note on the record, no vod files) still refuses. The first must fail on the current branch code.

Nothing else changes. Re-run typecheck, lint, and the focused test files you touched; commit on `fix/publish-thumbnails`; append the outcome to RUN-REPORT-PR1.md. Do not push, do not open a PR.
