# RUN-REPORT-F1A — Amendment to #472 (F1): deleted-message filter + /ws snapshot filter

Branch: `feat/472-chat-recent-lockdown` (base `05dbf32`, the Phase 0 #472 pass with PR #475 already open)
Date: 2026-12-23
Status: implemented locally on the current branch, committed per milestone, **not pushed**, no PR opened by this run. No new WIP row (the #472 claim in `collab/WIP.md` stands); `collab/` untouched.

## Commits (local, newest first)

| Commit | Milestone |
|---|---|
| _(this report's commit)_ | docs(#472): run report for BRIEF-F1A |
| `9ec42fc` | fix(#472): omit desk-only and deleted lines from ws snapshot |
| `2a6a171` | fix(#472): omit deleted lines from redactChat |

## Changes

### Change 1 — `src/shared/mcp-tools.ts` (commit `2a6a171`)

- `redactChatLine` now also returns `null` when `row.deleted === true`, alongside the existing `deskOnly` check: `if (!row || row.deskOnly === true || row.deleted === true) return null;`
- Doc comment updated to match: null for a desk-only or deleted line, or a row that is not an object.
- Nothing else in the redactors changed. This fixes the MCP `chat_recent` tool and the HTTP `GET /api/chat/recent` route together, since both read through `redactChat`.

### Change 2 — `src/main/server.ts` (commit `9ec42fc`)

- The socket snapshot send in the upgrade path now filters the buffer exactly as briefed:
  `this.recent().filter((m) => !m.deskOnly && !m.deleted).slice(-200)`
- Nothing else in the socket handling changed (one line).

### Change 3 — tests, `tests/mcp-chat-recent-route.test.ts` (split across both commits)

- **Route, deleted line:** the existing cap test now also puts a `deleted: true` message ("deleted line") in the buffer alongside the desk-only message, fetches the token-gated route with a valid token, and asserts neither text appears in the 200 response (still capped at the 50 newest lines).
- **Direct `redactChat`:** a deleted row produces no line — `redactChat([normal, deleted])` equals the single normal redacted line and contains no "deleted line" text.
- **Snapshot:** a real WebSocket (`RawWs` helper, per `tests/server.test.ts` patterns) connects to `/ws` on a bare `OverlayServer` whose buffer holds a normal line, a desk-only line, and a deleted line; the parsed snapshot frame contains the normal line only (`messages` length 1, id `m1`), and the raw frame text contains neither the desk-only nor the deleted text.

## Gates

- `npm run typecheck` — clean (exit 0).
- `npm run typecheck:packages` — clean (exit 0).
- `npm run lint` — **0 errors, 135 warnings** (≤ 136 ratchet; no new warnings in the changed lines).
- `npm test -- tests/mcp-chat-recent-route.test.ts` — 6/6 passed (also 12/12 together with `tests/server.test.ts`).
- `npm test` (full suite) — **2,152 passed / 1 failed** (253/254 files). The one failure is the documented widget-registry macOS flake: `tests/widget-registry.test.ts` > "checks, reviews, and confirms from the library in a browser" (30 s puppeteer `waitForFunction` timeout). No other failures.

## Mutation check

The snapshot test was verified to fail on the pre-change behaviour: with the snapshot filter temporarily reverted to `this.recent().slice(-200)`, the new snapshot test failed (frame contained both the desk-only and deleted lines) while the other 5 tests passed; the filter was then restored exactly as specified and the file passed 6/6 again.

## Notes

- No push performed; nothing beyond the three files above (`src/shared/mcp-tools.ts`, `src/main/server.ts`, `tests/mcp-chat-recent-route.test.ts`) plus this report.
- The untracked `BRIEF-F1A.md`, `gates-472.done`, and `opencode-472.done` files in the checkout were left untracked and uncommitted.
