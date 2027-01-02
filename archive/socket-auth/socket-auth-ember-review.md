# SA-0 Ember review — socket-auth design (Option C capability tickets)

**Reviewed:** `docs/design/socket-auth.md` (351 lines) at branch `sa/socket-auth`,
tip `4d504dd` (design commit, doc-only over `613a7fa` — verified
`git diff 613a7fa..HEAD` touches only the design doc, so §1's "at 613a7fa"
code claims are checkable against this checkout unchanged).
Every §1 claim below was re-read at the cited file/line at this tip.
Read-only review per brief: this file is the only write; no code or design
edits, no commit. (That overrides the `AGENTS.md` WIP-claim step for this
task, per the brief's "your only write" rule.)

Severity key: **Blocker** = design as written dead-ends a genuine source or
opens the hole it claims to close; must be fixed in the doc before SA-1.
**Major** = spec hole that will force rework or a wrong build if SA-1/SA-3
implement the text as written. **Minor/Nit** = bounded correctness or
wording issues.

---

## 1. Section-1 verification results

| # | Design claim (§1 table + "new facts") | Verdict | Evidence at this tip |
|---|---|---|---|
| 1 | Hand-rolled WS; `acceptUpgrade` checks Host/Origin + 40 cap only; identity self-asserted from query; server now 669 lines; FW-6 ping/pong + redacted path-scoped chat | **Confirmed, with correction** | `src/main/server.ts` is 669 lines. `acceptUpgrade` also checks `closing` (309), path whitelist (327–340), and `sec-websocket-key`/Upgrade (341–346) — "Host/Origin + cap only" is loose. Two ordering facts the design should keep: global cap is checked *before* the whitelist (321–325 before 327), and identity is exactly `preset=`/`editor=`/`layout=` query params (373–375). Ping/pong reaping: 149–150, 194–201, 481–493. Redacted snapshot: 418–427. |
| 2 | Missing `Origin` passes | **Confirmed** | `src/main/loopback-guard.ts:12–13` (`origin === undefined → true`). Note the HTTP path has one more exception the design never mentions: `widgetNavigationAllowed` (GET + Origin `null` + widget instance path) bypasses the Origin check in `allowRequest` (`server.ts:289`, `src/shared/widget-sandbox.ts:40–42`). It only admits the sandboxed widget document; no authority rides it (§3/F13). |
| 3 | 8 socket paths | **Confirmed** | Whitelist `server.ts:327–336`: `/ws`, `/ws/chat`, `/ws/alerts`, `/ws/overlay-chat`, `/ws/tts`, `/ws/events`, `/ws/layout`, `/ws/polls`. |
| 4 | Side doors: alerts done / log / connection, shoutout-clip DONE, at the cited lines | **Confirmed** | `src/main/redeems/engine.ts:119` (done), `:109` (log), `src/main/alert-overlay-log.ts:35` (connection), `src/main/shoutout-clips.ts:119` (DONE, const at `:63`). These are the *only* four POST routes registered on the overlay server in `src/main` (grep `register(Route\|Prefix)("POST"`). §8's open question is also already answerable: the shoutout DONE poster is the alerts page only — `installShoutoutPlayer({donePath: scTokenShoutoutDone})` at `src/overlay/alerts.ts:465–474`, posted at `src/overlay/shoutout.ts:330–337`, path baked at `src/main/redeems/overlay-page.ts:43,60`. No other page posts it. |
| 5 | Alerts socket open calls the engine's `begin()` | **Confirmed** | `engine.ts:138–145` (`onSocketOpen` → hello broadcast, audio broadcast, `begin(queue.current)` when head-of-queue and not playing). |
| 6 | Widget traffic authenticated by claimed instance id only; `locate()` checks existence; quota keyed by instance | **Confirmed, with nuance** | `handleText` (`src/main/widget-host.ts:118–137`) dispatches on claimed `row.id`. `locate()` (377–411) does slightly more than existence: it scopes by the client's claimed layout/editor (`deps.client`, wired at `src/main/stages/chat.ts:217–220`; `layoutIds` 478–482), requires `packageId` + non-placeholder (386), and checks manifest id/version (397). But the layout scope itself comes from the unauthenticated `?layout=` socket param today (`server.ts:375`), so the security conclusion stands. Quotas are instance-keyed: `allow(\`${located.id}:ready\`, 8)` etc. (227, 251, 258, 280; `allow()` 465–475). |
| 7 | Pages built via prefix-aware builders with `scToken*` serve-time substitutions; chat + alerts documents cached | **Confirmed, with a material correction** | Substitutions happen at **build** time via `renderOverlay` token replacement (`overlay-page.ts:46–61`, `src/main/chat/page.ts:16–22`, `combined-overlay.ts:73–81,134–153`), and for the two cached documents that build happens **once in the constructor** (`stages/chat.ts:81,132`; `engine.ts:56,67`), so the substituted HTML is baked and re-served verbatim (`chat.ts:261–263`, `engine.ts:99–107`). Only the TTS page, poll markup, and layout-shell script fragments are (re)built per request (`chat.ts:264–268,988–1009`). Calling the cached substitution "serve-time" understates SA-3's work: a *new* per-request replacement phase must be introduced (see F6). Also omitted: the cached alerts HTML is not only served at `/overlay/alerts`, it is embedded per-request into `/overlay` responses (`chat.ts:991`, `combined-overlay.ts:32–38,59–66`). |
| 8 | MCP store is the private-file/digest precedent; per-install secret exists in `mcp.json` and keys media/source ids | **Confirmed** | `src/main/mcp-store.ts:35–50` (load/generate), `:52–55`, `:186–213` (persist, secret in snapshot), `:217–229` (SHA-256 digest + `timingSafeEqual` compare — the pattern §4's key compare should cite). Ids: `src/main/install-ids.ts:19–44` (HMAC under the install secret; note the process-local fallback secret at :19 until `McpStore` loads — test-only, irrelevant here). §2's separate-root rationale is sound. |
| N1 | Layout shell binds widget iframes browser-side by `event.source` (`layout.ts:736–742`) | **Confirmed** | Match loop `src/overlay/layout.ts:734–737`, stamp at `:742` (`{type:"widget-up", id, message}`). Range as cited contains both endpoints. |
| N2 | Built-in widgets never reach `WidgetHost` | **Confirmed** | `locate()` skips non-`packageId`/placeholder widgets (`widget-host.ts:386`); shell paints built-ins itself (`layout.ts:156,363–402`). "Built-ins ride the page ticket" is indeed automatic. |
| N3 | Client socket construction in exactly five places, cited lines | **Confirmed; one omission** | `chat.ts:203`, `alerts.ts:555`, `tts.ts:458`, `poll.ts:34`, `layout.ts:761` — grep for `new WebSocket` in `src/overlay` finds exactly these five. **Omission:** no first-party client anywhere in `src/` connects to `/ws/events` (grep hits only the server whitelist/dispatch and the broadcast at `runtime-chat.ts:166`). §3 still defines an `events` scope and §12 tests it, but no page needs the ticket. See F14. |
| N4 | Desk preview URL composed in renderer (`ChatOverlayView.tsx:734`) | **Confirmed; incomplete inventory** | `previewUrl={\`${links.combined}?editor=1\`}` at `ChatOverlayView.tsx:734`, consumed as iframe `src` at `OverlayCanvas.tsx:688`. But the keyed URL must also be threaded through `overlayPages`/`overlayLinks` (`src/shared/overlay-address.ts:19–54`), the three `overlayUrl` snapshots (`engine.ts:215`, `runtime-core.ts:1249`, `sound-timers/engine.ts:124`), the copy/display surfaces (`OverlayAddress.tsx:52–57,97`, `EventsPanel.tsx:46`), and `RedeemsView.tsx:302`. §1/§4 name only the preview. See F9. |

**Load-bearing-and-unproven (not §1 rows, but design assertions resting
on claims with no evidence in the doc):** OBS/CEF rendering of a 401 body (§4,
Q5 below); §6 refresh; §7 cap headroom vs. pinned-scene topology; §9 prefix
composition (no production caller passes a non-empty prefix — `engine.ts:67`,
`chat.ts:132,268` all pass none; prefix builders are exercised only in
tests, e.g. `tests/overlay-pages.test.ts:40,50`); the §3×§4 TTL interplay
for framed sub-documents (F2).

**Wrong claim found:** §5's log-discipline premise. `redactUrl`
(`src/shared/redact.ts:60–72`) does not have a "stripped-param set" to
extend — it drops the *entire* query string and returns host+path. And the
`Logger` never calls it: log lines pass through `redact()` only
(`src/shared/logger.ts:84–86`), whose regex (`redact.ts:1–2`) matches
OAuth/bearer/token-shaped secrets, **not** a bare `v1.…` ticket or a
base64url root key. The direction of §5 is right; the mechanism as written
would leave SA-1 believing URLs are already param-stripped. See F10.

---

## 2. The six §14 questions, with verdicts

### Q1. TTL split (600 s socket/doc, 3600 s widget + §6 refresh)

**Verdict: the numbers are defensible; the refresh mechanism is not.**
600 s admission-only TTLs are fine *if* a live page can renew without
reloading, because §3 already states admission-only semantics. What is
unsound is relying on §4's reload-on-refusal as the only renewal path, and
§6's piggyback-on-down-frames widget refresh:

- A healthy long-lived socket easily outlives 600 s (liveness is protocol
  ping/pong every 30 s, `server.ts:194–201`; nothing forces a reconnect).
  Its *in-page* ticket is then expired, so everything except the socket
  itself breaks: reconnect after any transient drop, and every side-door
  POST (§8) — alerts `finish()`/`reportMissingBox`/`reportSocket`
  (`alerts.ts:164–207,486–497`) and shoutout `postDone`
  (`shoutout.ts:330–337`) all swallow failures with `.catch(()=>{})`.
  The queues still advance, but only via stall timers (`engine.ts:565–566`;
  shoutout `waitDone` timeout `shoutout-clips.ts:333`) — i.e. every alert
  after minute 10 plays to its stall timeout instead of ending on its
  done-signal. That is a Major regression hiding inside a "Minor TTL"
  question (F4).
- §6's "refresh when the host sends any down frame past half-TTL" only
  fires on event-driven traffic (`widget-host.ts:139–205` notify paths).
  A quiet widget (loaded, waiting for an event, or click-driven) gets no
  down frames, expires, and its next up-frame is silently dropped; the
  shell then supposedly "re-readies" it, but re-readying needs a valid
  ticket to be stamped — circular (F1).

**Simpler correct refresh (recommended replacement):** server-push.
While a socket is live and authenticated, the server already can send
frames on it at any time. Send `{type:"ticket-refresh", scope, ticket}`
shortly before expiry on each scope's own socket; the page stores it and
uses it for reconnects and side-door headers. This removes the reload
dependency for top-level pages entirely (reload stays as fallback),
keeps §4's "no per-consumer changes" true, and is ~30 lines per client
spot. For widgets, the same idea inverted: shell timer fires a synthetic
`ready` (stamped with the still-valid current ticket) at exp−60 s; host
mints fresh in the widget-load frame; shell strips and swallows that
load instead of forwarding a duplicate. Keep 600 s/3600 s numbers; fix
the mechanism. Chat sub-documents also get refresh over their own
socket — but see Q2/F2 for the case where the socket itself is gone.

### Q2. Is the `doc` ticket necessary, or should sub-documents present the root key?

**Verdict: keep the `doc` ticket — but as drafted (600 s, unbound audience)
it dead-ends genuine framed sources. The root key is the worse option.**

Root-key-in-iframe-URL would indeed fix expiry (reloads always
re-authenticate) and delete a moving part. It costs: the root secret in
every sub-document URL, in the parent DOM (`data-src`/`src` attributes the
shell legitimately manipulates, `layout.ts:550–556`), and in served HTML
any holder of the combined page can read — permanently, until rotation,
for a sub-document that only needs to fetch chat. Package widgets cannot
read parent DOM (opaque-origin sandboxed iframes, `layout.ts:644`), but
first-party page scripts and any future hosted variant (tenant credential
in an iframe URL over the internet) argue against it. Least-privilege
wins; the doc ticket is the right shape.

However, two spec fixes are mandatory (F2/F3):

1. **Distinct, longer doc TTL.** Today §3 gives doc = 600 s, equal to
   socket tickets. The chat iframe inside the combined page
   (`combined-overlay.ts:28–31`) and the layout shell (`:106`) is fetched
   with a doc ticket minted at top-fetch time. Its socket ticket expires
   at ~the same moment. Any socket reconnect after that (liveness reap,
   server restart, OBS hiccup — all routine in hour 2 of a stream) triggers
   §4 reload, which re-fetches the iframe `src` URL carrying the *expired*
   doc ticket → 401 refusal page *inside the iframe*, scriptless and
   permanently dead, while the top page's own sockets stay healthy and
   never reload. Streams run for hours; this will happen. Either the doc
   TTL must comfortably exceed any plausible page-lifetime-between-top-
   reloads (recommend 3600 s, matching widget tickets, as mitigation) —
   and §4 must add the actual cure: **parent-bubble reload** (sub-document
   failure posts to the parent; parent reloads its top document, which
   re-runs the key fetch and rebuilds iframe URLs; same-origin parents
   `alerts`/`layout` can hear this today via `message` events) or a
   server-pushed fresh sub-document URL over the parent's live socket.
   A finite doc TTL with no bubble still dead-ends eventually.
2. **Audience + claim binding** (see Q3/F3). A single undifferentiated
   `doc` scope accepted at every document path is an escalation primitive.

### Q3. Claims-from-fetch: can a page end up with claims its fetch didn't carry?

**Verdict: yes — as drafted, three concrete paths. This is the weakest
point in the draft (Blocker F3).**

The cached-document concern itself is handled correctly *in principle*:
if the placeholder survives caching and is replaced per request on the
final response string, claims come from that request. But §4's rule
"claims copied from the authenticated fetch" is ambiguous exactly where
it matters:

1. **`/overlay?layer=` returns different documents than the pathname
   implies.** `overlayPage()` (`chat.ts:988–1009`) + `buildCombinedOverlay`
   (`combined-overlay.ts:25–27`): `layer=chat` returns the cached chat
   document, `layer=alerts` the cached alerts document, `layer=tts` a
   freshly built TTS-only document — all at path `/overlay`. If SA mints
   by pathname, `/overlay` gets the union set (§4), so a `layer=chat`
   fetch receives a document whose JS holds alerts/tts/layout tickets it
   should never see; worse, a *doc* ticket minted for the chat sub-document
   presented at `/overlay?layer=chat` (or any document path — §4 accepts
   `?key=` *or* `?doc=` at "the document GETs" without audience binding)
   escalates from one sub-document to the union set. Mint sets must key on
   the **resolved logical page** (path + layer + layout-active branch),
   and doc tickets must carry an audience claim checked against it.
2. **Layout-derived claims are not fetch-copied.** In the layout shell,
   the chat iframe's preset comes from the layout file's chat widget
   settings (`combined-overlay.ts:105`), and the shell's layout id is the
   *resolved* id (`chat.ts:1002–1005`: requested `?layout=` if resolvable,
   else scenes default, else active) — not the raw query param. If the
   iframe doc ticket carries "claims copied from the [top] fetch", either
   the chat socket identity becomes the top fetch's (absent) preset —
   wrong chat style — or SA-3 improvises derivation rules the doc doesn't
   state. The doc ticket for the chat iframe must be minted server-side
   with `preset` = layout widget preset and `ed` = shell editor flag, and
   §4 must say so.
3. **Doc-fetch claim precedence is unspecified.** A sub-document fetch
   presents both a doc ticket (claims: preset A, ed 0) and query params
   (`?preset=B&editor=1`, which the iframe `src` legitimately still
   carries for page logic — chat page reads `preset`/`fit` from
   `location.search` at `chat.ts:22–23`). §4's "copied from the fetch
   request" reads naturally as *query wins*, which lets any doc-ticket
   holder mint arbitrary preset/editor claims — the exact smuggle §5 then
   trusts. Rule must be: doc-ticket fetches take claims **from the doc
   ticket only**; contradicting identity query params → 401 (or ignore,
   but say which). Key fetches may take claims from query — the key holder
   is omnipotent anyway, as §4's editor note honestly states.

Desk preview is **not** a smuggle: it is a key fetch (`?key=…&editor=1`
threaded per §1/N4), so its editor claim is legitimately query-derived.
Stage caches beyond chat/alerts page HTML: none serve documents (template
cache at `overlay-script.ts:18,98–115` holds token-unresolved code, safe
under F6's seam). `alertsPage()` has exactly one consumer
(`chat.ts:991`) — the seam must cover that embedding path too (F6).

### Q4. Upgrade ordering: ticket before caps — accounting/oracle problems?

**Verdict: sound, with the placement pinned as follows.** Ticket-check
before caps is correct: unauthenticated floods must not consume slots or
even learn cap state, and same-machine status-code oracles are
negligible. Accounting is safe in either order because rejected upgrades
never enter `clients` (`server.ts:377` is the only add). Pin the full
order in §5 (current code checks global cap *before* the whitelist,
321 vs 327 — SA must not preserve that): Host/Origin (403) → whitelist
(404) → WS key/Upgrade headers (400) → ticket verify incl. scope match
(401, identical empty body for missing/malformed/bad-sig/expired/
wrong-scope; **no `WWW-Authenticate`**) → per-scope cap (503) → global
cap (503) → 101. Two corollaries: (a) failed-ticket attempts must not log
at error level per attempt (a local flood would spam the 25 MB log
rotation, `logger.ts:15`); count or debug-log. (b) 503 handling in pages
must back off on the socket, not reload the document (F7) — §4's
reload-on-refusal currently lumps 401 and close-before-open together.

### Q5. Refusal page: does 401-with-HTML render in OBS CEF?

**Verdict: assumption probably correct; low risk; pin the headers.**
Chromium renders response bodies for 4xx navigations (that is how custom
404 pages work), and a 401 *without* `WWW-Authenticate` renders its body
rather than prompting — provided SA sends no auth-challenge header.
Requirements to add to §4: `Content-Type: text/html`, `Cache-Control:
no-store` (OBS CEF is documented in-repo to cache pages aggressively —
`alerts.ts:523–525` hardReload exists precisely because
"location.reload() often serves OBS's cached page"; a cached refusal page
must not stick after the URL is fixed), compact CSS so the text reads
inside a small chat iframe (Q2's failure mode renders there), and no
external subresources (fonts CDN would fail/be pointless). Do **not**
switch to 200-with-error-page: it would be cached as a successful
document and defeats fetch-side detection. Residual risk accepted; it is
testable in SA-3 with a headless CEF/Chromium screenshot or DOM dump, and
the fallback (desk-side "overlay not connected" indicators already exist,
e.g. `RedeemsView.tsx:302`) covers the streamer's awareness either way.

### Q6. Anything in §§5–8 reachable without a ticket that the draft believes it cannot?

**Verdict: no unauthenticated *authority* path found beyond what §10
accepts — with three corrections.** Full route inventory of
`OverlayServer.handle` (`server.ts:216–271`) + registrations:

- Sockets: all 8 paths gated by §5 as designed. ✔
- Side doors: exactly the four POSTs, gated by §8 header. ✔ (modulo F4 expiry)
- Content GETs (§10): fonts/catalog (`chat.ts:306–320`), emote images by
  64-hex hash (`runtime-core.ts:1304`), layout media by 128-bit random id
  (`overlay-media.ts:48`) — note §10's "HMAC-derived" describes MCP ids
  (`install-ids.ts`), not these random ids; either way unguessable ✔.
  Action clips/sounds: 128-bit random, 180 s TTL (`overlay-sound.ts:37`).
  Shoutout media: 128-bit random, expiring (`shoutout-clips.ts:305,443–451`).
  TTS audio WAVs by line id (broadcast only to authenticated `/ws/tts`
  clients post-SA). Widget documents/assets: package code only,
  `serveDocument` embeds no settings (verified `widget-host.ts:344–357`;
  field data rides the socket at `:287–329`) ✔ — but note widget
  *settings* are inside the layout message embedded in the shell document
  (`combined-overlay.ts:71,80`), served only post-authentication under §4.
- **Correction 1:** `/overlay/media/<rewardId>` is *not* HMAC-derived —
  rewardId is a Twitch UUID, and without `?job=` the route serves the
  mapping's stored `filePath` (`engine.ts:133–137,618–664,684–685`). Any
  local process that knows a reward id (publicly listable for a channel)
  can fetch the streamer's redeem media files unauthenticated. No
  authority, low sensitivity — but §10's blanket claim is false for this
  route (F13).
- **Correction 2 (wrong-scope, not no-ticket):** generic text dispatch
  accepts `tts-done` and `overlay-hello` from any non-layout/events/polls
  socket regardless of scope (`server.ts:354–370`; handlers
  `chat.ts:365–373`, `engine.ts:146–163`). A leaked *chat* ticket thus
  reaches speech release and the stale-overlay latch — contradicting
  §11's "a leaked ticket admits one scope" (F5).
- **Correction 3:** `/ws/events` needs the ticket but has no legitimate
  first-party client (N3) — minting it into some page "for completeness"
  would create authority nobody uses (F14).
- `/health` (unauthenticated challenge + per-token HMAC proofs,
  `server.ts:247–252`), `/overlays` text (261–265), and `OPTIONS` 204
  (226–230) remain reachable; none carries authority (FW-7's proof design
  is sound). `/api/chat/recent` is guard-enforced (253–260) and `/mcp` is
  bearer-authenticated (`mcp-server.ts:152,782–792`) — both correctly
  untouched per §10.

---

## 3. Additional findings

### Blockers

**F1 — Blocker. §6 widget-ticket bootstrap and refresh dead-end genuine
package widgets.**
§6 verifies the widget ticket in `handleText` *before* dispatch, and
mints the ticket *in response to* the `ready` dispatch
(`widget-host.ts:226–233`: ready → session → `widget-load` down frame).
A genuine widget's first message *is* `ready` (`src/overlay/widget-bootstrap.ts`
+ package JS send it via parent `postMessage`; shell relays at
`layout.ts:732–749`). It has no ticket to stamp — the shell only learns
one from the `widget-load` that `ready` triggers. As specified: ready
dropped → no mint → widget never loads, for every package widget, always.
The shell's pre-open queue (`layout.ts:602,744–746`, flushed on socket
open at `:762–764`) makes it worse: frames relayed before any ticket
exists must be held per-instance, which §6 never states. Refresh (§6:
piggyback on down frames past half-TTL; shell "re-readies" after expiry)
fails for idle widgets for the reasons in Q1, and a synthetic post-expiry
re-ready is itself unstamped. *Fix shape (change list #1):* pre-mint
per-(connection, instance) at layout-socket open/layout-send time (host
already resolves the layout's instances in `locate`/`layoutIds`,
`widget-host.ts:377–411,478–482`; `pushWidgetState` at `chat.ts:898–905`
is the natural carrier), delivered in a shell-only frame the shell never
forwards; shell holds each instance's up-queue until its ticket arrives;
timer-driven synthetic-ready refresh before expiry with the refresh
`widget-load` swallowed, not forwarded (bootstrap would otherwise deliver
a duplicate load, `widget-bootstrap.ts:62–65`).

**F2 — Blocker. Equal 600 s doc/socket TTLs + §4 reload recovery
permanently kill framed chat after 10 minutes.**
See Q2. Evidence chain: iframe `src` with embedded doc ticket
(`combined-overlay.ts:29–31` legacy, `:106` layout shell, frozen in
`data-src` at `:111` and re-applied verbatim by `layout.ts:550–556`);
chat client reconnects forever on close (`chat.ts:223`) and reloads on
hash mismatch (`:209–212`); an expired-doc reload returns the §4 refusal
page with no script to recover, and the parent's healthy sockets never
trigger a top reload. Any reconnect >600 s after top fetch — routine on
long streams — bricks chat until the OBS source is manually refreshed.
*Fix shape:* doc TTL 3600 s **and** parent-bubble reload (or server-push
of a fresh iframe URL over the parent socket). TTL alone only postpones.

**F3 — Blocker. Doc-ticket audience, claim precedence, and mint-set
selection are unspecified; the natural implementations escalate.**
See Q3. §4 must pin: (a) audience claim on doc tickets (logical page:
chat/alerts/tts/combined/layout-shell), verified against the resolved
page at fetch; top-level `/overlay` (union) requires key or a
combined-audience doc ticket, never a chat doc ticket; (b) claim
precedence — doc fetches inherit claims from the doc ticket only,
contradicting identity query params rejected; (c) mint sets keyed by
resolved logical page including `layer=` and the layout-active branch
(`chat.ts:988–1009`), with layout-shell tickets carrying the *resolved*
layout id and the chat-iframe doc ticket carrying layout-derived
preset/editor (`combined-overlay.ts:105–106`).

### Majors

**F4 — Major. Side-door tickets expire under long-lived pages (§8×§3).**
Covered in Q1. Every alerts `done`/`log`/`connection` POST and shoutout
DONE after T+600 s 401s silently; queues fall back to stall timers
(`engine.ts:566`, `shoutout-clips.ts:333`). §12's side-door test
("with the alerts ticket → behaves as today") passes at T+0 and misses
this. Fix via ticket-refresh push (change #4); add a >TTL done-signal
test to §12.

**F5 — Major. Generic socket text is scope-blind; §5's "no per-consumer
changes" and §11's one-scope claim are false as written.**
`server.ts:354–370` special-cases only pings by path; `tts-done`
(`chat.ts:372` → `BuiltinSpeech.done`, id-bound at `builtin.ts:269–275`)
and `overlay-hello` (`engine.ts:146–163`, sets/clears `staleOverlay`
latch) are accepted from `/ws`, `/ws/chat`, `/ws/overlay-chat`,
`/ws/alerts`, `/ws/tts` interchangeably. Post-SA the sender needs *a*
valid ticket, but wrong-scope: a leaked chat ticket releases speech
lines early and toggles the stale banner. Fix in SA-1 dispatch:
`tts-done` only from `/ws/tts`, `overlay-hello` only from `/ws/alerts`
(mirror the ping gates at `server.ts:361–368`), or pass client info to
text listeners. Add cross-scope tests to §12.

**F6 — Major. The per-request placeholder seam is misdescribed and
underspecified.**
`renderOverlay` *throws* on any leftover `scToken*` identifier
(`overlay-script.ts:125–127`), so builders cannot leave a literal
`scTokenTickets` in cached HTML. §1's "serve-time substitutions" and §4's
"same pattern the builders already use" describe build-time baking
(F-table row 7). Pin the mechanics: builders pass a non-`scToken`
sentinel identifier (e.g. `__SC_TICKETS__` as a bare identifier, which
passes the leftover check) as the `scTokenTickets` token value; every
document route — including `/overlay`, whose response is composed from
cached fragments per request (`chat.ts:991–1008`) — does
`replaceAll(sentinel, JSON.stringify(ticketSet))` on the final string.
Hash stability then holds as §4 claims (bake hash covers the sentinel
template, `overlay-page.ts:23–27`). Without this pinning SA-3 will
either throw at build or serve literal sentinels into combined/layout
responses.

**F7 — Major. §7 caps are too tight for pinned-source topologies, and
§4 makes a 503'd genuine client reload-loop.**
Genuine concurrent sockets: desk preview (1 combined = alerts+layout+
tts+chat), main OBS combined (same 4), plus one per simultaneously-loaded
pinned scene source (`?layout=` sources are a documented topology,
`server.ts:211` filtering, `layout.ts:757–759`). Alerts cap 4 is
exhausted by preview + main + **two** pinned sources, with zero reload
overlap — yet §7's headroom argument assumes reload overlap is the only
multiplier. A cap-refused (503) socket then hits §4's
"closes before opening → reload document" recovery and loops a full
page reload every 10 s forever. Recommend: chat 8, alerts 6, tts 6,
events 4, polls 4, layout 8 (sum 36 < 40, headroom 4), 503 → socket-level
backoff reconnect *without* document reload, 401 → reload path. Also
correct §7's "only until it expires (600 s)": an admitted socket is not
re-checked (§3), so a leaked ticket holds its cap slot until rotation or
liveness reap, not until `exp`.

**F8 — Major. §9 hosted seam is thinner than claimed; §§5/10 hard-code
desktop assumptions.**
The *protocol* transfers (ticket format, scopes, widget binding, pages
presenting tickets). The *interface as listed* (`documentClaims` + signer
from a supplied root key) does not:
- **Key selection:** a multi-tenant hosted process must pick the tenant's
  root key *before* verification (from tenant prefix/Host/session). The
  sketched singleton signer cannot express per-request key selection.
- **Routing/prefix:** no production code passes a non-empty prefix
  (builders default `""`; `engine.ts:67`, `chat.ts:132,268`); routes are
  exact-match (`server.ts:231–246`) and the upgrade whitelist is exact
  (`:327–336`). Hosted needs prefix registration/stripping + prefixed
  whitelist — wiring, not protocol, but §9's "existing serving prefix
  threads through" overstates what exists.
- **Loopback checks (§10 "kept as outer layer"):** `isLoopbackHost`
  (`server.ts:316`, `loopback-guard.ts:3–6`) and the Origin rule are
  desktop-only; hosted must substitute a tenant-Host check. §9 never
  mentions replacing them.
- **Rotation (§2):** "drop all current overlay clients" must be
  tenant-scoped hosted; desktop desk-action rotation has no hosted
  equivalent named.
- **Reload-stable credential:** §4 recovery assumes the document
  credential survives reload (URL param). A hosted session-cookie design
  must guarantee the OBS CEF profile persists/sends it on reload, or
  recovery dead-ends (cf. F2). State this as an interface requirement.
One-machine-per-tenant (`collab/CONTEXT.md:21`) keeps caps/state simple —
say so in §9 and the seam is adequate.

**F9 — Major. Root secret will enter renderer/public state far beyond
§2's "except the composed URL"; three string URLs break mechanically.**
§2 promises the secret is "never in any public state except inside the
composed overlay URL itself." But status snapshots *are* public state
broadcast to the renderer: `overlayEndpoint/overlayPages`
(`overlay-address.ts:19–35`, used at `runtime.ts:238`,
`runtime-core.ts:194`, `account-desk-service.ts:125`), `RedeemSnapshot.
overlayUrl` (`engine.ts:215`, `runtime-core.ts:1249`,
`sound-timers/engine.ts:124`), persisted into renderer state
(`App.tsx:936,1001`) and rendered/copied in the desk
(`OverlayAddress.tsx:52–57`, `EventsPanel.tsx:46`). If SA-3 appends
`?key=` inside `overlayPages()`, the root secret rides every status
broadcast and sits in DOM clipboard flows — wider than §2 admits, and
one `settings` refactor away from the diagnostics bundle's `config`
section (`diagnostics.ts:92`). Mechanical breakages if keyed URLs flow
through existing string ops: `overlayLinks` regex anchored at `$`
(`overlay-address.ts:47`) stops matching once a query follows the path
(returns the alerts URL as all three links); speech-only URL via
`replace(/\/overlay$/, …)` (`OverlayAddress.tsx:97`) silently no-ops;
preview concat `` `${links.combined}?editor=1` `` (`ChatOverlayView.tsx:734`)
produces `?key=…?editor=1` (key value corrupted → 401 preview).
*Fix shape:* §4/SA-3 inventory every composer; compose with the URL API
at display/copy/preview time; keep status snapshots unkeyed and fetch the
keyed URL from main on demand for copy/preview; never persist the secret
outside `overlay-auth.json` (and assert diagnostics never reads it — true
today, `diagnostics.ts:38–59` deps list).

### Minors and nits

**F10 — Minor. Log discipline (§5) misdescribes the tools; canary scope
mis-aimed.** `redactUrl` drops whole queries (`redact.ts:60–72`);
`Logger` uses `redact()` only (`logger.ts:84–86`), which will not strip a
bare ticket/key. Concrete sites SA-1 must audit: URL-bearing log extras
(`emote/catalog.ts:104` logs raw `{url}`), error messages logged raw
(`server.ts:268,303`), and any new auth-failure logging. Diagnostics
scrubs app-log text via `redactText` (`diagnostics.ts:117,228–240`) so
the *bundle* is safe, but the on-disk log (0600, 5 archives) and
`Logger.lines` are not. §12 canary should plant key/ticket strings in
extra/message/error paths and assert absence from `Logger.lines` **and**
the diagnostics bundle's exempt MCP-audit section (`diagnostics.ts:13–19,117–119`
— audit args are redacted at source today, `#622`; keep it that way by
never accepting a ticket as a tool argument).

**F11 — Minor. No `Referrer-Policy` on document responses.** Pages are
served without it (`chat.ts:253–260`, `engine.ts:101–106`) while loading
cross-origin emote images (`chat.ts:100–112` CDN allowlist) and fonts.
Modern Chromium's default (`strict-origin-when-cross-origin`) sends only
the origin cross-origin, so `?key=` does not leak today — but the widget
documents already set `no-referrer` (`widget-document.ts:26`) and the
desktop pages should match. One header on the four document routes.

**F12 — Minor (+1 nit). Ticket/key verification details unspecified.**
§4: compare presented key hash-then-`timingSafeEqual`, per the
`matchingToken` precedent (`mcp-store.ts:217–229`), not `===`. §3: pin
claim validation (finite numeric `exp`; `scp` ∈ enum; `preset`/`layout`/
`inst`/`conn` string length caps; `ed` ∈ {0,1}; reject unknown scopes
before path dispatch). `jti` (16 random bytes) distinguishes nothing —
no revocation list exists to consult it against; drop it or justify it.
*Nit:* §1 row 1's "checks Host/Origin + 40 cap only" omits the
closing/whitelist/WS-key checks (`server.ts:309–346`).

**F13 — Minor. §10's content-GET rationale is overbroad.**
`/overlay/media/<rewardId>` lacks the HMAC/random-id property (Q6,
Correction 1). Either ticket-gate it (alerts page already holds a ticket;
`<video src>` can carry `?ticket=` — short TTL, query-logging caveats per
F10) or explicitly list it as an accepted residual. Also correct the
layout-media provenance sentence (random ids, `overlay-media.ts:48`, vs
HMAC ids, `install-ids.ts:32–44`).

**F14 — Minor. `events` scope has no first-party client (N3).**
Recommend SA-1 inventory mint **no** events ticket into any page; keep
the scope reserved for hosted/custom sources and state in SA-4's notice
that direct `/ws/events` consumers break under the hard break. If a
minted-for-nobody scope ships in page ticket sets anyway, that is pure
widening.

**F15 — Minor. §4 reload recovery doesn't exist in two of five clients.**
`poll.ts:34–45` creates its socket once with no close/error handler;
`layout.ts:761–849` likewise has no reconnect/reload on socket close.
§4 must name adding failure handling to both in SA-3 (today their drops
are merely pre-existing dead-ends; under tickets they also become the
expiry path). Related pre-existing note, not an SA regression: the shell
never updates the chat frame's `data-src` from later layout payloads
(`layout.ts:550–556`), so chat preset is frozen at page load — under SA
this accidentally *helps* ticket binding; keep behavior, don't "fix" it
mid-wave.

**F16 — Minor. Rotation plumbing gaps (§2/§12).**
No drop-all-clients API exists (`stop()` at `server.ts:161–177` is
teardown, not rotation). SA-1 must add it, and specify write-then-swap:
persist the new secret (await the `writePrivateJson` queue,
`private-file.ts:23–26`) *before* swapping the in-memory signing key,
else a crash between swap and flush resurrects the old root on restart
(`McpStore.persist` queueing pattern, `mcp-store.ts:186–190`, is the
cautionary precedent). §12's rotation test should include restart-after-
rotate.

**TTL/caps/rotation summary judgment (brief item 4):** TTL numbers
600/3600 acceptable *with* push-refresh (Q1); doc TTL must diverge from
socket TTL (Q2/F2); caps need the F7 rebalance; rotation semantics
(stateless invalidation + drop-clients + re-paste) are correct in shape,
modulo F16 plumbing. None of these undermines Option C itself.

---

## 4. Overall verdict

**APPROVE WITH CHANGES.** Option C's core — stateless HMAC capability
tickets minted server-side at an authenticated document fetch, claims as
socket identity, shell-held widget tickets, per-scope admission — is the
right shape and §1's verification is substantially accurate. But the
draft must not go to SA-1 as-is: F1 and F2 dead-end genuine sources by
construction, and F3 leaves the exact smuggling paths §14 Q3 asks about
open to implementer improvisation. These are doc fixes, not redesigns;
no new mechanism beyond push-refresh and parent-bubble reload is needed.

**Exact change list for the design doc (all required before SA-1):**

1. **§6 rewrite (F1):** pre-mint widget tickets per (connection, instance)
   before first `ready` (shell-only frame at layout-socket open); shell
   queues widget-up frames per instance until its ticket arrives;
   timer-driven synthetic-ready refresh at exp−60 s with refresh loads
   swallowed by the shell. Delete down-frame-piggyback refresh and
   post-expiry re-ready.
2. **§3/§4 doc tickets (F2/F3):** doc TTL 3600 s (distinct from socket
   600 s); audience claim binding the logical page (incl. `layer=` and
   layout-active resolution); doc-fetch claims inherited from the doc
   ticket only, contradicting identity params → 401; mint sets keyed by
   resolved logical page; layout claim = resolved layout id; chat-iframe
   doc ticket minted with layout-derived preset/editor.
3. **§4 sub-document recovery (F2/F15):** parent-bubble reload on
   sub-document auth failure (rate-limited at top), or server-push of a
   fresh sub-document URL over the parent socket; failure handlers added
   to `poll.ts` and `layout.ts` clients.
4. **§4/§5/§8 push-refresh (F4/Q1):** `{type:"ticket-refresh", scope,
   ticket}` frames on live sockets before expiry; pages store for
   reconnects and `X-Overlay-Ticket` headers; reload-on-401 demoted to
   fallback; side doors accept header only (no query fallback).
5. **§5 dispatch (F5):** path-gate generic text — `tts-done` only from
   `/ws/tts`, `overlay-hello` only from `/ws/alerts` — in server
   dispatch ahead of generic listeners; cross-scope tests in §12.
6. **§4 placeholder seam (F6):** pin sentinel-identifier mechanics
   (renderOverlay-safe, non-`scToken` name) and final-response
   `replaceAll` in every document route including composed `/overlay`;
   correct §1's "serve-time" wording.
7. **§7 caps (F7):** chat 8 / alerts 6 / tts 6 / events 4 / polls 4 /
   layout 8 (sum 36 < 40); 503 → socket backoff, not document reload;
   fix "only until it expires" (admitted sockets persist to rotation).
8. **§9/§10 hosted (F8):** add per-tenant key selection, prefix
   route/whitelist registration, tenant-Host check replacing loopback
   checks, tenant-scoped rotation, and the reload-stable-credential
   requirement; correct the "existing serving prefix" claim.
9. **§2/§4 URL composers (F9):** inventory `overlayPages`/`overlayLinks`/
   snapshots/copy surfaces/preview; URL-API composition only; status
   snapshots stay unkeyed (keyed URL fetched on demand); secret never
   persisted outside `overlay-auth.json`; diagnostics exclusion asserted.
10. **§5 logs (F10):** correct the `redactUrl` description; audit named
    URL/err log sites; canary covers `Logger.lines`, log file, and the
    diagnostics audit exemption.
11. **§3/§4 verification details (F12):** hash-then-`timingSafeEqual` key
    compare; claim type/length/enum validation; drop or justify `jti`.
12. **§10 corrections (F13/F14):** `/overlay/media/<rewardId>` gated or
    listed as accepted residual (it is not HMAC-derived); layout-media
    id provenance corrected; `events` scope minted for no first-party
    page and custom-source break stated for SA-4.
13. **§2 rotation (F16):** drop-clients API added to SA-1 scope;
    write-then-swap ordering; restart-after-rotate test.

With 1–13 folded in, the design is buildable as batched (SA-1 core →
Ember audit → SA-2 widget binding → SA-3 plumbing). Without 1–3, SA-1
would faithfully implement a protocol that strands package widgets on
first load and chat frames ten minutes into every stream.
