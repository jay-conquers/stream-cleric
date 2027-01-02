# Brief CP-1-SB1 — send-back fixes from the Ember audit of CP-1 (#443)

The CP-1 build (commit ed9826e, branch clip-pull/cp-1 — already checked out) passed its gates and an independent Ember audit returned PASS WITH NOTES with five findings. Implement exactly these fixes, add/extend tests for each, commit on the same branch, and update RUN-REPORT-CP1.md with a send-back section. Do NOT push or open a PR.

1. **Accounts notice copy (AccountsSection.tsx + its pinned test in tests/settings-screen.test.ts).** The line currently promises a capability that does not exist yet in this build. Reword to preparatory copy: "Log in again to allow making clips from your past VODs when Highlights is ready. Everything else still works." Keep the same data-testid and placement. Update the pinned copy in the test to match.

2. **parseMutedSegments strictness (helix.ts).** Only null/undefined may mean "none reported". A non-array value, or any entry whose offset/duration are not numbers, must make parseArchivedVideo drop the whole row (return null) — never a null or partial segment list. Add tests: `muted_segments: "oops"` drops the video row; `[{offset: "x", duration: 5}]` drops the row; a well-formed list still maps; null still yields mutedSegments: null on a kept row.

3. **Input guards (helix.ts).**
   - createClipFromVod: send `duration: Math.round(input.durationSec)` (whole seconds, like vod_offset). Before requesting, throw a plain local Error when the trimmed title is empty, when editorId/broadcasterId/vodId is empty, or when vodOffsetSec/durationSec is not finite or durationSec rounds below 5 (the API minimum) — name the offending field in the message.
   - getClipDownloads: throw a local Error when editorId or broadcasterId is empty (before any request).
   - getArchivedVideos: when `first` is not finite, fall back to 20 instead of propagating NaN into the query. (The existing [] return for a non-numeric userId stays — it matches the file's listing conventions.)
   Add tests for each guard (no fetch call happens when a guard throws — assert the fetch stub was never called).

4. **No silent zero/empty coercion (helix.ts).**
   - `ArchivedVideo.durationSec` becomes `number | null`: parseTwitchDuration returns null when no h/m/s component matches (keep the exported function, change its return type to `number | null`), and parseArchivedVideo uses that null.
   - `HelixClip` fields become nullable where Twitch may omit them: `vodId: string | null`, `url: string | null`, `createdAt: string | null`, `language: string | null`, `durationSec: number | null`, `viewCount: number | null` — null when absent/wrong-typed, the real value when present. Rows are dropped only when `id` is missing (unchanged).
   Update/extend the parsing tests to pin the null behaviour (missing duration → durationSec: null; a clip row with only an id → all other fields null).

5. **getClipsById contract (helix.ts).** Extend its doc comment to mirror the downloads wording: ids Twitch does not return are absent from the result; match rows by `HelixClip.id`, not by position. Dedupe the input ids (`[...new Set(list)]`) in BOTH getClipsById and getClipDownloads before chunking. Add a test that duplicate ids produce one request slot and no duplicated output rows.

Gates: typecheck x2 clean, lint 0 errors, the three touched test files green, and the full suite green except the standing waived flakes (widget-registry browser timeout; rvc-runtime download-progress timeout). Report exact counts in the updated run report.
