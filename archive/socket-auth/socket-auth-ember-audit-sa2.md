# SA-2 Ember audit — widget instance binding + SA-1F closure check

**Scope:** Job 1 — SA-1F (PR #675; commits 37b5100, 1385d72, fb0d5bf, b5cb080
on d5d1399, merge ea39c58) against the six required items in
`docs/design/socket-auth-ember-audit-sa1.md` (§4, items 1–6), plus the
send-back's `writeAtomically` fix. Job 2 — the SA-2 diff `ea39c58..HEAD`
(branch `sa/2-widget-binding`, HEAD ddd5719): `src/main/widget-host.ts`,
`src/main/server.ts` (`onLayoutSent`, `overlayAuth`), `src/main/stages/chat.ts`
(wiring), `src/main/overlay-tickets.ts` (`mintWidgetTicket`),
`src/main/redeems/combined-overlay.ts` (`scTokenEnforce`),
`src/overlay/layout.ts`, `src/shared/widget-ticket-shell.ts`,
`tests/overlay-widget-binding.test.ts`. Design of record:
`docs/design/socket-auth.md` (§§4, 6, 8, 12, 13). The builder's five claims in
`RUN-REPORT-SA-2.md` were treated as claims, not facts (§2 below checks each).
Read-only audit per brief: this file is the only write; no code edited, no
commit (the `collab/WIP.md` claim step is overridden by the brief's
"only write" rule, as in the SA-1 audit; the area is already claimed there by
the SA-2 builder).

**Verification run (this checkout, HEAD):**
`npm test -- tests/overlay-widget-binding.test.ts` → 13/13 passed.
`npm test -- tests/overlay-socket-auth.test.ts tests/durable-write.test.ts tests/redact-text.test.ts`
→ 52/52 passed. `tests/overlay-layout-shell.test.ts` + `tests/overlay-widgets.test.ts`
→ 16/16 passed. The three brief mutations (§4) were executed against a
throwaway copy of the tree outside the checkout (removed afterwards; checkout
code untouched), each result cited where used.

**Severity key (per brief):** Blocker = SA-3 must not build on the binding
until fixed. Major = must-fix before SA-3 flips the staging flag.
Minor/Nit = bounded correctness/hardening items.

**Overall verdict (up front): PASS WITH FIXES.** No Blockers — the host-side
binding is sound and fail-closed, and the shell custody shape is correct.
Five Majors (F1–F5, §3) must land before SA-3 flips `SOCKET_AUTH_ENFORCED`;
the exact list is in §5. **Job 1 closure: ALL SIX SA-1 ITEMS CLOSED, and the
send-back durable-write fix is verified on its own merits (§1).**

---

## 1. Job 1 — SA-1F closure table

| SA-1 required item | Verdict | Evidence |
|---|---|---|
| 1. Rotation write-queue poisoning + concurrent rotate + failed initial persist (`overlay-auth.ts`) | **CLOSED** | `enqueue` chains `then(run, run)` and advances `this.writing` to a rejection-swallowing promise, so one failed unit rejects only its caller (`overlay-auth.ts:126-130`). `rotate()` is one queued unit (persist-then-swap inside the unit, `:107-119`), so concurrent rotates serialize; if the current root was never persisted it is written first ("retried on the next rotation", `:109-112`); a failed initial persist warns secret-free via the injected log (`:58-63`, wired `runtime-core.ts:238`). Tests: fail-then-succeed with in-memory unchanged (`tests/overlay-socket-auth.test.ts:424`), failed-initial-persist recovery + secret-free warning (`:445`), concurrent rotates last-writer-wins (`:462`). Residual (not reopening): if the initial persist fails and no rotation ever happens, the store runs on the unsaved secret until restart — surfaced by the warning, retried at rotation, which is what F8 asked ("surface or retry"). |
| 2. Unknown-claim rejection | **CLOSED** | `validateClaims` rejects any key outside the allowlist before other checks (`overlay-tickets.ts:205-207`; allowlist `:86` = `v, scp, exp, preset, layout, ed, aud, inst, conn`). Test case "extra unknown claim" (`overlay-socket-auth.test.ts:524` matrix). |
| 3. Canonical ticket encoding + length cap | **CLOSED** | Token cap 1024 refused before any HMAC work (`overlay-tickets.ts:161`), payload alphabet and 43-char signature shape enforced pre-HMAC (`:170-171`). Tests: padded/whitespace/standard-alphabet signatures 401 (`:480`), >1024-char well-shaped token 401 (`:512`). (Payload-side padding is covered by the same `PAYLOAD_SHAPE` gate but has no dedicated test case; nit-level.) |
| 4. Prose log scrubbing at the two server catches | **CLOSED** | Both catches now log `redactProse(err.message)` (`server.ts:379` request, `:414` upgrade). `redactProse` (`redact.ts:107-109`) layers a bare-ticket pattern (`v1.…` with 43-char sig, `:97`) and an overlay-param pattern (`ticket=`/`key=`/`doc=`, `:99`) over `redactUrl`. Tests: four prose cases (`tests/redact-text.test.ts`, "redactProse" describe) and the planted-prose-error canary through the actual catch (`overlay-socket-auth.test.ts:673`). Residual nit: a bare `key=<43-char root>` in prose *without* a preceding `?`/`&` is not matched by `OVERLAY_PARAM`; no code path interpolates a credential that way, and every realistic shape (URL-embedded, bare `v1.` ticket) is covered. |
| 5. Side-door + claim-validation test matrix | **CLOSED** | Claims: 11 validly-signed malformed shapes at upgrade (`ed:2`, `ed:"1"`, 129-char `preset`/`layout`, unknown `scp`, `v:2`, string `exp`, `1e999` exp, missing `exp`, non-object payload, extra claim) all 401 (`:524`). Side doors: wrong-scope/expired/bad-signature ticket × all four routes → 401 with `{error:"Unauthorized"}` body, queue head/latch/log-line-count unchanged (`:551`); valid header passes `/log`, `/connection`, shoutout DONE with today's effects (`:598`); push-refreshed ticket admitted to a side door after the initial ticket's expiry (`:637`). (129-char `aud`/`inst`/`conn` are not separately cased; one `validString` loop gates all five string claims, `overlay-tickets.ts:218-222`.) |
| 6. Canary / rotation / push-refresh pins | **CLOSED** | Canary searches an actually-minted ticket *and* the root secret in `Logger.lines` and the real log file, exercised through success, failure, and a planted prose error through the server catch (`:673`, with `log.flush()` + `flushDurableWrites()`). Rotation: old-root ticket 401 and new-root ticket admitted at upgrade after rotate (`:703`). Push-refresh: frame `scope` field and `preset`/`layout`/`ed` preservation verified on the refreshed ticket (`:717`). |
| Send-back extra: `writeAtomically` per-write unique tmp + concurrency regression test (`tests/durable-write.test.ts`) | **VERIFIED** | `uniqueTmpName` = pid + monotonic counter + 6 random bytes per write (`durable-write.ts:192-206`), used at `:211`; `.tmp` suffix and target directory unchanged. The test genuinely interleaves: the virtual disk's first `chmod` parks writer A *after* write/sync/close (`tests/durable-write.test.ts:353-358`), the test awaits `pauseA` before starting writer B (`:386`), B runs to completion (rename removes B's temp, `:388`), then A resumes (`:389-390`). Deterministic — no sleeps, no racing. It would catch a return to a shared tmp name: B's `open("w")` would truncate the shared temp, B's rename would delete it, and A's resumed `chmod` would throw ENOENT (`:359-363`), rejecting `await a` (`:390`) before the payload assertion (`:394`). The second synchronous shared-tmp writer (`character-voices.ts:908`) is not a counterexample: it is fully synchronous, so it cannot interleave within a process, and its name carries the pid. |

SA-1's non-blocking should-fixes also landed (`signingKey()` copies,
`overlay-auth.ts:73-77`; claims-path `layout` trimmed, `server.ts:523`;
whitelist derived from `PATH_SCOPE`, `server.ts:449-454`), and the
failed-ticket logging question was decided explicitly by amending design §5
(b5cb080; `socket-auth.md:230-233` — silence by design, Logger has no debug
level). **Closure verdict: all six items CLOSED.**

---

## 2. Per-area results (Job 2)

### 2.1 Binding soundness

**The core gate is correctly placed and fail-closed.** `handleText` is the
only path to `dispatch`/`locate` for package frames (grep: one caller,
`stages/chat.ts:378`). `verifyStamp` runs before `parseWidgetCommand`,
`locate`, and the quota `allow()` (`widget-host.ts:224-229`), so a rejected
frame cannot burn quota, reach the store, or produce side effects (§12's
"sibling quota burn impossible" holds by construction).

`verifyStamp` (`widget-host.ts:187-195`) requires, in order: ticket is a
string; presented ticket **equals the host-held ticket** for
`(clientId, id)`; signer-issued claims verify (signature, canonical shape,
expiry — SA-1F's hardened verifier); `scp === "widget"`;
`claims.inst === id`; `claims.conn === clientId`; and the frame's top-level
`inst === id`. No frame reaches locate/dispatch without a stamp the host
currently holds for that (connection, instance). Two builder claims checked
here:

- **Interpretation 2 (held-ticket equality) is real, stricter than design,
  and the source of the availability findings F3.** Design §6's verify list
  is stateless (signature/expiry/scp/inst/conn); §3 says "No ticket state is
  stored." The builder deliberately adds a per-connection held map
  (`delivered`, `widget-host.ts:94-95,175`) so a superseded ticket is
  rejected. That is fail-closed and matches the SA-2 brief's
  "old ticket after replacement" expectation, but it is a deviation from
  §§3/6 as written, and §2.3/F3 trace what it costs. It does not create a
  bypass: the held value is only ever set by `mintTicketsFor` from the
  rotation-aware signer.
- **`conn` is the server-assigned per-connection id at every comparison —
  pass.** One source of truth: `client.id = crypto.randomUUID()` at upgrade
  (`server.ts:513`, assigned before the client is added, before `head` data
  is pushed at `:566`, and before open listeners fire at `:582`). The chat
  stage keys `layoutSockets` by `info.id` (`chat.ts:326`), mints with that
  id (`chat.ts:334`, `widget-host.ts:174`), the layout-text listener passes
  `client.id` (`server.ts:493`), and verification compares
  `claims.conn === clientId` (`widget-host.ts:193`). No second id is minted
  anywhere (grep). Builder report §conn-id is accurate.

**What breaks around `delivered` (details in F3/F4/F6):**

- *Layout re-send / second layout frame:* `onLayoutSent` fires for **every**
  delivered layout frame (`server.ts:323`), and `mintTicketsFor` re-mints
  every instance and unconditionally replaces the held ticket. In-flight
  frames stamped with the previous ticket are dropped on arrival. Repair is
  only partly the shell refresh path (see 2.3).
- *Reconnect:* host-side, `drop()` on close (`chat.ts:361`) deletes held
  tickets — but only entries that have a session (F6). A new connection gets
  a fresh id and fresh mints at connect (`chat.ts:333-334`), so no
  cross-connection reuse. Shell-side, the holder is never cleared on
  disconnect (there is no such API, and current `layout.ts` has no reconnect
  at all — one socket, `layout.ts:805`; §4 assigns reconnect/failure
  handling to SA-3). When SA-3 adds reconnect on the same page, frames
  stamped with the *old* connection's ticket in the window before the new
  `widget-tickets` frame arrives will be dropped by the new connection's
  held map; SA-3 must clear/replace the holder on (re)connect. Recorded in F4.
- *Interpretation 4 (down-frame swallow is pre-existing): accurate but
  incomplete* — see 2.3.

### 2.2 Shell custody

**Closure analysis: pass.** The ticket string's reachable set from package
JavaScript is empty, by construction:

- `ticketHold` is a `var` inside the layout IIFE (`layout.ts:54,607`); the
  holder's `Map`s live in `createWidgetTicketHold`'s closure
  (`widget-ticket-shell.ts:32-34`) and are never returned — the returned
  object exposes only `hold/stamp/current/drain` (`:75`). `current()` returns
  the live entry object (`:65-67`), a shape wart (a shell caller could
  mutate it), but the only shell caller checks truthiness
  (`layout.ts:637-638`); package code has no reference to either object.
- Package iframes are `sandbox="allow-scripts"` with no `allow-same-origin`
  (`layout.ts:695`) — opaque origin, separate realm; parent variables are
  unreachable, and the shell only ever calls `contentWindow.postMessage`
  (`layout.ts:764-766`, visibility message `:709`).
- The ticket is never placed on `window` (the only window writes are the
  pre-existing `__layoutSpeech*` flags), never in the DOM (iframe `src` is
  `/overlay/widget/<id>` only, `:697`; no data attributes), never in a
  posted message to a package (down payloads are host-built and scrubbed,
  `widget-host.ts:391-433,557-563`; `deliverWidget` posts only
  message/files/fonts), and never in an error (the `widget-tickets` branch
  is wrapped in an empty catch, `layout.ts:832-835`; `stamp`'s
  `JSON.stringify` failure returns `queued`, no logging anywhere in the
  shell path). The only ticket-bearing texts are the shell→server socket
  frames (intended) and the shell-local socket-down queue array (local var,
  `:609-616`).
- The `widget-tickets` frame is consumed shell-side and returned before
  `applyLayout` (`layout.ts:832-835`); it is delivered only to the bound
  client (`sendTo`, `chat.ts:217`). Builder custody claim: **accurate**.

**Frame order per instance: preserved.** Queued (unstamped) messages drain
in FIFO order on ticket arrival (`widget-ticket-shell.ts:69-73` +
`layout.ts:646-652`), the drain loop is synchronous (no postMessage task can
interleave mid-drain), and socket sends are FIFO. The holder unit test pins
`["ready","store-get"]` order (`tests/overlay-widget-binding.test.ts:297-310`).
One cross-queue note: frames stamped while the socket is down enter the
pre-existing capped `widgetQueue` (`layout.ts:612`) — order preserved,
excess dropped, as before.

**Unbounded growth: FAIL — see F4.** `stamp()` queues into `pending` with no
cap, no expiry, and no removal API (`widget-ticket-shell.ts:48-52`); this
contrasts with the house discipline in the very same function family, where
the socket-down queue is capped at 32 (`layout.ts:612`). `forgetWidget`
(`layout.ts:713-716`) clears frame routing but never touches the holder, so
queued frames and held tickets for removed instances persist for the page's
life.

**Interpretations 1 and 3:** (1) The emitted frame
`{type:"widget-tickets", tickets:[{instanceId,ticket,exp}]}` (`widget-host.ts:178`)
deviates from design §6's pinned map shape
`{<id>:{ticket,exp}}` (`socket-auth.md:286`). It is internally consistent —
the shell iterates an array (`widget-ticket-shell.ts:36-44`) — and no other
consumer exists (grep), so this is a spec-deviation Nit (F8), with a
practical justification: the shell needs `exp` and cannot decode the opaque
ticket. (3) Built-ins riding the page ticket by construction is **accurate**:
built-ins have no `packageId`, are painted natively by the shell, never
enter `widgetFrames`, and `locate` requires a `packageId`
(`widget-host.ts:491`).

### 2.3 Refresh loop

**Spin: no (in the normal flow).** The timer is armed only on receipt of a
`widget-tickets` frame (`layout.ts:653`), cleared/replaced per instance on
re-arm (`:631-634`), deleted when fired (`:636`), and every host mint carries
`exp = now + 3600` (`overlay-tickets.ts:134-142`), so the delay is ~3540 s.
The 1 s floor in `refreshDelayMs` (`widget-ticket-shell.ts:79-82`) is reached
only if `exp` is already past/near — e.g. the `exp ?? 0` fallback
(`widget-host.ts:176`, unreachable with the real signer: a just-minted ticket
always verifies) — giving at most one extra synthetic-ready cycle before a
real `exp` arrives. A *failed* refresh does not spin either; it does
something worse (F3): no re-arm, no recovery.

**Duplicate real `ready`: no, in the normal flow.** Real readies queued in
the holder drain and send synchronously inside `handleWidgetTickets` before
any timer is armed (`layout.ts:645-653`); the timer then fires ~1 h later.
Host dispatch is single-threaded and synchronous (`widget-host.ts:213-233`),
so the session-exists check at `:328` cannot interleave with a real ready.
Design §6's shell-side swallow ("forwards a `widget-load` only if not
forwarded since the last layout push") is **not implemented in the shell** —
there is no per-instance load-forwarded tracking in `layout.ts`. The
end-to-end effect is achieved host-side instead: a refresh-ready with an
existing session mints and returns without sending `widget-load` (`:328-331`).
That is equivalent for the refresh case, and arguably better (a genuinely
recreated iframe's real ready still loads). But interpretation 4's "already
returns when no frame" only covers the *different-instance* down-frame case;
the refresh-duplicate suppression lives in the host branch — which has no
test (F2). Two behavioral notes: the refresh branch mints for **all**
instances (`mintTicketsFor(clientId)`, `:329`), not just the refreshing one,
widening the F3 in-flight window to siblings; and the ready quota `allow()`
is consumed before the refresh branch (`:323`), so eight package-spammed
readies in 10 s could also block a legitimate synthetic refresh.

**Real-vs-refresh confusion: no race found.** `refresh` is a top-level
frame field set only by the shell's own `stamp(..., true)`
(`widget-ticket-shell.ts:55`, called only from `armRefresh:639`); a package
controls only its nested `message` object, which the shell wraps — it cannot
set the top level. A direct socket client could set `refresh:true`, but
`verifyStamp` gates it identically either way, and the session check treats
it as a refresh only when a session already exists. Synthetic-first (no
session) correctly falls through to a real load (`:328` condition false).

**Fire after widget/socket gone: harmless dead letters.** On fire the shell
stamps with whatever ticket is still held (the holder never checks expiry,
`widget-ticket-shell.ts:46-54`) and `sendWidgetText` queues it into the
capped socket queue if the socket is down (`layout.ts:611-613`). Host-side,
a removed instance fails `locate` after verification. No crash, no leak
beyond F4's retained entries.

**Lapsed-ticket recovery: FAIL — see F3.** Design §6's lapse paragraph
(`socket-auth.md:313-322`) requires an unstamped bootstrap ready path; the
implementation rejects every unstamped frame while enforcing
(`widget-host.ts:189`) and has no re-arm after a dropped refresh.

### 2.4 Staging hygiene

With `SOCKET_AUTH_ENFORCED = false` the tree is behaviorally today's, with
one dormant defect (F1) and one nit (F8):

- `widget-tickets` frame: never sent — `mintTicketsFor` returns before any
  work when not enforcing (`widget-host.ts:169`), and both call sites
  (`chat.ts:334,379`) funnel through it. The `onLayoutSent` listener itself
  still fires per layout frame flag-off, but its body is the early return.
- `verifyStamp`: returns `true` unconditionally when off (`:188`); no ticket
  is parsed, no `delivered` entry is consulted.
- Stamp path: plain frames are byte-identical in shape and key order
  (`layout.ts:620` vs pre-SA-2 `{type:"widget-up", id, message}`), and the
  extracted `sendWidgetText` (`:609-616`) preserves the old length check,
  32-cap socket queue, and send/catch semantics.
- Document check: bypassed (`widget-host.ts:204`); the route's credential
  extraction (`chat.ts:304`) is read and ignored flag-off.
- **`scTokenEnforce` baking: FAIL when the flag flips — F1 (Major).**
  Divergence in *this* tree is impossible: the runtime wiring
  (`runtime-core.ts:242`) and the page builder (`combined-overlay.ts:82`)
  read the same module const (`overlay-tickets.ts:16`), the page is rebuilt
  per request (`chat.ts:1015`), and a rebuild/restart is required to flip a
  const. If they ever diverged, both directions fail closed (shell-stamping
  with no server tickets → holder queues forever, cf. F4; plain frames to an
  enforcing host → all dropped) — availability loss only, no security
  exposure. The actual defect is narrower and worse: the baked value is
  wrong in the flipped state itself. `RUN-REPORT-SA-2.md:29` claims
  `String(SOCKET_AUTH_ENFORCED)`; the code is `JSON.stringify(...)`
  (`combined-overlay.ts:82`), which renders boolean `true` (no quotes) into
  the script via `renderOverlay`'s `replaceAll` (`overlay-script.ts:120-123`),
  producing `true === "true"` at `layout.ts:606` — `false`, verified by
  executing the substitution semantics. Today (const `false`) it renders
  `false === "true"`, coincidentally correct. At SA-3's flip the shell would
  keep sending plain frames and the enforcing host would drop every package
  frame.

### 2.5 Document seam

**Shape: adequate for SA-3 to tighten without reworking callers.** The seam
is one predicate, `documentAuthorized(instanceId, credential)`
(`widget-host.ts:203-211`), called at the top of `document()` before
`locate` (`:449`) — so an unauthenticated probe gets 401 whether or not the
instance exists (no existence oracle), and a valid credential on a missing
instance gets 404. Callers already thread the credential:
route (`chat.ts:304`, `?ticket=` then `?doc=`) → `serve(..., credential)`
→ `document(..., credential)`. SA-3's audience binding is a local change at
`:209` (check `aud` against an audience derived from `instanceId`) — no
caller rework needed. Two properties SA-3 must decide consciously: (a) the
widget branch does not (and over plain HTTP cannot) check `conn` — any
connection's valid ticket for the instance authorizes the fetch; (b) asset
fetches (`serve` asset branch, `:309-317`) still carry no check at all,
matching design §10's "widget documents/assets carry no authority" — which
sits in tension with gating the document at all; see F5.

**Credential value in logs/errors: no path found.** The credential flows
route → `serve` → `documentAuthorized` → signer `verify` (silent null on
failure). Nothing in `widget-host.ts` logs it (its only log sinks are the
package-log ring and font warnings), the 401 response is the empty `empty()`
body (`:648-650`), and if `serve` were to throw, the server catch scrubs
with `redactProse` (`server.ts:379`), whose patterns cover `v1.` tickets and
`ticket=`/`key=`/`doc=` parameter values. The document response carries
`Referrer-Policy: no-referrer` (`widget-document.ts:26`), so the credential
cannot leak onward via Referer. Extraction itself creates no log or error
path beyond the pre-existing catches.

**But nothing presents a credential yet — F5.** The shell's iframe `src`
carries no query credential (`layout.ts:697`), so the moment the flag flips,
every genuine widget document fetch 401s. SA-3 must wire presentation, and
the custody constraint from §2.2 applies: appending the held *widget* ticket
to the iframe `src` would put it in `location.search`, readable by the
package's own JavaScript — breaking §6's custody rule. A per-instance `doc`
ticket in the URL is readable by that package too, so its `aud` binding must
be per-instance (§12/§4 tightening), or the seam should be dropped in favour
of §10. This is SA-3's call; it is not optional before the flip.

### 2.6 Test quality (summary; detail in §4)

The suite's host-side pins are genuine: cross-instance stamp, expired stamp,
no-stamp, wrong-connection presentation, old-ticket-after-replacement, and
the flag-off + real-socket pre-mint tests all assert observable dispatch
outcomes. The gaps are exactly where the brief predicted to look: the
refresh-ready branch and shell timer have **no** coverage, and the
`conn`-claim comparison is not the sole barrier in any test (both proven by
executed mutation, §4).

---

## 3. Findings

### F1 — Major. `scTokenEnforce` comparison can never be true; the shell will not stamp after the flag flip

Evidence: `combined-overlay.ts:82` bakes `JSON.stringify(SOCKET_AUTH_ENFORCED)`
(boolean → `true`/`false` text, no quotes) via `renderOverlay`'s token
substitution (`overlay-script.ts:120-123`); `layout.ts:606` compares
`scTokenEnforce === "true"` (declared `string` at `:16`). Rendered with the
const flipped, the expression is `true === "true"` → `false` (executed
probe). Dormant today because `false === "true"` is also `false`.
`RUN-REPORT-SA-2.md:29` misdescribes the code as `String(...)`. Impact at
flip: shell sends plain frames, enforcing host drops all of them — widgets
dead, fail-closed. Fix: compare as a boolean (declare `boolean`, bake
`JSON.stringify(const)`, compare `=== true`) or bake a quoted string
(`JSON.stringify(String(const))`), plus a test asserting the rendered
`enforced` expression is type-consistent for both values (e.g. by rendering
`layoutShellScript` and checking the baked literal's type against the
comparison, or by extracting/evaluating the expression).

### F2 — Major (test). The refresh-ready path is entirely unpinned

Evidence: no frame with `refresh: true` exists anywhere in
`tests/overlay-widget-binding.test.ts` (grep: "refresh" appears only in test
names/comments at `:212,225,312`). The host branch
(`widget-host.ts:328-331`: mint-all + return, no load) and its no-session
fall-through (`:328` false → real ready), the shell timer (`layout.ts:628-642`),
`refreshDelayMs` (`widget-ticket-shell.ts:79-82`), and design §12's
"refresh-ready yields a fresh ticket and no duplicate widget-load" line have
zero coverage. Mutation (c) — make `handleText` skip `verifyStamp` when
`refresh` is present — passes the suite 13/13 (executed, §4): a refresh-flag
bypass of ticket verification would ship undetected. Fix: host tests for
valid refresh (fresh `widget-tickets` frame, load count unchanged), invalid/
expired refresh (dropped, no mint), refresh-without-session (behaves as real
ready, exactly one load); a shell-level timer test (fake timers or a
`refreshDelayMs` unit pin at minimum).

### F3 — Major. Held-ticket re-mint invalidates in-flight frames, and lapsed tickets have no recovery path

Evidence (two sequences):
(a) *In-flight invalidation.* Every layout frame delivery re-mints all
instances and replaces `delivered` (`server.ts:323` → `chat.ts:379` →
`widget-host.ts:175`); `verifyStamp` rejects anything but the currently held
string (`:190-191`). Sequence: shell sends `ready`/`store-set` stamped
T(exp=s); before the server processes it, a layout broadcast (scene switch,
editor save, live drag tick — `previewWidget` broadcasts per pointer move,
`overlay-layout.ts:184`) mints T(exp=s+1); the queued frame arrives and is
silently dropped. Minting is deterministic in `(inst, conn, exp-second)`
(`overlay-tickets.ts:134-142`) — re-mints within the same second are
string-identical (the replacement test must advance the clock 60 s to make
tickets differ, `tests/overlay-widget-binding.test.ts:225-232`), so the
window opens at each second boundary during active layout pushing. Recovery
for a lost `ready` is only the shell timer at new-exp − 60 s (~59 min later,
via the no-session fall-through, `widget-host.ts:328-331`); lost non-ready
frames (e.g. `store-set`) are gone outright.
(b) *Lapse.* Machine sleeps past `exp`. On wake the timer fires, the holder
stamps the *expired* ticket (no expiry check, `widget-ticket-shell.ts:46-54`),
the host drops it at signer verification (`widget-host.ts:192`), the timer
entry was already deleted (`layout.ts:636`) and re-arming happens only on
`widget-tickets` receipt (`:653`) — and design §6's unstamped bootstrap
(`socket-auth.md:313-322`, "a `ready` with no ticket is accepted only as a
bootstrap for an instance the server itself bound to this connection") is
not implemented (`widget-host.ts:189` rejects all unstamped frames). The
widget is dead until an unrelated layout push mints a fresh ticket (which
restores frame flow for an already-loaded package, but a package still
waiting for its first `widget-load` gets one only at the next timer fire,
under the refresh branch's session rules). Fix direction: in
`mintTicketsFor`, do not replace a still-valid held ticket on layout
re-send (mint only missing/expired instances), or retain the immediately
previous ticket until its `exp`; and implement the §6 lapse bootstrap
(unstamped `ready` accepted iff the instance is in `packageInstances(clientId)`)
or an equivalent shell-side re-ready when the held ticket is expired at
timer fire. Add tests: second layout frame over a real socket re-mints;
in-flight old-ticket frame after re-mint; expired-ticket refresh recovery.

### F4 — Major. Shell holder queue is unbounded and has no forget/clear lifecycle

Evidence: `stamp()` pushes to a per-instance array with no cap
(`widget-ticket-shell.ts:48-52`); the holder interface has no
forget/clear (`:21-30`); `forgetWidget` (`layout.ts:713-716`) and timer
cleanup (`:608,631-634`) never touch holder state. Consequences: (i) a
package whose ticket never arrives — flag divergence (F1's inverse), or
host `packageInstances` returning `[]` (`widget-host.ts:144-146`) for a
widget the shell painted — accumulates every message it posts, forever,
from package JavaScript that the sandbox exists to distrust (the socket-down
queue in the same file is capped at 32, `layout.ts:612`); (ii) removed
instances retain tickets, queues, and armed timers for the page's life;
(iii) when SA-3 adds same-page reconnect (§4 assigns `layout.ts` failure
handling to SA-3), stale tickets from the previous connection are stamped
into the new connection's window and dropped (see §2.1). Fix: cap pending
per instance (mirror the 32 discipline), add `forget(instanceId)` wired
into `forgetWidget`/layout removal, and clear/replace holder state on
socket (re)connect in SA-3.

### F5 — Major (before the flip; SA-3-owned). Nothing presents a document credential; the seam's custody-safe wiring must be decided

Evidence: iframe `src` has no credential (`layout.ts:697`); `document()`
401s credential-less fetches while enforcing (`widget-host.ts:449`).
Flipping the flag without wiring presentation blanks every package widget.
The naive wiring — appending the held widget ticket to `src` — puts the
ticket in the package document's own URL, readable by package JS
(`location.search`), voiding §2.2's custody. SA-3 must either land a
per-instance `doc` credential with tight `aud` binding (and accept that the
package can read its *own* credential) or remove the gate per design §10
("widget documents… carry no authority", `socket-auth.md:403-409`); assets
are ungated either way (`widget-host.ts:309-317`). Also unpinned: route-level
`?ticket=`/`?doc=` extraction through HTTP (`chat.ts:304`) has no test
(only direct `serve()` calls), and expired/wrong-scope credentials are
uncaught cases in the seam test.

### F6 — Minor. `drop()` leaks `delivered` entries with no session

Evidence: `drop()` iterates `sessions.keys()` and deletes `delivered` only
for those keys (`widget-host.ts:123-131`). A pre-minted instance that never
readied has a `delivered` entry but no session, so disconnect-before-ready
(the normal connect→mint→teardown path) leaks one entry per instance per
connection, forever (ids are fresh UUIDs, so entries are never revisited).
No security effect — the dead connection id can never present again, and
`locate` independently requires a live layout socket (`:486`) — but it is
unbounded growth in the main process across reconnect churn. Same
never-pruned retention applies to instances removed from the layout (their
`delivered` entries persist until disconnect; `locate` still gates
dispatch). Fix: iterate the union of `sessions`/`delivered` keys in `drop`.

### F7 — Minor (test). The `conn`-claim comparison is never the sole barrier

Evidence: executed mutation (a) — deleting `claims.conn !== clientId`
(`widget-host.ts:193`) — passes 13/13 (§4). The "different connection" test
(`tests/overlay-widget-binding.test.ts:186-198`) presents a ticket minted
for `"client"` as `"other"`, which has no `delivered` entry at all, so the
held lookup at `:190-191` rejects first. While held-equality stands and the
host is the only minter, the `conn` clause is logically redundant (any
ticket equal to the held one was minted for exactly this `clientId`) — it is
defense-in-depth for a future stateless fallback (e.g. the F3 previous-ticket
window), not a live pin. The §12 line "ticket with another `conn` → dropped"
is asserted behaviorally (the drop happens) but not isolated to the clause.
Cheap partial pin available now: decode a minted ticket at the WS level and
assert `conn` equals the server-assigned client id (the connect test at
`:337-364` never inspects claims).

### F8 — Nits (grouped)

- *Frame shape:* array vs design §6's pinned map (`widget-host.ts:178` vs
  `socket-auth.md:286`) — amend the design or the code before the flip;
  internal consistency today is fine.
- *Flag-off refresh branch:* the refresh branch (`widget-host.ts:328`) is not
  gated on `enforce`; flag-off, a (non-genuine-shell) `refresh:true` ready
  with an existing session is swallowed and the load suppressed, where
  pre-SA-2 it would re-load. Genuine shells never send it flag-off. Gate it
  on `enforce` to keep the "byte-identical flag-off" claim exact.
- *Listener robustness:* `onLayoutSent` listeners run unguarded inside the
  `sendLayout` loop (`server.ts:323`) and `mintTicketsFor` in the socket-open
  listener (`chat.ts:334`); a throw from minting would abort delivery to
  remaining clients / destroy the just-admitted socket via the upgrade
  catch. No plausible prod throw was found (all file reads guarded), but a
  try/catch boundary matches the shell handlers' discipline.
- *Holder `current()` returns the live entry object*
  (`widget-ticket-shell.ts:65-67`) — return a copy.
- *Stamped-size edge:* `sendWidgetText`'s 65536 cap now applies to the
  stamped text (`layout.ts:610`), so a package message sized in the top
  ~300 bytes of the old plain-frame range is dropped silently at the shell
  though the host allowance (+512, `widget-host.ts:214`) would accept it.
- *Timing:* held-ticket equality is a plain `!==` (`widget-host.ts:191`)
  before the constant-time signer compare. Assessed negligible — the shell
  never lets a package present arbitrary ticket strings, and a direct
  layout-socket client already receives the held ticket. Named for
  completeness, as in the SA-1 audit.

---

## 4. Test-quality notes

Executed mutations (throwaway copy, `tests/overlay-widget-binding.test.ts` only):

| Mutation | Caught? | Evidence |
|---|---|---|
| (a) Drop `claims.conn !== clientId` (`widget-host.ts:193`) | **No** | 13/13 passed with the clause deleted. The different-connection test is rejected earlier by the held lookup (no `delivered` entry for `"other"`), so the clause is never load-bearing. F7. |
| (b) Drop held-ticket equality (accept any valid widget ticket for the instance) | **Yes** | Exactly 1 failure: "replaces the held ticket and drops frames stamped with the old one" — load count 2, expected 1 (`tests/overlay-widget-binding.test.ts:236`). The pin is genuine; note it depends on advancing the fake clock so the re-minted ticket differs (`:225-232`) — within one second, old ≡ new by deterministic minting. |
| (c) Skip `verifyStamp` when `refresh` present (`handleText`) | **No** | 13/13 passed. No test sends a `refresh:true` frame in any form, so the privileged refresh path (ticket re-mint for all instances) could bypass verification undetected. F2. |

§12 (design) SA-2 lines asserted weakly or not at all:

- **Refresh-ready yields a fresh ticket, no duplicate load: not at all**
  (no refresh frame, no shell timer test; F2).
- **"ticket with another `conn` → dropped": behavioral only** — the drop
  happens, but via held-lookup, not the `conn` clause (F7/mutation a).
- **"B's store unchanged" (cross-instance stamp): weak** — the test stamps
  ready-for-A with B's ticket and asserts no load (`:154-169`); no
  `store-set` frame is attempted and no store state is asserted.
- **"Quota burn by a sibling is impossible": not asserted** — no test shows
  a dropped frame leaves the ready quota intact (e.g. 8 bad stamps then a
  genuine ready still loads). True by construction (`allow()` is after
  verification, `widget-host.ts:224,323`), unpinned.
- **Pre-mint on layout re-send:** untested end-to-end — the WS test covers
  connect only (`:337-364`); `onLayoutSent` itself (second layout frame →
  new `widget-tickets`) has no test.
- **Shell timer:** `refreshDelayMs` floor/edge values and `armRefresh`
  arming/clearing untested; holder tests cover hold/stamp/drain/current
  only (`:296-322`).
- **Document seam:** expired and wrong-scope credentials, and the HTTP
  route's `?ticket=`/`?doc=` extraction, untested (F5).
- **Minted claims:** `inst`/`conn`/`exp` values inside a real minted ticket
  never decoded/asserted (host tests trust the round-trip).

Genuinely strong pins (credit): genuine stamped ready dispatches after
pre-mint; cross-instance genuine ticket dropped; expired stamp dropped;
no-stamp dropped; old-ticket-after-replacement dropped with the new ticket
still dispatching (mutation-b-proof); down-frame routed only to the
readied connection; document seam 401/200/wrong-instance and flag-off
bypass; holder queue order and ticket swap; flag-off ticketless dispatch
with no `widget-tickets` frame; full real-socket pre-mint → stamped ready →
`widget-load` round trip. The suite is a good host-verification suite; it
simply does not yet cover the refresh/lifecycle half of §6 it claims in its
describe blocks.

---

## 5. Verdicts

**Job 1 (one line): ALL SIX SA-1 ITEMS CLOSED — code and pins verified,
send-back durable-write fix verified; SA-1 may be built on without residue.**

**Job 2 — SA-2: PASS WITH FIXES.** No Blockers: SA-3 may build on the host
binding (held-ticket verification, `conn` trace, shell custody closure) as
merged. The following must land before SA-3 flips `SOCKET_AUTH_ENFORCED`
(exact list; severities per §3):

1. **F1 [Major, code]** — Fix the `scTokenEnforce` baking/comparison so the
   shell's `enforced` is true when the const flips; add a rendered-script
   regression test.
2. **F2 [Major, test]** — Pin the refresh-ready path (valid/invalid/expired
   refresh, no-session fall-through, no duplicate load) and the shell timer;
   mutation (c) must go red.
3. **F3 [Major, code]** — Stop layout re-sends from invalidating in-flight
   frames (keep a still-valid held ticket, or retain the previous ticket
   until its `exp`), and implement design §6's lapse bootstrap (or an
   equivalent expired-held re-ready) so a dropped refresh recovers; test
   second-layout-frame re-mint and lapse recovery over a real socket.
4. **F4 [Major, code]** — Bound the holder's pending queue per instance and
   give it a forget/clear lifecycle (widget removal, and socket
   (re)connect in SA-3).
5. **F5 [Major, SA-3-owned]** — Resolve document presentation before the
   flip: custody-safe per-instance credential with tightened audience
   binding wired through the `:209` seam (never the held widget ticket in
   the iframe URL), or drop the gate per design §10; pin the HTTP route
   extraction either way.
6. **F6 [Minor, code]** — Prune `delivered` on `drop()` independent of
   sessions.
7. **F7/F8 [Minor/Nit]** — Decode-and-assert minted `conn`/`inst` claims at
   the WS level; amend design §6's frame shape (or emit the map); gate the
   refresh branch on `enforce`.

With items 1–5 landed, this binding is a clean PASS for the flip. Without
item 1 the flip silently breaks every package widget (fail-closed, but
total); without items 2–3 the refresh lifecycle — the one path that runs
unattended for the whole stream — is unverified and, on lapse, unrecoverable
in-page.
