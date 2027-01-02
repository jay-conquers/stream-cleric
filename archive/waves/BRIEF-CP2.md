# Brief CP-2 — #443 clip-pull: stream-session archiving + VOD binding

You are building Batch CP-2 of the approved #443 design v2. The design memo is the spec; the obligations below restate its §5.1, §5.2, §5.3 (service layer only), §9 (CP-2 parts) completely — follow them where they are explicit, and use your judgment only on method shapes. Branch `clip-pull/cp-2` will already be checked out. Commit WIP at milestones. Do NOT push and do NOT open a pull request — the coordinator does that after audit.

## Context you can rely on (verified against the tree at CP-1 merge)

- `SessionSignalsRecorder` (`src/main/highlights/recorder.ts`) is constructed in `src/main/stages/chat.ts` (~line 205) with `{configDir, log}`. Chat owns it as `this.signals`. Today sessions open only on OBS record edges (`onRecordStarted` → `startSignals`, `onRecordStopped` → `stopSignals` in chat.ts), the OBS client's `onOutput` level is forwarded to `ctx.noteObsOutput`, and `stopSession(outputPath)` is terminal.
- `mapSignalsToRecording(signals, sourceStartMs)` in `src/shared/highlights-signals.ts` rebases events but passes buckets through untouched. `buildShortlist` treats bucket INDEX as timeline position. This is design finding B1 (Blocker): bucket slicing belongs in the shared mapper.
- `HighlightsService` (`src/main/highlights/service.ts`) is constructed in `src/main/runtime.ts` (`highlights()`, ~line 204) with `{configDir, settings, connections, fetchImpl, log}`. `highlightsRoot(configDir)` / `runsRoot(configDir)` live in `job-store.ts`. Chat reaches the service via `this.ctx.highlights?.()`.
- CP-1 (merged) added `Helix.getArchivedVideos(userId, first): Promise<ArchivedVideo[]>` — `ArchivedVideo` has `id`, `streamId: string | null`, `title`, `createdAt` (ISO string), `publishedAt: string | null`, `durationSec: number | null`, `mutedSegments: {offsetSec, durationSec}[] | null`. The runtime resolves the broadcaster id from the channel login via `helix.getUserId(login)`; the channel login is `settings.load().twitchChannel` and the signed-in auth state is `this.auth.state()` in the runtime core.
- Existing tests to extend: `tests/highlights-recorder.test.ts` and the signals tests (find them). The runner's file path reads beside-recording signals via `readSignals` in `runner.ts` using `mapSignalsToRecording` + `signalsOverlapRecording`.

## Part 1 — Bucket slicing in the shared mapper (B1)

In `src/shared/highlights-signals.ts`:
- `mapSignalsToRecording` must slice/pad the bucket array by the source-zero delta in whole 5s units: `shift = Math.floor((signals.startedAtMs - sourceStartMs) / SIGNALS_BUCKET_MS)`. If `shift > 0` (session opened after the source zero), prepend `shift` zero buckets. If `shift < 0` (session opened before the source zero), drop the first `-shift` buckets. Events keep their exact ms-based mapping (unchanged). Update the `MappedSignals` doc comment: buckets are now in source-timeline order starting at the source zero.
- Make `signalsOverlapRecording` consistent with the sliced buckets (its bucket-window test should reason about the same sliced span, not the raw session span). Do not change its event logic.
- **Candidate-equivalence fixture (exit criterion, design §9):** a test that builds one signals timeline two ways — (a) a session that opens at stream-start, idles through a gap, then recording starts (beside-file produced from the streamed session, mapped at the file's zero) and (b) the same activity in a session that opens at record-start — and asserts the shortlist candidates are IDENTICAL. Use the real `buildShortlist` (find its home and its input shape) with identical non-signal inputs. If an exact candidate-equality assertion is impossible for a documented reason, assert equality of the mapped signals (buckets + events) instead and say why in your report — but try for candidates first.

## Part 2 — Recorder: stream-gated sessions (design §5.1 matrix)

Refactor the recorder + chat wiring so sessions are gated on the STREAM, with a recording being one way a session gets a media binding. The full matrix is the spec:

| Streaming | Recording | Behavior |
|---|---|---|
| starts | off | Session opens at the stream-live edge. |
| on | starts | If no session is open, recording start opens one (as today). If one is open, nothing changes. |
| on | stops (path known) | Snapshot: beside-recording signals file written from the live session exactly as today; the session STAYS OPEN. |
| stops | off | Session closes and is ARCHIVED at the stream-stop edge. |
| stops | still on | Session is archived at stream-stop (archive holds the session as of stream-stop); the in-memory session continues for the recording path only; the later record-stop writes its beside-file from the FULL session, as today. No second archive. |
| off | starts/stops | Record-only session: opens at record-start, beside-file at record-stop, closes at record-stop, NEVER archived or indexed. |
| — | — | Crash leftover: at startup, a leftover `live-signals.json` with no open session is archived as a RECOVERED session (startedAtMs from the file; endedAt = the file's last-modified time) and indexed like any other. The current log-only disposition is replaced. An app restart mid-stream therefore yields two sessions for one stream; binding is many-to-one by design. |

Implementation shape (latitude on exact method names, invariants are not optional):
- The recorder gains the operations the matrix needs: open (exists), a snapshot-to-beside-file that does NOT close (record-stop while streaming), an archive snapshot that copies the current session without closing (stream-stop while recording), and a close that returns the final signals (stream-stop while not recording; record-stop for a record-only session). Existing `stopSession` behavior for today's record-only flow must keep working — existing recorder tests stay green, adapted only where the matrix deliberately changes behavior.
- The stream edges are derived in CHAT from the OBS output level (the `onOutput` callback chat already receives, ~chat.ts:454): track the previous level; false→true (including first-sight-live: the first non-null level already has streaming=true) is the live edge; true→false is the stop edge; a null level (disconnect) is NOT a stop edge by itself (OBS reconnect must not archive a session mid-stream — mirror how `startSignals` treats record reconnects).
- Chat tracks per-session whether the session was stream-opened and whether it has already been archived, per the matrix.
- **Handover:** when a session is archived (stream-stop close, stream-stop snapshot, or crash recovery at startup), the recorder/chat hands the finished `HighlightSignals` + `endedAtMs` (+ `recovered` flag for the leftover) to the Highlights service through a callback wired in chat: `this.ctx.highlights?.().archiveSession(signals, endedAtMs, { recovered })`. The recorder itself never writes the session index. For crash recovery, the recorder reads the leftover file at construction (it already checks for it) and exposes it so chat can hand it over once at startup.
- Markers: a marker pressed while a session is open (streaming, recording or not) now lands — that falls out of session-open gating. Update the copy debts (design §5.1, review m8): the MCP `NOT_RECORDING` string in `src/main/mcp-server.ts` and the `highlights_marker` tool description must name the real condition (no live session — not streaming or recording), and chat's `markHighlight()` result/copy must stay truthful about whether the mark landed. Keep the result shape consumable by its existing caller (mcp-server reads `.recording` and `.startedAt` — if you rename the field, update the caller and its tests in the same change).

## Part 3 — Session archive store + service ownership (design §5.1)

New module `src/main/highlights/sessions.ts`:
- `SessionStore` rooted at `<configDir>/highlights/sessions/`: session files `<startedAtMs>.signals.json`, index `index.json`.
- Index row shape (yours to refine, must carry at least): `sessionId` (the startedAtMs as a string), `startedAtMs`, `endedAtMs`, `recovered?: boolean`, `streamId?: string | null`, `binding` (Part 4), `runId?: string` (set by a later batch; prune respects it from day one).
- The **service is the only writer of the index**: `SessionStore` is owned by `HighlightsService`; all read-modify-write of rows happens inside it. The service gains:
  - `archiveSession(signals: HighlightSignals, endedAtMs: number, opts?: { recovered?: boolean; streamId?: string | null }): Promise<SessionRow>` — writes the signals file, appends the row (binding starts `unbound`), prunes (below).
  - `listSessions(): Promise<SessionRow[]>` — newest first, with binding resolution applied (Part 4).
  - `readSessionSignals(sessionId: string): Promise<HighlightSignals | null>`.
- **Retention:** keep the newest **50 sessions** and nothing older than **30 days**; prune at archive time, oldest first; a row with a `runId` is NEVER pruned. Name the constants in one place (`SESSION_RETENTION_COUNT`, `SESSION_RETENTION_MS` or similar).
- Writes go through the durable-write helper the codebase already uses for state files (see `enqueueDurableWrite` usage) or the job store's equivalent — match the neighbouring pattern.

## Part 4 — VOD binding (design §5.2)

- **Pure matcher** (exported, fixture-tested): given a session window `{startedAtMs, endedAtMs, streamId?}` and `ArchivedVideo[]`, decide:
  - Only VODs with `publishedAt` non-null and `durationSec` non-null are candidates. VOD window = `[Date.parse(createdAt), + durationSec*1000]`.
  - If the session carries a `streamId` and exactly one candidate's `streamId` equals it, that VOD binds (exact match, ahead of the interval test).
  - Interval containment: session start no more than **2 minutes before** the VOD start; session end no more than **5 minutes after** the VOD end; overlap at least **80% of the session's length**.
  - Exactly one interval match → `bound` (carry `vodId`, `vodCreatedAtMs`, `vodDurationSec`, `mutedSegments`). Zero → `vod-missing` with the design's honest reason ("No VOD found — it may have expired, still be processing, or VOD storage is off for the channel"). More than one → `ambiguous` with the candidate list (vodId, title, createdAtMs, durationSec) for a later user pick. Many-to-one is allowed: the matcher is per-session and never consumes a VOD.
- **Resolver in the service:** `listSessions()` resolves bindings for rows that need it: `bound` rows are final (never refetched). `unbound`, `vod-missing`, and `ambiguous` rows are (re)resolved on each listing — negative results are NEVER cached as final. One batched `getArchivedVideos(broadcasterId, 100)` fetch serves a whole listing (not one fetch per session). If the videos provider or broadcaster id is unavailable (not signed in), rows keep their last known binding state and resolution is skipped silently — listing must never throw because Twitch is unreachable.
- **Provider seam:** `HighlightsServiceOptions` gains optional `videos?: { broadcasterId(): Promise<string | null>; getArchivedVideos(userId: string, first: number): Promise<ArchivedVideo[]> }`. No provider → sessions archive fine and stay `unbound`. Wire the real provider in `src/main/runtime.ts` from the runtime's Helix instance + the signed-in channel login (`settings.load().twitchChannel` → `helix.getUserId(login)`, null when signed out or no channel set). Follow how runtime.ts already reaches `this.helix`/`this.auth`.
- Muted segments ride onto the bound row from the VOD (snapshotted at bind time).

## Tests (§9, CP-2 parts — all required)
- Mapper: bucket slicing for session-before-zero (drop), session-after-zero (pad), aligned (unchanged); events unchanged; overlap consistency.
- The candidate-equivalence fixture (Part 1).
- Recorder/chat matrix: every row of the §5.1 table, including record-only exclusion from the archive, snapshot-while-open, stream-stop-while-recording single archive, and crash-leftover recovery handover. Test at the level the existing tests use (recorder tests exist; chat wiring tests if a harness exists — if chat has no test harness, test the recorder operations + a thin edge-derivation helper extracted for testability, and say so in your report).
- Session store: archive/list/read round-trip; retention prunes to 50 and to 30 days; a runId row survives pruning; index survives a store re-open.
- Matcher fixtures: exact containment; mid-stream app start binds; app-restart pair both bind the same VOD (many-to-one); stream-restart pair does NOT bind (each under 80%); zero-match → vod-missing; multi-match → ambiguous with candidates; unpublished VOD (publishedAt null) never binds; null-duration VOD never binds; streamId exact match wins.
- Resolver with a fake provider: bound row is not refetched on a second listing; vod-missing row IS rechecked (provider called again) and binds once the VOD appears; no provider → rows stay unbound and listing does not throw.

## Must-nots
- No picker/UI changes, no IPC changes, no manifest changes, no MCP start/listing changes (CP-4/CP-6). `listSessions` is a service-layer API only in this batch.
- No change to auto-prepare (#438 stays keyed on record-stop, file path only).
- Recording streamers' file-run flow must stay behavior-identical — the existing suite is the pin, plus the equivalence fixture.
- No new settings fields (so no sanitizer-allowlist work in this batch).

## Gates (run before you finish; report exact numbers)
- `npm run typecheck` + `npm run typecheck:packages` clean; `npm run lint` 0 errors (report warning count).
- Full suite `npm test` (Python 3.12 first in PATH): all green except the two standing waived flakes if they appear (widget-registry browser timeout; rvc-runtime download-progress timeout). Report counts.
- Red-check the new tests against the base tree where practical (stash source, tests fail, restore, pass) and report it.

Write RUN-REPORT-CP2.md in the checkout root: per-file changes, the matrix/equivalence/matcher evidence, gate numbers, and anything you judged out of scope or shaped differently than this brief (with the reason).
