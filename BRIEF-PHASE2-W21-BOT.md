# BRIEF — Phase 2, Wave 2.1 (bot part): identity endpoint + broadcasterId auto-resolution (A3), YouTube `connected` honesty (E2), `followCache` sweep (E4)

Repo: `jay-conquers/stream-cleric` (public). Checkout:
`~/cleanup-wave-20261229` on the Mac. Branch:
`wave/phase2-21-bot-identity`, cut from `main` at `7e6d22d`
(v0.48.0 released). Implement this brief exactly. Commit WIP at
milestones on this branch. **Do not push and do not open a pull
request** — the coordinator pushes, opens the PR, and merges after
audit. Write your run report to `RUN-REPORT-W21-BOT.md` in the repo
root (untracked).

Governing sources (do not reopen rulings): the Wave 2.0 inventory
(`phase2-inventory-spike.md`) items A3, E2, E4. The control-plane half
of W2.1 (B1/B3) is a separate brief in the cantrip-control-plane repo —
not this brief. All file/line references below were verified against
`main` at `7e6d22d`.

## 1. A3a — `POST /api/identity` endpoint

`packages/bot/src/http.ts`: the bot API has **no HTTP route that sets
identity** — the desk sets it in-process and the CLI sets it from env.
Add one, following the shipped `/api/accounts` route exactly (line
~394):

```ts
if (method === "POST" && url.pathname === "/api/identity") {
  await service.setIdentity(body);
  sendJson(res, 200, snapshotForRequest());
  return;
}
```

Placement requirements (load-bearing):

- The route sits **inside the same API-key-gated section** as
  `/api/accounts` — the section entered only after the
  `authorizedLocal(req, service.apiKey())` check (line ~199). It must
  be unreachable without the bot API key, and unreachable for portal
  sessions (owner or moderator) — the exact-path `/api/*` block is
  what guarantees that; do not add the route anywhere else.
- Pass the parsed body straight to `service.setIdentity(body)`
  (service.ts line ~157). `setIdentity` already sanitizes every field
  (channel login trimmed/lowercased/`#` stripped, broadcaster id
  digits-only, public URL trimmed/length-capped, YouTube channel id
  validated). Do not re-validate in the route and do not widen
  `setIdentity`'s patch type.
- Response is the snapshot, exactly like `/api/accounts`.

Tests, in the existing http/service test patterns for `/api/accounts`:
the route applies a channel login + YouTube channel id to the service
(snapshot reflects them); a request without the API key is rejected
the same way other `/api/*` routes reject it; a portal-session
request cannot reach it.

## 2. A3b — broadcasterId auto-resolution

`packages/bot/src/platform/twitch-adapter.ts`, `subscribe()` (line
~307): today, when `deps.broadcasterId()` is empty, subscribe marks
"Set the channel, then connect the bot." and returns — and nothing can
ever fill the id, because the frame-learned path (`onBroadcasterId`)
only fires after a subscription delivers frames. Close the loop with
existing primitives:

- When `broadcasterId()` is empty **and** `deps.botUserId()` is
  present **and** `deps.channelLogin?.()` returns a non-empty login:
  attempt **one** resolution per `subscribe()` call —
  `deps.helix.userByLogin(login)`.
- On a hit: call `deps.onBroadcasterId(profile.id)` (the **same**
  persistence path frame-learning uses — do not invent a second one)
  and proceed to build the subscription with the resolved id.
- On a miss or a thrown error: behave **exactly** as today (same
  status mark, return without subscribing). Log the failed attempt at
  error level with the adapter's existing `deps.log`, following the
  subscribe failure log's shape.
- On success, log the resolution (info level, adapter's log) — the
  diagnosability rule: attempt, identity result, and outcome are all
  in the log.
- When `broadcasterId()` is already set, `userByLogin` must not be
  called at all.

Tests (adapter-level, stub helix/deps per the existing twitch-adapter
test patterns): (a) empty id + resolvable login → subscription POST
carries the resolved broadcaster id, `onBroadcasterId` called with it;
(b) empty id + unresolvable login (null) → no subscription POST,
status text unchanged from today's behavior; (c) empty id + helix
throws → same as (b), error logged; (d) id already set → zero
`userByLogin` calls, subscription uses the set id.

## 3. E2 — YouTube `liveStatus().connected` honesty

`packages/bot/src/platform/youtube-adapter.ts`, `liveStatus()` (line
~198) returns `connected: true` **unconditionally** — the adapter
reports a healthy YouTube connection even with no channel configured
and no session. R22 (hosted status) is meaningless until this is
honest.

Requirement: `connected` derives from the adapter's **existing**
tracked state — the API session's presence and the page reader's
tracked health (the adapter already tracks reader status/failures via
its `noteReader`/status machinery; read the adapter and use what it
already keeps — **no new subsystem, no new persisted state**). The
derivation must satisfy:

- No channel configured and no API session → `connected: false`.
- Page reader running and healthy (reading the configured channel)
  → `connected: true` even with no API session (read-hold is a real
  connection — the inventory's exit-proof analysis treats it as one).
- Page reader in a failed state (per the adapter's existing failure
  tracking) → `connected: false`.
- API session present → `connected: true`.

State exactly which existing fields your derivation reads, in the run
report. If a case above cannot be expressed with the adapter's
existing state, say so in the run report rather than inventing state —
the coordinator will rule on it at audit.

Do not change `live`, `liveKnown`, `detail`, `title`, or
`liveChatId` semantics. `accountCard()` already computes
`Boolean(tokens) && live.connected` — check its result stays sensible
under the new derivation for both account modes and note any
interaction in the run report.

Tests for the four cases above, in the existing youtube-adapter test
patterns.

## 4. E4 — `followCache` eviction

`packages/bot/src/platform/twitch-session.ts` (line ~40): `followCache`
entries are freshness-checked at 10 minutes on read (line ~143) but
**never evicted** — a long stream with many unique chatters grows the
map monotonically. Add eviction of stale entries (older than the same
10-minute freshness window) at the cheapest in-pattern point — on
`set` (line ~148) is the expected spot: sweep stale entries before/as
part of inserting. Keep it O(size of cache) at most per insert and do
not change the freshness semantics, the cached value shape, or any
lookup behavior for live entries.

Test: seed entries with timestamps older than the window (per the
existing twitch-session test patterns for time), perform a set, and
assert the stale entries are gone while fresh entries survive;
followage lookups for fresh entries behave exactly as before.

## 5. Gates

The repo's full gate set, all green: typecheck, lint, and the full
test suite. (One known pre-existing local-environment failure — the
rvc-helper test under the Mac's Python 3.9, reproduced at base in
earlier waves — is not a regression; if it appears, confirm it fails
identically on unmodified `main` and say so in the run report rather
than touching it.)

## Not in this wave

Channel-account mode (inventory A2 — follow-on, explicitly not v1),
any portal page change, EventSub reconnect backoff (E5 — note only),
desktop app changes, control-plane changes, and **no re-pin of the
control plane's bot image** — these bot changes ship in the next
pinned bot release on the normal release cadence.
