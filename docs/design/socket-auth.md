# Socket auth — Option C capability tickets (SA-0 design)

**Status:** SA-0 draft for Ember review, Dec 24, 2026. Supersedes the
sketch in `socket-auth-redesign-estimate-2026-12-24.md` where the two
differ; the estimate's inventory and rulings stand.
**Scope:** issues #627, #628, #629, #630 (remaining halves after FW-6,
PR #647) plus the four unauthenticated HTTP side doors.
**Rulings (Jay, Dec 24, 2026 — settled, not reopened here):** hard-break
migration, no grace release; installed package widgets require tickets,
built-in widgets ride the page ticket; no hosted infrastructure in this
wave, but the protocol must not need redesign for hosted.

## 1. Verification of the estimate against main @ 613a7fa (SA-0)

Every load-bearing claim in the estimate was re-read at the current tip
(v0.42.0 + bookkeeping). All confirmed; drifts are FW-6's, already
accounted in the issue annotations:

| Estimate claim | At 613a7fa |
|---|---|
| Hand-rolled WS, `acceptUpgrade` checks Host/Origin + 40 cap only; identity self-asserted from query params | Confirmed — `src/main/server.ts` (now 669 lines; FW-6 added ping/pong reaping and the redacted, path-scoped chat shape) |
| Missing `Origin` passes | Confirmed — `src/main/loopback-guard.ts:12-14` |
| 8 socket paths | Confirmed — the `acceptUpgrade` whitelist |
| Side doors: `POST /overlay/alerts/done`, `/log`, `/connection`, shoutout-clip DONE | Confirmed — `redeems/engine.ts:119`, `engine.ts:109`, `alert-overlay-log.ts:35`, `shoutout-clips.ts:119` |
| Alerts socket open calls the redeems engine's `begin()` | Confirmed — `engine.ts:138` via `server.onSocketOpen` |
| Widget traffic authenticated by claimed instance id only; `locate()` checks existence, quota keyed by instance | Confirmed — `widget-host.ts` `handleText`/`locate`/`allow` |
| Pages built via prefix-aware builders with `scToken*` serve-time substitutions | Confirmed — and two page documents (chat, alerts) are **cached** after first build (`stages/chat.ts`, `engine.ts:99`), which shapes §4 |
| MCP store is the private-file/digest precedent; a per-install secret already exists in `mcp.json` | Confirmed — `mcp-store.ts`; the install secret also keys media/source ids (`install-ids.ts`), which is why §2 gives the overlay its **own** root |

New facts the estimate did not have:

- **The layout shell already binds widget iframes to instances
  browser-side**: it stamps the instance id onto each relayed
  `widget-up` frame by matching `event.source` against its frame map
  (`src/overlay/layout.ts:736-742`). A package script cannot fake
  which iframe it is. §6 builds on this: instance tickets are held by
  the shell and never enter a widget's JS context.
- **Built-in widgets never reach `WidgetHost`** — `locate()` requires a
  `packageId`; built-ins have none and are rendered by the shell
  itself. "Built-ins ride the page ticket" is therefore automatic, not
  a special case.
- Client socket construction lives in exactly five places:
  `src/overlay/chat.ts:203`, `alerts.ts:555`, `tts.ts:458`,
  `poll.ts:34`, `layout.ts:761`. Page-side plumbing has a small,
  enumerable surface.
- The desk preview URL is composed in the renderer
  (`ChatOverlayView.tsx:734`, `links.combined + "?editor=1"`); the
  keyed URL must be threaded there from main-side state (SA-3).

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
  same posture as the install secret in `mcp.json`. Never logged,
  never in any public state except inside the composed overlay URL
  itself, which is the surface the streamer copies from.
- **Rotation** (desk action, SA-1 plumbing + SA-3 UI): replace the
  secret. Rotation changes the signing key (§3), so every outstanding
  ticket dies at once, and the server drops all current overlay
  clients. The streamer's pasted sources then show the refusal page
  (§4) until re-pasted with the new URL. That is the intended
  semantics of "I think my overlay URL leaked": one click, everything
  old is dead, re-paste once.

## 3. Tickets

Stateless HMAC tickets, minted and verified server-side:

- Signing key: `HMAC-SHA256(rootSecret, "stream-cleric/overlay-ticket-key/v1")`.
- Format: `v1.<payload>.<sig>` where `payload` is base64url(JSON
  claims) and `sig` is base64url(`HMAC-SHA256(signingKey, "v1." + payload)`).
  Verification recomputes and compares with `timingSafeEqual`, then
  checks `exp` against server time. No ticket state is stored.
- Claims: `v: 1`, `scp` (scope), `exp` (unix seconds), `jti` (16
  random bytes, hex — distinguishes mints; not a revocation list).
  Optional bindings, copied from the authenticated page fetch (§4):
  `preset`, `layout`, `ed` (editor 0/1). Instance tickets (§6) add
  `inst` (instance id) and `conn` (the layout connection's client id).
- Scopes — one per socket family, fixed as a path→scope table in one
  place in code:

  | Scope | Paths / use |
  |---|---|
  | `chat` | `/ws`, `/ws/chat`, `/ws/overlay-chat` |
  | `alerts` | `/ws/alerts`; also the side-door header (§5) |
  | `tts` | `/ws/tts` |
  | `events` | `/ws/events` |
  | `polls` | `/ws/polls` |
  | `layout` | `/ws/layout` |
  | `doc` | sub-document fetches (§4) |
  | `widget` | instance tickets (§6) — never presented at upgrade |

- TTLs: socket and `doc` tickets **600 s**; `widget` tickets
  **3600 s** with server-initiated refresh (§6). TTL bounds
  *admission*: a live socket is not re-checked, and rotation (§2) is
  the mechanism that reaches live sockets.

## 4. Page-load authentication and ticket delivery

The document GETs — `/overlay`, `/overlay/chat`, `/overlay/alerts`,
`/overlay/tts` — are the trust-root channel:

- A document fetch must present `?key=<root secret>` or
  `?doc=<doc ticket>`. Neither → **401 with a small HTML explanation
  page** ("This overlay source needs the current overlay URL from
  Stream Cleric"), so an OBS source shows words, not a void. Wrong
  key/doc → same 401.
- On an authenticated fetch the server mints the ticket set that page
  needs (per-page sets pinned by the SA-3 inventory; the combined
  page's set is the union of its layers' scopes) with `preset` /
  `layout` / `ed` claims copied from the fetch request, and the page
  is served with the set substituted into a `scTokenTickets` JSON
  placeholder — the same serve-time substitution pattern the builders
  already use. The two cached page documents (chat, alerts) keep
  their cache: the placeholder survives caching and is replaced per
  request at serve time, one seam for all four documents.
- Sub-documents (the chat iframe inside the combined page,
  `/overlay/chat?fit=widget&...`) are fetched with a `doc` ticket
  minted in the same pass and embedded in the iframe URL by the
  builder. The root secret itself appears only in the top-level URL
  the streamer pasted (and the desk preview URL).
- Page scripts build socket URLs from their embedded tickets:
  `…/ws/<path>?ticket=<ticket for that scope>`. The identity query
  params (`preset`, `editor`, `layout`) stop being sent; §5's server
  ignores them entirely.
- **Reconnect recovery:** if a socket upgrade is refused (401) or a
  socket closes before opening, the page reloads its document
  (rate-limited to one reload per 10 s per page) instead of spinning
  its reconnect loop — a reload re-runs the authenticated fetch and
  mints fresh tickets. The build-hash hello/reload mechanism is
  untouched and composes with this (a reload is a reload).
- The `editor` claim deserves an honest note: it is copied from the
  authenticated fetch, so it is integrity-protected in the ticket,
  but any key-holder can fetch with `editor=1`. Among key-holders
  the editor flag is a routing hint (preview vs live audience), not
  a security boundary — the adversary this design excludes is a
  process *without* the key.

## 5. Socket upgrade and identity

In `acceptUpgrade`, after the existing Host/Origin checks and the
path whitelist, and **before** the 101:

1. Read `ticket` from the query. Missing, malformed, bad signature,
   expired, or scope ≠ the path's scope → write `401`, destroy, done.
2. Per-scope cap check (§7), then the global `MAX_CLIENTS` check
   (both 503).
3. On success, `preset` / `editor` / `layoutId` on the client and in
   `SocketOpenInfo` come **from the ticket claims**. The query params
   are not read for identity at all.

Consequences that fall out by construction (no per-consumer changes):

- #627's remainder: no local process without a ticket receives any
  socket data; FW-6's redacted shape stays as defense in depth.
- #629 item 2: the alerts `begin()` on socket open can now only be
  triggered by an authenticated alerts client. `overlay-hello`
  likewise only ever arrives on an authenticated socket, and FW-6's
  clear-on-match governs the latch.
- Log discipline: `ticket`, `key`, and `doc` values must never reach
  a log line. SA-1 verifies every log site that can see a URL and
  routes URL logging through the existing `redactUrl`
  (`src/shared/redact.ts`), extending its stripped-param set if
  needed, with a canary test (a planted ticket string must not appear
  in captured log output).

## 6. Widget instance binding (#628)

- When `WidgetHost` dispatches a package instance's `ready` command
  on a layout connection, it mints a `widget`-scope ticket with
  `inst` = the instance id and `conn` = that connection's client id,
  and includes it in the widget-load down frame as frame-level
  `ticket` + `ticketExp` fields.
- The layout shell stores the ticket per instance. It **strips**
  `ticket`/`ticketExp` before forwarding the load message into the
  widget iframe (tickets never enter a package's JS context), and it
  **stamps** the stored ticket onto every `widget-up` frame it relays
  for that instance, alongside the instance id it already stamps
  from `event.source`.
- `WidgetHost.handleText` verifies a frame's ticket before
  `locate()`/dispatch: signature, expiry, `scp === "widget"`,
  `inst === row.id`, `conn === clientId`. Any failure → silent drop,
  consistent with existing invalid-frame handling. Per-instance
  quotas (already keyed by instance in `allow()`) become trustworthy
  once only the bound instance can produce frames.
- Refresh: when the host sends any down frame for an instance whose
  ticket is past half its TTL, it mints and includes a fresh one;
  the shell replaces its stored ticket on sight and re-readies an
  instance whose ticket has expired (the `ready` flow already
  exists). A widget idle for a full TTL therefore recovers without
  user action.
- Built-in widgets never enter this path (no `packageId`, no
  `WidgetHost` dispatch); their traffic is shell-native and rides
  the connection's `layout` ticket — Jay's ruling, satisfied by
  construction.
- Residual, stated plainly: the shell is trusted code. This design
  binds *instances*, given a genuine shell; a fully malicious local
  process still needs the layout ticket before it can speak at all,
  and then can only claim instances on its own connection — for
  which it would need their tickets, which exist only inside a
  genuine shell and the server.

## 7. Pool accounting (#630)

Ticket admission removes the unauthenticated half of #630 outright.
For authenticated load, per-scope caps at upgrade (named constants,
tunable in SA-1 with tests): chat 8, alerts 4, tts 4, events 4,
polls 4, layout 6 — sum 30, under the unchanged global
`MAX_CLIENTS` 40, leaving headroom for reload overlap (an OBS
refresh opens the new page's sockets before the old ones time out).
FW-6's ping/pong reaping stays. A leaked ticket can now exhaust at
most one scope's small cap, and only until it expires (600 s).

## 8. Side doors (#629 items 1 + 3 remainders)

The four POSTs — `/overlay/alerts/done`, `/overlay/alerts/log`,
`/overlay/alerts/connection`, and the shoutout-clip DONE route —
require the header `X-Overlay-Ticket` carrying an `alerts`-scope
ticket (HTTP `fetch` from the page can set headers; the alerts page
holds the ticket from its served set). Per-route accepted scopes are
a list in code; SA-1 verifies which page posts the shoutout DONE —
if it is ever a non-alerts page, that page's scope joins that
route's list, and no other route's. Missing/invalid → **401 JSON and
no state change**: no `finish()`, no latch set, and — for the log
route — no log write. Correct-id replay of done-signals dies with
admission: the ids are still broadcast, but only to authenticated
alerts clients, and only an authenticated client can post them back.

## 9. Hosted seam (design constraint, not built here)

The trust root is an interface with one desktop implementation:

- `documentClaims(req)` — authenticate a document fetch, answer the
  claims to bind (or null).
- The ticket signer/verifier, built from a root key the
  implementation supplies.

Desktop implements it with §2's root secret. A hosted build later
implements the same interface from the tenant session; ticket
format, scopes, upgrade checks, widget binding, and all page code
are unchanged, because pages only ever present tickets and never
know how their document was authenticated. The existing serving
`prefix` (tenant prefix) threads through the same builders and
composes with the ticket placeholder unchanged.

## 10. What does not change

- The MCP token system and the `/api/chat/recent` guard — untouched.
- Loopback Host/Origin checks — kept as the outer layer.
- Unauthenticated content GETs (assets, fonts, media, widget
  documents): they carry no authority — layout media ids are
  HMAC-derived and unguessable, widget field data travels over the
  authenticated socket, never in the document (SA-2 verifies
  `serveDocument` embeds no settings/field data). The findings do
  not cover content reads; changing them would break subresource
  loading for no authority gain.
- FW-6's tightenings (redacted chat shape, id-bound done signals,
  latch clear-on-match, ping/pong reaping) — all stay.

## 11. Accepted residuals (honest list)

- The root secret is visible wherever the pasted URL is: OBS source
  properties, exported scene collections, screenshots. Mitigations:
  per-install (never per-account), one-click rotation, short ticket
  TTLs. It cannot be made invisible; the design assumes it leaks
  eventually and makes rotation cheap.
- A leaked root admits fully until rotated — as with any bearer URL.
  A leaked *ticket* admits one scope for ≤ 600 s.
- A local process that can read the app's private files owns the
  install anyway; out of model, as before.

## 12. Test / probe suite (the upgraded adversary)

Vitest, against a real `OverlayServer` (the `tests/overlay-server`
family pattern), landing with the batch each line belongs to:

- No ticket → 401 on **every** socket path; wrong-scope ticket →
  401; expired → 401; tampered payload/signature → 401; ticket for
  a path's scope with another page's claims → admitted only as its
  own claims say (identity comes from claims, not params — assert a
  `preset` param cannot override the claim).
- Side doors: POST without header → 401 and no state change (queue
  head intact, latch unset, no log line); with the alerts ticket →
  behaves as today.
- Fake alerts client without a ticket cannot open a socket, so
  `begin()`/fulfilment is unreachable (engine-level test).
- Widget binding: `widget-up` for instance B from instance A's
  connection/ticket → dropped, B's store unchanged; no ticket →
  dropped; ticket with another `conn` → dropped; genuine frame →
  dispatched; quota burn by a sibling is impossible (frame never
  dispatches).
- Rotation: old key fetch → 401; old tickets → 401 at upgrade; live
  clients dropped at rotation; new key fetch → 200 and sockets open.
- Pool: fill one scope's cap with valid tickets → next upgrade to
  that scope 503s while other scopes still admit.
- Canary: no ticket/key string appears in any captured log line.
- Stale page: old build hash + valid ticket still gets the
  hello/reload treatment (existing handshake tests keep passing).

## 13. Batch plan and routing

Routing under Jay's tightened ladder (Dec 24, 2026). The estimate's
older table named GLM for SA-1/SA-2; the commissioning ruling
supersedes it: **V4 Pro is the ceiling for this wave, Ember audits
the ticket core, no GLM is planned.** GLM appears only if a V4 Pro
batch is sent back, per the rule.

| Batch | Scope | Model | Reason |
|---|---|---|---|
| SA-0 | This design + Ember review; verification §1 | Ember (review) | Judgment/review work; the design is the risky part |
| SA-1 | Server core: `OverlayAuthStore`, ticket mint/verify module, `acceptUpgrade` verification + claims identity, per-scope caps, side-door header checks, rotation plumbing (store + drop-clients), log redaction + canary | **V4 Pro** | The ticket mint/verify core is concurrency/lifecycle + crypto-adjacent plumbing — the pre-justified V4 Pro case |
| — | Ember audit of the SA-1 ticket core (diff vs this doc) before SA-2 starts | Ember | Commissioned audit point |
| SA-2 | Widget instance binding: host mint/verify + refresh, shell stamp/strip/refresh, `serveDocument` no-data verification | **V4 Pro** | Credential-binding lifecycle across host + shell — same class as SA-1 |
| — | Ember audit of the SA-2 binding | Ember | Commissioned audit point |
| SA-3 | Page plumbing: serve-time ticket injection for the four documents, socket URL construction in the five client spots, reconnect→reload recovery, desk keyed URL (Settings + preview) and Rotate UI | Flash | Fully specced by SA-1/SA-2 seams; multi-file consistency, no new admission semantics. Send-back escalates to V4 Pro |
| SA-4 | Migration + closeout: first-run in-app notice + release-notes text, register sweep closing #627–#630 with evidence, claims re-read | Flash | Specified, mechanical |

Sequential batches (shared `server.ts` / `widget-host.ts` surfaces).
Each batch: builder run → coordinator diff audit → coordinator gates
(typecheck ×2, lint, full suite) → PR → CI → merge → bookkeeping.
The coordinator does not cut the release; v0.43.0 follows the wave
for Jay's Fri–Sun (Dec 25–27) redo window.

## 14. Questions this draft puts to the Ember review

1. TTLs: is 600 s / 3600 s the right split, and is the §6 refresh
   mechanism sound — or is there a simpler correct refresh?
2. Is the `doc` ticket necessary, or should sub-document fetches
   present the root key directly (fewer moving parts, more key
   exposure inside page URLs)?
3. Claims-from-fetch: any way for a page to end up with claims its
   fetch didn't carry (e.g. the cached chat page served to a second
   fetch with different claims — the placeholder is replaced per
   request, but is there a path where a page document is re-served
   from somewhere else, such as the desk preview or a stage cache)?
4. Upgrade ordering: ticket check before cap checks — any
   accounting or error-oracle problem with 401-vs-503 ordering?
5. The refusal page: does a 401-with-HTML document response behave
   in OBS's CEF as assumed (body rendered), and is there a better
   failure surface?
6. Anything in §§5–8 that a local process can still reach without a
   ticket that this draft believes it cannot?
