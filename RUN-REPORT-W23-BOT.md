# Run report — Phase 2, Wave 2.3 (bot part): portal-session list + per-person revoke

Branch: `wave/phase2-23-session-revoke`, cut from `main` at `ab9fd10` (the
W2.2 merge). Brief: `BRIEF-PHASE2-W23-BOT.md`. This report is untracked, as
the brief asks. Nothing was pushed and no pull request was opened.

Commits on the branch (WIP; the coordinator pushes and merges):

| SHA | Milestone |
| --- | --- |
| `5b87081` | `PortalSessions.list()` / `deleteByUser()`, the two exact-path routes, store and HTTP tests, WIP row |
| `7fadc4e` | `collab/WIP.md` row updated to branch-complete / gates-recorded |

Files touched: `packages/bot/src/portal-sessions.ts` (+29 lines),
`packages/bot/src/http.ts` (+20 lines), `tests/portal-sessions.test.ts`
(+58 lines, 2 new tests), new `tests/phase2-w23-session-revoke.test.ts`
(4 tests), and one row in `collab/WIP.md`. No version bump, no changelog, no
control-plane change, no portal-page change.

---

## 1. What was built

### Store — `packages/bot/src/portal-sessions.ts`

```ts
list(nowMs: number): PortalSession[] {
  this.sweep(nowMs);
  return [...this.sessions.values()]
    .map((session) => ({ userId: session.userId, login: session.login, role: session.role, expiresAt: session.expiresAt }))
    .sort((a, b) => (a.login === b.login ? compare(a.userId, b.userId) : compare(a.login, b.login)));
}

deleteByUser(userId: string): number {
  let removed = 0;
  for (const [key, session] of this.sessions) {
    if (session.userId !== userId) continue;
    this.sessions.delete(key);
    removed += 1;
  }
  if (removed > 0) this.remember();
  return removed;
}
```

- `list` runs the class's existing `sweep(nowMs)` first (so an expired row is
  dropped and the sweep is persisted through the existing `remember()` path),
  copies each row into a plain `{ userId, login, role, expiresAt }` — the map
  key/`idHash` is never read — and sorts by `login` then `userId` using a
  plain code-unit comparator so the order does not depend on host locale.
- `deleteByUser` deletes every row whose `userId` matches, calls `remember()`
  only when something was removed, and returns the count. Zero is a normal
  return, not an error.
- `issue` / `read` / `delete` / `clear`, the file format, the 200-session cap,
  and expiry behavior are untouched.

### Routes — `packages/bot/src/http.ts`

Both are inside the bot-API-key-gated section and use **exact** `/api/*`
paths, the `/api/identity` posture. Neither is registered through `apiPath()`
(which would also expose it at `/portal/api/…`), and `sessions/revoke-all` is
unchanged.

```ts
if (method === "GET" && url.pathname === "/api/sessions") {
  sendJson(res, 200, { sessions: sessions.list(now()) });
  return;
}

if (method === "POST" && url.pathname === "/api/sessions/revoke") {
  const userId = typeof body.userId === "string" ? body.userId : "";
  if (!userId.trim()) {
    sendJson(res, 400, { error: "Name the person whose session to revoke." });
    return;
  }
  sessions.deleteByUser(userId);
  await sessions.whenSaved();
  sendJson(res, 200, { sessions: sessions.list(now()) });
  return;
}
```

- `GET /api/sessions` → `200 { sessions: [...] }` from `sessions.list(now())`.
- `POST /api/sessions/revoke { userId }` → `sessions.deleteByUser(userId)`,
  then `200 { sessions: [...] }` with the fresh list (same shape as GET).
  A missing/non-string/blank `userId` → `400 { error: "…" }`. An unknown user
  → `200` with the unchanged list.
- A portal session cookie cannot reach either route: the existing
  `url.pathname.startsWith("/api/") && !local` gate answers
  `401 {"error":"Missing bot API key."}` before the handlers. The routes are
  not under `/portal/api/`, so `/portal/api/sessions` and
  `/portal/api/sessions/revoke` fall through to the normal `404 Not found`.
- The POST route awaits `whenSaved()` after deletion, matching `revoke-all`,
  so the response reports after the write is queued to the same file path.

## 2. Tests

### Store level — `tests/portal-sessions.test.ts`

- **lists the live sessions sorted by login then user, never the id hash** —
  four issued sessions (two share `login: coolmod` for userIds `8`/`9`); an
  earlier-issued `ace` row expires before the list. Asserts exactly the three
  live rows in order (`coolmod` 8 then 9, then `examplechannel` 42), asserts
  each row's keys are exactly `expiresAt, login, role, userId` (no `idHash`),
  and re-opens the file to prove the sweep persisted.
- **deletes every session of one user, leaves the others, and reports the
  count** — user `8` holds two sessions, users `42` and `9` hold one each.
  `deleteByUser("8")` returns `2`; both of `8`'s cookies now read `null`; both
  other cookies still read; a repeat call and an unknown user both return
  `0`; a store re-opened on the same file lists the same post-revoke rows.

### HTTP level — `tests/phase2-w23-session-revoke.test.ts`

Follows the W2.1/`bot-http-api` fixture style: a real `startHttp` server, a
`createBot` fixture, and the portal-login walk to seed sessions. The test's
fetch handler can act as the moderator (`8`, `coolmod`) or as the broadcaster
(`42`, `examplechannel`), so two real sessions with two roles are issued
through the store.

- **lists every live portal session to the bot API key, with roles and no
  hash** — keyed `GET /api/sessions` returns both rows sorted by login, with
  `moderator`/`owner` roles and numeric `expiresAt`; the body has no `idHash`;
  both cookies still resolve at `/portal/api/state`.
- **revokes one person's sessions and leaves the other's** — keyed
  `POST /api/sessions/revoke { userId: "8" }` returns the remaining owner row;
  a follow-up `GET` is byte-for-byte the same list; the moderator's cookie now
  gets `401` from `/portal/api/state` and the owner's still gets `200`.
- **refuses a revoke without a usable userId and leaves the list alone** —
  `{}`, `{ userId: 8 }`, `{ userId: null }`, `{ userId: "" }` each get `400`
  with a string error; `{ userId: "404" }` gets `200` with the unchanged list,
  and a follow-up GET agrees.
- **refuses both routes without the key and from a portal session, and never
  exposes them on /portal/api** — no header, a wrong bearer, and a real portal
  session cookie each get `401 {"error":"Missing bot API key."}` on both
  routes; `GET /portal/api/sessions` and `POST /portal/api/sessions/revoke`
  with a valid cookie get `404`; the refused calls left the moderator's cookie
  valid.

## 3. Red check on base

The tests were written first and run against unmodified `ab9fd10`:

- `Test Files 2 failed (2)`, `Tests 5 failed | 3 passed (8)`.
- Store: `TypeError: saved.list is not a function` and
  `TypeError: saved.deleteByUser is not a function`.
- HTTP: keyed `GET /api/sessions` returned `404` where `200` was expected;
  the revoke test failed on the first `404`; the validation test reported
  `expected 404 to be 400`. The gating test was already green on base (the
  `/api` key gate and the portal 404s pre-exist), which is why 3 passed.

After the implementation, the same two files pass `8/8`.

## 4. Gate results (this checkout, 2026-12-30)

| Gate | Result |
| --- | --- |
| `npm run typecheck` | exit `0`, clean |
| `npm run typecheck:packages` | exit `0`, clean |
| `npm run lint` | exit `0`; **134 warnings, 0 errors** (ratchet 136; no new warnings) |
| `npm test` | **4,331 passed, 1 failed** in 4,332 tests (360/361 files) |

The single suite failure is the known local-environment `rvc-helper` failure:

```
tests/rvc-helper.test.ts > character voice helper > does not wire the helper into speech or the page
TypeError: unsupported operand type(s) for |: 'type' and 'NoneType'
```

`python3 --version` here is `3.9.6`, so the helper's own `str | None` syntax
cannot import. I reproduced it on unmodified `main`: a temporary detached
worktree at `ab9fd10` ran `npx vitest run tests/rvc-helper.test.ts` and failed
the same assertion (`1 failed | 35 passed (36)`, same TypeError). The branch
also has no diff under `helper/` (`git diff --stat ab9fd10 -- helper/` is
empty). The worktree was removed afterwards. The other known flakes named in
the brief (widget-registry Puppeteer, rvc-runtime download-progress) did not
appear in this run.

## 5. Interpretation choices

- **Blank `userId` is a 400, not an unknown user.** The brief says a
  missing/non-string `userId` is a 400. I treated `""`/whitespace-only as
  missing as well; the deletion itself still uses the exact string supplied
  (no trimming of the id), so a real id can never be silently altered.
- **`list` order is code-unit, not `localeCompare`.** The only stated
  contract is login-then-userId; a locale-aware compare could reorder
  non-ASCII logins between hosts, so a small `<`/`>` comparator keeps it
  deterministic.
- **`list` copies rows.** Returning the map's objects would hand callers the
  class's internal values; fresh objects carry only the four public fields and
  make an accidental `idHash` leak impossible.
- **The revoke response waits for `whenSaved()`.** `deleteByUser` itself is
  sync and persists through `remember()`; the route awaits the same save queue
  that `revoke-all` awaits, so the 200 means the write is queued on the
  existing path. The store method still works without a file (memory-only),
  exactly like the rest of the class.
- **The route-table test is untouched.** It scans only
  `method === "POST" && apiPath(url, "…")` registrations, so these exact-path
  routes are correctly outside the portal write-gate table; the full suite
  confirms it still finds every portal route.
- **No `ownerOnly()`/`authorOnly()` was added.** The bot API key is the
  owner's credential and already gates the whole `/api/` prefix; the brief's
  posture is "key-gated", and the W2.1 `/api/identity` route has the same
  shape. Nothing here grants or checks Twitch moderator status.
