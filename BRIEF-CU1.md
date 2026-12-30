# BRIEF CU1 — #936 thumbnails.set wrong endpoint (Flash)

Repo: ~/cleanup-wave-20261229 (jay-conquers/stream-cleric), branch `fix/936-thumbnail-upload-endpoint` off current main.

## Fix (root cause verified in issue #936 comments)
In `src/shared/platform/youtube-upload.ts`, `setThumbnail()` builds:
`https://www.googleapis.com/youtube/v3/thumbnails/set`
It must be the media-upload endpoint:
`https://www.googleapis.com/upload/youtube/v3/thumbnails/set`
Everything else in the function (auth header, Content-Type, raw bytes body, videoId param, error surfacing) stays as-is.

## Proving test (required)
Add/extend a test with a fake fetch asserting the request URL used by setThumbnail is the `/upload/` endpoint (and that the body bytes + content type pass through). The test must FAIL on the unfixed code and pass after.

## Gates
Run the repo's full test suite + typecheck (commands from package.json). Report exact commands and results. Commit on the branch; do NOT push or open a PR (coordinator does that after audit).

## Must-nots
No other endpoint changes; no retry-logic changes (#917 behaviour stays); no unrelated refactors.
