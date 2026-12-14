# Stream Cleric — standing context for agents

_Last updated: 2026-12-14 (by Muse). Keep this file current; it is the
first thing an agent should read after `collab/README.md`._

## What this is

Stream Cleric is a free, open-source desktop and self-hostable stream
control app for Twitch, YouTube, and Kick streamers. Jay (jay-conquers)
is the author and a user himself — he streams with it. The business plan:
the app and self-hosting stay free forever; paid hosting under Cantrip
Labs LLC (basic tier $3.99/month) is the monetization. Hosted mode is a
first-class design target — see "Architecture intent" below.

## Layout

- `src/main` — Electron main process (IPC modules in `src/main/ipc`).
- `packages/bot` — the chat bot: runs embedded in the desktop app today,
  and standalone (CLI + HTTP API + moderator portal) when hosted.
- `packages/relay` — the Kick webhook relay.
- `deploy/fly` — hosted deployment runbook (one Fly.io machine per user);
  `deploy/self-host` — docker-compose + Caddy for self-hosters.
- `tests/` — vitest suites, including architecture tests that enforce
  structural rules. If a test scans the tree and fails on your new file,
  the test is telling you a convention, not being difficult.

## Architecture intent (do not "clean up" against this)

Jay built the bot ready to plug into a future hosted server. The same bot
runs embedded (via `packages/bot/src/index.ts`) and standalone. Many
exports that look unused are intentional hosted plug-in surface. **Never
bulk-delete apparently unused exports.** Any dead-code pass must be
entry-point-aware, treat the bot/relay package surfaces as intentional,
and be verified by typecheck + tests + build.

## Gates (run before calling anything done)

- `npm run typecheck` and `npm run typecheck:packages` — both clean.
- `npm run lint` — 0 errors, and warnings may not exceed **136** (CI
  ratchet; if your change adds a warning, fix the warning).
- `npm test` — full suite green (baseline 2026-12-13: 1,231 passed /
  8 skipped).

## Standing rules

- **macOS CI flake:** `tests/widget-registry.test.ts` ("checks, reviews,
  and confirms from the library in a browser") times out on macOS
  runners, and macOS jobs are sometimes cancelled outright. If every
  other check passed, this is waived — Jay's standing rule.
- **Installers are unsigned by design** (Windows/macOS) until code
  signing lands with the hosted launch. Don't "fix" the warnings.
- **Releases:** version bumps touch exactly 8 files; the Release
  workflow builds all installers from the tag. The release gate runs the
  full test suite and `scripts/audit-gate.mjs` (allowlist:
  `scripts/audit-allowlist.json`, review date 2027-03-13).

## Recent state

- v0.31.0 (2026-12-13) shipped the full 30-PR review fix plan.
- A threat-model security pass followed the same day; its 8-PR fix wave
  is fully merged (PRs #235–#243): portal route gating + route-table
  test, IPC sender validation everywhere, release-pipeline hardening,
  portal session eviction, generic API 500s, RemoteBot bounds.
- Next major work: hosted-tier preparation (LLC → Stripe → provisioning).
