# Overlay route inventory (Phase 3 W3.1)

Source of truth: the shipped code at `3e8d2a2` (`src/main/server.ts` and every
`registerRoute`/`registerPrefix` call site, the server's built-in routes, and
`PATH_SCOPE` in `src/main/overlay-tickets.ts`). This is the inventory the W3.3
gateway allowlist is built from.

## Classification rules derived from design §4.1

The design's §4.1 table names four surfaces (overlay documents, overlay sockets,
ticket-gated side doors + the ticket-gated TTS audio GET, and widget documents)
and says path matching is exact, with no prefix passthrough. The classes below
apply that table to the code:

- **document** — an overlay document GET (`/overlay`, `/overlay/chat`,
  `/overlay/alerts`, `/overlay/tts`) or a widget-document GET, admitted by the
  document credential (`?key=` / `?doc=`, plus the hosted claim path).
- **socket** — a WebSocket upgrade on a `PATH_SCOPE` path; the credential is a
  bot-minted scope ticket matching the path's scope. `/overlay/socket-status` is
  the HTTP twin of the admission check (same path table, same ticket/scope, only
  a status answer), so it rides this class.
- **side door** — a POST guarded by `server.checkSideDoor(req, "alerts")`, with
  the ticket in `X-Overlay-Ticket`.
- **credential-required media** — a GET that serves per-tenant bytes only with a
  valid overlay credential through the gateway (design §4.1), e.g. TTS audio,
  redeem media, and shoutout clips. Any route whose path carries a
  tenant-chosen identifier is in this class; the desktop loopback disposition
  does not carry to hosted.
- **enumerated static** — an exact content GET that an overlay document loads and
  that carries no overlay authority (the socket-auth §10 posture for
  unauthenticated content GETs). The gateway must enumerate each such path (or a
  tightly constrained shape); §4.1's "no prefix passthrough" forbids listing a
  bare directory prefix.
- **never-proxy** — everything else, including bot/portal/API surfaces, MCP,
  probes that do not authenticate an overlay credential, and unknown paths.
  Default deny.

## Routes

| # | Method | Path / prefix | Handler | Shipped auth (what the code does) | Hosted class |
|---|---|---|---|---|---|
| 1 | GET | `/overlay` | `src/main/stages/chat.ts` (`logicalPage` + `authenticateDocument`); combined/layout build `src/main/overlay-page-builder.ts` | `?key=` root secret or `?doc=` doc ticket; hosted also `?claim=` claim | document |
| 2 | GET | `/overlay/chat` | `src/main/stages/chat.ts` | same as `/overlay` | document |
| 3 | GET | `/overlay/alerts` | `src/main/redeems/engine.ts` | same as `/overlay` | document |
| 4 | GET | `/overlay/tts` | `src/main/stages/chat.ts` | same as `/overlay` | document |
| 5 | GET | `/overlay/widget/` (prefix) | `src/main/widget-host.ts` (`serveWidgetDocument`) → `WidgetHost.serve` | `?ticket=`/`?doc=`; `WidgetHost` requires a `doc` ticket bound to `inst` + widget audience; hosted also requires it on `/asset/` GETs (W3.5) | document |
| 6 | GET | `/overlay/tts-audio/` (prefix) | `src/main/overlay-documents.ts` (`serveTtsAudioClip`) | `?ticket=` with `scp === "tts"`, else empty 401 | credential-required media |
| 7 | GET | `/overlay/tts-card` | `src/main/stages/chat.ts` | none (serves the configured TTS card image) | enumerated static |
| 8 | GET | `/overlay/layout-media/` (prefix) | `src/main/stages/chat.ts` → `serveLayoutMedia` | none (128-bit layout media ids) | enumerated static |
| 9 | GET | `/overlay/fonts` | `src/main/stages/chat.ts` | none (font catalog JSON) | enumerated static |
| 10 | GET | `/overlay/font/` (prefix) | `src/main/stages/chat.ts` | none (installed font bytes) | enumerated static |
| 11 | GET | `/overlay/timer-sound/` (prefix) | `src/main/sound-timers/engine.ts` | none (sound-timer media; id-keyed) | enumerated static |
| 12 | GET | `/overlay/action-sound/` (prefix) | `src/main/actions/overlay-sound.ts` | none (held action audio; id + TTL) | enumerated static |
| 13 | GET | `/overlay/action-clip/` (prefix) | `src/main/actions/overlay-sound.ts` | none (held action clip; id + TTL) | enumerated static |
| 14 | GET | `/overlay/media/` (prefix) | `src/main/redeems/engine.ts` (`serveMedia`) | none on desktop (reward id; optional `?job=` binding); hosted requires `?doc=` whose `aud` is `alerts` or `combined`, or a claim ticket verified through the claim path (W3.5; refreshed by the alerts socket's `doc` refresh) | credential-required media |
| 15 | GET | `/overlay/shoutout-clip/` (prefix) | `src/main/shoutout-clips.ts` (`serve`) | none on desktop (128-bit random id, expiring); hosted requires the same `?doc=` audience binding or claim ticket (W3.5) | credential-required media |
| 16 | GET | `/emote/` (prefix) | `src/main/emotes/image-cache.ts` (`serveEmoteImage`), registered by `src/main/runtime-core.ts` | none (emote image hash) | enumerated static |
| 17 | GET | `/overlay/socket-status` | `src/main/server.ts` (`handleSocketStatus`) | `?ticket=` scope ticket for `?path=`; per-path 30/min probe budget; 401/503/204 | socket |
| 18 | GET/POST/DELETE | `/mcp` | `src/main/mcp-server.ts` (`syncMcpRoute`) | MCP bearer token + grants (not an overlay credential) | never-proxy |
| 19 | GET | `/health` | `src/main/server.ts` | none | never-proxy |
| 20 | GET | `/api/chat/recent` | `src/main/server.ts` (`chatRecentGuard`, wired by `McpService`) | MCP bearer token + read bucket (not an overlay credential) | never-proxy |
| 21 | GET | `/overlays`, `/overlays/` | `src/main/server.ts` | none (plain-text list of overlay page names) | never-proxy |
| 22 | OPTIONS | any path | `src/main/server.ts` | none (204 preflight) | never-proxy |
| 23 | GET (upgrade) | `/ws` | `src/main/server.ts` (`acceptUpgrade`) | `?ticket=` scope `chat` | socket |
| 24 | GET (upgrade) | `/ws/chat` | `src/main/server.ts` | `?ticket=` scope `chat` | socket |
| 25 | GET (upgrade) | `/ws/overlay-chat` | `src/main/server.ts` | `?ticket=` scope `chat` | socket |
| 26 | GET (upgrade) | `/ws/alerts` | `src/main/server.ts` | `?ticket=` scope `alerts` | socket |
| 27 | GET (upgrade) | `/ws/tts` | `src/main/server.ts` | `?ticket=` scope `tts` | socket |
| 28 | GET (upgrade) | `/ws/events` | `src/main/server.ts` | `?ticket=` scope `events` (reserved; no first-party page mints it) | socket |
| 29 | GET (upgrade) | `/ws/polls` | `src/main/server.ts` | `?ticket=` scope `polls` | socket |
| 30 | GET (upgrade) | `/ws/layout` | `src/main/server.ts` | `?ticket=` scope `layout` | socket |
| 31 | POST | `/overlay/alerts/done` | `src/main/redeems/engine.ts` | `X-Overlay-Ticket` scope `alerts` | side door |
| 32 | POST | `/overlay/alerts/log` | `src/main/redeems/engine.ts` | `X-Overlay-Ticket` scope `alerts` | side door |
| 33 | POST | `/overlay/alerts/connection` | `src/main/alert-overlay-log.ts` | `X-Overlay-Ticket` scope `alerts` | side door |
| 34 | POST | `/overlay/shoutout-clip/done` | `src/main/shoutout-clips.ts` | `X-Overlay-Ticket` scope `alerts` | side door |
| 35 | any | any other path | `src/main/server.ts` (fallback) | none → 404 JSON | never-proxy |

## Discrepancies against the design

Recorded against design §4.1 and the rest of the design available to this run.

1. **Socket paths.** Design §4.1's socket-path list does not match the shipped
   code: the shipped set is exactly `PATH_SCOPE`'s eight paths — `/ws`,
   `/ws/chat`, `/ws/overlay-chat` (the two chat aliases), `/ws/alerts`,
   `/ws/tts`, `/ws/events`, `/ws/polls`, `/ws/layout`. The inventory follows the
   code.
2. **TTS enqueue/stop side doors.** Design §4.1's side-door labels do not match
   the shipped code: no TTS enqueue/stop HTTP routes exist. The only side doors
   are the four `checkSideDoor` POSTs (rows 31–34). The inventory follows the
   code.
3. **The TTS audio GET is media, not a side door.** §4.1's side-door row folds
   `/overlay/tts-audio/` into "ticket-gated side doors". It is a GET that serves
   bytes behind a `tts` ticket, so this inventory records it as
   credential-required media; the credential shape is unchanged. The §4.1 media
   decision also places redeem media (row 14) and shoutout clips (row 15) in
   this class: per-tenant bytes served per tenant-chosen path identifier require
   a valid overlay credential through the gateway. The desktop socket-auth §10
   residual for those two routes does not carry to hosted.
4. **Routes the design never mentions.** With the §4.1 rule derived above:
   - `/overlay/tts-card` — enumerated static (overlay-loaded image, no authority).
   - `/emote/` — enumerated static (overlay-loaded images, no authority).
   - `/overlay/layout-media/`, `/overlay/font/`, `/overlay/fonts`,
     `/overlay/timer-sound/`, `/overlay/action-sound/`, `/overlay/action-clip/`
     — enumerated static (document subresources, no overlay credential, no
     authority).
   - `/overlay/socket-status` — socket (the HTTP admission probe performs the
     same whitelist/ticket/cap checks and returns only a status). **Flag:** this
     is the one classification judgment the design does not pin; if W3.3 reads
     the class strictly as "upgrade only", this route becomes never-proxy and
     the page's socket-failure probe stops working through the gateway.
   - `/health` — never-proxy (no §4.1 rule admits it; it is a liveness surface,
     not overlay content).
   - `/api/chat/recent` — never-proxy (no §4.1 rule admits it; its guard is an
     MCP bearer token, not an overlay credential).
   - `/overlays`, `/overlays/` — never-proxy (no §4.1 rule admits it).
   - `/mcp` — never-proxy (§4.2 explicitly excludes MCP).
5. **Prefixes vs "no prefix proxying".** Nine admitted content routes are
   shipped as prefix handlers (rows 5–16 minus the exact routes). §4.1 forbids
   blind prefix passthrough, so W3.3 must enumerate their concrete shapes
   (e.g. a media id under the prefix) rather than proxy the directory. This
   inventory records the shipped prefix as the route; the gateway narrows it.
6. **`/ws/events`** is a real socket path in code but is minted into no
   first-party page (socket-auth §3/§12). It is listed as socket so custom/hosted
   sources remain possible; it carries the same scope-ticket requirement.
7. **Widget documents** are listed as document (row 5). They are not one of the
   four top-level document routes, but §4.1's "widget documents, with `doc`-ticket
   rules as on desktop" makes them part of the document surface.

8. **F1 shared handlers.** The Phase 3 F1 tenant-machine overlay-only server
   must serve the same surface as the desktop runtime, so three small
   verification-bearing handlers were extracted into shared modules and both
   call sites now use them: `serveTtsAudioClip` (row 6), `serveWidgetDocument`
   (row 5), and `serveEmoteImage` (row 16). The combined/layout page build for
   row 1 moved to `overlay-page-builder.ts`. The table above names the shared
   sites; the routes, credentials, and classes are unchanged.

No route was left unclassified. The enumerated-static rows are the judgment
calls: they are admitted only by the derived no-authority content rule and must
be listed explicitly by W3.3.
