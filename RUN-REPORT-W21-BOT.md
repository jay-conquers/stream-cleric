# Run report — Phase 2, Wave 2.1 (bot part)

Branch: `wave/phase2-21-bot-identity`, cut from `main` at `7e6d22d` (v0.48.0).
Brief: `BRIEF-PHASE2-W21-BOT.md`. This report is untracked, as the brief asks.
Nothing was pushed and no pull request was opened.

Commits on the branch (all WIP, coordinator pushes and merges):

| SHA | Milestone |
| --- | --- |
| `697d503` | A3a `POST /api/identity` + A3b broadcasterId auto-resolution |
| `db087e3` | E2 YouTube `liveStatus().connected` honesty |
| `72b01d6` | E4 `followCache` eviction |
| `4ae0255` | A3b end-to-end proof that an empty stored id fills itself |
| `57152aa` | E2 send-back: reader counts failed at the adapter's API-fallback threshold |

Files touched: `packages/bot/src/http.ts`, `packages/bot/src/platform/twitch-adapter.ts`,
`packages/bot/src/platform/youtube-adapter.ts`, `packages/bot/src/platform/twitch-session.ts`,
new `tests/phase2-w21-bot-identity.test.ts` (17 tests), and one row in `collab/WIP.md`.
No other file changed. No version bump, no changelog, no release pin.

---

## 1. A3a — `POST /api/identity`

**Built.** The route sits inside the bot-key-gated section, immediately after the
`/api/accounts` route and before `/api/google-client` (`packages/bot/src/http.ts`, after the
`POST /api/accounts` block). It is an exact-path route, exactly like `/api/accounts`:

```ts
if (method === "POST" && url.pathname === "/api/identity") {
  await service.setIdentity(body);
  sendJson(res, 200, snapshotForRequest());
  return;
}
```

- The route only runs after the `authorizedLocal(req, service.apiKey())` gate: the `/api/*`
  prefix check two blocks above returns `401 {"error":"Missing bot API key."}` for anything
  that is not local. A portal session (owner or moderator) is not `local`, so it gets that
  401 and never reaches the handler. The route is not registered under `/portal/api/`, so no
  portal path reaches it.
- The parsed body is passed straight to `service.setIdentity(body)`; nothing is re-validated
  in the route and `setIdentity`'s patch type was not widened.
- The response is the same `snapshotForRequest()` the `/api/accounts` route returns.

**Tests** (`tests/phase2-w21-bot-identity.test.ts`, "bot identity endpoint"), written in the
`bot-http-api.test.ts` style (real HTTP server, `createBot` fixture, `Authorization` header):

1. A keyed `POST /api/identity { channelLogin: " #NewChannel ", youtubeChannelId: "UC…" }`
   answers 200 and the snapshot carries `channelLogin: "newchannel"`; `bot.json` carries the
   normalized login *and* the YouTube channel id. A follow-up bad body
   (`broadcasterId: "not-digits"`, `youtubeChannelId: "nope"`) changes neither, showing the
   route does not re-validate and the service's sanitizer owns that job. `GET /api/identity`
   is 404.
2. No key, and a wrong bearer, both get `401 {"error":"Missing bot API key."}` and leave the
   stored login untouched.
3. A real portal session cookie (owner login through `/portal/login` → `/portal/callback`)
   also gets 401 on `POST /api/identity`, and the login is unchanged.

**Interpretation note.** The bot snapshot (`BotSnapshot`) has no `youtubeChannelId` field —
YouTube's channel lives in the desk's own settings, not the bot snapshot — so the "snapshot
reflects them" half of the brief can only be asserted for `channelLogin` and
`broadcasterId`. The YouTube half is asserted on the saved `bot.json`. No snapshot field was
added; that would be a control-plane/desk surface change and is out of this wave.

Also note: `setIdentity` takes no `via`, so an identity write produces no
`bot-changes.json` entry. That is the pre-existing behaviour of the desk and CLI callers and
the brief forbids widening the signature, so the route inherits it.

## 2. A3b — broadcasterId auto-resolution

**Built** in `packages/bot/src/platform/twitch-adapter.ts`, `subscribe()` plus one new private
helper `resolveBroadcasterId()`:

- `subscribe()` still reads `botUserId()` first. When `broadcasterId()` is empty **and**
  `botUserId()` is present, it calls `resolveBroadcasterId()` once per `subscribe()` call.
- `resolveBroadcasterId()` returns `""` without any network call when
  `channelLogin?.()` trims to empty; otherwise it calls `deps.helix.userByLogin(login)`.
- On a hit it calls `deps.onBroadcasterId(profile.id)` — the same persistence path the chat
  frames use (which writes `bot.json` in `bot-state.ts`) — logs
  `info "bot chat broadcaster id resolved" { login, id }`, and returns the id so the existing
  code builds the subscription with it.
- On a miss (null profile) or a thrown error it returns `""`; the existing
  `if (!broadcaster || !botUser)` branch then marks `"Set the channel, then connect the bot."`
  and returns without a subscription POST — exactly today's behaviour, including leaving the
  socket open. The failed attempt is logged at **error** level as
  `"bot chat broadcaster lookup failed" { login, detail }` where `detail` is
  `"no user for that login"` for a miss and `safeError(err)` for a throw — the shape of the
  existing `"bot chat subscription failed" { detail }` log.
- When `broadcasterId()` is already set, `resolveBroadcasterId()` is not called at all, so
  `userByLogin` is never invoked.

**Tests** — four adapter-level tests in the `bot-platforms.test.ts` style
(`FakeSocket`, fake timers, welcome frame, a recording `fetchImpl`, a stub helix that records
`userByLogin` calls) plus one end-to-end test:

- (a) empty id + resolvable login → the EventSub POST body has
  `condition.broadcaster_user_id: "4242"`, `onBroadcasterId` got `"4242"`, the socket reports
  `Listening as clericbot.`, and the info log is present.
- (b) empty id + null → no subscription POST, socket not closed, detail still
  `"Set the channel, then connect the bot."`, error log present.
- (c) empty id + throw → same as (b), error log carries `{ login: "examplechannel", detail: "helix is down" }`.
- (d) id already set → `userByLogin` never called (lookup list empty) and the POST uses `"42"`.
- (e) end to end through the real `BotService`: fixture with `broadcasterId: ""` in `bot.json`,
  connect, welcome frame → the subscription carries the resolved id, `bot.json` now stores it,
  and Helix was asked for that login exactly once. This is the case the brief names ("nothing
  can ever fill the id"): on base it fails because no subscription is ever made.

## 3. E2 — YouTube `liveStatus().connected` honesty

**Built** in `packages/bot/src/platform/youtube-adapter.ts`: `connected` now comes from a new
private `connectionHeld()` instead of the literal `true`. Nothing else in `liveStatus()`
changed — `live`, `liveKnown`, `detail`, `title`, `liveChatId` are untouched, and no new
field, subsystem, subscription, or persisted state was added.

### The exact existing fields the derivation reads

| Field | Where it comes from today | Meaning the derivation uses |
| --- | --- | --- |
| `apiRunning` (private boolean) | set `true` in `startApiPoll()`, `false` in `stopApiPoll()` | a Data API poll session is present |
| `deps.channelId()` | the configured `youtubeChannelId` (`bot-state.ts` passes `() => this.file.youtubeChannelId`) | a channel is configured for a reader to read |
| `own` (private `YoutubeLive \| null`) | set in `startOwnReader()`, cleared in `disconnect()` | the bot's own page reader is attached (standalone/CLI mode) |
| `liveKnown` (private boolean) | set by `ingest()` and by `setLive({ known: true })` | a page reader has reported a live/offline status for the configured channel (desk mode, where the desk owns the reader) |
| `readerFailures` (private number) | `noteReader(false)` increments, `noteReader(true)` resets to 0 | how far the reader is into a run of consecutive failed polls; the reader counts as failed at `YOUTUBE_READER_FAILURES_BEFORE_API` |

```ts
private connectionHeld(): boolean {
  if (this.apiRunning) return true;
  if (!this.deps.channelId().trim()) return false;
  const readerAttached = this.own !== null || this.liveKnown;
  return readerAttached && this.readerFailures < YOUTUBE_READER_FAILURES_BEFORE_API;
}
```

### Why each brief case lands where it does

- **No channel and no API session → false.** `channelId().trim()` is empty and `apiRunning`
  is false. This is the case the old code got wrong; on base the same test fails.
- **Page reader running and healthy with no API session → true.** Two existing shapes:
  *standalone* — `own !== null` once `startOwnReader()` started the reader for the configured
  channel; *desk* — `ownReader` is `"external"`, so the desk's reader is what feeds
  `noteReader`/`setLive`/`ingest`, and `liveKnown` is the existing state that only a reader
  report sets (a live or offline status). Being below the failure threshold is the healthy half.
- **Page reader in a failed state → false.** The reader counts as failed once
  `noteReader(false)` has recorded `YOUTUBE_READER_FAILURES_BEFORE_API` consecutive failures — the same
  threshold the adapter already uses to conclude the reader has failed and start spending quota on the
  API fallback. A failed poll below that threshold is a transient the reader retries on its next poll, so
  it stays connected. `noteReader(true)` (emitted only on the transition back to healthy) clears the run.
- **API session present → true.** `apiRunning` short-circuits first.

### Cases that are not exactly expressible / overlaps (for audit)

1. **"Desk reader running but has not reported a status yet" is indistinguishable from "no
   desk reader at all."** In desk mode (`ownReader: false`) the adapter sees only
   `noteReader`/`setLive`/`ingest` calls; there is no explicit "reader attached" boolean, and
   I did not add one (the brief forbids new state). The derivation therefore answers `false`
   until the first live/offline report, which the page reader emits on its first poll. In
   practice that is a sub-second window at connect time.
2. **Reader failed *and* API fallback session running.** `noteReader(false)` three times
   flips `autoFallback` and starts the Data API poll, so `apiRunning` becomes true while the
   reader is failing. The derivation reports `connected: true` there because the bot really is
   reading chat through the fallback — bullet 4 of the brief wins over bullet 3. This is
   covered by a named test ("prefers the API fallback session when the reader has failed and
   chat is still being read"); the coordinator's audit kept this precedence.
3. **Failure threshold — ruled by the coordinator.** The reader counts as failed at the
   adapter's existing fallback threshold, `YOUTUBE_READER_FAILURES_BEFORE_API` (3), not on any
   single outstanding failure. That threshold is literally where the adapter itself concludes
   the reader has failed and spends quota on the API fallback; below it a failed poll is a
   transient the reader retries, and flipping the desk's connection state to "not connected"
   for one transient 429 while chat is still flowing would mislead in the opposite direction
   from the old always-true bug. The code reads
   `readerAttached && this.readerFailures < YOUTUBE_READER_FAILURES_BEFORE_API`; the E2 test
   asserts connected below the threshold (consecutive failures, then none since cleared) and
   not connected at/above it.

### `accountCard()` interaction

`accountCard()` computes `connected: Boolean(tokens) && live.connected`, where `tokens` is
`deps.session?.()` — the YouTube *bot/session* tokens for both account modes (`"bot"` and
`"channel"`; `separateAccount()` is the other mode's slot). Under the new derivation:

- **Account mode `bot`.** Unchanged in the healthy case: tokens + attached healthy reader (or
  API session) → `connected: true`. What changes: tokens with no channel configured and no
  session now report `connected: false` instead of `true`. That is E2's point — there is
  nothing to connect to.
- **Account mode `channel`.** Same rule, since `session()` is the active account in both modes:
  a connected bot account reading a configured channel → `true`; no channel or a failed
  reader with no API session → `false`. The card's `account`/`accountMode` fields are
  untouched, so the desk still shows which slot posts.
- **No session.** `Boolean(tokens)` is already `false`, so the card stays `false` regardless
  of reader health — the reader being healthy cannot make an account card claim a posting
  account it does not have. Covered by a test.

**Tests** — seven, in the `bot-platforms.test.ts` / `youtube-reader.test.ts` style
(construct `YoutubeChatPlatform` with stubbed deps): the four brief cases (including both
reader-attachment shapes), the API-fallback overlap, the account-card check for both account
modes, and the "tokens but nothing configured" false case. All seven are red on base except
the two that only assert unchanged behaviour (fallback precedence and the account card).

## 4. E4 — `followCache` eviction

**Built** in `packages/bot/src/platform/twitch-session.ts`:

- The ten-minute window is now the named `FOLLOW_CACHE_MS` constant; the read-side freshness
  test is unchanged in behaviour (`Date.now() - cached.at < FOLLOW_CACHE_MS`).
- New private `rememberFollow(userId, text)` is the only writer of the map. It sweeps
  `followCache` once (O(cache size)) deleting entries with `entry.at <= Date.now() - FOLLOW_CACHE_MS`
  — exactly the entries the read path already refuses to serve — then inserts `{ at, text }`.
  Cached value shape, key shape (user id), and lookups for live entries are unchanged; a
  fresh hit still answers from the map without a Helix call.
- Insertion is the only eviction point; reads are untouched, so the per-message cost does not
  change.

**Tests** — two, in the `twitch-session.test.ts` style (real `TwitchSession`, stub helix that
records `followage` calls, `vi.useFakeTimers()` + `vi.setSystemTime` for the clock):

1. Seed `"1"` at T, `"2"` at T+5m; at T+11m lookup `"2"` (cache hit, no Helix call) and insert
   `"3"` → the map holds exactly `["2","3"]`; `"2"` still answers from cache; `"1"` is a miss
   again and is re-fetched. Proves stale eviction plus unchanged fresh lookups.
2. Boundary: an entry 9m59s old survives the next insert and still hits; an entry exactly
   10m00s old is gone after the next insert. Proves the sweep evicts only what the read path
   would already treat as stale.

Both tests read the private map through the repo's existing
`as unknown as { followCache: … }` pattern (used in `tests/highlights-pool.test.ts`,
`tests/obs-websocket.test.ts`, and others) and additionally assert behaviour through
`factsFor()` so the assertions are not only structural.

---

## 5. Gates

Environment: the Mac checkout, Node as configured for the repo, `npm` scripts as defined in
`package.json`.

| Gate | Result |
| --- | --- |
| `npm run typecheck` | **clean, exit 0** |
| `npm run typecheck:packages` | **clean, exit 0** |
| `npm run lint` (`oxlint --max-warnings 136`) | **exit 0 — 134 warnings**, unchanged from base (normalized warning lists are byte-identical; no new warning from this wave) |
| `npm test` (full suite) | **4,319 passed / 2 failed / 4,321 total; 359 files (357 passed, 2 failed)** |

The two failures are the known local-environment ones, and both were verified on unmodified
`main` at `7e6d22d` (a separate worktree, only the test file copied in for the red-check, then
removed):

1. `tests/rvc-helper.test.ts > character voice helper > does not wire the helper into speech
   or the page` — the failure the brief names. Identical traceback at base:
   `helper/rvc/rvc_errors.py: TypeError: unsupported operand type(s) for |: 'type' and
   'NoneType'` (PEP 604 syntax under the Mac's Python 3.9), failing at
   `tests/rvc-helper.test.ts:1395:59`. Not touched.
2. `tests/widget-registry.test.ts > widget registries > checks, reviews, and confirms from the
   library in a browser` — the standing macOS waiver in `collab/CONTEXT.md`:
   `TimeoutError: Waiting failed: 30000ms exceeded` at `tests/widget-registry.test.ts:380:18`
   (Puppeteer). Reproduces identically at base (30.9s) and here (32–34s).

Base full-suite run for comparison (same worktree, my test file removed):
**4,301 passed / 3 failed / 4,304 total; 358 files**. The third base failure was
`tests/rvc-runtime.test.ts > … > surfaces received and total bytes from the runtime while
downloading` — a load-timing flake: it passes in isolation on base (28/28, twice) and it
passed in both full runs on this branch (4,318/4,320 and 4,319/4,321). So the branch's full
suite is base-plus-this-wave: 4,321 tests = 4,304 base + 17 new, with the same two
environmental failures and no regression.

**Red on base, green on branch.** `tests/phase2-w21-bot-identity.test.ts` against the
unmodified `7e6d22d` tree: **12 failed / 5 passed (17)**. The five that pass at base are the
guard/unchanged-behaviour tests: the 401 without a key, the 401 from a portal session, "no
lookup when the id is already set", the API-fallback precedence, and the existing
`accountCard` arithmetic. On the branch all 17 pass.

## 6. Not in this wave (confirmed untouched)

Channel-account mode (A2), any portal page change, EventSub reconnect backoff (E5 — not
started, note only), desktop-app changes, control-plane changes, and no re-pin of the control
plane's bot image. The WIP row for this branch stays in `collab/WIP.md` marked "not pushing;
coordinator audits first" until the work merges; no `HANDOFF.md` entry was added because the
change is not merged.

## 7. Send-back gates — E2 reader-failure threshold

Coordinator ruling applied (`SENDBACK-PHASE2-W21-BOT.md`): `connectionHeld()` now treats the
reader as failed at `YOUTUBE_READER_FAILURES_BEFORE_API` consecutive failures, not on any
outstanding failure, and the E2 test was adjusted to the ruled semantics. No other behaviour
changed. Re-run results on the amended tree:

| Gate | Result |
| --- | --- |
| `npm run typecheck` | **clean, exit 0** |
| `npm run typecheck:packages` | **clean, exit 0** |
| `npm run lint` (`oxlint --max-warnings 136`) | **exit 0 — 134 warnings, 0 errors** (unchanged from the pre-send-back run; no new warning) |
| `npm test -- tests/phase2-w21-bot-identity.test.ts tests/bot-platforms.test.ts tests/youtube-reader.test.ts tests/twitch-session.test.ts tests/bot-http-api.test.ts` | **5 files passed / 60 tests passed**, exit 0 |

No other suite asserted the old any-failure semantics: a tree-wide search for `connectionHeld`
and `readerFailures` found only the E2 test in `tests/phase2-w21-bot-identity.test.ts` (the
`readerFailures` uses in `tests/youtube-reader.test.ts` exercise the fallback trigger, not
`connected`). The full suite was therefore not re-run for this send-back.
