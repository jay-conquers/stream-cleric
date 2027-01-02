# Run report — Phase 5 Wave 5.1: Connect flow, grant custody, hosting card

Branch: `wave/phase5-51-connect` (base `3e8d2a2`). Not pushed. No pull request opened.
WIP commits:

- `d895171` — client, sealed grant store, connect service, IPC, hosting card, tests.
- `0322055` — external-opener allowlist integration for the verified Cantrip page; WIP claim.

## What shipped

### Grant custody

- `src/shared/secret-vault.ts` — `cantrip-grant.json` is now in `SECRET_FILE_NAMES`, so the whole file is sealed with the OS key store when one is available.
- `src/shared/config-guard.ts` — the file has a human label for vault/corruption notices.
- `src/main/cantrip/grant-store.ts` (new) — `CantripGrantStore` loads, saves, and clears `{ refreshToken, grantId, installName, scopes, linkedAt }` through the house `ConfigGuard` / `writePrivateJson` discipline (`jsonTextForDisk`, `openStoredSecret`, durable private writes).
  - A sealed file this process cannot open returns no grant and exposes the vault's refusal through `notice()`.
  - `save()` refuses through `assertCanReplace` and `writePrivateJson`'s `refuseLockedSecret`, so a sealed file is never replaced with plaintext.
  - `clear()` removes the file when the guard permits deletion; a sealed file the guard marks blocked stays in place and its refusal is surfaced, matching the Kick/Twitch house pattern.
  - The grant record is never written to settings, logs, manifests, or any MCP surface. No Cantrip Settings slice was added.

### API client

- `src/main/cantrip/client.ts` (new):
  - One deployment-owned constant `CANTRIP_API_URL = "https://api.cantriplabs.com"`; `CANTRIP_API_URL` env override wins when set.
  - Injectable `fetch`; methods for `POST /device/code`, `POST /device/token`, `POST /grants/token`, and `GET /grants/me/subscription`.
  - Non-2xx answers become `CantripApiError` with the HTTP status, route, and the server's `{ error }` code verbatim.
  - `CantripTokenManager` keeps access tokens in memory only, refreshes when expired or within 30 s of expiry, and single-flights concurrent callers for the same refresh token. A 401 clears the cache and propagates.
  - Imports only `src/shared/cantrip.ts`; it imports no platform token store, no Ask/LLM key store, and no settings module.

### Connect service

- `src/main/cantrip/service.ts` (new) — `CantripService`:
  - States: `unlinked`, `awaiting-approval { userCode, expiresAt, verificationUrl }`, `linked { installName, scopes, linkedAt, subscription, reachable }`, plus a one-shot `notice`.
  - `beginConnect()` uses the machine hostname as the default install label, validates the verification URL before opening it, opens it through the injected browser opener, then polls `/device/token` about every 3 s. The approval window is hard-capped at 600 s.
  - Approved: saves the grant through the vault, starts linked. Delivered: `That code was already used — start again.` Expired: `That code expired. Start again.`
  - `cancelConnect()` stops the poll and saves nothing. `disconnect()` clears the grant and in-memory tokens locally with no server call.
  - `status()` reads the subscription summary through a fresh access token when linked. A 401 from `/grants/token` clears the stored grant and sets `This install was disconnected from the Cantrip account.`; a network failure keeps the grant and reports `reachable: false`.
- `src/main/runtime-core.ts`, `src/main/runtime.ts` — the runtime keeps the injected `openExternal` and composes `CantripService` lazily the same way Highlights is composed. `Runtime.stop()` stops a pending poll.
- `src/main/browser.ts` — the runtime's `openExternal` path runs `assertAllowedExternal`. It now also accepts exactly the page the connect service already validated, using the same shared `verificationUrlProblem` rule against `CANTRIP_API_URL`. This file was not named in the brief but was necessary for the required opener path; it is a main-process change, not a renderer change.

### IPC and bridge

- `src/main/ipc/cantrip.ts` (new) and `src/main/ipc/register.ts` — channels:
  - `app:cantrip-status`
  - `app:cantrip-begin-connect` (optional install label, validated)
  - `app:cantrip-cancel-connect`
  - `app:cantrip-disconnect`
  - `app:cantrip-dismiss-notice`
- `src/main/ipc-args.ts` — `asCantripInstallLabel` trims, refuses non-strings, and caps the label at 80 characters. The renderer sends no label, so the hostname default applies.
- `src/shared/api.ts`, `src/preload/index.ts` — typed bridge methods for all five channels.

### Settings card

- `src/renderer/components/settings/HostingSection.tsx` (new) — Settings section id `hosting`, label/title **Stream Cleric hosting**. It renders:
  - Unlinked: the one plain line (hosted highlights processing on Cantrip's computers, recordings' segments only, platform logins never leave this PC) and **Connect**.
  - Awaiting: the user code large and copyable, "Enter this code on the Cantrip page that just opened in your browser", a waiting indicator, and **Cancel**.
  - Linked: install name, linked date, scopes in plain words, plan tier/status, counts only when the summary carries numeric counts, an unreachable note when `reachable: false`, the notice with **Dismiss**, and **Disconnect** behind a confirm with the exact requested copy.
  - While awaiting, the card refreshes status every 3 s so approval/expiry shows without a manual reload.
- `src/renderer/settings-form.ts`, `src/renderer/components/SettingsView.tsx` — the section is registered in the nav and page order; no other renderer surface changed.
- `src/renderer/styles.css` — only hosting-card styling (large user code, notice/plan spacing).

### Tests

New files (37 tests, all passing):

- `tests/cantrip-client.test.ts` — URLs, methods, exact request bodies, headers, error-code mapping, base-URL override, token cache, near-expiry refresh, single-flight, 401 propagation, clear.
- `tests/cantrip-grant-store.test.ts` — vault round trip, private mode, clear, locked-file refusal with a wrong key and with no key store.
- `tests/cantrip-service.test.ts` — pending→approved happy path with grant saved, expired, delivered, cancel mid-poll, off-origin/non-https verification refusal (never opened), loopback development allowance, revocation clears grant + sets notice, network failure keeps grant + `reachable: false`, local disconnect, and the verification-URL rule directly.
- `tests/cantrip-ipc.test.ts` — install-label argument validation.
- `tests/cantrip-hosting-card.test.ts` — all three card states, plain-word scopes, optional counts, unreachable note, notice.

Existing tests updated only for the new surface:

- `tests/window-ipc.test.ts` — new `cantrip` channel group; total channel count 245 → 250.
- `tests/settings-screen.test.ts` — the source list includes the new section component.
- `tests/secrets.test.ts` — the external-opener allowlist accepts the configured Cantrip verification origin and refuses another origin/insecure page.

All use a fake fetch and temp-dir vault. No real network and no real keychain.

## Server field names coded against

The control-plane source is not present in this repository, so these were coded exactly from the brief and were not independently re-verified:

- `POST /device/code` request `{ install_label?: string }`.
- `POST /device/code` response `{ device_code, user_code, expires_in, verification_url }`.
- `POST /device/token` request `{ device_code }`.
- `POST /device/token` response `{ status: "pending" | "expired" | "delivered" }` or `{ status: "approved", refresh_token, grant_id, scopes }`.
- `POST /grants/token` request `{ refresh_token }`.
- `POST /grants/token` response `{ access_token, expires_in, scopes }`; 401 when unknown/revoked/expired.
- `GET /grants/me/subscription` response uses top-level `tier`, `status`, and optional `counts`.
- Errors are `{ error: "<code>" }`; the code is carried verbatim in `CantripApiError.code` and included in its message.

The client maps wire snake_case to camelCase internally; the request bodies on the wire contain only the fields listed above.

## Deviations from the brief

1. **`src/main/browser.ts` was changed.** The brief says to open the verification page through the runtime's `openExternal` path. That path calls `assertAllowedExternal`, which refused the Cantrip page. The allowlist now accepts exactly the page the connect service itself validates, via the shared `verificationUrlProblem` rule against the configured base URL. It does not broadly allow arbitrary external URLs.
2. **The access-token manager lives in `client.ts`.** The brief allowed this; it is exported as `CantripTokenManager`.
3. **`disconnect()` under a locked vault.** Normal grants are deleted. If the vault file is sealed and the OS key store cannot open it, the house `ConfigGuard` rule leaves the file in place and the card shows the vault refusal instead of deleting a file the process cannot read.
4. **Counts display is generic.** Any numeric entries in `counts` render as "`<Label>: N remaining`"; absent or non-numeric counts are hidden. If the later server wave nests counts (for example `{ jobs: { remaining: 3 } }`), this wave would hide them and the renderer should be extended then.
5. **Approval window cap.** The service honors the server's `expires_in`, but caps it at 600 s even if a server sends a longer lifetime.
6. **Optional install label on IPC.** `app:cantrip-begin-connect` accepts an optional validated label for tests/development. The card sends nothing, so the hostname default is used.
7. **Existing test updates** for the new section/channel count are listed above; no behavior was changed to make them pass.

## Gate results

Run on the final tree:

- `npm run build` — exit 0.
- `npm run typecheck` — exit 0, clean.
- `npm run typecheck:packages` — exit 0, clean.
- `npm run lint` — exit 0; **136 warnings, 0 errors** (at the 136 ratchet, not raised).
- `npm test` — **4,415 passed / 1 failed (4,416 total)**. The one failure is the standing waived macOS browser flake, verbatim:

```
FAIL  tests/widget-registry.test.ts > widget registries > checks, reviews, and confirms from the library in a browser
TimeoutError: Waiting failed: 30000ms exceeded
```

All 37 new Cantrip tests pass.

## What the coordinator should check closely

1. **The `browser.ts` allowlist addition.** Confirm you are comfortable with the runtime opener accepting the verified Cantrip origin (or say if you want a dedicated Cantrip opener instead).
2. **Server field names.** No control-plane source was available here; confirm `verification_url`, `grant_id`, and the subscription `tier`/`status`/`counts` names against the shipped control plane.
3. **Counts shape.** If the later server wave defines nested counts, the card needs a follow-up renderer change.
4. **Locked-vault disconnect.** Confirm the house rule (leave a sealed unreadable file in place) is the desired behavior for `disconnect`.
5. **No Settings slice / no MCP changes.** Nothing in `settings.json` or the MCP surface stores or exposes Cantrip link state.
