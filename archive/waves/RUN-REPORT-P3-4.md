# Run report — #581 Agent-backed Ask (branch `feat/581-agent-backed-ask`)

Phase 3 batch P3-4 (umbrella #578). Model: GLM 5.4 (`ollama-cloud/glm-5.4`).
Branch cut from `5c0d1fd` (main). The WIP claim row is the branch's first
commit (`4be3fea`). No push, no PR, and `collab/HANDOFF.md` was not touched.

**The stop condition was checked and did not trigger.** The shipped board can
offer a question without designating a token, and first-reply-wins is its
real semantic. The evidence is in the first section.

| Commit | What |
|---|---|
| `4be3fea` | WIP claim row |
| `f673077` | The agent answerer, the lapse rule, the picker warning |
| `1231c0a` | The race tests, test-entry parity, the picker test |
| `0430258` | README and design doc |
| `8a75761` | Test fixes found by the typecheck and lint gates |
| `cfea53f` | A test that the new-webhook allowance stays away from Ask profiles |

## The board grounding: what already existed, and what was added

Nothing in the brief's stop condition is true of the shipped code. I read
each of these in the source before writing any code:

| Grounding question | What the shipped code does | Where |
|---|---|---|
| Can a question be offered without designating a token? | Yes. `AskBoard.offer(card)` files the question under its own id. `notify(card)` pushes it to **every** held session with an open stream. The card has a display name, a platform, the question, a persona, and the question id. It has no user id and names no token. | `src/main/ask-board.ts`, `src/main/mcp-sessions.ts` (`push`) |
| Who receives it? | Only tokens that hold the Ask grant can open a session, so the push reaches Ask-grant sessions only. | `src/main/mcp-sessions.ts`, `src/main/mcp-server.ts` |
| Is first-reply-wins real? | Yes. `reply(id, text)` takes the first reply, wakes the waiters, and refuses a second with "That question has already been answered." | `src/main/ask-board.ts` |
| Is the offer path wired in the app? | Yes. One `AskBoard` is created in the runtime, handed to `AskService` as its `seam`, and handed to the MCP server as its `board`. | `src/main/runtime-chat.ts`, `src/main/runtime.ts` |
| Is the reply audited? | Yes, in every outcome, including a refused reply, which is recorded with the reply text and the board's message. | `src/main/mcp-server.ts` (`recordReply`) |
| Is there a silent text-only test entry? | Yes, from P2-8B. | `AskService.testText` |

**Already existed and is unchanged:** the session table and its per-token
seats and idle expiry (`src/main/mcp-sessions.ts` was not edited), the
`ask_pending` and `ask_reply` tools, the grant model, the direct-model path,
the webhook path, and the older `mcp` answerer. No tool, grant, resource, or
IPC channel was added: the catalog stays at 117 tools plus the two
Ask-session tools, and IPC stays at 217.

**Added by this batch:**

- A new answerer value, `agent`, on the profile.
- The lapse constant and the code that enforces it, in the Ask service.
- One additive extension to the board, described under judgment call 3.
- Two new Ask log line types, `lapsed` and `late-reply`.
- The picker option, its warning, the docs, and the tests.

## What shipped

| File | Change |
|---|---|
| `src/shared/ask-ai.ts` | `AskAnswerer` gains `agent`. New `ASK_AGENT_LAPSE_MS` (60,000). The file loader keeps `agent` and still maps any value it does not know to `builtin`. The history outcome comment no longer says `agent` is unproduced. |
| `src/shared/ask-desk.ts` | `ASK_AGENT_LATENCY_NOTE` and `ASK_AGENT_LAPSE_NOTE`. The activity feed labels a lapsed question "no reply in time". |
| `src/main/ask-board.ts` | `close(id, after?)` can leave a refusal reason and a discard report on a question. `reply` honours both for a closed question. `ASK_AGENT_LAPSED_MESSAGE`, `ASK_QUESTION_CLOSED`. |
| `src/main/ask-service.ts` | New `answerFromAgent`, routed in `finish`. `fail` can name a lapse. `succeed` records `agent` in the history. New `noteLateReply`. `ASK_AGENT_LAPSED_LINE`. |
| `src/renderer/components/VoiceProviderPanel.tsx` | The **My agent answers** option, and the two notes shown while it is chosen. |
| `README.md` | One paragraph in Assistants, and one sentence in the Ask bullet. |
| `docs/design/mcp-server.md` | New "Agent-backed Ask" section, a row in the opt-out table, the `ask_reply` and `ask_test` rows, five test-plan bullets, Decision 35. |
| `tests/ask-agent-lapse.test.ts` | New, 27 tests. |
| `tests/ask-page.test.ts` | One new picker test. |
| `tests/property-ask-ai.test.ts` | `agent` added to the answerer generator. |

`src/main/ask-history.ts` is named in the claim row but needed no edit: the
outcome `agent` was already in the enum, `timeout` already exists, and the
entry already labels the connection with the answerer's name.

## The answerer as built

- **It is a profile field value, in the same shape as the other answerers.**
  `AskProfile.answerer` is `builtin`, `agent`, `mcp`, or `webhook`.
- **The default is unchanged.** A new profile is `builtin`, the direct model
  connection. A file with a value the loader does not know loads as
  `builtin`. Both are pinned by test.
- **It is opt-in in Settings only.** `ask_profiles_save` accepts a fixed list
  of fields and `answerer` is not one of them, so no assistant tool can make
  a profile agent-backed or switch one back. I changed nothing to get this;
  I added a test that pins it.
- **It uses the existing board.** `answerFromAgent` builds the same card the
  `mcp` answerer builds and calls the same `offer`, `notify`, `wait`, and
  `close` on the same board.

## Where the lapse constant lives

`ASK_AGENT_LAPSE_MS = 60_000` is exported from `src/shared/ask-ai.ts`, beside
the other named Ask timings. Three other pieces of text are built from it, so
none of them can drift from it:

- the refusal a late reply receives (`ASK_AGENT_LAPSED_MESSAGE`,
  `src/main/ask-board.ts`);
- the line a lapsed silent test is refused with (`ASK_AGENT_LAPSED_LINE`,
  `src/main/ask-service.ts`);
- the lapse sentence in the picker (`ASK_AGENT_LAPSE_NOTE`,
  `src/shared/ask-desk.ts`).

It is not a profile field and nothing reads `timeoutMs` or `retries` on the
agent path. A test sets a profile's own timeout to 5 seconds with 3 retries
and shows the question still waits exactly 60 seconds, once.

## The lapse rule as implemented

1. **The clock starts at the offer.** `answerFromAgent` records the time,
   then calls `offer` and `notify`, then `wait(id, ASK_AGENT_LAPSE_MS)`.
   Nothing is awaited between those calls.
2. **A reply the board takes before the lapse timer fires is the answer.**
   The board wakes the waiter and clears the timer in the same call, so the
   lapse cannot fire afterwards.
3. **When the timer fires, the question lapses and is closed at once.** The
   service resumes from the timer and calls `close` before it awaits
   anything. A reply the board has not taken by that point is refused.
4. **Which side the deadline falls on:** a reply wins if the board took it
   before the lapse timer's callback ran. A reply loses if the timer's
   callback ran first, even in the same millisecond. This is the brief's
   stated intent, that a reply loses if it was not accepted before the lapse
   fired.

A reply is never taken by the board and then thrown away by the service.
There is no await between the timer firing and the close, and a reply
arriving over the network cannot run in the middle of that gap.

**What a lapse records:**

- **Ask history:** one entry with outcome `timeout`, the question, and
  `durationMs`, which is how long the question took from being accepted to
  lapsing. This is the meaning that field already had.
- **Ask log** (when the profile's log is on): a `lapsed` line.
- **Activity feed:** "Rejected: no reply in time".
- **Cooldowns:** the asker's cooldown is refunded, so they can ask again at
  once. The global cooldown stays.

**What a late reply records.** The board refuses the reply and tells the
service, which writes a `late-reply` line to the Ask log with the reply text
and `latencyMs`, which here is the time since the offer. The refused
`ask_reply` is also recorded in the assistant audit, as every refused reply
already was. Nothing is added to the history entry, and nothing is spoken,
posted, or remembered.

## The no-session path

`answerFromAgent` never calls `seam.connected()`. With no session connected
the question is offered and pushed as usual, then waits out the same 60
seconds and lapses. There is no separate error, and the log shows `lapsed`,
not `no-agent`. A spy seam confirms `connected` was never called.

The older `mcp` answerer keeps its own behaviour: with no session it fails
at once with `no-agent`. A test pins the contrast.

One situation is treated differently and cannot occur in the app: if the
service has no board at all, the question was never offered, so that is an
error and not a lapse. The app always passes a board.

## How `ask_test` reaches parity

No MCP code changed. `ask_test` already dispatches to `AskService.testText`,
and the agent answerer answers that entry the same way it answers a chat
question:

- the test question is offered to the board under the same 60-second lapse;
- a reply comes back as text and nothing is spoken or posted, with no intro;
- with no reply, the call refuses with `ASK_AGENT_LAPSED_LINE` after 60
  seconds and nothing is spoken or posted.

Two tests cover this at the app entry and two more run it through a real
MCP server with a real `AskService` behind the desk: one answers through
`ask_reply` and gets the text back, the other covers the lapse line, a late
reply, and its audit row.

**A limit to know about.** An assistant that cannot send a second call while
its own call is open will wait on `ask_test` and then see it lapse. This is
inherent to offering the test to the board. It is documented in the design
doc.

## The race tests, and what each one pins

All of these are in `tests/ask-agent-lapse.test.ts`. They drive the real
`AskBoard` under fake timers with a separate clock for the service.

| Brief case | Test | What it pins |
|---|---|---|
| Reply before the deadline | "plays a reply that comes before the deadline, and the lapse then never fires" | A reply at 30 s is spoken. History shows outcome `agent` with the answer and a 30,000 ms duration. Advancing far past the deadline afterwards changes nothing. |
| Reply at the deadline, taken first | "at the deadline: a reply the board takes before the lapse timer has fired is still the answer" | With the clock exactly on 60 s and the timer not yet run, the reply plays. When the timer is then due, nothing lapses. |
| Reply at the deadline, lapse first | "at the deadline: once the lapse timer has fired, a reply in the same millisecond loses" | The timer runs on the deadline, the clock does not move, and the reply is refused with the lapse's reason. Nothing plays. The log has `lapsed` then `late-reply`. |
| Reply after the deadline | "discards a reply after the deadline: nothing plays, and the discard is in the log" | History has one `timeout` entry with the question and a 60,000 ms duration. The log has a `lapsed` line. A reply 30 s later is refused, the log gains a `late-reply` line with the reply, nothing plays, and the same viewer can ask again. |
| No session connected | "runs down the same clock when no Ask session is connected" | The card is still pushed. Nothing lapses at 59.999 s and the lapse lands at 60 s. `connected` was never called, and the log says `lapsed`. |
| Test-entry parity, answered | "offers the test question under the same lapse and returns the reply as text only" | The platform is `test`. The answer is returned as text, nothing is spoken or posted, and the one wait is 60,000 ms. |
| Test-entry parity, lapsed | "lapses a silent test the same way…" | The call is still waiting at 59.999 s and refuses with the lapse line at 60 s, with nothing spoken or posted. |
| Direct connection untouched | "keeps a direct connection on the provider…" and the two `mcp` tests | The provider is called, nothing is offered to the board, and history is unchanged. The `mcp` answerer keeps `no-agent`, its own timeout, and the `answered` outcome. |
| Settings warning | `tests/ask-page.test.ts`, "carries the latency warning where the agent answerer is chosen…" | The picker starts on the direct connection with no warning. Choosing the agent shows the exact warning. Every other choice hides it. Done saves `agent`. |

Three more tests cover things the brief implies but does not list:

- **The clock is 60 s whatever the profile says.** Covered under the constant
  section above.
- **The clock starts at the offer, not at the ask.** A held save keeps a
  question waiting in the queue for 20 simulated seconds. No timer is armed
  while it waits. After it is offered, a reply 59.999 s later plays, although
  79.999 s have passed since the ask.
- **The lapse speaks the error line.** The question's intro is read out while
  the agent works, and the profile's error line, when it has one, is spoken
  at the lapse.
- **The new-webhook allowance does not reach Ask profiles.** A token with
  `allowNewWebhooks` on is still refused a new base URL and a new webhook URL
  for an Ask profile, before any dialog, and the saved profile is unchanged.

**I checked that the tests fail when the rule is broken.** I broke each rule
in the source in turn, ran the file, and then restored the source. Every row
below but the last breaks `src/main/ask-service.ts`:

| Rule broken | Tests that failed, of 27 |
|---|---|
| The wait uses the profile's timeout instead of the constant | 7 |
| The agent path asks who is connected first | 4 |
| The lapse closes the question without its reason | 4 |
| The lapse does not report the discarded reply | 3 |
| An agent answer is recorded as `answered` | 5 |
| The clock counts from the moment the chat line arrived | 1, the clock-start test |
| The silent path speaks the intro | 2 |
| The lapse keeps the asker's cooldown | 1 |
| The lapse is recorded as an error, not a timeout | 6 |
| The lapse is logged as a plain error | 4 |
| The lapse never closes the question | 4 |
| In `src/main/mcp-server.ts`: the Ask address gate accepts a new base URL | 1, the allowance test |

## Judgment calls

1. **`agent` is a fourth answerer value. The older `mcp` answerer is left as
   shipped.** The brief says profiles "gain agent as an answerer", and the
   history enum already reserved `agent` for agent-backed Ask. So I added a
   value rather than changing what `mcp` means. The `mcp` answerer keeps its
   own rule: the profile's timeout and retries, and the `no-agent` error. Its
   tests and its picker option ("An assistant answers") are unchanged. The
   cost is that the picker now has two choices that reach an assistant. If
   Jay would rather have one, folding `mcp` into `agent` is a small,
   separate change: it would change the behaviour of profiles already saved
   as `mcp`, so I did not make that call in this batch.

2. **The picker wording is mine.** The option is labelled **My agent
   answers**, which matches the existing **My website answers**, and sits
   second, directly after the direct connection. The warning is the brief's
   sentence word for word: "Answers route through your agent: expect roughly
   30 seconds between question and spoken answer." I added a second line
   under it stating the lapse rule, because a streamer choosing this
   answerer should know that a late reply is never played. I did not see
   Jay's figure, so the layout is not checked against it.

3. **The board was extended in one small, additive way.** This is the only
   edit to the shipped offer machinery, and the reason is the brief's
   requirement that a discarded reply be "visible in the log". The reply
   reaches the board directly from `ask_reply`, and the service does not see
   it, so the service could not write it to the Ask log. A close may now
   leave two optional things on a question: a reason for refusing a later
   reply, and a callback that receives each later reply. A plain close
   behaves exactly as before and still refuses with "That question is
   closed." First-reply-wins is untouched. The alternative was to rely on
   the assistant audit alone, which already records every refused reply, but
   that row would have read "closed" and would not have reached the Ask log.

4. **A lapse is the existing `timeout` outcome in the history.** I did not
   add a `lapsed` outcome, because `timeout` already means "ran out of time"
   and a new value would change the history file format. The issue's summary
   says late-reply discards are recorded in Ask history. The brief says the
   lapse goes in the history and the discard goes in the log. I followed the
   brief. The history entry keeps its shape, and a discarded reply is not
   added to it.

5. **`durationMs` keeps its existing meaning.** It is the time from the
   question being accepted to it ending, not from the offer. The two are the
   same in practice, because the service accepts and offers a question in the
   same run of code with nothing awaited in between.

6. **A lapse is treated like any answer that ran out of time.** The asker's
   cooldown is refunded and the profile's error line is spoken when it has
   one. A silent caller is refused with a line that names the lapse instead
   of the profile's error line, so someone timing an agent with `ask_test`
   can tell a slow agent from a failed one.

7. **The question's intro is kept for the agent answerer.** The profile's
   intro line ("{name} asks, {question}") plays while the agent works, as it
   does for the other answerers. This follows the existing pipeline, where
   the output behaves the same whoever writes the answer. With a reply that
   takes about 30 seconds, viewers hear the question and then wait.

8. **Two new Ask log line types.** `lapsed` is written when a question lapses
   and `late-reply` when its reply is discarded. I gave the lapse its own name
   instead of the existing `error`, which is what a timeout on the other
   answerers writes, so a streamer can find lapses in the log.

9. **MCP tool text is unchanged.** The `ask_test` description and its confirm
   sentence do not mention the agent case. The parity is the same desk entry
   doing the work, and the design doc and README describe it.

10. **The docs carry the direct-connection recommendation beside the
    warning**, as the brief asks. The README Assistants section and the
    design doc both say the direct connection is the default and the
    recommendation.

11. **`allowNewWebhooks` does not reach Ask profiles.** I changed nothing in
    the product here. `prepareAskProfileSave` in `src/main/mcp-server.ts`
    takes no such flag and refuses any web address that no saved profile
    already carries. The existing tests pin that gate, but none of them
    turned the allowance on, so I added one test that does. With the
    allowance on, a new base URL and a new webhook URL are both refused
    before any dialog. With the gate removed from the source, that test is
    the one that fails.

12. **`CHANGELOG.md` was not edited.** The earlier Phase 3 batches did not
    edit it either, and its Unreleased section is written when a release is
    cut.

## Gates

Run with `~/python3.12/bin` first on `PATH`, on the final tree (`cfea53f`, the last code commit; the commit after it adds only this report):

| Gate | Result |
|---|---|
| `npm run typecheck` | Clean |
| `npm run typecheck:packages` | Clean |
| `npm run lint` | **0 errors / 134 warnings** |
| `npm test` | **2,877 passed / 2,878**, 1 failed, in 274 files (273 passed, 1 failed) |

- **Lint:** the starting tree (`5c0d1fd`) also emits 134 warnings, so this
  batch adds none. That is at or below the brief's ceiling of 135.
- **The one failure is the waived flake:** `tests/widget-registry.test.ts`,
  "checks, reviews, and confirms from the library in a browser", which timed
  out at about 32 seconds. It failed identically on the starting tree before
  I made any change.
- **The baseline on the starting tree was 2,849 passed / 2,850.** This batch
  adds 28 tests (27 in the new file and 1 in `tests/ask-page.test.ts`).
- **`tests/rvc-helper.test.ts` passed** with the 3.12 interpreter first on
  `PATH`.
- **Targeted run** of the new file, the Ask suites, the MCP Ask suites, the
  property suite, and the two files above: 308 passed / 309, with only the
  same waived flake failing.

## Not done, by the brief

- No push, no PR, and no `collab/HANDOFF.md` edit.
- The WIP claim row remains for the coordinator to clear at merge.
- No new tool, grant category, resource, or IPC channel.

## Seen while grounding, and left alone

- The board keeps every question it has ever offered for the life of the
  process, including answered and closed ones. This batch does not change
  how long rows live, and a closed question now also holds the service's
  small discard callback.
- An empty reply after normalisation, such as a reply that was only a link,
  is handled the same way on the agent path as on the `mcp` path.
- The assistant's read of Ask profiles (`ask_profiles_read`) does not show
  which answerer a profile uses, and the save tool cannot set it. Showing
  that a profile is agent-backed would be a separate decision.

Session: `ses_d58fe2c2affepeoL5TDjDRGpeG`.
