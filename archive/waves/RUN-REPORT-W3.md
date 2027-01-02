# RUN-REPORT-W3 — Copy & tooltip pass (walkthrough #6, #10, #12, #16, #19b; umbrella #692)

- **Branch:** `walkthrough-fix/w3-copy-tooltips`, created from `main` @ `f5fd772` (the W2 merge, so W1 + W2 are present).
- **Status:** built, gated, committed. **Not pushed, no PR, no release** — the coordinator audits, gates, and PRs.
- **Scope:** copy, tooltips, and the Donations section move only. No layout restructuring, no behavior changes, no settings-shape changes, no new dependencies, no new tooltip component. The Chat page and Dashboard were not touched.

## Per-item changes

### #6 — Ambiguous explanation lines become summary + tooltip

Applied Jay's pattern with the repo's existing native `title` idiom: a short always-visible summary stays with the control, and the full existing explanation moves verbatim into a `title` on that control's label (or the checkbox row). No shared Help/Info component exists in the renderer, so the native `title` attribute is the correct idiom; no tooltip framework or dependency was added.

Converted on the Overlay → Audio pane:

| Control | Short always-visible line | `title` carries (full text preserved) |
|---|---|---|
| Alerts volume (`AlertVolumeControl`) | "Redeem and action sounds." | "Redeem and action sounds. 100% keeps each item’s own level." |
| Speech volume (`VolumeMixer` → `MixerSlider`) | "How loud speech is on the overlay." | "How loud speech is on the overlay. Gain on the Speech page is added on top. A chosen output device plays at full level and ignores this slider." |
| Level clip loudness (`CheckRow`) | "Each clip is held at one loudness." | "Each clip is held at one loudness, then this slider sets the level. The official Twitch player can't use this." |

Converted on the Overlay → Chat look pane:

| Control | Short always-visible line | `title` carries (full text preserved) |
|---|---|---|
| Hide my own messages (`CheckRow`) | "Hides your own messages on this overlay." | "Hides your Twitch and YouTube messages on this overlay, including bot posts from those channel accounts. The match uses the account and the broadcaster or owner badge, so a handle change still hides them. The chat boxes in the app keep showing them." |

`SliderField` gained an optional `title` prop (forwarded to its wrapping `<label>`); `CheckRow` already supported `title`. No layout or styling changed.

Notes deliberately left as-is during the sweep, and why:

- **Layout:** "Layout editor is on. Refresh the browser source once in OBS." — a standalone state line, not between two controls.
- **Layout:** "Move things around to place widgets on the canvas. Chat look still edits the preset." — the empty-state instruction directly under the "Move things around" button; ownership is clear.
- **Layout:** the `AdoptConfirm` note — explains what the adopt dialog writes; it belongs to that dialog, not to an adjacent unrelated control.
- **Chat look:** "The canvas sets this preset's box. Font, colors, and filters still save here." — a state explanation for when the box controls are hidden on the canvas; there is no visible box control of its own to attach a tooltip to.
- **Chat look:** "Nightbot and StreamElements are already hidden. Add a speech bot’s name if it posts in chat." — sits directly under the Hidden users textarea; ownership is clear.
- **Chat look:** the live/sample preview note — already uses the `title` idiom (sample explanation) and belongs to the preview.
- **Highlights settings card:** the one ambiguous always-on note (the export-bundle explanation) was handled by #12 below. The other notes there are status lines (setup progress, model loading) or live inside grouped advanced sub-sections with their own headings, so their ownership is already clear.

### #10 — Custom actions purpose line

- Added a one-sentence purpose line at the top of the Custom actions pane (`ActionsView.tsx`, `data-testid="actions-purpose"`): "Reusable multi-step actions you set up once and run from chat commands, channel point redeems, or other stream events."
- Added a fuller `title` on the `<h2>Custom actions</h2>` heading: "Each action can run when a chat command, a channel point redeem, or another stream event happens — follows, subs, cheers, raids, tips, and more. A run can post in chat, play a sound, show an alert, read aloud with TTS, or send a webhook."
- Checked the code (`STREAM_EVENT_KINDS` / `ACTION_KIND_NOTE` in `src/shared/actions-form.ts`): triggers are chat commands, channel points, and stream events (follows, subs, gifts, cheers, raids, tips, Super Chat, memberships, milestones, hype trains, goals, charity, stream start/end). **Timers are not a trigger**, so the purpose line does not claim them. Steps supported are chat, sound, alert, TTS, and webhook.

### #12 — Highlights folder tooltips

- `Recordings folder` label now carries `title="Point it at the folder where your recordings are."`
- `Export folder` label now carries `title="Point it at where you want completed reels to save. A rendered reel is exported here as a bundle with its thumbnails and title options. The run's own files are copied, never moved."`
- Removed the always-on export explanation paragraph (`highlights-export-folder-note`); its full text moved into the Export folder tooltip. No other notes were removed. Conditional/functional notes (e.g. "Choose an export folder above to export this reel.") stay.

### #16 — Ask disclaimer

- Added an always-visible disclaimer near the top of Voice → Ask, using the app's existing `banner` note/warning idiom (`AskView.tsx`, `data-testid="ask-ai-disclaimer"`), before the intro line:
  > Ask needs an AI connection you provide — either a direct AI API connection, or an agent connected via MCP (not recommended) — and does nothing without one.
- It is a visible banner (not tooltip-only) and renders in both the character-list and open-sheet states.

### #19b — Donations moved to its own "Support / Donations" section

- New `src/renderer/components/settings/SupportSection.tsx` renders `<SettingsSection id="support">` with the approved copy first, then the moved Ko-fi/Fourthwall block (`TipsSetup`) unchanged.
- Jay's approved copy is present **verbatim** (em dashes and straight apostrophes included):
  > Stream Cleric is free and open source, and it always will be — donations are never required. If it's useful to you and you'd like to chip in, we're grateful for every donation. We also sell hosted plans and other tools at cantriplabs.com, if you'd rather get something for your money.
- Registered `support` in `SETTINGS_SECTION_LABELS` and appended it to `SETTINGS_SECTIONS` after `integrations` in `src/renderer/settings-form.ts`; rendered `<SupportSection />` after `<IntegrationsSection />` in `SettingsView.tsx`.
- Removed the donations block (and its now-unused `donationWebhookUrls` import / `TipsSetup` helper) from `IntegrationsSection.tsx`. Nothing about the donations settings shape, relay behavior, or webhook handling changed.
- Focus targets: the only Settings focus use that names Integrations is `openSettingsField("integrations", "settings-overlay-key")` in `App.tsx` (overlay key), which still lands in Integrations. No focus target or setup-guide link pointed at the donations block, so no retarget was needed. The Kick/Tips relay focus buttons in `AccountsSection` still point at the relay fields on Accounts.

## Tests

Updated/added:

- `tests/settings-screen.test.ts`
  - Added `SupportSection.tsx` to the source-read list.
  - New test "gives donations their own Support / Donations section": asserts the section list includes "Support / Donations", the donations block renders inside `support` with the approved copy and Ko-fi/Fourthwall instructions, and the block no longer renders inside `integrations`.
  - The existing "lists every section" test automatically covers the new nav entry/body section because it iterates `SETTINGS_SECTIONS`.
- `tests/events-view.test.ts` — updated the exact `<h2>Custom actions</h2>` expectation to allow the heading `title`, and added assertions for the purpose line.
- `tests/ask-page.test.ts` — asserts the Ask disclaimer renders and contains the required copy.

## Gates

Run on the W3 tree (branch `walkthrough-fix/w3-copy-tooltips`):

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — exit 0, **0 errors, 134 warnings** (baseline; ratchet is 136).
- `npm test` — **3296 passed / 3297** across 301 files. Sole failure: `tests/widget-registry.test.ts` → "checks, reviews, and confirms from the library in a browser", `TimeoutError: Waiting failed: 30000ms exceeded` — the documented macOS load-dependent flake (standing waiver). The other documented flake (`rvc-runtime` download-progress timeout) did not occur.

## Commits (not pushed)

- `35bc689` — W3: claim copy & tooltip pass on WIP board
- `bfc76c0` — W3 #6: short summary + title tooltips on Overlay notes
- `8238efc` — W3 #10: Custom actions purpose line and heading tooltip
- `f53baf9` — W3 #12: Highlights folder tooltips
- `dafd24e` — W3 #16: Ask AI-connection disclaimer
- `6065583` — W3 #19b: move Donations into Support / Donations section
- this commit — W3: run report

No push, no PR, no tag/release. `collab/WIP.md` still holds the W3 claim row; the coordinator can release it when the work merges.
