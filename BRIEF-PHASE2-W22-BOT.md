# BRIEF — Phase 2, Wave 2.2 (bot part): Twitch login HTTP routes

Repo: stream-cleric (this checkout). Branch: `wave/phase2-22-twitch-login-routes`,
cut from `main` at `04f42aa` (the W2.1 merge). Control-plane half of W2.2 is a
separate brief in the control-plane repo; this brief is bot-only.

## Why

The hosted owner portal (control plane) drives the bot's Twitch device-code
login over the bot HTTP API. The service already has the whole flow —
`BotService.startLogin()` / `cancelLogin()` / `logout()` (service.ts ~207-220)
driving the Twitch session's device-code grant, with the pending prompt
(`{ userCode, verificationUri, expiresAt }`) already carried in the snapshot
as `login` — but unlike YouTube it has **no HTTP routes**. YouTube has the
trio (`POST /api/youtube/login|logout|cancel`, http.ts ~345-360); Twitch has
none. This wave adds the mirror trio. Nothing else.

## Build (packages/bot/src/http.ts)

Beside the YouTube login routes, in the same bot-API-key-gated section
(after the `authorizedLocal` gate, NOT under `/portal/api/`), exact paths,
snapshot responses, mirroring the YouTube handlers one-for-one:

- `POST /api/twitch/login` → `await service.startLogin();` → 200 snapshot.
- `POST /api/twitch/logout` → `service.logout();` → 200 snapshot.
- `POST /api/twitch/cancel` → `service.cancelLogin();` → 200 snapshot.

No new service methods, no signature changes, no portal routes. A portal
session must not reach these (they are `/api/*` exact paths; the existing
gate answers 401 for non-local callers — same posture as `/api/identity`).

Note: `startLogin()` throws when no Twitch client id is configured
("Add the Twitch client ID in … settings first."). Let that propagate the way
other route errors do; do not add handling. In hosted mode the client id is
provisioned by env (W2.1).

## Tests (new file or the W2.1 file's style — tests/phase2-w22-twitch-login.test.ts)

In the `bot-http-api.test.ts` / W2.1 style (real HTTP server, createBot
fixture, `Authorization` header; stub the Twitch device endpoints the way
existing tests stub platform HTTP — find the fixture's fetch seam):

1. With a client id configured and the device endpoint stubbed to issue a
   code: keyed `POST /api/twitch/login` answers 200 and the response
   snapshot's `login` carries the stubbed `userCode` and `verificationUri`.
2. `POST /api/twitch/cancel` after a login start: 200, snapshot `login` is
   null.
3. No key and wrong key: 401 `{"error":"Missing bot API key."}` on
   `/api/twitch/login`, and no login is started (snapshot via a keyed GET
   shows `login: null`).
4. A real portal session cookie gets 401 on `POST /api/twitch/login`
   (reuse the W2.1 test's portal-login walk).

## Gates

- `npm run typecheck`, `npm run typecheck:packages`: clean.
- `npm run lint`: no new warnings over base (136 cap; base is 134).
- `npm test`: full suite. The two known local-environment failures
  (rvc-helper Python 3.9; widget-registry Puppeteer macOS waiver) are
  pre-existing — verify any failure you see reproduces on unmodified main
  and say so in the report.
- New tests red on base where they assert new behavior.

## Working agreements

- WIP commits at milestones on the branch. Do NOT push, do NOT open a PR —
  the coordinator audits, pushes, and merges.
- No version bump, no changelog, no control-plane changes.
- Write `RUN-REPORT-W22-BOT.md` (untracked, repo root): what was built, the
  route placement, test list, exact gate results, interpretation choices.
