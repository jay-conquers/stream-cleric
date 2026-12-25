# SA-1 run report — socket-auth server core

Branch `sa/1-server-core` (from `sa/socket-auth` @ d3325f8). Not pushed, no PR,
no release. One WIP commit `63c638a`.

## What landed

All of SA-1 behind the module-level staging flag `SOCKET_AUTH_ENFORCED = false`
(`src/main/overlay-tickets.ts`). With it off (the shipped default), runtime
behavior is byte-for-byte today's — including today's check *order*, see the
reorder note below.

### Files changed

- **`src/main/overlay-tickets.ts`** (new) — scope enum + `PATH_SCOPE` table,
  `TicketClaims`/`TicketBindings`/`TicketSigner`, `createTicketSigner(key,
  {nowSeconds})` with `mint`/`verify`/`mintSocketTicket`/`mintDocTicket`. The
  `v1.<base64url(JSON)>.<base64url(HMAC-SHA256(key,"v1."+payload))>` format;
  `verify` recomputes with `timingSafeEqual`, then runs the pinned claim
  validation (finite `exp > now`, `scp` ∈ enum, string claims ≤ 128 chars,
  `ed` ∈ {0,1}) and expiry; any failure → `null`, and it never throws on
  hostile input. TTL constants 600 / 3600 / 3600. `SOCKET_AUTH_ENFORCED = false`.
- **`src/main/overlay-auth.ts`** (new) — `OverlayAuthStore` on
  `McpStore`/`private-file` patterns: `ensurePrivateDir` + `readJson`
  `overlay-auth.json`; a missing/malformed/wrong-shape secret regenerates 32
  random base64url bytes and persists through a serialized `writing` queue.
  `rootSecret()`/`signingKey()` (HMAC-SHA256 under
  `"stream-cleric/overlay-ticket-key/v1"`, cached)/`signer()`/
  `verifyRootKey()` (SHA-256 + `timingSafeEqual`, never `===`)/`rotate()`
  (write-then-swap, with a comment documenting the crash-window semantics).
- **`src/main/server.ts`** — optional third constructor arg
  `{ livenessMs?, nowMs?, auth?: OverlayServerAuth }` (backward compatible;
  existing call sites unchanged). When enforcing: §5 pinned order
  Host/Origin → whitelist → WS-key/Upgrade → ticket (401 identical empty body,
  no `WWW-Authenticate`, no per-attempt log) → per-scope cap → global cap →
  101. Claims drive `preset`/`editor`/`layoutId`. Client record gains
  `scope`/`claims`/`ticketExp`/`refreshSentForExp`. §7 per-scope caps
  (chat 8 / alerts 6 / tts 6 / events 4 / polls 4 / layout 8). §4 push-refresh
  in `checkLiveness` (mint + `ticket-refresh` frame, `doc`/`widget` skipped).
  §5/F5 text-dispatch gate (`tts-done` only from `/ws/tts`, `overlay-hello`
  only from `/ws/alerts`). `dropAllClients()`, `checkSideDoor(req, scope)`.
  The two audited error paths (`handle`/`upgrade` catches) now run
  `redactUrl` over the message.
- **`src/main/runtime-core.ts`** — constructs an `OverlayAuthStore` on the app
  data dir and passes `{ signer: () => store.signer(), enforce:
  SOCKET_AUTH_ENFORCED }`; adds a `rotateOverlayAuth()` seam (rotate + drop
  clients). No IPC/UI.
- **`src/main/redeems/engine.ts`**, **`src/main/alert-overlay-log.ts`**,
  **`src/main/shoutout-clips.ts`** — the four POST side doors now call
  `server.checkSideDoor(req, "alerts")` first; on false → 401 JSON
  `{error:"Unauthorized"}` and no state change (log route checks before the
  write and latch set).
- **`src/main/emotes/catalog.ts`** — `redactUrl(url)` on the fetch-failure log
  extra.
- **`tests/overlay-socket-auth.test.ts`** (new) — 15 tests against a real
  `OverlayServer` with enforcement on.

## Seams I chose where the brief left room

- **Injectable clock.** The brief said "`nowSeconds()` param with a default" for
  the minters. I put `nowSeconds` on `createTicketSigner`'s options (used by
  `verify` and the minters) *and* added `nowMs` to `OverlayServer`'s options
  (used by push-refresh + `openedAt`). Driving both from one fake clock lets
  the push-refresh test run with zero real-time waits and no flakiness.
- **Convenience minters live on the signer** (not a separate factory), since
  the runtime only ever has the signer in hand.
- **`rotateOverlayAuth()`** on `RuntimeCore` is the "falls out naturally" seam;
  it's the only rotation entry point and is unreferenced, as the brief allows.
- **Reordering is scoped to enforcement.** The brief pins the §5 order but also
  requires "when not enforcing, behavior is exactly today's". Today's code
  checks the global cap *before* the whitelist; I preserved that exact order on
  the non-enforcing path and applied the pinned order only when enforcing. This
  keeps the existing `fw6` 40-client cap test green (it relies on the old
  order and no per-scope caps).

## Tests

New `tests/overlay-socket-auth.test.ts`: **15 passed / 15**. Covers the §12
SA-1 lines: 401 matrix on all 8 paths (missing/malformed/bad-sig/expired/
wrong-scope, bodies identical+empty), claims identity vs. contradicting query,
pinned order (bad ticket + unknown path → 404; bad ticket + full cap → 401),
per-scope cap + other-scope admission, cross-scope text gate both directions,
push-refresh + reconnect-after-expiry, side doors (no header → 401/no state/no
log; valid header → as today; connection route → 401/no log), rotation
(store-level restart-after-rotate + server-level drop-all-clients + close
listeners), log-discipline canary, and staging-flag-off.

## Gate numbers

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — **0 errors / 135 warnings**, exit 0 (baseline is ~134–136;
  no warnings in the new or touched files).
- `npm test` — **3193 passed / 1 failed (3194 total)**. The single failure is
  `tests/rvc-runtime.test.ts` "surfaces received and total bytes from the
  runtime while downloading" — the standing waived rvc-runtime download-progress
  timeout. Nothing else failed.

## Found vs. the design (stated plainly, not improvised around)

1. **Global `MAX_CLIENTS` 40 is unreachable under enforcement.** The per-scope
   caps sum to 36 (8+6+6+4+4+8) < 40, and `doc`/`widget` are never upgrade
   scopes, so the global-cap check can never fire while enforcing. This is
   exactly what design §7 documents ("sum 36, under the unchanged global
   MAX_CLIENTS 40, leaving headroom"), so it is a backstop, not a bug I
   introduced. Consequence for the test matrix: the "global cap still applies
   after scope caps" bullet cannot be exercised as a *distinct* 503 under
   enforcement (a 37th client is scope-refused before any global concern); I
   covered the scope caps + other-scope admission, and the global cap remains
   exercised on the non-enforcing path by the pre-existing `fw6` test.
2. **`new URL` position (non-enforcing).** My reorder keeps the non-enforcing
   global-cap-before-whitelist, so `new URL` still runs after the global cap on
   that path — matching today byte-for-byte. (On the enforcing path it runs
   before the whitelist, as §5's pinned order requires.)
3. **Doc-ticket audience validation.** `verify` accepts an `aud` claim (≤ 128
   chars) but does not check it against a resolved page — §4's document-route
   audience binding is SA-3 work (SA-1 only needs the claims type + validation
   shape). No silent improvisation: the claim is carried, nothing consumes it
   yet.
4. **Log discipline scope.** For the two `server.ts` error paths I applied
   `redactUrl` to the message. `redactUrl` drops a whole-URL query string; for
   a prose message containing a URL it falls through to `redact()`. Node's
   `new URL` error messages do not embed the input, so the query-bearing
   request path never reaches these messages today — the change is defensive
   and minimal, as the brief asked, with no logger refactor.

## Send-back 1

Coordinator audit of `63c638a` flagged one defect in §4 push-refresh; everything
else in the batch passed audit. `OverlayServer.pushRefresh()` set
`client.refreshSentForExp = verified.exp` after every send, so from the first
refresh on, `refreshSentForExp === client.ticketExp` held forever and the guard
`if (client.refreshSentForExp === client.ticketExp) continue;` blocked every
subsequent refresh — a connection received exactly **one** refresh in its life,
and ~20 minutes into a stream the page's stored ticket goes stale, defeating the
point of §4.

### Fix

`src/main/server.ts` records the expiry the refresh is sent **for** (the
`ticketExp` current at send time) before minting, then assigns that to
`refreshSentForExp` after the send:

```ts
const forExp = client.ticketExp;
… mint + send …
client.ticketExp = verified.exp;
client.refreshSentForExp = forExp;
```

Walk-through: at E2−60, `refreshSentForExp` (E1) !== `ticketExp` (E2), so the
second refresh fires; after it `refreshSentForExp` = E2 = `ticketExp`, so the
30 s liveness tick does not spam duplicates inside the same window.

### Regression test

Extended the `SA-1 push-refresh` coverage in
`tests/overlay-socket-auth.test.ts` (same fake-clock pattern): after the first
refresh, advance the clock to within 60 s of the *refreshed* ticket's expiry
and assert a **second** `ticket-refresh` frame arrives with a later `exp`; then
advance past the first refresh's expiry and assert a reconnect presenting the
second refreshed ticket is admitted. Verified both directions via `git stash`
of the `server.ts` fix alone (test kept): the test times out waiting for the
second frame on the pre-fix tree (15 passed / 1 failed), and passes with the
fix (16 passed / 16).

### Gate numbers (fresh)

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — **0 errors / 135 warnings**, exit 0 (baseline unchanged; no
  new warnings in the touched files).
- `npm test` — **3194 passed / 1 failed (3195 total)**. The single failure is
  the standing waived `tests/widget-registry.test.ts` browser-timeout flake.
  Nothing else failed.

## Next

- Ember audit of the SA-1 ticket core (the commissioned audit point).
- SA-2 (widget instance binding) builds on `TicketClaims.inst`/`conn` and the
  `widget` scope already present here.
