# DESIGN P3-3 — `bot_command_invoke` (#580)

Status: **Stage B built.** The engine entry, the seven outcomes, the desk seam,
and the MCP tool ship on branch `feat/580-bot-command-invoke`. The build as
shipped, every amendment's discharge, and the gate results are in
`RUN-REPORT-P3-3B.md`. This note was written at Stage A and is kept as the
grounding; where the build differs from the text below, the list here wins.

- Branch `feat/580-bot-command-invoke`, cut from main at `5c0d1fd` (the merge
  of PR #588) and refreshed onto `0612463` for Stage B.
- Written by GLM 5.4 (ollama-cloud/glm-5.4) via OpenCode, 2026-12-24. Stage B by
  the same model, 2026-12-24.
- The governing text is the seven rulings in `BRIEF-P3-3.md` (Jay, Dec 23, 2026),
  as amended by the Ember design review (A1–A6, binding) and Jay's answers to
  §7 Q1 and Q2 (Dec 24, 2026).
- Every claim below cites the file and function it was grounded in. Line
  numbers are for `5c0d1fd` and have moved. Code blocks are sketches of the
  proposed shape, not shipped code.
- The behaviors in §2.4 (the three identical decisions), the filter row of
  §3.3, the role check in §4.2, and the `{touser}` fallback in §2.5 were
  confirmed by calling the engine directly in a scratch test. That test was
  removed and is not part of this change.

**Stage B revision.** What the build changed against this note:

| Item | As built |
|---|---|
| §7 Q1 | Answered **(a)**. "The bot account" is the account the bot engine is set to post as. Invoke runs on every platform, Kick and channel mode included; roles stay empty there; the confirm sentence names that account. |
| §7 Q2 | Answered **(b)**. The bot's chat filters apply to the synthetic line in check-only mode (`DecideExtra.filters = "check-only-refuse"`). A caught line is refused as a seventh outcome, `filter-refused`, and nothing is ever punished. |
| Built-in counts (§0, §3.1) | **6 groups, 12 names**, not 7/13: permit; timeout/ban/unban; commands/cmds; followage/howlong/accountage; so/shoutout; quote. |
| Reporter (§4.7) | Full and terminal, not refusal-only. It reports a fired command with the name that ran and its kind, custom or built-in, so an empty reply still reports fired and a shadow fallthrough reports the kind that ran. |
| Collisions (§4.7) | A built-in that refused on permission outranks a saved command of the same name that is off, at the audience gate and on the follower-gate retry alike. |
| Follow check that cannot answer (§4.8) | The notice a chatter sees is not posted. The outcome is `engine-error` with its reason. |
| Refusals with a line (§7 Q3) | On the synthetic door a built-in's refusal text is not posted and its row is not written. The outcome is `permission-refused`. `QuoteResult.refused` is a marker; no reply text is matched. From chat the text still posts. |
| Excluded built-ins (§7 Q4) | `permission-refused` with `reason: "excluded-moderation"` in the result and the audit. |
| Audit (§5.4) | Corrected below: `before` is the explicit `null`, `sent` is in the result only, and `engine-error` is an error record with no `after`. |
| Bot log (§4.9) | Every row the attempt writes is signed with the tag, the ones in the follow gate, the lookup, and the send included. The Bot activity list shows the label. |
| Planner (§5.2) | Control characters are refused, not stripped. The address and path screen is the full one a saved reply gets. An empty command is incomplete. A folded name is refused at the planner; the bot's check is the second line. |
| Confirm sentence (§5.3) | Conditional and neutral, and it names the account the reply would post as. |
| Desk seam (§4.11) | The bot answers `{ ok: true, outcome }` or `{ ok: false, reason }`, with the posting path's own reasons, so a stopped bot or a platform that is off is said in the tool error. |
| Remote timeout | Kept at 15 s, as for `chat_send`. A timeout after the bot fired can invite a second fire, and a built-in has no cooldown to absorb it. |

---

## 0. Summary

| Item | Finding |
|---|---|
| Built-ins shipped | 6 built-in groups, matched by 12 command names (`packages/bot/src/engine.ts`, `builtInCommand`). Corrected at Stage B: the Stage A count of 7/13 was a miscount (review A1). |
| Classification | output-only 2 groups (5 names) · side-effect 2 groups (3 names) · moderation-path 2 groups (4 names, excluded). See §3. |
| Unclassifiable | None. `!permit` is moderation-path, excluded; the review endorsed the call. |
| Permission primitive to reuse | `levelAllows` (`packages/bot/src/values.ts:32–38`), called by `decideChat` at `engine.ts:109`, `:152`, `:160`, `:174`, `:211`, `:224`; plus `shoutoutGate` (`src/shared/shoutout-play.ts:127–135`) at `engine.ts:185` |
| Cooldown path to reuse | The inline block in `decideChat`, `engine.ts:112–118`, on `RuntimeMemory` (`engine.ts:69–77`) |
| Entry seam | A new `BotService` method in `packages/bot`, reached by the desk exactly as `saveCommand` and `testHook` are (§4.11). Shipped as `invokeCommand`. |
| Tool class / bucket | live / live (`src/shared/mcp-policy.ts:120–125`, `:910–912`, `:940–944`) |
| Open questions | None. §7 Q1 is answered (a) and Q2 (b) (Jay, Dec 24, 2026); Q3 and Q4 are built on the proposals the review endorsed. |

Three grounding facts drive most of the design:

1. **The engine drops the bot's own lines.** `decideChat` returns before any
   evaluation when `line.userId === botUserId` (`engine.ts:97`). A synthetic
   line that carries the bot account's id is ignored unless the entry has its
   own way through that one guard (§4.6).
2. **The engine cannot today say why a line did nothing.** Unknown command,
   disabled command, and on-cooldown all return the same decision, with no log
   row and no remaining time (`engine.ts:108` and `:114–116`). Ruling 7's six
   outcomes need the engine to report them at its own decision points (§4.7).
3. **"The bot account" is whatever account the bot is set to post as**, and
   that can be the streamer's own account: Twitch and YouTube have a "post as
   channel" mode, and Kick has no other mode (`packages/bot/src/bot-state.ts:301–304`,
   `:317–320`; `packages/bot/src/platform/kick-adapter.ts:67`, `:77–81`). The
   rulings do not say what invoke does in that configuration (§7 Q1).

---

## 1. Semantics as ruled

Reproduced from `BRIEF-P3-3.md` so the review has them beside the design. These
are Jay's rulings (Dec 23, 2026) and are final; nothing in this note changes
them.

1. **Bot identity.** The invocation is a synthetic line through the bot
   engine as the bot account. Never as the streamer, never as a named chatter.
   `{user}`-style substitutions resolve to the bot account's name. The
   invocation is tagged synthetic in the bot log with the calling token's
   label.
2. **Built-ins and custom commands are both invocable**, with an eligibility
   classification: output-only and side-effect built-ins are invocable;
   anything whose engine path performs a moderation act is excluded. The
   classification ships as an enumerating test so a future built-in cannot
   become invocable by accident.
3. **Cooldowns are honored in full** (per-command and global, as configured).
   On cooldown, the tool returns the remaining cooldown as a normal result and
   does not fire; the attempt is audited.
4. **No permission elevation.** The synthetic invocation evaluates permission
   exactly as a regular chatter's line would, against the command's configured
   permission level; it inherits no tier from the bot account's actual
   standing. A mod-only command refuses with a clear result. The synthetic
   path must reuse the engine's own permission and cooldown code paths, never
   re-implement them.
5. **The response posts as the bot; the trigger does not.** No fabricated chat
   line from a person who didn't write one. The tool's argument string is
   passed to the engine exactly as if typed after the command name. Aliases
   resolve exactly as the engine resolves them from chat.
6. **Class: live.** In-app confirmation unless the token's Act-without-asking
   is on; live rate bucket. The confirm sentence names the command and its
   argument string.
7. **Classified outcomes** in the tool result, the bot log, and the audit:
   fired / on-cooldown (remaining time) / permission-refused /
   unknown-command / disabled-command / engine-error. Unknown or disabled
   commands are clean refusals with no chat output. Standard live-class audit
   (full args, session id, confirmation outcome).

---

## 2. Grounding: how the engine treats a real chat line today

### 2.1 The path of a real line

Each platform hands the bot a normalized message through the listener the
constructor registers (`bot-state.ts:155–159`). `BotChat.onPlatformMessage`
(`bot-chat.ts:101–157`) then does, in order:

| Step | Where | What |
|---|---|---|
| 1 | `bot-chat.ts:102–104` | Skip a platform that is off; look it up in the registry |
| 2 | `bot-chat.ts:105–113` | Build the `ChatLine` (`messageId`, `userId`, `login`, `displayName`, `text`, `roles`, optional `replyLogin`) |
| 3 | `bot-chat.ts:114–115` | `facts = platform.factsFor(line.userId)`; `botUserId = platform.postingIdentity()?.userId ?? ""` |
| 4 | `bot-chat.ts:117` | `rememberChatter` returns the display names of recent chatters |
| 5 | `bot-chat.ts:118` | `decideChat(...)` turns the line into a `BotDecision` (§2.2–§2.5) |
| 6 | `bot-chat.ts:119` | `gateShoutoutFollow` (`bot-chat.ts:67–99`) runs the follower check for a follower-gated `!so` |
| 7 | `bot-chat.ts:120–131` | Save changed quotes; resolve a `lookup` through `platform.builtinLookup` and append the answer; add one to a fired command's `count` and save |
| 8 | `bot-chat.ts:132–135` | If `decision.chatLine`, count the line toward each timer's minimum chat lines |
| 9 | `bot-chat.ts:137–141` | Write the decision's log row (unless it moderates), then the shoutout lookup row |
| 10 | `bot-chat.ts:142–155` | `decideChatHook` (`chat-hook.ts:118–135`) may POST the line to a saved chat hook, and post its reply |
| 11 | `bot-chat.ts:156` | `execute` (`bot-chat.ts:193–262`) performs the decision: moderation acts, then each line in `decision.say` |

`decideChat` (`engine.ts:86–138`) decides in this order:

1. Drop the line if it has no user id or comes from the bot's own account id
   (`engine.ts:97`).
2. Try the built-ins (`builtInCommand`, `engine.ts:147–221`).
3. Run the chat filters on the line (`applyFilters`, `engine.ts:223–243`).
4. Match a saved command by name or alias (`matchCommand`, `engine.ts:258–266`),
   or by keyword (`matchKeyword`, `engine.ts:268–279`).
5. Check the command's permission level (`engine.ts:109`).
6. Check and set the cooldowns (`engine.ts:112–118`).
7. Expand the reply template and fire (`engine.ts:119–137`).

So for a real line a built-in is evaluated before the filters, and a saved
command only after them.

### 2.2 Permission

The one primitive is `levelAllows(required, roles)`
(`packages/bot/src/values.ts:32–38`):

- `everyone` always passes.
- A line with the `broadcaster` role passes every level.
- `mod` needs `mod`; `vip` needs `vip` or `mod`; `sub` needs `sub`, `vip`, or
  `mod`.

It is called from six places on the command path:

| Call site | Gates |
|---|---|
| `engine.ts:109` | A saved command, on its saved `level` (`bot-model.ts:18–35`) |
| `engine.ts:152` | `!permit` |
| `engine.ts:160` | `!timeout`, `!ban`, `!unban` |
| `engine.ts:174` | Which commands `!commands` lists |
| `engine.ts:211` | Whether `!quote` may add or remove (`isMod`) |
| `engine.ts:224` | Moderators are exempt from the chat filters |

`!so` uses a second gate, `shoutoutGate(roles, audience)`
(`src/shared/shoutout-play.ts:127–135`), called at `engine.ts:185`. It is not
a `levelAllows` call: it reads the role names against the saved audience boxes
and can answer `follow`, which means Twitch must be asked whether the sender
follows.

The roles come from the platform on the `ChatLine` (`bot-model.ts:175–184`).
Every level gate reads the line's roles, and nothing else about the sender:
not the account, not the login, not whether the sender is the bot.

### 2.3 Cooldowns

Cooldowns live in `RuntimeMemory` (`engine.ts:69–77`), three `Map`s held on the
service (`bot-state.ts:31`, made by `emptyMemory()`). They are process memory:
a restart clears them, and in a server-linked setup they live in the bot
process, not the desk.

For a saved command, `decideChat` does the whole check inline
(`engine.ts:112–118`):

```
globalKey = `${platform}:${command.id}`
userKey   = `${platform}:${command.id}:${line.userId}`
blocked   = globalCooldown.get(globalKey) > now  or  userCooldown.get(userKey) > now
on pass:   set each key, only when the command's cooldown is above zero
```

- The check and the set are in the same synchronous stretch, so two lines
  cannot both pass the same cooldown.
- The keys carry the platform, so Twitch and YouTube do not share a bucket.
- The user bucket is keyed by the sender's user id.
- Permission is checked first (`engine.ts:109`), so a refused line never
  reaches the cooldown and never consumes it.
- Chat hooks keep separate cooldowns under keys that start `hook:`
  (`chat-hook.ts:127–133`).

Built-ins have no cooldowns in the engine.

### 2.4 What the decision can and cannot say

`decideChat` returns a `BotDecision` (`bot-model.ts:186–203`). For the
outcomes Ruling 7 names, it says this today:

| What happened | What `decideChat` returns | Logged today |
|---|---|---|
| Nothing matched | `say: []`, `chatLine: true`, `log: null` (`engine.ts:108`) | No |
| A saved command is turned off | The same decision (`engine.ts:108`) | No |
| On cooldown | The same decision (`engine.ts:114–116`) | No |
| Permission refused | The same, plus `log: { action: "ignored", text: "!name needs <level>" }` (`engine.ts:109–111`) | Yes |
| Fired | `say`, `countCommandId`, `log: { action: "command", ... }` (`engine.ts:131–137`) | Yes |

The first three rows are the same value, and no return carries a remaining
time. Nothing outside `decideChat` can tell them apart without re-deriving the
decision, which Ruling 4 forbids.

### 2.5 Substitutions

`decideChat` expands the saved reply with `expandTemplate`
(`engine.ts:120–129`, `packages/bot/src/template.ts:32–103`). The values that
come from the line are:

| Token | Resolves to | Where |
|---|---|---|
| `{user}`, `{username}`, `{sender}` | `line.displayName` | `template.ts:91` |
| `{touser}`, `{target}`, `{query}` | The argument string; when it is empty, falls back to `{user}` | `template.ts:92` |
| `{1}`, `{2}`, … and `{amount}` | The words of the argument string | `template.ts:98`, `:100`, `:130–136` |
| `{count}` | The command's saved count plus one | `engine.ts:123` |
| `{random.chatter}` | A recent chatter's display name | `template.ts:124–128` |

`{uptime}`, `{game}`, `{title}`, and `{followage}` come from channel facts
(`template.ts:94–97`). The argument text is inserted as it is; it is not
expanded again as a template. The reply is cut to 450 characters
(`engine.ts:133`).

### 2.6 The bot log

Rows go through `pushLog` (`bot-state.ts:372–375`) into `ModLog`
(`packages/bot/src/mod-log.ts:22–26`), a ring of 1,000 rows (`mod-log.ts:7`)
saved to `bot-log.json`. A row is `{ t, action, user, text, by }`
(`bot-model.ts:104–110`), and a stored row missing one of those fields is
dropped when the file loads (`mod-log.ts:39`). When the ring is full the oldest
row goes (`record-ring.ts:55–66`), with no ranking by kind.

Today's rows on the command path:

| Event | Row | Where |
|---|---|---|
| A saved command fires | `action: "command"`, `user:` the chatter, `text:` `!name`, `by: "bot"` | `engine.ts:136` |
| Permission refused | `action: "ignored"`, `text:` `!name needs <level>`, `by: "bot"` | `engine.ts:110` |
| `!quote` | `action: "quote"`, `text:` the arguments (cut to 80), `by: "bot"` | `engine.ts:217` |
| `!so` | One `action: "shoutout"` row per outcome: gate, follow gate, lookup, send | `engine.ts:190–196`, `bot-chat.ts:84`, `:140`, `:243`, `:249`, `:252` |
| A send fails | `action: "error"`, `text:` the redacted error, `by: "bot"` | `bot-chat.ts:257` |

The #554 logging slice (PR #568) set the discipline the `!so` rows follow:
every outcome leaves a row, a gate denial is no longer silent, and rows are
written in the order they happened (gate, then lookup, then send). The Bot
page shows `action`, `user`, and `text`
(`src/renderer/components/bot-library.tsx:549–554`); it does not show `by`.

### 2.7 Which account the bot posts as

Each platform answers `postingIdentity()` with `{ userId, login }`:

| Platform | Posting identity | Where |
|---|---|---|
| Twitch | The active session: the separate bot account, or the desk's signed-in account when the bot is set to post as the channel | `twitch-session.ts:63–66`; `bot-state.ts:76–77`, `:86`, `:301–304` (`activeTwitch`) |
| YouTube | The separate bot account, or the desk's channel in channel mode | `youtube-adapter.ts:116–119`; `bot-state.ts:317–320` (`youtubeSession`) |
| Kick | The channel's own account. Kick has no separate bot account here; the account mode is fixed at `"channel"` | `kick-adapter.ts:67`, `:77–81` |

The bot engine already posts through that identity whatever it is: the
`chat_send` tool calls `postActionChat` (`service.ts:311–340`), which checks
that a posting identity exists and never checks which mode it is.

---

## 3. Built-in classification

### 3.1 The table

The engine's built-ins are exactly the names `builtInCommand` compares
(`packages/bot/src/engine.ts:147–221`). A name is what `splitCommand` returns
(`values.ts:22–29`): lower case, leading `!` removed, characters outside
`a–z 0–9 _` dropped (`src/shared/values.ts:16–18`).

| Built-in | Names | Engine path | Class | Invoke |
|---|---|---|---|---|
| Command list | `commands`, `cmds` | `engine.ts:173–176`. Says the names of the enabled commands that target this platform and whose level `levelAllows` lets this line see. Reads only. | output-only | Yes |
| Follow age / account age | `followage`, `howlong`, `accountage` | `engine.ts:177–182`. Twitch only (`:178`). Returns a `lookup`; `TwitchSession.builtinLookup` reads the user through Helix and the answer is said (`twitch-session.ts:124–134`). Reads only. | output-only | Yes |
| Shoutout | `so`, `shoutout` | `engine.ts:183–209`. Twitch only (`:184`). Gate `shoutoutGate` (`:185`); a follower gate asks Twitch whether the sender follows (`bot-chat.ts:67–99`). Then `TwitchSession.builtinLookup` says the shoutout template line and, when `shoutout.helix` is on and the session has `moderator:manage:shoutouts`, sends Twitch's official shoutout through Helix (`twitch-session.ts:135–152`; `twitch.ts:156–157`). | side-effect | Yes |
| Quotes | `quote` | `engine.ts:210–219` calls `handleQuote` (`quotes.ts:10–38`). Reading (`#n`, a number, a random pick, none) only says a line. `add`, `remove`, `del`, and `delete` change the saved quotes and are refused inside the engine unless the line is a mod (`quotes.ts:15`, `:23`). | side-effect | Yes (writing verbs are always refused, §4.2) |
| Link permit | `permit` | `engine.ts:151–158`. Mod only (`:152`). Sets an entry in `memory.permits` that the link filter then honors (`engine.ts:225`). | moderation-path | **No** |
| Moderation | `timeout`, `ban`, `unban` | `engine.ts:159–172`. Mod only (`:160`). Returns a decision that `execute` turns into a timeout, ban, or unban (`bot-chat.ts:207–239`), through `timeoutUser`, `banUser`, `unbanUser` (`twitch-adapter.ts:261–271`). | moderation-path | **No** |

Counts, by group: output-only 2, side-effect 2, moderation-path 2, which is 6 groups.
By name (the unit the engine matches on, and the unit the enumerating test
uses): output-only 5, side-effect 3, moderation-path 4, which is 12 names.
The enumerating test pins both numbers (`tests/bot-command-invoke.test.ts`).

A saved command with the same name as a built-in is shadowed by the built-in,
because the engine tries built-ins first (`engine.ts:102–103`). On a platform
where a built-in does not apply (`!so` and the age commands outside Twitch),
the saved command of the same name is what runs.

### 3.2 The one call to confirm: `!permit`

`!permit` does not punish anyone, so it can be read as a side-effect built-in.
I classified it as moderation-path, excluded, for three reasons:

- It is a moderator power (`engine.ts:152`) over the filter system.
- The list of moderation powers has no dedicated MCP tool for it (the
  moderation category is `moderate_*`, `unban_request_resolve`, `shield_set`;
  `mcp-policy.ts:153–158`), so "invoke must never become a side door" has
  nothing else to defer to.
- Excluding it is the safe side. Under Ruling 4 it can never fire in any
  case, so the two readings behave the same today; they differ only if
  elevation were ever to leak.

### 3.3 Not built-ins, and not reachable from the synthetic door

A real chat line can set off more than commands. None of these is a built-in
or a saved command, and the synthetic entry does not run any of them:

| Surface | Where a real line reaches it | Why the synthetic door does not |
|---|---|---|
| Chat filters | `applyFilters`, `engine.ts:105–106`, `:223–243`. A hit returns `punish`: delete, timeout, or ban of the sender (`engine.ts:245–256`). A blocked word on a line with no roles, under a rule whose action is a timeout, returns a decision that times out the sender. | A punishment is a moderation act (Ruling 2), and on the synthetic line the sender would be the posting account. Whether a line that would trip a filter is refused or still runs is §7 Q2. |
| Chat hooks | `decideChatHook` decides (`chat-hook.ts:118–135`, called at `bot-chat.ts:154`); `dispatchHook` then POSTs the line to a saved address with the hook's secret and may post the reply (`bot-chat.ts:173–190`). | Not a built-in or a saved command: the model calls them "External chat services" (`bot-model.ts:171`). Rulings 2 and 5 cover commands only. |
| Timer line counting | `countTimerLine`, `bot-chat.ts:132–135` | A line nobody wrote must not count as chat activity (Ruling 5: no fabricated chat line). |
| Shoutout clips | `ShoutoutClips.offer` reads the desk's own copy of real Twitch chat (`src/main/shoutout-clips.ts:155–182`, from `runtime-chat.ts:308`). | Not in the bot engine. The trigger is never posted (Ruling 5), so nothing reaches it. `!stopclip` is handled here too (`shoutout-clips.ts:162–164`), not in `builtInCommand`. |
| Poll votes | `Polls.offer` reads real chat messages (`src/main/polls.ts:124–129`, from `runtime-chat.ts:319`). | Same as clips: real chat only. |

### 3.4 The enumerating test

The test must fail when anyone adds a built-in without classifying it. Three
layers, each with a precedent in this repo:

1. **The classification is data next to the code it classifies.** One exported
   table in `engine.ts`, `BUILT_IN_ELIGIBILITY`, with one entry per name:
   `output-only`, `side-effect`, or `moderation-path`. The entry refuses any
   name whose entry is `moderation-path` before it calls the engine (§4.5).
2. **A test reads the names out of `builtInCommand` and compares.** It scans
   `engine.ts` for every name the function compares `parsed.name` against,
   and asserts that set equals the table's keys. A new `if (parsed.name ===
   "warn")` branch with no table entry fails the test. Tests already read
   source this way: `tests/mcp-service.test.ts:22–44` (the desk forwarders) and
   `tests/bot-http-api.test.ts:604–609` (the portal write routes).
3. **A test exercises every name through the entry.** For each name in the
   table: a `moderation-path` name comes back refused, with nothing said and
   no moderation method called on a fake platform; any other name reaches the
   engine.

The table has no role outside the bot package: the desk never checks names
itself (§4.11), so nothing in `src/main` can drift from it.

**Stage A did not write this scaffold.** Layer 3 needs the entry point, and
layers 1 and 2 need the table, which is production code. The review may also
change a classification (§3.2). The brief says to leave it for Stage B when in
doubt, so it is left.

---

## 4. Synthetic-entry design

### 4.1 Shape of the entry

One new method on `BotService`, in `packages/bot`:

```
invokeCommand(input: { platform: string; command: string; args: string; by: string })
  : Promise<BotInvokeOutcome | null>
```

- Returns `null` when the engine could not be reached at all: the bot is
  stopped, the platform is off or unknown, it cannot send, or it has no
  posting identity. The desk turns that into an ordinary tool error, the way
  `chat_send` does (`mcp-server.ts:3540`).
- `by` is the calling assistant's name, already scrubbed (§4.9).
- Never throws for anything the engine decided. The six outcomes are return
  values.

`BotInvokeOutcome` and the six outcome names belong in `src/shared`
(`architecture.test.ts:50–56` forbids shared code from importing the bot), so
that the desk and the bot use one definition. `ActionSayResult` crosses the
same boundary the same way (`src/shared/action-say.ts`; re-exported at
`packages/bot/src/action-say.ts`; checked at `bot-remote.ts:235–242`).

### 4.2 Identity: the line the entry builds

The entry builds a `ChatLine` and hands it to the engine's own decision
function. Nothing about the caller is on it.

| Field | Value | Grounding |
|---|---|---|
| `userId`, `login` | The posting identity's (`platform.postingIdentity()`), per §2.7 — subject to §7 Q1 | `bot-chat.ts:115` |
| `displayName` | The posting identity's login. The platform exposes no separate display name (`twitch-session.ts:63–66`). | |
| `roles` | `[]`, always. This is Ruling 4: no tier from the bot's real standing, and none from the streamer's. | `values.ts:32–38`: every level above `everyone` fails on an empty role list |
| `text` | `!` + `command`, a space, then `args` when it is not empty | Ruling 5 |
| `messageId` | A fixed marker. Nothing reads it unless the decision moderates, which the synthetic door cannot reach (§4.5). | `bot-chat.ts:200`, `:377` |
| `replyLogin` | Absent | `bot-chat.ts:112` |

`{user}` therefore resolves to the posting identity's login (`engine.ts:121`,
`template.ts:91`), and `{touser}` with no argument falls back to that name
(`template.ts:92`).

### 4.3 Permission tier

With `roles: []`, the engine's own gates give these results:

| Command | Result for the synthetic line | Gate |
|---|---|---|
| Saved command, level `everyone` | Allowed | `engine.ts:109` |
| Saved command, any other level | Refused | `engine.ts:109` |
| `!commands`, `!cmds` | Allowed; lists the `everyone`-level commands only | `engine.ts:174` |
| `!followage`, `!howlong`, `!accountage` | Allowed | No gate |
| `!so` with the audience box "everyone" on | Allowed | `shoutout-play.ts:129` |
| `!so` with the followers box on and no other box that lets a viewer in | Twitch is asked whether the **posting account** follows | `shoutout-play.ts:133`; `engine.ts:202`; `bot-chat.ts:77–86` |
| `!so` with any other audience, including the default (mods only) | Refused | `shoutout-play.ts:134`; default at `bot-model.ts:228–233` |
| `!quote` read | Allowed | |
| `!quote add` / `remove` / `del` / `delete` | Refused by the engine | `quotes.ts:15`, `:23` |
| `!permit`, `!timeout`, `!ban`, `!unban` | Refused before the engine (§4.5); the engine's own gate would refuse too | `engine.ts:152`, `:160` |

### 4.4 Cooldown reuse

The entry calls `decideChat`, so the cooldown block at `engine.ts:112–118`
runs unchanged, with the engine's own keys:

- Global: `${platform}:${command.id}`. A synthetic fire arms the same
  cooldown that chatters then wait out, and a cooldown a chatter started
  blocks the next synthetic fire.
- User: `${platform}:${command.id}:${line.userId}`, keyed by the posting
  identity's id. No real line shares that bucket, because the engine drops
  real lines from that id (`engine.ts:97`). It is the synthetic door's own
  per-command cooldown.

This follows Rulings 3 and 4: the synthetic line goes through the one
cooldown implementation, so it is checked and set exactly as a chatter's is.

The remaining time is the later of the two unblock times, less now.

### 4.5 Exclusions, enforced before the engine

The entry parses the line with the engine's own `splitCommand`
(`values.ts:22–29`), then looks the name up in `BUILT_IN_ELIGIBILITY` (§3.4).
`splitCommand` is internal to the bot package and is not exported from
`index.ts` (`index.ts:11`), so the desk could not parse names this way even
if it tried.

- `moderation-path`: stop. Nothing is handed to the engine, nothing is said,
  and no row is written by the engine. The outcome is §7 Q4.
- Anything else, or a name that is not a built-in: hand the line to
  `decideChat`.

This is structural, so it does not depend on Ruling 4 holding. It also covers
names the engine's matching would fold onto a built-in: `!time-out` parses to
`timeout` and is refused.

Three more checks run on whatever the engine returns, as canaries for
elevation. A decision that does any of these means the no-elevation property
has broken somewhere, so the entry acts on none of it and returns
`engine-error`:

- It moderates (`moderates`, `bot-chat.ts:340–342`).
- It sets a link permit (`permitLogin` is set, `engine.ts:157`).
- It changes the quotes (`quotes` is not null, `engine.ts:215`).

### 4.6 The echo guard, and one decision function for both doors

`decideChat` drops a line whose `userId` equals the bot's own id
(`engine.ts:97`). The guard keeps the bot from answering its own messages, and
a test pins it (`tests/se-migration.test.ts:67–74`, "uses the command cooldown
and skips the bot account"). A synthetic line that carries the bot account's
id is dropped by it.

The design keeps `decideChat` as the one decision function and gives the
synthetic door a single, explicit exception to that one guard:

- `DecideExtra` (`engine.ts:79–84`) gains an optional `origin`. The guard
  becomes: drop the line when it has no user id, or when it is the bot's own
  line and the origin is not synthetic.
- The chat path passes only `chatters` (`bot-chat.ts:118`), and on a retry
  after a follow-gate denial also `skipShoutout` (`:85`). It never passes an
  origin, so chat behavior does not change. The existing tests above still
  pass unchanged, and Stage B adds a test that the synthetic origin is set in
  exactly one place in `packages/bot/src`, found by reading the source, the
  way `tests/architecture.test.ts:109–128` allows `ipc.handle` in named files
  only.

Why this and not splitting `decideChat` into a guard plus an inner function
the entry calls directly: with a split, any guard added later to the chat
side would silently not cover the synthetic door, for example a pause switch.
With the exception inside the one function, a new guard covers both doors
unless someone adds an exception for it. The default stays the guarded path.

Permission, cooldowns, matching, and template expansion are not touched by
the exception: the synthetic line runs the same code a chatter's line runs.

### 4.7 Outcome classification: the engine reports, the entry reads

The entry must not work out for itself why a line did nothing (§2.4). The
engine already has a way to report a sub-result out of `decideChat`: the
`denied` holder that carries a shoutout gate's log row out to the caller
(`engine.ts:101–104`, `:190–196`), added for #554.

The design adds a second optional reporter to `DecideExtra`, `report`, which
the engine calls at the points where it already returns without firing:

| Point | Reported | Where |
|---|---|---|
| Nothing matched, and no built-in refused earlier | `unknown-command` | `engine.ts:108` |
| A saved command matched and is off | `disabled-command`, with its name | `engine.ts:108` |
| The command's level refuses | `permission-refused`, with the level needed | `engine.ts:109–111` |
| A cooldown blocks | `on-cooldown`, with the remaining time and which bucket | `engine.ts:114–116` |
| A built-in refused on permission and nothing else matched | `permission-refused`, with the built-in's name | `engine.ts:108`, when the `denied` holder is set |
| `!quote` write verb without mod | `permission-refused`, with `quote` | `quotes.ts:15`, `:23` return a `refused` marker; `engine.ts:211` reports it |
| The follower gate denies a `!so` and the retry matches nothing | `permission-refused`, with `so` | `bot-chat.ts:83–86`: the denial, and the retry it makes with `skipShoutout` |

Three rules keep this honest:

- The engine reports once per attempt, at the point where the line stops
  without firing. It knows there why the line stopped: at `engine.ts:108` it
  can see the `denied` holder, and a retry with `skipShoutout` happens only
  because `!so` was refused on permission. So "nothing matched" on that retry
  is reported as the refusal of `!so`, not as an unknown command.
- The entry reads that one report. It never combines reports, never matches
  reply text, and never re-checks a level.
- The chat path passes no `report`, so chat behavior and the existing
  `BotDecision` shape do not change.

One built-in refusal needs care. When `!so`'s audience gate denies, the
engine returns nothing for the built-in and the line goes on to saved
commands, so that a saved `!so` can still answer (deliberate, from #554).
Only if nothing then matches is the outcome `permission-refused` for `!so`;
if a saved command answers, the outcome is `fired`.

A built-in's own usage text (`Usage: !so username`, `engine.ts:200`) is the
built-in answering, so the outcome is `fired` and the text is what was sent.

### 4.8 What the entry runs, and what it leaves out

After `decideChat`, the entry reuses the same settlement steps a chat line
gets. To keep one implementation, Stage B moves the shared steps out of
`onPlatformMessage` into one private method both doors call:

| Step | Shared | Chat only | Synthetic only |
|---|---|---|---|
| Refuse excluded built-ins; collect the engine's report | | | Yes |
| `gateShoutoutFollow` (`bot-chat.ts:67–99`) | Yes | | |
| Save changed quotes (`bot-chat.ts:120`) | Yes, guarded by the canaries (§4.5) | | |
| Resolve a lookup and append the answer (`bot-chat.ts:122–126`) | Yes | | |
| Add to the command's count and save (`bot-chat.ts:127–131`) | Yes | | |
| Count the line toward timers (`bot-chat.ts:132–135`) | | Yes | No (§3.3) |
| Write the decision's log rows (`bot-chat.ts:137–141`) | Yes, with the tag (§4.9) | | |
| Chat hooks (`bot-chat.ts:142–155`) | | Yes | No (§3.3) |
| `execute` (`bot-chat.ts:193–262`) | Yes | | |
| Remember the sender as a chatter (`bot-chat.ts:315–327`) | | Yes | No. The method leaves the bot out anyway (`:319`). |
| Write the outcome row | | | Yes |

Facts come from `platform.factsFor(line.userId)`, the call the chat path
makes (`bot-chat.ts:114`).

**Send failures.** `execute` catches a failed send, writes an `error` row,
and returns normally (`bot-chat.ts:254–260`). A caller cannot tell that
nothing was posted. Stage B has `execute` return how many lines posted and
the error if one failed; the chat caller ignores the return. The entry then
reports `engine-error` when the send failed. The cooldown stays spent and
the count stays added, as they are for a chat line whose send fails.

### 4.9 Bot-log tagging

Ruling 1 asks for the invocation to be tagged synthetic in the bot log with
the calling token's label; Ruling 7 asks for the outcome there.

**The tag.** The entry puts the caller's name in the row's `by` field, as
`synthetic:<assistant name>`. The name is the token's label, scrubbed and cut
to 80 characters, or `synthetic` alone when the label scrubs to nothing. This
is the treatment the audit ring and the confirm sentence already give a
label (`mcp-audit.ts:50`; `namedAssistant`, `mcp-policy.ts:1067–1069`).

**Rows for one attempt.**

| Row | Shape |
|---|---|
| Every attempt, every outcome | `{ action: "invoke", user: <posting login>, text: "<outcome> !<command>[ <args cut to 80>]", by: <tag> }` |
| When a command fires | The engine's own row or rows as today (`command`, `quote`, `shoutout`), with `by` replaced by the tag |

The outcome row is what makes a refusal visible: a cooldown, an unknown name,
and a disabled command write nothing today (§2.4). The args are cut to 80 as
the `!quote` row does (`engine.ts:217`).

**Where the tag has to be carried.** Rows are written in three places:

- By the entry, for the outcome row. It builds the tag.
- By the shared settlement steps, for the engine's rows. They receive the tag
  in place of the row's `by`.
- By the platform adapter: `TwitchSession.builtinLookup` writes a
  `shoutout` row with `by: "bot"` when the Helix shoutout fails
  (`twitch-session.ts:149`). Stage B adds an optional `by` argument to
  `builtinLookup`, defaulting to `"bot"`, so the synthetic call can pass the
  tag.

The tag is passed as an argument along the call chain. It is not held in a
field on the service for the length of the attempt: real chat lines are
processed concurrently (`bot-state.ts:156–157`), and a field would tag their
rows too while a synthetic attempt waits on the platform.

### 4.10 What the entry refuses before the engine

These are not command outcomes, because no command was evaluated. The entry
returns `null` (§4.1) and the tool reports an ordinary error:

- The service is stopping (`stopped`, as `postActionOn` checks at
  `service.ts:323`).
- The platform is not one the bot is allowed to run (`platformAllowed`,
  `bot-state.ts:166–169`).
- The platform cannot send (`capabilities.send`, checked at
  `service.ts:326`; otherwise `execute` skips lines silently,
  `bot-chat.ts:242–245`).
- The platform has no posting identity (`service.ts:327`).
- Twitch without a channel id (`service.ts:328`).

### 4.11 The seam, and why this one

The desk already reaches the bot engine through one chain. `testHook` is the
closest precedent, a call that asks the engine to do something and answers
with a small result:

```
tool dispatch            mcp-server.ts:3645–3649
  → McpReadDesk member   mcp-server.ts:377
  → forwarder            mcp-service.ts:235 (boundDesk)
  → AssistantDesk        assistant-desk.ts:355
  → runtime dep          runtime.ts:90 → runtime-bot.ts:245 → account-desk-service.ts:304
  → botOps               account-desk-service.ts:340
      embedded:  bot.service.testHook     account-desk-service.ts:413 → bot-editing.ts:204
      linked:    RemoteBot.testHook       account-desk-service.ts:356 → bot-remote.ts:57 → POST /api/hooks/test (http.ts:360)
```

`bot_command_invoke` follows that chain with a new member at each link:

| Link | Addition |
|---|---|
| `packages/bot` | `BotService.invokeCommand` (§4.1). The desk already holds the service through `BotHandle` (`index.ts:18–23`), and may import the bot only through `packages/bot/src/index.ts` (`tests/architecture.test.ts:58–65`). |
| `packages/bot/src/http.ts` | `POST /api/command-invoke`, taking `{ platform, command, args, by }` and answering with the outcome |
| `src/main/bot-remote.ts` | `invokeCommand`, with a shape check on the answer like `isActionSayResult` (`bot-remote.ts:235–242`) |
| `src/main/account-desk-service.ts` | `botInvokeCommand`, and `invokeCommand` in both halves of `botOps` (`account-desk-service.ts:342–366` linked, `:368–445` embedded) |
| `src/main/runtime-bot.ts`, `runtime.ts` | One dependency each, as `testHook` has (`runtime.ts:90`) |
| `src/main/assistant-desk.ts` | One dependency and one desk member |
| `src/main/mcp-server.ts` | `McpReadDesk.invokeBotCommand`, and the tool's description, dispatch, and result |
| `src/main/mcp-service.ts` | The `boundDesk` forwarder, which `tests/mcp-service.test.ts:35–44` will fail without |

Why this seam:

- **It is where the engine's state is.** Cooldowns and permits live in the
  bot process (§2.3). Only code inside the service can read them through the
  engine's own path.
- **It works with the desk linked to a server bot.** When the bot link is in
  server mode there is no embedded bot (`src/main/stages/bot.ts:76–80`), and every desk
  call goes through `RemoteBot` and the bot's HTTP API. A desk-only entry
  would silently stop working there.
- **It keeps the desk out of the decision.** The desk hands over three
  strings and gets an outcome back. It never matches names, resolves
  aliases, or checks a level, so it cannot drift from the engine.

**The HTTP route is for the desk only.** The bot's HTTP API serves the same
routes under `/api/` (the owner's admin key) and `/portal/api/` (moderator
browser sessions) through `apiPath` (`http.ts:43–45`). A command invocation
must not be something a portal moderator can trigger. So the route matches its
exact path, as `/api/action-say` does (`http.ts:381`), and never uses
`apiPath`. `tests/bot-http-api.test.ts:604–609` reads every `apiPath` route
into a table; a route written that way fails that test, which is the
convention speaking.

### 4.12 Alternatives considered

| Alternative | Why not |
|---|---|
| Feed a made-up chat message into `onPlatformMessage` | It would run every step of §2.1: the filters (a punishment of the posting account, under a made-up message id), the chat hooks (an outbound POST carrying agent text), and the timer count (a fabricated chat line). And the echo guard would drop it first. |
| Call `decideChat` unchanged and pass some other `botUserId` | It would answer a lie with a lie. The exception in §4.6 is named, visible, and tested. |
| Split `decideChat`, and call the inner half from the entry | §4.6: a guard added later to the chat side would not cover the synthetic door. |
| Have the desk check the name, alias, and enabled flag before the dialog | The desk would need the engine's matching rules (first match by name or alias, on this platform) and the built-in table. That is a second implementation of matching, which Ruling 5 rules out for aliases. So the dialog shows what the caller asked for, and the engine resolves it at dispatch. |
| Check the cooldown before the dialog | It adds a second engine call and a second HTTP round trip when linked, and the check would still have to be repeated at dispatch because a chatter can fire the command while the dialog is open. The engine's check at dispatch (§4.4) is the one that counts. |

---

## 5. The MCP tool

### 5.1 Shape

| Item | Value | Grounding |
|---|---|---|
| Name | `bot_command_invoke` | Brief |
| Class | live. Added to `LIVE_TOOL_NAMES` (`mcp-tools.ts:119–148`). | Ruling 6 |
| Category / grant | None. Every token sees it and may call it; no grant gates it. | `toolGranted`, `mcp-policy.ts:872–877`; `visibleToolNames`, `:889–97` |
| Rate bucket | live: 8 calls per 60 seconds per token, taken before anything is planned or recorded. | `MCP_RATE_LIMITS`, `mcp-policy.ts:120–125`; `rateBucket`, `:940–944`; `mcp-server.ts:641–660` |
| Confirmation | The in-app dialog, unless the token's Act-without-asking is on. No category opt-out applies, and it is not one of the tools that never ask. | `confirmationSkippedForToken`, `mcp-policy.ts:934–938`; `:910–912`; `:922–924` |
| Guard lock | None. Only guarded calls take the lock. | `mcp-server.ts:2129–2138` |
| Write record | The accepted call with every argument, the session id, and how the confirmation ended. | `writeRecord`, `mcp-server.ts:2199–2207`; `auditCall`, `:2210–2233` |
| Catalog | 36 read, 8 local, **29 live**, 46 guarded: 119 tools. `tests/mcp.test.ts:354–361` pins the counts. | |
| Description | One entry in `WRITE_DESCRIPTIONS`, which the compiler requires for every tool. | `mcp-server.ts:435–518` |
| Registration | With the other write tools, taking an open argument schema. | `mcp-server.ts:785–795` |

Proposed description:

> Run one saved bot command or built-in bot command through the bot engine on one platform, as the bot account and with a viewer's permissions. The command's saved reply posts in chat as the bot. Confirmed in the app unless this token opts out.

The phrase "as the bot" is subject to §7 Q1.

### 5.2 Arguments

Strict: exactly these keys, and no others.

| Key | Required | Rule |
|---|---|---|
| `platform` | Yes | One of `twitch`, `youtube`, `kick`, as `chat_send` accepts (`mcp-policy.ts:1804–1813`). One platform per call. |
| `command` | Yes | One command name or alias. Parsed with the rule `command_save` and `command_set_enabled` already use (`actionCommand`, `mcp-policy.ts:2222–2231`): a leading `!` is accepted and dropped, the name is lower-cased, and whitespace, a web address, or a path is refused. |
| `args` | No | The argument string. May be empty or absent. |

**The argument string is screened before the dialog.** It is agent-authored
text that can become part of what the bot says, through `{touser}`, `{1}`,
`{2}`, `{amount}`, and their synonyms (§2.5). The planner holds it to the
rules the other agent-authored chat text already meets:

| Rule | Precedent |
|---|---|
| Control characters are removed, and 500 characters is the cap | `planChatLike`, `mcp-policy.ts:1801–1802` |
| A web address or a file path anywhere is refused | `botReplyText` for a command's reply, `mcp-policy.ts:3565`; `planChatLike`, `:1803` |
| The string may not start with `!`, `/`, or `.` | The action-say path refuses such lines (`actionSaySkip`, `src/shared/action-say.ts:46–48`); the action chat-step planner has the same rule (`mcp-policy.ts:2341`) |

The last rule matters because of echo commands. A saved reply that starts
with an argument (a reply of `{touser}`, say) posts the argument first. The
bot's account is usually a moderator, and the repo does not pin how each
platform treats a line that starts with `/` when a moderator sends it. The
screen keeps agent text from ever being the first thing on the line. Whether
Twitch's message API acts on such a line is a platform fact this repo does
not establish; the screen does not depend on the answer.

What the caller sends is what the engine gets: after these screens the
planner changes nothing, and the entry builds `!command args` from it
(§4.2). This is how `chat_send` treats its text (`mcp-policy.ts:1780–1815`).

### 5.3 Confirm sentence

Ruling 6: the sentence names the command and its argument string.

```
<assistant> wants to run the bot command "!<command>" on <platform> with the argument "<args>". Its saved reply will post in chat <identity clause>.
<assistant> wants to run the bot command "!<command>" on <platform> with no argument. Its saved reply will post in chat <identity clause>.
```

- The command and the argument are shown exactly as they will be passed, for
  the reason `chat_send` shows its text exactly: the planner has already
  refused what is not allowed, and the person approves exactly what will run
  (`mcp-policy.ts:1089–1092`).
- The absence of an argument is said out loud, so an empty string and a
  missing one cannot be mistaken for text that was lost.
- The sentence says that the saved reply will post. The confirmer is
  approving a command and an argument, not the text that will appear, so the
  sentence should not read as if they had seen the text.

**Stage B correction (review A6, M5).** The sentences above were not shipped.
"Its saved reply will post in chat" is wrong for a built-in, for every
refusal, and incomplete for `!so`, which can also ask Twitch for its own
shoutout. The shipped sentence is conditional and neutral, and under the
answer to Q1 it names the account the reply would post as:

```
<assistant> wants to run the bot command "!<command>" on <Platform> with the argument "<args>". <identity clause> If the command runs, the bot will post its reply.
<assistant> wants to run the bot command "!<command>" on <Platform> with no argument. <identity clause> If the command runs, the bot will post its reply.
```

The identity clause is `The bot would post the reply as the bot account
"<login>."`, or, where the bot is set to post as the channel, `The bot is set
to post as your channel account "<login>", so the reply would appear under
your own name, not a separate bot's.` The account is read from the platform's
own card on the bot snapshot; when the desk cannot name it, the clause says
the bot posts as the account it is set to post as.
- The identity clause is left open on purpose: "as the bot" or a named
  account depends on §7 Q1. `chat_send_self`'s sentence makes its identity
  unmistakable (`mcp-policy.ts:1093–1096`), and this one must do the same for
  whichever answer Jay gives.

The sentence cannot name the command's canonical name when the caller used an
alias. Only the engine resolves aliases (§4.12), and that happens after the
dialog. The tool result reports the name that ran.

### 5.4 Audit

Standard live-class record, through the same `writeRecord` call every write
uses (`mcp-server.ts:2165`):

| Field | Value |
|---|---|
| `label` | The token's label, scrubbed (`mcp-audit.ts:50`) |
| `tool` | `bot_command_invoke` |
| `args` | The full planned call: `platform`, `command`, `args`. Nothing is blanked; these three were already screened. |
| `session` | The request's audit session id |
| `confirm` | `allowed`, `skipped`, `denied`, or `timed out` |
| `summary` | The confirm sentence, as for every write |
| `result` | `ok` for the six outcomes the engine returns as normal answers; `error` for `engine-error` |
| `after` | The classified outcome: `{ outcome, platform, command }`, with `kind` for a command that ran, `remainingSec` and `cooldown` for `on-cooldown`, `needs` for a level refusal, `reason: "excluded-moderation"` for an excluded built-in, and `filter` for `filter-refused` |

- Ruling 7 asks for the outcome in the audit, and the record has no field
  for one. `after` is where a write records what it left behind
  (`McpAuditAfter`, `mcp-tools.ts`), so the outcome goes there as one
  more variant of that type.
- **`before` is the explicit `null`.** Stage A wrote here that `before` is
  not recorded, which the audit plumbing cannot produce: `stateFields`
  drops `after` when `before` is `undefined`, which is what a fire-and-forget
  tool's default is. So `priorState` has a case for this tool that returns
  `null`, the `redeem_create` precedent, and the row carries `before: null`
  beside its `after` (review A4, H2).
- `resultingState` and `publicResult` each have a case for this tool. The
  default `publicResult` is `{ ok: true }`, which would have dropped the
  outcome.
- `sent` is in the tool result and never in the audit `after`. A bot-config
  audit record has never carried a body, and a posted line can hold a
  streamer-saved address or a recent chatter's name. The kept call, the
  outcome, and the bot-log row are the audit evidence.
- An `engine-error` is reported through the ordinary failure path, so its
  record is `result: "error"` with the error text `engine-error: <reason>`
  and no `after`. A call that threw has no after; no plumbing was added to
  carry one.
- A bot that could not take the line at all (stopped, the platform off, no
  posting account) is an ordinary tool error in the bot's own words, and an
  error record the same way.
- A planner refusal (an extra key, a web address in the argument) records no
  arguments and `confirm: none`, like every refused plan (`mcp-server.ts:661–673`).
- For `engine-error` the desk still returns the outcome (§4.1), so the handler
  records it with `result: "error"` and then answers along the ordinary
  failure path (`mcp-server.ts:2167–2172`).

### 5.5 Tool result

Refusals are normal results, as Ruling 3 says of a cooldown. The client is
told what happened and is not handed an error.

| Outcome | Result |
|---|---|
| `fired` | `{ outcome, platform, command, kind: "custom" \| "built-in", sent: string[] }`. `command` is the name that ran, and `sent` is what was posted, each line cut to 450 characters. |
| `on-cooldown` | `{ outcome, platform, command, remainingSec, cooldown: "global" \| "user" }` |
| `permission-refused` | `{ outcome, platform, command, needs }` |
| `unknown-command` | `{ outcome, platform, command }` |
| `disabled-command` | `{ outcome, platform, command }` |
| `engine-error` | An error result, by the ordinary failure path (`mcp-server.ts:2167–2172`), whose text starts with the outcome name |

The desk returns the outcome; the server shapes it for the client, as
`publicResult` does for every tool (`mcp-server.ts:3901`).

Whether `sent` should be in the result and the audit is for the review. It
makes a firing traceable, as the #554 rows are for `!so`. It can contain a
recent chatter's display name through `{random.chatter}`.

### 5.6 Things Stage B must update with the tool

- **`MCP_ACT_WARNING`** (`src/shared/mcp.ts:10–11`). It names every kind of
  call that can run without a dialog, and a new live tool adds a power. The
  sentence is 599 characters against a cap of 600 (`tests/mcp.test.ts:347–349`),
  so naming this power means compressing something else. The P2-12 closeout
  re-read the sentence power by power; this change needs the same care.
- **README**, Assistants section (`README.md:210`): the catalog counts.
- **Tests that pin the catalog**: `tests/mcp.test.ts:354–361` and the test
  that enumerates every tool's rate bucket.

---

## 6. Stage B test set

What the brief asks for, and what the grounding adds:

| Area | Tests |
|---|---|
| Classified outcomes | Each of the six outcomes returned, written to the bot log with the tag, and recorded in the audit; a refusal has no chat output |
| Cooldown honored | A cooldown a chatter started blocks a synthetic fire and reports the time left; a synthetic fire arms the cooldown a chatter then waits out; the per-user bucket; each platform has its own bucket |
| No elevation | A `mod` command, a `vip` command, and a `broadcaster` command refuse while the bot account itself is a mod; the three canaries of §4.5 refuse even when handed a decision that moderates, permits, or changes quotes |
| Alias resolution | An alias fires its command and the result names the command; a built-in shadows a saved command of the same name; a name the engine would fold (`!time-out`) is refused as the built-in |
| Hostile arguments | An extra key, a web address, a path, a leading `/`, control characters, a newline, an over-long string, a non-string; each refused before the dialog with no arguments in the audit |
| Classification | The enumerating test of §3.4 |
| The echo guard | Chat still drops the bot's own line (the existing tests, unchanged); the synthetic origin is set in one place only |
| The seam | `tests/mcp-service.test.ts` (the forwarder); the HTTP route answers to the admin key and 404s under `/portal/api/`; `RemoteBot` refuses an answer of the wrong shape; the linked desk path end to end |
| Not run | Filters, chat hooks, and timer counting are not touched by a synthetic line; a platform's moderation methods are never called |
| Confirm | The sentence names the command, the platform, and the argument; an absent argument is said; Act-without-asking skips the dialog and records `skipped` |

---

## 7. Open questions at Stage A, answered before Stage B

Both questions below are answered (Jay, Dec 24, 2026) and the answers are
built: **Q1 is (a)**, the account the bot engine is set to post as, on every
platform; **Q2 is (b)**, the chat filters apply in check-only mode and a
caught line is refused as the seventh outcome `filter-refused`. They are kept
here as the record of what was open and why. Q3 and Q4 were built on the
proposals below, which the review endorsed.

The brief says a semantic question the rulings do not cover is a
hold-and-ask. These are the ones the grounding found. Q1 and Q2 blocked Stage B
on their points; Q3 and Q4 are smaller and have a proposal each.

### Q1 — Which account is "the bot account" when the bot posts as the channel?

**What the rulings say.** Ruling 1: the invocation runs as the bot account,
never as the streamer. Ruling 5: the response posts as the bot.

**What the shipped bot does.** The account the bot engine posts as is a
setting, and it can be the streamer's own account (§2.7):

- Twitch and YouTube each have a mode in which the bot posts as the channel
  (`bot-state.ts:301–304`, `:317–320`).
- On Kick the bot posts as the channel and as nothing else
  (`kick-adapter.ts:67`, `:77–81`).
- A test shows it end to end: with the bot set to the channel, a chatter's
  `!hi` is sent by Helix with the streamer's `sender_id` and the reply is
  "hey Ace" (`tests/bot-service.test.ts:310–323`, "posts as the signed-in
  channel through the desk token bridge").
- `chat_send`, a live tool, already posts through that account whichever it
  is, with no check of the mode (`service.ts:311–340`). Posting as the
  streamer is otherwise a separately guarded power: `chat_send_self` is in
  the `channel` category and needs the token's own allowance
  (`mcp-policy.ts:160`, `:934–938`; `mcp.ts:93–98`).

**Why it is open.** In those configurations "the bot account" and "the
streamer's account" are the same account. The rulings read as if they were
two accounts. I can see two readings and no way to tell which Jay meant:

- **(a) The bot account means the account the bot engine is set to post as.**
  Then invoke runs in every configuration. On Kick and in channel mode the
  trigger carries the streamer's id and login, `{user}` resolves to the
  streamer's name, and the reply posts under the streamer's name. Roles would
  still be empty, so no permission is gained. The confirm sentence would have
  to name the account, as `chat_send_self`'s does.
- **(b) The bot account means a separate bot account.** Then invoke must
  refuse on any platform where the posting identity is the channel account.
  On Kick it could never run, and on Twitch and YouTube it would run only
  with the bot set to its own account. The refusal would be an ordinary tool
  error with a sentence saying why.

**What Stage B needs.** Which reading, and whether (b)'s refusal is the
whole answer or whether a Kick or channel-mode setup should get something
else. Everything in §4 except the identity row of §4.2, the follow check in
§4.3, and the sentence's identity clause in §5.3 is the same under either.

### Q2 — Do the bot's chat filters apply to the synthetic line?

**What the rulings say.** Ruling 4: permission is evaluated exactly as a
regular chatter's line would be. Ruling 2: nothing that performs a moderation
act may run through invoke.

**What the shipped bot does.** For a real line from someone who is not a
mod, the filters run before any saved command (`engine.ts:105–106`). A line
with a link, too many capitals or symbols, or a blocked word is deleted and
its sender may be timed out or banned (`engine.ts:223–256`). So a chatter's
`!command <blocked word>` never reaches the command.

**What is settled.** The synthetic door never carries out a filter
punishment. That is a moderation act (Ruling 2), and its target would be the
posting account, over a message id that does not exist. This design keeps
the filters out of the synthetic path.

**Why it is open.** With the filters out, two behaviors are possible when the
argument would trip a filter, and the rulings do not choose between them:

- **(a) The command runs.** The filters are simply not part of this door.
  This needs no new outcome. It would let the bot post text that a chatter
  could not get posted, for example a word on the shared blocked list, which
  the app's own safety setting says the bot enforces (`mcp.ts:70–73`).
- **(b) The line is refused.** This matches what a chatter experiences. It
  needs a decision the rulings do not contain: which of the six outcomes a
  filter refusal reports, or whether that is a seventh outcome.

The planner's screen (§5.2) already refuses web addresses, so the link
filter's usual case cannot reach the engine either way. The capitals,
symbols, and blocked-word filters can.

**What Stage B needs.** (a) or (b), and for (b) the outcome it reports. To
judge (b) the entry would need the engine to say whether a line would trip a
filter, which means a way to ask `applyFilters` without acting on the
answer. That is not built today and would be new engine code.

### Q3 — A built-in that refuses with a line of its own: is the line posted?

**What the rulings say.** Ruling 7: a mod-only command refuses with a clear
result; unknown and disabled commands are clean refusals with no chat output.

**What the shipped bot does.** A saved command refuses silently. `!quote
add` without mod makes the bot say "Only a mod can change quotes."
(`quotes.ts:15`, `:23`), and the built-ins that refuse on a level say nothing
(`engine.ts:152`, `:160`).

**Why it is open.** The ruling names no chat output for unknown and disabled
commands and is silent for a permission refusal. For a real chatter's line
the `!quote` text is posted.

**Proposal.** The outcome is `permission-refused` and the line is not posted,
which matches how a saved command refuses. The alternative is to post the
engine's text, which matches what a chatter sees.

### Q4 — Which outcome does an excluded built-in report?

**What the rulings say.** Ruling 2 excludes built-ins on a moderation path.
Ruling 7 lists six outcomes for a command the tool tried.

**Why it is open.** `!timeout` exists and is excluded. It is not unknown and
not disabled, and none of the other four outcomes describes an exclusion.

**Proposal.** `permission-refused`, with the result text saying it is a
moderation command that this tool does not run and that the moderation tools
are the way to do it. Every excluded built-in is also mod-only
(`engine.ts:152`, `:160`), so the answer is true on its own terms. The
alternatives are an ordinary tool error, or `unknown-command`, which would be
untrue.

---

## 8. Consequences and residuals for the review

These follow from the rulings and the shipped code. They are recorded so the
review sees them; none is a decision.

1. **Refusals fill both rings.** Ruling 7 wants every outcome in the bot log
   and the audit. At the live bucket of 8 a minute, a client that keeps
   retrying a refused call writes 480 rows an hour.
   - The bot log is a plain ring: the oldest row goes (`record-ring.ts:55–66`),
     and it is also where the moderation history lives. About two hours of
     that would push the oldest moderation rows out.
   - The audit ring protects write records and gives up reads and refusals
     first (`mcp-audit.ts:114–152`). A refusal that carries its arguments is
     classed as a write record, so these rows would not be the first to go.
   Options if Jay wants the bot log protected: evict synthetic refusal rows
   first, in the way the audit ring ranks its rows; or write one row for
   repeated identical refusals. Both change behavior the rulings describe.
2. **A failed send spends the cooldown.** The cooldown is set when the line
   passes its check (`engine.ts:117–118`) and the command's count is added
   before `execute` sends anything (`bot-chat.ts:127–131`, then `:156`). A
   failed send undoes neither. That is true of a chat line today, and the
   synthetic door inherits it (§4.8).
3. **A synthetic fire starts the cooldown for chatters.** The next chatter
   who types the command waits it out (§4.4). That is what "honored in full"
   means when one cooldown implementation serves both.
4. **`{touser}` with no argument names the bot.** It falls back to `{user}`
   (`template.ts:92`), which for the synthetic line is the posting account.
   A hug command with no argument hugs the bot. That is how the engine
   resolves it for any sender.
5. **The follower gate asks about the posting account.** For a followers-only
   `!so`, Twitch is asked whether the posting account follows the channel
   (§4.3). So whether that shoutout runs can depend on whether the bot's own
   account follows the channel.
6. **The confirmer does not see the text that will post.** They approve a
   command and an argument (§5.3). The reply itself is one the streamer
   saved. `command_save` refuses a reply with a web address or a path
   (`mcp-policy.ts:2488–2492`), and a reply saved in the app's own Bot page is
   the streamer's own.
7. **Echo replies and a leading slash.** A saved reply that starts with an
   argument, with an argument that starts with `/`, lets a chatter put a
   command character first on a line the bot posts. That is possible today
   from chat, with no MCP involved. The planner's screen (§5.2) closes it for
   this tool. It does not close it for chat, which is outside this batch.
8. **Act without asking.** With it on, an assistant can run any
   `everyone`-level command with any argument that passes the screen, with
   no dialog, 8 times a minute. That is Ruling 6. `MCP_ACT_WARNING` has to
   say so (§5.6).

---

## 9. What Stage A changed, and what Stage B added

Stage A changed only these two files:

| File | Change |
|---|---|
| `collab/WIP.md` | The claim row (first commit `18517fe`), refined in the commit that adds this note to name the Stage B surface |
| `DESIGN-P3-3.md` | This note |

No production code, no test, and no change to `collab/HANDOFF.md`.

Stage B built the tool on this note as amended. The commit list, the files,
and the gate results are in `RUN-REPORT-P3-3B.md`.
