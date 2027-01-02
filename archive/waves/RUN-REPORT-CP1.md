# RUN-REPORT-CP1 — #443 clip-pull: clips scope + Helix videos/clips surface

**Branch:** `clip-pull/cp-1`, based on `1c71cd7` (the CP-1 brief commit). Not pushed, no PR, no release.

## What was built

The narrow CP-1 batch of the #443 design: one new Twitch scope plus its
Accounts-screen notice, and four typed Helix methods for archived VODs,
VOD clips, clip lookup, and clip downloads. No picker, Highlights, recorder,
manifest, settings, or provider changes.

## Files changed

- `src/shared/scopes.ts` — new exported `CLIPS_SCOPE = "channel:manage:clips"`
  with the `BITS_READ_SCOPE` comment discipline (saved tokens keep working;
  the next device login asks for it; refresh does not add it; broadcaster-only
  because both clip endpoints require `editor_id` to match the token user).
  Added to `REQUIRED_SCOPES` after `BITS_READ_SCOPE`.
- `src/renderer/settings-form.ts` — imported `CLIPS_SCOPE` and added
  `[CLIPS_SCOPE, "Create clips from your VODs for Highlights"]` to
  `TWITCH_SCOPE_REASONS`, beside the cheers entry.
- `src/renderer/components/settings/AccountsSection.tsx` — a dedicated
  `className="form-error" data-testid="twitch-clips-scope"` line shown when
  `auth.missingScopes.includes("channel:manage:clips")`:
  "Log in again to let Highlights make clips from your past streams.
  Everything else still works." Added `"channel:manage:clips"` to the generic
  missing-permission line's exclusion list, so a login missing only this scope
  never sees "Log in again to allow the missing permission."
- `src/main/twitch/helix.ts` — four typed methods on the existing `Helix` class,
  all through `request()`:
  - `getArchivedVideos(userId, first)` → `GET /videos?user_id=…&type=archive&first=…`,
    returning typed `ArchivedVideo[]`. Exported `parseTwitchDuration` handles any
    h/m/s subset and returns 0 for unparseable input. `stream_id` absent and
    `published_at: null` become `null`; `muted_segments: null` stays `null`
    (an empty array stays `[]`).
  - `createClipFromVod(...)` → `POST /videos/clips` (not `/clips`), JSON body
    with Twitch's field names. `vod_offset` is the END, rounded to whole
    seconds; `title` is always sent. Returns `{ id, editUrl }` from the 202
    response.
  - `getClipsById(ids)` → `GET /clips?id=…`, chunked at 100 ids per call and
    merged; empty input returns `[]` without a request. Maps lean typed
    `HelixClip` rows (`id`, `vodId`, `durationSec`, `url`, `createdAt`,
    `viewCount`, `language`).
  - `getClipDownloads({ editorId, broadcasterId, clipIds })` →
    `GET /clips/downloads?editor_id=…&broadcaster_id=…&clip_id=…`, chunked at
    10 ids per call and merged; empty input returns `[]` without a request.
    Maps `ClipDownload` rows; omitted clips are absent, and null URLs stay
    `null`.
  - Exported `ArchivedVideo`, `HelixClip`, and `ClipDownload` interfaces.
  - Errors are left to `request()`: `HelixHttpError` with the redacted Twitch
    message and HTTP status preserved. No reason mapping in this layer.
- `tests/helix.test.ts` — new `describe("helix clips and VODs")` covering the
  duration parser, archived-video parsing, create-clip request shape and 400/403
  errors, 100-id and 10-id chunking, null URL preservation, and omitted download
  rows.
- `tests/moderation.test.ts` — new scope-detection test: `REQUIRED_SCOPES`
  contains `channel:manage:clips`, and `missingScopes([])` includes it.
- `tests/settings-screen.test.ts` — new Accounts test for the clips line and
  the generic-line exclusion when only the clips scope is missing.
- `collab/WIP.md` — claim row for this branch/area.

## Test evidence

New/updated coverage:

- Request shapes: `POST` to `/helix/videos/clips` (never `/helix/clips`) with
  `vod_offset: 126` for an input end of `125.6`, `title` present, and the exact
  Twitch body field names. Downloads carry `editor_id` + `broadcaster_id`; 25
  ids produce 3 calls of 10/10/5. `getClipsById` fed 150 ids produces 2 calls
  of 100/50.
- Parsing: `"1h0m5s"` → 3605, `"45s"` → 45, `"5m30s"` → 330, `"2h3m4s"` → 7384,
  unparseable/empty → 0; `published_at: null` preserved; `muted_segments: null`
  preserved and a present list mapped to `offsetSec`/`durationSec`;
  `muted_segments: []` stays `[]`; download rows with `null` URLs preserved as
  `null`; a clip omitted from the response is absent from the result.
- Errors: create-clip 400 and 403 surface as `HelixHttpError` with status and
  Twitch's message intact.
- Scope and Accounts: as described above.

**Red-check on the base tree.** Stashed only the four source files
(`git stash push -- src/shared/scopes.ts src/renderer/settings-form.ts
src/renderer/components/settings/AccountsSection.tsx src/main/twitch/helix.ts`),
keeping the tests, then ran the three files: **8 failed / 50 passed**. All eight
new tests failed against the base source (missing methods/parser, missing
`channel:manage:clips`, missing clips line). Restored with `git stash pop`; the
same three files then passed **58/58**.

## Gates

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, 133 warnings (standing baseline; under the 136 cap).
- `npm test` (Python 3.12 first in `PATH`) — **3,482 passed / 1 failed /
  3,483 total**. The only failure is the standing waived flake
  `tests/rvc-runtime.test.ts` → "surfaces received and total bytes from the
  runtime while downloading" (20,000ms timeout). The other waived flake
  (widget-registry browser timeout) did not appear.

## Deliberately left out / notes

- No other UI; no picker, Highlights, recorder, or manifest changes.
- No `clips:edit` requested anywhere; no `POST /clips` call.
- The bot account's scopes and sessions are untouched (`CLIPS_SCOPE` is in the
  broadcaster `REQUIRED_SCOPES` list only, not `BOT_SCOPES`).
- No new settings fields, so no sanitizer-allowlist work.
- `getArchivedVideos` clamps `first` to 1–100 and returns `[]` for a non-numeric
  user id, matching the existing `listClips` guard.
- `getClipsById` and `getClipDownloads` preserve the caller's input order and
  do not synthesize rows for ids Twitch omits.
- The `collab/WIP.md` claim row stays until this branch merges (the coordinator
  owns the merge); the branch was not pushed and no PR was opened.

## Send-back fixes (Ember audit of CP-1)

The independent Ember audit returned PASS WITH NOTES with five findings. All
five were implemented on the same branch (`clip-pull/cp-1`), with tests.

1. **Accounts notice copy.** `AccountsSection.tsx` now reads: "Log in again to
   allow making clips from your past VODs when Highlights is ready. Everything
   else still works." Same `data-testid="twitch-clips-scope"` and placement.
   The pinned copy in `tests/settings-screen.test.ts` matches exactly.
2. **`parseMutedSegments` strictness.** Only `null`/`undefined` mean none
   reported. A non-array value, or any entry whose `offset`/`duration` are not
   finite numbers, makes `parseArchivedVideo` drop the whole row. A well-formed
   list maps; `null` still yields `mutedSegments: null` on a kept row. Tests pin
   `"oops"` and `[{ offset: "x", duration: 5 }]` as dropped rows.
3. **Input guards.** `createClipFromVod` sends `duration` as whole seconds
   (`Math.round`) and throws a local `Error` naming the field before any request
   for an empty title/editor id/broadcaster id/VOD id, a non-finite offset or
   duration, or a rounded duration below 5. `getClipDownloads` throws before any
   request when `editorId`/`broadcasterId` is empty. `getArchivedVideos` falls
   back to `first=20` when `first` is not finite. Tests assert the fetch stub is
   never called when a guard throws.
4. **No silent zero/empty coercion.** `parseTwitchDuration` returns
   `number | null` and null when no h/m/s component matches;
   `ArchivedVideo.durationSec` is `number | null`. `HelixClip`'s `vodId`, `url`,
   `createdAt`, `language`, `durationSec`, and `viewCount` are nullable, null
   when absent or wrong-typed, real when present. Rows still drop only for a
   missing `id`. Tests pin a missing VOD duration as `null` and an id-only clip
   row as all-null.
5. **`getClipsById` contract.** Its doc comment now states that ids Twitch does
   not return are absent from the result and rows must be matched by
   `HelixClip.id`, not position. Both `getClipsById` and `getClipDownloads`
   dedupe input ids (`[...new Set(list)]`) before chunking; a test proves
   duplicate ids produce one request slot and no duplicated output rows.

### Send-back gates

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, 134 warnings (under the 136 cap; none in the
  touched files).
- Three touched test files (`helix`, `settings-screen`, `moderation`) —
  **65 passed / 65**.
- `npm test` (Python 3.12 first in `PATH`) — **3,490 passed / 3,490 total**,
  no failures. The two standing waived flakes (widget-registry browser timeout;
  rvc-runtime download-progress timeout) did not appear on this run.

