# BRIEF — #443 CP-6: picker switch-on, per-pick review, render from clip media

You are building batch CP-6 of the approved #443 clip-pull design (design v2,
§8) in the Stream Cleric repo. CP-1…CP-5 are merged: sessions archive and
bind, clip runs start (desk IPC + MCP) and prep signals-only, and the clips
step creates/confirms/downloads/transcribes pick media at review entry.
This is the FIRST user-visible batch: the source picker gains its "Past
streams" group, a clip run's review shows the downloaded tile media, and
rendering a clip run assembles the reel from the downloaded tiles. Where
this brief and your instincts differ, the brief wins.

## Design facts you build on

- `HighlightsService.listSessions()` returns session rows with resolved
  bindings (`bound` carries vodId/title/dates/muted segments; `vod-missing`
  and `ambiguous` are transient states; `unbound` when no provider could
  resolve). `startClipSession` + the desk action
  `app:highlights-start-session` (CP-4) start a bound session.
- CP-5 persisted per-pick readiness + muted flags in the run's
  `review.json` (`clips.picks`: startSec/endSec/ready/muted), the durable
  segment map in `clips.json`, per-tile media files in the run dir, and a
  `transcript.json` for the run. The approve gate already refuses while
  any pick lacks ready media.
- The review step (previews) currently fails for twitch-vod runs because
  previews are cut from a local recording; the render step likewise has
  no media path for a twitch-vod source.

## 1. The media plan (build this first — review and render share it)

A pure, tested derivation from a twitch-vod run's current picks + segment
map: for each pick, the list of media ranges that cover it —
`{ segmentId, file, inSec, outSec }` — where a tile clip's zero on the
VOD timeline is `vodOffsetSec − durationSec` (the clip's actual start),
and the pick's range within the tile is taken from the tile's UNIQUE
coverage (tiles overlap by 2s; a pick's media comes from the unique
ranges, so no frame is used twice and no pick range is missing). A pick
is renderable exactly when every range in its plan is backed by a ready
segment with its file present. Table-test the plan: single-tile pick,
pick spanning a tile boundary, pick at a span edge, a not-ready segment
making its pick unrenderable.

## 2. Review + render from the plan

- The review (previews) step for a twitch-vod run builds each pick's
  preview from its media plan (the same cut machinery the file path
  uses, fed the plan's ranges/files) instead of failing. File runs are
  untouched.
- `renderFinal` for a twitch-vod run assembles the reel from the plan:
  per pick, cut its ranges from the tile files and concatenate in pick
  order through the existing render pipeline (same encoding, captions,
  and transcript handling — the run's `transcript.json` is the source).
  The CP-5 re-ensure still runs first; the approve gate still applies.
  A pick whose plan is not fully ready refuses the render with the
  existing readiness refusal.
- Tests use the existing media fakes: assert the renderer's invoked
  plan (files + ranges) for a two-pick run with a shared tile, and that
  a not-ready pick refuses.

## 3. The picker: "Past streams" group switches ON

- The Highlights source picker (today: recording files) gains a second
  group, **"Past streams"**, fed by a new desk read for sessions (IPC +
  preload/API wrapper following the existing highlights patterns;
  `listSessions()` is the service seam).
- Each row: the VOD title when known (else a date-based label), the
  stream date, and its state. A **bound** row starts the session through
  the existing `app:highlights-start-session` action and lands the user
  on the new run, the way starting a recording does. A `vod-missing`
  row shows the design's reason ("No VOD found — it may have expired,
  still be processing, or VOD storage is off for the channel") and is
  not startable. An `ambiguous` row shows that several VODs match and
  is not startable in v1 (no resolution UI — do not build one). An
  already-started session (row carries a runId whose run exists) opens
  that run instead of starting a new one.
- When Twitch is not connected with the clips scope (no provider
  resolution possible), the group shows the honest reconnect state
  instead of dead rows — the Accounts per-scope line already tells the
  user to log in again for clips; the picker state must not present
  sessions as startable when starts would refuse. Pick the cleanest
  existing seam for the UI to know this and disclose your choice.
- **Hard-limit copy** (§7/§8), visible in the picker group before a
  start: highlights from past streams are made by creating **public
  clips on the channel**; **the app cannot delete clips** once created;
  **landscape streams only** for now. Match the UI's existing copy tone;
  keep it to the group's purpose-line style the Bot redo established
  (short visible line, detail in tooltip if needed) — but all three
  facts must be readable without hovering.

## 4. Per-pick review for clip runs

For a twitch-vod run in review, each pick row shows:

- its preview from the tile media (via §2's review step),
- a **muted** badge when the pick overlaps a muted VOD segment,
- a **not-ready** state with the reason when its media is not ready
  (segment failed / still fetching), instead of a broken preview,
- the transcript snippet from the run's clip transcripts, the way file
  runs show theirs.

File-run review rendering is unchanged.

## Tests

- Media plan: the table cases in §1.
- Render: invoked plan for a two-pick/shared-tile run; not-ready refusal.
- Picker (screen tests, following the existing Highlights screen test
  patterns): the group renders bound/vod-missing/ambiguous rows with
  their states; starting a bound row calls the start-session action and
  lands on the run; the reconnect state renders when the provider is
  absent; the three hard-limit facts are present in the rendered group.
- Review (screen tests): a clip run's pick shows its preview, a muted
  badge on the muted pick, and the not-ready state with reason on the
  unready pick.
- File-run picker/review/render behavior unchanged — the existing suite
  is the proof.

## Out of scope (do not build)

Ambiguous-binding resolution UI; portrait support; any auto-start of
sessions (manual-only per Jay's ruling); changes to the Accounts
per-scope line (CP-1 shipped it); a release (CP-7 is docs/closeout).

## House rules

- Repo collab rules: read `docs/collab/WIP.md`, claim the #443 CP-6 row
  BEFORE editing (commit the claim on this branch first), follow
  `docs/collab/AGENT-NOTES.md` (never hand-edit `package.json` /
  `package-lock.json`; tests use the Python helpers under `tests/`).
  No new settings surface in this batch — the sanitizer allowlist is
  untouched.
- Gates before you finish: `npm run typecheck`, `npm run typecheck:packages`,
  `npm run lint` (0 errors), full `npm test` — report exact counts. The
  suite stood at 3,635 tests on main; the two standing waived flakes may
  appear (widget-registry browser timeout, rvc-runtime download-progress
  timeout) — name any failure you see, waived or not.
- Commit in logical steps on this branch (`clip-pull/cp-6`). Do NOT push
  and do NOT open a PR — the coordinator audits, pushes, and opens it.
- Write `RUN-REPORT-CP6.md` in the repo root and commit it last: files
  changed, design decisions you had to make (name them as disclosures —
  especially the media-plan shape, the reconnect-state seam, and where
  the hard-limit copy lives), exact gate counts.
