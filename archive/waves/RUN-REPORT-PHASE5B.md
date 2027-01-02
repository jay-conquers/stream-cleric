# RUN REPORT — Phase 5, Wave 5B: bot portal token auth beside the session cookie

Branch: `wave/phase5b-bot-token-auth` (from `main` @ `923a9d91`).
Scope: `packages/bot` plus its tests. One runtime file changed:
`packages/bot/src/http.ts`. New tests live in `tests/bot-http-api.test.ts`.

## Resolution order as implemented

There is still one resolution site for the portal session, now inside a small
helper (`resolvePortal` in `packages/bot/src/http.ts`):

1. `bearerCredential(req)` trims the `Authorization` header and matches
   `^Bearer(?:[ \t]+(.*))?$` case-insensitively (RFC 7235 schemes are
   case-insensitive).
   - Match → the Bearer token is the credential. The portal cookie is **not
     read** for that request, even if it is present and valid.
   - No match (no header, or another scheme) → the portal cookie
     `readCookie(req, brand.portalCookie)` is the credential, byte-for-byte
     the old behavior.
2. `openSession(value, secret)` — unchanged logic, now shared by both
   transports: length 40–200, split at the last `.` into `id.sig`, verify
   HMAC-SHA256(`id`) with the bot session secret via the timing-safe
   `secretsMatch`. Returns the raw id, or null.
3. `sessions.read(id, now())` — the one `PortalSessions` store. Expiry (12 h),
   sweep, and persistence are exactly as before.
4. The credential's transport is recorded **only when a session resolved**, so
   a refused credential is transport-less and cannot influence any gate.

`/portal/logout` (which sits before the resolution site, because it is a
cookie-clearing redirect, not a JSON API call) opens the credential through
the same `portalCredential` helper, so a Bearer caller's logout deletes the
very session its token names. Cookie callers are unchanged: same
`openSession` → `sessions.delete` → 302 with both cookies cleared.

## Where the transport is tracked

- `PortalTransport = "cookie" | "bearer"` in `packages/bot/src/http.ts`.
- `portalCredential()` returns `{ transport, value }`: the credential the
  request presented.
- `resolvePortal()` returns `{ session, transport }`, with `transport: null`
  when nothing verified. The single call site in `handle()` keeps the result
  as `portal`, and `portalSession = portal.session` feeds every existing
  consumer unchanged: the `/portal/api/` 401 gate, `ownerOnly`, `authorOnly`,
  the session routes, and the change-record `via` (still `"portal"` for both
  transports — no record format change).
- The CSRF split reads the same value: a mutating `/portal/api/*` request is
  exempt from `originMatches` **only** when `portal.transport === "bearer"`. A
  cookie-authenticated mutation keeps the #861 Origin/Referer check exactly.
  `hasBody(req) && !jsonContentType(req)` → 415 applies on both transports.
- Code comments say why: a bearer token is not an ambient credential, so a
  cross-site page cannot ride one; a cookie is ambient, so it keeps the check.

Surface separation is untouched: `/api/*` still uses only
`authorizedLocal(req, apiKey)` (the static bot key, Bearer-parsed against the
key), and a Bearer token on `/portal/api/*` is only ever fed to `openSession`
with the bot session secret. A generated bot key is 32 random bytes in
base64url and carries no `.`, so it cannot even be shaped like a sealed value;
and no bot key verifies unless its HMAC under the session secret matches,
which a key not minted by `PortalSessions.issue()` does not. The bot key on a
portal request therefore resolves to no session and — because the Bearer
header commits the caller — does not fall back to a cookie either.

## Tests added (`tests/bot-http-api.test.ts`, new `describe("portal bearer token transport")`)

Harness: the existing `serve`/`portalCookie`/`call` helpers, plus two small
ones — `sealed(cookie)` (the cookie value, which is the sealed credential) and
`bearer(cookie)` (the same value as `Authorization: Bearer`). `serve` now
forwards an optional `now` to `startHttp` for the expiry test (test-only).

| Test | What it proves |
| --- | --- |
| authenticates the portal with the same sealed credential the cookie carries | Cookie session works; the same sealed value as Bearer returns a 200 with an identical snapshot; moderator role identical (owner-only route 403 from both transports) |
| keeps an owner session's owner routes open on either transport | Owner role survives the transport swap (`/portal/api/export`, `/portal/api/commands` 200 from cookie and Bearer) |
| commits a caller to a present Bearer token instead of falling back to the cookie | Invalid Bearer + valid cookie → 401 for: tampered id, well-formed-but-unsealed value, bare id without signature, non-sealed string, 64-char string; the cookie still works afterwards |
| refuses a request with no credential or a malformed Bearer header | No credential → 401; `Bearer`, `Bearer `, `Bearer not-sealed` → 401; garbage cookie → 401; an `Authorization` naming another scheme leaves the cookie working (200), per deliverable 1 |
| ends Bearer access the moment the session ends | Logout via Bearer → 302 and both transports 401; revoke-all via the desk key → Bearer 401; revoke-all via an owner portal session presenting the token → 401; revoke-one (`/api/sessions/revoke`) → Bearer 401 |
| ends Bearer access at expiry on the same clock as the cookie | Advancing the clock by `PORTAL_SESSION_MS` → Bearer 401 and cookie 401 |
| exempts a Bearer write from the Origin check and keeps it for the cookie | Cookie + foreign Origin/Referer → 403 (nothing written); cookie + own Origin → 200; Bearer with no Origin → 200; Bearer with a foreign Origin → 200 (the split); `text/plain` body → 415 on Bearer, filter unchanged |
| keeps the two credentials on their own surfaces | Bot key as Bearer → 401 on `/portal/api/state`; bot key + valid cookie → 401 (no fallback); portal token → 401 on `/api/state`, `/api/export`, `/api/events`, `/api/sessions`; desk key still 200 |
| binds a moderator Bearer session to authorOnly exactly like the cookie | Moderator Bearer write → 403 with portal writes off, 200 with them on; owner-only route still 403 |

Stash proof: with the `http.ts` change removed and the new tests in place, 8
of the 9 new tests fail (the "no credential / malformed header" test passes by
design — everything it asserts is a refusal). All 34 tests in the file pass
with the change.

## Gate results

| Gate | Result |
| --- | --- |
| `npm run typecheck` | clean (0 errors) — see deviation 1 |
| `npm run typecheck:packages` | clean (0 errors) |
| `npm run lint` | exit 0, **136 warnings / 0 errors** — at the ratchet, none added |
| Bot/portal/http suites (`tests/bot*.test.ts`, `tests/portal-sessions.test.ts`, `tests/phase2-w21-bot-identity.test.ts`, `tests/ap2-3c-bot.test.ts`) | 18 files, **348 tests passed** |
| `tests/architecture.test.ts` | 11 passed |
| `npm test` (full suite) | **4,732 passed / 0 failed** (404 files) on the tree before the last two cosmetic edits; on the frozen final tree 4,730 passed / 2 failed — both failures are the known macOS environment flakes, see below |

## Full-suite detail

`npm test` was run three times (Node 22.14, macOS arm64):

1. Default shell PATH: 4,731 passed / 1 failed — `tests/rvc-helper.test.ts`
   "does not wire the helper into speech or the page". The test shells out to
   `python3`; the system interpreter predates `str | None`, so
   `helper/rvc/rvc_errors.py` raised `TypeError`. With
   `$HOME/python3.12/bin` on `PATH` the same file is 36/36 green. Environment,
   not code.
2. Same tree, `python3.12` on `PATH`: **4,732 passed / 0 failed**, 404 files,
   63.7 s.
3. Final tree (after adding one assertion to the "no credential / malformed
   header" test and tightening one comment): **4,730 passed / 2 failed**, 404
   files. The two are the known macOS environment failures, both recorded in
   `collab/CONTEXT.md` / the #980 handoff: `tests/widget-registry.test.ts`
   "checks, reviews, and confirms from the library in a browser" (31 s
   Puppeteer timeout — the standing waiver; it also fails in isolation) and
   `tests/rvc-runtime.test.ts` "surfaces received and total bytes from the
   runtime while downloading" (20 s download-progress timeout; it passes in
   isolation and passed in run 2). Neither file imports or asserts anything in
   `packages/bot`.

## Deviations from the brief, with reasons

1. **Environment, not code: the root typecheck was red at branch base.**
   `fast-check` is declared in `devDependencies` but was missing from
   `node_modules` on this machine, which produced 25 `error TS` lines in
   `tests/highlights-shortlist.test.ts` (5), `tests/property-ask-ai.test.ts`
   (14), and `tests/property-tts-builtin.test.ts` (6) — all "Cannot find
   module 'fast-check'" plus the implicit-`any` that follows. Verified
   pre-existing by stashing this wave's changes and re-running: identical 25
   errors. `npm install` restored the declared dependency; no tracked file
   changed (no lockfile delta). Both typecheck gates are green after that.
2. **Only the Bearer scheme commits the caller.** The brief says "when a
   Bearer header is present". A header naming another scheme (`Basic …`,
   `Digest …`) is therefore not a portal credential and cookie resolution runs
   exactly as it does today. This is the minimal reading of "present-but-
   invalid bearer must NOT fall back" plus deliverable 4's "no other behavior
   change for cookie callers". Making every `Authorization` scheme fail closed
   would be defensible too, but it would change behavior for cookie callers
   that also send an unrelated Authorization header, which the brief forbids.
3. **`/portal/logout` was added to the token path.** It is not a consumer of
   `portalSession` (it runs before the resolution site), but deliverable 3
   requires logout to end Bearer access at the same moment as cookie access.
   A Bearer logout now deletes the token's session through the same
   `portalCredential` → `openSession` → `sessions.delete` path. Response and
   cookie-clearing are unchanged; the cookie path is the identical call it
   was.
4. **Tests went into `tests/bot-http-api.test.ts`, not a sibling file.** The
   brief allows either. The file already owns the "mod portal" harness
   (`serve`, `portalCookie`, the `call` helper) and its portal route-gate
   table; a sibling file would have duplicated that harness. No existing test
   was modified except the `serve` helper gaining an optional `now`.
5. **`via` does not record the transport.** The brief tracks the transport for
   the CSRF decision, and says downstream consumers (`ownerOnly`,
   `authorOnly`, change-record `via`) must see the same result regardless of
   transport. `via` stays `"portal"`; adding a transport value would change
   the change-record format, which deliverable 4 and the hard constraints
   rule out.

## What was not touched

`PortalSessions` (storage, format, lifetime), the OAuth login flow
(`/portal/login`, `/portal/callback`), the portal page, the `/api/*` bot-key
semantics (`authorizedLocal`), `/api/events`, and every desktop surface. No
new runtime dependencies.
