# BRIEF — Phase 5 Wave 5.5: Hosted job, Twitch VOD tile flow (stream-cleric)

You are building in the stream-cleric repo (Electron desktop app), on branch
`wave/phase5-55-vod-tiles` (already checked out at main `16e4d6b`, which
includes Waves 5.1, 5.3, 5.4). Design source: the coordinator's
`phase5-design-breakdown.md` §3.4; the operative requirements are restated
here in full.

## What this wave ships

The hosted job for **Twitch VOD sources**: signals-side candidate ranges →
the existing clip-pull fetches tiles with the user's own Twitch login →
tiles stitched into the one bundle per source → declaration at
upload-request → the Wave 5.3/5.4 pipeline (quote, submit, upload, ingest,
picks, render, return, convert, cancel) works for VOD and mixed
file + VOD runs. The worker never makes a Twitch call for a desktop-attached
install; every platform call stays on this machine with the user's own
tokens (the custody ruling).

## Server contracts (shipped control plane — verified in its source)

- The wire form of a VOD source is `{ kind: "twitch-vod", vodId,
  durationSec, keptClaim }` via the existing `toWireManifest` — **no
  fingerprint** (VOD sources key on vodId, Q9). Preflight quotes VOD
  sources by vodId; a kept claim verifies against the server's kept
  registry exactly as file sources do.
- `POST /jobs/:id/uploads` — for VOD sources the request body carries
  `declarations: { [sourceKey]: { sizeBytes, sha256 } }` (the handler
  reads `body.declarations`; file sources declare nothing). The returned
  presigned PUT binds that declared sha256 + size, and completion
  verifies them. A pending VOD source with no declaration is refused
  `upload_declaration_required`. Media cap 1 GB applies as for files.

## Key facts about this repo (verified)

- `JobSource` kinds are `file` and `twitch-vod` only. A twitch-vod source
  carries `vodId`, `broadcasterId`, session/VOD timing, and
  `mutedSegments`.
- The local VOD candidate machinery: `runner.ts buildSourceCandidates`
  maps the archived session's recorded signals onto the VOD timeline
  (`mappedSessionSignals`) and runs `buildShortlist`; the content-start
  exclusion applies the same way as for files.
- Clip-pull lives in `src/main/highlights/clips.ts`: `planTiles` (tiles
  ≤58 s, 5 s pad, 2 s overlap), the durable segment map (`clips.json`),
  paced clip creation with 429 backoff, and tile download. It never
  re-creates a clip the map already holds. The local runner drives it for
  VOD runs — reuse that driver and its Twitch plumbing (the user's own
  login); do not reimplement Twitch API calls.
- Wave 5.3/5.4 surfaces to extend: `src/main/cantrip/prep.ts` (file prep),
  `hosted.ts` (orchestrator + drive), `hosted-sidecar.ts`, `client.ts`
  (`requestUploads` currently sends `{}`), the start UI's destination
  gating (currently file-only selections), and the translator (shared —
  it works off the segment map, which is the only per-kind difference).

## Deliverables

1. **VOD prep** (`src/main/cantrip/prep-vod.ts`, or prep.ts extended —
   keep one prep surface): for one twitch-vod source of a run —
   - candidate ranges from the session's recorded signals, mirroring
     `buildSourceCandidates`' VOD arm: signals-only `buildShortlist`
     over the mapped session signals with the content-start exclusion;
     no transcript, no scan (there is no local media to scan — the
     worker scans the bundle);
   - `planTiles` over the candidate ranges → clip-pull through the
     existing driver (creation paced by the shipped machinery; the
     durable `clips.json` map means a re-prep or a later local run
     reuses every held clip);
   - stitch the downloaded tile files into ONE bundle in coverage order
     with the shared concat path; the **segment map** comes from tile
     geometry (cumulative object offsets ↔ each tile's coverage on the
     VOD timeline, the same geometry the local render resolves);
   - the **declaration** `{ sizeBytes, sha256 }` of the bundle bytes;
   - prep state persisted like file prep (idempotent: held tiles and an
     unchanged bundle are reused, never re-fetched or re-cut).
   - A source whose tiles cannot be fetched (clip creation refused, VOD
     unavailable, a range the map cannot cover) is excluded from the job
     with the reason named in the quote — the 5.3 quiet-source pattern;
     if every source is excluded/quiet, prepare refuses by name.
   - While clip-pull runs, the run's hosted stage reads
     `fetching-clips` — the run card shows "Fetching clips from Twitch"
     (this is the "waiting for your PC to fetch clips" state; the work
     is local by ruling).
2. **Upload declarations**: `CantripClient.requestUploads` gains the
   declarations map (only VOD sources appear in it; the body is
   `{ declarations }` when any exist, `{}` otherwise — matching the
   handler's optional read). The orchestrator passes each VOD source's
   prep declaration; file sources are untouched.
3. **Orchestrator + start UI**: `prepareHostedRun` accepts twitch-vod
   sources and mixed file + VOD compilations (session start door and
   compilation inputs, through the same create-without-starting path —
   find the session-source derivation the local doors use, as 5.3 did
   for files). The destination choice now appears for VOD-containing
   selections too (still only when linked + entitled). The 5.4 legs —
   ingest translation, picks, render, return, convert, cancel,
   recovery — must work for VOD runs through the sidecar maps without
   kind-specific forks where the map suffices; fix only what is
   genuinely kind-specific and say what in the run report. Ingest for a
   VOD source writes the same local artifact shapes; the shipped review
   resolves VOD frames from the local tiles, unmodified.
4. **Tests** (vitest, house style; stub the clip driver/media/Twitch
   seams as the existing clips tests do; scripted fake Cantrip server
   as in 5.3/5.4):
   - VOD prep: candidate ranges from canned session signals (content-
     start exclusion included); tile plan geometry; bundle segment map
     from canned tile geometry; declaration equals the produced bundle's
     sha256 + size; re-prep reuses held tiles (clip driver not re-run
     for covered ranges); a failed tile fetch excludes the source with
     its reason named; all-sources-excluded refuses prepare.
   - Uploads request: declarations present for VOD sources only, exact
     body in both mixed and file-only jobs.
   - End-to-end VOD job against the fake server: prepare → quote →
     confirm (declaration-bound upload) → awaiting_selection → ingest
     writes source-time (VOD-time) artifacts → picks → render → reel
     assembled; a mixed file + VOD compilation completes the same legs.
   - Start UI: a VOD/session selection now offers Cantrip when
     linked + entitled; still hidden when unlinked or unentitled.
   - The `fetching-clips` stage shows while clip-pull runs.

## Hard rules

- Platform credentials never leave the machine; the worker receives
  media only. Clip creation/download uses the user's own Twitch login
  through the shipped machinery — no new Twitch client, no server-side
  Twitch anything.
- Never re-create a clip the durable segment map already holds.
- No path, credential, or model key in any request; VOD sources cross
  the wire as vodId + duration only (the shipped wire translation).
- No Settings slice, no MCP changes, no new dependencies without
  flagging in the run report.

## Gates

`npm run build` · `npm run typecheck` · `npm run typecheck:packages` ·
`npm run lint` (136-warning ratchet — do not raise) · `npm test` full
suite (baseline 4,522; report counts exactly as they come out — the two
known macOS flakes, rvc-runtime and widget-registry, are waived).

## Working rules

- Commit WIP at milestones on `wave/phase5-55-vod-tiles`. Do NOT push,
  do NOT open a PR — the coordinator audits, pushes, opens the PR.
- Run report to `RUN-REPORT-PHASE5-W55.md` in the repo root: what
  shipped, what (if anything) in the 5.4 legs was genuinely
  kind-specific, deviations, gate results with counts, and what the
  coordinator should check closely.
