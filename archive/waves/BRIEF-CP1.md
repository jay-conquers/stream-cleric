# Brief CP-1 — #443 clip-pull: clips scope + Helix videos/clips surface

You are building Batch CP-1 of the approved #443 design v2 (highlights-clip-pull-design-2026-12-25.md, in the wave papers — read §3, §7, §8, §9, §10 CP-1 row before starting if available to you; the obligations below are complete on their own). Branch `clip-pull/cp-1` is already checked out. Commit WIP at milestones on this branch. Do NOT push and do NOT open a pull request — the coordinator does that after audit.

## Scope of this batch (nothing more)

### 1. The clips scope (src/shared/scopes.ts)
- Add `export const CLIPS_SCOPE = "channel:manage:clips";` with the same comment discipline as `BITS_READ_SCOPE`: a saved token without it keeps working; the next device login asks for it; refresh does not add it. Say in the comment what it is for (creating clips from VODs for Highlights, broadcaster account only).
- Add `CLIPS_SCOPE` to `REQUIRED_SCOPES` (this is the broadcaster login list — correct, per the design: Create Clip From VOD and Get Clips Download require editor_id to match the token user, so only the broadcaster token can ever work; the bot account never gets this scope).
- In `src/renderer/settings-form.ts`, add a `TWITCH_SCOPE_REASONS` entry for the scope, e.g. `[CLIPS_SCOPE, "Create clips from your VODs for Highlights"]` (match the voice of the neighbouring entries).

### 2. Accounts screen per-scope line (src/renderer/components/settings/AccountsSection.tsx)
Follow the existing `bits:read` precedent exactly:
- A dedicated line, shown when `auth.missingScopes.includes("channel:manage:clips")`, styled like the other per-scope lines (`className="form-error"`, a `data-testid` in the existing naming style, e.g. `twitch-clips-scope`), copy in the established voice: "Log in again to let Highlights make clips from your past streams. Everything else still works." (You may tighten the wording; keep the shape: names the feature, says the rest still works.)
- Add `"channel:manage:clips"` to the exclusion list in the generic missing-permission line's `.some(...)` check, so users missing ONLY this scope never see the generic "Log in again to allow the missing permission." line.

### 3. Four Helix methods (src/main/twitch/helix.ts)
On the existing `Helix` class, following its `request()` pattern (typed returns like the other methods — do NOT copy `listClips`' raw `Promise<unknown>` shape). All endpoints verified against the official Helix reference:

- `getArchivedVideos(userId: string, first: number): Promise<ArchivedVideo[]>`
  GET `/videos?user_id=<id>&type=archive&first=<n>`. Map each item to a typed `ArchivedVideo`: `{ id, streamId: string | null, title, createdAt: string, publishedAt: string | null, durationSec: number, mutedSegments: { offsetSec: number; durationSec: number }[] | null }`. `duration` arrives as a string like `"1h0m5s"` — write and export a parser (handle any subset of h/m/s components, e.g. `"45s"`, `"5m30s"`, `"2h3m4s"`; unparseable → 0). `stream_id` may be absent → null. `muted_segments` null stays null (null means "none reported", never coerce to []).
- `createClipFromVod(input: { editorId: string; broadcasterId: string; vodId: string; vodOffsetSec: number; durationSec: number; title: string }): Promise<{ id: string; editUrl: string }>`
  POST `/videos/clips` (NOTE: NOT `/clips` — that is the live endpoint and must not be used). JSON body field names are Twitch's: `broadcaster_id`, `editor_id`, `vod_id`, `vod_offset`, `duration`, `title`. `vod_offset` is the clip's END in whole seconds — send `Math.round(vodOffsetSec)`. `title` is REQUIRED by the API — always send it. Response is 202 with `data: [{ id, edit_url }]`.
- `getClipsById(ids: string[]): Promise<HelixClip[]>`
  GET `/clips?id=<id>&id=<id>…`. The endpoint accepts at most 100 ids per call — chunk internally at 100 and merge results so a caller can never violate it. Map to a typed `HelixClip` with at least `{ id, vodId: string, durationSec: number }` plus the fields the response usefully carries (url, createdAt, viewCount, language) — keep it lean and typed. Empty input → return [] without a request.
- `getClipDownloads(input: { editorId: string; broadcasterId: string; clipIds: string[] }): Promise<ClipDownload[]>`
  GET `/clips/downloads?editor_id=<id>&broadcaster_id=<id>&clip_id=<id>…`. At most 10 clip ids per call — chunk internally at 10 and merge. Map each returned row to `{ clipId: string, landscapeUrl: string | null, portraitUrl: string | null }` (from `clip_id`, `landscape_download_url`, `portrait_download_url`). Clips Twitch omits from the response are simply absent from the result (omission is meaningful — do not invent rows for them). Empty input → [] without a request.

Errors: let the existing `request()` behaviour carry them — `HelixHttpError` with Twitch's (redacted) message and the HTTP status preserved. Do not add reason-string mapping in this layer (that belongs to a later batch's provider).

### 4. Tests (tests/helix.test.ts — extend it, following its injected-fetchImpl pattern)
- Request shapes: create-clip hits `/helix/videos/clips` with `vod_offset` equal to the requested END (integer) and `title` always present; downloads requests carry editor_id + broadcaster_id and never more than 10 clip_id params per call (feed 25 ids, assert 3 calls); getClipsById never more than 100 id params per call (feed 150 ids, assert 2 calls).
- Parsing: duration strings (`"1h0m5s"` → 3605, `"45s"` → 45, `"5m30s"` → 330); `published_at` null preserved; `muted_segments` null preserved as null and a present list mapped to offsetSec/durationSec; download rows with null URLs preserved as null; a clip omitted from the downloads response is absent from results.
- Errors: a 400 and a 403 from create-clip surface as `HelixHttpError` with the status and Twitch's message intact.
- Scope: a test that `REQUIRED_SCOPES` contains `channel:manage:clips` and `missingScopes([])` includes it (put it where scope tests already live if such a file exists; otherwise in the helix test file's style in a suitable existing test file — check for an existing scopes test first).
- Accounts line: if an existing AccountsSection/settings test covers the per-scope lines, extend it for the clips line + the generic-line exclusion; if none exists, do not invent a new harness — say so in your report.

## Must-nots
- No other UI. No picker changes, no Highlights changes, no recorder/manifest changes (later batches).
- Do not request `clips:edit` anywhere. Do not use POST `/clips`.
- Do not touch the bot account's scopes or sessions.
- No new settings fields (so no sanitizer-allowlist work in this batch).

## Gates (run before you finish; report the numbers)
- `npm run typecheck` and `npm run typecheck:packages` — both clean.
- `npm run lint` — 0 errors (warnings at the standing count are fine; report the count).
- Full suite: `npm test` with Python 3.12 first in PATH (the run script's PATH already does this) — all green except the two standing waived flakes if they appear (widget-registry browser timeout; rvc-runtime download-progress timeout). Report pass/fail counts exactly.

Write a run report to RUN-REPORT-CP1.md in the checkout root: what you changed per file, test evidence (including that the new tests fail on the base tree — verify by stashing if practical), gate numbers, and anything you judged out of scope.
