# RUN-REPORT-SA-2 — widget instance binding

Branch `sa/2-widget-binding`, created from `main` @ `ea39c58`. Not pushed,
no PR, no release. Design of record `docs/design/socket-auth.md` (§6, §13).

## What landed

The SA-2 batch wires widget instance binding end to end, staged behind
`SOCKET_AUTH_ENFORCED` (still `false`). With the flag off, every observable
behavior is today's; with it on (exercised only in tests), package-widget
instances are bound to `(connection, instance)` via HMAC capability tickets.

## Files touched

- `src/main/overlay-tickets.ts` — added `TicketSigner.mintWidgetTicket(inst, conn)`
  (claims `{scp:"widget", inst, conn}`, `exp` = now + 3600 s, the injected clock).
- `src/main/server.ts` — `OverlayServer` gained `onLayoutSent` (fired per layout
  client whenever a *layout* frame is delivered) and an `overlayAuth` getter so the
  chat stage can reach the signer/enforce wiring.
- `src/main/widget-host.ts` — the host side: `WidgetAuth` deps, a `delivered`
  map of held tickets per `(client, instance)`, `packageInstances()`,
  `mintTicketsFor()`, `verifyStamp()`, `documentAuthorized()`, stamp verification
  in `handleText`, refresh-ready handling in `dispatch`, `drop()` clears held
  tickets, and the `serve()`/`document()` no-data check seam.
- `src/main/stages/chat.ts` — wires `auth` into `WidgetHost`, registers
  `onLayoutSent`, pre-mints on layout connect, and passes the request credential
  into the widget document route.
- `src/main/redeems/combined-overlay.ts` — injects the `scTokenEnforce` token
  (`String(SOCKET_AUTH_ENFORCED)`) into the layout shell script.
- `src/overlay/layout.ts` — the shell side: ticket hold/stamp/queue/refresh
  driven by the shared holder; consumes the `widget-tickets` frame.
- `src/shared/widget-ticket-shell.ts` (new) — the pure ticket holder (hold/stamp/
  drain/current) the shell uses, kept free of DOM/socket/timer so it is unit-testable.
- `tests/overlay-widget-binding.test.ts` (new) — 13 tests.
- `collab/WIP.md` — claim row (branch/area).

## conn-id assignment and lifetime

The `conn` claim is the layout client's existing per-connection id:
`OverlayServer.acceptUpgrade` assigns `client.id = crypto.randomUUID()`
(`src/main/server.ts:513`) once per admitted socket. It lives for the lifetime of
that WebSocket connection and is cleared when the client is removed on close.
The chat stage keys `layoutSockets` by the same `info.id`, so `conn` is the same
value the `WidgetHost` receives as `clientId` and the value `handleText` checks
(`claims.conn === clientId`). No new id is minted for widgets; the design's
"fresh per-connection id the server assigns the layout client at connect" is the
pre-existing socket client id.

## Where the shell holds the ticket (and why package code can't reach it)

The ticket lives inside `createWidgetTicketHold()`'s closure, referenced by
`var ticketHold` in `layout.ts`'s IIFE. `widget-ticket-shell.ts` stores tickets in
a private `Map` that is never returned or assigned to any shared object. Package
code runs in a separate `sandbox="allow-scripts"` iframe (opaque origin), and the
ticket is never posted into the iframe, never written to `window`/the DOM, and
never appears in the messages the package receives — the only frame the package
sees is its own postMessage data. So package JavaScript has no reference by which
to reach the held ticket.

## Tests (13 new, `tests/overlay-widget-binding.test.ts`)

- Host verification: genuine stamped `ready` dispatches after pre-mint; a frame
  stamped with another instance's genuine ticket → dropped; expired stamp →
  dropped; stamp for a different connection → dropped; no stamp → dropped.
- Refresh: a second `mintTicketsFor` replaces the held ticket and frames stamped
  with the old ticket are dropped while the new one dispatches.
- Down-frame routing: a widget load reaches only the connection that readied it.
- `serve` no-data seam: document served only with a valid widget (same instance)
  or doc ticket when enforcing; a different instance's ticket → 401; bypassed when
  the flag is off.
- Shell holder (pure): queues up-frames until the ticket arrives then stamps them
  in order; swaps in a refreshed ticket and stamps with the new one.
- Pre-mint on connect: a raw enforcing layout client receives a `widget-tickets`
  frame at connect and a stamped `ready` produces a `widget-load` down frame.
- Flag off: a ticketless `ready` still dispatches and no `widget-tickets` frame is
  minted.

## Gates

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, 135 warnings. Baseline was recorded 134 at SA-1; the
  +1 is pre-existing drift from the SA-1F merge (none of my files add a warning —
  the only warning in a touched file is `widget-host.ts`'s pre-existing
  `[...this.sessions.keys()]` spread).
- `npm test` — full suite **3224 passed / 3225**; the sole failure is the standing
  waived `widget-registry` browser timeout (`TimeoutError: Waiting failed: 30000ms
  exceeded`), identical to the documented macOS flake.
- Targeted overlay/widget/layout suites (11 files, 99 tests) green unmodified;
  the new binding suite 13/13.

## Interpretations of §8/§6 (stated plainly)

1. **`widget-tickets` frame shape.** The brief's deliverable 1 says
   `[{instanceId, ticket}]`; design §6 says `{type:"widget-tickets", tickets:{<id>:{ticket, exp}}}`.
   I emit `{type:"widget-tickets", tickets:[{instanceId, ticket, exp}]}` — the
   brief's array, with `exp` added because the shell's synthetic-ready timer needs
   the expiry it cannot decode from the opaque HMAC ticket.
2. **"Old ticket after replacement → dropped" requires host-held tickets.** A
   stateless verify alone would still accept a superseded-but-unexpired ticket.
   I hold the most-recently-delivered ticket per `(client, instance)` in the host
   (mirroring the server's existing per-client `claims`/`ticketExp`), and
   `verifyStamp` requires the presented ticket to equal the held one. This does
   not contradict §3's "no ticket state is stored" (that is about the ticket
   format, not this per-connection in-memory map).
3. **Built-in frames ride the page ticket by construction.** Built-ins have no
   `packageId`, never enter `WidgetHost` and never produce `widget-up` frames (the
   shell renders them natively), so "built-in frames flow while enforcing" needs no
   code — the shell's ticket holder only ever sees package iframe frames.
4. **Down-frame swallow is pre-existing.** `deliverWidget` already returns when
   `widgetFrames[payload.id]` has no frame, so a down-frame addressed to a
   different instance is swallowed as today; no change was needed beyond keeping
   it intact.
5. **`serveDocument` no-data check.** The seam accepts a `widget` ticket for the
   instance or any valid `doc` ticket; the doc ticket's audience binding is SA-3's,
   not wired here. The widget document route now reads `?ticket=`/`?doc=`, but the
   page does not present one yet — the check is exercised directly in tests and is
   bypassed while the flag is off.

---

# SA-2F — Ember audit fixes

Branch `sa/2f-audit-fixes`, created from `main` @ `568a816` (SA-2 merged). Not
pushed, no PR. Audit of record: `docs/design/socket-auth-ember-audit-sa2.md`
(copied from the checkout-root `SA2-EMBER-AUDIT.md`, which stays untracked).
`SOCKET_AUTH_ENFORCED` stays **false** throughout. This batch lands audit §5
items 1–4 and 6–7; item 5 (document presentation) is SA-3's and is present here
only as the seam test cases named below.

## Per-item what landed

### Item 1 — F1 (Major): `enforced` can never be true
- `src/overlay/layout.ts`: `scTokenEnforce` is now `declare const …: boolean`
  and the comparison is `scTokenEnforce === true`. The baking side
  (`combined-overlay.ts` already baked `JSON.stringify(SOCKET_AUTH_ENFORCED)`,
  a bare boolean literal) was left as-is, so the two sides now agree end to end.
- Regression test: `tests/overlay-widget-binding.test.ts` ("renders the layout
  shell so the baked enforce literal is type-consistent…") renders
  `layoutShellScript`, extracts the `var enforced = …` expression, evaluates it
  with `new Function`, asserts it equals `SOCKET_AUTH_ENFORCED`, and regex-pins
  the shape `/^(true|false) === true$/` so a drift back to `=== "true"` goes red.

### Item 2 — F2 (Major, test): pin the refresh-ready path
- Host tests (three): a valid stamped `refresh:true` ready delivers a fresh
  `widget-tickets` frame and does **not** change the `widget-load` count; an
  invalid-stamp **and** an expired-stamp refresh are dropped with no mint; a
  refresh-ready for an instance with no session behaves as a real ready
  (exactly one load).
- Shell unit-pin: `refreshDelayMs` normal value (3540 s) and the 1 s floor.
- Not pinned (stated plainly): the timer arming in `layout.ts` (`armRefresh`)
  is **not** unit-tested — the existing `new Function(script)` pattern runs the
  whole shell IIFE, which needs DOM + WebSocket, so the internal timer closure
  is unreachable. Only the pure `refreshDelayMs` is pinned.

### Item 3 — F3 (Major): re-mint invalidation + lapse recovery
- (a) `mintTicketsFor` no longer replaces a still-valid held ticket: it verifies
  the held ticket and skips instances with more than 120 s of life remaining,
  minting only missing or ≤120 s instances. The frame then carries only the
  (re)minted entries; an empty result sends nothing. `signer.nowSeconds()` was
  added to the `TicketSigner` interface so the expiry math uses the injected
  clock (the fake-clock tests must agree with the signer).
- (b) Lapse bootstrap: host `bootstrapReady` accepts an **unstamped** `ready`
  only when the instance is in `packageInstances(clientId)`, mints fresh
  tickets, and the ready is processed as a first ready. No other command
  bootstraps; a stamped-but-invalid frame never bootstraps. Shell side, the
  refresh timer sends the synthetic ready **unstamped** (with `refresh:true`)
  when the held ticket is already expired, and keeps the stamped path otherwise.
- Tests: host re-mint (still-valid not replaced; near-expiry replaced) + the
  two real-socket tests below ("re-send over a socket", "lapse recovery over a
  socket"). The existing "replaces the held ticket" test was updated (clock
  advance 60 s → 3540 s) because replacement now requires the ≤120 s window.

### Item 4 — F4 (Major): bound + forget in the shell holder
- `src/shared/widget-ticket-shell.ts`: per-instance pending queue capped at 32
  (`stamp` returns a new `dropped` result at the cap); `forget(instanceId)`
  clears the held ticket and pending queue; `current()` returns a copy, not the
  live entry.
- Wired into `layout.ts` `forgetWidget` (clears the held ticket/pending queue
  **and** the armed refresh timer). `relayWidgetUp` now treats any non-`frame`
  result as "not sent now".
- Tests: queue stops growing at 32; `forget` clears both maps (a later stamp
  queues as if new); `current()` mutation does not leak into the held ticket.

### Item 5 — F6 + F7 + F8 cheap items
- **F6:** `drop()` prunes `delivered` over the union of session and delivered
  keys. Test: mint-then-disconnect without a ready leaves no held state (a frame
  stamped with the pruned ticket no longer dispatches).
- **F7:** at the WS level, the connect-time `widget-tickets` ticket is decoded
  and its claims asserted — `scp === "widget"`, `inst === WIDGET_ID`, `conn` is a
  36-char UUID string (the server-assigned per-connection id), `exp` sane.
- **F8:** the refresh branch is gated on `enforce` (a flag-off `refresh:true`
  ready re-loads exactly as pre-SA-2 — test pins it); `onLayoutSent` listener
  invocations and the socket-open mint call are wrapped in try/catch so a
  minting throw can't abort layout delivery or kill a just-admitted socket.
- **Document seam cases (from F5):** `serve()` with an expired widget credential
  and a wrong-scope (chat) credential → 401 while enforcing. Route-level
  extraction and presentation wiring remain SA-3's.
- **Design doc:** §6's `widget-tickets` frame shape is amended to the shipped
  array form `{type:"widget-tickets", tickets:[{instanceId, ticket, exp}]}` with
  a one-line note.

## Red/green evidence (verified by executed mutation)

- **Item 1 rendered-script test.** Reverting the comparison to
  `scTokenEnforce === "true"` (and `declare …: string`) makes the test fail:
  `expected 'false === "true"' to match /^(true|false) === true$/` — the
  type-consistency guard goes red, exactly as the audit predicted (the plain
  `evaluate → equals const` leg passes both ways because `false === "true"` is
  coincidentally false today). Restored to `=== true`, the test is green.
- **Item 2 mutation (c).** Applying the audit's mutation — `handleText` skips
  `verifyStamp` when `refresh` is present (`if (row.refresh !== true && !…)`) —
  makes **three** tests fail: "drops an invalid-stamp or expired-stamp refresh
  without minting", "accepts an unstamped ready only for a bound instance, mints
  fresh tickets, and loads", and "recovers a lapsed ticket…" (socket). The first
  is the direct refresh-verification pin; the latter two fail because skipping
  the verify+bootstrap gate for a `refresh:true` frame also suppresses the
  bootstrap's re-mint. Reverted, all 31 pass.

## Gates

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, **134 warnings** (baseline unchanged; the Item 1
  test adds one `no-implied-eval` for `new Function`, offset by the `drop()`
  rewrite removing the pre-existing `widget-host.ts` `no-useless-spread`).
- `npm test` — full suite **3242 passed / 3243**; the sole failure is the
  standing waived `widget-registry` browser timeout (`TimeoutError: Waiting
  failed: 30000ms exceeded`).
- Targeted `tests/overlay-widget-binding.test.ts` — 31/31 (was 13/13).

## Stated plainly

- **Two existing tests changed, not just added.** "drops a frame with no stamp"
  became "drops an unstamped non-ready frame": an unstamped `ready` for a bound
  instance is now a legitimate bootstrap (F3's intent), so the "no stamp →
  dropped" pin moved to a non-ready command. The "replaces the held ticket" test
  now advances the clock into the ≤120 s window, since replacement is no longer
  unconditional. Both are deliberate consequences of F3, not regressions.
- **Not pinned:** the shell timer arming (`armRefresh`) and the shell-side
  expired-ticket→unstamped-ready branch, both in `layout.ts`. No DOM/fake-timer
  harness exists in the suite; the `new Function(script)` pattern can't reach
  the IIFE-internal timer. The host-side bootstrap and the real-socket lapse
  test (which sends the shell's unstamped ready) cover the behaviour the shell
  triggers; the shell's own timer code is exercised only through
  `refreshDelayMs`.
- **Not landed (not in this batch):** the audit's two remaining F8 nits — the
  "stamped-size edge" (the 65536 cap now applies to the stamped text) and the
  "timing" note (held-ticket equality is a plain `!==` before the constant-time
  compare) — are not in §5's required list and were left as-is.
- **Nothing in the audit I could not reproduce or disagree with.** F1's
  `true === "true"` divergence reproduced exactly (executed probe); F3(a)'s
  in-flight invalidation and F3(b)'s missing bootstrap are the code paths shown;
  F4's unbounded queue and F6's session-keyed `drop` leak were both as described.
