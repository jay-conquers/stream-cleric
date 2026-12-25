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
