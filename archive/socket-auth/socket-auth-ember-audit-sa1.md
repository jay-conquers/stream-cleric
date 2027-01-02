# SA-1 Ember audit — socket-auth ticket core

**Scope:** the SA-1 diff `613a7fa..c680830` (PR #673) restricted to the brief's
files: `src/main/overlay-tickets.ts`, `src/main/overlay-auth.ts`,
`src/main/server.ts` (auth hunks), `src/main/runtime-core.ts` (wiring),
`src/main/redeems/engine.ts`, `src/main/alert-overlay-log.ts`,
`src/main/shoutout-clips.ts`, `src/main/emotes/catalog.ts`,
`tests/overlay-socket-auth.test.ts`. Design of record:
`docs/design/socket-auth.md`. Tree audited: HEAD `d5d1399`; verified
`git diff c680830..HEAD` over the nine files is empty, so line citations are
the merged SA-1 code. Read-only audit per brief: this file is the only write;
no code edited, no commit (the `collab/WIP.md` claim step is overridden by the
brief's "only write" rule, as in SA-0).

**Verification run:** `npm test -- tests/overlay-socket-auth.test.ts` →
16 passed / 16, at this HEAD. Three Node-semantics probes were executed
(base64url decoding, `JSON.parse` edge cases, promise-chain replica of the
root store's write queue); results are cited where used.

**Severity key:** Blocker = the ticket core must not be built on by SA-2 until
fixed. Major = must-fix before the staging flag flips (SA-3); SA-2 does not
depend on it. Minor/Nit = bounded correctness/hardening items.

**Overall verdict (up front): PASS WITH FIXES.** No Blockers. The ticket
module, root store happy path, upgrade ordering, side doors, and flag-off
equivalence are sound as built. One Major code defect (rotation write-queue
poisoning, F1) and three Major test gaps (F2–F4) must land before SA-3 enables
enforcement. Exact fix list in §8.

---

## 1. Per-area results

### 1.1 Ticket module (`overlay-tickets.ts`) — sound, two Minors

- **Domain separation: pass.** The signing key is derived under a dedicated
  context string (`overlay-auth.ts:18,94–96`,
  `HMAC-SHA256(rootSecret, "stream-cleric/overlay-ticket-key/v1")`), and the
  signed input is `"v1." + payload` (`overlay-tickets.ts:93,145`). The root
  secret itself is never used directly as a ticket HMAC key, and no other
  code path signs with the derived key.
- **Verify-before-parse: pass.** `verifyToken` recomputes the HMAC over the
  raw payload segment and compares (`:145–150`) before `JSON.parse` of the
  payload (`:154`). An attacker without the key cannot make the server parse
  attacker-controlled JSON.
- **Constant-time compare: pass.** Length pre-check then `timingSafeEqual`
  on the decoded 32-byte digests (`:150`). The length branch leaks only the
  HMAC length, which is public. `verifyRootKey` follows the same
  hash-then-compare precedent (`overlay-auth.ts:63–68`), never `===`.
- **Signature binds the exact payload string**, so payload-side encoding
  malleability, duplicate JSON keys, and unicode tricks cannot smuggle a
  mutated payload past a genuine signature: any byte change to the payload
  segment changes the HMAC input. Duplicate keys are moot for the same
  reason (and `JSON.parse` is last-key-wins — verified by probe — but the
  signer mints via `JSON.stringify` of an object, `:92`, which cannot
  produce duplicates). Prototype tricks do not survive validation: claims
  are rebuilt into a fresh object carrying only allowlisted keys
  (`:180–192`); a `__proto__` key in a signed payload would be an own
  property created by `JSON.parse` (probe: no pollution) and is then simply
  not copied. `"preset" in row` (`:183,188`) is safe on a `JSON.parse`
  result (prototype is `Object.prototype`, which has no such fields — probe
  confirmed).
- **Claim validation vs design §3's pinned list: pass, with one deviation
  (F5).** `v === 1` strict (`:172`); `scp` string ∈ enum (`:175`); `exp`
  `typeof number`, finite, `> now` (`:178` — so `exp == now` is rejected,
  i.e. valid iff `now < exp`; a JSON `1e999` parses to `Infinity` — probe
  confirmed — and is rejected by `Number.isFinite`); `preset`/`layout`/
  `aud`/`inst`/`conn` strings ≤128 (`:182–186,197–199`; note the cap is
  UTF-16 code units, `:198`, which bounds any claim to ≲512 bytes of UTF-8);
  `ed` strictly `0`/`1` when present (`:188–192` — booleans and `"1"` are
  rejected). `aud` is capped beyond the §3 pin (the pin names
  `preset/layout/inst/conn`); that addition is correct for §4. Unknown
  *scopes* are rejected inside `verify`, before any path dispatch. The one
  deviation: unknown *claims* are silently dropped rather than rejected
  (F5).
- **Minter side: pass.** `mintSocketTicket`/`mintDocTicket` cannot be
  escaped via spread: `pickBindings` copies only `preset`/`layout`/`ed`
  (`:101–131`), so a bindings object cannot override `v`/`scp`/`exp`/`aud`.
  `mint()` itself is unvalidated (Nit, F10): an internal caller can mint a
  ticket its own verifier would reject (e.g. `preset` >128 chars). All
  current prod callers pass already-validated claims (see §1.3).
- **Expiry semantics: pass.** No `iat`/`nbf`/`jti` (dropped per design);
  admission-only TTLs 600/3600/3600 (`:19–21`) match §3.

### 1.2 Root store (`overlay-auth.ts`) — happy path correct, one Major defect

- **Write-then-swap ordering: pass on the happy path.** `rotate()` awaits
  `persistSecret(next)` before swapping secret, key, and signer in one
  synchronous block (`:78–84`); a crash before the persist resolves leaves
  the old root on disk and in memory, a crash after leaves the new root on
  disk (restart loads it) — exactly §2's semantics. The persisted write
  itself is the atomic temp-file/fsync/rename lane
  (`private-file.ts:19–26` → `durable-write.ts:192–205`).
- **Secret shape on load: pass.** `readSecret` requires `version === 1` and
  the exact 43-char unpadded base64url shape of 32 random bytes
  (`:99–105`); anything else regenerates, mirroring `McpStore`
  (`mcp-store.ts:35–50`). A hand-planted low-entropy 43-char string would be
  accepted, but writing `overlay-auth.json` already requires owning the
  0700 data dir — out of model per design §11.
- **`signer()` staleness: pass.** The runtime wires a closure,
  `signer: () => this.overlayAuth.signer()` (`runtime-core.ts:242`), so every
  verify/mint calls `store.signer()` fresh. All server call sites do the
  same per operation (`server.ts:235,408,286,291`) with no `await` between
  mint and verify in `pushRefresh`. The swap trio in `rotate()` is
  synchronous, so no caller can observe new-secret/old-signer. No prod code
  captures a `TicketSigner` object (grep: only the store, `server.ts`
  push-refresh, and tests touch `createTicketSigner`/`mint*`).
- **Failed-write queue behavior: FAIL — see F1 (Major).** `persistSecret`
  chains with `.then(onFulfilled)` only (`:86–90`); one rejected write
  poisons `this.writing` permanently — every later `rotate()` rejects
  without ever attempting a write (reproduced with an exact promise-chain
  replica: attempts stayed at 1 across three rotates). The same latent
  pattern exists in `McpStore.persist` (`mcp-store.ts:188`), but SA-1 copies
  it into the one store whose whole job is rotation-as-incident-response:
  a streamer rotating after a leak gets an error, retries keep failing in
  the same process, and the old root stays live until restart.
- **Concurrent `rotate()`:** writes serialize through the chain, so final
  disk and memory agree on the last caller's secret; but intermediate swaps
  are observable (first caller's secret is current until the second swap),
  and combined with F1 a concurrent second rotate never writes at all.
  No prod caller exists yet (SA-3 desk trigger), so this is Minor today —
  but it should be defined when F1 is fixed (F8).

### 1.3 Upgrade path (`server.ts`) — pinned order implemented as designed

- **Enforcing order: pass.** `acceptUpgrade` (`server.ts:413–476`) runs
  closing → Host/Origin 403 (`:421`) → whitelist 404 (`:434–447`) → WS
  key/Upgrade 400 (`:448–453`) → ticket 401 (`:456–465`) → per-scope cap
  503 (`:466–470`) → global cap 503 (`:471–475`) → 101. This is §5's pinned
  order (the pre-existing `closing` 503 precedes Host/Origin, as before).
  Ticket-before-caps is real: `readTicket` (`:405–411`) verifies signature,
  expiry, shape, and `scp === PATH_SCOPE.get(pathname)`; `doc`/`widget`
  tickets therefore die at every socket path.
- **401 uniformity: pass.** Every failure shape (missing `:407`, malformed/
  bad-signature/expired via `verify → null`, wrong-scope `:409`) funnels to
  the single literal at `:462` — identical bytes, empty body, no
  `WWW-Authenticate`. The only differences are timing producible by the
  presenter, who already holds the ticket (Nit, F10): missing returns before
  the HMAC, wrong-scope parses after a valid HMAC. No forgery oracle.
- **Identity from claims: pass.** `preset`/`editor`/`layoutId` come from
  verified claims only when claims exist (`:513–517`); query params are not
  read. One inconsistency (Nit, F10): the flag-off path trims `layout`
  (`:521`), the claims path does not (`:517`) — SA-3 minters must mint
  already-resolved, unspaced ids.
- **Flag-off equivalence: pass.** With `enforce` false, the global cap is
  still checked before the whitelist (`:428–432`, same position as base),
  identity comes from the query (`:518–522`), ping gates and the snapshot
  path are untouched. Deliberate deltas: the two error-log lines now run
  `redactUrl` (§1.5/F7), and `RuntimeCore` always constructs
  `OverlayAuthStore`, creating `overlay-auth.json` on first run (§1.6).
- **Per-scope caps: pass.** `scopeCount` (`:151–155`) counts by
  `client.scope`, so the three chat paths share the `chat` cap of 8 as
  designed. Check-to-add is one synchronous run (`:466` → `clients.add`
  `:524`, no `await` between), so no TOCTOU double-admit; removal happens
  in the shared cleanup on close/end (`:538–555`). The global 40 cap is
  unreachable while enforcing (caps sum to 36; §7's stated backstop — the
  run report itself flags this, `RUN-REPORT-SA-1.md:101–110`). `doc`/`widget`
  caps of 0 are fail-closed sentinels no path can reach.
- **Push-refresh: pass, including across repeated refreshes.** Refresh
  fires on the liveness tick when `ticketExp − now ≤ 60`
  (`server.ts:271–297`); the send-back fix records the expiry the refresh
  was sent *for* (`forExp`, `:285,294–295`), so the guard
  `refreshSentForExp === ticketExp` (`:279`) correctly re-arms for the next
  lifetime — verified by the two-refresh regression test. Minted tickets
  preserve `preset`/`layout`/`ed` from the admitted claims (`:286–290`).
  Clock movement: forward jumps fire immediately (negative remaining ≤ 60);
  backward jumps defer until the window re-opens, and both clocks are
  `Date.now()`-based in prod (`:274`, `overlay-tickets.ts:88`), so a
  refreshed ticket's `exp` stays consistent with the verifier's clock.
  Rotation mid-connection: `rotateOverlayAuth` (`runtime-core.ts:495–498`)
  swaps, then drops in the same microtask turn — no liveness tick can
  interleave between swap and drop. Residual Nit: dropped clients leave
  `clients` only on their close events (`server.ts:219–223`), so a tick
  racing the close lag could mint a new-root ticket onto a dying socket
  (F10).
- **Text-dispatch gate coverage: pass.** Grep confirms exactly two generic
  `onClientText` consumers in prod: `tts-done` (`stages/chat.ts:365–373`)
  and `overlay-hello` (`redeems/engine.ts:156–173`) — both gated
  (`server.ts:500–504`, keyed on pathname, which the upgrade binds 1:1 to
  scope). Layout text reaches only layout listeners (`:486–489` →
  `WidgetHost` via `stages/chat.ts:374`); `/ws/events` and `/ws/polls` text
  is dropped outright (`:485`); app pings are path-gated before the gate
  (`:491–498`). The `/ws` and `/ws/chat` snapshot senders (`:563–575`) are
  ordinary gated chat-scope clients. Gate/consumer parse agreement is
  exact: both sides `JSON.parse` the same assembled text and compare
  `type` with `===`, so duplicate-key tricks (`{"type":"x","type":"tts-done"}`
  → last wins, probe-confirmed) are seen identically by gate and consumer.
  No other specially-treated generic frame type exists in `src/main`.

### 1.4 Side doors — pass

All four routes check first, before any body read or state change, with the
scope stated per route (`checkSideDoor(req, "alerts")`):
`/overlay/alerts/log` (`redeems/engine.ts:109–114`, before the log write
and latch set at `:118–120`), `/overlay/alerts/done` (`:124–129`, before
`finish()` at `:139`), `/overlay/alerts/connection`
(`alert-overlay-log.ts:35–40`, before `readJson` and the sanitized log
line), `/overlay/shoutout-clip/done` (`shoutout-clips.ts:119–124`, before
`noteDone` at `:127`). Missing/invalid/expired/wrong-scope all yield the
identical 401 JSON. `checkSideDoor` itself (`server.ts:230–237`) is
fail-closed: first header value only, empty → false, `scp` must equal the
required scope exactly.

No shadowing found: `handle()` tries exact routes before prefixes
(`server.ts:327–342`); grep shows exactly four `POST` route registrations in
`src/main` (the four above) and every `registerPrefix` is `GET`, including
the shoutout media prefix (`shoutout-clips.ts:116`) registered just above
the DONE route — method mismatch plus exact-first ordering both protect it.
`RedeemEngine.start()` is idempotent (`engine.ts:96–97`), so its routes
cannot double-register. `allowRequest` (Host/Origin) runs before routing
with no state change. One robustness note (not security): the 401 path
responds without consuming the request body — fine for the page's small
JSON POSTs, as the passing fetch tests show.

### 1.5 Log discipline — audited sites fixed; prose fallback remains (F7)

Confirmed closed: the two `server.ts` catches now run `redactUrl`
(`:364,:399`), the catalog logs `redactUrl(url)` (`catalog.ts:104`), every
new auth failure path logs nothing (no per-attempt lines anywhere in
`readTicket`/`checkSideDoor`/401 writes), and the side-door header value is
never placed in any log call. The root secret has exactly one prod accessor
and no prod caller yet (grep `rootSecret()` → store + tests only), and
nothing in snapshots/diagnostics references `overlayAuth` (grep: runtime
wiring only). `Logger` lines pass through `redact()` only
(`logger.ts:84–86`), whose regex (`redact.ts:1–2`) does not match bare
`v1.…` tickets or `ticket=`/`key=` parameters — which is why F7 matters.

Remaining paths found by hunting beyond the audited sites:

- **Prose error messages defeat `redactUrl` (F7, Minor).** `redactUrl`
  (`redact.ts:60–72`) only strips the query when the *whole string* parses
  as a URL; a sentence containing a URL falls back to `redact()`, which
  leaves `?ticket=v1.…` intact. In today's tree no reachable throw
  interpolates `req.url` (grep of `throw new Error(\`…${…}\`)` across
  `src/main` route-adjacent files; Node's `URL`/`URIError` messages do not
  echo their input — probe-confirmed), and the run report acknowledges the
  limitation (`RUN-REPORT-SA-1.md:120–125`). The risk is SA-3's new
  document handlers throwing URL-bearing errors into these catches. Fix
  before SA-3 (F7).
- **Authenticated-page-supplied strings logged raw (Nit, F10).** The alerts
  `/log` route logs body `overlayHash`/`jobId` (`engine.ts:118`) and the
  overlay-hello handler logs a mismatched `overlayHash` (`engine.ts:166`).
  Post-enforcement both require an alerts ticket, so this is a credential
  holder writing into their own 0600 log — but a bare ticket-shaped string
  there would survive both `redact()` and diagnostics' `redactText`
  (URL-shaped only). Worth a cap/shape check when touching the area.
- Shoutout-clips log sites use `redactError` and status-only throw messages
  (`shoutout-clips.ts:341,386,414,425`); no ticket/key can flow there today.

### 1.6 Staging-flag hygiene — pass

Every enforcing branch is gated: upgrade ticket/caps (`server.ts:456–476`),
text gate (`:500–504`), push-refresh (`:261`), side doors
(`checkSideDoor` early-true at `:231`). `readTicket` has exactly one call
site, inside the enforcing branch (`:457`); `verify`/`mint*` in prod occur
only behind those gates (grep). `SOCKET_AUTH_ENFORCED` is one const
(`overlay-tickets.ts:16`), read once at wiring (`runtime-core.ts:242`);
servers built without `auth` enforce nothing (`server.ts:96–99`), which is
what keeps the existing non-SA-1 suites on today's behavior. Flag-off
equivalence for socket/HTTP behavior is exact (§1.3); intended deltas are
the `redactUrl` log lines and unconditional `overlay-auth.json` creation.
One edge: constructing `OverlayAuthStore` can now throw from
`ensurePrivateDir` where `RuntimeCore` construction previously could not —
in practice the dir already exists and is private by then; noted, not rated.

---

## 2. Findings

### F1 — Major. A failed rotation write permanently poisons the write queue

Evidence: `overlay-auth.ts:86–90` —
`this.writing = this.writing.then(() => writePrivateJson(...))` with no
rejection handler. Once any linked write rejects, the callback never runs
again: every subsequent `rotate()` rejects immediately, the new secret is
never persisted, and the in-memory key never swaps (fail-closed for that
attempt, but unrecoverable until process restart). Reproduced by executing
an exact replica of the chaining: three sequential rotates, attempts stayed
at 1, rotates 2–3 rejected with rotate 1's error. Trigger is any transient
persist failure at rotate time (disk full, permission flip; the durable
lane retries transient renames, `durable-write.ts:213–225`, but exhaustion
or non-transient codes still reject). Rotation is the incident response for
a leaked root (§2); a streamer retrying the click must eventually succeed.
Related narrow window: `writeAtomically` chmods after rename
(`durable-write.ts:202–204`), so a post-rename chmod failure would reject
`rotate()` with the new secret already on disk and the old key in memory —
divergent until restart.

### F2 — Major (test). Side-door scope check and the shoutout route are unpinned

The suite exercises side doors with *no header* (401) and one *valid alerts*
header (`tests/overlay-socket-auth.test.ts:273–343`). Mutating
`checkSideDoor` to accept any valid-signature ticket regardless of scope —
e.g. deleting `claims.scp === scope` at `server.ts:236` — passes all 16
tests: no test presents a chat/tts/doc ticket, an expired alerts ticket, or
a bad-signature ticket to any side door. The shoutout-clip DONE route
(`shoutout-clips.ts:119–124`) has no enforcing-mode test at all (deleting
its check passes the suite), and valid-header behaviour is pinned only for
`/done`, not for `/log`, `/connection`, or shoutout DONE. Code is correct
today (read line-by-line, §1.4); the §12 side-door line is asserted for
3 of 4 routes and only against the missing-header shape.

### F3 — Major (test). The pinned claim-validation list has no direct tests

No test mints a validly-signed ticket with `ed: 2`/`ed: "1"`, a 129-char
`preset`/`aud`/`inst`, an unknown `scp` string, `v: 2`, a string `exp`, a
`1e999` (Infinity) `exp`, missing `exp`, extra claims, or a non-object
payload. Dropping the `ed` check (`overlay-tickets.ts:188–192`), the length
cap (`:198`), or the enum check (`:175`) each pass the full suite (wrong-
scope is still caught downstream by `readTicket`'s equality, masking the
missing enum pin). §3's validation pin is currently enforced by code
reading, not by tests (§1.1 verifies the code is right today).

### F4 — Minor (test). Canary does not pin what §12 claims

`tests/overlay-socket-auth.test.ts:383–398` searches `Logger.lines` for
`SA1CANARY_DISTINCTIVE_TICKET_9f8a7b6c`, but that string only ever appears
as a non-identity query param and as a `preset` claim on `/ws/chat` — a path
that logs nothing about either. The actual ticket string, the root secret,
and the `x-overlay-ticket` header value are never searched for; the two
`redactUrl` error catches and the catalog site are never exercised with a
planted secret in an error message; and the logger is `new Logger(null)`,
so the log *file* assertion §12 requires is absent. The test would catch a
hypothetical "log the raw request URL" regression, but not "log the ticket"
(the brief's mutation question). Behavior today is clean per §1.5; the pin
is weak.

### F5 — Minor. Unknown claims are dropped, not rejected (spec deviation)

`validateClaims` (`overlay-tickets.ts:169–195`) builds a fresh claims
object from allowlisted keys and ignores everything else. Design §3 pins
"Anything else → treat as malformed → 401". Dropping is fail-safe in one
direction (an unexpected claim can never be *honored*), but it deviates
from the pin and can mask a minter bug — e.g. SA-2/SA-3 minting a misspelled
binding that then silently vanishes instead of failing loudly in tests.
Reject unknown keys (allowlist: `v, scp, exp, preset, layout, ed, aud,
inst, conn`), or explicitly amend §3. Recommend reject, landed before SA-2
builds `inst`/`conn` minters on this validator.

### F6 — Minor. Non-canonical base64url signatures are accepted

`verifyToken` compares *decoded bytes* (`overlay-tickets.ts:146,150`), and
Node's base64url decoder is lenient: probe execution showed the same 32-byte
digest is accepted with `=`/`==` padding appended, trailing `!!!`, embedded
space/newline, and standard-alphabet substitution — all decode identically
and pass `timingSafeEqual`. The payload side is immune (signature binds the
exact payload string, §1.1), and no forgery is possible — an attacker still
needs the 32-byte HMAC — but the format pin (`sig is base64url(...)`) is not
enforced canonically, and the same credential has unboundedly many textual
forms (any future string-match blocklist/log-canary would miss variants).
Enforce `^[A-Za-z0-9_-]{43}$` on the signature segment (and alphabet-check
the payload segment) before decoding. Related Nit: no explicit token-length
cap before the HMAC (`:137–146`); in practice Node's header-size limit
bounds upgrade/header inputs, so impact is negligible today.

### F7 — Minor. `redactUrl(err.message)` does not scrub prose messages

`server.ts:364,399` run error messages through `redactUrl`, which falls
back to `redact()` for anything that is not a bare URL (`redact.ts:70`);
`redact()`'s regex (`redact.ts:1–2`) does not match `ticket=`/`key=`/`v1.…`.
No active leak exists in the SA-1 tree (§1.5), but SA-3's document handlers
will be the first code that handles key-bearing URLs near these catches.
Before SA-3, scrub prose with a ticket-aware pass (extend the pattern or
use a `redactText`-style URL-in-text scrub extended to `ticket=`/`key=`
parameters), or stop logging raw handler messages at these two sites.

### F8 — Minor. Rotation concurrency and first-write failure semantics undefined

Two concurrent `rotate()` calls (`overlay-auth.ts:78–84`) have no defined
contract: final state is last-writer-wins on both disk and memory, but the
first caller's secret is observably current in between, and (via F1) if the
first write fails the second never writes. Separately, the constructor's
initial persist swallows failure silently (`:39`, `.catch(() => undefined)`,
mirroring `mcp-store.ts:48`): the store then runs on an unsaved secret until
the next successful write, and a restart silently churns to a different
root — harmless while the flag is off, misleading once SA-3 displays keyed
URLs composed from `rootSecret()`. Define both when fixing F1 (serialize
rotations themselves; surface or retry a failed initial persist before
SA-3 composes URLs from it).

### F9 — Nit. `signingKey()` hands out the live mutable key buffer

`overlay-auth.ts:49–51` returns `this.key`, the same `Buffer` captured by
the signer closure (`overlay-tickets.ts:87`). A future caller mutating the
returned buffer (e.g. zeroing it as "cleanup") would silently corrupt the
live HMAC key — fail-closed (all verifies start failing), but confusing.
Return a copy (`Buffer.from(this.key)`) and/or copy on signer construction.

### F10 — Nits (grouped, each verified in §1)

- 401 timing shapes differ by failure kind (`server.ts:405–411` vs verify;
  §1.3) — no exploitable oracle; named for completeness per brief.
- Failed-ticket attempts are not counted/debug-logged
  (`server.ts:458–465`), where §5 step 4 says "counted/debug-logged, never
  error-logged". Silence is flood-safe; the deviation is visibility only.
- Claims-path `layout` is not trimmed while the flag-off path trims it
  (`server.ts:517` vs `:521`).
- The socket whitelist is duplicated (`server.ts:434–443` vs `PATH_SCOPE`,
  `overlay-tickets.ts:28–37`); drift fails closed (`readTicket` would 401
  everything on the drifted path) but should be one table.
- `mint()`/`mintSocketTicket`/`mintDocTicket` perform no validation
  (`overlay-tickets.ts:91–118`); internal callers only, today all-valid.
- `pushRefresh` after `dropAllClients`: clients leave the set on close
  events, so a liveness tick in the close lag could mint a new-root ticket
  onto a dying socket (§1.3). Sub-millisecond window; `dropAllClients`
  could also clear `claims`/remove synchronously to close it.
- Authenticated alerts-page strings reach log extras raw
  (`redeems/engine.ts:118,166`); see §1.5.

---

## 3. Test-quality notes (brief §7)

16 tests, all passing at audit time (run above). Spot-check mutations:

| Mutation | Caught? | Evidence |
|---|---|---|
| Drop scope check in `readTicket` (`server.ts:409`) | **Yes** | Test 1 presents a validly-signed `doc` ticket to all 8 paths (`test.ts:105–115`); without the check those upgrades return 101, not 401. |
| `checkSideDoor` returns true on a wrong-scope (but valid) ticket | **No** | No side-door test presents any ticket except a valid `alerts` one (valid case) or none. F2. |
| Delete the shoutout DONE check | **No** | No enforcing test touches `/overlay/shoutout-clip/done`. F2. |
| Drop `ed` validation / 128-char cap / scope-enum check in `validateClaims` | **No** | No validly-signed malformed-claims ticket is ever presented. F3. |
| `rotate()` swaps secret but forgets to rebuild the signer | **No** | Rotation test asserts `rootSecret()`/`verifyRootKey`/`signingKey()`, never that an old ticket fails or a new ticket passes at upgrade after rotation (`test.ts:347–379`). The `signingKey()` field is updated separately from the signer object, so this mutation passes. |
| First rotation write fails; second rotate attempted | **No** | No failing-write test exists (and no seam is injected in the suite). F1 would survive. |
| `pushRefresh` drops binding claims when re-minting | **No** | Refresh tests assert a frame arrives and reconnects admit (`test.ts:219–229,246–264`); neither asserts the refreshed ticket's `preset`/`layout`/`ed` or the frame's `scope` field. |
| Log the presented ticket in `readTicket` | **No** | Canary searches only its distinctive *query-param* string, not any real ticket string, and never the log file. F4. |
| Send `ticket-refresh` on every tick inside the window | **Mostly no** | Tests use `some()`/`>= 2` frame searches (`test.ts:219,246,253`); duplicate-spam inside one window is not asserted against. The send-back regression (exactly-once-per-lifetime bug) *is* genuinely pinned by the two-refresh test — credit where due. |
| Global cap checked before ticket (enforcing) | **Untestable as built** | Global cap is unreachable while enforcing (36 < 40; the report concedes this). Test 4 (`test.ts:145–156`) fills the *per-scope* chat cap and asserts bad-ticket → 401, which pins ticket-before-scope-cap. Its name says "global cap"; its body does not test the global cap. |

Genuinely strong pins: the 401 matrix (8 paths × missing/malformed/bad-sig/
expired/wrong-scope, status + empty-body identity asserted per attempt,
`test.ts:95–120`); claims-over-query identity including contradicting
`editor=0` (`:122–135`); whitelist-before-ticket (`:137–143`); alerts cap
boundary exact at 6 with chat still admitting (`:158–171`); both cross-scope
text gates in both directions with own-scope delivery proven (`:175–205`);
push-refresh reconnect after original expiry plus the second-refresh
regression (`:209–269`); rotation restart-after-rotate at store level
(`:347–362`); drop-all with close listeners (`:364–379`); flag-off ticketless
admission (`:401–410`).

§12 SA-1 lines asserted weakly or not at all: side doors with wrong-scope/
expired tickets and the shoutout route (F2); push-refreshed ticket presented
to a *side door* after the initial ticket's expiry (refresh is only proven
at upgrade reconnect); claim-validation shapes (F3); old-ticket-at-upgrade
after rotation and new-key socket admission (rotation is pinned at store
level only); engine-level "fake alerts client cannot trigger `begin()`"
(unreachable-by-construction via the 401 matrix, but no engine-wired test);
401 *header* uniformity (body/status only — headers are uniform by
construction at `server.ts:462`, but unpinned); Host/Origin and WS-header
ordering relative to the ticket in enforcing mode; the other five per-scope
cap numbers, chat cap sharing across `/ws`+`/ws/chat`+`/ws/overlay-chat`,
and cap release on disconnect; canary against the log file and real
ticket/key strings (F4); doc-ticket lines are SA-3's, correctly absent here.

---

## 4. Overall verdict: PASS WITH FIXES

**No Blockers.** SA-2 may build on the ticket core (`TicketClaims.inst/conn`,
the `widget` scope, the signer seam) as merged. The following fixes are
required — items 1–3 are code fixes in the core files SA-2 also touches, so
land them first or coordinate; items 4–6 must land before SA-3 flips
`SOCKET_AUTH_ENFORCED`:

1. **Fix the rotation write queue (F1, F8).** Chain writes so a rejection
   cannot poison the queue (e.g. `this.writing.then(run, run)`), serialize
   concurrent `rotate()` calls behind one another, and surface/retry a
   failed initial persist. Add a regression test: first write fails
   (the `setDurablePerformer` seam at `durable-write.ts:146` can force it),
   in-memory key unchanged, second `rotate()` succeeds.
2. **Decide unknown-claim strictness (F5).** Reject unknown claim keys in
   `validateClaims` (allowlist), before SA-2 minters depend on the lenient
   behavior — or amend design §3 to bless dropping. Reject is recommended.
3. **Canonicalize ticket encoding (F6).** Require the signature segment to
   match `^[A-Za-z0-9_-]{43}$` (and alphabet-check the payload segment)
   before decoding; add an explicit overall token-length cap.
4. **Log-scrub prose at the two `server.ts` catches (F7)** before SA-3
   document handlers exist: ticket/key-aware scrubbing of message text, not
   bare-URL `redactUrl` only.
5. **Close the side-door and claim-validation test gaps (F2, F3):**
   wrong-scope + expired + bad-signature headers against all four routes;
   valid-header paths for `/log`, `/connection`, and shoutout DONE
   (including a push-refreshed ticket after initial expiry); a
   `validateClaims` matrix covering `ed` values, 128-char caps on every
   string claim, unknown `scp`, `v ≠ 1`, non-number/non-finite `exp`
   (including the `1e999` payload), and extra claims — the last of which
   also pins whichever decision item 2 makes.
6. **Strengthen the remaining pins (F4 + §3 table):** canary must search for
   an actual minted ticket string and the root secret in `Logger.lines`
   *and* a real log file, exercised through an error-log path; rotation must
   assert old-ticket 401 / new-ticket admission at upgrade; push-refresh
   must assert binding preservation and the frame's `scope`.

Should-fix (non-blocking, cheap): copy-on-return in `signingKey()` (F9);
trim `layout` on the claims path or document why not; derive the upgrade
whitelist from `PATH_SCOPE` instead of duplicating it; decide the
counted/debug-log question for failed tickets explicitly against §5.

With items 1–6 landed, this pass-shape would be a clean PASS. Without them,
the core is buildable for SA-2 but must not be *enabled* by SA-3: F1 leaves
the leak-response rotation one transient disk error away from wedged, and
F2/F3 leave the two behaviors SA-3 relies on most — side-door scope
enforcement and claim validation — protected only by code reading.
