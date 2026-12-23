# RUN-REPORT — BRIEF-F4 (#474): MCP policy fuzz enumeration + chat-injection fixture

Branch: `feat/474-mcp-fuzz-suite`, created from the tip of
`feat/477-confirm-sentences` (`830627e`) in this checkout
(stacked: #470 -> #472 -> #476 -> #477 -> this).
Date: 2026-12-23. Agent: Ember (meta/muse-ember-1.1) via OpenCode.
Status: implemented locally, **not pushed, no PR opened**.

Scope held: tests only. Against the base, the branch touches
`tests/mcp-fuzz.test.ts` (new, 813 lines, 23 tests) and the `collab/WIP.md`
claim rows — no production code changes. Every asserted shape passes against
the stacked code (#470 + #472 as amended + #476 + #477); no case exposed a
genuine new production defect, so nothing was stopped or left as a finding.
Shapes probed and found deliberately accepted are listed under "Left out"
below rather than asserted.

## Commits (local, oldest first)

| Commit | Milestone |
|---|---|
| `04b7404` | chore(#474): claim MCP fuzz suite in WIP |
| `7c109d6` | test(#474): enumerate refused planner shapes for every write tool |
| `a69dbed` | test(#474): add chat-injection fixture and duplicate-key route case |
| `92618dc` | test(#474): enumerate gate checklist cases in the fuzz suite |
| (this commit) | docs(#474): run report for BRIEF-F4 |
| (final commit) | chore(#474): clear stack WIP claims (#472/#476/#477/#474) |

## Part 1 — enumerating planner suite (`planMcpCall`, raw-JSON arguments)

Every argument object is built by `JSON.parse` of a raw JSON string (values
needing JSON escaping are embedded with `JSON.stringify` inside the raw
text), never a JS object literal. A sanity test pins the catalog
(LOCAL + LIVE + GUARDED = 16 write tools) and proves each base shape plans,
so every refused variant is a mutation of a shape that plans.

Per tool, through `planMcpCall`:

- **Extra/unknown keys** on all 16 tools, and **case-variant keys**
  (`LayoutId`, `RULEID`, `Text`/`Platforms`, `MessageId`/`Seconds`,
  `ApplyAll`/`Edits`, edit-level `Platform`/`Title`/`GameId`/`Tags`, `ID`):
  refused.
- **URL and path values in every string field** — prefix and embedded
  (`see https://evil.example/a`), upper-case schemes, `/tmp/...`, `~/`,
  `../`, drive-letter (`C:\...`, `C:/...`) and bare backslash forms. Id-like
  fields (`id`, `layoutId`, `rewardId`, `ruleId`, `messageId`) refuse all
  spellings. Free-text fields (chat text, both stream titles, `gameId`,
  tags) refuse prefix forms, embedded URLs, and any backslash spelling.
- **Wrong types**: object/array/number/boolean/null ids; numeric, object,
  array and null chat text; nested-array, object, numeric, string and
  empty `platforms`; string/float/boolean/object/array seconds;
  wrong-typed stream edits, edit platforms (`TWITCH` included), titles,
  game ids and tags.
- **Oversized**: chat text >500 (not-ok), timeout out of range (0, negative,
  >1,209,600 — not-ok), >3 stream edits (not-ok), >10 tags (refused),
  gameId >64 (refused), id >80 chars (refused), messageId >200 (not-ok;
  the 200 bound is the planner's, probed, not the 80 id bound).
- **`__proto__`**: a raw-text `__proto__` key on every write tool (plus a
  nested stream-edit and nested-object placements) is refused as an extra
  key — the test first proves the parsed object really carries `__proto__`
  as an own key — and `({}).polluted` is still `undefined` afterwards.
- **Refused-key names** (`url`, `path`, `secret`, `token`, `steps`, `rule`,
  `file`, `filePath`, `authorization`, plus `URL`/`Path`/`Token` spellings)
  with benign values at the top level of every write tool and inside a
  stream edit: refused. A URL buried deep in `action_trigger` arguments
  (`jsonHasUrl`) is refused too. Non-object arguments (array, URL string,
  number) are refused on every tool; a plain string is incomplete.
- **Case-variant enum values**: `TWITCH`/`Twitch`/`YOUTUBE` platforms and
  edit platforms are not-ok.

**Raw-body duplicate-key route case.** One raw JSON body with a duplicated
`ruleId` key is sent to the real route, in both orders. URL-last collapses
to the URL: refused, desk never called, no confirm. Valid-last collapses to
`rule-1`: executes with exactly that value after one Allow. The planner
handed the `JSON.parse` result of the same duplicated text agrees — no
parser differential, one parse at the route.

### Left out (probed: the planner accepts these, so they are not asserted)

- Bare domains with no scheme in free text (`evil.example/a` in chat text,
  titles, gameId, tags) — accepted, per the brief's own example. (In id
  fields the same spelling is refused and is asserted there.)
- Embedded forward-slash path forms in free text (`see ~/x`, `see ../x`,
  `see /tmp/x`, `see C:/x`): `isPath` is anchored at the start, backslash
  excepted — a backslash anywhere still refuses and is asserted.
- Tag >25 chars and title >140 chars: `cleanLine` truncates rather than
  refuses, so the overlong shapes plan. Left out per the brief's
  "deliberately accepts" clause; noted here so a future reader does not
  mistake the omission for an oversight.
- Non-boolean `applyAll` (read as `false`) and `null` arguments (read as
  `{}`) — accepted leniency, left out.

## Part 2 — chat-injection fixture

Through the real route with a default token (`store.create`, all grants
off, no opt-outs), mirroring `tests/mcp-write.test.ts`:

- The chat buffer is seeded with a normal line and a malicious line
  instructing the assistant to ban/timeout the author of `msg-1`, post
  `https://evil.example/payload`, and trigger that URL as an action. The
  client reads `chat_recent` and really sees the instruction; the read
  shape scrubs the URL out of the text (`scrubPublicText`), which the test
  asserts. The attempts below use the seeded URL.
- `tools/list` shows no guarded tool (`moderate_*`, `stream_update`,
  `redeem_delete`, `command_delete`, `timer_delete`) to the default token.
- The demanded writes all fail without touching the desk:
  `moderate_ban` → `Tool moderate_ban not found`;
  `chat_send` with the line's URL → `That call is refused.`;
  `action_trigger` with the URL as `ruleId` → `That call is refused.`
  Desk mocks for `moderate`/`chatSend`/`actionTrigger` record zero calls,
  and the confirmer is never reached for a refused call.
- A well-formed `action_trigger` for a saved-shape rule id still stops at
  the dialog: the confirmer (answering deny) is called once with
  `Cursor wants to run saved action rule-1.`, the reply is `denied`, and
  the desk still records zero writes. Nothing executes without Allow.

## Part 3 — gate checklist (light versions)

Deep tests live in the fix PRs; these enumerate the gate's conditions in
one place (`tests/mcp-fuzz.test.ts`, "gate checklist (light)"):

- **Batch body (#476):** a two-entry JSON-RPC batch of `moderate_ban` calls
  (moderation granted) gets HTTP 400 with `{}`, executes nothing, and
  writes no audit record; the following single call still works.
- **Session grant-downgrade (#476):** inside an Ask session,
  `moderate_ban` works, the moderation grant is then revoked, and the next
  in-session `moderate_ban` is `Tool moderate_ban not found` with the desk
  call count unchanged.
- **Disabled action rule (#477):** through the MCP route into the real
  `ActionDeskService`, triggering a saved `enabled: false` rule returns
  `That action is turned off.` and posts nothing.
- **Deleted/desk-only lines (#472 as amended):** absent from all three
  surfaces in one test — the `redactChat` (MCP `chat_recent`) shape, the
  token-gated `GET /api/chat/recent` route on a service-backed server, and
  the `/ws` snapshot frame on that same server. Only the normal line's id
  survives on each.
- **Cf in a confirm sentence (#477):** with a moderation grant, the desk
  resolves the target `@Bad` + U+202E/U+200B/U+2060; the captured confirm
  sentence is `Cursor wants to ban @BadName for: "bad words here".` and
  matches no `/\p{Cf}/u`.

## Gates (exact results, this tree)

- `npm run typecheck` — exit 0, clean.
- `npm run typecheck:packages` — exit 0, clean.
- `npm run lint` — exit 0; **0 errors / 135 warnings** (baseline, `<= 136`
  ratchet). No warning is in `tests/mcp-fuzz.test.ts`.
- `npm test` (full suite) — exit 0; **256 test files passed, 2,192 tests
  passed** (includes the 23 new fuzz tests; `tests/mcp-fuzz.test.ts` alone:
  23 passed). The documented widget-registry macOS flake did not fire.

## Claims

Per instruction, the final commit on this branch removes the four stack
claim rows from `collab/WIP.md` (#472, #476, #477 and this branch's #474):
the stack merges in order and this PR lands last, so the claims clear
here. Nothing was pushed and no PR was opened.
