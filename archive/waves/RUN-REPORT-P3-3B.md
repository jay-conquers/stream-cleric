# RUN REPORT — P3-3 Stage B: `bot_command_invoke` (#580)

- **Branch:** `feat/580-bot-command-invoke`, refreshed onto main `0612463` (the merge of PR #594) before the build. Not pushed; no PR opened.
- **Commits on the branch:** `18517fe` WIP claim (Stage A) · `bf938d0` design note (Stage A) · `cf19e8b` merge of main · `3a988d0` engine synthetic entry, check-only filters, terminal reporter · `b2cf536` bot-level tests · `5403a00` desk seam, MCP tool, planner, confirm sentence, audit, tag visible in Bot activity · `21f7b82` README and design-note revision · the commit carrying this report.
- **Model:** GLM 5.4 (ollama-cloud/glm-5.4) via OpenCode. **Session:** `ses_d58130594ffeSLL3CZmtu1hkyV`.
- **Governing documents:** `BRIEF-P3-3B.md` (Jay's answers Q1 = (a), Q2 = (b); amendments A1–A6; the pinned low items), `DESIGN-P3-3.md` as amended, `REVIEW-P3-3-EMBER.md`.
- **Gates, final tree:** `npm run typecheck` clean · `npm run typecheck:packages` clean · `npm run lint` 0 errors, **134 warnings** (the base commit's own count, re-measured on a worktree of `0612463`: 134) · `npm test` **2,989 passed of 2,990**, the one failure being the waived macOS widget-registry browser timeout.
- **Collab:** the branch's `collab/WIP.md` row is still in place, since the work has not merged. `collab/HANDOFF.md` was not edited.

## 1. The build as shipped

One tool, `bot_command_invoke`, live class, live rate bucket (8 calls per 60 seconds), no grant category. It takes exactly one platform (`twitch`, `youtube`, or `kick`), one command name or alias, and an optional argument string. It asks in the app unless the token's Act-without-asking is on.

The tool does not decide anything itself. It hands the three strings to the bot engine through the desk seam, and the engine answers with what became of the line. That answer is the tool's result.

### The bot engine (`packages/bot/src`)

| Piece | Where | What it does |
|---|---|---|
| The entry | `service.ts`, `BotService.invokeCommand` | Refuses a bot that cannot take the line (stopped, platform off, cannot send, no posting account) with the posting path's own reason. Refuses a built-in on a moderation path before the engine sees the line. Then builds one synthetic `ChatLine`, decides it, and settles it. |
| The line | `service.ts` | `userId` and `login` are the platform's posting identity. `roles` is always `[]`. `text` is `!command args`. `messageId` is the fixed marker `synthetic-invoke`. |
| The echo-guard exception | `engine.ts`, `decideChat`, `DecideExtra.origin` | `origin: "synthetic"` is the one way through the guard that drops the bot's own lines. The chat path never sets it. |
| Check-only filters | `engine.ts`, `decideChat`, `DecideExtra.filters` | `filters: "check-only-refuse"` runs the chat filters and, when one would catch the line, reports `filter-refused` and returns a decision that says and changes nothing. The punishment decision is discarded inside the engine. |
| The reporter | `engine.ts`, `CommandReport`, `DecideExtra.report` | The engine reports, once per decision, at the point where it knows what became of the line: fired (with the name that ran and its kind), on-cooldown (time left, bucket), permission-refused (level needed), filter-refused (which filter), unknown-command, disabled-command. |
| Built-in table | `engine.ts`, `BUILT_IN_GROUPS`, `BUILT_IN_ELIGIBILITY`, `builtInEligibility` | Six groups, twelve names, each classified `output-only`, `side-effect`, or `moderation-path`. |
| The elevation gate | `engine.ts`, `elevationLeak` | One function that flags a decision which moderates, grants a link permit, or changes the quotes, and takes a caught permit back at once. |
| Shared settlement | `bot-chat.ts`, `settle`, `execute` | The steps a chat line and a synthetic line share (save quotes, answer a lookup, count a fired command, write the rows, send the lines), with one parameter for the tag the rows are signed with. `execute` now returns which lines posted. |
| The route | `http.ts`, `POST /api/command-invoke` | An exact path, so a portal moderator session never reaches it. It 400s a malformed body. |

### The seam to the desk (`src/main`)

`mcp-server.ts` (`McpReadDesk.invokeBotCommand`) → `mcp-service.ts` (forwarder) → `assistant-desk.ts` → `runtime.ts` → `runtime-bot.ts` → `account-desk-service.ts` (`botOps`, both halves) → the embedded `BotService.invokeCommand`, or `RemoteBot.invokeCommand` → the bot's route. Each link is one new member, beside `testHook`.

### Shared shapes (`src/shared`)

`bot-invoke.ts` holds the seven outcome names, `BotInvokeOutcome`, the four reasons a bot could not take the line, `BotInvokeResult`, the desk's input, the shape check `isBotInvokeResult`, and the tag builder `syntheticTag`. `mcp-policy.ts` holds the call, the planner, and the confirm sentence. `mcp-tools.ts` holds the audit row shape and the live-tool list. `mcp.ts` holds `MCP_ACT_WARNING`.

## 2. The seven outcomes

| Outcome | When | Result | Audit `after` |
|---|---|---|---|
| `fired` | The engine ran a saved command or a built-in. | `{ outcome, platform, command, kind: "custom" \| "built-in", sent: string[] }` | `{ outcome, platform, command, kind }`, never `sent` |
| `on-cooldown` | A cooldown blocks. | `remainingSec`, and `cooldown: "global" \| "user"` | same |
| `permission-refused` | A saved command's level refuses, a built-in's own gate refuses, or the name is an excluded built-in. | `needs` for a level, or `reason: "excluded-moderation"` | same |
| `filter-refused` | A bot chat filter would catch the line. | `filter: "link" \| "caps" \| "symbols" \| "blacklist"` | same |
| `unknown-command` | Nothing matches, including a saved command that targets another platform. | `{ outcome, platform, command }` | same |
| `disabled-command` | The saved command is turned off. | `{ outcome, platform, command }` | same |
| `engine-error` | The engine could not decide, a settlement step failed, the reply did not post, or a shoutout's follow check got no answer. | An error result whose text begins `engine-error:` | none: the record is `result: "error"` with the error text |

The first six are ordinary results. Only `engine-error` is an error.

Every attempt writes one bot-log row: `{ action: "invoke", user: <posting login>, text: "<outcome> !<command>[ <args>] — <reason>", by: "synthetic:<label>" }`. Each row the engine's own settlement writes during the attempt (a command row, an ignored row, a shoutout gate, lookup, or send row, an error row) carries the same tag in `by`.

## 3. Q1 and Q2, and where each answer lands

### Q1 — (a): the bot account is the account the bot engine is set to post as

Jay's answer: invoke runs on every platform, Kick and channel mode included. In channel mode the synthetic trigger carries the streamer's id and replies post under the streamer's name; roles stay empty; the confirm sentence names the account.

| What the answer requires | Where |
|---|---|
| No check of the account mode. The line's identity is `platform.postingIdentity()`, whatever account that is. | `packages/bot/src/service.ts`, `invokeCommand`: `const identity = platform.postingIdentity()` and the `ChatLine` built from it. There is no `isSeparateBot` or mode test on this path. |
| Roles stay empty, so no permission comes from the channel's own standing. | `service.ts`: `roles: []`. Checked by test in channel mode: a mod-level command refuses, `!timeout` is excluded, `!quote add` is refused. |
| The reply posts under that account. | The shared `execute` → `say` → `platform.sendMessage`, unchanged. Checked by the Helix `sender_id` in the channel-mode test. |
| The confirm sentence names the account it will post as. | `src/main/mcp-server.ts`, `postingAccount`: reads the platform's own card on the bot snapshot (`account`, `accountMode`; Kick is always the channel). `src/shared/mcp-policy.ts`, `confirmSentence`: the identity clause. |

The sentence, as shipped:

```
Cursor wants to run the bot command "!so" on Twitch with the argument "friend". The bot would post the reply as the bot account "clericbot". If the command runs, the bot will post its reply.
Cursor wants to run the bot command "!so" on Twitch with the argument "friend". The bot is set to post as your channel account "examplechannel", so the reply would appear under your own name, not a separate bot's. If the command runs, the bot will post its reply.
Cursor wants to run the bot command "!hi" on Kick with no argument. The bot would post the reply as the account it is set to post as on Kick. If the command runs, the bot will post its reply.
```

The third form is used when the desk could not name the account: a failed snapshot read never fails the call.

The grant-equivalence trade-off Jay chose with is real and unchanged by this build: in channel mode, and on Kick, a token with no `channel` grant can get a line posted under the streamer's name, through a saved command's reply. Nothing was added to gate it, because the answer was (a) and not reading (c).

### Q2 — (b): the bot's chat filters apply in check-only mode, and a caught line is refused

| What the answer requires | Where |
|---|---|
| An explicit filter mode for the synthetic origin. | `engine.ts`, `DecideExtra.filters: "check-only-refuse"`. Only `service.ts` and the follow-gate retry in `bot-chat.ts` set it; a test reads the source and finds it in those two places only. |
| The check, with no punishment. | `engine.ts`, `decideChat`: when `applyFilters` returns a punishment and the mode is check-only, the report is `filter-refused`, the punishment decision is dropped inside the engine, and a decision that says nothing is returned. No row is written by the filter. |
| A seventh outcome, never folded into another. | `src/shared/bot-invoke.ts`, `BOT_INVOKE_OUTCOMES`; the reporter; the result and audit shapes in `mcp-server.ts`. |
| Real lines are still punished as before. | `applyFilters` and `punish` are unchanged. The existing filter tests pass unchanged, and the new test drives a ban and a timeout through a chat line. |

## 4. Amendments A1–A6, and how each was discharged

### A1 — Counts corrected

The table is six groups and twelve names: permit; timeout, ban, unban; commands, cmds; followage, howlong, accountage; so, shoutout; quote. `BUILT_IN_GROUPS` is keyed by group, and `BUILT_IN_ELIGIBILITY` is one entry per name. The enumerating test pins both numbers, the groups' names, and each name's classification value. `!permit` stays `moderation-path`.

### A2 — Filter mechanism and the permit canary

The filter mode is built as Q2(b) requires (above).

The elevation gate is one function, `elevationLeak`, called at the top of settlement and before `gateShoutoutFollow`, the lookup, the count, the quote save, and `execute`. It is not one check per row.

The follower gate can decide the line a second time, and that later decision is the one that is settled. So the same function runs once more on the retry's decision, after the follow check returns and before the same steps. There is no await between a decision and its gate: the first check is in the same synchronous stretch as the decision that produced it.

A permit is set inside `decideChat`. When the gate finds `permitLogin`, it deletes that permit from memory in the same synchronous stretch, so no other line can use it in between. The test shows the permit gone after the gate reads the decision.

No test produces a punishment, a permit, or a quote change from the synthetic door. The gate is tested with decisions handed to it directly, and with a source check that it sits ahead of every settlement step.

### A3 — Outcome classification completed

- **The follow check that cannot answer** (scope missing, or Twitch failed): the notice a chatter sees is not posted. The outcome is `engine-error`, with a reason that says which of the two it was. The gate row is still written, with the tag. A chatter still gets the notice; that is pinned.
- **Collisions.** A built-in that refused on permission outranks a saved command of the same name that is off. This holds at the audience gate and on the follower-gate retry. The engine tries the built-in first, and the line reaches the saved command only because the built-in refused. Both cases are tested, along with a retry that finds a saved `!so` that can run (it fires, as the custom command it is) and one that finds nothing (the refusal of `!so`, not an unknown command).
- **Platform mismatch** is `unknown-command`: the engine's matching already filters by platform. Tested.
- **Fired reporting** is a full terminal reporter. The name reported is the one that ran (an alias resolves to the command's name; `cmds`, `howlong`, and `shoutout` report as `commands`, `followage`, and `so`). The kind is reported, so the shadow fallthroughs report the kind that ran: `!so` and `!followage` on Kick run a saved command and report `custom`. A saved command with an empty reply reports `fired` with `sent: []`. All tested.
- **Retry threading.** The follow gate's retry is given the origin and the reporter again. Without them the echo guard would drop the retry as the bot's own line and nothing would be reported. Tested by the retry outcomes.
- **Settlement exceptions.** A failure before the decision (`factsFor`), a failure in a settlement step (the lookup), and a failed send are each wrapped and reported as `engine-error`. The entry never throws for a command the engine decided.
- **The on-cooldown bucket** is the one with the longer time left; on a tie, the global one. Tested.

### A4 — Audit plumbing

- `priorState` has a case that returns `null`, the `redeem_create` precedent. The row carries `before: null` beside its `after`. The design note's Stage A sentence "before is not recorded" is corrected in the note.
- `resultingState` and `publicResult` each have a case. Without them the default `{ ok: true }` would have dropped the outcome.
- `engine-error` is reported through the ordinary failure path. Its record is `result: "error"` with the error text `engine-error: <reason>`, and no `after`. No plumbing was built to carry an `after` for a call that threw.
- `sent` is in the result and never in the audit.
- A bot that could not take the line (stopped, platform off, cannot send, no account) is an error record the same way, with the bot's own reason as the error text.

Every one of these rows is asserted in `tests/mcp-command-invoke.test.ts`.

### A5 — Bot-log tagging, and its visibility

The tag is passed as an argument through the whole attempt, never held in a field on the service, because real chat lines are handled concurrently.

Every row written during an attempt is signed: the engine's own decision row, the follow-gate rows, the lookup row, the rows `execute` writes (the shoutout send rows and the error row), the Helix shoutout failure row inside `TwitchSession.builtinLookup`, and the outcome row. `builtinLookup` takes an optional author across the platform interface and the adapters.

`by` is the authenticated token's label. The server reads `ctx.token.label` at dispatch and scrubs it. The bot scrubs it again in `syntheticTag`. It is never a call argument: the planner refuses any key other than `platform`, `command`, and `args`.

The Bot activity list on the Bot page now shows `via assistant <label>` on a row whose `by` begins `synthetic:`, and nothing on any other row. This is where it matters most in channel mode, where the row's `user` is the streamer's own login. A renderer test covers it.

### A6 — Planner, tests, sentence

- **Control characters are refused**, in the command and in the argument. The set is the C0 and C1 controls, DEL, and the Unicode line and paragraph separators.
- **The address and path screen is the full one a saved reply gets**: `isUrl`, `isPath`, `containsUrl`, `containsPath`. `see /etc/x` is refused.
- **An empty command is an incomplete call**: "Name a bot command to run."
- **A folded name is refused at the planner.** The name must equal its folded form. The bot's own check (a moderation name, after folding, is refused before the engine) is the second line, for a caller that reaches the bot directly.
- **The enumerating test is hardened** three ways. It pins the twelve-name set. It scans the names out of `builtInCommand` in the shapes a branch can take (a comparison, a switch case, a list, a `Set` or `includes` lookup) and also every `.name ===` comparison elsewhere in the engine. And it asserts the table's classification values directly.
- **The confirm sentence** is conditional and neutral, and names the command, the platform, the argument (or that there is none), and the account. It does not say a saved reply will post.

## 5. Judgment calls

These are the places the brief and the review left a choice, and what was chosen.

1. **Which refusal wins when two apply to `!so`.** A built-in's permission refusal outranks a saved command of the same name that is off. The alternative was `disabled-command`. The built-in comes first in the engine's own order, and the saved command is reached only because the built-in refused.
2. **The attempt's outcome is the last report the engine made.** A follower-gate retry decides the line again. The later answer is the one that was acted on, so it is the one reported.
3. **The bot answers with a reason instead of nothing.** The design had `null` for a bot that could not take the line. The brief's low item asks for the service's own reason in the tool error, so the answer is `{ ok: false, reason }` and each reason has its own sentence.
4. **A bare domain name passes the planner.** The address screen matches `http(s)://`, the same as a saved reply's check. `see www.example.com` reaches the engine. With the link filter on, the engine refuses it as `filter-refused`. With the filter off, the command runs, as a chatter's line would. This is pinned so it is a known behaviour and not an accident.
5. **Built-ins are not filtered.** The engine tries built-ins before the filters. That order is the engine's own and was kept. So the check applies where it applies to a chatter: to the saved-command path.
6. **A built-in's refusal text is not posted on this door only.** From chat, `!quote add` by a non-mod still posts "Only a mod can change quotes." and writes the quote row. The suppression is tied to the synthetic origin.
7. **The follow check in channel mode.** A followers-only `!so` asks whether the posting account follows the channel. Where the posting account is the channel, Twitch is asked whether the channel follows itself, which it cannot answer yes to. The outcome is `permission-refused` or `engine-error`. This follows from answer (a) and was not engineered around.
8. **The posting account's standing is read, its rights are not.** A followers-only `!so` runs when the bot account follows the channel, and `{followage}` with no name reads the posting account's follow age. This is the review's low item, and it is pinned by a conscious test.
9. **The filters apply on the platforms they are set for.** The filter setting's own platform target decides, as it does for chat. By default that is Twitch only. Pinned.
10. **A failed send spends the cooldown and the count.** The cooldown is set when the decision passes its check. This is how a chat line behaves and the door inherits it. Pinned.
11. **A follow retry's decision passes the gate a second time.** See A2.
12. **The remote timeout stays at 15 seconds.** Making it longer for this one route is not a one-line change, because `RemoteBot.request` has a single timeout. So the precedent is kept, and the risk is named: if a Helix-backed invocation outlasts 15 seconds, the desk reports an error while the bot may have fired, and a retry can fire a built-in again, since a built-in has no cooldown to absorb it. A saved command is protected by its cooldown when it has one.
13. **Refusals still write one bot-log row each.** The design's note about ring pressure (a client retrying a refusal writes 480 rows an hour at the live bucket) was not changed, because the rulings ask for every outcome in the log.
14. **`MCP_ACT_WARNING` was compressed to name the new power.** The sentence was at 599 of 600 characters. The new power is named as `run bot commands with any argument`. Four phrases were tightened so it fits at 599, and no power was dropped:
    - `run/toggle actions` and `create/edit/delete/toggle actions/…` became one list, `run/toggle/create/edit/delete actions/commands/timers/hooks/redeems`. This is the fold #539 made for the action verbs.
    - `sounds` was dropped from that list: sound timers are timers, and `timers` is still there.
    - `edit stream, change settings/…` became `edit stream, settings/…`.
    - `answer Ask aloud` became `answer Ask`.

    The test's list of named phrases was updated to the new words, with a comment on each change.
15. **The time left is a whole number of seconds.** The bot rounds up, so a cooldown never reads as over when it is not. The desk rounds down for display.
16. **`sent` holds the lines that posted.** A line that failed to send is not in it, and the outcome is `engine-error`.

## 6. Low items, as built

| Item | As built |
|---|---|
| `{random.chatter}` | The entry passes the recent-chatter pool, the same pool a chat line is handed. It never adds the posting account to that pool. With nobody in it the reply says `someone`. |
| Follower standing | Read from the posting account. Pinned, documented, not worked around. |
| The bot route validates its body | A missing or wrongly typed `platform`, `command`, or `by`, or a non-string `args`, is a 400 and nothing runs. |
| Stopped, platform off, cannot send, no account | Each is the bot's own reason, and each has its own tool error. |
| Remote 15-second timeout | Kept. The duplicate-fire risk is in judgment call 12. |

## 7. Tests

New files:

| File | Tests | Covers |
|---|---|---|
| `tests/bot-command-invoke.test.ts` | 49 | The hardened enumerating test and every name's behaviour. All seven outcomes. Cooldown fidelity, including a chatter's cooldown blocking a synthetic fire and a synthetic fire starting the cooldown a chatter waits out. The per-user bucket. A bucket per platform. No elevation while the bot account is a mod. Moderation exclusion by name, by a saved alias, and by a folded spelling. The shadow fallthroughs on Kick. The `!so` refusals and collisions. Filters: a caught synthetic line is refused and nobody is punished; a chatter is still punished. Channel mode and Kick. Engine errors. The four reasons the bot cannot take a line. The elevation gate, the origin's two homes, and the tag builder. `{random.chatter}`. No timer count and no chat hook from a synthetic line. The HTTP route, including a moderator session getting a 404. |
| `tests/mcp-command-invoke.test.ts` | 29 | Every planner screen. The confirm sentence's three forms. The tool's class, bucket, and visibility. Hold until Allow; Deny and a timeout. Act-without-asking. The label comes from the token, never an argument. The identity clause read from the bot's card, in each mode and when the read fails. Each outcome's result and audit row. `engine-error` as an error with no `after`. The four bot refusals. A malformed desk answer. The live bucket. The forwarder. `RemoteBot`. The linked path end to end: tool, desk, a real bot's route, the engine, the tagged rows. |
| `tests/bot-activity-synthetic.test.ts` | 5 | The label is shown on a synthetic row, most of all in channel mode, and on no other row. |

Extended: `tests/account-desk-service.test.ts` (+1, both halves of `botOps`), `tests/assistant-desk.test.ts` (+1, the desk forwarder and the new dependency), `tests/mcp-fuzz.test.ts` (the base shape and the tool enumeration), `tests/mcp.test.ts` (catalog counts 29 live and 119, and the warning's phrases).

85 new tests. The suite went from 2,905 to 2,990.

The build was checked against its own tests as it went: the engine's changes were made first and the existing bot suites (129 tests over 13 files) were run before any new test was written, to confirm that chat behaviour had not changed.

## 8. Not built, and known limits

- No grant category was added and none gates the tool. This is the ruling.
- In channel mode and on Kick the tool posts under the streamer's name without the `channel` grant that `chat_send_self` needs. This is the trade-off Jay accepted in answer (a).
- The mode can change between the confirm dialog and dispatch. The sentence names the account as it stood when the dialog was shown; the engine posts as the account it is set to when the command runs.
- On YouTube the account named in the sentence is the channel's title, which is what the platform's card reports.
- The design note's counts and open questions are corrected or marked answered at the top of the note and in the places they appear. The Stage A text below those is otherwise left as it was written.
