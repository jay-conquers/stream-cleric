# BRIEF — Phase 2, Wave 2.3 (bot part): portal-session list + per-person revoke

Repo: stream-cleric (this checkout). Branch: `wave/phase2-23-session-revoke`,
cut from `main` at `ab9fd10` (the W2.2 merge). Control-plane half of W2.3 is
a separate brief in the control-plane repo; this brief is bot-only.

## Why

R21 (mod access roles) needs the Cantrip owner portal to show who holds a
bot-portal session and to revoke one person's access. The bot's portal
sessions (`packages/bot/src/portal-sessions.ts`) are hash-keyed rows
(`{ userId, login, role, expiresAt }`) with `issue` / `read` / `delete(id)` /
`clear()` — but no way to **list** them or to delete **by user**. The only
HTTP surface is `sessions/revoke-all` (http.ts ~381). This wave adds the
two store methods and a key-gated read/revoke pair for the control plane.
Enforcement does not change: roles are still derived at portal login, and
nothing here grants or checks Twitch moderator status.

**Ruled posture (do not widen):** the Cantrip portal is owner-only; mods
keep using this bot portal. These routes are for the control plane's owner
surface only — exact `/api/*` paths, never `/portal/api/*`.

## Build

### 1. `PortalSessions` (packages/bot/src/portal-sessions.ts)

- `list(nowMs: number): PortalSession[]` — sweep expired entries first
  (the class's existing sweep semantics), then return the live sessions as
  plain `{ userId, login, role, expiresAt }` values (never the idHash),
  sorted by `login` (then `userId`) so callers and tests are deterministic.
- `deleteByUser(userId: string): number` — delete every session whose
  `userId` matches; persist via the existing `remember()` path when
  anything was removed; return how many were removed (0 is a normal
  outcome, not an error).

No change to `issue` / `read` / `delete` / `clear`, the file format, the
200-session cap, or expiry behavior.

### 2. HTTP routes (packages/bot/src/http.ts)

In the bot-API-key-gated section, exact paths (the `/api/identity`
posture — a portal session must not reach them):

- `GET /api/sessions` → 200 `{ sessions: [...] }` from `sessions.list(...)`
  (the `sessions` store is already in scope in `startHttp` — the
  revoke-all handler uses it).
- `POST /api/sessions/revoke` with JSON body `{ userId: string }` →
  `sessions.deleteByUser(userId)` → 200 `{ sessions: [...] }` (the fresh
  list, same shape as GET). A missing/non-string `userId` → 400 with a
  short error body. An unknown userId → 200 with the unchanged list.

Do not add these under `/portal/api/` and do not change
`sessions/revoke-all`.

## Tests

Store level (the existing portal-sessions test file's style — find it):
- `list()` returns live sessions only (an expired row is swept and absent),
  carries no `idHash`, and is sorted.
- `deleteByUser` removes only that user's sessions (two users, one with two
  sessions: both of theirs go, the other user's stays), returns the count,
  and a repeat call returns 0. Persistence: a store re-opened on the same
  file sees the post-revoke list.

HTTP level (bot-http-api / W2.1 test style; seed sessions by issuing
through the store the fixture exposes, or via the portal-login walk the
W2.1 tests use — follow the fixture's existing seams):
- Keyed `GET /api/sessions` lists the seeded sessions with roles.
- Keyed `POST /api/sessions/revoke { userId }` removes that user; the
  response list and a follow-up GET agree; the other user remains.
- Revoke with a missing userId → 400; unknown userId → 200 unchanged.
- No key → 401 on both routes; a real portal session cookie → 401 on both
  routes (it is not a `/portal/api/` surface).

## Gates

- `npm run typecheck`, `npm run typecheck:packages`: clean.
- `npm run lint`: no new warnings over base (134).
- `npm test`: full suite. Known local-environment failures (rvc-helper
  Python 3.9; widget-registry Puppeteer waiver; the rvc-runtime
  download-progress timing flake) are pre-existing — verify any failure
  you see reproduces on unmodified main and say so in the report.
- New tests red on base where they assert new behavior (store methods
  don't exist there; say how the red-check presented).

## Working agreements

- WIP commits at milestones. Do NOT push, do NOT open a PR — the
  coordinator audits, pushes, and merges.
- No version bump, no changelog, no control-plane changes, no portal-page
  changes.
- Write `RUN-REPORT-W23-BOT.md` (untracked, repo root): what was built,
  test list, exact gate results, interpretation choices.
