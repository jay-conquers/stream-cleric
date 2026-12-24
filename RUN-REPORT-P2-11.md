# Run report — P2-11 (#539): Highlights agent mode

Branch `feat/539-highlights-agent-mode`, cut from `main` at `bc9e889`. Claim
commit first, then feature, tests, docs, and this report. **Not pushed and
no PR opened**; the coordinator reviews, runs the Ember review pass, pushes,
and opens it with "Closes #539".

**Send-back (read this first).** The coordinator's Ember review of this
build returned eight bounded findings. They are fixed on this branch in
`4191997`, and the **Ember review addendum** at the end of this file records
each one. The body of this report between here and there is the original
build's report and is left as it was written; several of its claims about
the park were wrong or overstated, and the addendum's "Claims in this report
that the fixes corrected" says which, and what is true now.

## Commits

| Commit | What |
|---|---|
| `c32a6f8` | `chore(collab): claim P2-11 highlights agent mode (#539)` |
| `4baab4d` | `feat(mcp): P2-11 highlights agent mode, per-step brains, the park, and the agent door (#539)` |
| `c78b327` | `test(mcp): cover the P2-11 agent mode, validator, park, checkpoints, and defaults (#539)` |
| `d296828` | `docs(mcp): record the P2-11 agent mode, resource, counts, and decision (#539)` |
| `1c5c5d0` | `docs(p2-11): run report for highlights agent mode (#539)` — the original report, before the review |
| `4191997` | `fix(mcp): P2-11 Ember review fixes (#539)` — the send-back: the eight review fixes with their tests, the design doc, and the claim row |
| this addendum | `docs(p2-11): run report addendum for the Ember review fixes (#539)` — this file |

The feature commit carries the catalog pins that the catalog change moves
(the tool counts, the category list, the fuzz shapes, and the warning
phrases), because the brief asks that every count assertion move with the
change, and two adjustments to existing tests that the new types force
(naming them below). The new coverage is its own commit.

## Files changed

**New**

- `src/shared/highlights-awaiting.ts` — the park record (`awaiting.json`):
  its shape, its strict parser, and `HighlightsAwaiting` (`{ step, since }`).
- `src/main/highlights/awaiting.ts` — the park's storage: read, park one
  step, clear one step or one run, clear one step in every run.
- `src/main/highlights/candidate-id.ts` — `candidateIdFor`, moved here from
  the server unchanged, so the service resolves an agent's ids with the one
  derivation. The server re-exports it for its existing importers.
- `tests/mcp-highlights-agent.test.ts` — 46 tests (below).

**Changed — shared**

- `src/shared/highlights.ts` — `HighlightsBrain` (none / model / agent),
  `HighlightsAgentStep` (selection / titling), the optional
  `selectionBrain` / `titlingBrain` settings fields, their round-trip in
  `highlightsFromPatch`, `highlightsBrainFor` (the default),
  `highlightsAgentRefusal` (the shared refusal sentences), and
  `awaitingAgent` on `HighlightsRunView`.
- `src/shared/highlights-proposal.ts` — **the shared validators**
  `validateSelectionPicks` and `validateTitlingLines`, extracted out of
  `parseSelectionReply` / `parseTitlingReply`; the author type
  `ProposalAuthor`, the marker `HIGHLIGHTS_AGENT_MODEL`, `proposalStamp`,
  `isAgentProposal`, the optional `agent: true` on each proposal half, the
  named `TITLE_LINE_MAX` (was a literal `120`), and the step outcomes
  (`HighlightsParked`, `ProposeSelectionOutcome`, `DraftTitlesOutcome`).
- `src/shared/highlights-review.ts` — `awaitingAgent` on the review view.
- `src/shared/api.ts` — the two step calls' result types.
- `src/shared/mcp-tools.ts` — the two guarded names; the resource spec and
  `streamcleric://highlights/pending`; the park on the run and review views,
  `agent` on each proposal half, the brains on the settings view, the new
  pending-run and proposal-audit views and their redactors; the read
  descriptions.
- `src/shared/mcp-policy.ts` — the category map, the two calls, their
  planner, the confirm sentences (including the brain a step runs with),
  and the two artifact bounds as named constants.
- `src/shared/mcp.ts` — the act warning and the Highlights category detail.

**Changed — main**

- `src/main/highlights/service.ts` — the brains and their default; the park
  on a step's run; the agent door (`submitProposal`, `reviseProposal`);
  the one landing for either door; the park on the run and review views;
  `pending`; `brainsChanged`; the park dying with a cancel.
- `src/main/highlights/proposal.ts` — the `agent` stamp survives a write.
- `src/main/mcp-server.ts` — the desk seam (five methods), the resource
  read, the state checks at both checkpoints, the confirm detail, the
  audit rows before and after, dispatch with the token's label as author,
  and the public results.
- `src/main/mcp-service.ts` — the five forwarders.
- `src/main/assistant-desk.ts` — the desk methods over the service.
- `src/main/runtime.ts` — one override: `updateSettings` tells the
  Highlights service what a save changed.

**Changed — renderer**

- `src/renderer/components/HighlightsView.tsx` — each step's three-way
  brain choice; the step buttons by brain; the wait on the run row, in the
  moments panel, and beside the titles; the author line by author.

**Changed — tests and docs**

- `tests/mcp-highlights-agent.test.ts` (new), `tests/highlights-screen.test.ts`
  (three tests).
- Catalog pins moved with the change: `tests/mcp.test.ts`,
  `tests/mcp-policy.test.ts`, `tests/mcp-fuzz.test.ts`.
- Forced by the new types: `tests/highlights-model.test.ts` (narrow the
  wider step results; one expectation, below) and
  `tests/mcp-highlights-suite.test.ts` (its desk double can now say the
  brains).
- `docs/design/mcp-server.md` — the agent mode section, the two guarded
  rows, the resource, the reads, the audit, the warning, the counts, and
  Decision 33.
- `collab/WIP.md` — the claim row, widened to the files actually touched.
- `RUN-REPORT-P2-11.md` — this report.

## Catalog and classification

| Class | Tool | Category |
|---|---|---|
| Guarded | `highlights_proposal_submit` | Highlights |
| Guarded | `highlights_proposal_revise` | Highlights |
| Resource | `streamcleric://highlights/pending` | — (any token, like every resource) |

Counts after this batch: **36 Read + 8 Local + 28 Live + 45 Guarded = 117**
across the four classes, plus the two Ask-session tools, and **12
resources**. The design doc, `tests/mcp.test.ts`, the category test, and
the fuzz enumeration assert the same numbers. No new IPC channel (the count
stays 215).

## The brain setting and its defaults

**Representation.** Two optional fields on `settings.highlights`:
`selectionBrain` and `titlingBrain`, each `none`, `model`, or `agent`
(`HighlightsBrain` in `src/shared/highlights.ts`). They are additive: a
file written before this batch has neither, and absence is kept as absence
through `highlightsFromPatch`, because absence means "the default" and only
`highlightsBrainFor` can settle what that is. A patch naming one of the
three saves it; a patch naming anything else changes nothing.

**The default, and why it is not a plain "is the link blank".** The brief
says a step with a saved model link defaults to model and one without
defaults to none. Grounding found that "blank" is not the same as "not
saved" in this app: an empty `connectionId` is a real, deliberate choice
(the page offers `Shared connection — <label>` as `option value=""`), and
`HighlightsConnections.resolve("")` follows the first Ask connection. So an
install with an Ask connection and an untouched Highlights link **calls the
model today**. Reading "without a saved link" as "blank link" would switch
that install to none on upgrade and take its model button away — the one
thing the brief forbids.

So the default is settled the way the app already settles a link:

> `highlightsBrainFor(settings, step, linkResolves)` uses the saved brain
> when there is one, otherwise `model` if the step's link resolves to an
> Ask connection and `none` if it does not.

`linkResolves` is `connections.resolve(link.connectionId) !== null`, the
same call `modelTarget` makes before any model call. The service computes
it against the live connections; the page computes it against the same
list through its own `resolveModelTarget`; the MCP settings read gets the
service's answer through the desk. The page shows the settled value as the
select's value, so an install from before agent mode opens with the behavior
it already had showing as selected, and nothing is written until the person
chooses.

**What each default does when the step is run.** This is the test of "no
existing install changes behavior":

| Install, with no brain saved | Default | Running the step |
|---|---|---|
| Link resolves (explicit id, or the shared default) | model | the model is called, as before |
| No connection resolves | none | nothing is called and nothing lands, as before |

One sentence differs for the second row, disclosed under judgment calls.

## The park

**Representation.** One small file in the run's own folder,
`<runDir>/awaiting.json`:

```json
{ "version": 1, "steps": { "selection": 1734998400000 } }
```

`steps` names each step that is waiting and holds when the run started
waiting for it (ms). A step that is not waiting has no key. The runner
never touches this file, so its manifest heartbeats cannot race a park away,
and `job.json`, `review.json`, `selection.json`, and `proposal.json` gain
no key: **no existing run or review state changes meaning**, and a run
written before this batch simply has no park file.

The run view and the review view surface it as
`awaitingAgent: [{ step, since }]`, present only when a step is waiting. The
run's own `step` and `status` are untouched by a park.

**When a park counts.** A step is listed as waiting only while the park
file names it **and** that step's brain is the agent right now. The file is
cleared the moment a brain leaves the agent (below), so this second
condition covers the two cases a file cannot: a park left behind by a write
that failed, or by a settings file changed outside the app's own save.

**The lifecycle.**

| Event | Effect on the park |
|---|---|
| A step runs with the agent as its brain (`proposeSelection`, `draftTitles`, in-app or through `highlights_propose_selection` / `highlights_titles_draft`) | parks that step; nothing is called and nothing lands; a step already waiting keeps its original time |
| The agent submits for that step (`highlights_proposal_submit`) | that step's park clears; the other step's, if any, stays |
| The person reassigns that step's brain in the app | every park for that step, in every run, clears in the same settings save |
| The run is discarded | the folder goes, and the park with it |
| The run is cancelled | the park clears |

A park is never deleted as a file, only emptied of steps, so every change
goes through the durable-write lane one file at a time.

**Reassignment.** The settings store has no change listener, so the hook is
the one entry every settings save already passes through:
`RuntimeBot.updateSettings` → the window's save, its close-time flush, and
`settings_set`. `Runtime` overrides it to read the Highlights block before
the save, await the save, then call `HighlightsService.brainsChanged(before,
after)`, which clears the parks of a step whose **saved** brain went from
`agent` to anything else. A failed save never reaches the hook, and a park
that cannot be cleared fails nothing (the save has already succeeded).
This is tested against the real `Runtime`, the real settings store, and
the real service.

**In the app.** The run row shows "Waiting for your agent to choose the
picks" (or "to draft titles") with the time, and the moments panel and the
titles block repeat it with where to stop it. A step set to the agent gets
its own button ("Propose picks with agent", "Draft titles with agent"),
which is the ordinary entry that parks the run.

## The validator sharing — exactly what was extracted

Before this batch the model path's rules were inline in two functions:
`parseSelectionReply` (candidate existence, a range inside the candidate's
window plus the 5-second pad, the 10–90-second clip bounds, at most ten
picks, no candidate twice) and `parseTitlingReply` with `cleanList` (trim,
drop repeats, three options, 120 characters, no thumbnail line repeating a
title, at least one title).

Both are now two exported functions, and **each door calls the same one**:

| Door | Its only job | Calls | What it does with a refusal |
|---|---|---|---|
| Model (`parseSelectionReply`, `parseTitlingReply`) | read a reply's JSON into pick rows / line lists | `validateSelectionPicks`, `validateTitlingLines` | keeps what passed (unchanged behavior) |
| Agent (`HighlightsService.landAgentStep`) | resolve each candidate id to its candidate's own range | the same two functions | refuses the whole submission; nothing is written |

What each door does with a refusal is the door's one policy and is not a
second rule: **neither door can land anything the validator did not
accept.** The model door is unchanged: the existing
`tests/highlights-proposal.test.ts` and `tests/highlights-model.test.ts`
pass without an edit to an assertion about what a model reply lands.

`validateSelectionPicks` returns `{ picks, issues }`; every pick the author
gave is either kept or named in `issues` with its fault (`unknown-candidate`,
`duplicate-candidate`, `range`, `length`, `too-many-picks`). The agent door
takes the first issue and answers with its sentence. `validateTitlingLines`
caps rather than refuses, for both doors, and returns null only when no
title survives.

**Not weakened, and one thing deliberately not added.** The brief lists
"ranges inside the recording" among the model path's checks. Grounding:
the model path has no separate recording-duration check; its range rule is
"inside the candidate's window plus the pad", and candidates are built
inside the recording. No duration check was added to one door only, which
would have made the doors diverge.

**How this is tested as shared.** The new suite tests the same content
through both real doors and asserts the same verdict:

| Content | Model door | Agent door |
|---|---|---|
| A pick naming no candidate | dropped; the good picks beside it land | refused before the dialog; nothing lands |
| A pick outside its candidate's window plus the pad | dropped; with nothing left, "did not return a usable pick" | refused: "falls outside the range a proposal may use" |
| A pick shorter than 10 seconds (a hostile shortlist row) | dropped; the two good picks beside it land | refused: "not between 10 and 90 seconds long" |
| More than ten picks | the first ten land | refused before the dialog: "keeps at most 10 picks"; ten land |
| A 300-character title | lands cut at 120 | lands cut at the same 120 characters (asserted equal) |
| No usable title | "did not return usable titles" | refused: "Name at least one title." |

A pure test also hands one corpus of faulty rows to both the model parser
and the validator directly and asserts the kept picks are identical and
every refused row is named.

## Authorship

An agent submission lands in **the same two files a model's reply lands
in**, through the same two landing functions (`landSelection`,
`landTitling`), and the author is stamped in the two fields the file has
always kept:

| Field | A model's draft | An agent's submission |
|---|---|---|
| `connectionLabel` | the Ask connection's label | the submitting token's label (e.g. `Cursor`) |
| `model` | the model's name | the marker `agent` |
| `agent` | absent | `true` |

The label is the one identity the app can honestly name: it cannot know
what model sits behind a token. The server reads it from the live request
context (`requestContext.getStore().token.label`), scrubs it through
`namedAssistant`, and passes it to the service; nothing the agent sends says
who authored the work.

**The explicit `agent: true`.** The marker in `model` alone is not a
reliable test of authorship: a person can name a model `agent`, and a
model's draft that read as the agent's would let the agent revise the
model's work. So the file also carries `agent: true`, and
`isAgentProposal` (which tests exactly that) is the one test the revise
gate uses. The two older fields are still stamped so the existing review
screen reads an agent's draft correctly in the same place it shows a
model's connection and model.

`highlights_proposal_read` shows `agent: true` / `agent: false` on each
half beside the label and model. A model call writes no stamp.

## The agent tools

**`highlights_proposal_submit`** (guarded, Highlights) — `runId`, `step`
(`selection` | `titling`), and the content: the ordered `candidateIds`, or
`titles`, `reelThumbnailLines`, `vodThumbnailLines`. Each line is scrubbed
and cut to the artifact's 120 characters by the planner. Lands through the
shared validator and landing, stamps the agent, clears the step's park.

**`highlights_proposal_revise`** (guarded, Highlights) — the same
arguments; replaces a step's content only while the review is `draft`, the
step's landed proposal is the agent's own, and the step's brain is still
the agent.

**Both refuse, before the dialog and again at dispatch** (each check reads
the state fresh the second time), and the service runs the same checks when
the call lands:

- the run does not exist, or the review has left `draft`
- the step's brain is not the agent (reassigned, or never the agent)
- submit only: the run is not parked for that step
- revise only: the step's landed proposal is not the agent's
- selection: a candidate id that is not in the run
- titling: the run has no pick

The refusal sentences live in one place (`highlightsAgentRefusal`), so the
server's check and the service's gate say the same thing.

**Audit, before and after.** One new row shape, `McpHighlightsProposalAudit`:
`{ runId, step, author, pickIds, lines }`. `author` is the author the
step's landed proposal records (`kind` model or agent, with the connection
label and model) or null when the step has nothing landed; `pickIds` is the
selection's ordered candidate ids and `lines` the titling's three lists,
scrubbed as the proposal read shows them. No audit row carries a path.

**Confirm sentences.** A submit says the assistant "wants to submit 1 ordered
clip / N ordered clips … as your agent" (or "titles and thumbnail lines"); a
revise says it "wants to replace the ordered clips / titles and thumbnail
lines it submitted … as your agent".

**The two model tools change only by brain.** With a model, their sentence
and spend disclosure are unchanged. With the agent as the step's brain they
park the run, their sentence says the run is handed to the agent, that no
model is called and nothing is spent, and their result is
`{ ok: true, parked: { step, since } }`. With none they refuse before the
dialog.

## The resource

`streamcleric://highlights/pending` follows the server's resource pattern
(`MCP_RESOURCES`, `application/json`, read through the desk) and is the one
resource with no tool behind it. Its body is a list, newest run first:

```json
[{ "runId": "…", "sourceName": "stream.mp4", "awaiting": [{ "step": "selection", "since": 1734998400000 }] }]
```

It lists exactly the runs with a park that counts (above). A row is rebuilt
field by field: only a known step and a whole time cross, and the recording
is reduced to its file name. Reading it changes nothing: it is a list, not
a queue, and the test compares the park file's bytes before and after a
read.

## Tests

`tests/mcp-highlights-agent.test.ts` — 46 tests. Every one drives the real
`HighlightsService` through the real MCP route (planner → check before the
dialog → dialog → check at dispatch → service gate → validator → files),
except the pure validator and redactor tests.

- **The shared validator (3):** one function for both doors on a corpus;
  ten at most on either door; the title cap and the no-repeat rule.
- **The park lifecycle (4):** park on an agent step; none on a model or a
  none step; independent parks on one run; a titling submission with no
  picks.
- **Un-parking (5):** submit; reassignment in every run with no
  resurrection; a save that leaves the park alone; a park file whose brain
  is no longer the agent; discard and cancel.
- **Both checkpoints (8):** not parked; the park clearing while the dialog
  is open; the brain reassigned while it is open; revise over a model's
  draft; revise after a reassignment, before the dialog and again at
  dispatch; an accepted revision; a started review; a model or none brain.
- **The validator through the agent door (6):** unknown candidate; length;
  range; more than ten; a repeated candidate; the long title and the empty
  title.
- **Authorship (3):** the agent's stamp; the model's draft left unstamped
  with both halves shown faithfully; the stamp's own strict parser.
- **The resource (3):** exactly the parked runs with no path at any depth
  and no change on read; listed by the server; a hostile desk row.
- **Reads (2), confirm sentences and audit (3), defaults (6), McpService
  (1), the real `Runtime.updateSettings` (2).**

`tests/highlights-screen.test.ts` — three more tests on the page.

## Judgment calls

1. **"A saved model link" means a link that resolves to a connection** (the
   default section). This is the one place the build departs from the
   brief's parenthetical, and it is what keeps an install with an Ask
   connection and an untouched link on its model.
2. **The none refusal is a new sentence.** For an install where no
   connection resolves, running a model action now answers "Selection is
   set to none, so no model or agent proposes picks. Pick the moments by
   hand, or change the brain for this step in the Highlights settings."
   instead of the model path's "No model connection is set up yet. Add one
   under Voice → Ask, or keep using the shortlist without a model." The
   outcome is identical (nothing is called, nothing lands, a refusal) and
   in-app nothing changes, because that install has no step button. Through
   MCP the call now refuses **before** the dialog instead of after it. The
   old sentence advised adding a connection, which is the wrong advice for
   a person who chose none. One existing test expectation moved with it
   (`tests/highlights-model.test.ts`, "refuses without a connection").
3. **The park is its own file**, not a field of `job.json` or
   `review.json`: no existing format changes, and no lost update against
   the runner's heartbeats.
4. **A park counts only while its brain is the agent**, in the views, in
   the resource, and in the submit checks — a second condition on top of
   the explicit clear, for the file a save never reached.
5. **The reassignment hook is `Runtime.updateSettings`**, the single entry
   every settings save uses; the settings store has no listener to hook.
6. **A cancel clears the park even on a run that already finished** (where
   the runner's cancel is a no-op): the person asked for the run to stop.
7. **The agent door refuses a whole submission on any validator refusal**,
   where the model door drops the refused picks. An agent's submission is a
   deliberate set of choices and can be resubmitted; a model's reply is a
   one-shot. Titling caps on both doors, as the brief specifies.
8. **Agent picks are candidate ids only.** No in/out trim is accepted, so
   the surface is the smallest the brief names; the resolved ranges still
   go through the validator, which is what refuses a hostile shortlist row.
   Trimming stays a follow-up if it is wanted.
9. **The agent door scrubs inbound text** (`scrubPublicText`, in the
   planner, as every free-text tool does). The model door is unchanged.
10. **`agent: true` beside the two stamped fields**, so authorship has an
    exact test (the authorship section).
11. **Submit and revise require review `draft`**, for both steps, matching
    the P2-10 rule that content authoring on this surface is draft-only. A
    park can therefore outlive the start of a review: it is a standing
    request that clears only the three ways, and the agent is told the
    review has started.
12. **Titling submit and revise require at least one pick**, as
    `draftTitles` does.
13. **Content lands first, then the park clears**, so a stop between the
    two leaves something to review rather than a lost park.
14. **A step already waiting keeps its original time** when it is parked
    again.
15. **The token label reaches the service already scrubbed**
    (`namedAssistant`, with its "This assistant" stand-in).
16. **`candidateIdFor` moved to its own module** unchanged, so the service
    resolves ids with the server's one derivation instead of a copy.
17. **The P2-10 desk double gained `highlightsBrains`** (two lines): the
    server now asks the desk which brain a step runs with, and a desk that
    cannot say fails the way every missing Highlights read does.
18. **The existing audit rows for the two model tools are unchanged.** A
    call that parks records its usual before and after (nothing landed).
19. **No dedicated un-park button.** The brain choice on the page is the
    affordance: changing a step's brain un-parks every run waiting on it,
    with no new IPC channel, and each waiting note says where to change it.
    A run can always be un-parked from inside the app without editing files.
20. **"As your agent" is not in the act warning.** The two powers are named
    by their verbs in one slash list with the drafting already named
    ("draft/submit/revise picks/titles"); the phrase did not fit the cap.
21. **The Highlights category detail names the new power in words**, and
    the two model tools' descriptions say which brain does what.
22. **No `collab/HANDOFF.md` entry on this branch**: the protocol adds it
    after a change merges, and the claim row stays in `WIP.md` until then.

## Stop conditions

None triggered, so nothing was routed around:

- **The validator is shared, not weakened.** It was extracted, both doors
  call it, and the existing assertions about what a model reply lands are
  unchanged and pass. The agent door is stricter, never looser.
- **The park changes no existing state's meaning.** It is a new file; the
  run's `status`, `step`, and the review's `state` are untouched by it.
- **The brain default is today's behavior.** Tested for both kinds of
  install, including the shared-default case.
- **No token, grant, confirmation, or rate-limit code was touched** beyond
  the two tools' ordinary registration (names, category, planner,
  descriptions, dispatch) and the resource registration.
- **No part of #451 (export) or any publish step was built.**

## Gates (final tree)

```
$ npm run typecheck
> stream-cleric@0.38.0 typecheck
> tsc --noEmit
exit=0

$ npm run typecheck:packages
> stream-cleric@0.38.0 typecheck:packages
> tsc --noEmit -p tsconfig.packages.json
exit=0

$ npm run lint
> stream-cleric@0.38.0 lint
> oxlint --max-warnings 136
... 135 warning lines ...
exit=0
```

Lint summary: **0 errors / 135 warnings** (the ratchet allows 136), the
base's count. Of those warnings, 22 are in files this batch changed, and
none is on a line this batch wrote (checked by mapping each warning's line
against the added lines of the diff).

The full suite was run twice on the final tree.

```
$ npm test            (first run)
 Test Files  3 failed | 268 passed (271)
      Tests  3 failed | 2789 passed (2792)
   Start at  21:20:37
   Duration  67.47s

$ npm test            (final run, nothing else running)
 Test Files  1 failed | 270 passed (271)
      Tests  1 failed | 2791 passed (2792)
   Start at  21:22:24
   Duration  41.56s
```

- `tests/rvc-helper.test.ts` ("does not wire the helper into speech or the
  page") fails in both runs: this machine's `python3` is 3.9, and
  `helper/rvc/rvc_errors.py` uses `str | None`. It is the known
  pre-existing failure.
- The first run also failed two timing tests outside the brief's named
  set: `tests/character-voices.test.ts` ("previews an unsaved pitch without
  saving it…") and `tests/rvc-runtime.test.ts` ("surfaces received and total
  bytes from the runtime while downloading", a 20-second timeout). Neither
  touches anything this batch changed. Both pass in the final full run, and
  both pass in a targeted run of their three files on this tree
  (`1 failed | 92 passed (93)`, the one failure being `rvc-helper`).
- **Against the base:** a detached worktree at `main` (`bc9e889`,
  `node_modules` linked) ran the same three files and got the same result,
  `1 failed | 92 passed (93)`, failing `rvc-helper` with the same Python
  3.9 `TypeError`.
- The intermittent `tests/widget-registry.test.ts` passed in both runs.

No other failure appeared in either run.

## Model and cost

GLM 5.4 (`ollama-cloud/glm-5.4`) via OpenCode, one run, per the Dec 23
ladder's stated reason for this batch: proposal validation is the security
boundary of agent mode. The session cost was not metered in this
environment.

## Final act-without-asking warning

**599 characters** of the 600 cap, one paragraph:

> It can post in chat, speak in your voice/persona's, change overlay layouts/scene map/widgets/goals/timers, ban/timeout/delete, toggle Shield Mode, poll start/end, run/toggle actions, webhooks (new: Settings opt-in), create/edit/delete actions/commands/timers/sounds/hooks/redeems, edit/test alerts, test redeems/hooks/clips/Ask, edit title/category/tags, change settings/blocked words/volumes, clear memory, answer Ask aloud, start/cancel/retry/discard/review/approve highlight runs, draft/submit/revise picks/titles, no confirmation. Leave this off unless you trust this assistant with the channel.

Every power it named before is still named. The two new powers, submitting
and revising a highlight proposal, joined the drafting already named as one
slash list. The room came from three folds of neighbours, none of which
drops or misdescribes a power:

| Before | After | Why it is the same power |
|---|---|---|
| "run actions … toggle actions" | "run/toggle actions" | both verbs still govern "actions" |
| "edit alerts, test alerts/redeems/…" | "edit/test alerts, test redeems/…" | edit and test still both govern alerts; test still governs the rest |
| "start/cancel/retry/discard highlight runs, review/approve reel" | "start/cancel/retry/discard/review/approve highlight runs" | review and approve now share the runs as their object |

"Settings allowance" became "Settings opt-in": the same checkbox, in
plainer words. The phrase-pinning test in `tests/mcp.test.ts` is updated to
this wording, still asserts every power, and still holds the 600 cap.

## Ember review addendum

The coordinator's Ember review of this build (`P2-11-EMBER-REVIEW.md`) found
the proposal validation and the authorship stamp holding, no path or secret
crossing, and eight bounded findings on the awaiting-agent park and on the
manual selection save. This section records the send-back that fixes them,
in one commit, `4191997` (`fix(mcp): P2-11 Ember review fixes (#539)`). It
follows the send-back brief's list and nothing outside it: the manual door is
not gated by brain or park, the window's save semantics are not routed
through the proposal validator, and nothing the review closed as clean was
revisited.

### The fixes, in the brief's order

**1. F1 — a manual selection save no longer leaves a stale author stamp.**
`HighlightsService.saveSelection`, the one entry both manual saves reach
(`app:highlights-selection-set` from the window and the
`highlights_selection_save` tool), now compares the picks it is asked to save
with the picks of the run's landed selection proposal: the same count, the
same ranges, in the same order, the proposal's reasons playing no part.

- Different picks: the selection half of `proposal.json` is withdrawn in the
  same save, by a new `clearSelectionProposal` in `src/main/highlights/proposal.ts`.
  The titling half, when there is one, is kept.
- The proposal's picks: only `selection.json` is written. `proposal.json` is
  not touched at all.
- The manual door itself is exactly as it was: no brain check, no park check,
  no validator.

The half is **withdrawn** rather than marked superseded because that is the
one representation the artifact already has. A `proposal.json` with no
`selection` half is what every run holds whose picks were only ever chosen by
hand, so nothing had to learn a new shape: the strict parser reads the half
as optional, the proposal read answers `selection: null`, the audit row's
author is null, the revise gate sees no agent-authored selection, and the
page shows no author note. A `superseded` mark would have been a new field in
the file's parser, the read view, its redactor, the audit, and the page.

**2. F2 — the park's read-modify-write is serialized per run.**
`src/main/highlights/awaiting.ts` gives each run's park file its own lane: a
change reads the file, works out the next record, and lands it before the
next change to that run reads the file. `parkStep`, `unparkStep`, and
`unparkRun` all run inside it; changes to different runs do not wait on each
other, and a plain read takes no lane. The durable-write lane alone could not
provide this: it orders and coalesces the writes to a file, and the read that
decided the write sat outside it. The storage header now states the guarantee
the code gives.

**3. F5 — a revision clears the park.** `reviseProposal` ends in the same
landing as a submission and now clears the step's park there too. The
`unpark` flag on that landing, which was the only thing a revision set false,
is removed. A revision still needs no park; when the step was run again after
the first submission landed, the run was parked a second time, and revised
content landing is the answer to that wait.

**4. F6 — a park counts only while it can be submitted to.** A parked step is
listed as waiting — in the run views, the review view, `highlights_pending`,
and the server's waiting check, which reads the same answer — only while a
submission for it could land: that step's brain is the agent (as before), the
review is still `draft`, and for titling the run has a pick. These are the
conditions the submit gate already refused a submission for. The park file is
not touched by any of this, so a park counts again when a rejected cut returns
the run to `draft` or a pick is added back.

**5. F7 — a park does not survive a change of brain.** `brainsChanged`, which
the app's settings-save hook calls, now clears every park for a step whenever
that step's **saved** brain changes, into the agent or out of it; before, only
a change from agent to something else cleared. `unparkStepEverywhere` catches
one run's failed clear and goes on to the other runs, where before one
failure aborted the loop. The `brainsChanged` docstring, the
`Runtime.updateSettings` docstring (a comment only; the hook's code is
unchanged), and Decision 33 now say what is true: this is the in-app
guarantee, a settings file edited outside the app never reaches the hook,
and a park such an edit strands is hidden and unsubmittable while the brain
is not the agent, and cleared by the next in-app save that changes the brain.

**6. F8 — the planner caps the titling line counts.** `planHighlightsProposal`
refuses a list with more lines than `MAX_TITLE_OPTIONS`, the artifact's own
bound, before the dialog, with a plain sentence for each list ("A proposal
keeps at most 3 titles." and the two thumbnail equivalents), as it already
refused more picks than a proposal holds. The bound is exported as
`MCP_HIGHLIGHTS_PROPOSAL_LINES_MAX`, taken from the artifact as the other two
bounds are. The audit record keeps the accepted call, so it now holds no more
lines than the artifact itself does.

**7. F4 — the revise confirm sentence does not claim the revising token
submitted the work.** The sentence now reads "wants to replace the ordered
clips that your agent submitted for the highlights run "…" as your agent"
(titles and thumbnail lines for the titling step). The shape is the sentence's
own; "it submitted" is gone. The revise tool's catalog description made the
same claim in the same words ("the picks or titles this agent submitted") and
now reads "submitted for a highlights run by the person's agent". The pinned
phrase in the confirm-sentence test moved with it.

**8. F3 — the decision is recorded.** Decision 33 gains an explicit line:
once a run is parked for a step, a submission may replace a model-authored
draft for that step, and parking is the consent (a confirmed propose call or
the in-app button); a revision never replaces model-authored content. No
behavior changed. The same edit records the manual door's status (fix 1
above): the person's own, user-directed edit, not a proposal, gated by neither
brain nor park, and not judged by the proposal validators, which govern the
two proposal doors.

### Claims in this report that the fixes corrected

The original report above is left as written. These are its statements that
are no longer true, or were never true, and what is true now.

1. **"Every change goes through the durable-write lane one file at a time"**
   (under The park). The lane ordered the writes, not the read that decided
   them, and the review showed a park lost and a cleared step written back.
   Each run's changes are now serialized (F2).
2. **"The file is cleared the moment a brain leaves the agent"** and
   **"clears the parks of a step whose saved brain went from agent to anything
   else"** (under The park and Reassignment). True only for a brain that
   leaves through the app's own save. Every in-app change of a step's saved
   brain, into the agent or out of it, now clears (F7), and an edit made
   outside the app is not covered at all — which the report and Decision 33
   did not say.
3. **"A step is listed as waiting only while the park file names it and that
   step's brain is the agent right now"** (under The park; judgment call 4).
   Three conditions now, not one: the brain is the agent, the review is a
   draft, and titling has a pick (F6). The review showed a run listed as
   waiting whose submission would always be refused.
4. **The lifecycle table** (under The park). Two rows change. "The agent
   submits for that step" is now "submits or revises for that step" (F5).
   "The person reassigns that step's brain in the app" is now any in-app
   change of that step's saved brain, into the agent or out of it (F7).
5. **"A park can therefore outlive the start of a review: it is a standing
   request that clears only the three ways"** (judgment call 11). The file
   still outlives the review and still clears only the three ways. It no
   longer counts as waiting while the review is not a draft, so the agent is
   not sent to it (F6).
6. **"Neither door can land anything the validator did not accept"** (under
   The validator sharing). True of the two proposal doors, and unchanged.
   This report never said that `selection.json` has a third writer, the
   manual save, which no validator judges; Decision 33 and the design doc
   record it now (F1).
7. **"A revise says it wants to replace the ordered clips / titles and
   thumbnail lines it submitted"** (under The agent tools). The sentence no
   longer says the revising assistant submitted the work (F4).
8. **`tests/mcp-highlights-agent.test.ts` — 46 tests** (under Tests). The file
   holds 63, and `tests/highlights-selection-ipc.test.ts` one more (below).

### Judgment calls in the send-back

Numbered on from the original report's 22.

23. **The author's claim is withdrawn before the new picks land** (F1). A
    stop between the two writes then leaves a run with no claimed author,
    never a run that still stamps the old author on picks they did not
    choose. The reverse order could leave exactly the stale stamp the fix
    removes.
24. **One rule for both authors** (F1). A model's draft is withdrawn on a
    differing manual save exactly as an agent's is. This is visible on the
    page: after the first edit that changes the picks, the "Proposed with …"
    note and the per-pick reasons the model gave are no longer shown, because
    both were read from the withdrawn half. A superseded mark that kept them
    for reference was not built (fix 1).
25. **After a differing manual save the agent cannot revise that step** (F1)
    until the step is run again and a new submission lands. The person's
    picks are no longer the agent's to replace, which is the same answer the
    gate already gave over a model's draft.
26. **The window's save is covered at the service entry** (F1), and the new
    test in `tests/highlights-selection-ipc.test.ts` drives the real
    `app:highlights-selection-set` handler to show it.
27. **Only a change into or out of the agent clears parks** (F7), as the brief
    words it. A save from model to none clears nothing: such a park is hidden
    either way, and the next change into the agent clears it.
28. **The planner counts the lines that survive scrubbing** (F8), which are
    the lines the accepted call carries. It does not de-duplicate: four
    identical titles are refused as too many, where the landing would have
    kept one.
29. **One state now gets a different refusal at the server's checkpoint**
    (F6): a run parked for titling whose picks were cleared. The server
    checks the park before the picks, so it now answers that the run is not
    waiting for the agent's titling, where it said "Pick the moments to cut
    before drafting titles." The service's own gate, which checks the picks
    first, gives the same "Pick the moments…" answer as before. No server code
    changed.
30. **The revise tool's catalog description was corrected with the sentence**
    (F4). The brief names the confirm sentence; the description made the same
    claim to the same reader and is fixed with it.

### Not changed

- **The manual door is ungated and unvalidated**, as the brief requires. A
  Highlights-granted token can still save picks with the brain set to none or
  model and with no park, and can still save content the proposal validator
  would refuse: an empty list, a five-second clip, a hundred picks by tool.
  The review's F1 described this; the send-back fixes the artifact's
  honesty about who chose the picks, and does not make the manual save a
  proposal.

### Disclosed, and not fixed

Outside the brief's fix list, recorded so the next review does not have to
find them:

- **`proposal.json`'s writers still read outside the durable-write lane**
  (`writeSelectionProposal`, `writeTitlingProposal`, and the new
  `clearSelectionProposal`). A manual save that lands within the same
  sub-second window as a model's or the agent's landing on the same run can
  still leave `selection.json` and `proposal.json` out of step. This is the
  same class of race as F2, on a different file, and it needs two writers on
  one run at once.
- **The review's "entry-to-write" window is unchanged**: the gates are
  checked before the content writes begin and not again after them.
- **A settings file edited back to the agent outside the app** makes a park
  it stranded visible again. The app never sees either edit, so no in-app
  rule can cover it; the docs now say so instead of denying it.

### Tests

`tests/mcp-highlights-agent.test.ts` holds 63 tests: the original 46, one
pinned phrase moved (F4), and 17 new under "the Ember review fixes", one group
per finding.

- **F1 (3):** the half is withdrawn after a differing save, so the proposal
  read names no author, the revise gate refuses, and the titling half stays;
  the proposal is untouched by a save of the same picks, down to its inode and
  time, and withdrawn by the same picks in another order; a model's draft is
  kept while the picks are its own and withdrawn once they are edited.
- **F2 (4):** both steps are kept when parked at once; an un-park racing a
  park of the other step does not write the cleared step back; two changes to
  one step land in the order they arrived; both parks are kept when a run's
  two steps run at once.
- **F5 (2):** submit, re-park, revise leaves nothing waiting, for selection
  and for titling.
- **F6 (3):** a park stops counting when the review leaves draft, with the
  file untouched, and counts again on draft; a titling park stops counting
  with no picks and counts again with one; a park whose brain is not the
  agent stays hidden whatever the other conditions.
- **F7 (3):** a save off the agent clears the park and a save back on leaves
  the run unlisted, with a submission refused as not waiting; a park left by
  an edit outside the app is cleared by the next save onto the agent; a failed
  clear for one run does not stop another run's clear, and a later save clears
  what the failure left.
- **F8 (1):** a list one line over the cap is refused before the dialog in
  each of the three lists and for revise, and lists at the cap land.
- **F4 (1):** a second assistant revising the first one's work is shown a
  sentence that names the agent's submission and not its own.

`tests/highlights-selection-ipc.test.ts` gains one test at the window's save
seam.

Two checks were run on these tests. With the fix's source changes set aside,
15 of the 18 new tests fail and all pass with the fix; three pass either way
by design (the F7 happy path as the brief words it, the F6 brain-filter
guard, and the F2 case in the arrival order the old code happened to
survive). The review's own probe file, re-run against the fixed code, now
fails on exactly the six probes that assert the broken behavior for F1, F2,
F5, F6, F7, and F8, and passes the park-resurrection assertion that failed
before.

The new tests stay inside the per-token limit of four guarded calls a
minute, as the rest of the suite does, by parking runs through the service
where the route is not what is under test and by using a second token where
it is. The limiter is untouched.

### Gates (send-back)

The four gates were run on the tree of the fix commit `4191997` and then
again on the final tree, after this addendum was committed. The two runs
match; this file is the only difference between the two trees.

```
$ npm run typecheck             exit=0
$ npm run typecheck:packages   exit=0
$ npm run lint                  exit=0   0 errors / 135 warnings
$ npm test                      Test Files  1 failed | 270 passed (271)
                                Tests       1 failed | 2809 passed (2810)
```

- Lint is the base's count: 135 warnings, none on a line the send-back
  wrote. (Checked against the tree before the fix: the same 135 warnings by
  file and rule, and none of the 19 in the eight touched files falls on one
  of the 604 lines the fix added.)
- `tests/rvc-helper.test.ts` is the known failure on this machine (its
  `python3` is 3.9).
- `tests/widget-registry.test.ts` ("checks, reviews, and confirms from the
  library in a browser") is the intermittent macOS browser timeout the
  standing rule waives, and it behaved as one here. It failed in a first full
  run of this code, made just before the commit (`2 failed | 2808 passed`),
  and passed in both of the full runs recorded above. Because it had passed
  on the unmodified tree once and failed four times on this one, it was run
  isolated on both trees in turn, with nothing else running: it failed on the
  unmodified tree too, 2 of 2, with the same 30-second wait at the same line,
  so the tree is not what decides it.

No other test failed in either run.

### Model and cost (send-back)

GLM 5.4 (`ollama-cloud/glm-5.4`) via OpenCode, one run, as the send-back brief
names. The session cost was not metered in this environment.
