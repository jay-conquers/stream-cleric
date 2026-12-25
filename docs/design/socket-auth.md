# Socket auth — Option C capability tickets (SA-0 design)

**Status:** Final for build, Dec 24, 2026. Ember review verdict:
**APPROVE WITH CHANGES** — all 13 required changes folded into this
revision (review of record: `docs/design/socket-auth-ember-review.md`).
Supersedes the sketch in
`socket-auth-redesign-estimate-2026-12-24.md` where the two differ;
the estimate's inventory and rulings stand.
**Scope:** issues #627, #628, #629, #630 (remaining halves after FW-6,
PR #647) plus the four unauthenticated HTTP side doors.
**Rulings (Jay, Dec 24, 2026 — settled, not reopened here):** hard-break
migration, no grace release; installed package widgets require tickets,
built-in widgets ride the page ticket; no hosted infrastructure in this
wave, but the protocol must not need redesign for hosted.

## 1. Verification of the estimate against main @ 613a7fa (SA-0)

Every load-bearing claim in the estimate was re-read at the current tip
(v0.42.0 + bookkeeping), and independently re-verified by the Ember
review. All confirmed; drifts are FW-6's, already accounted in the
issue annotations:

| Estimate claim | At 613a7fa |
|---|---|
| Hand-rolled WS; `acceptUpgrade` admits on Host/Origin checks with no credential; identity self-asserted from query params | Confirmed — `src/main/server.ts` (now 669 lines; FW-6 added ping/pong reaping and the redacted, path-scoped chat shape). `acceptUpgrade` also checks `closing`, the path whitelist, and the WS key/Upgrade headers, and today checks the global cap *before* the whitelist — §5 pins a new order |
| Missing `Origin` passes | Confirmed — `src/main/loopback-guard.ts:12-13`. (The HTTP path has one more exception, `widgetNavigationAllowed` for sandboxed widget documents; it admits no authority — §10) |
| 8 socket paths | Confirmed — the `acceptUpgrade` whitelist |
| Side doors: `POST /overlay/alerts/done`, `/log`, `/connection`, shoutout-clip DONE | Confirmed — `redeems/engine.ts:119`, `engine.ts:109`, `alert-overlay-log.ts:35`, `shoutout-clips.ts:119`; these are the only four POST routes on the overlay server. The shoutout DONE poster is the alerts page only (`overlay/alerts.ts` via `overlay-page.ts`) — §8 needs no second scope |
| Alerts socket open calls the redeems engine's `begin()` | Confirmed — `engine.ts:138` via `server.onSocketOpen` |
| Widget traffic authenticated by claimed instance id only; quota keyed by instance | Confirmed — `widget-host.ts` `handleText`/`locate`/`allow`. `locate()` also scopes by the client's claimed layout/editor — which today come from the same unauthenticated params, so the conclusion stands; post-SA both come from ticket claims |
| Pages built via prefix-aware builders with `scToken*` substitutions; chat + alerts documents cached | Confirmed, with the correction that substitutions are **build-time** (`renderOverlay` token replacement; the cached documents are built once in constructors and re-served verbatim). The ticket substitution in §4 is a *new* per-request phase, not "the same pattern" — see §4's pinned seam (F6) |
| MCP store is the private-file/digest precedent; a per-install secret already exists in `mcp.json` | Confirmed — `mcp-store.ts` (digest + `timingSafeEqual` compare at :217–229 is the pattern §4's key compare follows). The install secret also keys media/source ids (`install-ids.ts`), which is why §2 gives the overlay its **own** root |

New facts the estimate did not have:

- **The layout shell already binds widget iframes to instances
  browser-side**: it stamps the instance id onto each relayed
  `widget-up` frame by matching `event.source` against its frame map
  (`src/overlay/layout.ts:734–742`). A package script cannot fake
  which iframe it is. §6 builds on this: instance tickets are held by
  the shell and never enter a widget's JS context.
- **Built-in widgets never reach `WidgetHost`** — `locate()` requires a
  `packageId`; built-ins have none and are rendered by the shell
  itself. "Built-ins ride the page ticket" is therefore automatic, not
  a special case.
- Client socket construction lives in exactly five places:
  `src/overlay/chat.ts:203`, `alerts.ts:555`, `tts.ts:458`,
  `poll.ts:34`, `layout.ts:761`. Page-side plumbing has a small,
  enumerable surface. Two of the five (`poll.ts`, `layout.ts`) have
  **no** socket failure handling today — §4 names adding it in SA-3.
- **No first-party client connects to `/ws/events`** anywhere in
  `src/` (server whitelist + one broadcast only). See §3/§12: the
  scope exists but is minted into no page.
- The desk preview URL is composed in the renderer
  (`ChatOverlayView.tsx:734`), and it is one of several URL composers
  that must be inventoried before any URL is keyed — §4's composer
  rules (F9).

## 2. Trust root — the overlay root secret

A new `OverlayAuthStore` (following `McpStore`'s private-file
patterns):

- File `overlay-auth.json` in the app data dir, written with
  `writePrivateJson` (0600). Holds one field: the root secret, 32
  random bytes, base64url.
- **Separate from the MCP install secret on purpose**: that secret
  also derives media/source ids; rotating the overlay key must not
  churn ids, and rotating ids must not break overlay sources.
- Generated on first run; stored recoverable (not digest-only)
  because the desk must re-display the overlay URL at any time — the
  same posture as the install secret in `mcp.json`. Never logged. Its
  only persistent home is `overlay-auth.json` (§4's composer rules
  keep it out of status snapshots, settings, and diagnostics).
- **Rotation** (desk action, SA-1 plumbing + SA-3 UI): replace the
  secret, **write-then-swap** — persist the new secret through the
  store's write queue and await it *before* swapping the in-memory
  signing key, so a crash mid-rotation cannot resurrect the old root
  on restart. Rotation changes the signing key (§3), so every
  outstanding ticket dies at once, and the server drops all current
  overlay clients via a dedicated drop-all-clients API (SA-1 adds it;
  `stop()` is teardown, not rotation). The streamer's pasted sources
  then show the refusal page (§4) until re-pasted with the new URL.
  That is the intended semantics of "I think my overlay URL leaked":
  one click, everything old is dead, re-paste once.

## 3. Tickets

Stateless HMAC tickets, minted and verified server-side:

- Signing key: `HMAC-SHA256(rootSecret, "stream-cleric/overlay-ticket-key/v1")`.
- Format: `v1.<payload>.<sig>` where `payload` is base64url(JSON
  claims) and `sig` is base64url(`HMAC-SHA256(signingKey, "v1." + payload)`).
  Verification recomputes and compares with `timingSafeEqual`, then
  checks `exp` against server time. No ticket state is stored.
- Claims: `v: 1`, `scp` (scope), `exp` (unix seconds). Optional
  bindings: `preset`, `layout`, `ed` (editor 0/1), and — on `doc`
  tickets — `aud` (audience, §4). Instance tickets (§6) add `inst`
  (instance id) and `conn` (the layout connection's client id).
  (No `jti`: nothing would consult it — dropped per review F12.)
- Claim validation is pinned: `exp` a finite number; `scp` in the
  scope enum (unknown scopes rejected before any path dispatch);
  `preset`/`layout`/`inst`/`conn` strings with a 128-char cap;
  `ed` ∈ {0,1}. Anything else → treat as malformed → 401.
- Scopes — one per socket family, fixed as a path→scope table in one
  place in code:

  | Scope | Paths / use |
  |---|---|
  | `chat` | `/ws`, `/ws/chat`, `/ws/overlay-chat` |
  | `alerts` | `/ws/alerts`; also the side-door header (§8) |
  | `tts` | `/ws/tts` |
  | `events` | `/ws/events` — **reserved**: minted into no first-party page (no client exists); kept so hosted/custom sources share the protocol |
  | `polls` | `/ws/polls` |
  | `layout` | `/ws/layout` |
  | `doc` | sub-document fetches (§4) |
  | `widget` | instance tickets (§6) — never presented at upgrade |

- TTLs: socket tickets **600 s**; `doc` tickets **3600 s** (diverging
  on purpose — §4); `widget` tickets **3600 s** with pre-expiry
  refresh (§6). TTL bounds *admission*: a live socket is not
  re-checked; §4's push-refresh keeps a live page's stored tickets
  current, and rotation (§2) is the mechanism that reaches live
  sockets.

## 4. Page-load authentication, ticket delivery, and renewal

The document GETs — `/overlay`, `/overlay/chat`, `/overlay/alerts`,
`/overlay/tts` — are the trust-root channel. "Document" always means
the **resolved logical page**: `/overlay` resolves by its `layer=`
param and the layout-active branch (`stages/chat.ts:988–1009`) to one
of combined / chat / alerts / tts; mint sets and `doc` audiences key
on that resolution, never on the raw pathname.

- A document fetch must present `?key=<root secret>` or
  `?doc=<doc ticket>`. Neither, or a wrong one → **401 with a small
  HTML explanation page** ("This overlay source needs the current
  overlay URL from Stream Cleric"), so an OBS source shows words, not
  a void. The refusal response carries `Content-Type: text/html`,
  `Cache-Control: no-store`, **no `WWW-Authenticate`** (a challenge
  header would make CEF prompt instead of rendering the body),
  compact inline CSS, no external subresources — plus the
  parent-bubble script below. The four document routes also send
  `Referrer-Policy: no-referrer` (the widget documents already do;
  the keyed URL must never leak via Referer).
- **Key fetches** (top-level OBS sources, desk preview): claims are
  taken from the fetch request's query (`preset`, `layout`,
  `editor`) — the key holder is omnipotent anyway (§5's editor note).
  The `layout` claim is the **resolved** layout id: the server
  resolves the requested `?layout=` the same way the page build does
  (requested if resolvable, else the scenes default / active layout)
  and binds the resolved id.
- **Doc fetches** (sub-documents): claims are inherited **from the
  doc ticket only** — its `aud` must match the resolved logical page,
  and any identity query param (`preset`/`editor`/`layout`) that
  contradicts the ticket's claims → 401. (Non-identity params the
  page logic reads, like `fit`, are unaffected.)
- On an authenticated fetch the server mints the ticket set for the
  resolved page (combined = the union of its layers' scopes, minus
  `events`, which is minted for nobody) and serves the document with
  the set substituted in. **The seam, pinned (F6):** builders set the
  `scTokenTickets` token's value to a bare sentinel identifier
  `__SC_TICKETS__` (not `scToken`-prefixed, so `renderOverlay`'s
  leftover-token check passes, and not JSON-quoted, so the bundle
  reads `var scTickets = __SC_TICKETS__;`). Every document route —
  including `/overlay`, whose response is composed per request from
  cached fragments, and the `alertsPage()` embedding path — runs
  `replaceAll("__SC_TICKETS__", JSON.stringify(ticketSet))` on the
  final response string. The build hash covers the sentinel template,
  so hash stability (and the hello/reload mechanism) is unaffected.
- Sub-documents: the chat iframe inside the combined page
  (`combined-overlay.ts:106`) is fetched with a `doc` ticket minted
  server-side in the same pass that serves the parent, embedded in
  the iframe URL by the builder. Its claims are **layout-derived**,
  not copied from the top fetch: `preset` = the layout's chat-widget
  preset, `ed` = the shell's editor flag, `aud` = `chat`. The root
  secret itself appears only in top-level URLs.
- **Push-refresh (the renewal mechanism):** while a socket is live,
  the server sends `{type:"ticket-refresh", scope, ticket, exp}` on
  that socket shortly before its presented ticket expires (checked
  on the existing liveness-tick cadence; the server keeps the
  admitted claims + expiry on the client record). The page stores
  the fresh ticket for its scope and uses it for reconnects and for
  §8's side-door headers. A live page therefore never needs to
  reload for ticket expiry. Reload-on-refusal (below) is the
  fallback for a ticket that expired while its socket was down.
- **Refusal recovery:** if a socket upgrade is refused (401) or a
  socket closes before opening, the page reloads its document —
  rate-limited to one reload per 10 s — instead of spinning a
  reconnect loop. A **framed** sub-document cannot fix itself this
  way (its iframe URL carries a now-dead doc ticket), so it bubbles:
  the chat client posts an `sc-auth-failed` message to its parent,
  and the refusal page itself carries the same bubble as an inline
  script backstop; the parent (combined page) hears it and reloads
  the **top** document, which re-runs the key fetch and rebuilds all
  iframe URLs. 503 (cap) refusal is *not* a reload trigger — §7
  gives it socket-level backoff instead. `poll.ts` and `layout.ts`
  gain the failure handling they lack today as part of this (SA-3).
  The build-hash hello/reload mechanism is untouched and composes
  (a reload is a reload).

**URL composer rules (F9) — apply wherever an overlay URL is built:**
the root secret's only persistent home is `overlay-auth.json`.
Status snapshots (`overlayEndpoint`/`overlayPages`, the
`overlayUrl` snapshot fields in the redeems and sound-timer engines)
stay **unkeyed**; keyed URLs are composed with the URL API at the
point of use (copy button, preview iframe, Settings display) from a
keyed URL the renderer fetches from main on demand — transient UI
state, never written into broadcast snapshots, settings, or
diagnostics (SA-3 asserts the diagnostics deps never read
`overlay-auth.json` — true today). Existing string surgery on URLs
(the `overlayLinks` regex, the speech-URL `replace`, the preview's
`?editor=1` string concat) is replaced by URL-API composition in
SA-3; those sites break mechanically on keyed URLs and are part of
its inventory, along with `OverlayAddress.tsx`, `EventsPanel.tsx`,
and `RedeemsView.tsx`.

## 5. Socket upgrade, identity, and text dispatch

In `acceptUpgrade`, the check order is pinned (today's code checks
the global cap before the whitelist; SA-1 reorders):

1. Host/Origin (403, as today).
2. Path whitelist (404).
3. WS key/Upgrade headers (400, as today).
4. **Ticket**: read `ticket` from the query; verify signature,
   expiry, claim shape, and scope = the path's scope. Any failure →
   **401 with an identical empty body** for missing / malformed /
   bad-signature / expired / wrong-scope (no oracle, no
   `WWW-Authenticate`), destroy, done. Failed-ticket attempts are
   never logged per attempt at any level (the Logger has no debug
   level; a local flood must not spam the rotated log — silence here
   is deliberate. Amended at SA-1F per the SA-1 Ember audit, F10.)
5. Per-scope cap (§7), then global `MAX_CLIENTS` (both 503).
6. 101. `preset` / `editor` / `layoutId` on the client and in
   `SocketOpenInfo` come **from the ticket claims**; the query
   params are not read for identity at all.

**Text dispatch is path-gated (F5):** the generic text fan-out in
`server.ts` currently special-cases only pings by path, which would
let a leaked *chat* ticket send `tts-done` or a fake `overlay-hello`.
SA-1 adds a small gate table in the dispatch: `tts-done` is delivered
to generic listeners only from `/ws/tts` clients, `overlay-hello`
only from `/ws/alerts` clients (mirroring the existing ping gates).
Consumers are unchanged; a leaked ticket now admits only its own
scope, as §11 claims.

Consequences that fall out by construction:

- #627's remainder: no local process without a ticket receives any
  socket data; FW-6's redacted shape stays as defense in depth.
- #629 item 2: the alerts `begin()` on socket open can now only be
  triggered by an authenticated alerts client. `overlay-hello`
  likewise only ever arrives on an authenticated alerts socket, and
  FW-6's clear-on-match governs the latch.
- The `editor` claim, honestly: it is copied from an authenticated
  fetch, so it is integrity-protected in the ticket, but any
  key-holder can fetch with `editor=1`. Among key-holders the
  editor flag is a routing hint (preview vs live audience), not a
  security boundary — the adversary this design excludes is a
  process *without* the key.

**Log discipline (F10):** `redactUrl` drops the whole query string,
but the `Logger` does not call it — log lines pass through `redact()`,
whose regex matches OAuth/bearer/token shapes, **not** a bare
`v1.…` ticket or a base64url key. So: ticket, key, and doc values
must never be placed in a log line, extra, or error message in the
first place. SA-1 audits the concrete sites (URL-bearing extras such
as `emote/catalog.ts:104`'s raw `{url}`, raw error messages at
`server.ts:268,303`, and every new auth code path) and §12's canary
plants key/ticket strings through extra/message/error paths and
asserts their absence from `Logger.lines` and the log file. The
diagnostics bundle already scrubs via `redactText`, and its
MCP-audit exemption stays safe by one rule: a ticket is never an MCP
tool argument.

## 6. Widget instance binding (#628)

- **Pre-mint, not on-ready (F1):** when a layout connection is
  admitted and the server sends it the resolved layout (and again
  whenever a new layout is pushed to a live connection), the host
  resolves that layout's package instances (the `locate`/`layoutIds`
  machinery) and mints a `widget`-scope ticket per instance —
  claims `inst` = instance id, `conn` = the connection's client id,
  `exp` = now + 3600 s. Tickets are delivered in a shell-only down
  frame `{type:"widget-tickets", tickets:[{instanceId, ticket, exp}]}`.
  (The map form `{<id>:{ticket, exp}}` in the original text was superseded
  at SA-2; `exp` rides because the shell cannot decode the opaque ticket.)
  The shell consumes this frame itself; it is never forwarded into
  any iframe.
- The shell stores each instance's ticket. It **stamps** the stored
  ticket onto every `widget-up` frame it relays for that instance,
  alongside the instance id it already stamps from `event.source`.
  Until an instance's ticket arrives, the shell **holds** that
  instance's up-frames in its per-instance queue (the shell already
  queues frames before socket open; the same discipline extends to
  awaiting the ticket).
- `WidgetHost.handleText` verifies a frame's ticket before
  `locate()`/dispatch: signature, expiry, `scp === "widget"`,
  `inst === row.id`, `conn === clientId`. Any failure → silent drop,
  consistent with existing invalid-frame handling. Per-instance
  quotas (already keyed by instance in `allow()`) become trustworthy
  once only the bound instance can produce frames.
- **Refresh:** the shell runs a timer per instance and, at
  exp − 60 s, sends a synthetic `ready` for the instance stamped
  with the still-valid current ticket and a frame-level
  `refresh: true` mark (shell-stamped, like the ticket). The host
  answers a refresh-ready by minting a fresh ticket and sending a
  new `widget-tickets` frame for that instance — without the
  session/payload side effects of a real `ready`, *unless* no
  session exists yet for (connection, instance), in which case it
  behaves as a real ready. The shell forwards a `widget-load` for an
  instance only if it has not forwarded one since the last layout
  push; refresh loads after the first are swallowed, not forwarded
  (a duplicate load would re-init the package's UI). If a ticket
  lapses entirely (shell timer missed, machine slept), the next
  up-frame is dropped and the shell's timer re-readies the instance
  unstamped — a `ready` with no ticket is accepted *only* as a
  bootstrap for an instance the server itself bound to this
  connection at layout-send time, and it can only ever mint a ticket
  for that same (connection, instance) pair. (This is not a hole:
  the connection is layout-ticket-authenticated, and the binding
  the ticket proves is exactly (conn, inst) — the bootstrap asserts
  nothing the server didn't already resolve.)
- Built-in widgets never enter this path (no `packageId`, no
  `WidgetHost` dispatch); their traffic is shell-native and rides
  the connection's `layout` ticket — Jay's ruling, satisfied by
  construction.
- Residual, stated plainly: the shell is trusted code. This design
  binds *instances*, given a genuine shell; a fully malicious local
  process still needs the layout ticket before it can speak at all,
  and its connection is only ever bound to instances the server
  resolved for it.

## 7. Pool accounting (#630)

Ticket admission removes the unauthenticated half of #630 outright.
For authenticated load, per-scope caps at upgrade (named constants):
chat 8, alerts 6, tts 6, events 4, polls 4, layout 8 — sum 36, under
the unchanged global `MAX_CLIENTS` 40, leaving headroom for reload
overlap (an OBS refresh opens the new page's sockets before the old
ones time out) *and* for the pinned-scene topology (desk preview +
main combined source + per-scene pinned sources each hold a set).
A cap refusal is a 503, and pages answer it with socket-level
backoff reconnect, **not** document reload (§4). Note what a cap
slot means post-admission: an admitted socket is not re-checked, so
a leaked ticket's sockets hold their slots until they close, are
reaped by FW-6's ping/pong liveness, or rotation drops them — not
merely until the ticket expires. FW-6's reaping stays.

## 8. Side doors (#629 items 1 + 3 remainders)

The four POSTs — `/overlay/alerts/done`, `/overlay/alerts/log`,
`/overlay/alerts/connection`, and the shoutout-clip DONE route —
require the header `X-Overlay-Ticket` carrying an `alerts`-scope
ticket (HTTP `fetch` from the page can set headers; the alerts page
holds the ticket from its served set, kept current by §4's
push-refresh). Header only — no query-param fallback. The shoutout
DONE poster is the alerts page (verified §1), so one scope covers
all four routes; the accepted scope is still stated per route in
code. Missing/invalid → **401 JSON and no state change**: no
`finish()`, no latch set, and — for the log route — no log write.
Correct-id replay of done-signals dies with admission: the ids are
still broadcast, but only to authenticated alerts clients, and only
an authenticated client can post them back.

## 9. Hosted seam (design constraint, not built here)

The trust root is an interface with one desktop implementation:

- `documentClaims(req)` — authenticate a document fetch, answer the
  claims to bind (or null).
- A ticket signer/verifier whose key the implementation supplies
  **per tenant**: a hosted process must select the tenant (from the
  serving prefix / Host / session) *before* verification, so the
  seam is a key-selection function, not a singleton signer.

Desktop implements it with §2's root secret. A hosted build later
implements the same interface from the tenant session; ticket
format, scopes, upgrade checks, widget binding, and all page code
are unchanged, because pages only ever present tickets and never
know how their document was authenticated. Two interface
requirements ride along: the document credential must be
**reload-stable** (it survives a document reload in the presenting
client — trivially true of a URL param on desktop; a hosted
session-cookie design must guarantee the OBS CEF profile persists
and sends it, or provide an equivalent renewal), and rotation is
**tenant-scoped** there (drop only that tenant's clients).

Honest wiring notes, so nobody over-reads this seam later: the
prefix-aware page *builders* exist and are test-exercised, but no
production caller passes a non-empty prefix today, route
registration is exact-match, and the upgrade whitelist is exact —
hosted needs prefix route registration/stripping and a prefixed
whitelist (wiring, not protocol). The loopback Host/Origin checks
that §10 keeps are the *desktop* outer layer; hosted substitutes a
tenant-Host check at the same seam. One-machine-per-tenant (the
current Cantrip topology assumption) is what keeps the caps and
ticket state this simple; the seam does not pretend otherwise.

## 10. What does not change

- The MCP token system and the `/api/chat/recent` guard — untouched.
- Loopback Host/Origin checks — kept as the desktop outer layer.
- Unauthenticated content GETs (assets, fonts, media, widget
  documents): they carry no authority. Provenance, corrected per
  review F13: layout media ids are 128-bit random ids
  (`overlay-media.ts`); the HMAC-derived ids are the MCP media/source
  ids (`install-ids.ts`) — different system. Widget field data
  travels over the authenticated socket, never in the document
  (verified: `widget-host.ts` `serveDocument` embeds no settings).
  **One explicit accepted residual:** `GET /overlay/media/<rewardId>`
  takes a Twitch reward UUID (publicly listable for a channel) and,
  without a `?job=`, serves the redeem mapping's stored media file.
  It exposes only streamer-configured redeem media — content viewers
  see and hear on stream by design — and no authority. Accepted and
  listed here rather than silently claimed unguessable.
- FW-6's tightenings (redacted chat shape, id-bound done signals,
  latch clear-on-match, ping/pong reaping) — all stay.

## 11. Accepted residuals (honest list)

- The root secret is visible wherever the pasted URL is: OBS source
  properties, exported scene collections, screenshots. Mitigations:
  per-install (never per-account), one-click rotation, short ticket
  TTLs. It cannot be made invisible; the design assumes it leaks
  eventually and makes rotation cheap.
- A leaked root admits fully until rotated — as with any bearer URL.
  A leaked *socket* ticket admits one scope (admission ≤ 600 s;
  §5's dispatch gate keeps its text powers inside that scope too).
- A local process that can read the app's private files owns the
  install anyway; out of model, as before.

## 12. Test / probe suite (the upgraded adversary)

Vitest, against a real `OverlayServer` (the `tests/overlay-server`
family pattern), landing with the batch each line belongs to:

- No ticket → 401 on **every** socket path; wrong-scope ticket →
  401; expired → 401; tampered payload/signature → 401; all 401
  bodies identical and empty. Identity comes from claims: a
  `preset`/`layout`/`editor` query param that contradicts the ticket
  changes nothing.
- Cross-scope text: `tts-done` from a chat-scope socket is dropped;
  `overlay-hello` from a tts-scope socket is dropped; each from its
  own scope works.
- Side doors: POST without header → 401 and no state change (queue
  head intact, latch unset, no log line); with the alerts ticket →
  behaves as today — including **after** the page's initial ticket
  would have expired, riding a push-refreshed ticket.
- Push-refresh: a live socket receives `ticket-refresh` before its
  ticket's expiry, and a reconnect with the refreshed ticket is
  admitted after the original ticket's expiry.
- Fake alerts client without a ticket cannot open a socket, so
  `begin()`/fulfilment is unreachable (engine-level test).
- Widget binding: a package widget's first `ready` loads (pre-minted
  ticket path); `widget-up` for instance B stamped with instance A's
  ticket → dropped, B's store unchanged; no ticket → dropped;
  ticket with another `conn` → dropped; genuine frame → dispatched;
  refresh-ready yields a fresh ticket and no duplicate widget-load
  is forwarded by the shell; quota burn by a sibling is impossible
  (frame never dispatches).
- Rotation: old key fetch → 401; old tickets → 401 at upgrade; live
  clients dropped at rotation; new key fetch → 200 and sockets open;
  **restart-after-rotate**: a fresh store load sees the new root and
  the old key still 401s.
- Pool: fill one scope's cap with valid tickets → next upgrade to
  that scope 503s while other scopes still admit; a 503'd client
  backs off without document reload (client-level test).
- Doc tickets: chat-audience doc ticket at `/overlay` (combined) →
  401; combined-audience doc ticket at the chat sub-document → 401;
  doc fetch with contradicting identity params → 401; the chat
  iframe's minted doc ticket carries the layout-derived preset.
- Canary: no key/ticket string appears in `Logger.lines` or the log
  file after auth successes and failures through extra/message/error
  paths.
- Stale page: old build hash + valid ticket still gets the
  hello/reload treatment (existing handshake tests keep passing).

## 13. Batch plan, routing, and the staging flag

Routing under Jay's tightened ladder (Dec 24, 2026). The estimate's
older table named GLM for SA-1/SA-2; the commissioning ruling
supersedes it: **V4 Pro is the ceiling for this wave, Ember audits
the ticket core, no GLM is planned.** GLM appears only if a V4 Pro
batch is sent back, per the rule.

| Batch | Scope | Model | Reason |
|---|---|---|---|
| SA-0 | This design + Ember review; verification §1 | Ember (review) | Judgment/review work; the design is the risky part |
| SA-1 | Server core: `OverlayAuthStore` (write-then-swap rotation, drop-all-clients API), ticket mint/verify module, `acceptUpgrade` verification in §5's pinned order + claims identity, §5 text-dispatch gate, per-scope caps, push-refresh sending, side-door header checks, log-discipline audit + canary | **V4 Pro** | The ticket mint/verify core is concurrency/lifecycle + crypto-adjacent plumbing — the pre-justified V4 Pro case |
| — | Ember audit of the SA-1 ticket core (diff vs this doc) before SA-2 starts | Ember | Commissioned audit point |
| SA-2 | Widget instance binding: pre-mint at layout send, `widget-tickets` frame, host verification + refresh-ready, shell stamp/hold/refresh/swallow | **V4 Pro** | Credential-binding lifecycle across host + shell — same class as SA-1 |
| — | Ember audit of the SA-2 binding | Ember | Commissioned audit point |
| SA-3 | Page plumbing: builders' sentinel + document-route auth & `replaceAll` seam, socket URL construction in the five client spots, push-refresh consumption, refusal/bubble/reload recovery + `poll.ts`/`layout.ts` failure handling, desk keyed-URL composition (Settings + preview + copy surfaces per §4's inventory) and Rotate UI | Flash | Fully specced by SA-1/SA-2 seams; multi-file consistency, no new admission semantics. Send-back escalates to V4 Pro |
| SA-4 | Migration + closeout: first-run in-app notice + release-notes text (including the `/ws/events` custom-source break), register sweep closing #627–#630 with evidence, claims re-read, staging-flag removal | Flash | Specified, mechanical |

**Staging flag (wave-internal):** SA-1 wires enforcement behind one
module-level staging constant (not a setting, not persisted, no UI).
SA-1 and SA-2 land with it off — their probe tests exercise
enforcement by enabling it in test setups — so every merged tree
stays fully functional. SA-3's PR flips it on as its final commit,
once pages present tickets. SA-4 removes the flag and its branches.
The hard break itself lands at the release (v0.43.0), not per PR.

Sequential batches (shared `server.ts` / `widget-host.ts`
surfaces). Each batch: builder run → coordinator diff audit →
coordinator gates (typecheck ×2, lint, full suite) → PR → CI →
merge → bookkeeping. The coordinator does not cut the release;
v0.43.0 follows the wave for Jay's Fri–Sun (Dec 25–27) redo window.

## 14. Review disposition

The draft's §14 questions were answered by the Ember review
(APPROVE WITH CHANGES); its 13-item change list is folded into
§§2–13 above as follows: 1→§6, 2→§§3–4, 3→§4, 4→§§4–5/§8, 5→§5,
6→§4, 7→§7, 8→§9, 9→§4, 10→§5, 11→§§3–4, 12→§10/§3, 13→§2.
Findings F1–F16 are cited inline at the sections that resolve them.
TTL judgment: 600 s socket / 3600 s doc / 3600 s widget stand, with
push-refresh (not reload) as the renewal mechanism. The `doc`
ticket stays — least-privilege over root-key-in-iframe-URLs — with
audience binding and the longer TTL.
