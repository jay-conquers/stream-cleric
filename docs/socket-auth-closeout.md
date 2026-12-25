# Socket auth closeout — #627, #628, #629, #630

Evidence for the coordinator to close the four remaining issues of the
post-build adversarial pass (#602). Each issue's section is self-contained:
paste the "Closing comment" block into that issue.

Sources read for the annotations: `docs/design/socket-auth.md` (§1 scope and
verification table, §5 dispatch, §7 pool, §12 probe suite), `FW6-SPLIT-REVIEW.md`
(the per-issue desktop-half vs SA-wave split), and the register in
`collab/HANDOFF.md` (FW-6 entry; FW-8 sweep: "4 open + annotated for the SA
wave — #627, #628, #629, #630").

## Where it shipped

| Batch | PR | Merge commit | What it landed |
|---|---|---|---|
| SA-1 | #673 | `c680830` | Ticket core (`overlay-tickets.ts`), `OverlayAuthStore` (write-then-swap rotation, drop-all-clients), `acceptUpgrade` verification in the pinned §5 order with claims identity, per-scope caps, push-refresh, §5 text-dispatch gate, side-door header checks, log discipline + canary |
| SA-1F | #675 | `ea39c58` | Audit fixes: rotation write-queue recovery, unknown claims rejected, canonical encoding, prose redaction, the side-door × claim-failure matrix, canary over a real log file; `writeAtomically` unique tmp names |
| SA-2 | #677 | `568a816` | Widget instance binding: pre-mint at layout send, `widget-tickets` frame, host stamp verification, shell hold/stamp/freshness |
| SA-2F | #679 | `595f78f` | Audit fixes: the shell enforcement bake mismatch (F1), refresh-ready path, held-ticket re-mint + lapse bootstrap, holder bound/forget, doc presentation credential decision |
| SA-3 | #681 | `17113bf` | Page plumbing: document-route auth + sentinel ticket substitution, the five client socket sites, push-refresh consumption, refusal/bubble/reload recovery, desk keyed URLs + Rotate UI, enforcement on |
| SA-4 | this PR | — | Staging flag removed, upgrade order collapsed to the single pinned one, first-run migration notice, release-notes text, this closeout |

Design of record: `docs/design/socket-auth.md`. Model routing and the batch
plan: §13. Audit records: `docs/design/socket-auth-ember-review.md`,
`docs/design/socket-auth-ember-audit-sa1.md`,
`docs/design/socket-auth-ember-audit-sa2.md`.

---

## #627 — socket chat data is raw and broadcast everywhere

**Annotation scope (FW-6 + design §1/§5).** FW-6 built the data half: the `/ws`
and `/ws/chat` snapshot and live chat frames carry only the redacted
`{id, platform, displayName, text, timestamp}` shape, and live chat,
`chat-delete`, and `chat-clear` are scoped to the chat paths (both aliases).
What FW-6 explicitly left open, and #627 stayed open for, is *who may open the
socket at all*: a missing `Origin` was still allowed, and `acceptUpgrade` checked
only Host/Origin plus the path whitelist, so any local process could open `/ws`
and read the redacted feed.

**What shipped.** Ticket admission on every socket path (SA-1, design §5's
pinned order): `readTicket` verifies signature, shape, expiry, and
`scp === PATH_SCOPE[path]`, and any failure is an identical empty `401` with no
`WWW-Authenticate` and no per-attempt log line. Identity follows: `preset`,
`editor`, and `layoutId` come from the verified claims only, so a query param
that contradicts the ticket changes nothing. FW-6's redacted shape stays as
defense in depth. SA-4 removed the staging flag, so this is unconditional for
the runtime's wired server.

**Test evidence.** `tests/overlay-socket-auth.test.ts` (28 tests) —
"returns an identical empty 401 for every failed-ticket shape on every socket
path" (all eight paths × missing/malformed/bad-signature/expired/wrong-scope,
one identical empty body), "takes socket identity from the ticket claims,
ignoring contradicting query params", "checks the path whitelist before the
ticket (bad ticket + unknown path is 404)", "rejects a bad ticket with 401 even
when the global cap is full". `tests/fw6-overlay-desktop.test.ts` (7 tests)
keeps the data half pinned: "serializes the last 200 chronological lines in the
redacted shape", "redacts chat and keeps chat/delete/clear on the /ws aliases
only".

**Closing comment.**

> #627 is closed by the socket-auth wave. The data half shipped in #647 (PR
> #647, FW-6): `/ws` and `/ws/chat` serve only the redacted
> `{id, platform, displayName, text, timestamp}` shape, and live chat,
> `chat-delete`, and `chat-clear` are scoped to the chat paths. The admission
> half — the finding itself — shipped in the SA wave: every socket path now
> requires a capability ticket (SA-1, PR #673), verified in the pinned §5 order
> with identity taken from the claims rather than the query string, so a local
> process with no ticket gets an identical empty 401 on `/ws` and never receives
> a frame. Enforcement was switched on in SA-3 (PR #681) and the staging flag
> removed in SA-4. Pinned by
> `tests/overlay-socket-auth.test.ts` ("returns an identical empty 401 for every
> failed-ticket shape on every socket path", "takes socket identity from the
> ticket claims, ignoring contradicting query params") plus
> `tests/fw6-overlay-desktop.test.ts` for the redacted shape. Design §5,
> `docs/design/socket-auth.md`. Closeout evidence:
> `docs/socket-auth-closeout.md`.

---

## #628 — widget identity is self-asserted

**Annotation scope (FW-6 split review, confirmed wholly SA).** No desktop half
was possible: claimed identity entered at upgrade (`preset`, `editor`,
`layoutId` from query params) and every consequence flowed from the self-asserted
instance id — `store-get` disclosure, `store-set` persist and broadcast, the
`allow()` quota keyed by the claimed instance, and document serving by instance
id. The annotation named the SA wave (Option C capability tickets, installed
package widgets require tickets, built-ins ride the page ticket).

**What shipped.** A `widget`-scope ticket per package instance, minted by the
host when a layout is delivered to a layout connection (and again on a layout
push), claims `inst` = the instance and `conn` = the server-assigned connection
id, delivered in a shell-only `widget-tickets` frame that is never forwarded into
an iframe (SA-2, PR #677). The layout shell holds each instance's ticket in a
closure — never `window`, never the DOM, never the package's JS context —
stamps it onto every `widget-up` frame beside the instance id it already
derived from `event.source`, and queues that instance's frames until the ticket
arrives. `WidgetHost.handleText` verifies the stamp before `locate()`/dispatch:
the presented ticket must equal the held ticket for `(client, instance)`, verify
under the current signer, carry `widget` scope, match `inst` and `conn`, and be
unexpired; any failure is a silent drop, so the instance quota can no longer be
burned by a sibling. The package document is served only with a per-instance
`doc` credential (audience `widget:<instanceId>`, SA-3, PR #681) — the held
widget ticket is never placed in an iframe URL. Built-ins never enter this path
by construction (no `packageId`).

**Test evidence.** `tests/overlay-widget-binding.test.ts` (31 tests) —
"dispatches a genuine stamped ready after pre-mint", "drops a frame stamped with
another instance's genuine ticket", "drops an expired stamp", "drops a stamp for
a different connection", "drops an unstamped non-ready frame from a package
instance while enforcing", "queues up-frames until the ticket arrives, then
stamps them in order", "delivers a widget load only to the connection that
readied it", "serves the document only with a valid widget or doc ticket when
enforcing", "decodes the connect-time ticket and asserts conn/inst/scp/exp",
"does not replace a still-valid held ticket on a layout re-send", "accepts an
unstamped ready only for a bound instance, mints fresh tickets, and loads",
"caps the pending queue per instance at 32". SA-2F (PR #679) also added the
audit pins: refresh-ready without a duplicate load, drop-on-invalid-refresh, and
the shell's unconditional stamping after the flag removal (SA-4).

**Closing comment.**

> #628 is closed by the socket-auth wave. Widget traffic is no longer
> self-asserted: the server pre-mints a `widget`-scope ticket per package
> instance when it delivers a layout to a layout connection, bound to
> `(instanceId, connectionId)` (SA-2, PR #677; audit fixes in SA-2F, PR #679),
> and `WidgetHost` verifies that ticket before `locate()`/dispatch — a frame
> stamped with another instance's ticket, a different connection's ticket, an
> expired ticket, or no ticket is dropped silently, so the per-instance quota can
> no longer be burned by a sibling claimant. The ticket lives only in the layout
> shell's closure and is never placed in a package iframe; the package document
> is authorized by a separate per-instance `doc` credential (SA-3, PR #681).
> Socket identity comes from verified claims rather than query params for every
> path, including `/ws/layout`. Built-in widgets ride the page ticket, as ruled.
> Enforcement switched on in SA-3 and the staging flag removed in SA-4. Pinned by
> `tests/overlay-widget-binding.test.ts` ("drops a frame stamped with another
> instance's genuine ticket", "drops a stamp for a different connection", "drops
> an expired stamp", "dispatches a genuine stamped ready after pre-mint").
> Design §6, `docs/design/socket-auth.md`. Closeout evidence:
> `docs/socket-auth-closeout.md`.

---

## #629 — done-signals accepted blindly, and a fake alerts socket fulfils redemptions

**Annotation scope (FW-6 + design §8).** Three items. FW-6 shipped items 1 and 3
as desktop halves: `BuiltinSpeech.done()` no longer treats an empty id as a
wildcard release; the alerts and shoutout done-signal id matching (already
enforced in code) is pinned; a matching-hash `overlay-hello` clears the
`staleOverlay` latch. What FW-6 left, explicitly: **item 2** (a fake alerts
socket opening playback and fulfilling the redemption) and the *correct-id
replay* residual of item 1 — ids are still broadcast to any `/ws/alerts` client,
so id matching was never authentication. #629 stayed open for the identity half.

**What shipped.** The alerts socket requires an `alerts`-scope ticket to be
admitted at all (SA-1), so `begin()` on socket open — and therefore the
redemption fulfilment it triggers — is unreachable without a ticket. The four
side doors (`/overlay/alerts/done`, `/log`, `/connection`, shoutout DONE) now
require `X-Overlay-Ticket` carrying an `alerts`-scope ticket; missing, wrong
scope, expired, or bad signature is a 401 with no state change — no `finish()`,
no latch, no log write. The alerts page presents its ticket from its served set
and keeps it current through §4's push-refresh, so a live overlay keeps working
after its first ticket expires. The §5 text-dispatch gate delivers `tts-done`
only from `/ws/tts` and `overlay-hello` only from `/ws/alerts`, so a leaked
ticket of another scope cannot reach either consumer. FW-6's id matching and
latch clear are unchanged and remain the inner layer.

**Test evidence.** `tests/overlay-socket-auth.test.ts` —
"drops tts-done from a chat socket and delivers it from a tts socket", "drops
overlay-hello from a tts socket and delivers it from an alerts socket", "401s
the alerts done/log POSTs without a header and leaves state alone", "401s the
alerts connection POST without a header and logs nothing", "401s all four side
doors with wrong-scope, expired, and bad-signature tickets", "passes /log,
/connection, and shoutout DONE with a valid alerts header (as today)", "admits a
push-refreshed alerts ticket presented after the initial expiry". The 401 matrix
covers `/ws/alerts` (a ticketless alerts socket is refused before admission, so
the engine's socket-open path never runs). `tests/fw6-overlay-desktop.test.ts`
keeps the id-matching pins: "an empty or mismatched id leaves the line speaking
and the lock held", "leaves the current job alone for empty, wrong, and pending
ids, and finishes it for the real id", "clears on a matching overlay-hello after
a stale hash latched it".

**Disclosed gap.** Design §12 also asks for an *engine-level* test that a fake
alerts client cannot reach `begin()`/fulfilment. That is true by admission and
pinned there by the 401 matrix over `/ws/alerts`; there is no separate
engine-level counter test asserting `begin()` did not run. Named here rather
than claimed.

**Closing comment.**

> #629 is closed by the socket-auth wave. Item 2, the finding's core, shipped in
> SA-1 (PR #673): `/ws/alerts` requires an `alerts`-scope capability ticket
> before admission, so a fake alerts client cannot open the socket that calls
> `begin()` and fulfils a redemption. The correct-id replay residual of item 1 is
> closed at the side doors: `/overlay/alerts/done`, `/log`, `/connection`, and
> the shoutout DONE POST require an `X-Overlay-Ticket` header with an
> `alerts`-scope ticket (design §8), and a missing or invalid header is a 401
> with no state change. TTS done-signals are additionally gated to `/ws/tts` and
> `overlay-hello` to `/ws/alerts`, so a leaked ticket of another scope cannot
> reach either consumer. FW-6's desktop halves (PR #647) stay underneath: id
> matching on all three done legs and the latch clear on a matching hello. The
> overlay page holds its ticket from its served set and renews it on the live
> connection, so a long stream keeps working after the first ticket expires.
> Enforcement switched on in SA-3 (PR #681), staging flag removed in SA-4.
> Pinned by `tests/overlay-socket-auth.test.ts` ("401s all four side doors with
> wrong-scope, expired, and bad-signature tickets", "401s the alerts done/log
> POSTs without a header and leaves state alone", "drops tts-done from a chat
> socket and delivers it from a tts socket", "admits a push-refreshed alerts
> ticket presented after the initial expiry") and
> `tests/fw6-overlay-desktop.test.ts` for the id-matching pins. Design §§5, 8.
> Closeout evidence: `docs/socket-auth-closeout.md`.

---

## #630 — 40 idle sockets deny every overlay surface

**Annotation scope (FW-6 + design §7).** FW-6 shipped the liveness half:
protocol-level ping/pong reaping in the overlay server (opcode `0x9`, unref'd
interval, close cleanup frees a `MAX_CLIENTS` slot), with the honest residual
stated: a protocol-compliant auto-ponging client still holds its slot. What
stayed open was pool accounting by authenticated identity and per-scope limits.

**What shipped.** Ticket admission removes the unauthenticated half outright: no
ticket, no socket. Per-scope caps at upgrade, as named constants — chat 8,
alerts 6, tts 6, events 4, polls 4, layout 8 — summing to 36 under the unchanged
global 40, which leaves headroom for reload overlap and the pinned-scene
topology (SA-1, design §7). A cap refusal is a 503, and pages answer it with
socket-level backoff rather than a document reload (SA-3). FW-6's reaping stays
and is what frees slots of admitted-but-dead sockets; rotation (§2) is the other
reclaim path, dropping every client at once. An admitted socket is not
re-checked, so a leaked ticket's sockets hold their slot until they close, are
reaped, or rotation drops them — stated in §7 rather than implied.

**Test evidence.** `tests/overlay-socket-auth.test.ts` — "enforces the per-scope
cap and leaves other scopes open", "rejects a bad ticket with 401 even when the
global cap is full" (ticket is checked before the pool), "drops every client on
rotation and fires close listeners". `tests/overlay-document-auth.test.ts` —
"backs off on 503 without reloading, and reloads at most once per 10 s on 401".
`tests/fw6-overlay-desktop.test.ts` — "reaps non-ponging clients, frees the cap,
and lets a fresh client connect", "keeps a client that answers protocol pings".

**Closing comment.**

> #630 is closed by the socket-auth wave. The unauthenticated half is gone with
> ticket admission (SA-1, PR #673): no capability ticket, no socket, on every
> overlay path. The authenticated half is bounded by per-scope caps at upgrade —
> chat 8, alerts 6, tts 6, events 4, polls 4, layout 8, summing to 36 under the
> unchanged global 40 (design §7) — so one page family can no longer exhaust the
> pool for every other surface; a cap refusal is a 503 and pages back off at
> socket level instead of reloading (SA-3, PR #681). FW-6's protocol ping/pong
> reaping (PR #647) stays as the liveness layer and frees slots of admitted
> clients that stopped answering, and Rotate key drops every connected client at
> once. Honest residual, as designed: an admitted socket is not re-checked, so a
> leaked ticket's own sockets hold their slot until they close, are reaped, or
> rotation drops them. Pinned by `tests/overlay-socket-auth.test.ts` ("enforces
> the per-scope cap and leaves other scopes open", "rejects a bad ticket with 401
> even when the global cap is full"), `tests/overlay-document-auth.test.ts`
> ("backs off on 503 without reloading"), and
> `tests/fw6-overlay-desktop.test.ts` ("reaps non-ponging clients, frees the
> cap"). Closeout evidence: `docs/socket-auth-closeout.md`.

---

## Claims re-read — design §1

Every load-bearing claim in the §1 verification table, re-read at the SA-4 tip.

| §1 claim | State now |
|---|---|
| Hand-rolled WS; `acceptUpgrade` admits on Host/Origin with no credential; identity self-asserted from query params | **Changed** — the credential is a capability ticket verified in §5's pinned order, and `preset`/`editor`/`layoutId` come from verified claims only. The claim's description of the *old* code was accurate when written; it no longer describes the code. |
| Missing `Origin` passes (`loopback-guard.ts`) | **Holds** — unchanged, as §10 intends. Admission no longer rests on it. |
| 8 socket paths | **Holds** — still exactly the eight in `PATH_SCOPE`, each mapped to one scope. |
| Four side-door POSTs, and they are the only overlay-server POST routes | **Holds** — still four; all four now require the `x-overlay-ticket` header. |
| Alerts socket open calls the redeems engine's `begin()` | **Holds** — the call is unchanged; only an authenticated alerts client can reach it. |
| Widget traffic authenticated by claimed instance id only; quota keyed by the instance | **Changed** — authenticated by a ticket bound to `(inst, conn)` and verified against the host's held ticket before dispatch. The quota is still keyed by instance, which is now trustworthy because only the bound instance can produce frames. |
| Pages built by prefix-aware builders with `scToken*` substitutions; chat and alerts documents cached | **Holds, with the §4 correction confirmed** — the ticket set is a *new per-request* phase: a bare `__SC_TICKETS__` sentinel replaced with `replaceAll` on the final response string, including the composed `/overlay` response and the `alertsPage()` embedding path. The cached fragments are still served verbatim, with only the sentinel substituted. The build hash covers the sentinel template, so hello/reload is unaffected. |
| MCP store is the private-file/digest precedent; a per-install secret exists in `mcp.json` | **Holds** — and the overlay root is a separate secret (`overlay-auth.json`, 0600, recoverable), so rotating it cannot churn media/source ids (design §2). |
| The layout shell already binds widget iframes to instances browser-side | **Holds** — `event.source` matching is still the instance-id source of truth; §6 built the ticket beside it. |
| Built-in widgets never reach `WidgetHost` | **Holds** — `locate()` still requires a `packageId`, so built-ins ride the page ticket by construction. |
| Client socket construction lives in exactly five places | **Holds** — `chat.ts`, `alerts.ts`, `tts.ts`, `poll.ts`, `layout.ts`; all five read their page ticket set and compose `?ticket=` through the URL API, and `poll.ts`/`layout.ts` gained the failure handling they lacked. |
| No first-party client connects to `/ws/events` | **Holds** — still true, and now enforced: the path has a scope, and no page mints it. |
| The desk preview URL is composed in the renderer | **Changed** — keyed URLs are composed on demand from main and held as transient renderer state; the inventoried string surgery (`overlayLinks` regex, the speech-URL replace, the preview's `?editor=1` concat) is replaced with URL-API composition, and snapshots stay unkeyed. |

## Claims re-read — design §12

| §12 probe line | State now |
|---|---|
| No ticket → 401 on every socket path; wrong scope; expired; tampered payload/signature; identical empty bodies; claims beat contradicting query params | **Holds** — "returns an identical empty 401 for every failed-ticket shape on every socket path" (8 paths × 5 shapes, one body). |
| Cross-scope text: `tts-done` from chat dropped, `overlay-hello` from tts dropped, each from its own scope works | **Holds** — two tests in `overlay-socket-auth`. |
| Side doors: no header → 401 and no state change; with the alerts ticket, as today, including after the initial ticket's expiry | **Holds** — plus SA-1F's wrong-scope × expired × bad-signature matrix, which the SA-1 line did not require. |
| Push-refresh: a live socket receives `ticket-refresh` before expiry, and a reconnect with the refreshed ticket is admitted after the original expiry | **Holds** — two tests, including SA-1's send-back that fixed refresh firing once per connection. |
| Fake alerts client without a ticket cannot open a socket, so `begin()`/fulfilment is unreachable | **Holds by admission** (the 401 matrix over `/ws/alerts`); no separate engine-level counter test — disclosed above under #629. |
| Widget binding matrix (first ready loads, wrong-instance stamp dropped, no ticket dropped, other `conn` dropped, genuine frame dispatched, refresh-ready mints without a duplicate load, sibling quota burn impossible) | **Holds** — each line names a test in `overlay-widget-binding`. |
| Rotation: old key 401, old tickets 401 at upgrade, live clients dropped, new key 200 and sockets open, restart-after-rotate sees the new root | **Holds** — the SA-1 rotation test plus SA-3's end-to-end keyed-flow rotation test. |
| Pool: per-scope cap → 503 while other scopes admit; a 503'd client backs off without a document reload | **Holds** — the per-scope test, and SA-3's `socketFailureAction` pin (503 → backoff, 401 → reload at most once per 10 s). |
| Doc tickets: chat-audience doc at `/overlay` → 401; combined-audience doc at the chat sub-document → 401; contradicting identity params → 401; the chat iframe's doc ticket carries the layout-derived preset | **Holds** — `overlay-document-auth`'s authentication and route tests. |
| Canary: no key/ticket string in `Logger.lines` or the log file, through extra/message/error paths | **Holds** — SA-1's in-memory pin plus SA-1F's real-log-file canary. |
| Stale page: old build hash + valid ticket still gets the hello/reload treatment | **Holds** — `tests/overlay-handshake.test.ts` and the layout-shell pins are untouched. |
| §13's staging flag: off at SA-1/SA-2, on at SA-3's final commit, removed at SA-4 | **Done** — the flag and every branch on it are gone; `grep -rn SOCKET_AUTH_ENFORCED src/ tests/` returns nothing. Enforcement is now the only behaviour for a wired server. |

## Residuals carried forward (not defects, by design)

- The root secret is visible wherever the pasted URL is: OBS source properties,
  exported scene collections, screenshots. Per-install, one-click rotation, short
  ticket TTLs. Design §11.
- A leaked root admits fully until rotated. A leaked socket ticket admits one
  scope, and §5's dispatch gate keeps its text powers inside that scope.
- `/ws/events` is reserved and minted into no page: a custom source there is
  refused in this release. Stated in the release notes as the one break.
- A protocol-compliant auto-ponging client still holds a pool slot; only the
  per-scope caps and rotation bound it. Design §7's honest note.
- The layout shell is trusted code. The binding proves *which instance on which
  connection*, not that the shell itself is benign. Design §6.
