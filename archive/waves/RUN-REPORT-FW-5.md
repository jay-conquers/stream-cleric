# RUN-REPORT FW-5 — Audit: completeness, gating, and integrity (#617–#622)

Model: DeepSeek V4 Pro via OpenCode. Branch `fix/fw5-audit-integrity` from main
`a4e8a19`. Session `ses_d55fedc36ffeHKaEBwX36EbeRH`.

The D8 cluster: the audit must record what happened, be readable only by whom
it should, and not wash itself. Each finding was reproduced as a regression
test first (all 18 fail on base `a4e8a19`), then fixed to green.

---

## Per-finding fix summary

### #617 — sensitive reads with no audit record

- `GET /api/chat/recent` (`src/main/mcp-service.ts`): the guard now records a
  `chat_recent` entry in the same shape the MCP tool produces
  (`Read recent chat (N lines).`, `result: ok`, `confirm: none`), reading the
  desk's chat for the line count. The route and the MCP handler now share one
  `McpRateLimit` instance (`createMcpRouteHandler` gained a `limit` option;
  `McpService` passes its own), so the same lines cannot be read at double the
  intended rate.
- `AUDITED_READ_TOOL_NAMES` (`src/shared/mcp-tools.ts`) grew from three to five:
  `unban_requests_list` and `ask_pending` were added. `unban_requests_list`
  flows through the existing `readTool` → `recordSensitiveRead` seam;
  `ask_pending` records in `registerAskTool` through the same seam.
- Ask question pushes (`src/main/mcp-sessions.ts`): `push()` records one entry
  per push event, attributed to the viewer, with the question in the summary
  and kept in `args` as `{ tool: "ask_question", questionId, question }`.

### #618 — `audit_recent` readable by any token, and unrecorded

Jay's ruling (binding) applied: `audit_recent` sits behind the existing
`safety` category. `READ_CATEGORY` in `src/shared/mcp-policy.ts` gains
`audit_recent: "safety"`; no seventh category, no dedicated grant. This is
enforced at the two points every category-gated read is: visibility
(`visibleToolNames` hides it from a token without the grant) and the read
path's re-check (`buildServer` answers `Tool audit_recent not found`). The
granted read is itself recorded (`Read recent audit (N entries).`) — and it is
**not** added to `AUDITED_READ_TOOL_NAMES`, so its record is an ordinary
rank-2 entry and cannot self-efface (see judgment calls).

### #619 — attempts that never reach a record

- **Ungranted guarded / unknown tools**: `countedBucket` now returns the
  `guarded` bucket for an ungranted guarded tool and for an unknown tool name,
  and the handler records a `That tool is not available.` row before the SDK
  answers `Tool <name> not found`. `tools/list`/`initialize` and the other
  uncounted RPC methods are untouched.
- **Failed sensitive reads**: `readTool` wraps the desk reader in a try/catch
  and records the throwing read (`result: error`, `confirm: none`, `error`)
  via `recordFailedSensitiveRead`, for audited reads only.
- **Preflight throws**: `runWrite` is now a thin wrapper around
  `runWriteInner`; any pre-dialog desk throw (a preflight read, `messageTarget`,
  or `confirmDetail`) is caught and recorded as an error row instead of
  vanishing.
- **Pre-auth refusals** (no-token, batch, oversize): recorded as counted
  summaries — see below.

### #620 — audit fidelity

- **Explicit truncation**: `plain()` now caps strings at `PLAIN_STRING_MAX`
  (20,000) and arrays at `PLAIN_ARRAY_MAX` (200) — enough to hold the full
  accepted call (persona prompts to 20,000 chars; blocked-word lists to 200;
  scene maps to 200 bindings). Where a cap still cuts, the stored value carries
  a marker: a string becomes `excerpt… (N chars)`, an array keeps a
  `… (N items)` tail item in place of its last real item (so the marked array
  stays within the cap and does not re-truncate on reload).
- **`actions_panic` / `actions_set_enabled`**: `priorState` reads the desk's
  `actions()` enabled flag (`{ enabled }`), and `resultingState` records the
  new flag (`{ enabled: call.enabled }` / `{ enabled: false }`).
- **`before: null` de-conflation**: `priorState` now returns
  `{ unavailable: true }` (type `McpAuditBeforeUnavailable`) where a snapshot
  read threw or its store is unavailable, reserving `null` for "the row did not
  exist". The outer catch and every `!read.ok` / `!prepared.ok` / `!table.ok`
  branch in `priorState` returns the marker.

### #621 — ring self-washing becomes detectable

Entries gain a monotonic `seq` number (continued from the file's max on load).
`McpAudit` tracks `evicted` (persisted as a top-level file field, additive) and
`exportJson` carries `evicted` plus `sequence: { first, last }`. Ring size and
the class-aware trim are unchanged.

### #622 — secret-shaped arg text stored verbatim

`plain()` runs every string through `redactText` at record time (the treatment
errors already get), so a bearer-shaped string planted in a `chat_send` text is
stored redacted in the entry and in `exportJson()`. The diagnostics exemption
stays — see judgment calls.

---

## The counted-summary mechanism (pre-auth refusals)

`McpAudit.counted(tool, label, summary)` keeps **one entry per refusal kind**,
keyed by its `tool` name (`auth_refused`, `batch_refused`, `oversize_refused`).
A refusal **updates that single entry in place** — its summary and sequence
number are replaced — rather than appending a row per attempt. The update is
synchronous (so the count is current as soon as the refusal is handled); only
the file write rides the existing serialized write chain. This is the smallest
mechanism consistent with the codebase: the handler's existing `refused`
counter shape (a monotonic count, previously only logged) is surfaced into the
audit as one coalesced row, so an unauthenticated flood cannot wash the ring by
writing the log it is probing — it only ever touches its own single row.

---

## Pinned audit expectations changed (each traced to a finding)

`tests/mcp-audit.test.ts`:

1. *round-trips the detail fields* — expected entries gain `seq` (#621).
2. *loads a stored file … oldest reads before any write* — the live-vs-loaded
   comparison strips `seq` (the hand-written file predates the field) (#621).
3. *keeps a landed reply…* and *lets a reply with nothing in it…* — the oldest
   kept entry is asserted with `seq: 1` (#621).
4. *loads a stored file … live ring trims* — live-vs-loaded comparison strips
   `seq` (#621).
5. *records a reply that lands … nothing for ask_pending* — `ask_pending` is now
   recorded, so the "nothing" assertion becomes an `ask_pending` row and every
   full-equality entry gains `seq` (#617, #621).
6. *shows the scrubbed start of a reply … keeps the reply whole* — the kept
   reply's URL is now redacted at the source (#622).
7. *records Shield Mode … failed prior read* and *records poll graph style …* —
   the failed prior read's `before` is now `{ unavailable: true }` (#620).
8. *keeps a failed write's prior state…* — the failed prior-state reads'
   `before` is `{ unavailable: true }` (#620).
9. *leaves an ordinary read … never records audit_recent* — rewritten: ordinary
   reads stay unrecorded, `audit_recent` is gated and recorded, and a failed
   sensitive read now records (#618, #619).
10. *records exactly the reads the shared list names* — five audited reads plus
    `audit_recent`'s own read (#617, #618).
11. *exports every entry…* — the export header now carries `evicted` and
    `sequence`, and the first entry carries `seq` (#621).

Other files:

12. `tests/diagnostics-export.test.ts` *keeps the MCP audit payload…* — the
    seeded `?page=2` query is now dropped by the source redaction (#622); the
    section still round-trips byte-for-byte.
13. `tests/mcp.test.ts` *answers an expired token…* — the pre-auth refusal now
    records an `auth_refused` counted summary (#619).
14. `tests/mcp.test.ts` *lists read, local, and live tools…* — `audit_recent`
    moves to the hidden list (safety-gated) and the no-grant read is refused
    (#618).
15. `tests/mcp-grant-recheck.test.ts` and `tests/mcp-fuzz.test.ts` *refuses a
    batch body…* — the batch refusal records a `batch_refused` counted summary
    (#619).
16. `tests/mcp-revocation.test.ts` *re-checks every read that needs a
    category…* — the gated list now includes `audit_recent` (#618).

---

## Fail-on-base evidence

`tests/fw5-audit-integrity.test.ts` (18 tests) — **18/18 fail on base
`a4e8a19`** and **18/18 pass on the fixed tree**. The base failures are the
findings' own assertions: the route read left 0 entries, `unban_requests_list`
and `ask_pending` left no record, the Ask push left no record, the MCP/route
limiters were separate (route still 200 after the MCP bucket was exhausted),
`audit_recent` was served to a no-grant token and unrecorded, ungranted and
unknown tools neither throttled nor recorded, a failed `chat_recent` and a
preflight throw left nothing, pre-auth refusals left nothing, a 5,000-char
prompt stored at 2,000, a 100-word list stored at 64, `actions_panic` /
`actions_set_enabled` had no before/after, a snapshot failure conflated with
`before: null`, entries carried no sequence and the export carried no dropped
count, a bearer-shaped arg stored verbatim, and the audited list named three
tools instead of five.

---

## Judgment calls

1. **`audit_recent` record is not an audited read.** It is recorded but not
   added to `AUDITED_READ_TOOL_NAMES`, so its entry is rank 2 (evicted
   oldest-first with writes), not rank 0 — the record of reading the audit does
   not wash itself.
2. **Push record shape.** A push has no token, so the record uses a pseudo-tool
   name `ask_question`, attributes `label` to the viewer's display name, and
   keeps the question in `args` (a new `McpAskPushCall` type), mirroring
   `ask_reply`. The route read and the push record carry no `session` (neither
   is inside a token's session).
3. **Counted summaries, three kinds.** `auth_refused`, `batch_refused`,
   `oversize_refused`, one coalesced row each; the count updates in place.
4. **Diagnostics exemption stays (#622).** With args redacted at the source the
   audit section carries nothing unredacted by construction. The exemption
   cannot simply be removed: `redactDeep` treats a `session` key as
   secret-shaped and would blank the audit's session correlation ids, which are
   not secrets. Documented in `src/main/diagnostics.ts` and shown by the
   by-construction test in `tests/diagnostics-export.test.ts`.
5. **Truncation marker vocabulary.** `… (N chars)` / `… (N items)` follow the
   codebase's `faithfulDigest` marked-excerpt convention. The array marker
   replaces the last real item so the marked array stays within the cap.
6. **Caps raised, not reshaped.** The string and array caps are raised to the
   largest accepted call (20,000 / 200); the marker is the floor for anything
   still over the cap (which the planner already refuses). The file format is
   unchanged apart from additive fields (`seq`, top-level `evicted`).

---

## Gates (final tree, `~/python3.12/bin` and `~/node-v22.14.0-darwin-arm64/bin`
first on PATH)

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — **0 errors, 134 warnings** (identical to base; no new
  warnings).
- `npm test` — **3090 passed / 1 failed (3091 total)**. The single failure is
  `tests/widget-registry.test.ts` ("checks, reviews, and confirms from the
  library in a browser", the macOS browser timeout) — Jay's standing waived
  flake. `tests/rvc-runtime.test.ts` passed.

New regression tests: `tests/fw5-audit-integrity.test.ts` (18 tests), all
green.

Files changed: `src/main/mcp-audit.ts`, `src/main/mcp-server.ts`,
`src/main/mcp-service.ts`, `src/main/mcp-sessions.ts`, `src/main/diagnostics.ts`,
`src/shared/mcp-policy.ts`, `src/shared/mcp-tools.ts`, `src/shared/mcp.ts`, and
the pinned test files listed above.
