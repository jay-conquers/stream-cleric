# BRIEF — Phase 5 Wave 5.1: Connect flow, grant custody, hosting card (stream-cleric)

You are building in the stream-cleric repo (Electron desktop app), on branch
`wave/phase5-51-connect` (already checked out at main `3e8d2a2`). Design source:
`phase5-design-breakdown.md` §3.1–3.3 (coordinator's copy is in the goal's
hidden_files; the operative requirements are restated here in full).

## What this wave ships

The desktop's door to Cantrip hosting: a typed API client, device-grant
connect flow, sealed on-machine grant custody, and the "Stream Cleric hosting"
Settings card. No jobs, no pool, no uploads in this wave.

## Server contracts (verified against the shipped control plane — use exactly)

- `POST /device/code` body `{ install_label?: string }` →
  `{ device_code, user_code, expires_in: 600, verification_url }`.
- `POST /device/token` body `{ device_code }` → one of:
  `{ status: "pending" }`, `{ status: "expired" }`,
  `{ status: "approved", refresh_token, grant_id, scopes }`,
  `{ status: "delivered" }` (token already picked up — treat as an error state
  for this install: "that code was already used").
  (Verify the exact field names against the control-plane source if you have
  it; if a field differs, follow the server and note it in your run report.)
- `POST /grants/token` body `{ refresh_token }` →
  `{ access_token, expires_in: 900, scopes }`; unknown/revoked/expired refresh
  token → 401.
- `GET /grants/me/subscription` with `Authorization: Bearer <access_token>` →
  subscription summary object (tier/status fields; a `counts` field may be
  added by a later server wave — treat counts as OPTIONAL: display when
  present, hide when absent; never call `/account/counts`, it is session-only
  and will 401 for a grant).
- Scopes are exactly: `jobs:submit`, `pool:sync`, `subscription:read`,
  `jobs:results`.
- Error responses are JSON `{ error: "<code>" }` with an HTTP status. Surface
  the server's code verbatim in typed errors; do not paraphrase codes away.

## Deliverables

1. **Grant custody** — add `cantrip-grant.json` to `SECRET_FILE_NAMES` in
   `src/shared/secret-vault.ts`. New module `src/main/cantrip/grant-store.ts`:
   load / save / clear a grant record
   `{ refreshToken, grantId, installName, scopes, linkedAt }` through the
   vault's whole-file discipline. Study how an existing credential file (e.g.
   the Twitch/YouTube token stores) is read and written through
   `jsonTextForDisk` / `openStoredSecret` and mirror it, including locked-vault
   behavior: if the file is sealed and the OS key store is unavailable,
   surface the vault's refusal — never overwrite a sealed file with plaintext.
   The grant record must never appear in settings JSON, logs, manifests, or
   any MCP surface. Link state is NOT a Settings slice — do not add one.
2. **API client** — `src/main/cantrip/client.ts`. Base URL: env override
   `CANTRIP_API_URL` when set, else the shipped constant
   `https://api.cantriplabs.com` (one named constant, deployment-owned).
   Injectable `fetch` (house test pattern). Methods for the four routes above.
   An access-token manager: in-memory cache only, refresh via
   `/grants/token` when expired or within 30 s of expiry, single-flight
   (concurrent callers share one exchange). The client imports nothing from
   the platform-token stores, the Ask/LLM key stores, or settings — custody
   by construction.
3. **Connect service** — `src/main/cantrip/service.ts` (name may follow house
   composition if a better-fitting home exists; keep the cantrip/ folder).
   State machine: `unlinked`, `awaiting-approval { userCode, expiresAt }`,
   `linked { installName, scopes, linkedAt }`, plus a transient `notice`
   (e.g. revoked/expired explanation) the card can show once.
   - `beginConnect()`: POST /device/code with a default install label (the
     machine's hostname is fine); validate `verification_url` BEFORE opening:
     must be `https:` (allow `http:` only when the base URL itself is a
     loopback dev override) AND its origin must equal the configured base
     URL's origin — otherwise refuse and surface the refusal, never open it.
     Open via the injected browser opener (the runtime's openExternal path).
     Poll `/device/token` every ~3 s until approved / expired / cancelled;
     the 10-minute window is a hard stop. On approved: save the grant, state
     linked. On delivered: error notice "that code was already used — start
     again".
   - `disconnect()`: clear the grant file and in-memory tokens → unlinked.
     Local and total; no server call (server-side revocation lives on the
     account page by ruling).
   - `status()`: current state; when linked, also the subscription summary
     (via a fresh access token). A definitive 401 from `/grants/token` means
     the grant is gone server-side: clear the stored grant and set the notice
     "This install was disconnected from the Cantrip account." Network
     failures are NOT revocation: keep the grant, report `reachable: false`.
   - Compose the service in the app runtime the way peer services are
     composed (follow the highlights/accounts wiring).
4. **IPC** — `src/main/ipc/cantrip.ts`, registered in `src/main/ipc/register.ts`:
   channels for status / beginConnect / cancelConnect / disconnect (and a
   dismissNotice if you keep notices). Validate all renderer-supplied args
   with the `ipc-args.ts` discipline. Extend the renderer's typed bridge the
   same way existing channels are exposed (follow the highlights/accounts
   pattern end to end: main handler, preload/bridge typing, renderer call).
5. **Hosting card** — `src/renderer/components/settings/HostingSection.tsx`,
   registered as a Settings section in `SettingsView.tsx` (follow how
   AccountsSection/HighlightsSection register, including the section-id union
   and any settings-form plumbing). Title: "Stream Cleric hosting".
   - Unlinked: one plain line — hosted highlights processing on Cantrip's
     computers, your recordings' segments only, platform logins never leave
     this PC — plus a **Connect** button.
   - Awaiting approval: the user code large and copyable, "Enter this code on
     the Cantrip page that just opened in your browser", a waiting indicator,
     and Cancel.
   - Linked: install name, linked date, scopes in plain words (e.g. "Can run
     highlight jobs, sync your pool, read your plan"), plan tier/status from
     the subscription summary, counts remaining ONLY when the summary carries
     them, an unreachable note when `reachable: false`, the revocation notice
     when set, and **Disconnect** behind a confirm whose copy says:
     disconnecting removes Cantrip access from this PC; hosted jobs already
     running still finish; you just can't start new ones from here.
   - No other renderer surface changes in this wave. An unlinked install must
     look exactly like the shipped app plus this one card.
6. **Tests** (vitest, house style, colocated per repo convention):
   - client: request URLs/bodies/headers for all four routes; assert bodies
     contain exactly the specified fields (no extras); error mapping carries
     the server code.
   - token manager: cache hit, refresh near expiry, single-flight under
     concurrency, 401 propagation.
   - connect service: pending→approved happy path (grant saved), expired,
     delivered, cancel mid-poll, verification-URL validation (off-origin and
     non-https refused, never opened), revocation clears grant + sets notice,
     network failure keeps grant + `reachable: false`.
   - grant store: save/load round-trip through the vault discipline, clear
     removes the file, locked-vault refusal surfaces.
   - IPC arg validation for the new channels.
   Use a fake fetch and a temp-dir vault; no real network, no real keychain.

## Hard rules (stop and report if any seems to block you — do not work around)

- Platform credentials/tokens and the user's LLM key never leave the machine;
  this client never reads them.
- The refresh token lives only in the sealed vault file — never in settings,
  logs, test fixtures with real values, or error messages.
- No Settings slice for Cantrip state. No MCP changes. No new dependencies
  without flagging them in the run report (prefer none).

## Gates (run all, report results in the run report)

`npm run build` · `npm run typecheck` · `npm run lint` (baseline
`--max-warnings 136` — do not raise it) · `npm test` (full suite; report the
passing count and any failures verbatim).

## Working rules

- Commit WIP at milestones on `wave/phase5-51-connect`. Do NOT push and do
  NOT open a pull request — the coordinator audits, pushes, and opens the PR.
- Write a run report to `RUN-REPORT-PHASE5-W51.md` in the repo root:
  what shipped (files + behavior), any place you deviated from this brief and
  why, the exact server field names you coded against, gate results with test
  counts, and anything the coordinator should check closely.
- If the server contract differs from §"Server contracts" above in a way that
  changes behavior, follow the server, note it prominently in the run report.
