# RUN REPORT — W4 functional fixes (umbrella #692: #5, #9, #14, #15)

Branch: `walkthrough-fix/w4-functional`, created from `main` @ `d312060`
(the W3 merge). Work is committed only; **nothing was pushed, no PR was
opened, and no release was cut** (coordinator's call).

Commits:

- `69606c5` — #9 Alerts default + “Alerts & Rewards”
- `582cb57` — #15 Voice tab row on top
- `0c9912c` — #5 Chat-look sample preview
- `412c086` — #14 Runs above Recordings + Moments note

---

## #9 — Alerts: no “All”, open on Alerts, rename to “Alerts & Rewards”

**Changes**

- `src/shared/desk-tabs.ts`
  - `EventsFilter` is now `EventsPane | "sound-timers"`; `"all"` is gone.
  - `EVENTS_FILTERS` is the four chips, Alerts first: Alerts, Channel points,
    Custom actions, Sound timers.
  - `LEGACY_EVENT_FILTERS` gains `all: "alerts"`. `eventsPaneFromView("all")`
    therefore returns `"alerts"`, and `resolveDeskView("all", …)` returns
    `"events"` — saved/legacy desk state never blanks or errors.
- `src/renderer/components/EventsView.tsx`
  - A filter not in the visible chip set falls back to **Alerts**, not All
    (also covers a runtime stale `"all"` and Channel points with Twitch off).
  - Only the chosen group renders; the old “All shows every group” branch is
    gone. Chip switching away from Alerts still runs the dirty-editor leave
    guard (`allowAskLeave`); the dead All↔Alerts no-prompt branch was removed.
  - Heading is “Alerts & Rewards”; the Run actions note now says “Hiding
    Alerts & Rewards does not change this.”
- `src/renderer/App.tsx` — `eventsFilter` starts at `"alerts"`; opening the
  page without a preselect lands on `"alerts"`.

**Renamed (everything that names this page)**

- Desk nav label (`DESK_TABS`, `src/shared/desk-tabs.ts`).
- Page heading and Run actions note (`EventsView.tsx`).
- Cross-references that name the page:
  - Bot → Timers purpose line (`src/renderer/components/BotView.tsx`).
  - Bot Library “Chat timers” tooltip (`src/renderer/components/bot-library.tsx`).
  - `README.md` (top-bar paragraph + Sound timers section).
  - `docs/architecture.md` (top-bar paragraph + Sound timers section).
- Test names/comments/assertions that named the old label:
  `tests/desk-tabs.test.ts`, `tests/events-view.test.ts`,
  `tests/desk-tab-settings.test.ts`, `tests/nav-group.test.ts`,
  `tests/desk-sub-align.test.ts`, `tests/bot-subtabs.test.ts`,
  `tests/voice-merge-migration.test.ts`, `tests/desk-tab-migration.test.ts`.

Not renamed: the Alerts group heading (“Alerts”), the three other pane
names, and the overlay alert controls (they are not this page's name).

**Tests**

- `tests/desk-tabs.test.ts`: chip list has no `"all"`; `eventsPaneFromView
  ("all") === "alerts"`; new proving test that `resolveDeskView("all")` is
  `"events"` on every platform choice and that the legacy mapper lands on
  Alerts.
- `tests/events-view.test.ts`: default group is Alerts, only Alerts renders
  by default, the All chip is absent, Channel-points fallback goes to
  Alerts, chip switching/dirty-guard and Sound timers flows updated; App
  source pin updated to the Alerts default. Legacy `"all"` assertions added
  to the jump-preselect suite.

---

## #15 — Voice: tabs back on top (option implemented: minimum fix, no merge)

**Implemented: tabs on top; Speech and Ask stay separate tabs.** I did not
merge them.

**Why / deep-link audit**

- `src/shared/desk-tabs.ts`: `voiceTabFromView` maps `tts`/`speech`/`ask`
  to a specific tab; `parseNav` keeps `voiceTab` beside the saved On stream
  page; `rememberOnStream` stores the tab that was left.
- `src/renderer/App.tsx`: the legacy-view effect reads `voiceTabFromView
  (view)` and opens Voice on that tab; `VoiceView tab={(nav ?? settings.nav)
  ?.voiceTab ?? "speech"}`; `selectVoiceTab` writes the chosen tab back
  through `showView("voice", undefined, tab)`.
- `SetupGuide` steps carry only a `DeskView` (`dashboard`, `bot`, `events`),
  no Voice tab.
- No `onOpenView("voice", …)` / `openView("voice", …)` caller passes a tab,
  but the persisted `nav.voiceTab` and the legacy `tts`/`speech`/`ask`
  names both land on a specific tab. That is a deep link in the sense the
  decision rule cares about, so merging was not clean.

**Changes** — `VoiceView.tsx` renders `<SubNav data-testid="voice-tabs">`
first, then the shared catalogue/character block, then the tab body. Tab
state, `allowAskLeave`, and both tab bodies are untouched.

**Tests**

- `tests/tts-sections.test.ts`: the order pin is now tabs → shared block →
  Speech live strip/sections.
- `tests/voice-area.test.ts`: “shared setup once on each tab, below the tab
  row”; the character-engine control is after the tab row and inside the
  shared block; the Ask-sheet block slice now ends at `ask-page` (the tab
  body follows the shared block).

---

## #5 — Overlay → Chat look: live preview

**Honest current-state note:** in this checkout the Chat look pane already
had a live preview beside the settings column (it predates W4; the
`overlay-preview-wrap` block is old). The brief's “empty space” state was
not present on `main`. Rather than add a second preview, I verified the
existing one and brought it up to the brief:

- Added representative sample content to the existing local `SAMPLES`:
  varied display names and name colors, a long message, and an emote line
  (Kappa from the allowlisted Twitch CDN). The existing bot/!play samples
  still demonstrate the filters.
- Caption now starts with **“Preview.”** (`data-testid=
  "chat-look-preview-caption"`) and the preview box has
  `data-testid="chat-look-preview"`.
- Added the missing narrow-width stack: `.overlay-layout` joins the existing
  `@media (max-width: 1040px)` rule that already stacks `.overlay-top` and
  `.layout-scenes-controls`.
- Added `testId="chat-look-font-size"` to the existing Font size slider so
  the preview can be pinned to the draft.

**How it reuses the real rendering:** the preview is not a new renderer. It
feeds the same draft state (`draft`) into the shared `projectChatOverlay`
(the chat-stage projection used to paint the overlay) and renders the desk's
existing `.overlay-log` / `.overlay-row` / `.name` / `.emote` markup and
stylesheet classes that mirror the baked overlay chat page. The overlay
page itself is generated in the main process (`src/main/chat/page.ts`,
`#log`/`.row`) and is not importable into the React desk bundle, so this is
the “reuse the shared projection + mirror the markup shape” route the brief
allows. No third styling implementation was added.

The preview reads the same `draft` object the controls write, so it updates
while typing/sliding, needs no chat connection, and does not save on its
own (the pane's normal debounced control save is unchanged).

**Tests** — new `tests/chat-look-preview.test.ts` (happy-dom):
opening the pane renders the sample rows, the long line, and the emote as
an `.emote` image, with the Preview caption and no save; changing the font
size slider to 52 updates `.overlay-log` to `52px` before any save call.

---

## #14 — Highlights: Runs near the top; legible failed Moments

**Changes** (`src/renderer/components/HighlightsView.tsx`)

- Section order is now settings card → **Runs** → Recordings → Moments.
  Nothing inside Runs/Recordings changed and all testids are intact. The
  selection is shared (`startRun` sets `setSelectedRunId(run.runId)` after
  `highlightsStartRun`; the list poll shows the new run in Runs above), so
  the Recordings “Analyze recording” flow still selects the run it starts.
- The empty-runs note now says “Pick a recording **below** and start one.”
- Failed-run card: the failure reason was **already** visible on the card
  without selecting the run (`highlight-failure-<runId>` shows step + reason
  in `.form-error`). No card change was needed; this item reduced to the
  move + the Moments copy.
- Moments for a failed run: `highlights-failed-note` now reads “Moments are
  the clips a finished run picks out. This run didn't finish, so there are
  none yet — the failure and Retry are on the run above.” It no longer
  repeats the step/reason verbatim.
- Interrupted note (also duplicated the reason verbatim): harmonised to
  “Moments are the clips a finished run picks out. This run was interrupted
  before it finished, so there are none yet — Retry is on the run above.”
  Cancelled note now names what Moments is without an error repeat. The
  running note is unchanged.

**Tests** (`tests/highlights-screen.test.ts`)

- New pin: settings card renders before Runs, and Runs before Recordings.
- Failed note asserts it explains Moments and does **not** contain the
  run's reason verbatim.
- Interrupted note asserts the new wording and that it does not contain the
  report's reason verbatim.

---

## Gates

Run on the final tree (after the last code change; the only post-suite edit
is a CSS comment):

| Gate | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm run typecheck:packages` | clean |
| `npm run lint` | exit 0, **0 errors**, 133 warnings (ratchet ceiling 136) |
| `npm test` | **3,300 passed / 3,301**, 301/302 files |

The single failure is the documented, waived
`tests/widget-registry.test.ts` browser timeout (“checks, reviews, and
confirms from the library in a browser”, `Waiting failed: 30000ms
exceeded`). No other failures; the rvc-runtime flake did not appear this
run.

Targeted runs also passed: `desk-tabs`, `events-view`, `tts-sections`,
`voice-area`, `highlights-screen`, `chat-look-preview`, `overlay-home`,
`chat-overlay-hide`, `bot-subtabs`, `desk-tab-settings`, `nav-group`,
`desk-sub-align`, `voice-merge-migration`, `desk-tab-migration`.

## Scope / must-nots

- No changes to the Chat page, Dashboard, or Bot page behaviour. The only
  Bot-page edits are two one-word cross-reference strings that named the
  Alerts page (“Alerts & sounds” → “Alerts & Rewards”), required by the
  rename rule; no Bot structure or logic changed.
- No settings-shape changes. The only saved-state handling is the #9 legacy
  mapping (`all` → `alerts`), which keeps old desk state loading.
- No new dependencies.
- `collab/WIP.md` carries the W4 claim row; it is left for the coordinator
  to clear when this lands in a merged change.
