# Run report — P2-7 (#535): overlay scene map, overlay & widget reads, widget button, goal/timer, and Annex B layout authoring

Branch `feat/535-overlay-widgets`, cut from `main` at `035c7a6`. The WIP claim
row is the branch's first commit. Annex **B** was named in the launch message
and is built: the app service gained `duplicateLayout` / `createLayout` /
`renameLayout` / `deleteLayout`, and all four tools are wired over them. Not
pushed. Nothing here says "closes #535".

## Commits (oldest first)

1. `chore(collab): claim feat/535-overlay-widgets for P2-7` — the WIP row.
2. `feat(overlay): create, duplicate, rename, and delete layouts in the layout service`
   — `OverlayLayouts`, the four engine/service/runtime pass-throughs, the desk
   plumbing, and the service-level tests.
3. `feat(mcp): overlay scene map, settings and widget reads, widget button, goal and timer`
   — the catalog, redactors, planners, server handlers, wiring and every MCP test.
4. `docs(mcp): document the P2-7 overlay and layout tools` — the design doc.
5. `docs(p2-7): add the run report` — this file.

## Files touched

- `src/shared/mcp.ts` — `MCP_ACT_WARNING`, the overlays and deletes category details.
- `src/shared/mcp-tools.ts` — tool lists, descriptions, `redactOverlaySettings`,
  `redactWidgetState`, `redactSceneMap`, `redactLayoutNames`, the new row types,
  and the two audit union members.
- `src/shared/mcp-policy.ts` — `McpCall` members, `GUARDED_CATEGORY` rows,
  `McpConfirmDetail` (three fields), eight confirm sentences, eight planners.
- `src/main/mcp-server.ts` — two readers, eight write handlers, the scene/uuid
  resolver, the layout preflight, the widget preflight, audit before/after,
  results, and the desk interface members.
- `src/main/assistant-desk.ts`, `src/main/runtime.ts` — the desk seams and the
  runtime wiring for the new entries.
- `src/main/overlay-layout.ts` — the four new service operations, two private
  helpers, two name helpers.
- `src/main/stages/chat.ts`, `src/main/overlay-speech-service.ts` — the thin
  pass-throughs every other layout entry already has.
- `docs/design/mcp-server.md` — the tool tables, the warning quote, the category
  grant table, the desk-operations table.
- Tests: `tests/mcp-write.test.ts` (+19 cases), `tests/overlay-layout.test.ts`
  (+4 service cases), `tests/assistant-desk.test.ts` (+1 wiring case),
  `tests/mcp.test.ts`, `tests/mcp-policy.test.ts`, `tests/mcp-fuzz.test.ts`.

No new IPC channel: the layout operations are called through the desk seam, not
through the window. The channel count stays 215.

## Tool counts

| Class | Before | After |
|---|---|---|
| Read | 18 | 20 (`overlay_settings_read`, `widget_state_read`) |
| Local | 8 | 8 |
| Live | 18 | 21 (`widget_button`, `overlay_goal_reset`, `overlay_timer_set`) |
| Guarded | 25 | 30 (`layouts_scene_map_set`, `layouts_create`, `layouts_duplicate`, `layouts_rename`, `layouts_delete`) |
| Ask | 2 | 2 |

Categories: `layouts_scene_map_set`, `layouts_create`, `layouts_duplicate`, and
`layouts_rename` are **overlays**; `layouts_delete` is **deletes**, per Jay's
house precedent (`actions_delete`, `sound_timers_delete`).

## Decisions

**Where button declarations come from.** A widget declares buttons in its
package manifest (`fields[]` with `type: "button"`), which is what
`WidgetHost.pressButton` itself validates a press against. `widget_state_read`
therefore gets them from the installed package summaries the editor's package
library already lists (`listInstalledPackages`, which carries each package's
`fields`), matched to an instance by `packageId` plus the `packageVersion` in
the instance's settings — the same pair the press path reads. A widget whose
package or version is not installed shows `buttons: []`; nothing is invented.
Button rows keep the field id and the package's own label, scrubbed and capped
at 80.

**How scene names resolve to uuids.** Desk-side, in the server handlers, before
the dialog and again at dispatch. The stored scene map's own rows are asked
first (the app's record of its own bindings), then
`ObsConnectionPublic.scenes` — the scene list the OBS connection already holds
in memory. A name in neither refuses by name (`There is no OBS scene named
"Studio".`); a layout id that is not saved refuses naming the scene it was bound
to. This tool never sends an OBS request and cannot invent a uuid. Uuids exist
only in the resolved `SceneBinding[]` handed to `Runtime.saveOverlayScenes`, and
the test plants two uuids and asserts neither appears in the result, the confirm
sentence, or the audit row.

**What the registry rows keep.** Per installed package: id, display name,
version, and state. The state's vocabulary is the app's own: `installed`, or
`update available` (the editor's words "Update available: X"). Dropped
outright: homepage, author, license, attribution, the download address and
sha256 in a registry entry, the file list, and every field except a button's id
and label. A planted homepage URL, a planted registry URL, and a planted path in
a widget's settings are asserted absent from the read.

**The registry read runs the app's own check.** `widget_state_read` calls
`checkOverlayRegistries()` (the entry `app:overlay-registry-check` reaches) to
learn the update state; with no `registries.json` sources that returns
immediately, and with sources it fetches each index with the fetch path's 15 s
timeout. That makes this the one read that touches the network, and the check
refreshes the engine's `registryOffers` cache as a side effect. A failed check
answers an empty update list and the read still returns every installed package
as `installed`. Flagged here because it is a judgement call: the alternative was
to report only "installed" forever, since no persisted update state exists.

**Delete refusals are ordered last-first.** A normalized file always has its
`activeId` among its layouts, so with one layout the "showing" and "last" rules
both apply. Checking "last" first makes the one-layout case say `The last layout
cannot be deleted.` rather than telling the person to show a different layout
that does not exist. Both rules are present in the service and in the preflight.

**Names.** `layouts_duplicate` derives `"<name> copy"` and uniquifies it the way
package widget names are uniquified (`BRB copy`, `BRB copy 2`). `layouts_create`
keeps the caller's name (trimmed, control characters dropped, capped at 80) and
does not uniquify it: the caller chose it, and the id, not the name, is the key.
Renaming to the name a layout already has is a no-op that saves nothing.

**Uptime timers are refused.** The engine's `commandOverlayTimer` silently
returns for a timer whose mode is `uptime`. A live tool that reports success and
does nothing is worse than a refusal, so the preflight refuses with `That timer
counts uptime, so there is nothing to start, pause, or reset.` This needs the
timer's settings, which are read desk-side from the layout file and never cross.

**Audit shape.** `layouts_scene_map_set` records the scene-map rows as
`{ sceneName, layoutId }` plus `defaultLayoutId` before and after;
`layouts_rename` and `layouts_delete` record the `{ id, name }` row before and
after (delete: after is null); `layouts_create` and `layouts_duplicate` record
`before: null` and the new row after, found by diffing the returned screen's
layout ids against the ids read immediately before the call. The three live
actuations (button, goal, timer) record the accepted call and the dialog outcome
only — the same fire-and-forget shape `tts_skip` and `alert_skip` use — because
none of them has a redacted state row to show and a goal's progress is a widget
settings body the read surface deliberately does not expose.

## Annex B: what was built, what remains

Built: `duplicateLayout(layoutId)`, `createLayout(sourceLayoutId, name)`,
`renameLayout(layoutId, name)`, `deleteLayout(layoutId)` in `OverlayLayouts`,
each through load → normalize → `saveOverlayLayout`. Delete removes the
deleted layout's scene bindings and a default that pointed at it in the same
save. All four tools are wired, ids only, checked before the dialog and at
dispatch, with confirm sentences that name the layout.

Nothing from the annex remains unbuilt. Two honest limits:

- The new service operations have no window UI of their own: the four MCP tools
  are their only caller today. The overlay editor's existing "Copy layout"
  button still calls `copyLayout()` (duplicate the active layout), untouched.
- Widget install is still refused: no install tool, and no tool in this batch
  adds, removes, or reconfigures a widget instance.

## Gates (this machine, final tree)

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, **135 warnings** (baseline on `main` at `035c7a6`
  is 135; the cap is 136). My first pass added one warning in a test default
  parameter and three `unknown | Promise<unknown>` unions; all four were fixed
  rather than left in.
- `npm test` — **2,663 passed / 2,665**, 266 files. The two failures are the
  known pre-existing ones: `tests/rvc-helper.test.ts` (this machine's python3 is
  3.9) and `tests/widget-registry.test.ts` ("checks, reviews, and confirms from
  the library in a browser", the waived macOS timeout). Baseline before this
  branch was 2,646 tests; this branch adds 19.

## Surprises

- `saveScenes` stores the patch's rows as given, and the normalizer's
  `parseScenes` *remaps* a binding whose layout id it does not know to the
  default rather than dropping it. So a delete that left a dangling binding
  would not have failed — it would have quietly rebound that scene to the
  default layout. `deleteLayout` filters the bindings itself, and the service
  test asserts the file on disk has no row pointing at the deleted layout.
- The 600-character warning cap was already at 599 before this batch. Naming
  the scene map, widget buttons, goals, timers, and layouts cost about 50
  characters, so existing phrases were compressed (`create or edit commands,
  timers, and sound timers` → `create, edit commands, timers, sound timers`,
  `start or end polls` → `start/end polls`, `edit title, category, and tags` →
  `edit title/category/tags`, and so on) and the warning test's phrase list was
  updated to the new wording. Every power it named before is still named; the
  final string is 597.
- `redactWidgetState` re-runs `normalizeOverlayLayout` on the desk's file,
  because `resolveLayout` takes a typed `OverlayLayoutFile` and casting untrusted
  JSON to one would have let a hand-edited file throw mid-read. The desk's file
  is already normalized, so this is a cheap second pass.
- The fuzz suite's "every write tool has a base shape" test enumerates the
  catalog, so each new write tool needed a `VALID_RAW` shape and an `ID_FIELD`
  row; the guarded list's order is also load-bearing (it must match the
  category-ordered flattening), so `layouts_delete` sits at the end of the
  deletes group rather than at the end of the list.

## Notes for the coordinator

- The five new guarded tools join the existing opt-out model; the three live
  ones confirm like every live tool. No allowance or Settings change was needed.
- P2-9's settings surface is untouched; nothing new is owned by this batch
  except the overlay layout file itself.
