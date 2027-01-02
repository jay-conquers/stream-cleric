# Run report — #554 logging slice (branch `fix/554-shoutout-logging`)

Scope: log lines and tests only. No gate logic, shoutout template, clip
queue/selection, follow decision, or say/play behaviour changed. Nothing
beyond the logging seams was required, so the brief's stop condition was
not hit.

Branch: `fix/554-shoutout-logging`, cut from `f4a62f5` (main). The WIP
claim row is the branch's first commit (`b3ccf65`, already on the
branch). Work commit: `9c05084` (amended once to fold in one added
test). Not pushed; no PR opened.

## Files changed

| File | Change |
|---|---|
| `src/shared/shoutout-play.ts` | `ClipTicket` gains optional `requester?: string` (documented as log-only, set only on a clip a person asked for). |
| `src/main/shoutout-clips.ts` | Command clips thread the requester onto the ticket at enqueue time (gate-allow path and the follow-gated `enqueueIfFollower` path); `source` added to the played, skipped, and failed clip log lines; `requester` added to the played line. |
| `packages/bot/src/engine.ts` | Denied `!so` gate now produces a bot-log entry (carried out of `builtInCommand` and attached to the decision the line ends up with); new `audienceGroups` helper for the entry text. |
| `packages/bot/src/bot-chat.ts` | Follow gate (`gateShoutoutFollow`) logs deny and both report outcomes; the shoutout lookup logs its outcome; the say path logs the chat-send outcome (sent / failed / platform cannot send). |
| `tests/clip-speech.test.ts` | Harness captures log lines; 4 new cases (command + requester, raid, test, skipped). |
| `tests/bot-service.test.ts` | 5 new cases (gate deny, follow deny, follow scope, lookup nothing, send failed) and the existing successful-`!so` case extended to the three-entry gate → lookup → send story. |

`git diff --stat b3ccf65..HEAD`: 6 files changed, 242 insertions(+), 20
deletions(-). No dependencies, no IPC channels (count stays 215), no
paths or secrets in any entry.

## Part A — clip side (`src/main/shoutout-clips.ts`)

The ticket's `source` was already `"command" | "raid" | "test"`. Added:

- `ClipTicket.requester?: string` — the login of the viewer who asked,
  threaded at enqueue time from the offering chat message
  (`message.username.toLowerCase()`), on **both** command paths:
  - `offer()` gate `allow` → `enqueue({ … , source: "command", requester })`;
  - `offer()` gate `follow` → `enqueueIfFollower(message.authorId ?? "", command.login, requester)` → `enqueue({ … , source: "command", requester })` when the follow check allows.
  Raid clips and `test()` clips never set it (the raider is already the
  clip login; a test has no requester).

Exact log lines after the change (before → after):

```ts
// played clip — was: { login, slug, mode }
this.deps.log.info("shoutout clip", {
  login: ticket.login,
  slug: chosen.id,
  mode: choice.mode,
  source: ticket.source,
  ...(ticket.requester ? { requester: ticket.requester } : {}),
});

// "no overlay" skip — was: { login, reason }
this.deps.log.info("shoutout clip skipped", { login: ticket.login, source: ticket.source, reason: "no overlay" });
// "unknown channel" / "no clips" skip — was: { login, reason }
this.deps.log.info("shoutout clip skipped", { login: ticket.login, source: ticket.source, reason: catalog ? "no clips" : "unknown channel" });
// "no clip matched" skip — was: { login, reason }
this.deps.log.info("shoutout clip skipped", { login: ticket.login, source: ticket.source, reason: "no clip matched" });

// failed — was: { login, message }
this.deps.log.info("shoutout clip failed", { login: ticket.login, source: ticket.source, message: redactError(err) });
```

Message wording is untouched in every case; only fields were added.
Sample played line: `shoutout clip {"login":"ace","slug":"AceClipOne","mode":"embed","source":"command","requester":"coolmod"}`.

## Part B — bot side (`packages/bot`)

All new entries use the existing shape `{ t, action: "shoutout", user: <target login>, text: <outcome>, by: <requester login> }` and go through `pushLog` (→ `bot-log.json`). No chat message bodies are recorded.

**1. Gate result.**

- Gate **deny** (`src/engine.ts`, the `so`/`shoutout` branch). `builtInCommand` records the entry in a holder passed by `decideChat`; `decideChat` keeps running the rest of the decision flow exactly as before and attaches the entry to the decision the line ends up with (only when that decision has no log of its own). Exact text:
  - `gate: deny — audience <checked groups>; roles: <asker roles>` with groups joined as `mods, vips, subscribers, followers, everyone` (or `nobody` if the file has no group checked) and roles joined (or `none` if the line carries no roles).
  - Sample: `gate: deny — audience mods; roles: everyone`.
  - `user` is the shouted-out login when the line names one, `""` when it does not (bare `!so`); `by` is the asker's login.
- Gate **allow** / follow-**allow**: unchanged — the existing shoutout decision entry with `text: ""` is the gate record; no second entry was added. Its story is completed by the lookup and send entries.
- Follow gate (`src/bot-chat.ts`, `gateShoutoutFollow`):
  - deny → `gate: follow — not following`
  - report-scope → `gate: follow — follow scope missing`
  - report-unknown (including a platform with no follow check) → `gate: follow — follow check failed`
  - allow → no extra entry (it confirms the existing gate entry), per the brief's "deny and the two report outcomes at minimum".
  All three carry the target login in `user` and the asker in `by`. The deny case still re-runs `decideChat` with `skipShoutout: true` exactly as before, so a denied follow keeps its old decision behaviour and writes one follow entry (no duplicate gate entry).

**2. Lookup result** (`src/bot-chat.ts`, where `platform.builtinLookup` is awaited for a shoutout decision):

- `lookup: answered` — the lookup returned the shoutout text.
- `lookup: nothing` — the lookup returned no text (nothing is said).
- `user` = the looked-up login, `by` = the asker. The entry is written after the gate entry so a full `!so` reads gate → lookup → send; the not-found and lookup-failed say text still comes from the platform session and is unchanged.

**3. Chat-send result** (`src/bot-chat.ts`, the say loop in `execute`):

- `send: sent` — after `platform.sendMessage` resolves for the shoutout text.
- `send: failed — <safeError(err)>` — the send threw (the error is redacted by `safeError` exactly as the surrounding code does); the throw is then re-thrown, so the existing generic `error` entry is still written afterwards and nothing else about `execute` changes.
- `send: failed — this platform cannot send chat` — `platform.capabilities.send` is false (nothing is attempted, as before).
- The entry is identified as a shoutout outcome (before it, a failed send could only be seen as an unrelated `error` entry).

Example of a fully successful `!so`, in `bot-log.json` order:

```
shoutout | friend | ""              | coolmod     (gate: allow, pre-existing entry)
shoutout | friend | lookup: answered | coolmod
shoutout | friend | send: sent       | coolmod
```

## Tests

Clip side — `tests/clip-speech.test.ts` (the nearest suite that runs `ShoutoutClips` end to end; `tests/shoutout-clip.test.ts` is a pure-parser suite with no clip instance, so it could not assert log lines). The harness now captures the log lines it used to ignore and returns them:

- command clip → played line carries `source: "command"` and `requester: "coolmod"` (target `ace`, so requester and target are distinguishable);
- raid clip → `source: "raid"`, no `requester` field at all;
- test clip (`clips.test("ace")`) → `source: "test"`, no `requester`;
- skipped clip (unknown channel, asked by command) → `source: "command"`.

Bot side — `tests/bot-service.test.ts` (it drives real `decideChat`/bot-chat decisions through the fake Twitch service, which is where `pushLog` lands):

- gate deny → exactly one `shoutout` entry, `text` is the audience/roles line, no say, and no extra Helix user lookup;
- follow-gate deny → exactly one `gate: follow — not following` entry, no say;
- follow gate with the follower scope missing → `gate: follow — follow scope missing` then the pre-existing gate entry, and the say text is the unchanged scope sentence;
- lookup that answers with nothing → gate entry plus `lookup: nothing`, no say;
- send that throws → entries `["", "lookup: answered", "send: failed — Twitch returned HTTP 500.", "Twitch returned HTTP 500."]` with actions `["shoutout","shoutout","shoutout","error"]`, i.e. the shoutout outcome is identifiable before the generic error, and the attempted say text is unchanged;
- the existing successful `!so` case now also asserts the three entries (`""`, `lookup: answered`, `send: sent`, all `user: friend`, `by: coolmod`) alongside its unchanged Helix shoutout call and say text.

Net: 9 new tests (4 clip, 5 bot) and one existing test extended.

## Judgment calls

1. **A denied gate must not stop the line.** Returning a log-only decision from the `so` branch would have ended the pipeline for that message: today a denied `!so` falls through to the filters and to a streamer-defined `!so` command (`tests/bot.test.ts` has exactly that case — a custom `so` command answering a line the built-in gate denies). So the deny entry is carried on a holder and attached to whatever decision the line gets, only if that decision has no log of its own. Consequence: if the same line is answered by a filter punishment, an "ignored" level entry, or a custom command, that entry is kept and the deny entry is dropped. The deny path still says nothing and looks nothing up (`chatLine` and the rest are exactly as before).
2. **Parsing moved above the deny check** so the deny entry can name the target. `parseShoutoutCommand` is pure, and the usage reply still comes after the gate, so no outcome changed.
3. **Only `source` on the skipped/failed clip lines**, `requester` only on the played line — that is the split the brief draws ("Apply the same `source` field to the other shoutout clip log lines").
4. **Gate-allow keeps its empty `text`.** The brief describes that entry as already existing and asks for no duplicate; filling it with `gate: allow — …` would have changed an existing line's content, so it was left alone.
5. **Follow-allow is not logged separately.** It "confirms" the decision the gate entry already records; the brief's minimum is deny plus the two report outcomes.
6. **Ordering.** The lookup entry is pushed after the existing `decision.log` push so a successful `!so` reads gate → lookup → send. A follow-gate entry is written inside `gateShoutoutFollow`, which runs before that push, so a report-scope/report-unknown shoutout reads follow entry then gate entry; a follow deny has the follow entry only. Both are stage-labelled, so either order is readable.
7. **Send failure is logged, then re-thrown.** Keeping the throw preserves the existing `error` entry and any other behaviour of `execute`; the new entry is what makes the outcome identifiable as a shoutout.
8. **The shoutout send is recognised by `decision.lookup.kind === "shoutout"`**, not by tagging text, because a shoutout decision's only say line is the lookup answer.
9. **`!so` with no name (`Usage: !so username`) is not logged.** It is not one of the brief's stages (gate, follow, lookup, send) and its reply is already visible in chat; logging it would have meant a new entry kind not asked for.
10. **"Lookup answered with nothing" is unreachable through the Twitch adapter** (it always returns a sentence, and the not-found case returns its own sentence), so that test stands in a saved template that expands to no text (`{amount}` with the Helix shoutout call off) to exercise the branch honestly rather than faking the platform.
11. **No existing log entry's text or position changed**, and the only existing test assertion that changed is the successful-`!so` log count in `tests/bot-service.test.ts` (1 entry → 3), which is the point of the slice.

## Gates (final tree, this machine)

`npm run typecheck` and `npm run typecheck:packages` — clean, no output beyond the npm banner:

```
> stream-cleric@0.38.0 typecheck
> tsc --noEmit

> stream-cleric@0.38.0 typecheck:packages
> tsc --noEmit -p tsconfig.packages.json
```

`npm run lint` (`oxlint --max-warnings 136`) — exit 0, **0 errors / 135 warnings on the branch**, and **135 warnings on the base tree** measured the same way (`git stash` of this branch's diff, `npm run lint`, count, `git stash pop`). No warning added; below CONTEXT's ≤136 ratchet.

`npm test` — final full run on the committed tree:

```
 FAIL  tests/rvc-helper.test.ts > character voice helper > does not wire the helper into speech or the page
 Test Files  1 failed | 266 passed (267)
      Tests  1 failed | 2720 passed (2721)
```

The only failure is `tests/rvc-helper.test.ts`, the brief's known pre-existing one (this Mac's `python3` is 3.9). The branch touches no `helper/` file and not that test.

Full-suite runs on this tree were taken four times; two of them also lost one unrelated test to load on this machine, each verified as a flake by an isolated re-run on the same tree:

- `tests/widget-registry.test.ts` — the waived macOS browser timeout (fails 1/15 in isolation too, as CONTEXT records);
- `tests/rvc-runtime.test.ts` — "surfaces received and total bytes from the runtime while downloading" timed out under full-suite load, 28/28 pass in isolation;
- `tests/mcp-chat-recent-route.test.ts` — one failure under load, 10/10 pass in isolation.

Those runs were 2,718/2,720, 2,719/2,721 and 2,719/2,721 passed — i.e. the suite total moved from the brief's 2,712 to 2,721 exactly by the 9 tests added here.

Targeted re-runs on the final tree: `tests/clip-speech.test.ts` 12/12, `tests/bot-service.test.ts` 32/32, `tests/bot.test.ts` + bot-remote + bot-http-api + bot-change-log + twitch-session 63/63.

Not done on purpose: no push, no PR, no extra WIP row, no handoff entry (the coordinator owns the push and the HANDOFF milestone entry).
