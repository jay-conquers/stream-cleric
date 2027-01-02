# RUN REPORT — P2-8B (#536): the silent Ask test entry and `ask_test`

Branch `feat/536-ask-test`, cut from the P2-8 merge commit on `main`
(`f96cdd2`). The claim row in `collab/WIP.md` is the branch's first commit
(`506ab2d`). Nothing is pushed and no PR is opened; the coordinator reviews,
pushes, and opens it.

## Plain statements first

- **No stop condition fired.** The answer pipeline can produce its text
  without building a speech plan: `finish` already has the answer string
  (`read.text` for a chat-completions profile, `answer` for the MCP/webhook
  answerers) before `succeed` reaches any output decision. The silent path
  settles with that string and returns before `planOutput`, `pump`,
  `postPlan`, `postFallback`, or any intro hold. No TTS is generated, queued,
  or discarded.
- **No new IPC channel.** The window does not call the new entry; IPC stays
  215. No second answer pipeline, no change to `app:ask-test`, and no token,
  grant, confirmation-plumbing, or rate-limit code changed.
- **The window's "Hear it" path is untouched.** `Runtime.askTest` /
  `AskService.test` and `app:ask-test` behave exactly as before.

## Files changed

| File | What changed |
|---|---|
| `src/main/ask-service.ts` | New `AskSilentResult`; new `AskService.testText(id, question, personaId)`; a `silent` option on `offer` threaded through `begin` → `complete` → `finish` → `succeed` / `fail` and both non-builtin answer paths. `succeed` runs the ordinary history, spend, release, memory, capture, and log work, then resolves the answer before any output branch. `fail` rejects with the profile's own line and does not speak. Skips reject with a plain line and do not speak. Skipped `maybeSpeakIntro` and `warmCharacterVoice` on the silent path. New `skipAskMessage`. |
| `src/main/ask-desk.ts` | `AskDesk.testText` passes through to the service. |
| `src/main/runtime-chat.ts` | `Runtime.askTestText(id, question, personaId)` calls the new service entry. |
| `src/main/assistant-desk.ts` | New required `testAskText` dep and desk seam member. |
| `src/main/runtime.ts` | Wires `testAskText` to `Runtime.askTestText`. |
| `src/shared/ask-ai.ts` | New `ASK_ANSWER_CHARS_MAX = 2_000`; `normalizeExternalAnswer`, `planOutput`, and `planFallbackChat` use it, so the tool's bound is the Ask surfaces' own bound. |
| `src/shared/mcp-tools.ts` | `ask_test` added to `LIVE_TOOL_NAMES`. |
| `src/shared/mcp-policy.ts` | `McpAskTestCall`; `planAskTest` (strict `id` / `question` / optional `personaId`, scrubbed and capped at `ASK_QUESTION_CHARS_MAX`); `planMcpCall` branch; `personaName` on `McpConfirmDetail`; the `ask_test` confirm sentence. |
| `src/shared/mcp.ts` | `MCP_ACT_WARNING` updated; final text 598 characters. |
| `src/main/mcp-server.ts` | `testAskText` on `McpReadDesk`; `ask_test` description; `MCP_ASK_PERSONA_MISSING`; `askCallPreflight` covers profile and character existence; `confirmDetail` names the profile and character; dispatch re-checks and calls the silent entry; `publicResult` returns `{ ok, id, text }`, scrubbed and capped at `ASK_ANSWER_CHARS_MAX`. |
| `tests/ask-service.test.ts` | 3 new app-side cases: every output mode returns the answer with no speech seam, no post, no voice warm, and the persona in the model call; a skip and a provider failure reject without speaking; no cooldown is set. |
| `tests/assistant-desk.test.ts` | Desk harness gains `testAskText`. |
| `tests/mcp-speech-persona.test.ts` | 5 new MCP-side cases: live call/confirm/result/audit, character naming, unknown profile and character before the dialog, profile and character gone at dispatch, strict arguments, and the scrubbed/capped result. |
| `tests/mcp-policy.test.ts` | New `ask_test` planner case: scrub, cap, optional/empty character, strict keys, bad ids. |
| `tests/mcp-fuzz.test.ts` | `ask_test` added to the write-tool enumeration, valid shape, and id-field fuzz. |
| `tests/mcp.test.ts` | Live count 21 → 22; warning phrase list updated to the new wording and gains "test Ask". |
| `docs/design/mcp-server.md` | `ask_test` catalog row; real counts (24 / 8 / 22 / 34 = 88, plus the two Ask-session tools); warning quote; audit paragraph; P2-8 note updated to point at P2-8B; Decision 30. |
| `README.md` | The live-tool examples gain "test an Ask profile in text only (nothing is spoken or posted)". This is prose, not a count. |
| `collab/HANDOFF.md` | P2-8B handoff entry. |
| `collab/WIP.md` | Claim row (first commit; left in place until the work merges). |

## The seam, and why

The app's existing test entry is `Runtime.askTest` → `AskService.test`, which
offers the question with `platform: "test"` and `skipCommand: true`. The
`"test"` platform already suppresses the chat copy at the output decision
(`planFallbackChat` returns `post: false`), but for `audio` and `both` the
ordinary path still calls `pump()` and builds a speech plan, then queues the
clips through `speakAsk`.

The new entry, `AskService.testText`, uses the **same** `offer` call and the
**same** `begin` / `complete` / `finish` / `succeed` path. The only new input
is an optional `silent` result carrier on the offer options. The carrier is
threaded to `succeed`, which does every side effect the window's test entry
does up to the output decision — history record, spend, `releaseAsk`, status,
remembered exchange, capture window, and log — and then:

```ts
if (silent) {
  silent.resolve(this.scrub(profile.id, answer));
  return;
}
```

That return is before `released.speechFull`, `postPlan`, `postFallback`,
`releaseIntroHold`, and `pump`. On the silent path `maybeSpeakIntro` is
skipped, `warmCharacterVoice` is skipped, and no canned line is spoken on a
skip or a failure. So no `planOutput` is called at all and no speech plan
exists to discard. This is the "extend the output decision" seam the brief
asked for, without a second pipeline and without touching the window entry.

`releaseAsk` receives `textOnly: true` on the silent path. That keeps the
pending question removal and the remembered answer, and it prevents a
`ready` speech item from being queued for an answer that will never be
spoken. The final in-memory state is the same as the window test path after
its `pump()` has taken the ready item.

The desk seam is `AssistantDesk`'s new `testAskText`, wired in `runtime.ts` to
`Runtime.askTestText`, which calls `AskService.testText`. The MCP dispatch
calls that desk member. The service and runtime entries are the app's own;
the MCP layer is a caller, not a parallel implementation.

## Parity points verified

- **History.** `succeed` still calls `settle(...)` with `askHistoryRecord`
  (outcome `answered`, the scrubbed answer, the ask, and the start time), and
  `complete`'s `finally` still writes it once. `fail` still records `error`
  or `timeout`; a skipped question still records `skipped`. The app-side test
  asserts `recentHistory()[0].outcome` and `.answer` after a silent answer,
  `skipped` after a filtered question, and `error` after a 500.
- **Memory writes.** `noteSpend` still records usage and cost;
  `releaseAsk` still removes the pending question and remembers the answer
  for variety; `rememberExchange` still writes the recall file when the
  profile has memory on; the capture window and the log line are unchanged.
  The app-side test runs with `memoryEnabled: true` and asserts the screen's
  recall exchange count is 1 after a silent answer.
- **Cooldowns.** The `"test"` platform makes `considerAsk` skip the global
  and user cooldown writes, exactly as it does for the window's "Hear it"
  path. A silent call therefore sets no cooldown. The app-side test calls the
  silent entry twice as the same asker and asserts both calls reach the
  provider.
- **Log.** `writeLog` runs with the same result/question/answer/latency/token/
  cost fields. The history and log both receive the scrubbed answer.
- **No post.** The platform is `"test"` and `succeed` returns before any post
  branch. The app-side test asserts `posts` is empty for `audio`, `both`, and
  `chat`.
- **No speech.** The app-side test replaces `speech.speak` and
  `warmCharacterVoice` with functions that throw, then asserts the answer is
  still returned with `spoken` and `warmed` empty. That is the speech seam,
  and nothing on the silent path reaches it.

## Judgment calls

1. **The activity feed is skipped for a silent answer.** The feed's outcomes
   are `spoken`, `posted`, and `rejected`; none is true for a text-only test,
   and writing "spoken" would be a lie. History, memory, spend, capture, and
   the log still run. This is the one intentional side-effect difference
   beyond the missing voice, and it is recorded here rather than hidden.
2. **`releaseAsk` gets `textOnly: true`.** Without it, the answer would sit in
   the `ready` list until some later pump, which is a speech artifact. With
   it, the pending question and the remembered answer are exactly what the
   window path leaves after its pump.
3. **A skip or a provider failure is a rejection, not an answer.** The
   question can still be filtered, too long for the profile, blocked, or fail
   at the provider. Those paths run the same log/activity/history work as the
   window test path, but they do not speak the canned line; `testText`
   rejects with a plain sentence (or the profile's own `errorAnswer` /
   `blockedAnswer` on a provider failure). The MCP call then returns an error
   result, which is the honest outcome: there is no answer to return.
4. **The question cap is `ASK_QUESTION_CHARS_MAX` (2,000).** That is the Ask
   question bound the card and the planner already use. The planner is pure
   and does not know the profile's own `maxQuestionChars` (400 by default);
   a question longer than the profile accepts is handled by the service's
   ordinary `too-long` skip, which now rejects plainly. Capping at the
   profile's saved value would require a state read in the planner, which the
   design keeps out of the pure layer.
5. **The answer cap is `ASK_ANSWER_CHARS_MAX` (2,000), not a new number.**
   The constant was added to `ask-ai.ts` and used by
   `normalizeExternalAnswer`, `planOutput`, and `planFallbackChat`, so the
   provider read, the speech plan, the chat copy, and the tool result cannot
   disagree. The server applies `scrubPublicText` and the same cap again on
   the result.
6. **The result shape is `{ ok: true, id, text }`.** `id` identifies the
   profile; `text` is the answer. `ok` matches the other write results.
7. **An empty `personaId` means the profile's first character.** That is what
   the app's test entry does with its default `""` (`askPersona` falls back
   to the first persona). A non-empty `personaId` must name a saved character;
   an unknown one refuses with `MCP_ASK_PERSONA_MISSING` ("That Ask character
   is not saved.") before the dialog and again at dispatch. `safeId` refuses a
   URL/path-shaped persona id.
8. **The confirmation sentence names the character only when one was given.**
   `Cursor wants to test Ask profile "ask" as "Jeeves" with one question. The
   answer comes back as text only: nothing is spoken and nothing is posted.`
   Without a character, the `as "..."` clause is absent.
9. **`MCP_ACT_WARNING` is 598 characters, with `test Ask` separate from
   `answer Ask aloud`.** The brief's suggested arithmetic did not reach 598,
   so the final string uses the same honest compressions plus two more:
   `time out` → `timeout` and `create, edit, delete` → `create/edit/delete`.
   Every power named before is still named. The pinned-phrase test was
   updated to the new spellings and now includes `test Ask`.
10. **The brief's "total 80" is an arithmetic slip.** The four class counts
    are 24 read + 8 local + 22 live + 34 guarded = **88** (plus the two
    Ask-session tools, which are not in the four classes). The docs state the
    real sum. If the coordinator intended a different total, the class counts
    themselves are the source of truth and every count assertion moves with
    them.
11. **The brief's lint baseline of 135 is 136 on this machine's base tree.**
    Running `npm run lint` on the unchanged base commit (the claim commit)
    produces the same 136 warning lines as this branch; this branch adds no
    warning. `collab/CONTEXT.md` already sets the ratchet at ≤136. The extra
    line is a pre-existing environment/dependency warning, not this batch.
12. **README's live-tool sentence is prose, not a count.** It was updated to
    mention the silent Ask test because it is a real enumeration of live
    behavior. No other doc enumerates tool counts.

## Gates (final tree)

Commands run from the repository root, in this order:

```
$ npm run typecheck
> stream-cleric@0.38.0 typecheck
> tsc --noEmit
(exit 0)

$ npm run typecheck:packages
> stream-cleric@0.38.0 typecheck:packages
> tsc --noEmit -p tsconfig.packages.json
(exit 0)

$ npm run lint
(exit 0; 0 errors, 136 warnings — the base commit emits the same 136 here)

$ npm test
 Test Files  2 failed | 265 passed (267)
      Tests  2 failed | 2710 passed (2712)
```

The two failures are the known pre-existing ones:

- `tests/rvc-helper.test.ts` — this machine's `python3` is 3.9 and the helper
  uses `str | None`. The failure traceback is identical on the base commit
  (verified by stashing this branch and running the file there: 1 failed /
  35 passed / 36).
- `tests/widget-registry.test.ts` — the waived macOS browser timeout
  (`Waiting failed: 30000ms exceeded`). It passed on an earlier full run of
  this same tree (1 failed / 2711 passed / 2712, only `rvc-helper`) and failed
  on the next, which is the known intermittency. It also fails on the base
  commit on this machine (verified by stashing: 1 failed / 14 passed / 15).

The new suites all pass in the full run and in isolation:
`tests/ask-service.test.ts` 41 cases, `tests/mcp-policy.test.ts`,
`tests/mcp-speech-persona.test.ts`, `tests/mcp-fuzz.test.ts`,
`tests/mcp.test.ts`, `tests/assistant-desk.test.ts`.

## Final act-warning text (598 characters)

```
It can post in chat, speak in your voice/persona's, change overlay layouts, scene map, widget buttons, goals, timers, ban, timeout, delete, toggle Shield Mode, start/end polls, run saved actions, webhook steps (new addresses only with Settings allowance), create/edit/delete actions, commands, timers, sounds, hooks, redeems, turn actions on/off, edit/test alerts, set alert/shoutout volumes, test redeems, hooks, clips, edit title/category/tags, change speech/Ask settings, clear memory, answer Ask aloud, test Ask, no confirmation. Leave this off unless you trust this assistant with the channel.
```

Character count: **598** (cap 600). `test Ask` is named separately;
`answer Ask aloud` remains, so the warning does not claim the silent test
speaks.

## Commit pattern (on `feat/536-ask-test`)

1. `docs(collab): claim feat/536-ask-test for the P2-8B batch` — `506ab2d`
2. `feat(mcp): silent Ask test entry and the ask_test tool (#536)`
3. `test(mcp): cover the silent Ask test entry and ask_test (#536)`
4. `docs(mcp): document the P2-8B silent Ask test (#536)`
5. `docs(p2-8b): add the run report`

Nothing was pushed; the coordinator owns the push, the PR body with
"Closes #536", and the `@coderabbitai review` nudge.
