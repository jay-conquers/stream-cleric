# RUN REPORT — Cleanup wave batch 1, #556 speech-layer resilience

- Repo: `jay-conquers/stream-cleric`
- Checkout: `~/cleanup-wave`
- Branch: `fix/556-speech-liveness`, created from `main @ 7940124`
- Builder: Flash (`ollama-cloud/deepseek-v4.1-flash`) via OpenCode
- Session: `ses_d57c142dffeynPY4GOQjA2JMH`
- Commits:
  - `d41cfaa` — chore(wip): claim #556 speech socket liveness (claim row only)
  - `79335df` — fix(speech): keep the `/ws/tts` socket alive and log lost lines (#556)
  - this report commit

## Files changed

| File | Change |
|---|---|
| `collab/WIP.md` | Added the brief's claim row for branch `fix/556-speech-liveness`. |
| `src/overlay/tts-socket.ts` | **New.** Pure speech-socket policy mirroring `src/overlay/alert-socket.ts`. |
| `src/overlay/tts.ts` | Socket lifecycle: ping, silence/connect watchdog, close/error handling, backoff reconnect; existing message handling extracted intact; `tts-done` send made null-safe. |
| `src/shared/alert-overlay.ts` | Added `isTtsPing(text)` beside `isAlertPing`. |
| `src/main/server.ts` | Answers `{type:"tts-ping"}` with `{type:"tts-pong"}` on `/ws/tts` before the generic text listeners; logs `speech overlay connected` / `speech overlay disconnected` with `{ clients: clientCount("/ws/tts") }`. |
| `src/main/tts/builtin.ts` | `present()` warns before releasing a line that has no overlay listener and no local output device. |
| `tests/tts-socket.test.ts` | **New.** Policy boundaries and `isTtsPing` recognition. |
| `tests/overlay-server.test.ts` | Pins `tts-ping` → `tts-pong`, no fall-through to generic listeners, and connect/disconnect log counts. |
| `tests/tts-card-style.test.ts` | Extends the overlay-script harness (existing `TtsSocket` fake/`bootOverlay`) with four liveness cases. |
| `tests/tts-speak.test.ts` | Pins the no-listener warning exactly once + release, and no warning when a listener exists. |
| `RUN-REPORT-CLEANUP-556.md` | This report. |

## Policy constants used

`src/overlay/tts-socket.ts`, values reused from the alerts socket (no new design):

- `TTS_SOCKET_PING_MS = 5_000`
- `TTS_SOCKET_SILENCE_MS = 12_000`
- `TTS_SOCKET_CONNECT_TIMEOUT_MS = 8_000`
- `ttsSocketRetryDelay(attempt)`: attempt 1 = 500 ms, doubles per attempt, capped at 15 s (attempt clamped to 1…8)
- Watchdog interval: 1 s, exactly the `/ws/alerts` shape (`retireSocket` → `scheduleReconnect`, phase `connecting`/`open`)

## Behaviour

- The speech page now tracks the last received message and sends `{type:"tts-ping"}` on the alerts cadence.
- A silent open socket, a socket that never finishes connecting, a close, or an error drops the socket and reconnects with the same backoff. The server's existing `pushTtsStyle()` on `/ws/tts` open re-pushes style; no extra resync was added.
- `tts-done` still sends only when `readyState === 1`; playback handlers on the audio element are unchanged, so a line mid-play still finishes normally across a dropped socket.
- The same script serves `/overlay` (combined) and the optional `layer=tts` page; behaviour there is otherwise unchanged.
- `/ws/tts` pings are answered before the generic text listeners, so they cannot reach other handlers.
- Speech-overlay connects and disconnects are logged with the live `/ws/tts` client count.
- A speech line with `overlayCount() === 0` and no output device logs `speech line had no overlay listener` (warn level, with `id`, `user`, `platform`) and then releases exactly as before.

## Judgment calls

1. **New pure module, not a shared generic.** `src/overlay/tts-socket.ts` copies the alerts policy shape and the brief's constant values. It deliberately does not refactor or import the alerts module, per the out-of-scope rule.
2. **`isTtsPing` lives in `src/shared/alert-overlay.ts`.** The brief allowed either this file or a speech sibling. This keeps the two application-ping predicates together and avoids a one-function module.
3. **Warn level, with a type widening.** `Logger` already has `warn`; the `BuiltinSpeech` constructor's logger type now declares optional `warn?`, so existing test doubles still type-check. The call prefers `warn` and falls back to `info` if a caller passes a logger without it. The run used warn.
4. **Builtin test file.** Placed in `tests/tts-speak.test.ts`, the file that actually constructs and drives `BuiltinSpeech`. `tests/tts-builtin.test.ts` only covers pure shared helpers from `src/shared/tts-builtin.ts` and has no speech instance to present a line through. The brief's parenthetical permitted the fitting existing file.
5. **Client test file.** Extended `tests/tts-card-style.test.ts`, not `tests/tts-client.test.ts`: the latter tests the HTTP `TtsClient`, while `tts-card-style.test.ts` already boots the browser overlay script in happy-dom with a fake `WebSocket`. I extended that existing fake and `bootOverlay` helper (optional timer wrapping, socket statics/methods) rather than adding a second script-evaluation helper. This also kept lint at 134 by not adding another `no-implied-eval` warning.
6. **No client connection-report channel.** The alerts page reports opens/closes to a dedicated endpoint; the speech page has no such endpoint and the brief did not ask for one. The speech client therefore has no `reportSocket` equivalent — only liveness, reconnect, and the new server-side logs.
7. **Message liveness.** Any received frame, including `tts-pong`, resets the silence clock. A malformed frame still proves the server is reachable, so it also resets the clock before parsing.

## Red/green evidence

`node_modules` was absent in this checkout. `npm ci` was run first (589 packages, no tracked-file changes). The implementation was then exercised through the focused files; to capture red evidence on the harness, I temporarily restored the four base source files from `7940124` and ran the same four test files:

- **Red (base source):** 4 files failed, **7 failed / 48 passed (55)**.
  - `tts-socket`: missing `isTtsPing` export
  - `overlay-server`: no `tts-pong`, no speech connect/disconnect logs
  - `tts-card-style`: all four liveness cases (no ping/watchdog/reconnect)
  - `tts-speak`: no no-listener warning
- **Green (restored `79335df`):** 4 files passed, **55 passed (55)**.

The base source was restored from the commit afterwards; the final tree is the committed implementation.

## Gate results (final tree)

Commands run with `~/python3.12/bin` and `~/node-v22.14.0-darwin-arm64/bin` first on `PATH`:

- `npm run typecheck` — clean, no output.
- `npm run typecheck:packages` — clean, no output.
- `npm run lint` — **0 errors, 134 warnings** (the current tighter baseline; at or below the 134 cap, below the CI ratchet of 136).
- `npm test` — **280 test files passed, 2,999 tests passed, 0 failed**. No waived flakes occurred: the widget-registry browser test and the RVC runtime test both passed in this run.

## Not done (per brief)

No push, no PR, no `collab/HANDOFF.md` edit, no overlay routing/page changes, no overlay-audio store changes, no alerts refactor, no #554 work, no version bump. The `collab/WIP.md` claim row remains for the coordinator to clear when the PR merges.
