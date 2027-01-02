# Run report — FW-6 overlay socket desktop halves

Branch: `fix/fw6-overlay-desktop` from `b8a6d36` (main tip).
Session: `ses_d55d58cc2ffe3pKcaamhbKX5bk` (Flash via OpenCode, model
`ollama-cloud/deepseek-v4.1-flash`).
Spec: `FW6-SPLIT-REVIEW.md`, carried in the branch's first commit.

**Boundary status:** no HOLDs. No change to what a genuine overlay page
sends. No ticket minting, query params, loopback-guard changes,
`widget-host.ts` auth changes, or `src/overlay/` changes. #627–#630 stay
open for the SA wave. Nothing pushed; no PR; `collab/HANDOFF.md`
untouched.

## Per-item changes

### #627 data half — snapshot redaction
`src/main/server.ts`, `acceptUpgrade`: the `/ws` + `/ws/chat` snapshot
keeps `recent().filter(!deskOnly && !deleted).slice(-200)` (chronological,
last 200) and maps each row through `redactChatLine`, dropping nulls. The
wire shape per row is `{id, platform, displayName, text, timestamp}`.
`redactChat()` was not used (it reverses and caps at 50), and `recent()`
was not changed.

### #627 data half — live chat + audience
`src/main/runtime-core.ts` bus handlers:
- `chat` broadcasts `redactChatLine(message)` and skips nulls.
- `chat-delete` and `chat-clear` were path-scoped in the same block (the
  coordinator-accepted addition). Payloads are unchanged; only the
  audience narrowed.
- All three go to `CHAT_SOCKET_PATHS = ["/ws", "/ws/chat"]`, covering both
  aliases.
- The desk `emit` path is untouched and still carries the full
  `ChatMessage`.

`OverlayServer.broadcast` now accepts `string | readonly string[]`.
Every existing single-path and no-path call behaves identically.

### #629 item 1 TTS leg
`src/main/tts/builtin.ts`, `done()`:
`if (!current || current.id !== id) return;` — an empty id is no longer a
wildcard release. `skip()`, `clear()`, and the `maxPlaySec` failsafe
(which passes `line.id`) bypass/keep working; no test-only backdoor was
added.

### #629 item 3 stale latch
`src/main/redeems/engine.ts`, `overlay-hello`: on a matching hash,
`staleOverlay = false` before the existing `publish()`. The
`/overlay/alerts/log` setter and the mismatched-hello setter are
unchanged.

### #630 liveness
`src/main/server.ts` (hand-rolled server, no `ws` dependency):
- `WsClient.ping()` writes an opcode `0x9` control frame through
  `encodeFrame` (not `send()`, which is text), respecting `closed`,
  `socket.destroyed`, and the `writableLength` guard.
- One outstanding ping is tracked (`pendingPing` / `awaitingPong`); the
  opcode `0xa` branch clears it.
- `OverlayServer` creates an unref'd interval in `start()` (default 30 s,
  near the other caps), clears it in `stop()`, and each tick closes
  clients whose previous ping is unanswered, otherwise pings them.
  `client.close()` is used so the existing socket `close` cleanup removes
  the client and frees the `MAX_CLIENTS` slot.
- Application `alert-ping` / `tts-ping` answering is untouched.

### Pins (no production change)
- Alerts `POST /overlay/alerts/done` with `{}`, a wrong id, and a
  pending-but-not-current id leaves `queue.current` untouched; the real id
  finishes it.
- Shoutout `POST /overlay/shoutout-clip/done` with `{}`, `""`, or a wrong
  32-hex id leaves the clip waiter unresolved and the speech lock held;
  the real per-play id resolves it.

## Fail-on-base evidence

Run against pristine `b8a6d36` production code with the new tests:

- `tests/fw6-overlay-desktop.test.ts`: **6 failed | 1 passed (7)**.
  - #627 snapshot: `expected ... not to contain "authorId"` — base sent
    raw `ChatMessage` rows.
  - #627 live chat: redacted-shape `toEqual` failed on the raw object, and
    `/ws/polls` received chat frames.
  - #629 TTS: after `speech.done("")` the line was gone
    (`expected undefined to be 'tts-1'`).
  - #629 stale latch: `timed out waiting for the stale latch to clear`.
  - #630 reaping: `timed out waiting for the non-ponging clients to be
    reaped`; the ponging-client test saw 0 protocol pings.
  - The 1 pass is the alerts done-signal pin (already enforced on base, as
    the split review said).
- `tests/mcp-chat-recent-route.test.ts` + `tests/clip-speech.test.ts` on
  base: **1 failed | 22 passed (23)**. The one failure is the updated
  snapshot assertion (raw `authorId`/`username`/`plainText` present). The
  shoutout pin passed on base, confirming it is a pin, not a fix.

After the production changes, the same five targeted files
(`fw6-overlay-desktop`, `mcp-chat-recent-route`, `clip-speech`,
`tts-speak`, `ask-speech`) run **68 passed (68)**.

## Test-harness updates traced

- `tests/mcp-chat-recent-route.test.ts` — the WebSocket snapshot assertion
  now expects `{id, platform, displayName, text, timestamp}` and asserts
  no `authorId`/`username`/`plainText`/`segments`/`badges`/`channel`.
- `tests/tts-speak.test.ts` — 23 `speech.done("")` sites changed to
  `speech.done(speech.queue.speaking()?.id ?? "")`, passing the speaking
  line's real id.
- `tests/ask-speech.test.ts` — 4 `speech.done("")` sites changed the same
  way.
- `tests/clip-speech.test.ts` — `openHarness()` now returns its port; new
  wrong/empty-id shoutout pin added.
- `tests/fw6-overlay-desktop.test.ts` — new suite: snapshot redaction,
  live chat/path scope, TTS empty/mismatched id, alerts done pin, stale
  latch, and both liveness cases (non-ponging reaped / ponging survives).

## Gates (final tree, required toolchain first on PATH)

`PATH=~/python3.12/bin:~/node-v22.14.0-darwin-arm64/bin:$PATH`
(node `v22.14.0`, npm `10.9.2`).

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — **0 errors, 134 warnings** (base 134; the one new
  warning introduced mid-run was fixed before the final run).
- `npm test` — **3099 tests: 3098 passed, 1 failed**; 290 files:
  289 passed, 1 failed. The only failure is the waived
  `tests/widget-registry.test.ts` browser timeout (30 s wait).
  Neither `rvc-runtime` nor the character-voices timing test flaked in
  this run.

## Judgment calls

1. `OverlayServer` gained an optional constructor option,
   `{ livenessMs?: number }`, defaulting to the 30 s production tick. It
   exists only so the liveness tests exercise the real interval in
   milliseconds instead of waiting tens of seconds. It is not a Settings
   change and does not alter page sends.
2. `broadcast` accepts `string | readonly string[]` rather than adding a
   second helper, so the two chat aliases stay in sync and every existing
   caller is unchanged.
3. Liveness iterates the live client set directly: `client.close()`
   defers removal to the socket's `close` event, so the set is not mutated
   synchronously. This also kept lint at the base warning count (no
   needless spread).
4. The alerts pin enqueues two test jobs so "pending-but-not-current id"
   is genuinely covered, rather than only empty/wrong ids.
5. The optional docs line in `docs/design/overlay-layout-editor.md` was
   not refreshed; the split review marks it non-gating, and no design
   statement changed beyond the already-documented redacted wire shape.

## Issues

#627, #628, #629, #630 remain **OPEN** for the SA wave (Option C
capability tickets and per-identity/per-path limits). The #630 change
reaps non-ponging holders only; a protocol-compliant library client that
auto-pongs can still hold a slot, which is SA's remaining half.
