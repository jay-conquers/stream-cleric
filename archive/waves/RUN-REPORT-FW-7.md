# Run report — FW-7 claims & scrubbing (#616, #623, #624, #631, #632)

Branch: `fix/fw7-claims-scrubbing`, cut from `main` at `e5a4e43`.
Agent: Flash via OpenCode. Session: `ses_d55c03eacffeB4KKkBaxP5rl6S`.
Protocol commits:

- `c0ec315` — `collab/WIP.md` claim row (first commit).
- `527d11b` — FW-7 fixes.
- `3778178` — pinned copy/id expectation updates and the final path-scrub tightening.
- This report is committed after those.

No push, no PR, no `collab/HANDOFF.md` edit.

## Files changed

- `src/shared/mcp.ts` — category details and `MCP_ACT_WARNING`.
- `src/shared/event-frame.ts` — `scrubPublicText` path coverage.
- `src/main/mcp-server.ts` — one scrubbed client-error exit; media/source ids now come from `install-ids`.
- `src/main/install-ids.ts` (new) — per-install HMAC derivation for media/source ids.
- `src/main/mcp-store.ts` — install secret load/generate/persist; health proof helper.
- `src/main/mcp-service.ts` — wires the desk health proof.
- `src/main/server.ts` — `/health` challenge and proofs; `setHealthProof`.
- `scripts/mcp-stdio.mjs` — verifies the desk proof before sending the bearer.
- `tests/fw7-claims-scrubbing.test.ts` (new) — probes for #616, #623, #624, #631, and the desk half of #632.
- `tests/mcp-stdio.test.ts` — proof-aware test desks; right-name-no-proof and wrong-proof squatter cases.
- `tests/mcp.test.ts` — warning phrase/suffix expectation moved with the new copy.
- `tests/mcp-audit.test.ts` — the client error now also must not carry the URL.
- `tests/mcp-highlights-suite.test.ts` — source id read after its install store loads.
- `collab/WIP.md` — claim row only.

`src/main/bot-remote.ts` and `src/main/tts/client.ts` are listed in the claim but were not changed: the fix is at the shared MCP error exit so future tools inherit it.

## #616 — Settings copy and the act warning

Copy only; no tool class, grant, or gating changed.

- Highlights detail no longer claims the grant covers start/cancel/retry/review-start/render/thumbnail-generation. It lists the guarded powers (picks, drafts, proposals, approve/reject, thumbnail choice, export) and says the live powers are **always on for any token**.
- Overlays detail no longer says the toggle covers testing alerts or the widget/goal/timer controls. It lists the guarded powers (saved alerts, scene map, layouts) and says testing an alert, pressing a widget button, resetting a goal, and starting/pausing/resetting a timer are **always on for any token**.
- Deletes detail now says “discard a highlights run”, matching `highlights_run_discard` sitting under **Deletes**.
- Channel, bot setup, and app settings also state their live powers (redeem test/toggle, command/action running and the actions switch, poll controls and graph show/hide) are always on.
- Speech keeps FW-4’s `ask_test` copy: it is the one live tool a category gates, and the copy still says the Speech grant tests one profile with a question.

Final `MCP_ACT_WARNING` (597 characters):

> Post/pin or speak as bot/you, run bot commands any args, overlays/widgets/goals/timers, layouts/scenes, ban/timeout/delete, unban, toggle Shield, polls, webhooks opt-in, run/toggle/save/delete actions/commands/timers/sounds/hooks/redeems, edit/test alerts, test sounds/redeems/hooks/clips/Ask, edit stream/settings/Ask/blocklist/volumes, delete Ask profiles, clear memory, answer Ask, pause/resume/skip speech/alerts, marker, panic, highlights start/cancel/retry/review/render/thumbnails/discard/approve/reject/export, picks/titles, no confirmation. Leave this off unless you trust this assistant.

The test asserts the restored powers by name (`panic`, `pause`, `resume`, `skip`, `marker`, `layouts`, `scenes`, `delete Ask profiles`, `sounds`, `thumbnails`, bot/streamer posting) and keeps the 600-character cap.

## #623 — URLs in client-facing errors

`fail()` and `sendToolError()` now pass every message through one `errorText()` exit: `redactError` (credential shapes) followed by `scrubPublicText` (URLs, emails, paths), capped at `MCP_AUDIT_ERROR_MAX`. This is the same scrub the audit record already applied. Empty messages stay empty (the ungranted Ask-tool refusal keeps its empty body); a message that scrubs to nothing becomes “That call failed.”

- `bot_state_read` with `Can't reach the bot server at https://bot.example.com.` reaches the agent as “Can't reach the bot server” with no origin.
- `tts_status` with `Can't reach the external TTS service at http://127.0.0.1:17761.` reaches the agent with no base URL.
- The pinned strings in `bot-remote.ts` and `tts/client.ts` did not change; their existing tests still pass.

## #624 — Punctuation-attached and relative paths

`scrubPublicText` now removes:

- Absolute paths at the start of a value or after whitespace, and attached to a quote, `=`, bracket, or sentence punctuation (`check "/Users/alice/secret.wav" now`, `x=/Users/alice/movie.mp4`, the existing space-prefixed form).
- Relative paths with at least one slash and a final segment with a letter-leading extension of 1–8 characters (`recordings/2026/clip.mp4`), including `./` and `../` forms, attached or space-prefixed.

Ordinary prose survives: `12/24/2026`, `3/4`, `1/2.5`, `24/7`, `and/or`, and version strings such as `v1.2.3`. URLs are still removed whole by the existing URL rule.

Coverage boundary, stated exactly: relative **directory-only** forms with no extension (`recordings/2026/clip`), Windows relative forms (`recordings\2026\clip.mp4`), single-segment absolute paths (`/tmp`), and relative files whose extension starts with a digit (`backup/file.7z`) are **not** covered by this change.

## #631 — Media/source ids are no longer a path oracle

- The id is the first 16 hex of `HMAC-SHA256(installSecret, exactPath)`; `mediaIdForPath` and `sourceIdForPath` share the derivation.
- The secret is 32 random bytes as hex, generated once when `McpStore` loads an `mcp.json` that has none, and stored as the `secret` field in that same private `mcp.json` in the app config directory. It is owner-only storage beside the token records (`writePrivateJson`, mode 0600 on POSIX), not a Settings field, and never appears in `publishMcpState`, logs, audit records, diagnostics, or fixtures.
- Ids stay stable within an install and are re-listed by reads after an upgrade. Server-side resolution is unchanged: reads hand out the HMAC id, the desk keeps the path, and the same derivation resolves later calls.

## #632 — The stdio shim verifies the desk before sending the bearer

- `GET /health` answers with the public `ok`/`service`/`stage`/`port`, plus a fresh 32-byte hex `challenge` and `proofs`.
- Each proof is `HMAC-SHA256(key = hex SHA-256 of that token, message = challenge)`. The desk holds only each token’s digest and computes proofs from it; the shim holds the raw token, hashes it the same way, computes the same value, and compares in constant time.
- The challenge is new on every health request, so a recorded proof cannot answer a later challenge. The shim refuses to send any `POST /mcp` or hold a GET unless one proof matches, prints “The server on 127.0.0.1:<port> is not Stream Cleric. Nothing was sent.” to stderr, and exits 1. The token is never part of the probe.
- The existing wrong-service-name anti-squatter test still passes. New tests cover a right-name/no-proof squatter and a right-name squatter with a proof computed from a different token.

## Fail-on-base evidence

Tests were written and run against a clean `e5a4e43` worktree before any source change.

- `tests/fw7-claims-scrubbing.test.ts`: **10 failed / 2 passed** (12). The two controls that pass on base are the Speech/`ask_test` consistency check and the URL/prose control; every finding probe fails at its own assertion.
- `tests/mcp-stdio.test.ts`: **2 failed / 9 passed** (11). Both new squatter cases fail because the base shim sees the right service name, sends the bearer, and stays alive instead of refusing.
- Combined: **12 failed / 11 passed** (23).

The failures are the intended ones: missing “always on for any token” and missing warning powers; the bot and TTS URLs still present in client errors; quoted/`=`-attached and relative paths still present; `mediaIdForPath` equal to the plain SHA-256 and no install secret; no `setHealthProof`; no-proof and wrong-proof squatters receiving the bearer.

## Gates

Environment: `~/python3.12/bin` and `~/node-v22.14.0-darwin-arm64/bin` first on `PATH`; Node `v22.14.0`, npm `10.9.2`.

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — **0 errors, 135 warnings**. A lint run on a clean `e5a4e43` worktree reports the identical 135-warning set (same warning lines after line-number normalization); no new warning. `collab/CONTEXT.md`’s “134” is stale for the current base tip.
- `npm test` — **291 files: 290 passed, 1 failed; 3,113 tests: 3,112 passed, 1 failed, 0 skipped**. The only failure is the waived `tests/widget-registry.test.ts` browser test (“checks, reviews, and confirms from the library in a browser”, 30 s timeout). `rvc-runtime` did not fail; the character-voices timing flake did not appear in this run.

Targeted final run of the new probes and the shim: **23/23 passed** (`tests/fw7-claims-scrubbing.test.ts` 12/12, `tests/mcp-stdio.test.ts` 11/11).

## Judgment calls

1. **Warning closing shortened.** Fitting every restored power under 600 characters while keeping the full highlights list required dropping “with the channel” from the closing sentence. The line still ends “Leave this off unless you trust this assistant.” and keeps the plain-words, no-absolute D4 register.
2. **Proofs are per stored token.** The shim has only the raw token and the desk has only digests, so `/health` returns one challenge-bound proof per stored token; the shim checks the one its token derives. Tokens are 256-bit random values, so the returned HMACs are not a practical offline oracle. A new challenge per request is what stops replay.
3. **The install secret lives in `mcp.json`.** That is the existing owner-only per-install MCP state file, so this avoids a new Settings slice or a second private file. The first secret write is queued synchronously in the store constructor, and a test flushes it before reloading.
4. **The error fix is at the exit, not the two strings.** `fail` and `sendToolError` both use the new scrubbed text; the lower-level `bot-remote` and TTS messages stay pinned as they were, and future tools inherit the client scrub.
5. **Relative-path scrub requires a file extension.** Requiring a letter-leading extension keeps dates, fractions (including `1/2.5`), `and/or`, and version strings intact; the cost is that extensionless relative directory paths are not scrubbed (stated above).
6. **Existing pinned expectations updated with the fix.** The warning phrase list and suffix moved with the new text; the Highlights suite now reads a source id after the store for its install loads; the audit test now also asserts the client reply carries no URL. Each is traced to #616, #631, and #623 respectively.

## Not done, by design

- No tool class, grant category, confirmation rule, Settings slice, or Settings field changed.
- No push, no PR, no `collab/HANDOFF.md` entry.
- `collab/WIP.md` keeps the claim row for the coordinator to clear when the work merges or is abandoned.
