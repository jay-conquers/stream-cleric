# RUN-REPORT-W1.md — Dashboard drag-and-drop grid (walkthrough #3, umbrella #692)

Branch: `walkthrough-fix/w1-dashboard-grid` (from `main` @ `7cb97e7`). Not pushed, no PR, no release — per the brief.

## Files changed

- `src/shared/dashboard.ts` — layout model extension + helpers.
- `src/renderer/components/DashboardView.tsx` — grid rendering, drag-and-drop, size toggle, chat-side control.
- `src/renderer/styles.css` — `.dash-grid`, `.dash-cell`, `.dash-slot` sizing/`drag-over`, chat-left layout, the collapse media query.
- `tests/dashboard.test.ts` — extended layout tests + static renderer grid/chat-side tests.
- `tests/dashboard-layout-editor.test.ts` — new happy-dom test for edit-mode size toggle, chat-side control, and draggable slots.
- `tests/fixtures/config/settings-{0.5.0,0.8.1,invalid,hand-edited}.expected.json` — golden settings fixtures now carry `sizes: {}` / `chatSide: "right"` (the default layout is what those inputs resolve to).
- `tests/mcp-settings-surface.test.ts`, `tests/settings-history.test.ts` — the two `dashboardLayout` literals that now must satisfy the widened type.
- `collab/WIP.md` — claimed the branch/area (left in place for the coordinator; I do not clear it since the work is not merged).

## What the model change is

`DashboardLayoutSettings` is now `{ order, hidden, sizes: Record<string,"square"|"wide">, chatSide: "left"|"right" }`. `sizes` holds only panels the streamer sized explicitly (resolution falls back to the registry `defaultSize`); parse keeps only known ids with valid values, per-value, and any non-`"left"` `chatSide` reads as `"right"`. A pre-W1 saved layout (no new fields) parses to registry-default sizes + chat right — no migration step. Registry defaults: `readiness` and `tonight` = `wide`, everything else `square`.

New helpers, same style as the existing ones: `dashboardPanelSize`, `setDashboardPanelSize`, `dashboardChatSide`, `setDashboardChatSide` (a small symmetric setter I added so the component doesn't hand-roll `{...parse}` — it's the natural fourth), and `moveDashboardPanelTo` for the drag path. `setDashboardPanelShown` and `moveDashboardPanel` now carry `sizes`/`chatSide` through unchanged.

## Design decisions inside the latitude

- **Breakpoint (collapse to one column).** Used `@media (max-width: 1100px)` on viewport width, per the brief's "~1100px viewport". The app's existing breakpoint idiom is viewport `max-width` media queries (1180/1120/1040/920…), so this matches. Note: the grid lives inside `.dashboard-main`, whose width is viewport minus the 300–400px chat column, so a viewport query is a coarse proxy for "main-column width". A `@container` query on `.dashboard-main` would be more precise (the repo already uses one container query elsewhere), but I followed the brief's explicit media-query instruction. Flagging this so the coordinator can veto it to a container query if they prefer precision.
- **Drop-position semantics.** Dropping a dragged slot onto a target slot moves the dragged panel to the *target slot's index* in the resolved order (insert-then-shift: the target and everything after shift right). `moveDashboardPanelTo` lifts the id, clamps the target into `[0, length]`, and splices. Move-to-start (`0`), move-to-end (`>= length`), negative targets (clamped to `0`), the dragged panel's own slot (no-op), and unknown ids (unchanged) are all unit-tested.
- **Drag tech.** Native HTML5 drag events only (no library), as required. `onDragStart`/`onDragOver`/`onDragLeave`/`onDrop`/`onDragEnd` on each `.dash-slot`; the hovered slot gets a `drag-over` class (dashed outline). Drop calls `onLayoutChange` exactly once. The ↑/↓ buttons remain as the keyboard/accessibility path and share the same order array.
- **Size toggle shape.** A single toggle button labelled with the current size ("Square"/"Wide") with `aria-pressed` reflecting `wide`, rather than two segmented buttons — simpler, and the brief allowed "a button labelled with the current size".
- **Chat-side control.** In the edit-mode layout bar only, a `role="group"` labelled "Chat:" with "Right"/"Left" buttons (each `aria-pressed`). This is the "segmented control" option the brief allowed in place of literal "Chat: Right"/"Chat: Left" buttons. Outside edit mode there is no chat-side control (it's a layout preference).
- **Chat-left rendering.** `.workspace.dashboard.chat-left` flips `grid-template-columns` to `minmax(300px,400px) minmax(0,1fr)` and gives the chat column `order: -1` + `border-right` (border-left removed). Chat is still always present, never hidden, never a panel.

## Deliberately left out

- No Chat page (`ChatView`/Safety rail) changes.
- No panel inner content/behavior changes — layout only.
- No panel id renames, no settings-key change, no settings UI elsewhere. The shared type + parser carries `sizes`/`chatSide` into settings, the IPC arg sanitizer, and MCP without new plumbing, exactly as the brief directed.
- No DOM-level drag test: `moveDashboardPanelTo` is unit-tested, and the editor test asserts slots are `draggable`, but the actual drag/drop event sequence isn't simulated (happy-dom's drag support is limited). The renderer test harness for DashboardView exists (both `renderToStaticMarkup` in `dashboard.test.ts` and the happy-dom `createRoot`/`act` harness in `polls-panel.test.ts`), and I followed that pattern for the new editor test.

## Test results

- Targeted: `dashboard.test.ts`, `dashboard-layout-editor.test.ts`, `config-files.test.ts`, `settings-history.test.ts`, `mcp-settings-surface.test.ts` — **128/128 passed**.
- Full suite: **3293/3293 passed (300/300 files)** — no failures, no flakes this run. Baseline on main was ~3,276 with two known load-dependent flakes (widget-registry browser timeout, rvc-runtime download-progress timeout); neither appeared.

## Gates

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, 134 warnings (within the 136 ratchet; no warnings added by this change — none in `dashboard.ts`, `DashboardView.tsx`, or the new tests).
- `npm test` — 3293/3293 green.
