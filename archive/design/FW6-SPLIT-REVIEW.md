# FW-6 split review — #627–#630 desktop halves vs SA wave

Read-only review at main tip `b8a6d36` (checkout verified with
`git rev-parse --short HEAD`). No code was changed for this memo; no
tests were run. Line numbers are against that tip.

## Verdict summary

| Issue | FW-6 desktop half | Page-send unchanged? |
|---|---|---|
| #627 data half | Build: redact snapshot + live chat, path-scope live chat | **Yes** — outbound-only change; no in-repo page consumes `snapshot`/`chat` frames |
| #628 widget identity | No build — wholly SA wave | N/A (any real fix changes what the layout page must send) |
| #629 (1) done-signals | Mostly already built; one production change (TTS empty id) | **Yes** — all three pages already send the active id |
| #629 (2) fake alerts socket → fulfil | No build — wholly SA wave | N/A |
| #629 (3) stale latch | Build: clear on valid hello | **Yes** — alerts page already sends a matching `overlay-hello` |
| #630 liveness | Build: protocol ping/pong reaping in `OverlayServer` | **Yes** — protocol ping is answered by the browser WebSocket stack, no page JS involved. Caveat: this server is hand-rolled, not the `ws` library (see #630) |

No desktop half below is flagged HOLD. Two corrections to the split
as handed over, both in the builder's favour: the alerts and
shoutout done-signal legs already enforce id-matching in current
code (pin them with tests, do not re-implement), and the #630
server does not use the `ws` library at all.

---

## #627 — socket chat data is raw and broadcast everywhere

### Desktop-half fix (build)

Two outbound-only changes. Nothing about who may connect changes
(`src/main/loopback-guard.ts:12-14` still allows a missing `Origin`;
that is SA's problem).

**1. Snapshot frame — redact each row, preserve order and cap.**
`OverlayServer.acceptUpgrade`, the `else` branch at
`src/main/server.ts:373-376`, currently sends raw `ChatMessage`
objects (last 200, chronological):

```ts
client.send(JSON.stringify({ type: "snapshot", messages: this.recent().filter((m) => !m.deskOnly && !m.deleted).slice(-200) }));
```

Change to map the same filtered, sliced list through
`redactChatLine` (already imported sibling `redactChat` is at
`server.ts:7`; add `redactChatLine` to that import from
`src/shared/mcp-tools.ts:1079-1089`) and drop nulls. The wire shape
becomes `{id, platform, displayName, text, timestamp}` per row —
the same shape `GET /api/chat/recent` serves at `server.ts:215`,
with `text` sourced from `plainText` (`mcp-tools.ts:1086`).
`ChatMessage` fields dropped are exactly the sensitive/rich ones
at `src/shared/types.ts:86-119`: `authorId`, `username`, `channel`,
`color`, `badges`, `segments`, `kind`, `noticeId`, `replyLogin`.

Builder warning: do **not** call `redactChat()` here.
`redactChat` (`mcp-tools.ts:1040-1047`) reverses the list and caps
it at `MCP_RECENT_CAP = 50` (`src/shared/mcp.ts:216`). The snapshot
contract today is chronological, last 200; keep
`filter(!deskOnly && !deleted).slice(-200)` and redact per line.
`redactChatLine` independently returns null for `deskOnly`/`deleted`
rows (`mcp-tools.ts:1081`), so the belt-and-braces filter is harmless
to keep.

**2. Live chat — redact and path-scope the broadcast.**
`RuntimeCore` bus handlers at `src/main/runtime-core.ts:422-438`.
Line 425 currently:

```ts
if (!message.deskOnly) this.server.broadcast({ type: "chat", message });
```

Change to broadcast `{ type: "chat", message: redactChatLine(message) }`
(skipping when the redactor returns null — covers `deskOnly` and
`deleted`), scoped to the chat socket paths only, instead of
every client. `OverlayServer.broadcast` (`server.ts:154-160`)
matches a single `onlyPath` against `client.path` (set from the URL
pathname at `server.ts:329`), and there are **two** chat aliases
that receive the snapshot: `/ws` and `/ws/chat`
(`server.ts:285-286`, `373-375`). Scoping to only one silently
drops live chat for the other alias, so the builder must either
broadcast once per alias or extend `broadcast` to accept a path
list — and verify no other caller depends on single-path semantics
before changing the shared helper.

Do not touch line 424 (`this.emit({ type: "chat", message })`):
that is the desk/renderer path and the renderer legitimately
consumes the full `ChatMessage` (`src/renderer/App.tsx:166-187`
handles the `chat-*` desk events). Redaction applies only to the
socket broadcast on line 425. Likewise do not change the `recent()`
source feeding `server.ts:375` — only the snapshot serialization.

### What stays for the SA wave

- Who may open a socket at all: missing-`Origin` allowance
  (`loopback-guard.ts:12-14`), Host/Origin-only upgrade checks
  (`server.ts:271-277`). After FW-6 a no-Origin local process can
  still open `/ws` — it just gets redacted chat instead of raw chat.
- Any authentication of the `/ws`/`/ws/chat` consumer itself.

### Contract verdict: page-send unchanged — YES

The fix is entirely server-outbound; it asks no page to send
anything different. Evidence that no genuine page depends on the
raw shape:

- The OBS chat page (`src/overlay/chat.ts`) connects to
  `/ws/overlay-chat` (`chat.ts:203`) and renders only `chat-frame`
  payloads projected server-side (`chat.ts:221`), via
  `projectChatOverlay` at `src/main/stages/chat.ts:1645-1652` —
  never `snapshot` or `type: "chat"` frames.
- No file under `src/overlay/` handles a `snapshot` message or a
  `type === "chat"` frame (grep finds only `chat-frame` at
  `chat.ts:221`). There is no in-repo page consumer of the `/ws`
  snapshot/live-chat frames at all; the only consumers are tests
  (see Cross-cutting risks).

Receive-side break is intentional and should be called out in the
PR/release notes: external `/ws` consumers lose `plainText`,
`segments`, `badges`, `authorId`, `username`.

---

## #628 — widget identity is self-asserted

### Desktop-half fix

**None. Confirmed wholly SA wave.** There is no identity-free
slice of this finding to build:

- Claimed identity enters at upgrade: `preset`, `editor`,
  `layoutId` from query params (`server.ts:328-333`), carried on
  `SocketOpenInfo` (`server.ts:341-347`) and used for trust-bearing
  decisions such as layout audience gating in `sendLayout`
  (`server.ts:162-173`, `editor` = desk preview vs stream).
- Inbound widget messages are authenticated by nothing but the
  claimed instance id: `WidgetHost.handleText`
  (`src/main/widget-host.ts:118-137`) parses
  `{type: "widget-up", id, message}` and `locate()` (`:377-411`)
  only verifies that the claimed instance exists in a layout
  resolvable from the client's claimed `layoutId`/`editor`.
- Consequences all flow from that claim: `store-get` disclosure
  (`:259-262`), `store-set` persist + broadcast to every session of
  the instance (`:264-277`), and the rate limiter keyed by the
  claimed instance (`allow()`, `:465-475`) — so one claimant can
  exhaust the instance quota for the genuine widget.
- Document/asset serving by instance id in the path
  (`serve()`, `:207-222`) is likewise unauthenticated beyond
  loopback.

Any FW-6 mitigation (bind instance to first claimant, reject
second claimants, require a token field in `widget-up`) either
still trusts the first self-assertion or changes what the genuine
layout page sends — the page forwards widget postMessages verbatim
as `{type: "widget-up", id, message}` at
`src/overlay/layout.ts:742`, so a ticket would have to be minted
into the page/layout socket flow. That is the SA hard break, by
design. **Do not let the FW-6 builder "harden" `widget-host.ts`
auth.**

### What stays for the SA wave

Everything in the finding: socket identity, instance claiming,
store read/write authorization, per-instance quota keying.

### Contract verdict

N/A — no desktop-half fix is proposed, so there is no page-send
contract to preserve in this batch.

---

## #629 — done-signals and the stale-overlay latch

### Item 1, alerts leg — already enforced; pin it, don't rebuild it

Current code already refuses empty/mismatched ids:

- The route parses `{id}` (`src/main/redeems/engine.ts:119-132`;
  malformed/non-string becomes `""`) and calls `finish(id)`.
- `finish()` returns unless `queue.current?.id === id`
  (`engine.ts:567-568`); `AlertQueue.complete()` re-checks the same
  condition (`src/main/redeems/queue.ts:40-45`).

So "empty/mismatched id must not finish an alert job" is already
the shipped behaviour. The FW-6 work here is a regression pin, not
a production change: POST `/overlay/alerts/done` with `{}`, a wrong
id, and (if testable) a pending-but-not-current job id must leave
`queue.current` untouched; the correct id finishing the job is
existing behaviour worth pinning too. Builder must not touch the
desk-side `skip()`/`clearQueue()` paths (`engine.ts:413-423`) —
those bypass `finish()` deliberately and are desk authority, not
page signals.

**Contract verdict: YES.** The genuine alerts page already sends
the id: `play()` stores `jobId = job.id` from the `alert-play`
frame (`src/overlay/alerts.ts:217-218`; server sends `job.id` at
`engine.ts:790`), and `finish()` posts
`JSON.stringify({ id })` — and posts nothing at all when the id is
empty (`alerts.ts:164-172`).

Residual (SA): anyone who can open `/ws/alerts` can read the
broadcast job id and POST it immediately, finishing a job before
it plays. Id-matching was never authentication; that replay is
item 2's identity problem.

### Item 1, shoutout-clip leg — already enforced; pin it

Current code already keys completion on the exact media id:

- `POST /overlay/shoutout-clip/done` forwards only a string `id`
  to `noteDone()` (`src/main/shoutout-clips.ts:119-125`).
- `noteDone()` is a map lookup (`:439-441`) over waiters keyed by
  the per-play `mediaId` in `waitDone()` (`:424-437`); empty or
  mismatched ids resolve nothing, so the speech presentation lock
  (`releaseSpeechHold()`, `:360-365`, called from `playOne`'s
  `finally` at `:337-340`) is not released early by a blind DONE.

FW-6 work: regression pin only (wrong/empty id leaves the clip
waiter pending and the lock held). No production change.

**Contract verdict: YES.** The shoutout page already sends the
media id: `postDone()` validates `/^[a-f0-9]{32}$/` and posts
`{ id }` (`src/overlay/shoutout.ts:330-336`), with the id taken
from the `shoutout-play` message (`shoutout.ts:383`, broadcast at
`shoutout-clips.ts:311-313`; server mints it as 32 hex chars at
`shoutout-clips.ts:305`).

Residual (SA): same replay shape as alerts — the media id is
broadcast to any `/ws/alerts` client, so a correct-id DONE can
still cut a clip short. Identity, not id shape, is the fix.

### Item 1, TTS leg — the one production change

This leg is genuinely open. `BuiltinSpeech.done()`
(`src/main/tts/builtin.ts:269-273`):

```ts
done(id: string): void {
  const current = this.queue.speaking();
  if (!current || (id && current.id !== id)) return;
  this.release(current, true);
}
```

A non-empty mismatched id is already refused, but the `(id && …)`
clause means an **empty id releases whatever line is speaking**,
including its speech lock (`release()` → `releaseSpeechLock()`,
`:323-334`, `:363-367`). The socket entry point coerces a missing/
non-string id to `""` (`src/main/stages/chat.ts:372`), so today
`{"type":"tts-done"}` with no id is a valid blind release.

Fix at this choke point — change the guard to
`if (!current || current.id !== id) return;` — not at the parser.
Reasons: (a) the internal failsafe timer already calls
`this.done(line.id)` with the real id (`builtin.ts:591`), so
timeout release is unaffected; (b) `skip()`/`clear()` bypass
`done()` entirely (`builtin.ts:194-221`) and keep working;
(c) fixing only the parser would leave the empty-id semantics in
the class for every other caller.

**Contract verdict: YES.** The genuine speech page already sends
the line id: `tts.ts:374` sends
`JSON.stringify({ type: "tts-done", id: message.id || "" })` where
`message` is the `tts-show` frame carrying `id: line.id`
(`builtin.ts:579-589`); queue ids are always non-empty
(`tts-${seq}` / `ask-${seq}`, `src/main/tts/builtin-queue.ts:110,134`).
This is the only `tts-done` sender in `src/overlay/` (single grep
hit). Edge case: if a `tts-show` ever arrived without an id, the
page would still send `""` and the line would now stall until the
`maxPlaySec` failsafe fires — acceptable, and it cannot happen
with the current server frame.

Residual (SA): `tts-show` broadcasts the line id to `/ws/tts`
clients, so a read-and-replay `tts-done` with the correct id can
still cut a line short. Empty-id closure is the whole FW-6 scope
here.

### Item 2 — fake alerts socket begins playback and fulfils redemptions

**No build; wholly SA wave. Confirmed.** The socket-open handler
begins playback on any new `/ws/alerts` connection
(`engine.ts:138-145`), and `begin()` immediately fulfils the
redemption for owned jobs (`engine.ts:557-560`, Helix call at
`:604-612`). Splash-triggering on an unauthenticated connection is
the identity problem itself; there is no id-shape or ordering
tweak in FW-6 scope that fixes it without changing genuine
playback semantics (e.g. deferring fulfilment to the done signal
would change Twitch-side timing for genuine overlays). Leave
`begin()` and its callers (`enqueue` at `:553`, `finish` at
`:573`) alone in this batch.

### Item 3 — stale-overlay latch never clears

**Desktop fix (build):** in the `overlay-hello` text handler
(`engine.ts:146-159`), the matching-hash branch currently does
nothing. Add the `else` — when
`message.overlayHash === this.overlay.hash`, set
`this.staleOverlay = false` — before the existing `publish()` at
`:158`, so the next snapshot (`engine.ts:215`) carries `false`.
The two setters stay: `/overlay/alerts/log` (`:109-118`, any body
latches — genuine sender is `reportMissingBox`,
`src/overlay/alerts.ts:196-207`) and mismatched hello (`:155`).
Note a valid hello can still be forged by anyone who read the
hash out of a `hello` frame (`engine.ts:140`); clearing the latch
is advisory-desk-banner state, and sender identity remains SA's.

**Contract verdict: YES.** The alerts page already sends a valid
hello in the normal flow: on receiving the server `hello` frame
with a matching hash it replies
`{type: "overlay-hello", version, overlayHash: OVERLAY_HASH}`
(`alerts.ts:579-585`); it hard-reloads only on mismatch
(`:580-583`), after which the reloaded page sends the now-valid
hash. No new page send is required — the fix consumes a message
the page already sends today, which the server currently ignores
in the matching case.

### What stays for the SA wave

- Item 2 in full (socket-open playback/fulfilment authorization).
- Correct-id replay of all three done-signals (ids are broadcast
  to unauthenticated sockets by design today).
- Authenticating `overlay-hello` and `/overlay/alerts/log`
  senders.

---

## #630 — 40 idle sockets deny every overlay surface

### Desktop-half fix (build): protocol-level ping/pong reaping

Ground truth differs from the brief's assumption: **this server
does not use the `ws` library.** There is no `ws` dependency in
`package.json` and no `from "ws"` import in `src/`; the overlay
server is a hand-rolled implementation (`WsClient`,
`src/main/server.ts:387-531`). That is fine for the fix — the
protocol machinery already exists:

- Inbound protocol ping (opcode `0x9`) is answered with pong
  (`0xa`) at `server.ts:507-510`.
- Inbound pong is currently ignored (`server.ts:511`).

Builder changes, all inside `src/main/server.ts`:

1. Add a per-client `ping()` on `WsClient` that writes an opcode
   `0x9` frame via the existing `encodeFrame` (`server.ts:533-550`)
   — **not** `client.send()` (`:404-417`), which always encodes a
   text (`0x1`) frame. Respect `closed`/destroyed and the
   `writableLength` guard like `send()` does.
2. Track one outstanding ping per client (e.g. `awaitingPong`
   flag, or `lastPongAt`); the opcode `0xa` branch in `frame()`
   (`:511`) clears it instead of bare `return`.
3. Run an interval from `OverlayServer` (created in `start()`,
   cleared in `stop()` at `:140-152`, `unref()`'d so it never pins
   the process): on each tick, terminate clients whose ping from
   the previous tick is still unanswered; ping the rest. Terminate
   via `client.close()` (`:419-428`) so the socket `close` cleanup
   (`:348-358`) deletes the client, fails `MAX_CLIENTS` pressure
   (`:278-282`), and notifies close listeners (widget-session
   drop etc.).
4. Choose tick/grace constants in the tens-of-seconds range near
   the other caps at `server.ts:14-18`. Do not reuse the
   application-level ping machinery — **leave the existing
   `alert-ping`/`tts-ping` answering (`server.ts:317-325`)
   untouched**: protocol frames are invisible to page JS, and the
   pages' own watchdogs depend on app `alert-pong`/`tts-pong`
   replies to refresh `lastRx` (`src/overlay/alerts.ts:577,649-652`;
   `src/overlay/tts.ts` likewise, 5 s ping / 12 s silence policy at
   `alert-socket.ts:2-4` / `tts-socket.ts:2-4`).

Honest residual: protocol ping reaps holders that don't pong —
raw sockets and dead-but-open TCP. A spec-compliant `ws` client
auto-pongs at the protocol layer and would still hold its slot
indefinitely while sending nothing. So FW-6 delivers reaping of
non-responsive holders; it does **not** by itself make "40
held-idle sockets" impossible against a library client.
Per-identity/per-path caps remain SA. The issue should stay open
for that remainder — do not let the FW-6 PR claim #630 closed
against a protocol-compliant holder.

### What stays for the SA wave

Per-identity and per-path connection limits, and any accounting
of the global 40-slot cap (`server.ts:14`) by authenticated
identity.

### Contract verdict: page-send unchanged — YES

A protocol-level ping is answered by the browser/OBS Chromium
WebSocket stack automatically; no page JavaScript sees it and no
page must send anything new (RFC 6455 §5.5 behaviour, already
relied on in reverse at `server.ts:507-510`). The builder must use
opcode `0x9` frames — an application JSON ping (the
`{type:"alert-ping"}` shape) would make pages answer it in JS and
would violate the constraint; that shape must not be introduced
for liveness.

---

## Cross-cutting risks for the builder

**Shared helpers are load-bearing — change call sites, not
semantics.**

- `OverlayServer.broadcast(event, onlyPath?)` (`server.ts:154-160`)
  is called from many places, most already path-scoped
  (`"/ws/alerts"`, `"/ws/tts"`, `"/ws/events"`, `"/ws/polls"` —
  grep `.broadcast(` in `src/main/`). The chat handlers in
  `runtime-core.ts:425,429,433` are the outliers passing no path.
  Extending `broadcast` to accept multiple paths (for the
  `/ws` + `/ws/chat` alias pair) must keep every existing
  single-path and no-path call behaving identically.
- `redactChat` vs `redactChatLine` (`mcp-tools.ts:1040-1047` vs
  `:1079-1089`): the plural helper reverses and caps at 50. Use
  the singular per-row helper for both snapshot (preserve
  chronological last-200) and live frames.
- `BuiltinSpeech.done()` is the single choke point for speech
  completion signalled from outside; internal release paths
  (`skip`, `clear`, `release`, expiry/suppress, the `maxPlaySec`
  timer at `builtin.ts:591`) bypass it and must keep working
  after the empty-id guard tightens.
- The stale-latch clear must be set before `publish()` in the
  same handler (`engine.ts:158`) or the desk snapshot keeps
  showing the latched banner (`RedeemsView.tsx:82-86`).
- Server timer lifecycle: `start()`/`stop()` are exercised
  repeatedly in tests (`tests/overlay-server.test.ts:140-162`);
  the liveness interval must be created once per `start()`,
  cleared in `stop()`, and `unref()`'d, or restarts leak timers
  and test processes hang.

**Tests that pin current behaviour — update intentionally, don't
soften fixes to fit them.**

- `tests/mcp-chat-recent-route.test.ts:304-326` asserts the
  snapshot frame carries raw `plainText`. Update to the redacted
  shape (`text`, no `authorId`/`username` anywhere in the frame
  text, mirroring the route assertions at `:151-159`).
  `tests/mcp-fuzz.test.ts:1134-1145` checks the same snapshot
  surface by id only — it should keep passing if chronological
  order is preserved in the snapshot fix.
- `speech.done("")` is called directly at ~23 sites in
  `tests/tts-speak.test.ts` (e.g. `:163,168,247,384,559,711,749`)
  and 4 sites in `tests/ask-speech.test.ts` (`:119,150,185,199`).
  Tightening `done()` breaks all of them by design; the builder
  updates the harnesses to pass the speaking line's real id
  (capture it from the `tts-show` broadcast, pattern already at
  `tts-speak.test.ts:184-201`, or via
  `speech.queue.speaking()?.id`) and adds the new pin: empty and
  mismatched ids leave the line speaking and the lock held.
  Do not add a test-only empty-id backdoor to production code.
- `tests/helpers/raw-ws.ts` (`RawWs`) never auto-pongs protocol
  pings. With a tens-of-seconds tick, existing `RawWs` tests
  (`tests/server.test.ts`, `tests/overlay-server.test.ts`) hold
  sockets far shorter than the grace period and are unaffected;
  the new liveness test should use `RawWs` deliberately: a
  non-ponging raw client is reaped (opcode `0x8`/socket close,
  `clientCount` drops, a fresh connect then succeeds instead of
  503), and a `RawWs` that replies `0xa` via `clientFrame`
  survives. Clients on the global `WebSocket` (e.g.
  `tests/server.test.ts:42`) auto-pong and are unaffected.
- No existing test pins the `MAX_CLIENTS` 503 path or the
  alerts/shoutout done-mismatch behaviour (grep finds neither);
  the builder adds pins for: alerts `done` with empty/wrong id
  (queue head unchanged), shoutout `done` with wrong id (waiter
  unresolved), valid `overlay-hello` clearing `staleOverlay` in
  the redeem snapshot.
- Docs that describe the old snapshot shape:
  `docs/design/overlay-layout-editor.md:53` lists `/ws` snapshot
  as "recent messages" — one line to refresh if the builder is
  already touching docs; not a gate.

**Ordering vs the SA wave.** FW-6 must not mint tickets, add query
params, or key anything on socket identity. In particular, new
FW-6 tests should assert only the scoped properties (empty/
mismatched id is a no-op; valid hello clears a latch; non-ponging
clients are reaped) and must not enshrine "knowing the id/hash =
authorized" as a contract — SA will break exactly that assumption
with capability tickets. Conversely, SA inherits FW-6's shapes:
redacted chat on `/ws`, protocol ping from the server, and
`overlay-hello` clearing. Coordinate the hard-break notes so SA
doesn't re-litigate them.

## Mis-split judgements

1. **#629 alerts + shoutout legs are already built.** The input
   split lists them as desktop-half build items; at `b8a6d36` both
   already enforce active-id matching (`engine.ts:567-568` +
   `queue.ts:41-42`; `shoutout-clips.ts:439-441`). FW-6 production
   diff for item 1 is the TTS guard only, plus pins. Flagging so
   the builder doesn't churn the queue guards or claim new work.
2. **#628 and #629 item 2 are wholly SA — confirmed, no FW-6
   slice.** Both are "who may connect / claim identity" in pure
   form; any partial mitigation would either trust the first
   self-assertion or change page sends.
3. **#630's liveness half is real but partial by construction.**
   Protocol ping reaps non-ponging holders; a compliant client
   library auto-pongs and still pins slots. The split is acceptable
   only if #630 stays open for SA's per-identity limits — the
   FW-6 PR description should say so explicitly.
4. **Possible missed desktop half in #627: `chat-delete` and
   `chat-clear`.** The same unfiltered broadcast carries them at
   `runtime-core.ts:429,433`; `chat-clear` includes the login
   `username`, which is *outside* the redacted shape the finding
   mandates. Restricting both frames to the chat paths is the same
   one-line pattern as live chat, no page consumes them over
   sockets (`src/overlay/` has no handler; the renderer uses the
   separate `emit` path), and leaving them broadcast-all would
   keep leaking logins to `/ws/polls`-class sockets after the
   headline fix. Recommended: include the path restriction in
   FW-6 (payload scrubbing of `username` is not possible from the
   handler signature `(platform, username)` — path scoping is the
   desktop half; full treatment is SA's). If the coordinator
   prefers exact input scope, defer explicitly rather than
   silently. Note `onReplace` (`runtime-core.ts:435-437`) already
   never touches sockets — the precedent for withholding
   chat-adjacent frames from the broadcast exists in the same
   handler block.
5. **Not mis-split, worth stating:** the loopback-guard
   missing-`Origin` allowance (`loopback-guard.ts:12-14`) looks
   like a one-line desktop fix but is explicitly "who may
   connect" — SA. FW-6 should not tighten it (non-browser genuine
   consumers and the desk preview flows are built around current
   behaviour), and the redaction/path-scoping fixes above are
   valuable precisely because they hold regardless of who
   connects.
