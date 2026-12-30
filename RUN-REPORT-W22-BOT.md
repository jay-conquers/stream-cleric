# Run report — Phase 2, Wave 2.2 (bot part): Twitch login HTTP routes

Branch: `wave/phase2-22-twitch-login-routes`, cut from `main` at `04f42aa`
(the W2.1 merge). Brief: `BRIEF-PHASE2-W22-BOT.md`. This report is untracked,
as the brief asks. Nothing was pushed and no pull request was opened.

Commits on the branch (all WIP; the coordinator pushes and merges):

| SHA | Milestone |
| --- | --- |
| `e2d2a95` | The route trio `POST /api/twitch/login\|logout\|cancel` + the new test file |
| `4be8595` | `collab/WIP.md` row for this branch |

Files touched: `packages/bot/src/http.ts` (+15 lines, no other edit) and new
`tests/phase2-w22-twitch-login.test.ts` (5 tests), plus one row in
`collab/WIP.md`. No service method, signature, snapshot field, or portal route
changed. No version bump, no changelog, no control-plane change.

---

## 1. What was built

Three exact-path routes in `packages/bot/src/http.ts`, immediately after the
YouTube login trio (`/api/youtube/login|logout|cancel`) and before the
`/api/extras` block:

```ts
if (method === "POST" && url.pathname === "/api/twitch/login") {
  await service.startLogin();
  sendJson(res, 200, snapshotForRequest());
  return;
}
if (method === "POST" && url.pathname === "/api/twitch/logout") {
  service.logout();
  sendJson(res, 200, snapshotForRequest());
  return;
}
if (method === "POST" && url.pathname === "/api/twitch/cancel") {
  service.cancelLogin();
  sendJson(res, 200, snapshotForRequest());
  return;
}
```

They are one-for-one mirrors of the YouTube handlers:

| Twitch route | Service call (pre-existing) | YouTube mirror |
| --- | --- | --- |
| `POST /api/twitch/login` | `await service.startLogin()` | `startYoutubeLogin()` |
| `POST /api/twitch/logout` | `service.logout()` | `logoutYoutube()` |
| `POST /api/twitch/cancel` | `service.cancelLogin()` | `cancelYoutubeLogin()` |

Each answers `200` with `snapshotForRequest()` — the same bot snapshot every
other `/api` write returns. For these paths that is `service.snapshot(port)`
(the desk copy), because `snapshotForRequest()` only switches to the portal
copy under `/portal/api/`.

### Route placement and the gate

The handlers sit inside the bot-API-key-gated section, after the
`authorizedLocal(req, service.apiKey())` / `portalSession` block:

- They are exact `/api/*` paths, like `/api/identity` and `/api/accounts`, and
  are not under `/portal/api/`. The prefix check
  `else if (url.pathname.startsWith("/api/") && !local)` answers
  `401 {"error":"Missing bot API key."}` before any handler runs, so a portal
  session cookie (owner or moderator) never reaches them. Same posture as the
  YouTube trio and `/api/identity`.
- No `ownerOnly()` / `authorOnly()` check was added — the YouTube trio has none
  either, and the brief says mirror it one-for-one.

### Error propagation

`startLogin()` throws when no Twitch client id is configured
(`Add the Twitch client ID in … settings first.`), and `startDevice` can throw a
`DomainError` when Twitch refuses. Neither is caught in the route: they surface
through the server's existing top-level catch — a `DomainError` answers with its
own status/message, anything else becomes the generic
`500 {"error":"Bot request failed."}` with the redacted detail in the operator
log. No handling was added, per the brief. In hosted mode the client id is
provisioned by env (W2.1), so this path is not expected there.

## 2. Tests — `tests/phase2-w22-twitch-login.test.ts`

Written in the `bot-http-api.test.ts` / W2.1 style: a real HTTP server from
`startHttp`, the `createBot` fixture, the `Authorization: Bearer <apiKey>`
header, and the fixture's `fetchImpl` seam (`tests/helpers/fetch-router.ts`).
The Twitch device endpoints are stubbed the way the platform tests stub Twitch:

- `POST https://id.twitch.tv/oauth2/device` → `{ device_code, user_code:
  "ABCD1234", verification_uri: "https://www.twitch.tv/activate",
  expires_in: 1800, interval: 0 }`.
- `POST https://id.twitch.tv/oauth2/token` with
  `grant_type=urn:ietf:params:oauth:grant-type:device_code` →
  `400 { message: "authorization_pending" }`, so the login stays pending and
  the `login` prompt remains in the snapshot instead of completing behind the
  assertion. `interval: 0` keeps that poll loop off a real 5-second timer; the
  fixture cancels any in-flight login in `afterEach` before `stop()`.

Tests:

1. **Keyed `POST /api/twitch/login` answers 200 with the prompt.** The snapshot's
   `login` carries the stubbed `userCode`, `verificationUri`, and a numeric
   `expiresAt`; the rest of the snapshot is the normal shape
   (`channelLogin`, `broadcasterId`); and exactly one device-code request was
   made, with the configured client id. Proves the route drives the real
   service into the device grant.
2. **`POST /api/twitch/cancel` after a start** answers 200 and the returned
   snapshot has `login: null`; a follow-up keyed `GET /api/state` agrees.
3. **`POST /api/twitch/logout`** on a fixture that has bot tokens answers 200
   with `botLogin: null, login: null`, deletes `bot-tokens.json`, and never
   touches the device endpoint. (Added beyond the brief's list of four: the
   third route would otherwise have no test. See "interpretation choices".)
4. **No key and a wrong bearer** both get
   `401 {"error":"Missing bot API key."}` on `POST /api/twitch/login`, and no
   login is started: the keyed `GET /api/state` still shows `login: null` and
   the device endpoint was never called.
5. **A real portal session cookie** — obtained by walking
   `/portal/login` → `/portal/callback` with the portal OAuth/Helix stubs —
   gets the same `401 {"error":"Missing bot API key."}` on
   `POST /api/twitch/login`; the keyed snapshot still shows `login: null` and
   the device endpoint was never called.

**Red on base.** With `packages/bot/src/http.ts` reverted to `04f42aa` and only
this test file present: **3 failed / 2 passed (5)**. The failures are tests 1,
2, and 3 — the routes that do not exist on base (a POST to an unknown path is
404, so no login starts and the snapshot never changes). Tests 4 and 5 pass on
base because they assert the pre-existing `/api/*` key gate, which is exactly
the posture this wave reuses. On the branch all 5 pass.

## 3. Interpretation choices

- **Portal-session proof asserts the key gate, not a "not found".** Test 5 shows
  the cookie request answers `401 Missing bot API key.` — the same answer
  `/api/identity` gives — rather than merely "not 200". That is the existing
  gate, unchanged.
- **Logout test added.** The brief enumerates four tests and says "Nothing
  else", but the third route (`logout`) had no test in that list. I added one
  that only asserts the route's mirror behaviour (200 + snapshot + tokens
  cleared); no new production behaviour. Flagged here for the audit.
- **`interval: 0` in the device stub.** The existing `bot-http-api.test.ts`
  device stub uses `interval: 0` and completes the login; here the token
  endpoint stays `authorization_pending` so the prompt persists. That keeps the
  test deterministic without fake timers, and `afterEach` cancels the loop so no
  timer or fetch outlives the test.
- **No `via` / change-log entry.** `startLogin`, `logout`, and `cancelLogin`
  take no `via` (same as their YouTube counterparts); the routes inherit that
  and write no `bot-changes.json` row.
- **No new snapshot field.** The prompt already travels as `login`
  (`TwitchSession.loginPrompt()` → `BotSnapshot.login`); nothing was added.

## 4. Gates

Environment: this Mac checkout, repo `npm` scripts (`package.json`).

| Gate | Result |
| --- | --- |
| `npm run typecheck` | clean, exit 0 |
| `npm run typecheck:packages` | clean, exit 0 |
| `npm run lint` (`oxlint --max-warnings 136`) | exit 0 — **134 warnings**, unchanged from base (the first draft of the new test tripped `unicorn(no-useless-fallback-in-spread)`; the header merge was rewritten to `Object.assign` and the count is back to base) |
| `npm test` (full suite) | **4,325 passed / 1 failed / 4,326 total; 360 test files (359 passed, 1 failed)**, exit 1 |

The one failure is the brief-named local-environment one, verified on unmodified
`main` at `04f42aa` (separate worktree, `node_modules` symlinked, only that file
run):

- `tests/rvc-helper.test.ts > character voice helper > does not wire the helper
  into speech or the page` — `helper/rvc/rvc_errors.py:8: TypeError: unsupported
  operand type(s) for |: 'type' and 'NoneType'` (PEP 604 syntax under the Mac's
  Python 3.9), at `tests/rvc-helper.test.ts:1395:59`. **Identical traceback on
  base (1 failed / 35 passed there).** Untouched by this wave.

The second brief-named known failure (`tests/widget-registry.test.ts`, the
macOS Puppeteer waiver) **did not fail in this run** — it passed, so no waiver
was needed.

Suite arithmetic versus the W2.1 branch: 4,321 + 5 new tests = 4,326, with the
same single environmental failure and no regression.

## 5. Not in this wave (confirmed untouched)

No service method, signature, or `BotSnapshot` field changed; no portal route or
portal page; no control-plane change; no version bump, changelog, or release pin;
no push and no PR. The `collab/WIP.md` row stays until the coordinator merges;
no `HANDOFF.md` entry was added because the change is not merged.
