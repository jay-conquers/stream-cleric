# RUN-REPORT — BRIEF-G2 (#477): confirm sentences name what is being approved

Branch: `feat/477-confirm-sentences`, created from the tip of
`feat/476-dispatch-grant-recheck` (`bde0f29`) in this checkout
(stacked: #470 -> #472 -> #476 -> this).
Date: 2026-12-23. Agent: Ember (meta/muse-ember-1.1) via OpenCode.
Status: implemented locally, **not pushed, no PR opened**.

## Commits (local, oldest first)

| Commit | Milestone |
|---|---|
| `6442cc6` | chore(#477): claim confirm sentences in WIP |
| `9c28f2d` | fix(#477): refuse embedded URLs in chat, title, tag, and game planners |
| `c30748b` | fix(#477): confirm sentences name the resolved rule, row, stream fields, and message |
| `49ce97c` | fix(#477): a disabled action rule cannot be triggered |
| `50919df` | docs(#477): confirm sentences name the resolved fields |
| (this commit) | docs(#477): run report for BRIEF-G2 |

## Change 1 — planners refuse embedded URLs (`src/shared/mcp-policy.ts`)

Added `containsUrl` (`/https?:\/\//i` applied to the string value itself,
mirroring `jsonHasUrl`'s pattern) and refuse `That call is refused.` when
found in `planChat`'s text (in addition to the existing prefix
`isUrl`/`isPath`), in `cleanLine` (stream titles and tags), and in
`streamDraft`'s `gameId`. Nothing else about the planners changed; the
prefix checks stay. Bare domains without a scheme are untouched (out of
scope; no test asserts either way).

## Change 2 — sentences name the thing (`mcp-policy.ts`, `src/main/mcp-server.ts`)

`confirmSentence(label, call, target, detail?)` gained an optional
`McpConfirmDetail { name?, steps?, snippet? }`. `runWrite` resolves it via a
new `confirmDetail(desk, call)` helper next to `priorState`, using the same
redacted reads; a failed read resolves to `{}` and never fails the call.

- `action_trigger`: rule name + step kinds from `redactActions` (steps,
  falling back to kinds): `wants to run saved action "NAME" (steps: webhook, chat).`
  Falls back to the previous rule-id sentence when unresolved.
- `redeem_test` / `redeem_delete`: redeem title from `redactRedeems`
  (fallback: id). `command_delete` / `timer_delete`: name via the existing
  `botRow` path (`priorState`'s raw-row-by-id match, then
  `redactBotCommand`/`redactBotTimer` — `redactBot` rows carry no id to match
  on). `sound_timer_test`: name from `redactSoundTimers` (fallback: id).
- `stream_update`: composed from the call — applyAll names the new title
  "on all platforms" (plus any per-edit category/tags it also carries);
  otherwise each edit names its platform, title, gameId as "category", and
  tags. Free-text values are scrubbed with `scrubPublicText` as before.
- `chat_send`: the sentence shows `call.text` verbatim — no
  `scrubPublicText`, no 80-char truncation. The token label stays scrubbed.
  (The audit record still stores its summary through the audit layer's own
  scrub, as before; `args` keeps the accepted call.)
- `moderate_*`: duration rendering unchanged. With a resolved target the
  name is used; without one the sentence names the message, e.g.
  `wants to ban the author of message <messageId>.` A scrubbed snippet of
  the target message's text (via the existing `chatLine` helper) is appended
  as `for: "snippet"`, capped at 80 chars, omitted when unavailable.

## Change 3 — moderation target name is trustworthy

`messageTarget` in `src/main/mcp-server.ts` now applies `scrubPublicText`
to the resolved name and strips Unicode format characters (category Cf,
via `/\p{Cf}/gu`), keeping the existing length (>80)
and `://` checks first. `RuntimeChat.messageTarget`
(`src/main/runtime-chat.ts`) gained the same Cf strip in its cleaned-name
chain, before its existing length/URL checks. `scrubPublicText` itself and
all other redactors are unchanged.

## Change 4 — a disabled rule cannot be triggered

`ActionDeskService.trigger` (`src/main/action-desk-service.ts`) throws
`That action is turned off.` when the resolved rule's `enabled !== true`,
before any step runs. Caller check: the only production path into
`trigger()` is MCP `action_trigger` (`AssistantDesk.actionTrigger` ->
`RuntimeChat.triggerAction` -> `trigger`). The editor's Test button goes
through `actionsTest` -> `test(rule)`, a different method, and still tests
disabled rules (covered by the new test). No legitimate caller tests
disabled rules through `trigger()`, so no stop was needed.

## Change 5 — tests

- `tests/mcp-policy.test.ts`: resolved-name sentences for action_trigger
  (name + steps, id fallback), redeem_test/delete, command_delete,
  timer_delete, sound_timer_test; stream_update naming
  title/platforms/category/tags (applyAll and per-edit); chat_send sentence
  equals the payload verbatim for a >80-char payload containing an
  email-shaped string; nameless moderation sentences name the message id,
  with and without a snippet; embedded-URL refusals for chat text, stream
  titles (applyAll and per-edit), a tag, and a gameId (incl. uppercase
  scheme).
- `tests/mcp-write.test.ts`: the old allowed-and-posted embedded-URL chat
  case now expects the refusal (no confirm, no post), followed by a normal
  allowed post asserting the exact verbatim sentence. New integration
  tests: confirm sentences resolve the rule name/steps and redeem title
  through the desk harness; a moderation target carrying U+202E and a
  zero-width character produces a sentence with no Cf characters and the
  snippet; a nameless target produces the message-id sentence.
- `tests/action-desk-service.test.ts`: the existing trigger test's rule is
  now `enabled: true` (`emptyRule()` defaults to disabled, which the new
  guard correctly refuses); new test proves a disabled rule refuses with
  `That action is turned off.`, runs no steps, and still tests through the
  editor `test()` path.

## Change 6 — docs

`docs/design/mcp-server.md` (dialog/opt-out section): two sentences stating
that confirm sentences now name the resolved target/rule/stream fields and
that chat/title/tag/game payloads refuse embedded URLs.

## Gates (exact results, this machine, 2026-12-23)

- `npm run typecheck` — clean (no output, exit 0).
- `npm run typecheck:packages` — clean (no output, exit 0).
- `npm run lint` — exit 0, **0 errors, 135 warnings** (≤ 136 ratchet; no
  new warnings in the touched files).
- `npm test` (full suite) — **2,164 passed / 1 failed / 2,165 total**.
  The one failure is the documented macOS flake, waived by the standing
  rule in `collab/CONTEXT.md` and by the brief:
  `tests/widget-registry.test.ts` — "checks, reviews, and confirms from
  the library in a browser" (Puppeteer `waitForFunction` 30 s timeout).
  Re-running that single file standalone gave the same result
  (14 passed / 1 failed, same test); the change touches nothing it
  exercises.
- Targeted suites: `tests/mcp-policy.test.ts` +
  `tests/mcp-write.test.ts` — 20 passed; `tests/action-desk-service.test.ts`
  — 10 passed; `tests/mcp-audit.test.ts` + `tests/mcp.test.ts` +
  `tests/mcp-grant-recheck.test.ts` + `tests/assistant-desk.test.ts` —
  38 passed.

## Notes for the reviewer

- `person` fallback in `confirmSentence` reads the message id off the call
  (`"messageId" in call`), so non-moderation calls are unaffected.
- `confirmDetail` runs inside `runWrite` before the skipped/allowed branch,
  like `messageTarget` already did; for fire-and-forget tools it returns
  `{}` without any desk read.
- `collab/WIP.md` claim row is left in place for Jay to clear on merge.
  Nothing was pushed; no PR was opened.
