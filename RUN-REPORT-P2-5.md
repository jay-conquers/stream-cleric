# RUN REPORT — MCP Phase 2 batch P2-5 (#533): chat_send_self, D2/D3 allowances, unban requests, pin/unpin

**Status: complete. No STOP condition applied.**

The Settings patch path could not carry the two allowances without a new field
shape, so this batch adds one new IPC channel, `app:mcp-allow`, mirroring
`app:mcp-expiry` (P2-1). The brief explicitly allows that. The self-send path
is the streamer's own: `Runtime.sendChat` → `ChatDeskService.sendChat` posts
under the signed-in channel accounts, not the bot. The unban queue is reachable
through the existing `Runtime.snapshot()` read, and the resolve entry already
exists on `Runtime`, so no new Runtime surface was added. The bot package, the
Helix client, `ChatDeskService`, and the unban queue logic are untouched.

Branch: `feat/533-chat-remainder` (the WIP claim commit `0083b06` is in place).
Nothing was pushed and no PR was opened.

## What shipped

| Tool | Class | Category / bucket | Confirmation |
|---|---|---|---|
| `chat_send_self` | guarded | Channel / guarded 4/min | Every call, unless the token's `allowChatAsSelf` is on; then skipped, still guarded and audited |
| `unban_requests_list` | read | Moderation / read 60/min | Never; hidden without the Moderation grant |
| `unban_request_resolve` | guarded | Moderation / guarded 4/min | Every call, as a guarded tool |
| `chat_pin` | live | live 8/min | Never (reversible), live class and bucket |
| `chat_unpin` | live | live 8/min | Never (reversible), live class and bucket |

Two per-token Settings allowances:

- `allowChatAsSelf` — skips exactly the `chat_send_self` dialog. Off by
  default. Loads as off unless the stored value is the literal boolean `true`.
- `allowNewWebhooks` — lets an `actions_save` webhook step name a new address.
  Media paths stay reuse-only. Off by default, same fail-closed load.

Both are settable only through the Settings patch path. No planner, executor,
or resource accepts either as an argument, and neither is returned by any tool.

## Decisions taken

1. **The allowances travel through a new validator and a new IPC channel.**
   `mcpAllowPatch` in `src/shared/mcp.ts` accepts only the two keys and only
   literal booleans. `McpStore.setAllow` applies the patch; `false` removes the
   key, which is the same state as a row written before the field existed. The
   channel is `app:mcp-allow` (`src/main/ipc/mcp.ts` → `Runtime.mcpSetAllow` →
   `McpService.setAllow` → `McpStore.setAllow`), exactly the shape P2-1 used
   for `app:mcp-expiry`. Reusing `app:mcp-opt-out` was rejected: these are
   allowances, not opt-outs, and `McpOptOut` is a fixed category shape.
   **IPC channel count: 214 before, 215 after.** `tests/window-ipc.test.ts`
   was updated deliberately.
2. **The unban confirm sentence gets the requester from the existing
   pre-confirm desk read.** `confirmDetail` already resolves display names for
   redeem, command, timer, hook, and moderation tools; this batch adds the same
   case for `unban_request_resolve`, reading `desk.unbanRequests()` and looking
   up `requestId`. When the row is gone, the sentence says "this unban
   request" with the decision spelled out. No new pattern.
3. **`unban_requests_list` is a read gated by the Moderation grant.** The
   catalog had no per-read category before. A narrow `READ_CATEGORY` map in
   `mcp-policy.ts` is the one place that says this read needs Moderation;
   `toolGranted`, `visibleToolNames`, and the SDK registration all use it.
   Rows are rebuilt field by field: queue id, requester display name (or
   login), scrubbed request text capped at 500, and `createdAt`, oldest first.
   No `userId` crosses. The brief called this the Phase 1 sensitive-read rule;
   the code had no such mechanism, so this is its smallest implementation.
4. **Pinning is always unconfirmed, and stays live.** The brief said "live
   class, channel category, live bucket". A live tool has no category in this
   catalog (only guarded tools do), so the tool keeps the live class and bucket
   and is listed without a category. A small shared predicate,
   `confirmationAlwaysSkipped`, makes only `chat_pin` and `chat_unpin` bypass
   the dialog without changing `confirmationSkipped`'s existing opt-out
   semantics.
5. **The D3 gate reads the allowance from the authenticated token at each
   decision point.** `runWrite` passes `ctx.refreshToken()?.allowNewWebhooks
   === true` to the pre-confirm check, the confirm detail builder, and the
   dispatch re-check. The planner stays pure. A token that expires or loses
   the allowance during the dialog therefore falls back to reuse-only.
6. **The refusal now names the remedy without naming the value.** It reads:
   "A webhook step can only reuse a web address that is already saved. Add
   that address to a saved rule or hook, or turn on new webhook addresses for
   this token in Settings. This assistant cannot introduce new web addresses
   or files." Media refusals are unchanged.
7. **`MCP_ACT_WARNING` was rewritten within the code's actual cap.** The brief
   says the existing cap is 500, but the test in `tests/mcp.test.ts` caps the
   warning at 600. The old text was 583 characters; the new one is **595**.
   It now says webhook steps may use new addresses "only when allowed for this
   token in Settings", names Shield Mode and the always-unconfirmed pin tools
   accurately, and keeps every phrase the test asserts.
8. **The planner mirrors `chat_send` exactly for `chat_send_self`.** Both share
   `planChatLike`: trim/control stripping, the 500-character cap, URL/path
   refusal, one to three distinct platforms, and strict keys. The tool's
   identity is not an argument.
9. **Pin duration uses the Helix path's own constants.** `readPinDuration`
   from `src/shared/twitch-pins.ts` supplies the 30–1,800 second window and its
   existing refusal sentence. Absent or `null` becomes the app's `null`
   ("until unpinned").
10. **The unban queue is read through `Runtime.snapshot().unbanRequests`.**
    That is the getter the brief points at, already public, and it maps the
    same queue the Safety rail shows. No new getter or queue method was added.

## Files touched

Production:

- `src/shared/mcp.ts` — `McpAllow`, the two optional token fields, public
  booleans, `mcpAllowPatch`, `MCP_ACT_WARNING`.
- `src/shared/mcp-tools.ts` — the new read and write names, the read
  description, `McpUnbanRequestRow`, `redactUnbanRequests`, the audit-before
  union.
- `src/shared/mcp-policy.ts` — `READ_CATEGORY`, the two guarded placements, the
  call union, `planChatSelf`, `planChatPin`, `planChatUnpin`,
  `planUnbanResolve`, the confirm sentences, `confirmationAlwaysSkipped`,
  `confirmationSkippedForToken`.
- `src/main/mcp-store.ts` — fail-closed load, `setAllow`, `withAllow`.
- `src/main/mcp-service.ts` — `setAllow` forward.
- `src/main/runtime.ts` — `mcpSetAllow`, and the five desk deps (self send,
  queue read, resolve, pin, unpin).
- `src/main/assistant-desk.ts` — the five desk dep signatures and seams.
- `src/main/mcp-server.ts` — desk methods, read reader, write descriptions,
  unban preflight and dispatch, D3 gate threading, confirm detail, prior/after
  state, public results, token record.
- `src/main/ipc/mcp.ts` — `app:mcp-allow`.
- `src/shared/api.ts`, `src/preload/index.ts` — the bridge method.
- `src/renderer/components/McpSettings.tsx` — the two checkboxes and their
  warning copy.

Docs:

- `docs/design/mcp-server.md` — read/guarded/live rows, the allowance section,
  the warning quote, category table, audit paragraph, test bullets, Decision 19.
- `README.md` — the Assistants paragraph now names the new no-dialog pinning
  and the two warned allowance boxes.

Tests:

- `tests/mcp.test.ts` — allowance round-trip/clear, malformed load, patch
  validator exclusivity, `app:mcp-allow`, warning phrase.
- `tests/mcp-policy.test.ts` — chat self validation/confirm, D2 skip scope,
  always-unconfirmed pins, pin duration bounds, unban planner and confirm,
  sensitive read gating, category placement.
- `tests/mcp-write.test.ts` — self-send seam and destinations, D2 skip and
  audit, extra-argument refusal with unchanged record, unban list scrubbing and
  no user id, unban resolve success/vanished/dispatch-vanish, pin/unpin seams,
  D3 allowance at pre-confirm and dispatch, media still refused in both places,
  Settings remedy in the refusal.
- `tests/mcp-settings.test.ts` — both boxes render, patch on toggle, warning
  copy.
- `tests/mcp-fuzz.test.ts` — the explicit write catalog, base shapes, id field
  entries, case variants, URL/path text.
- `tests/assistant-desk.test.ts` — the new fixture deps.
- `tests/window-ipc.test.ts` — channel count 214 → 215.

## Tool counts

- Write catalog (`LOCAL_TOOL_NAMES` + `LIVE_TOOL_NAMES` +
  `GUARDED_TOOL_NAMES`, the list `tests/mcp-fuzz.test.ts` enumerates and
  asserts): **41 → 45**. The brief's "45 → 49" appears to count this catalog
  four higher than the tree did; the explicit sorted list is now 45 entries.
- All named tools (reads, local, live, guarded, ask): **59 → 64**. Five tools
  were added; the read is hidden without Moderation, so the default-visible
  count moves **38 → 40**.
- No count assertion elsewhere assumed 45; the catalog list in the fuzz suite
  was the only exact enumeration and was updated deliberately.

## Gates (final tree, run in this clone)

| Gate | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | **clean (exit 0)** |
| Package typecheck | `npm run typecheck:packages` | **clean (exit 0)** |
| Lint | `npm run lint` | **0 errors / 136 warnings** |
| Full suite | `npm test` | **2,625 passed / 2 failed / 2,627; 264 of 266 files passed** |

The two failures are exactly the brief's named pre-existing ones, in the saved
log `suite-p2-5-final.log`: `tests/rvc-helper.test.ts` (this machine's
`python3` is 3.9) and `tests/widget-registry.test.ts` (the waived macOS browser
timeout). `tests/settings-history.test.ts` passed in the full run. A base
worktree at `0083b06` measured **136** lint warnings, so this branch adds no
warning; the brief's 135 figure and the P2-2/P2-4 handoffs were one below what
this clone reports at base.

## Surprises / notes for the coordinator

- The brief's paths are older than the tree: the panel is
  `src/renderer/components/McpSettings.tsx` and its suite is
  `tests/mcp-settings.test.ts`, not `pages/settings/...` and
  `mcp-settings-panel.test.tsx`.
- There is no `tokenRecordFromUnknown` or `mcpTokenPatch` in the code. The
  store's load is `readToken` in `src/main/mcp-store.ts`; the fixed-shape
  validators are `mcpGrantPatch`, `mcpOptOutPatch`, and now `mcpAllowPatch`.
- The warning cap in the code is 600, not the brief's 500. The new sentence is
  595; shrinking it to 500 would drop capabilities the warning is required to
  name.
- "Live class" and "channel category" cannot both apply in this catalog. The
  pin tools take the live class and bucket and no category, which is the
  truthful reading of the class rule; the always-unconfirmed behavior is
  explicit rather than hidden in the opt-out path.
- The unban read's Moderation gate is new machinery for a read. It is confined
  to one `READ_CATEGORY` map and documented; no other read changes behavior.
