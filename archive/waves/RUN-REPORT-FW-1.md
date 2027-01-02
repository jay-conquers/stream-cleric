# Run report — Fix wave batch FW-1: #607 / #608, G1 revocation propagation

Builder: GLM 5.4 (ollama-cloud/glm-5.4) via OpenCode.
Branch: `fix/607-608-g1-revocation`, cut from main @ `704a383` (Merge PR #606).
Session: `ses_d568b5deeffe26ts3xTrYlEG9I`.
Outcome: **both findings fixed**, each from a probe re-materialized as a
regression test that was shown failing on the base commit first. The
Disclosures section covers a refusal-envelope observation, the full-suite
flake picture, and two things found and left as they were.

The first commit on the branch is the WIP claim row (`2ed8f29`), alone. No
push, no PR, no `collab/HANDOFF.md` edit. The WIP row stays on the branch for
the coordinator to clear when the work lands.

## What was wrong, and what changed

### #607 — in-session category-gated reads served the open-time snapshot

A session server is built once from the token's grants at open
(`buildServer(desk, version, board, token.grants)`). The generic read branch
registered the tools from that snapshot and never looked at the token again,
so `unban_requests_list` kept answering a session after the moderation grant
was taken off the stored token. The stateless path withheld it, because it
builds a server from the stored grants on every request.

- `src/main/mcp-server.ts`, the generic read branch of `buildServer`: a read
  whose tool has a category (`toolCategory(name) !== null`, the classification
  `visibleToolNames` is built from) now takes the fresh record on each call
  (`requestContext.getStore()?.refreshToken()`, the pattern
  `ask_memory_read` and the write dispatch already use) and answers
  `Tool <name> not found` when `toolGranted(fresh.grants, name)` is false or
  the record is gone. A read with no category is served exactly as before.
- No server is rebuilt per call and `ask_memory_read` is untouched. The
  stateless path still builds from the stored grants on every request and
  answers as before. The one place it now differs is a call the door admitted
  before a revoke (judgment 6), which it now refuses as well.
- `docs/design/mcp-server.md`: one sentence recording the rule.

### #608 — a revoked token kept receiving Ask pushes on its held SSE stream

`AskSessions` had no view of the token store. `push()` sent to every held
transport and touched each session, so a dead token's stream stayed open,
kept receiving viewer questions, and was never swept. `McpService`'s
revoke / setGrants / setExpiry / setEnabled only edit the store.

- `src/main/mcp-sessions.ts`: `AskSessions` takes a required `tokenLive`
  callback. `push()` asks it for each held session and drops a session whose
  token fails before anything is sent; `prune()` drops such sessions too, so
  the idle path and the periodic sweep close them even when nothing is pushed.
  A drop is the existing `drop()`: row out of the table, entry out of the held
  map, transport closed (which ends the client's stream).
- `src/main/mcp-server.ts`: `createMcpRouteHandler` supplies the check from
  the live store — the record is still there, the switch is on, the token has
  not expired on the handler's clock, and it still holds the Ask grant.
- `src/main/mcp-service.ts`: one line, handing the handler the store's switch
  (`enabled: () => this.store.enabled()`).
- `docs/design/mcp-server.md`: one paragraph recording the rule.

The HTTP session path needed no code change, and is pinned instead. Every
request, with a session id or without, is authenticated at the door by its
bearer against the store as it is now, before the session is looked at. A
revoked or expired token's request through its old session already answered
the same empty 401 `{}` as a fresh request. A token that only lost the Ask
grant still authenticates, so its request carrying the old session id is
answered like any fresh stateless request of that token. Both are tested.

The Ask board is untouched: no change to D10, the offer, the first reply
winning, seats, or the idle window.

## Fail-on-base evidence

The new file `tests/mcp-revocation.test.ts` (12 tests) was run against the
base commit twice, with only that file added:

1. A pristine export (`git archive 704a383`, dependencies linked in).
2. A detached git worktree at `704a383` with its own `npm ci`.

Both runs: **12 tests — 11 failed, 1 passed.** The base code is unchanged in
each. Every finding's test fails there at the finding's own assertion, after
its control steps passed:

| Test (final file) | Fails on base at | What the base did |
|---|---|---|
| #607 downgraded session's `unban_requests_list` | line 365 | Answered the in-session call with the queue rows after `moderation` was taken off |
| #607 still-granted read after an unrelated category is removed | line 399 | Served the rows where the refusal belongs, once moderation is removed |
| #607 every category-gated read, by the classification | line 436 | Served `unban_requests_list` in the session |
| #607 revoked after the door admitted the call, before its body arrived | line 459 | Status 200 with the queue rows; the desk read was made after the revoke |
| #608 revoked: push, stream, count | line 514 | Pushed the second question to the revoked token's stream |
| #608 revoked: next count, before any push | line 535 | `board.connected()` stayed true |
| #608 expiry passed | line 574 | Second push delivered |
| #608 switch turned off | line 602 | Second push delivered |
| #608 Ask grant taken off | line 632 | Second push delivered |
| #608 a still-valid token's session alongside a dropped one | line 660 | Pushed to the revoked token's stream |
| #608 switch off through `McpService` | line 700 | Second push delivered |

The one test that passes on the base is the resource guard (below); it
pins a boundary the fix relies on, not a regression.

On the branch: `npm test -- tests/mcp-revocation.test.ts` → **12 passed**,
three consecutive runs. The earlier ten-test version passed five
consecutive runs before the last two tests were added.

History of the test file, for the record. The red commit `a74301a` holds 10
tests; they failed 10/10 on the base export at the finding assertions.
`3b78cde` changed three things in the file, each a correction of mine: (a) my
`hold()` helper copied the stream object with a spread, which froze its
`ended` flag at `false` — the stream was in fact closing at the wire, and the
helper now returns the object itself; (b) I had first asserted the whole
in-session refusal body equals the stateless one, which is not true on the
base tree either (see disclosure 1), so the assertion now compares the refusal
text and `isError`, the parity the existing #476 test asserts; (c) the
control test's doomed token holds two sessions. `f7e5dbd` added the
admitted-then-revoked probe and the resource guard.

## Gates

Run on the final code tree (`f7e5dbd`) with `~/python3.12/bin` and
`~/node-v22.14.0-darwin-arm64/bin` first on PATH. After `f7e5dbd` only this
report and one sentence of the design note changed; no gate reads either
file. All four gates were run once more on that final tree, with the result
recorded at the end of this section.

| Gate | Result |
|---|---|
| `npm run typecheck` | clean (exit 0) |
| `npm run typecheck:packages` | clean (exit 0) |
| `npm run lint` | **0 errors / 134 warnings** (exit 0). Base tree: 0 errors / 134 warnings. The warning set is identical to the base's. |
| `npm test` | **283 files / 3,023 tests**. Best run: 283 passed / 3,023 passed (exit 0). All five runs are below. |

Suite count against the base: base **282 files / 3,011 tests**, branch
**283 files / 3,023 tests** — the new file and its 12 tests, nothing removed.

Five consecutive full runs on the branch, each alone on the machine:

| Run | Files | Tests | The one failure, if any |
|---|---|---|---|
| 1 | 282 passed / 1 failed | 3,022 passed / 1 failed | `tests/character-voices.test.ts` — "preview did not fall back" (a 4 s polling loop) |
| 2 | 282 / 1 | 3,022 / 1 | `tests/widget-registry.test.ts` browser timeout — the waived macOS flake |
| 3 | 283 passed / 0 failed | 3,023 passed / 0 failed | none |
| 4 | 282 / 1 | 3,022 / 1 | `tests/widget-registry.test.ts` — waived |
| 5 | 282 / 1 | 3,022 / 1 | `tests/widget-registry.test.ts` — waived |

The base tree, in a detached worktree at `704a383` with its own install, over
three full runs: 282 files / 3,011 tests; run 1 all passed; run 2 failed one
(`tests/rvc-runtime.test.ts`, the download-bytes timing test); run 3 failed
one (`tests/widget-registry.test.ts`). So with no change of mine this machine
already sheds about one varying timing test per full run under load.

Disclosure 2 — the run-1 failure is not on the waived list. It is in a file
and an area this diff does not touch (character voices). It passed 29/29 in
isolation three times, and in full runs 2–5. I did not establish why it missed
its 4 s window in run 1. The gate as the brief states it (green except the
waived widget-registry flake) is met by runs 2–5 and cleanly by run 3; run 1 is
reported rather than dropped.

Re-run on the final tree (the branch tip plus this report and the design
note sentence): `npm run typecheck` clean; `npm run typecheck:packages`
clean; `npm run lint` 0 errors / 134 warnings; `npm test` **283 files
passed, 3,023 tests passed, 0 failed** (exit 0).

## Do the tests detect the fix?

A mutation check was run in a throwaway copy of the branch tree: 13 single
changes to the fix, each followed by the new file.

| Change | Result |
|---|---|
| #607 per-call re-check never applies | killed (4 tests fail) |
| #607 refusal text changed | killed (4) |
| #607 a dead token still served | killed (1) |
| #607 re-check extended to ungated reads | survived — see judgment 8 |
| #608 `push()` does not check the token | killed (5) |
| #608 `prune()` does not drop dead-token sessions | killed (2) |
| #608 expiry ignored | killed (1) |
| #608 Ask grant ignored | killed (1) |
| #608 switch ignored | killed (2) |
| #608 a missing record reads as a live Ask token | killed (4) |
| #608 drop leaves the stream open | killed (7) |
| #608 drop leaves the row in the table | survived — equivalent change |
| `McpService` does not hand over the switch | killed (1) |

The "row left in the table" change is equivalent, and was checked rather than
assumed: with `drop()` no longer removing the row itself, `board.connected()`
was already false in the same turn as the push, because the transport's
`onclose` callback removes the same row synchronously.

## Judgment calls

1. **"Token disabled" is the MCP switch.** A token record has no enabled flag.
   The brief's variant `setEnabled(false)` is `McpStore.setEnabled` /
   `McpService.setEnabled`, the switch that takes `/mcp` off. The route's
   removal does not touch a stream that is already open, which is the gap. The
   check therefore includes the switch. This is the only part of the fix
   outside the two files the brief names: `mcp-service.ts` gains one line that
   passes the switch to the handler, because the handler reads the store only
   through the accessors `McpService` gives it. No other claim on the board
   covers that file; the WIP row names it.
2. **The switch accessor is optional and defaults to on.** A handler built
   without it behaves as before on a switch change. Every existing test that
   mounts a handler directly keeps working unchanged, and a test at the
   `McpService` level pins that production wiring supplies it.
3. **The check callback is required.** `AskSessions` cannot be built without
   `tokenLive`; the one place that builds it is the route handler.
4. **The write path's re-check was not refactored.** `refreshToken` and the
   `grantRefusal` dispatch checks are byte-identical to the base. The session
   check makes its own lookup by token id in the same form rather than sharing
   a helper with the verified write path.
5. **The HTTP session path: verified, not changed.** See the #608 section.
6. **A call admitted before a revoke.** The door authenticates a request when
   its headers arrive and reads its body afterwards. A probe was added for the
   case this leaves open for the read fixed here: on the base, a call admitted
   while the token was valid returned the queue rows after the revoke. With the
   fix it is refused: through a session, as the 404 `Session not found` a
   closed session always answers (the revoke dropped it); with no session id,
   as `Tool unban_requests_list not found`. Both wordings already exist.
7. **Resources.** Every resource is registered for every token and a resource
   read is not re-checked. No resource names a category-gated read today, so
   there was nothing to fix and nothing was changed. A guard test now fails the
   day one is added, so that read gets the same re-check on the resource path.
8. **Ungated reads are not re-checked, as instructed.** They follow the path
   they had. One consequence is recorded rather than pinned: an ungated read
   admitted before a revoke still completes after it. The mutation that
   extends the re-check to ungated reads survives for that reason alone; a
   test to kill it would have to assert that a revoked token's admitted read
   is served, which did not seem right to pin.
9. **Dropping is immediate on the next event, not on the store write.** The
   sessions learn of a change at the next push, at the next count
   (`board.connected()` prunes first, so it answers correctly at once), at the
   next request carrying a session id, or within the minute through the
   periodic sweep. No push reaches a dead session in between.
10. **A narrowed token that is re-granted is served again by the same session**
    for a category the session was opened with, because the stored state
    grants it again. Nothing is served that the stored token does not grant.
11. **Docs.** The design document is the standing description of these
    semantics, so it records both rules in two places. No test reads it.

## Disclosures

1. **The two paths carry the same refusal text in different envelopes, on the
   base tree as well.** Stateless, an unregistered tool is a JSON-RPC `error`
   (`-32602`, `"Tool unban_requests_list not found"`) in an SSE frame. In a
   session, a registered tool that refuses is a JSON-RPC `result` with
   `isError: true` and the same text, as JSON. The verified #476 write refusal
   already has exactly this pair (`moderate_ban`: `error -32602` stateless,
   `isError` result in a session), as does `ask_memory_read`. Nothing was
   changed here: the in-session read refusal uses the shape every in-session
   refusal already has, and the client-read text is identical on both paths.
   Recorded because the brief says "parity with the stateless call".
2. **Full-suite run 1** failed `tests/character-voices.test.ts` once. See the
   Gates section.
3. **Scope left as found, for the register.**
   - The door authenticates before the body arrives (judgment 6). For writes
     the dispatch re-checks cover it; for ungated reads and for local tools
     nothing re-checks after admission. Not in this brief.
   - Resources are registered for every token without a grant filter
     (judgment 7). Harmless while no resource names a gated read; the guard
     test marks the line.

## Files changed

| File | Change |
|---|---|
| `src/main/mcp-server.ts` | #607 read branch re-check; #608 `tokenLive` supplied from the store; `enabled` option; doc comments |
| `src/main/mcp-sessions.ts` | #608 `tokenLive` option; `push()` and `prune()` drop sessions whose token fails; header comment |
| `src/main/mcp-service.ts` | One line: hands the handler the store's switch |
| `tests/mcp-revocation.test.ts` | New: 12 tests (5 for #607 including the guard, 7 for #608) |
| `docs/design/mcp-server.md` | The two rules recorded |
| `collab/WIP.md` | The claim row (first commit), later widened to name `mcp-service.ts` and the design note |
| `RUN-REPORT-FW-1.md` | This file |

No new tool, grant category, Settings slice, IPC channel, error wording, or
audit record. No MCP call can change a token's grants, expiry, or state.

## Commits on `fix/607-608-g1-revocation`

- `2ed8f29` WIP: claim FW-1 #607/#608 G1 revocation propagation (GLM 5.4 via OpenCode)
- `a74301a` test(mcp): FW-1 regression tests for #607/#608 G1 revocation propagation (red on base 704a383)
- `3b78cde` fix(mcp): FW-1 #607/#608 — a session follows its token's stored state
- `f7e5dbd` test(mcp): FW-1 — pin the admitted-then-revoked window and the resource boundary
- Run report commit (this file)
