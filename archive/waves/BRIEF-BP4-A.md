# Brief — Bot Phase 4, Batch A: custom-action commands in Commands → Default (R17) + timer pins (R15/R16)

Issue #710. Branch `bot-phase4/timers` is already checked out in this directory. Base: main @ 9e5f7f2 (Bot Phases 1–3 merged).

## Verified state you are building on (coordinator-checked against this tree — trust it)

- **R15/R16 are already shipped.** The Bot → Timers tab carries the full `TimerEditor` field set and the engine rotates `BotTimer.messages[]` sequentially. Do NOT rebuild any of that. Your only R15/R16 work is the test pin in §3.
- **R17 is the gap.** Bot → Commands → Default (`src/renderer/components/BotView.tsx`, the `bot-builtin-commands` block) currently renders: the Voice commands group (real controls writing the Voice stores) followed by static reference rows from `builtInGroups(...)`. Custom actions triggered by a chat command appear nowhere in Bot.
- The actions store: `ActionsScreen` (`src/shared/api.ts`) holds `rules: EditorRule[]` (`src/shared/actions-form.ts`). A rule is exposed as a chat command when `rule.kinds.includes("chat.command")` and `rule.command` (after trim) is non-empty. `EditorRule` carries `enabled`, `cooldownSeconds` and `userCooldownSeconds` as **strings** (seconds), `name`, `id`.
- The established save path (mirror `ActionsView.save` in `src/renderer/components/ActionsView.tsx`): build the FULL next rule list, run `validateRules(next, { allowPrivateHttp: screen.allowPrivateHttp === true })` from `src/shared/actions-form.ts`; if it returns problems, save nothing and surface the first problem; otherwise `api().actionsSave(next)` and hand the returned screen to the owner's change callback.
- The established data path: `App.tsx` owns the one `actions` screen state and already passes `actions={actions}` + `onActionsChange={setActions}` to `EventsView`. BotView gets the same two props — one screen, two views, exactly like the Moderation store in Phase 3.

## 1. Plumbing (App.tsx + BotView props)

- `App.tsx`: pass `actions={actions}` and `onActionsChange={setActions}` to `BotView` (mirror the EventsView wiring at its render site).
- `BotView`: add optional props `actions?: ActionsScreen | null` and `onActionsChange?: (screen: ActionsScreen) => void`. Existing tests render BotView without them — with the props absent or the screen null/refused, the Default sub-view renders exactly as it does today.

## 2. The Custom actions group (BotView, Default sub-view)

- Placement: inside `bot-builtin-commands`, directly AFTER the Voice commands section and BEFORE the `builtInGroups` reference sections (real controls sit with real controls; the existing comment above the Voice section explains that ordering — extend it, don't contradict it).
- Render the group only when at least one rule qualifies (chat-command kind + non-empty command). No empty group, no placeholder.
- Group shell mirrors the Voice group: `<section className="bot-builtin-group" data-testid="bot-action-commands">` with `<h4>Custom actions</h4>` and a `form-note`: `These are the actions set up in Alerts & Rewards. Turning a command off or changing its cooldowns here changes it there too.`
- One row per qualifying rule, in the screen's rule order. Row (`data-testid` = `bot-action-command-<rule id>`):
  - `!{command}` in `<strong>`, then the rule's name.
  - An enable checkbox (checked = `rule.enabled`) labelled `Enabled` — use the same CheckRow pattern the page already uses where it fits.
  - Two seconds fields for `cooldownSeconds` (label `Cooldown (seconds)`) and `userCooldownSeconds` (label `Per-user cooldown (seconds)`), with testids `bot-action-cooldown-<rule id>` / `bot-action-user-cooldown-<rule id>`. EditorRule stores these as strings of seconds: edit the string, commit on blur/Enter (the commit discipline `SecondsField` in this file documents — a half-typed number never reaches the store). An empty or invalid entry restores the current value instead of saving.
- Saving (enable toggle and each cooldown commit alike): patch just that rule in the full current rule list and go through the §"established save path" above. On success call `onActionsChange(savedScreen)`. On a validation problem or a thrown error, surface the message in the Bot page's existing error/note surface for this card and leave the controls showing the store's values (the props are the truth; do not keep an optimistic local copy of the rules).
- While a save is in flight, disable the group's controls (a local busy flag is fine).
- Do NOT render or edit anything else about the rules (triggers, steps, platforms stay in Alerts & Rewards). Do NOT touch ActionsView, EventsView, the actions model/form modules (import from them only), the bot package, or MCP surfaces.

## 3. Timer pins (R15/R16 evidence)

- First check whether an existing test already renders the Timers panel's `TimerEditor` and asserts its field labels. (Known coverage: `tests/timers.test.ts` pins engine schedules incl. rotation; `tests/bot-subtabs.test.ts` pins the tab, purpose line, and timer-draft persistence.)
- If no field-label pin exists, add ONE test (in `tests/bot-subtabs.test.ts`, following its fixture patterns) asserting the Timers panel's editor shows: Name, When, Every (seconds), After this many chat lines, Enabled, and the Messages textarea — and that a saved timer with two messages shows both lines in the editor. If an equivalent pin already exists, do not add a duplicate; name the file/test in your run report instead.

## Tests (new, for §2)

In `tests/bot-subtabs.test.ts` (or a sibling bot test file if the fixtures fit better there — say which and why in the report), following the existing fake-desk patterns (test fakes stub `actionsState: async () => null`; BotView now reads the screen from props, so fixtures pass an `ActionsScreen` object directly):

- A screen with one chat-command rule (`kinds: ["chat.command"]`, `command: "hype"`, enabled, cooldowns "30"/"10") and one non-command rule (e.g. a redeem rule): Default shows the Custom actions group with exactly the `!hype` row; the other rule appears nowhere in Bot.
- Toggling the row's enable checkbox calls `actionsSave` with the full rule list, only that rule's `enabled` flipped, and the saved screen is handed to `onActionsChange`.
- Committing a new cooldown value saves the updated string for that rule only.
- With `actions` null (and with no qualifying rules), Default renders exactly as before — no group.
- New tests must fail on the old code for the behavior they pin (the coordinator spot-checks).

## Gates (run all, report exact numbers)

- `npm run typecheck` and `npm run typecheck:packages` — both clean.
- `npm run lint` — 0 errors; warnings ≤ 136 and none new in touched files (recent runs: 133–134).
- `npm test` — full suite (baseline: 3,375 passing). Known waived failures ONLY: widget-registry browser timeout (30000 ms), rvc-runtime download-progress timeout. Run with `~/python3.12/bin` first in PATH. Any other failure is yours to fix or report as a blocker.

## Rules

- Commit on `bot-phase4/timers` with a clear message referencing the umbrella issue. Add your WIP claim row to `collab/WIP.md` like the earlier batches. Do NOT push, open a PR, or merge.
- Write `RUN-REPORT-BP4-A.md` in the repo root (do not commit it): what landed, the R15/R16 pin outcome (added or already-covered + citation), gate numbers, anything left or questioned.
- House style: plain-language copy, comments that state reasons, `data-testid`s where tests need them.
