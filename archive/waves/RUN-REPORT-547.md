# Run report — #547: OBS WebSocket never connects (wrong v5 opcode map) + connection logging

Branch: `fix/547-obs-opcodes` (cut from `f4a62f5`; the WIP claim is `1cabb2a`).
Not pushed, no PR opened — per the brief, the coordinator reviews, pushes, and
opens it.

## What was wrong

`src/main/obs/client.ts` used the wrong obs-websocket v5 opcode map for
everything after Identify: it sent Requests as op 5, routed op 6 to the
response handler, and routed op 4 to the event handler. Op 4 does not exist;
the official map is Hello 0, Identify 1, Identified 2, Reidentify 3, Event 5,
Request 6, RequestResponse 7, RequestBatch 8, RequestBatchResponse 9. A real
OBS answers a post-Identify op 5 with close 4006 "Unknown OpCode: 5". The
failure was silent because the client had no logging.

## Files changed

| File | Change |
|---|---|
| `src/main/obs/protocol.ts` | Added the one named opcode map, `OBS_OPCODE`. `obsIdentify` returns `OBS_OPCODE.identify`. |
| `src/main/obs/client.ts` | Routing and sending use `OBS_OPCODE`. Added the `log` dep and connection-lifecycle logging. `ObsWireEvent` now carries optional `code`/`reason`. |
| `src/main/stages/chat.ts` | Passes `this.ctx.log` into `ObsClient` (log wiring only). |
| `tests/obs-websocket.test.ts` | Reworked to the documented protocol; added the opcode pinning test, the enforcing-server regression test, and two logging tests. |
| `RUN-REPORT-547.md` | This report. |

No new dependencies. No new IPC channels. `ObsConnectionPublic` is untouched;
authentication, subscriptions, backoff, request/response correlation, and the
event handlers are unchanged.

## Exact opcode changes

`src/main/obs/protocol.ts`:

```ts
export const OBS_OPCODE = {
  hello: 0,
  identify: 1,
  identified: 2,
  event: 5,
  request: 6,
  requestResponse: 7,
} as const;
```

`src/main/obs/client.ts`:

| Site | Before | After |
|---|---|---|
| `request()` send | `{ op: 5, d: { requestType, requestId } }` | `{ op: OBS_OPCODE.request, … }` (6) |
| `onMessage` Hello | `op === 0` | `op === OBS_OPCODE.hello` (0) |
| `onMessage` Identified | `op === 2` | `op === OBS_OPCODE.identified` (2) |
| `onMessage` reply | `op === 6` | `op === OBS_OPCODE.requestResponse` (7) |
| `onMessage` event | `op === 4` | `op === OBS_OPCODE.event` (5) |
| `obsIdentify` return | `op: 1` | `op: OBS_OPCODE.identify` (1) |

## Log lines added, and where the sink is wired

Wired in `src/main/stages/chat.ts` at the `new ObsClient({ … })` construction:

```ts
log: this.ctx.log,
```

Lines (all `log.info`, connection lifecycle only — no payloads, no request
bodies, no password, not one line per request):

| Message | Extra fields | When |
|---|---|---|
| `obs connection attempt` | `host`, `port` | each dial, after the host allowlist check |
| `obs connection identified` | — | the server's Identified arrived |
| `obs socket could not be opened` | `error` (name), `message`, `attempt`, `retryMs` | the socket factory threw |
| `obs connection closed before identifying` | `code`/`reason` when the wire sent them, `attempt`, `retryMs` | close before Identified (bad password, wrong port, handshake refusal) |
| `obs connection closed after identifying` | `code`/`reason` when the wire sent them, `attempt`, `retryMs` | close after the client was connected |

`ObsWire`’s listener event type gained optional `code` and `reason`, so the
close code (4006 on the #547 failure) is logged when the real `WebSocket`
provides it. Existing fakes stay easy to drive: the fields are optional and
`{}` still satisfies the type.

## Tests

`tests/obs-websocket.test.ts` (18 tests in the file):

- All existing flows now speak the documented protocol: requests asserted as
  op 6, replies fed as op 7, events fed as op 5. `FakeSocket` answers op 6
  requests with op 7 replies and can close with a code/reason via
  `closeWith()`.
- **Opcode pinning test** — asserts the whole `OBS_OPCODE` object (Hello 0,
  Identify 1, Identified 2, Event 5, Request 6, RequestResponse 7) plus each
  named constant individually, so a future edit cannot silently renumber them.
- **Enforcing-fake regression test** — `ObsServerSocket` enforces OBS’s rules:
  only op 1 before identification, and only ops 1, 3, 6, 8 after; anything
  else records `{ code: 4006, reason: "Unknown OpCode: N" }` and fires close.
  The test asserts the handshake completes, all five requests leave as op 6,
  the server never closes, an op 7 reply is processed (studio mode + scenes +
  program scene), an op 5 event is processed (program scene change), the
  client stays connected, and no retry was scheduled.
  **Property verified:** with the client’s old map temporarily restored (op 5
  requests, op 6 replies, op 4 events), this test fails exactly as OBS did —
  `expected [ { code: 4006, reason: "Unknown OpCode: 5" } ] to deeply equal []`.
  Restored, it passes. This is a real regression test, not a ceremonial one.
- **Logging tests** — a failed dial (factory throws
  `Error: connect ECONNREFUSED …`) produces `obs connection attempt` +
  `obs socket could not be opened` with the error name/message, attempt 1 and
  `retryMs: 1000`; a post-identification close (`closeWith({ code: 4006,
  reason: "Unknown OpCode: 5" })`) produces `obs connection closed after
  identifying` with the code, reason and `retryMs: 1000`; the existing
  rejected-password flow asserts `obs connection closed before identifying`.
  All three assert `JSON.stringify(logs)` does not contain the password.

The enforcing fake deliberately uses the documented numeric literals (1, 3,
6, 8, 7, 5) rather than `OBS_OPCODE`, so a wrong constant cannot make the
server fake agree with the client.

## Judgment calls

1. **One named map, not eight loose constants.** `OBS_OPCODE` is a single
   frozen object in `protocol.ts`, matching how the repo groups related
   constants (`OBS_BACKOFF_MS`, `MCP_RATE_LIMITS`). It keeps routing and
   sending reading as protocol terms, and the pinning test pins it whole.
2. **`log` is required on `ObsClientDeps`**, not optional. The brief’s reason
   is that this failure class must never be silent again; a required sink
   means a future construction site cannot forget it. Every test construction
   supplies `logSink()` (silent by default, capturing where asserted).
3. **No separate log line for the `error` event.** The WebSocket API always
   follows a socket error with `close`, so logging both would double every
   failure. The close line carries the code/reason; the existing error
   listener comment (which already said "close follows") is unchanged.
4. **Log level is `info`.** These are lifecycle events, like the app’s
   `overlay server listening` / `alert overlay connected` lines. A failed
   dial is not an error the app crashed on — it retries by design.
5. **`attempt` and `retryMs` are in the failure extras** in addition to the
   brief’s minimum. `retryMs` is required by the brief; `attempt` makes the
   backoff cycle countable in the log (the #547 incident was 11,653 cycles),
   costs nothing, and names no payload or secret.
6. **Close-before/after classification is read at close time** in the close
   listener, before `fail()` resets state. This keeps the two messages honest
   without threading a flag through `fail()`.
7. **`fail()` takes the message and extras** so the factory-throw path logs
   "could not be opened" instead of a misleading "closed before identifying"
   for a socket that never existed. One failure still produces exactly one
   log line.
8. **Non-`Error` throwables** log `error: typeof value` and
   `message: "not an error"`, so nothing stringifies an arbitrary thrown
   object into a line that might contain a secret.
9. **New fake avoids array-copy spreads** (`for (const listener of
   this.listeners.message)`) because `unicorn(no-useless-spread)` flagged
   them; the branch therefore adds zero lint warnings over the base tree.
10. **No collab/HANDOFF entry and no new WIP row.** The brief says the
    coordinator handles the merge/push/PR; HANDOFF entries are for merged
    work, and the WIP claim row already exists on this branch.

## Gates (final tree, this Mac)

- `npm run typecheck` — clean (`tsc --noEmit`, exit 0, no output).
- `npm run typecheck:packages` — clean (`tsc --noEmit -p tsconfig.packages.json`,
  exit 0, no output).
- `npm run lint` — exit 0, **0 errors / 135 warnings** (cap 136). Base tree
  measured the same way in a clean worktree at `f4a62f5` with the same
  `node_modules`: exit 0, **0 errors / 135 warnings**. The branch adds no
  warnings.
- `npm test` — exit 1, full suite:

```
 Test Files  1 failed | 266 passed (267)
      Tests  1 failed | 2715 passed (2716)
   Start at  20:23:32
   Duration  34.12s (tests 72%, import 13%, environment 7%, transform 6%, setup 2%, worker 1%)
```

  The only failure is `tests/rvc-helper.test.ts` (this Mac’s system `python3`
  is 3.9), which reproduces identically on the base commit and is noted in
  CONTEXT/HANDOFF as pre-existing. The waived macOS flake
  `tests/widget-registry.test.ts` passed on this run. Totals are the base
  2,712 plus the four new tests (pinning, enforcing-server regression, two
  logging tests): 2,716.

## Not done, on purpose

- Not pushed, no PR, no tag, no release.
- No new dependency, IPC channel, public state field, or protocol behavior.
- The password is never logged; the tests assert the log JSON for the three
  flows that carry a fake password.
