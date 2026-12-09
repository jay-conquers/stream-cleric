# Overlay widgets and layout editor

**Status: accepted.** The owner accepted every decision in [Decisions](#decisions) on 6 December 2026, including scene switching on the one overlay URL, where a shared widget moves, and which source plays audio. There are no open questions. This document does not change the app.

Read on 6 December 2026 against Stream Cleric 0.18.0. The StreamElements pages and the obs-websocket pages cited in [Sources](#sources) were read the same day. Where two of those pages disagree, both are named and the disagreement is left in place.

The app stays **AGPL-3.0-only**. Widget packages people import are separate works and carry their own license field. This design does not change `LICENSE`.

Defaults are generic. A new label says "Label". Fonts start from the system stack already used by the chat overlay. No channel name, portrait, or other personal art is baked in.

## Goal

One OBS browser source, `http://127.0.0.1:4777/overlay`, becomes a canvas of widgets. The streamer drags, resizes, and rotates them, changes stacking order, locks and hides them, and edits each widget's own settings. The running source updates without a refresh. Several saved layouts can follow OBS program scenes on that same source, or a source can be pinned to one layout with `?layout=`.

Alerts, the speech card, chat, and Sound Timers audio keep working. A missing layout file leaves today's page in place, so an existing setup does not move until the streamer adopts the editor.

Widgets and whole layouts can be exported and imported. A website storefront is out of scope. The package format, the install path, and the registry hooks below are the seam that store would later call.

## Current architecture

Stream Cleric is two programs. The desk is the Electron app. It serves the overlay. The bot is a Node service and can run in-process or on its own. `packages/bot` does not import `src/main`, `src/renderer`, or Electron. The overlay editor belongs to the desk. The headless bot does not serve a browser source and does not read a layout file.

`tests/architecture.test.ts` keeps those boundaries. The editor UI belongs in `src/renderer`. The page OBS loads stays a document served by `src/main`. The React bundle is not sent to OBS.

### The one page

`OverlayServer` (`src/main/server.ts`) listens on `127.0.0.1` only. The port defaults to 4777 (`brand.overlayPort`, `DEFAULT_OVERLAY_PORT`). If that port is taken it tries the next ten. Host and Origin checks are `src/main/loopback-guard.ts`. An `Origin` of `null` is refused. That already rejects a sandboxed iframe, which sends `Origin: null`.

Port **4788** is the bot portal (`brand.portalPort`, `DEFAULT_PORTAL_PORT` in `packages/bot`). OAuth callbacks and the headless HTTP API use it. The overlay never binds it. The editor talks to the desk through the preload bridge, the same way the chat overlay panel does today. It does not open a second listen, and it does not call 4788.

`GET /overlay` is built by `buildCombinedOverlay` (`src/main/redeems/combined-overlay.ts`), registered from `ChatOverlayEngine.start` (`src/main/stages/chat.ts`).

| Request | What is served |
|---|---|
| `GET /overlay` | Chat, alerts, and speech in one page. This is the OBS source. |
| `GET /overlay?layer=chat` | The chat page only. |
| `GET /overlay?layer=alerts` | The alerts page only. |
| `GET /overlay?layer=tts` | The optional speech page. |
| `GET /overlay/chat` | Chat page. `?preset=` selects a saved preset. `vertical` is one of the two defaults. |
| `GET /overlay/alerts` | Alerts page. |
| `GET /overlay/tts` | Optional speech page. Not required when `/overlay` is the source. |

The combined page is the alerts document with two additions. A chat iframe is inserted at the start of `<body>`, sized `1920×1080`, `pointer-events: none`, `allow="autoplay"`. Speech markup from `ttsLayerMarkup` is inserted before `</body>`. Alert audio, speech audio, and Sound Timer audio are elements in that top document. OBS's fader is the fader for the whole source. The in-app sliders set `element.volume` on those elements. That split is the constraint the layout shell has to keep: visuals may move inside widgets, and the audio elements stay in the top document.

The canvas constants are `OVERLAY_WIDTH` 1920 and `OVERLAY_HEIGHT` 1080 (`src/shared/redeems.ts`). The chat page and the alerts page both set `html, body` to that size and a transparent background. README setup is the same size, empty custom CSS, transparency on.

### Sockets

WebSocket paths the server accepts (`OverlayServer.upgrade`):

| Path | Who uses it |
|---|---|
| `/ws`, `/ws/chat` | Desk chat. On open: `hello`, then `snapshot` of recent messages. |
| `/ws/overlay-chat` | Chat overlay. Query `preset`. On open the stage sends `hello` and one `chat-frame`. |
| `/ws/alerts` | Redeem alerts, action alerts, action sounds, Sound Timers. |
| `/ws/tts` | Speech audio, the text card, the font, the speech volume. |
| `/ws/events` | Scrubbed stream events and text alerts. The client cannot send. |

A single combined source opens three sockets: the parent connects to `/ws/alerts` and `/ws/tts`, and the chat iframe connects to `/ws/overlay-chat`. The cap is `MAX_CLIENTS` (40). A text frame over 1,000,000 bytes closes the socket.

`hello` carries `overlayHash`, the first 12 hex chars of the baked page. `overlayShouldReload` reloads the page when the served build differs. Chat, card, and volume updates are further messages on the open socket. They do not change the hash and do not reload the page. Layout updates have to stay on that side of the line. Shipping the new shell will change the baked HTML once, and OBS will reload once. Later edits must not.

Chat frames are per client (`sendTo`). The stage resolves the preset, sends `chat-frame` with `style`, `box` from `chatBoxRect`, and `lines` from `projectChatOverlay`. Lines already drop deleted messages, `deskOnly` messages, hidden users, and commands when the preset says so. A fade lifetime ticks every 250 ms, and only while a connected preset has a lifetime.

`/ws/alerts` messages the page handles: `overlay-audio`, `alert-stop`, `alert-play`, `action-sound`, `overlay-alert`, `overlay-alert-skip`, `overlay-alert-clear`, `sound-timer-stop`, `sound-timer-play`. Redeem media is `/overlay/media/<rewardId>?job=<jobId>`. The id is not a filesystem path. Action clips are `/overlay/action-clip/<id>` and `/overlay/action-sound/<id>`. Sound Timer files are `/overlay/timer-sound/`. `overlayAlertMessage` scrubs title, user, amount, and text, and only accepts a 32-hex clip id.

`/ws/tts` messages: `tts-font`, `tts-card`, `tts-volume`, `tts-show`, `clip-show`. The page answers `tts-done`. Card images and fonts are `/overlay/tts-card` and `/overlay/tts-font`.

`/ws/events` carries `stream-event` and `alert` frames (`src/shared/event-frame.ts`). Public text has URLs, emails, and filesystem paths removed. Today the actions runner publishes a `stream-event` only while actions are enabled (`ActionRunner.offer` returns before `emitFrame` when `actions.json` is missing or `enabled` is false). A missing file still runs no action steps. [Decisions](#decisions) adds one overlay exception: while a layout file is active, the same scrubbed `stream-event` is published even when Actions is off. Action rules, chat posts, and webhooks stay gated on `enabled`.

### No OBS connection today

Nothing in this tree opens obs-websocket. A search for `obs-websocket`, port 4455, and scene events finds no client. The scene switcher below is the first OBS connection. A later feature that needs OBS calls that client. It does not open a second socket to the same OBS.

### What is already positioned

Three features already have a box. None of them is a shared widget model.

**Chat.** `chat-overlay.json` sits next to `settings.json`. `ChatOverlayFile` holds `ttsBaseUrl`, `ttsShortcuts`, and `presets`. A preset has font, colors, lifetime, direction, and a `box`. The box is a preset (`right-column`, `left-column`, `bottom-strip`, `full`, `custom`) plus percent or pixel fields. `chatBoxRect` turns that into pixels on the 1920×1080 page. The default "Main" preset is a right column at 15% width, which is x=1632, y=0, width=288, height=1080. "Vertical" is a left column at 78% width. Older files that only stored `widthPercent` and `alignment` still load through `legacyChatBox`. Saves go through `writePrivateJson`: temp file, fsync off the JavaScript thread, rename, mode `0600` on POSIX. A queued save of the same file is replaced by the newer bytes (`src/shared/durable-write.ts`).

**Alerts.** Each video redeem and each video action stores a `VideoPlacement`. `placementBox` maps it to a 16:9 slot on the same 1920×1080 canvas. `center` at 100% fills the canvas, which is how older mappings still look. The alerts page places the image or video with that box. Audio has no box. The alert queue plays one redeem job at a time.

**Speech card.** Position is `cardX`, `cardY`, and `cardWidth` on `tts.json`, as percents. Defaults are 50, 8, and 70. The page anchors the card with `left` and `translateX(-x%)`. Text-on-image placement (`cardTextX`, `cardTextY`, `cardTextWidth`), the plate, the badge, and the progress bar stay inside the card. With no image and the historical defaults, `layout.legacy` is true and the card is the plain line. `cardShow: false` hides the card and still plays audio.

**Sound Timers.** `sound-timers.json`. No visual. A live timer broadcasts `sound-timer-play` on `/ws/alerts` at the Sound Timers volume. `timerAudio` on `/overlay` and on `/overlay/alerts` plays it. That volume does not change redeem, action, or speech audio. Test plays in the desk and is not sent to the overlay.

**Alert volume.** `overlay-audio.json` holds `alerts` in the range 0–1. A missing file means 1, so older setups stay at full level. The page multiplies each item's own level by that master.

### Config directory

`configDir` (`src/shared/paths.ts`):

| Platform | Directory |
|---|---|
| Linux | `$XDG_CONFIG_HOME/stream-cleric` or `~/.config/stream-cleric` |
| Windows | `%APPDATA%\Stream Cleric` |
| macOS | `~/Library/Application Support/Stream Cleric` |

On Linux, Electron `userData` is a different folder (`~/.config/Stream Cleric`). Config files used by the overlay today live in the config directory: `chat-overlay.json`, `tts.json`, `overlay-audio.json`, `redeems.json`, `sound-timers.json`, `actions.json`. `config-guard.ts` names them when a save would be unsafe. A new layout file belongs in that same directory and needs a label in that switch.

The desk window (`src/main/index.ts`) is `contextIsolation`, `nodeIntegration: false`, `nodeIntegrationInSubFrames: false`, `sandbox: true`, `webSecurity: true`. The preload is the only bridge. `setWindowOpenHandler` denies popups. The overlay document is a loopback page, in OBS or in an iframe. It does not get the preload.

The top bar already has a tab whose id is `overlay` and whose label is "Chat overlay" (`DESK_TABS` in `src/shared/desk-tabs.ts`). `tabs.hidden` stores ids. Renaming the label does not change a saved hide list. Adding a new id would show a new button on every install that has no `tabs` key. The editor reuses the id `overlay`.

## StreamElements, and what to take from it

StreamElements is the reference for the editing experience and for the shape of a custom widget. It is not the reference for hosting, accounts, or trust. Pages were read on 6 December 2026.

### How their editor behaves

The overlay index describes overlays as alerts, labels, goals, and chat composed in the editor and rendered by one browser source per overlay URL ([Overlays](https://docs.streamelements.com/overlays)). Getting started adds widgets from a picker: an AlertBox under Alerts, a Custom Widget under Static/Custom, after choosing a resolution ([Getting Started](https://docs.streamelements.com/overlays/getting-started)).

The support guide describes the layer list. Expanding Layers shows every widget. Double-click renames one. Selecting a layer outlines its box when it is not locked. Drag moves it. Settings for the selected widget sit under the layers dropdown. The same guide tells the reader to hide or delete extra alert boxes so two browser sources do not play the same alert twice. Their product uses one URL per overlay, and a scene in OBS often contains several of those URLs ([Quick-Start Guide](https://support.streamelements.com/hc/en-us/articles/10474662182162-Quick-Start-Guide), updated 27 November 2026).

Documented shortcuts ([Overlay Editor Shortcuts](https://docs.streamelements.com/overlays/overlay-editor-shortcuts)): Delete, Shift+D duplicate, arrows move 1 px, Shift+arrows move 10 px, Esc clears the selection, Ctrl/Cmd+Z undo, Ctrl/Cmd+Y redo, Alt+X reset zoom, Alt+F fit, Shift+G group, Shift+U ungroup.

Patch notes 1.6 (23 January 2024) add snapping an element to the canvas center or border, Shift+drag constrained to one axis, and an event simulator that can run against unsaved changes and can be popped out of the editor ([Patch Notes 1.6](https://blog.streamelements.com/patch-notes-1-6-699e67a030fa)).

`channel.overlay.update` (scope `overlays:read`) fires when widgets are added, removed, or updated, and the payload is the whole overlay. Canvas size is `data.settings.width` and `height` (the example is 1920 and 1080, labeled `"1080p"`). Each widget has `type`, `visible`, `locked`, and `css` with `z-index`, `width`, `height`, `opacity`, `top`, and `left`. The example alert box is `se-widget-alert-box` and lists listeners such as `tip-latest` and `follower-latest`. A text widget carries its string in `text.value`. The example has no rotation field ([Overlay Update](https://docs.streamelements.com/websockets/topics/channel-overlay-update)).

The support guide also says that some label edits are applied by saving and then reloading overlays from the Activity Feed. So a push of the overlay document exists, and a reload is still part of their label workflow. Those two descriptions are both current. This design follows the push, and does not add a reload step for a move or a field edit.

Their OBS instructions match what this app already tells people: browser source at the overlay size, 30 or 60 fps, custom CSS left empty ([Overlays: The Complete Guide](https://support.streamelements.com/hc/en-us/articles/10474479981074-Overlays-The-Complete-Guide-Gallery-OBS-Setup-Widgets-Alerts-Data), updated 18 July 2026).

### How a custom widget is put together

The code editor has four tabs: HTML, CSS, JS, and FIELDS ([Widget Structure](https://docs.streamelements.com/overlays/widget-structure), [Your First Custom Widget](https://docs.streamelements.com/overlays/first-custom-widget)).

FIELDS is a JSON object. Each key is a variable. Documented types: `text`, `checkbox`, `colorpicker`, `number`, `slider`, `dropdown` (`options` is an object of value to label), `image-input`, `video-input`, `sound-input` (`multiple: true` yields an array of URLs), `googleFont`, `button`, `hidden`. An unknown type becomes text. A shared `group` string collapses fields into a section. Reserved names include `widgetName`, `widgetAuthor`, and `widgetDuration`. `{{name}}` and `{name}` are substituted into HTML, CSS, and JS. The docs suggest keeping that substitution out of JS and reading `fieldData` in `onWidgetLoad` instead.

The community catalog stores one folder per widget: `widget.html`, `widget.js`, `widget.css`, `widget.json` ([StreamElements/widgets](https://github.com/StreamElements/widgets)).

### Events and SE_API

Three window events ([Widget Events](https://docs.streamelements.com/overlays/events)):

| Event | When | What is on `detail` |
|---|---|---|
| `onWidgetLoad` | Load or refresh | `fieldData`, `session.data`, `recents` (last 25), `currency`, `channel.username`, `channel.apiToken` |
| `onEventReceived` | A live event | `listener`, `event` |
| `onSessionUpdate` | Session totals change | `session` is the data object itself, not `session.data` |

Documented listeners include `follower-latest`, `subscriber-latest`, `host-latest`, `cheer-latest`, `kicks-latest`, `tip-latest`, `raid-latest`, `message`, `delete-message`, `delete-messages`, `event:skip`, `alertService:toggleSound`, `bot:counter`, `kvstore:update`, and `widget-button`. A `-latest` event carries `name`, `amount`, `message`, and gift flags. A chat `message` carries a platform-shaped `event.data` (Twitch tags and emotes, or a YouTube live-chat resource). `onSessionUpdate` is the recommended input for a goal. The load event and the session event nest `data` differently. The docs warn about that.

`SE_API` ([Custom Widget & SE_API](https://docs.streamelements.com/overlays/custom-widget)): `store.get` / `store.set` (account-wide key-value, overwrite of the whole object, keys cannot be deleted, and `set` emits `kvstore:update` to every custom widget), `counters.get`, `sanitize`, `cheerFilter`, `getOverlayStatus` (`isEditorMode`, `muted`), `setField` (editor only, not saved, reloads by default), `resumeQueue`. `widgetDuration` is the maximum time a widget may hold the alert queue. The same page says the sandbox blocks `document.cookie` and `IndexedDB`. The structure page also says the sandbox blocks `console.*`. The structure page still shows a jQuery CDN script and a Google Fonts stylesheet as the way to add a library. The sandbox and the CDN example are both in the current docs.

`onWidgetLoad` includes `channel.apiToken`. That token is how a widget calls their HTTP API. A third-party tool that uploads overlay JSON describes the account JWT as required and describes the overlay JSON as undocumented and unstable ([se-overlay-uploader](https://github.com/CyBeRoni/se-overlay-uploader)). This design does not read or write that JSON.

### What to borrow

- A canvas at the stream resolution, a widget picker, a layer list, a settings panel for the selection, and keyboard nudging. The shortcut set above is the one to match for move, delete, duplicate, undo, redo, zoom, and clear-selection.
- Snap to the canvas center and edges, and Shift+drag locked to one axis.
- An event simulator in the editor, including against unsaved positions, aimed at the preview.
- A widget as HTML, CSS, JS, and a field schema. Users edit fields. They do not have to edit code to change a color.
- Load, event, and session-style messages, so a widget reacts without polling.
- `visible`, `locked`, and z-order as data, pushed with the layout.
- A small recent-events list handed to a widget when it loads (their `recents` length is 25).
- Import and export of a widget folder and of a whole layout, so a layout made by someone else can be installed from a file.

### What to do differently

- **One URL for the show.** Their manager creates many overlay URLs, and OBS often holds several browser sources. This app keeps one source at `/overlay` and switches layouts inside it when the OBS program scene changes. `?layout=<id>` is an optional pin for a source that must stay on one layout. `?layer=` and the older `/overlay/chat`, `/overlay/alerts`, and `/overlay/tts` URLs stay as they are for sources already added.
- **No account and no token in the widget.** `onWidgetLoad` must not carry an API token, a cookie, a bot key, or a channel secret. Session totals are whatever this app already knows. There is no StreamElements session object to copy.
- **Our event names.** Widgets receive `StreamEvent` kinds (`follow`, `sub`, `resub`, `gift`, `cheer`, `raid`, `redeem`, `superchat`, `supersticker`, `membership`, `gift-membership`, `milestone`, `kicks`, `stream.online`, `stream.offline`, `chat.command`, `tip`). A porting note can sit beside the field docs. The runtime does not accept `follower-latest` as an alias in 1.0. Their chat payload is a raw platform object. Ours is the existing `OverlayLine` projection, which has already dropped unsafe emote URLs.
- **No mustache in JavaScript.** Field values arrive as data on the load message. Substituting `{{name}}` into JS is how a label becomes code. HTML and CSS are not run through that substitution either. The host escapes text when it builds a built-in widget. A custom widget reads `fieldData`.
- **Fields are an array.** Their object map is easy to author and awkward to order. Ours is `{ id, type, label, default, ... }` in display order, with an optional `group`. A short table in the widget author notes maps their type names onto ours (`colorpicker` to `color`, `image-input` to `image`, and so on). The importer does not accept a StreamElements fields object as a package.
- **No remote code and no Google Fonts fetch.** Their structure page loads jQuery and fonts from the network. A package here may not reference an `http:` or `https:` URL from HTML, CSS, or JS. Fonts are the system stack, a `woff2` shipped in the package, or a font file the streamer already set on the speech card. The overlay must work offline, and OBS must not open a font or script connection for a widget.
- **Store is per widget, and keys can be deleted.** Their store is account-wide and permanent. Ours is a small JSON blob for that widget instance, with a delete. One widget cannot read another's keys.
- **Widgets do not hold the alert queue.** `widgetDuration` and `resumeQueue` exist so a custom widget can pause every other alert. Redeem playback stays in `AlertQueue`. A custom widget is an observer. It cannot skip, mute, or delay a redeem.
- **Stricter sandbox.** Their sandbox blocks cookies and IndexedDB and still runs third-party scripts. Ours is an opaque-origin iframe, a CSP with `connect-src 'none'`, and no Node or Electron APIs. Details are in [Sandbox](#sandbox).
- **Rotation is ours.** The published overlay-update example has `top` and `left` and no rotate. The owner asked for rotate, so the transform stores degrees. It is not claimed as a StreamElements feature.
- **Groups wait until after 1.0.** Shift+G is documented there. A group is a nested transform and a nested hit target. 1.0 is a flat list. Grouping is a later data-model change, accepted as out of scope for 1.0.
- **Push, then leave the page up.** Field and position changes are socket messages. The baked `overlayHash` changes when the shell's code changes, not when a widget moves.

## Design

### Adoption

`overlay-layout.json` is absent until the streamer opts in.

While the file is absent, `GET /overlay` is today's combined page. `?preset=` still chooses the chat box. Volume sliders, Test on Sound Timers, and redeem Test keep their current targets. No widget, no layer list, and no package code runs.

The existing `overlay` tab keeps the current preset form until the canvas ships. Phase 3 renames the visible label from "Chat overlay" to "Overlay". The tab id stays `overlay`, so a saved `tabs.hidden` entry is unchanged. The tab adds one action: **Use the layout editor**. The action is a preset picker, defaulting to "Main", and it states that the OBS URL stays `http://127.0.0.1:4777/overlay`. A streamer who uses `/overlay?preset=vertical` picks Vertical there. Confirm writes the file. Cancel writes nothing. `/overlay/chat?preset=` is unchanged either way.

After the file exists, `GET /overlay` with no `layer` (the `both` path) serves the layout shell. These stay on the old builders, before and after adoption:

- `GET /overlay?layer=chat`, `?layer=alerts`, `?layer=tts`
- `GET /overlay/chat`, `/overlay/alerts`, `/overlay/tts`

`?preset=` on the combined URL is ignored once a layout is active. The chat widget stores `presetId`. A streamer who bookmarked `/overlay?preset=vertical` is told, on the adopt screen, to pick the Vertical preset there and then drop the query from OBS. The legacy chat URL still honors `?preset=`.

Deleting the layout file, or choosing **Leave the layout editor** after a confirm that names the consequence, returns `/overlay` to the combined page. Chat preset boxes and the speech-card percents are still in their own files, because the editor writes them through while the layout is active (see [Dual-write](#dual-write)).

### The shell

The shell is a transparent `1920×1080` document, or whatever resolution the active layout stores. It:

1. Opens `/ws/alerts`, `/ws/tts`, `/ws/overlay-chat` (one connection for the chat widget that is actually mounted), and `/ws/layout`.
2. Keeps the alert, speech, and Sound Timer audio elements in the top document.
3. Positions one frame per widget with `transform`.
4. Forwards scrubbed events into custom-widget iframes by `postMessage`. Built-in widgets keep the handlers they have today.

Built-in chat stays the existing chat document, in an iframe the size of the widget, with `?fit=widget`. In that mode `#log` fills the iframe. The canvas box is the widget transform, not a second offset inside the page. Built-in alerts stay the alerts document's visual elements, clipped to the alert widget's box. Built-in speech stays the card markup, clipped to the speech widget's box.

`pointer-events: none` on the live shell. OBS does not click the source. The editor's handles are drawn in the desk, over a preview iframe, and are not part of the OBS page.

### Migration mapping

The adopt action builds one layout named "Main":

| Widget | Transform | Settings | z |
|---|---|---|---|
| Chat | `chatBoxRect` of the chosen preset | `{ presetId }` | 1 |
| Alerts | x=0, y=0, width=canvas width, height=canvas height, rotation=0 | `{}` | 2 |
| Speech | From `cardX`, `cardY`, `cardWidth`. Height is the card's current content height, measured in the preview if the page is open, otherwise a default of 160 px at the default font size. | `{}` (the card still reads `tts.json`) | 3 |

The default Main chat box is the right column described above. The default speech card is centered on the x percent 50, 8% from the top, 70% wide. The alerts widget is locked to the full canvas: x=0, y=0, the layout width and height, rotation 0. The editor does not move, resize, or rotate it, and the normalizer rewrites any other transform back to that rectangle. Placement records stay in `redeems.json` and `actions.json`. They are not copied into the layout. A redeem that plays in the corner keeps those pixels on the 1920×1080 stage, 1:1 with the browser source when the source matches the layout size. Hide is still allowed. Hiding the alerts widget hides the picture and leaves audio running until the item ends, which is the same rule as `cardShow: false` on the speech card.

Sound Timers are not a rectangle. Playback stays on `timerAudio` in the shell whenever the timer fires, including when no Sound Timer widget is on the canvas. The library offers a **Now playing** widget the streamer can add. It shows the timer name. It does not show a filesystem path. Hiding it does not stop the sound.

Nothing in the synthesized layout is locked or hidden. Speech is included even when `cardShow` is false. `cardShow` still hides the card inside the widget, which is the current meaning of that switch.

### Dual-write

Moving or resizing the chat widget writes the widget transform and writes that preset's `box` as `custom` pixels (the `chatBoxRect` round-trip). `/overlay/chat` then shows the same rectangle. Font, color, lifetime, and the other preset fields stay in `chat-overlay.json` and keep using the existing save.

Moving or resizing the speech widget writes `cardX`, `cardY`, and `cardWidth` as percents of the canvas, through the existing TTS save. Text-on-image fields are not derived from the widget rectangle. The settings panel still edits them.

Alert placement is not dual-written. It is already per redeem and per action.

New widgets (label, image, video, event list, goal, timer, now playing) store their settings on the widget instance. They have no older file to keep in step.

### Data model

`overlay-layout.json` version 1:

```json
{
  "version": 1,
  "activeId": "main",
  "layouts": [
    {
      "id": "main",
      "name": "Main",
      "width": 1920,
      "height": 1080,
      "grid": 8,
      "snap": true,
      "guides": true,
      "widgets": [
        {
          "id": "6f1c0b3e-7a0d-4e1a-9c2b-1d5e8a0b7c11",
          "type": "builtin.chat",
          "name": "Chat",
          "z": 1,
          "locked": false,
          "hidden": false,
          "opacity": 1,
          "transform": { "x": 1632, "y": 0, "width": 288, "height": 1080, "rotation": 0 },
          "settings": { "presetId": "default" },
          "packageId": null
        }
      ]
    }
  ]
}
```

`normalizeOverlayLayout` lives in `src/shared`, next to the other normalizers. A missing file returns a distinguished empty value, not a synthetic layout, so the server can tell "not adopted" from "adopted and empty". An adopted file with an empty widget list is a blank canvas and is what the streamer asked for.

Rules the normalizer enforces:

- `version` must be `1`. A higher number refuses to load and the Overlay tab explains that this build does not understand the file. The previous file is left on disk. `/overlay` stays on the legacy page for that session rather than rendering a partial layout.
- `width` and `height` are integers from 360 to 3840. The default is 1920×1080. 360 is the floor so 640×360 and 854×480 load as themselves. A file that is already on disk is still clamped into that range. The editor refuses a custom size outside it instead of saving a clamped one.
- At most 32 layouts, at most 32 widgets in one layout, at most 8 of those with a `packageId`. Thirty-two is the scene-collection cap: a starting-soon, live, break, and ending setup fits in eight, and a collection that also has one layout per game or guest segment routinely passes eight. The socket still sends one layout. Shared widgets, below, keep the file from copying chat into every layout. Eight was too low once each OBS scene can have its own layout. A 33rd layout is refused with the count in the message.
- `id` values are unique. A widget `id` is a UUID. A layout `id` is a slug, the same shape as a chat preset id.
- `type` for a built-in is one of the ids in [Built-in widgets](#built-in-widgets-for-10). Anything else requires `packageId` of an installed package. An unknown `type` is kept in the file and rendered as an empty labeled placeholder. It is not executed.
- `transform` numbers are finite. `x` and `y` may sit partly outside the canvas (a widget can hang off the edge) and are clamped to ±2× the canvas. `width` and `height` are at least 16 and at most 2× the canvas. `rotation` is degrees, clamped to −180…180.
- `opacity` is 0…1. `locked` and `hidden` are booleans.
- `z` is an integer. The shell sorts by `z`, then by array order.
- `settings` is a JSON object, at most 32 KiB after serialization. Unknown keys for a built-in are dropped on save. A package's settings are checked against its field schema: unknown keys dropped, numbers clamped, strings truncated, colors required to be `#rrggbb`.
- `packageId` is null or an installed id. It is never a URL.
- `builtin.alerts` is rewritten to the full canvas, rotation 0, and `locked: true`. A second `builtin.chat`, `builtin.alerts`, or `builtin.speech` in one layout is dropped.
- `scenes` is the map in [The map](#the-map). Unknown layout ids in the map fall back to `defaultLayoutId`. A `password` key anywhere in this file is dropped on save and is never broadcast.
- `sharedWidgets` holds the shared instances. A layout's `sharedIds` may only name those ids.

The file is pretty-printed JSON, written with `writePrivateJson`, so the existing coalesce and fsync behavior applies. `config-guard.ts` gains a label for `overlay-layout.json`.

Installed packages live under `configDir/widgets/<id>/<version>/`. The store for custom widgets is `widget-store.json` in the config directory, keyed by widget instance id. It uses the same private write. It is not a secret file, and it still gets mode `0600` because every config write does.

User media picked for an image, video, or sound field is copied into `configDir/overlay-media/` under a generated id. The layout stores the id. The shell serves it at `/overlay/layout-media/<id>` with the loopback checks and `X-Content-Type-Options: nosniff`. The socket never carries a filesystem path. This matches alert clips.

### Editor

The editor is a view in the existing Overlay tab. It is React in the renderer. It is not shown inside OBS.

```
+----------------------------------------------------------------------------------+
| Overlay   Layout [Main v]   Resolution [1920×1080 v]   [Fit] [100%]              |
|           Scene [Follow OBS v]   When OBS is closed: stay   [Cut v]              |
|           [Preview test v]  [ ] Update the stream while dragging     [Save]      |
+------------------+-----------------------------------------------+---------------+
| Layers           |                                               | Selection     |
| [+ Add widget]   |                                               | Name          |
|                  |              canvas, scaled to fit            | X  Y          |
|  3  Speech       |              handles on the selection         | W  H          |
|  2  Alerts  lock |              guides while dragging            | Rotation      |
|  1  Chat         |                                               | Opacity       |
|                  |                                               |               |
|                  |                                               | (type fields) |
+------------------+-----------------------------------------------+---------------+
| Library:  Chat   Alerts   Speech   Event list   Goal   Label   Image   Video    |
|           Timer   Now playing   (installed packages…)            [Import] [Export] |
+----------------------------------------------------------------------------------+
```

The canvas is the layout's pixel size, scaled with a CSS transform so it fits the center column. Stored coordinates stay in stream pixels. `devicePixelRatio` does not change them. Fit and 100% match Alt+F and Alt+X. A zoom slider covers the range between 25% and 200%.

The preview is an iframe of `http://127.0.0.1:<port>/overlay?editor=1`. `editor=1` is a mark on that socket client. Handles, guides, and the selection rectangle are siblings of the iframe in the desk, mapped through the scale. The iframe does not receive the drag. That keeps hit testing in the accessible layer list and the number fields, and it keeps the OBS page free of editor chrome.

The preview is a second copy of the page, so it must not become a second alert speaker. With `editor=1`, the shell still opens the same sockets and still shows chat, alert pictures, and the speech card. It sets every audio element's volume to 0. **Play sounds in the preview** is off. Turning it on sends `{ "type": "preview-audio", "on": true }` to that client only, and the shell then uses the normal slider levels. OBS is unaffected. A redeem therefore plays once on the stream source, and in the desk only when that checkbox is on.

Dragging updates the desk immediately. The live source updates on pointer-up, on a number-field commit, and on any settings change. **Update the stream while dragging** defaults off. Turning it on sends the transform during the drag, still coalesced by the durable write if a save is in flight, and still one socket message at a time. A drag does not fsync on every move. The save runs on pointer-up either way. The alerts row has no drag handles.

Keyboard, when the canvas or the layer list is focused:

| Input | Action |
|---|---|
| Arrow | Move 1 px |
| Shift+arrow | Move 10 px |
| Shift+drag | Lock to the axis with the larger movement |
| `[` / `]` | Rotate 15° |
| Shift+`[` / Shift+`]` | Rotate 1° |
| Delete / Backspace | Remove the widget, after a confirm for Chat, Alerts, and Speech |
| Ctrl/Cmd+Z, Ctrl/Cmd+Y | Undo, redo. Twenty steps, in memory, cleared when the layout switches |
| Ctrl/Cmd+D | Duplicate. Built-in chat, alerts, and speech refuse a second copy |
| Esc | Clear the selection |
| Ctrl/Cmd+0 | Fit |
| Ctrl/Cmd+1 | 100% |

Undo records layout edits (transform, z, lock, hide, add, delete, field commits). It does not try to undo a redeem that played.

Snap is on by default. The grid is 8 px. While a widget is dragged or resized, its edges and its center snap when they fall within 6 px of the canvas edges, the canvas center, or another unlocked widget's edges or center. A guide line is drawn for that match. Snap and guides are per layout and can be turned off. Locked widgets are snap targets and are not dragged. A locked widget is selected from the layer list, not from the canvas.

The layer list is top-front. The buttons are forward, backward, front, and back. Dragging a row reorders `z`. Double-click renames, with a 40 character limit, the same cap as a chat preset name. Hide and lock are buttons on the row, with text labels as well as icons.

**Add widget** opens the library. Choosing one inserts it at the center, 320×180 unless the type has a better default (chat uses the preset rectangle, alerts fill the canvas, a label is 480×80). If that spot overlaps an existing widget's center, the new one is offset by 24 px, twice, then placed anyway.

The settings panel shows the common transform fields and then the type's fields. Chat fields are the current preset form (font, colors, box is no longer edited there because the canvas owns it, lifetime, hidden users). Speech fields are the current card form minus the x/y/width sliders, which the canvas owns. Alert fields link to Redeems and Actions for per-alert media and placement, and show the alert-volume slider. The panel does not grow a second copy of those files.

**Preview test** sends one synthetic event to the `editor=1` client only. Kinds: chat line, follow, subscription, cheer, raid, tip, redeem. The chat line is a local `OverlayLine` with platform `test`. The others are `StreamEvent` frames with `test: true`, built with the same scrubbers as live frames. Redeem Test on the Redeems tab and Sound Timer Test keep their current behavior. A checkbox **Also show on the stream** is off. On, the same frame is broadcast to the live clients as well.

There is no second preview window in 1.0. Popping the simulator out, which their 1.6 notes describe, can wait.

Resolution choices: 3840×2160, 2560×1440, 1920×1080, 1600×900, 1280×720, 1024×576, 854×480, 640×360, and portrait 2160×3840, 1440×2560, 1080×1920, 720×1280, plus custom within 360–3840. Changing resolution opens a confirm: **Scale widgets** multiplies every transform except the alerts widget by the ratio of the new size to the old, and **Keep pixel positions** leaves the other numbers. The alerts widget is set to the new full canvas either way. A shared widget is written as an override on the open layout, so other layouts keep the shared position. Percent alert placements are computed against the open layout's canvas. A custom pixel placement stays at those pixels. A source that is still 1920×1080 while the layout is 1280×720 will be scaled by OBS, and those placement pixels will no longer match the source 1:1. The confirm and the toolbar say to set the browser source to the layout size.

Switching the active layout broadcasts one layout message. The shell swaps frames. It does not send `alert-play`, `tts-show`, or `sound-timer-play` again. Details are in [What survives a switch](#what-survives-a-switch).

Resolution changes do not resize the alerts widget. It is rewritten to the new canvas size, still full-bleed, so placement pixels stay 1:1 with the new canvas. **Scale widgets** does not scale the alerts widget. It does scale every other widget. **Keep pixel positions** leaves those other numbers, and the alerts widget still snaps to the new full canvas.

### How the editor and the overlay talk

```
Desk renderer  --IPC-->  main process  --writePrivateJson-->  overlay-layout.json
                               |                         obs-websocket.json (password)
                               +-- outbound obs-websocket v5 --> OBS (program scene)
                               +-- broadcast /ws/layout -->  the unpinned /overlay source
                               +-- sendTo pinned client -->  /overlay?layout=<id>
                               +-- sendTo editor client -->  preview iframe
                               |
OBS browser source  --existing sockets-->  /ws/alerts  /ws/tts  /ws/overlay-chat
```

The overlay page never opens a socket to OBS. The password never appears on `/ws/layout`.

`/ws/layout` is added to the upgrade allowlist, beside the sockets already there. On open, and after every committed edit, the server sends:

```json
{ "type": "layout", "layout": { } }
```

`layout` is the normalized active layout. It contains ids, transforms, and settings. It does not contain media bytes, paths, tokens, or package source. A frame that would exceed 256 KiB is refused and the editor shows an error. That is far under the 1,000,000 byte socket cap, and a layout of 32 widgets does not approach it.

The shell applies transforms and visibility from that message. It does not reload. It does not compare `overlayHash` for this message. `hello` on the existing sockets is unchanged.

`editor=1` is stored on the socket client next to `preset`. Test frames use `sendTo`. A preview client that disconnects drops its id. A test is never queued for the next OBS connection.

The renderer learns the listening port the way the Overlay tab already does (`overlayLinks` / the status payload). It does not guess 4777 when the desk bound another port in the +10 range.

Package source is served only to a sandboxed frame, from `GET /overlay/widget/<instanceId>`, `Content-Security-Policy` as in [Sandbox](#sandbox), `Cache-Control: no-store`. The editor's settings panel receives the field schema over IPC, from the manifest the main process already parsed. The renderer never evaluates package JavaScript.

A layout message may include a transition:

```json
{ "type": "layout", "transition": "cut", "layout": { } }
```

`transition` is `cut` or `fade`. `fadeMs` is present only for `fade`, an integer from 50 to 500. The default the editor stores is `cut`.

### Scenes on the one source

Streamers use different overlays for different OBS scenes. Switching stays inside the single browser source at `/overlay`. The desk watches OBS. The page only hears `/ws/layout`.

There is no OBS client to reuse. See [No OBS connection today](#no-obs-connection-today).

#### Connection

OBS Studio 28 and later include obs-websocket 5. The streamer turns the server on under Tools → WebSocket Server Settings and sets a password. This app speaks protocol v5 only ([protocol](https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md), read 6 December 2026). It does not speak the v4 plugin protocol.

Settings, on the desk, not on the overlay page:

| Field | Default | Stored in |
|---|---|---|
| Host | `127.0.0.1` | `obs-websocket.json` |
| Port | `4455` | `obs-websocket.json` |
| Password | empty | `obs-websocket.json` |
| Connect | off | `obs-websocket.json` |

`obs-websocket.json` sits next to `kick-relay.json` and uses `writePrivateJson`, so it is mode `0600` on POSIX and the save is coalesced. `config-guard.ts` labels it as the OBS WebSocket password. Host and port are in that file so the layout file stays free of connection details. The password is never written to `overlay-layout.json`, `settings.json`, a log line, a `/ws/layout` frame, or a widget message.

The password field matches the Kick relay secret: the renderer can ask whether a password is set, and a save with an empty password keeps the previous one. The preload does not return the password to the window after it is saved.

A host other than `127.0.0.1`, `localhost`, or `::1` is refused until the streamer checks **Allow a host that is not this computer**. That check is off. It exists so a typo does not send the password onto the LAN. The desk connects outward. It does not listen for OBS.

The session is the v5 handshake. The server sends `Hello` (op 0). If `authentication` is present, the client answers `Identify` (op 1) with `rpcVersion: 1` and the authentication string from the protocol: base64 of the SHA-256 of `password + salt`, then base64 of the SHA-256 of that string concatenated with `challenge`. `eventSubscriptions` is the General bit (`1 << 0`) plus the Scenes bit (`1 << 2`) from the protocol's `EventSubscription` enum, and nothing else. High-volume meters are not subscribed. After Identify, the client calls `GetStudioModeEnabled`, `GetSceneList`, and `GetCurrentProgramScene`.

Requests and events the client uses:

| Message | Role |
|---|---|
| `CurrentProgramSceneChanged` | `sceneName`, `sceneUuid`. This is the switch. |
| `CurrentPreviewSceneChanged` | Ignored. Studio mode preview is not the show. |
| `StudioModeStateChanged` | `studioModeEnabled`. General subscription. Remember the flag. Still follow program. |
| `SceneListChanged` | Refresh the scene dropdown. The protocol notes that OBS does not yet fire this when scenes are only reordered. |
| `SceneNameChanged` | `sceneUuid`, `oldSceneName`, `sceneName`. Update the stored label for that uuid. |
| `GetSceneList` | Scene names and uuids for the dropdown, plus the current program scene name. |
| `GetCurrentProgramScene` | `currentProgramSceneName`, used on connect and on reconnect. |
| `GetStudioModeEnabled` | Whether preview and program are split. |

The client never sends a scene change. It does not call `SetCurrentProgramScene`.

#### When OBS is not connected

Connect defaults off, so a new install does not dial OBS. While disconnected, the unpinned source stays on the last layout it was showing. On a fresh start, before any successful Identify, that layout is `defaultLayoutId`. Disconnect does not jump back to the default. A live scene that was Just Chatting stays Just Chatting if OBS quits.

Reconnect uses backoff of 1s, 2s, 4s, 8s, 16s, then 30s, and stays at 30s. A successful Identify resets the delay to 1s. The timer stops when Connect is turned off. On Identify the client reads the current program scene and applies the map once. If that layout is already showing, it does not send another layout message.

The editor dropdown shows the last scene list when OBS is down, and the rows stay editable. A row can be added only from a fetched list, so a scene name is not typed by hand.

#### The map

The map lives in `overlay-layout.json`. It is not a secret.

```json
{
  "scenes": {
    "defaultLayoutId": "main",
    "transition": "cut",
    "fadeMs": 200,
    "map": [
      { "sceneUuid": "b6c1e2a0-0000-4000-8000-000000000001", "sceneName": "Live", "layoutId": "live" }
    ]
  }
}
```

Match `sceneUuid` first. If OBS duplicated a scene and the uuid is new, fall back to an exact `sceneName` match. If neither matches, use `defaultLayoutId`. `sceneName` is the label from the last `GetSceneList` or `SceneNameChanged`. The editor's row is a dropdown of fetched scenes next to a dropdown of layouts, plus the default layout for unmapped scenes, plus the transition.

`transition` is `cut` or `fade`. `fadeMs` defaults to 200 and is clamped to 50–500. Cut is the default. Fade is a short opacity ramp on widgets that are entering or leaving. A widget that is in both layouts at the same transform does not fade. The playing alert picture and the playing speech card are left out of the ramp so a fade does not dip them.

#### What survives a switch

The shell owns the audio elements for alerts, speech, Sound Timers, and `play-sound`. A layout swap does not destroy those elements and does not send `alert-play`, `tts-show`, or `sound-timer-play` again.

| In flight | What the page does |
|---|---|
| Redeem or action alert | The picture stays up, in the full-canvas alerts box, until the item ends on its own. Audio keeps playing. If the incoming layout has hidden the alerts widget, the picture hides and the audio still finishes. |
| Speech line | Audio continues. If the incoming layout has a speech widget, the card moves to that widget's transform without restarting the line. If it has none, the card hides and the audio still finishes. |
| Sound Timer | Keeps playing. It is not tied to a layout. The now-playing label updates if the incoming layout has one. |
| Chat | The iframe is moved or shown. A new `chat-frame` paints the current lines. It does not replay alert audio. |
| Custom widget | A shared instance that stays on screen is not reloaded. One that leaves is hidden. One that enters gets `widget-load`. `recents` on that load are for display. The host does not send a second live `stream-event` for events that already happened. |

#### Pinning a source

`GET /overlay?layout=<id>` pins that browser source to one layout. Scene changes do not move it. An unknown id gets the default layout and the page does not follow later scene changes either. The query is how someone skips the OBS connection, or how a scene keeps its own source on purpose.

Audio-producing widgets play from one source only.

- The unpinned page, `/overlay` with no `layout` query, is the audio owner. It plays alert audio, speech, Sound Timers, and `play-sound`.
- A pinned page shows the pictures, including an alert video frame and the speech card, with those audio elements at volume 0. Same mechanism as `editor=1`.
- `editor=1` never becomes the audio owner.
- If no unpinned client is connected, the oldest pinned client becomes the owner so a pinned-only setup is not silent. When an unpinned client connects, it takes audio and every pinned client goes back to volume 0. The handoff does not restart the current item.

The editor states this next to the URL: add one source at `/overlay` for sound. A `?layout=` source is a picture of that layout and stays quiet while the main source is open. Two unpinned sources are still two owners. The page copy says to keep a single `/overlay` source. The server cannot see which OBS scene a browser source sits in, so it cannot mute a second unpinned source by scene.

#### Shared widgets

Chat style already lives in `chat-overlay.json`, speech in `tts.json`, and alert placement on each redeem. Those settings are already one set for the whole install. What a second layout would otherwise repeat is the rectangle and the membership.

1.0 includes shared instances, narrowly:

- `sharedWidgets` on the file holds instances that more than one layout can include. A layout lists `sharedIds` plus its own `widgets` for things that exist only there.
- Chat, alerts, and speech created at adopt are shared. A new layout's **Copy from** action includes those ids. The streamer does not rebuild the chat box.
- Each layout may store a transform override for a shared widget. No override means the shared transform. Moving a widget edits the layout that is open. **Use this position on every layout** clears the overrides and writes the shared transform. That is the way a chat box is placed once.
- Alerts have no override. Every layout's alerts widget is the full canvas.
- Labels, images, and other local widgets stay in `widgets` for that layout. A "BRB" label does not appear on the live layout unless it is shared on purpose.
- One chat, one alerts, and one speech per layout still holds. A layout cannot list two chat ids.

Duplicate layout copies `sharedIds`, copies overrides, and copies local widgets as new ids with the same settings. Shared chat is the same instance, so a font change is made once.

### Built-in widgets for 1.0

Built-ins are trusted host code. They are not loaded from a package and not placed in the opaque iframe.

| Type | Role | Settings live in | Events |
|---|---|---|---|
| `builtin.chat` | The current chat overlay | `chat-overlay.json` preset named by `presetId` | `/ws/overlay-chat`, as today |
| `builtin.alerts` | Redeem video and image, action alert visuals, action captions | Placement stays on the redeem or the action. Volume stays in `overlay-audio.json` | `/ws/alerts`, as today |
| `builtin.speech` | The speech card | `tts.json` | `/ws/tts`, as today |
| `builtin.event-list` | A column of recent follows, subs, raids, cheers, tips, and the other `StreamEvent` kinds the streamer checks | The widget `settings` | `/ws/events` |
| `builtin.goal` | A label, a current value, and a target | The widget `settings` | `/ws/events` for the kinds it counts |
| `builtin.label` | Text | The widget `settings` | None |
| `builtin.image` | One image | Media id in `settings` | None |
| `builtin.video` | One video | Media id in `settings` | None |
| `builtin.timer` | Countdown or count-up | The widget `settings` | None, except the stream-uptime mode |
| `builtin.now-playing` | Name of the Sound Timer that is playing | Optional `timerId` | `sound-timer-play` / `sound-timer-stop` |

One chat, one alerts widget, and one speech widget per layout. That is a hard rule. The library disables Add when that layout already has one, and the normalizer drops a second copy of those three types. A second alerts widget would play the same audio twice. Event list, goal, label, image, video, timer, and now playing can be added more than once, up to the 32-widget cap. The now-playing widget is in 1.0. Sound Timer audio does not depend on it.

**Event list.** Filter is a set of `StreamEventKind`. The shell keeps the last 25 scrubbed events in memory and sends them when the page connects. They are not written to disk. Row text uses the same scrubbed fields the actions log is allowed to show. `deskOnly` still keeps follows out of the chat overlay. The event list shows them because, while a layout is active, the desk publishes the scrubbed `stream-event` even when Actions is off. The list renders text. It does not set `innerHTML` from event text.

**Goal.** `kind` is `follow`, `sub`, `cheer`, `tip`, or `custom`. `target` is a positive integer the streamer sets. `current` starts at 0. A matching event increments `current`. Cheer and tip add the numeric amount when the scrubbed amount parses as a non-negative number, otherwise they add 1. The streamer can set `current` by hand. **Reset** sets `current` to 0. `resetOnStreamStart` defaults off. When it is on, a `stream.online` frame sets `current` to 0. `stream.offline` does not reset it. The value is part of `settings`, so it survives a restart. This is not a copy of their session dashboard. There is no top-donator board in 1.0.

**Label.** `text` (default `"Label"`, max 200 characters), `color` (`#ffffff`), `size` (12–160, default 48), `align` (`left`, `center`, `right`), `fontFamily` (default the chat overlay's `DEFAULT_FONT`). The text is set as text content.

**Image.** `fit` is `contain` or `cover`. No default picture. An empty image widget draws a dashed outline in the editor preview and draws nothing on the live source.

**Video.** `loop` defaults on. `muted` defaults on. `volume` is 0–1 and applies only when unmuted. The element lives in the widget for the picture and its audio element is the shell's, so the OBS fader still covers it. It does not use the alert-volume master. A hidden widget pauses.

**Timer.** Modes: `countdown` (a duration the streamer sets, then start/pause/reset in the panel), `countup`, and `uptime`. Uptime listens for `stream.online` and `stream.offline`. Those frames are published whenever a layout is active, including when Actions is off. The timer counts from the last `stream.online` and shows `0:00` after `stream.offline`. Opening the app in the middle of a stream leaves it at `0:00` until the next `stream.online`. Countdown and count-up do not need that feed. The panel is the control. There is no chat command for the timer in 1.0.

**Now playing.** Shows the timer's name while `sound-timer-play` is current for that id, or for any timer when `timerId` is empty. Empty string when nothing is playing. Playback does not consult this widget.

Chat, alerts, and speech keep the audio rules in `docs/tts.md` and `docs/architecture.md`. The alert master, the speech slider, and the Sound Timers slider stay three separate controls.

### Packages

Two formats. Both are zip files. A directory of the same shape can be imported as well.

**Widget package**, file extension `.sc-widget`.

```
manifest.json
widget.html
widget.css
widget.js
assets/...
```

`manifest.json`:

```json
{
  "format": "stream-cleric.widget",
  "formatVersion": 1,
  "id": "example.goal-bar",
  "name": "Goal bar",
  "version": "1.2.0",
  "minApp": "1.0.0",
  "api": 1,
  "license": "MIT",
  "author": "",
  "attribution": "",
  "homepage": "",
  "entry": { "html": "widget.html", "css": "widget.css", "js": "widget.js" },
  "fields": [],
  "permissions": [],
  "assets": ["assets/bar.png"]
}
```

- `formatVersion` must be `1`. Any other value is refused with the number left visible.
- `id` matches `^[a-z0-9][a-z0-9.-]{0,62}[a-z0-9]$`, contains a dot, and does not start with `builtin`.
- `version` and `minApp` are `MAJOR.MINOR.PATCH` with no pre-release tag in 1.0. `minApp` higher than this build is refused.
- `api` must be `1`.
- `license` is an SPDX identifier or an empty string. Empty is stored as empty and shown as "No license declared". The confirm step requires an acknowledgement in that case. The app's license is not applied to the package.
- `author`, `attribution`, `name` are plain text, 80 characters. `homepage` is `https` or empty.
- `permissions` is a subset of `events`, `chat`, `store`, `audio`. Any other token refuses the import.
- `fields` is the array described below, at most 40 fields.
- `assets` lists every file under `assets/`. A file not listed, or a listed file missing, refuses the import.

**Layout package**, file extension `.sc-layout`.

```
manifest.json
packages/<id>/<version>/...
media/...
```

The manifest's `format` is `stream-cleric.layout`. It carries `formatVersion`, `name`, `license`, `author`, `attribution`, `width`, `height`, and `widgets`. Each widget is the instance object from the layout file. Built-ins set `packageId` to null. Custom widgets point at a package inside `packages/`. `media/` holds the image, video, and sound bytes for those instances, by the same generated ids. The export rewrites ids if a collision with the local media folder would occur, and rewrites the settings to match.

A layout export does not include `chat-overlay.json`, `tts.json`, `redeems.json`, or `actions.json`. Those are this installation's. On import, a chat widget keeps `presetId` when that preset exists and otherwise uses `default`. A speech widget uses this installation's `tts.json`. The imported transform still places the widget. The note on the confirm screen says so.

### Field schema

```json
{
  "id": "barColor",
  "type": "color",
  "label": "Bar",
  "group": "Colors",
  "default": "#ffffff"
}
```

| Type | Value | Extra keys |
|---|---|---|
| `text` | String, max 200 | `maxLength` |
| `textarea` | String, max 2000 | `maxLength` |
| `number` | Finite number | `min`, `max`, `step` |
| `slider` | Finite number | `min`, `max`, `step` |
| `checkbox` | Boolean | |
| `dropdown` | One of the option ids | `options`: array of `{ "id", "label" }` |
| `color` | `#rrggbb` | |
| `image` | Media id or empty | |
| `sound` | Media id or empty | |
| `video` | Media id or empty | |
| `button` | No stored value | Click sends `widget-button` to that instance |

`hidden` is not a type. Defaults live in the field, and the manifest already has the widget's name. There is no `googleFont` type.

#### Porting note

1.0 does not import a StreamElements fields object or an overlay JSON. A widget author rewrites four things:

| Theirs | Ours |
|---|---|
| `colorpicker` | `color` |
| `image-input`, `sound-input`, `video-input` | `image`, `sound`, `video`. One file each. No `multiple` array of remote URLs. |
| `googleFont` | A `woff2` in the package, or the system font stack. |
| `{{name}}` in JS | `fieldData.name` on `widget-load`. |
| `follower-latest`, `subscriber-latest`, `cheer-latest`, `tip-latest`, `raid-latest` | `stream-event` kinds `follow`, `sub`, `cheer`, `tip`, `raid`. |
| `onWidgetLoad` `channel.apiToken` | Absent. There is no account token. |
| `SE_API.store` | `store-set` / `store-get` for this instance only. |
| `SE_API.resumeQueue`, `widgetDuration` | Absent. A widget cannot hold the alert queue. |

The note ships with the widget author docs in phase 9. It is not a converter.

The settings panel renders these controls. The package's JS receives the current values as `fieldData` on `widget-load` and `widget-settings`. Keys are the field ids.

### Widget API

The host posts messages to the iframe. The iframe posts back to `parent`. Every message is `{ v: 1, ... }`. The host ignores a message whose `source` is not that iframe, or whose `v` is not `1`.

Host to widget:

| `type` | Payload | Permission |
|---|---|---|
| `widget-load` | `fieldData`, `widget: { id, name }`, `canvas: { width, height }`, `editor: boolean`, `recents` (up to 25 scrubbed events, only with `events`) | Always |
| `widget-settings` | The new `fieldData` | Always |
| `stream-event` | One public `StreamEvent` | `events` |
| `chat` | One `OverlayLine`, or `{ removed: id }` / `{ clearUser }` | `chat` |
| `store` | `{ key, value }` after a write, including the initial dump on load | `store` |
| `visibility` | `{ hidden }` | Always |

`widget-load` has no token, no `apiToken`, no email, no path, and no contents of `settings.json`. `editor: true` means the preview iframe. The shell drops `play-sound` while that preview is muted.

Widget to host:

| `type` | Meaning | Permission |
|---|---|---|
| `ready` | The widget has installed its listeners. The host then sends `widget-load`. | Always |
| `store-set` | `{ key, value }`. `value` null deletes the key. | `store` |
| `store-get` | `{ key }`. The host answers with `store`. | `store` |
| `play-sound` | `{ asset }` where `asset` is a listed package asset of an audio type, or a sound field's media id. | `audio` |
| `log` | `{ level, message }`. Message capped at 200 characters. Shown in the editor's widget log. Not written to the overlay page. | Always |

`play-sound` plays on a shell audio element. Opacity does not change the level. The element uses a `volume` field when the schema has one, and otherwise plays at 1. The OBS source fader still applies. The alert-volume master does not. An `editor=1` page plays it only when **Play sounds in the preview** is on.

Store limits: 32 keys per instance, 64 KiB of JSON total, key length 32, values are JSON (no functions, no `undefined`). A write past the cap is rejected and the host sends `store` with `{ error: "full" }`.

The host does not implement `sanitize`, `cheerFilter`, `counters`, `setField`, or `resumeQueue`. Chat lines are already filtered by the preset for the built-in chat widget. A custom widget with the `chat` permission receives the same projected lines the built-in receives for the default preset's hidden-user and command rules, so a package cannot ask for a broader chat feed than the overlay already shows. That coupling is deliberate. A widget that needs a different filter is a built-in change, not a permission.

### Sandbox

Custom widget documents are served into an iframe:

```html
<iframe sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
```

`allow-scripts` is the only token. In particular the iframe does not get `allow-same-origin`, so its origin is opaque. It also does not get `allow-top-navigation`, `allow-popups`, `allow-forms`, `allow-modals`, `allow-downloads`, or `allow-pointer-lock`. `src` is the loopback widget URL. The existing Origin check rejects `null`, so a request or a WebSocket from that iframe to the overlay server is already a 403. CSP is still set, so the widget does not depend on the browser attaching Origin.

Response headers on `GET /overlay/widget/<instanceId>`:

```
Content-Security-Policy:
  default-src 'none';
  script-src 'unsafe-inline';
  style-src 'unsafe-inline';
  img-src data: blob:;
  media-src data: blob:;
  font-src data: blob:;
  connect-src 'none';
  frame-src 'none';
  object-src 'none';
  base-uri 'none';
  form-action 'none'
X-Content-Type-Options: nosniff
Cache-Control: no-store
Referrer-Policy: no-referrer
```

`script-src 'unsafe-inline'` is there because the widget's own script is inlined into the document the host builds. The host builds that document from `widget.html`, `widget.css`, and `widget.js`. It does not pass the files through a template. External script, stylesheet, iframe, object, embed, and `meta http-equiv` tags are removed before the document is served. A `url(` in CSS that is not `data:` or `blob:` is removed. The import scan rejects the package if the source contains `http:` or `https:` after comments are stripped, rather than serving a package and hoping the stripper caught every case. The stripper still runs, in case a later edit path bypasses import.

The widget never receives a `http://127.0.0.1` URL. Images and sounds are handed over as blob URLs in `fieldData` and in the load message's asset map. `connect-src 'none'` blocks `fetch`, XHR, `WebSocket`, and `EventSource`.

The desk window already sets `nodeIntegrationInSubFrames: false` and `sandbox: true`. OBS's browser source is a separate page and has no preload. Package code cannot call `require`, `process`, or `window.streamCleric`. The preload global is on the desk window only.

Built-in widgets do not use this iframe. They need the existing sockets and the audio elements. Putting them in the opaque frame would cut them off from both, which is the point of the opaque frame.

### Import, export, and the later registry

Import accepts a file, or an `https` URL the streamer pastes.

URL rules: `https` only, one redirect and only to `https`, 15 second timeout, response capped at the package size limit, `Content-Type` ignored in favor of the zip bytes. The download is stored in a temp file and then run through the same checker as a local file. The URL is not saved on the widget. Credentials in the URL refuse the import.

The checker:

1. Opens the zip as a stream and stops past the unpacked cap.
2. Rejects a path that is absolute, contains `..`, contains a backslash, or is a symlink entry.
3. Rejects a file whose extension is not in the allowlist: `json`, `html`, `css`, `js`, `png`, `jpg`, `jpeg`, `webp`, `gif`, `webm`, `mp4`, `mp3`, `ogg`, `wav`, `woff2`.
4. SVG is not in the list. SVG can carry script.
5. Enforces the size limits below.
6. Parses the manifest and validates it.
7. Does not execute the JavaScript.

The confirm screen lists the name, version, author, license, attribution, homepage, permissions, and every file. Accept copies the tree under `configDir/widgets/<id>/<version>/`. A second version can sit beside the first. Instances record the version they were built with. Switching an instance to a newer installed version is a button on that widget, not an automatic replacement.

Export of one widget writes an `.sc-widget` zip: the package, plus `instance.json` with that instance's `settings` and a copy of its media bytes. Export of a layout writes an `.sc-layout` zip, as above. Both go through the desk's save dialog. Neither is uploaded.

Registry hooks, present as types in `src/shared` and a single implementation that reads a local file. No storefront UI, no account, no payment.

```ts
interface RegistryEntry {
  id: string;
  version: string;
  url: string;
  sha256: string;
  license: string;
  attribution: string;
  author: string;
  minApp: string;
  api: 1;
}

interface WidgetRegistry {
  id: string;
  list(): Promise<RegistryEntry[]>;
  fetch(entry: RegistryEntry): Promise<Uint8Array>;
}
```

`registries.json` in the config directory is a list of `{ id, indexUrl }`. It starts empty. `indexUrl` is `https` and returns a JSON array of `RegistryEntry`. `fetch` downloads `entry.url`, checks the sha256, and hands the bytes to the importer. The confirm screen always runs. Nothing installs because a registry listed it.

Update check compares the installed version with the entry of the same id. It does not download until the streamer asks. A failed check is a message in the library. It does not change the installed files.

Attribution is shown in the library row and in the settings panel for that widget: name, author, license, attribution text.

These hooks are what a future website would call. The website is not part of this work. The app does not ship with a populated registry.

### Limits

| Item | Limit |
|---|---|
| Widget zip, compressed | 8 MiB |
| Widget zip, unpacked | 16 MiB |
| Layout zip, compressed | 32 MiB |
| Layout zip, unpacked | 64 MiB |
| Files in a widget package | 40 |
| Files in a layout package | 200 |
| One image | 4 MiB |
| One video | 12 MiB |
| One audio file | 5 MiB |
| One font file | 2 MiB |
| Field uploads use the same per-file caps | |
| Widgets in one layout | 32 |
| Custom-code widgets in one layout | 8 |
| Layouts in the file | 32 |
| Widget settings JSON | 32 KiB |
| Store per instance | 32 keys, 64 KiB |
| Layout socket message | 256 KiB |
| Simultaneous decorative videos | 2, plus the one redeem/action video the queue already plays |

A file over the cap fails the import or the field picker with the size in the message. The overlay does not truncate media and play it.

### Performance in the OBS browser source

The source is one page at the layout resolution, transparent, with custom CSS left empty in OBS. That matches the current README and the StreamElements OBS guide.

Positions are `translate3d` plus `rotate`. During a live drag the shell sets `will-change: transform` on the moving widget and clears it on pointer-up. The other widgets are not given `will-change`. The editor's own preview can repaint every move. The OBS page, with live drag off, gets one message per commit.

Hidden widgets are `display: none` and are not ticked. A hidden video is paused. A hidden custom iframe is not created until the widget is shown, then kept if it is hidden again, so hide/show does not reload third-party script in a loop. A layout that starts with a hidden custom widget does not load it in OBS.

The chat fade interval already stops when nobody is connected. The shell's chat socket is connected only when the active layout contains a visible chat widget.

Decorative video is capped at two playing elements so a layout cannot open a pile of decoders next to the alert video. A third video widget stays on its first frame until one of the others is hidden or removed.

Custom widgets do not open sockets. The shell is the only client for `/ws/layout`, plus the existing three. A preview adds one more `/ws/layout` client. That stays well under `MAX_CLIENTS`.

The page is not the React app. It does not load the renderer bundle, a font from the network, or a package's remote script.

`backgroundThrottling` is false on the desk window. OBS has its own switch to shut a browser source down when the scene is hidden. The shell handles that the way the current pages do: on the next socket open it receives `hello`, the layout, the chat frame, and the recent-event list. Events that occurred while the source was shut down are gone, except the 25 kept in the desk's memory and sent on load.

Audio stays in the top document so one OBS fader and the three in-app sliders keep their current meaning. A custom `play-sound` uses another element in that same document.

### Accessibility

The stream page is a graphic. The editor is the interface people operate.

The layer list is a listbox. Each row's accessible name is the widget name plus its state (locked, hidden). The canvas is `role="application"` with a name of "Overlay canvas", and it is reachable from the keyboard. The number fields are the non-pointer way to set x, y, width, height, and rotation. Dragging is not required.

Focus rings use the desk's existing focus style. The stream page does not draw a focus ring. Handles in the editor are at least 24 px on screen, independent of zoom, so a zoomed-out canvas does not shrink the hit target below that.

Locked rows are selectable and are not `aria-disabled`, because the streamer has to be able to unlock them. The canvas ignores pointer events for a locked widget. The unlock button is in the row.

Hide, lock, and the dangerous delete are buttons with visible text, not icon-only controls.

The editor respects `prefers-reduced-motion`: snap and selection do not animate. Overlay motion stays under the speech card's existing motion switch and under each widget's own CSS. The editor does not force `prefers-reduced-motion` into the OBS page, because that page is the show.

Color contrast is a requirement for the editor chrome, which uses the desk theme. It is not a requirement for a label the streamer paints on the stream. The settings panel does not reject a low-contrast color.

The test-event control names the kind it will send and whether the stream will also see it.

### Cross-platform

The editor is the same renderer on Linux, Windows, and macOS. Layout coordinates are stream pixels. Paths differ only in `configDir`, which already differs by platform. Import and export use the desk's file dialogs. No path is pasted into the overlay page.

Windows and macOS treat directory names that differ only by case as the same directory. Package ids are already lower case. Versions are digits and dots. The widgets directory does not use the package's display name as a folder.

A font file the streamer sets on the speech card is still read from the path in `tts.json`, through the existing `/overlay/tts-font` check (`fontFileAllowed`). Package fonts are `woff2` bytes inside the package, served as `data:` or `blob:` into the sandboxed frame. The host does not install fonts on the operating system.

HiDPI scales the editor's preview. OBS is given a browser source whose width and height are the layout's width and height. The README keeps that instruction. A 1080×1920 layout is a 1080×1920 browser source, still the one URL.

The +10 port scan stays. The editor reads the bound port. Loopback stays `127.0.0.1`. Binding a public interface is out of scope, as it is for the rest of the overlay server.

The headless bot on 4788 is unchanged. A layout file next to a bot-only config directory is ignored, because the bot never reads it.

## Test plan

Tests are vitest, beside the overlay tests that already exist (`tests/combined-overlay.test.ts`, `tests/overlay-pages.test.ts`, `tests/overlay-handshake.test.ts`, `tests/chat-overlay.test.ts`). A missing layout file is the fixture for the current assertions. Those assertions stay byte-compatible for the legacy page.

**Normalizer.** Missing file, empty object, version 2, duplicate ids, rotation wrap, huge settings, unknown built-in type kept as data, package id without an install marked placeholder, widget cap, the 33rd layout, a second chat in one layout, an alerts transform that is not the full canvas rewritten to the full canvas, a password key stripped if someone hand-writes it into `overlay-layout.json`.

**Legacy route.** No file: `GET /overlay` matches the current combined document, including the chat iframe and the speech markup. `?layer=` and the three older paths match too. With a file: `GET /overlay` is the shell, and `?layer=chat` is still the old chat page.

**Migration.** Adopting with the default preset yields the 1632×288 right column, a full-canvas alert widget, and a speech widget whose x percent and width match `cardX` and `cardWidth`. A legacy chat file with only `widthPercent` and `alignment` still produces a box through `legacyChatBox`. `cardShow: false` still hides the card after adoption.

**Dual-write.** Moving the chat widget updates `chat-overlay.json` `box` and the layout transform, and `GET /overlay/chat` places `#log` on that rectangle. Moving the speech widget updates `cardX`, `cardY`, and `cardWidth`. A failed disk write leaves both the in-memory layout and the overlay unsaved, using the same rollback shape `ChatOverlayEngine` uses when `writePrivateJson` rejects.

**Live update.** A layout message moves a frame without changing `overlayHash` and without a navigation. A hash change on the alerts page still reloads, via the existing `overlayShouldReload` cases.

**Sockets.** `/ws/layout` is accepted and a stranger path is still rejected. An `editor=1` test frame is delivered to that client and not to another `/ws/layout` client. The events socket still ignores client text.

**Preview isolation.** Sound Timer Test is still absent from `/ws/alerts`. The editor's test with the stream checkbox off is absent from the OBS client's messages.

**Audio.** The alert master, the speech volume, and the Sound Timers volume still multiply only their own elements. A layout with no now-playing widget still plays a timer. Hiding the alert widget stops the visual and stops that widget's audio elements. Sound Timer audio keeps playing. An `editor=1` document starts with those elements at volume 0. `preview-audio` with `on: true` restores the slider levels on that client only.

**Sandbox.** A package whose JS contains `https:` is refused at import. A served document's CSP is the policy above. A fixture iframe with `sandbox="allow-scripts"` that fetches `/api/chat/recent` receives 403 because Origin is `null` (the loopback guard already says this; the test binds a tiny server or calls `isAllowedOverlayOrigin("null", port)` and also performs the request). The served HTML has no `script src`. Package code is not evaluated in the vitest process.

**Import.** Path traversal (`../`, absolute, backslash), a symlink entry, an extra extension, an SVG, a zip over the cap, a bad sha256 from a registry fetch, `formatVersion: 2`, a permission token of `network`, a `minApp` above this version, and a URL with a username. Each refuses and leaves `configDir/widgets` unchanged.

**Store.** The 33rd key and the 64 KiB cap fail. `null` deletes a key. Widget A does not receive widget B's `store` message.

**Editor behavior, where a DOM test is enough.** Nudge by 1 and by 10, Shift-axis lock as a pure function, snap within 6 px, no snap at 7 px, z reorder, locked widget not in the drag result, scale-on-resolution math, keep-pixels math. Full pointer-drag in a browser is not required for the pure functions. The adopt control and the test-event checkbox are covered by the renderer test style the desk already uses, if one exists for the Overlay tab. If the tab has no component test today, the phase that adds the canvas adds one for the keyboard nudge and the confirm copy.

**Architecture.** `packages/bot` still does not import the layout module if that module pulls in Electron. The shared normalizer, the manifest types, and the registry interface stay in `src/shared` with no Node imports that the renderer would reach. The check in `tests/architecture.test.ts` is expected to pass unchanged. If a new shared file needs `fs`, it stays in `src/main`.

**Events while Actions is off.** With a layout file present and `actions.json` missing or disabled, a follow still produces a scrubbed `stream-event` on `/ws/events` and produces no chat post and no webhook. With no layout file, that follow produces no `stream-event`, matching today.

**Scene map.** A pure function: uuid hit, name fallback, default layout, already-showing layout returns no message. Fade clamps. Cut omits `fadeMs`. The password fixture is absent from the layout JSON and from the layout socket payload.

**Switch.** A fake in-flight alert and a fake in-flight speech line are still the same media element after a layout message. The test asserts no second `alert-play` and no second `tts-show`. A Sound Timer clip is not stopped by the switch.

**Pin.** Two clients, one with `?layout=` and one without. Only the unpinned client gets a non-zero alert volume. Closing the unpinned client moves ownership to the older pinned client without a new `alert-play`. `editor=1` stays at volume 0 throughout.

**OBS client.** A fixture server speaks Hello and Identify. A wrong password does not get written into the layout file. Backoff delays are 1, 2, 4, 8, 16, 30. `CurrentPreviewSceneChanged` does not change `activeId`. `CurrentProgramSceneChanged` does. A non-loopback host is rejected until the allow flag is set. The client subscribes to General and Scenes only.

**Manual OBS pass, once a phase has a shell.** One browser source at `/overlay`, transparency on, custom CSS empty, size equal to the layout. Move a widget, confirm the source moves without Refresh. Play a redeem, a speech line, and a Sound Timer, and confirm the three sliders still isolate. With the scene map on, change the program scene and confirm the layout changes without Refresh, including during a speech line, which keeps playing. In studio mode, change only the preview and confirm the layout stays. Pull the OBS socket and confirm the layout stays on the last scene. Repeat on Linux and on one of Windows or macOS. The editor's fit and the 1080×1920 resolution are part of that pass.

## Phased build

Each phase is one reviewable pull request, after this document is accepted. Sizes are the amount of code a reviewer has to hold, not a schedule. The legacy page's tests stay green in every phase. No phase merges with the adopt path writing a layout file by itself.

| Phase | What it ships | Size | Notes |
|---|---|---|---|
| 1 | `normalizeOverlayLayout`, the file reader, `config-guard` labels for the layout file and `obs-websocket.json`, tests. No route change. A missing layout file stays missing. The normalizer knows shared widgets, the scene map, the 32-layout cap, and the locked alerts rectangle. | Small. One shared module and tests. | Review the normalizer before any HTML changes. |
| 2 | Shell on `GET /overlay` when the file exists. `/ws/layout`. Adopt action that writes the three built-in widgets as shared instances. Dual-write of the chat box and the speech percents. Legacy URLs untouched. Publish scrubbed `stream-event` frames while a layout is active, even when Actions is off. Action steps stay off. | Medium. `combined-overlay.ts`, the chat and alerts pages gain a fit/clip mode, a small split in `ActionRunner.offer`. | The risky phase. Diff should show the old builder still used when the file is absent, and the old "no frame" path when no layout file exists. |
| 3 | Editor canvas: preview iframe, select, drag, resize, number fields, layer list, save on pointer-up. Keyboard nudge and undo. The tab label becomes "Overlay". | Medium-large. New renderer view, same tab id. | No new widget types yet. The three migrated widgets are the only ones on the canvas. Alerts has no resize handles. |
| 4 | Rotation, snap, guides, z-order buttons, lock, hide, duplicate. | Medium. Mostly editor math plus shell `transform` and `display`. | Snap is a pure function with tests before it is wired to the pointer. |
| 5 | OBS scene switch. obs-websocket v5 client, password file, scene map in the editor, cut and fade, `?layout=` pinning, audio owner, shared-widget overrides. | Medium-large. A new desk client plus shell transition. No new listen port. | Depends on phase 2's shell and phase 3's layout menu. Review the password path separately from the fade. |
| 6 | Library and the new built-ins: label, image, video, event list, goal, timer, now playing. Settings panels. Media id serving. Goal reset button and `resetOnStreamStart`. Uptime from `stream.online` / `stream.offline`. | Medium-large. Split only if the diff mixes the media server with the event list. Prefer one PR if the widgets share one settings renderer. | The event feed from phase 2 is what these widgets read. |
| 7 | Preview test events, `editor=1` routing, the stream checkbox defaulting off. | Small. `sendTo` and a handful of fixture frames. | Asserts a second socket client stays quiet, and that `editor=1` is never the audio owner. |
| 8a | Package checker, import confirm, export zips. No execution. | Medium. Zip handling and the manifest validator. | A package can be installed and still not run. |
| 8b | Sandboxed frame, CSP, `postMessage` API, store file, `play-sound`. | Medium-large. The security-sensitive PR. | Depends on 8a. Review the CSP and the Origin story on their own. |
| 9 | `WidgetRegistry`, empty `registries.json`, sha256 check, update-available line, attribution in the panel. | Small. | No catalog UI and no default URL. No package signatures. |
| 10 | README and `docs/tts.md` describe the editor, the one-source rule, the pin URL, and the porting note. Accessibility pass on the new view. | Small. | Docs land with the behavior they describe, not before phase 2. |

Phase 8 is split so a reviewer can look at a rejected zip without also reviewing the iframe bridge. Phases 3 and 4 stay separate so rotation and snap are not buried under the first canvas. Phase 5 is its own PR so the OBS password and the scene map are not buried under the widget library.

## Decisions

Accepted 6 December 2026. These replace every open question from the drafts.

| # | Decision |
|---|---|
| 1 | While a layout file is active, publish scrubbed `stream-event` frames even when Actions is off. Event list, goals, and uptime work. Action steps still run only when Actions is enabled. With no layout file, publish nothing, as today. |
| 2 | The adopt screen's preset picker is enough for `/overlay?preset=vertical`. Legacy `/overlay/chat?preset=` URLs are unchanged. |
| 3 | Up to 32 saved layouts, one active, switched from OBS program scenes. Eight was too small for a scene collection. The cap is justified in the normalizer rules. |
| 4 | The alerts widget is locked to the full canvas. Placement pixels stay 1:1 with the layout. It does not scale when resized, because it cannot be resized. |
| 5 | One chat, one alerts widget, and one speech widget per layout. The normalizer enforces it. |
| 6 | No network permission in 1.0. Package code cannot `fetch`. |
| 7 | No StreamElements importer. The porting note is the whole of that work. |
| 8 | Groups are after 1.0. |
| 9 | Goals reset from a button. `resetOnStreamStart` is optional and uses `stream.online`. |
| 10 | Uptime uses `stream.online` and `stream.offline`, which decision 1 publishes whenever a layout is active. |
| 11 | A sha256 check plus the confirm screen is enough until a store exists. No package signatures in 1.0. |
| 12 | A package may declare any SPDX license, or none. Packages are not required to be AGPL. The app stays AGPL-3.0-only. |
| 13 | **Update the stream while dragging** defaults off. |
| 14 | The now-playing widget is in the 1.0 library. Sound Timer audio still plays with no widget. |
| 15 | Phase 3 renames the tab label to "Overlay". The id stays `overlay`. |
| 16 | Moving a shared widget changes only the layout that is open. **Use this position on every layout** is a separate action: it clears the other layouts' overrides and writes the shared transform. A move does not reposition that widget on every layout. |
| 17 | The unpinned `/overlay` source owns alert, speech, Sound Timer, and play-sound audio. If no unpinned source is connected, the oldest pinned `?layout=` source takes audio. When the unpinned source connects, it takes audio back and pinned sources return to volume 0, without replaying the current item. `editor=1` never owns audio. |

## Sources

StreamElements, read 6 December 2026:

- [Overlays](https://docs.streamelements.com/overlays). One browser source per overlay URL. The index says it was last updated 2 December 2026.
- [Getting Started with Overlays](https://docs.streamelements.com/overlays/getting-started). Resolution, the add-widget picker, AlertBox, Custom Widget.
- [Overlay Editor Shortcuts](https://docs.streamelements.com/overlays/overlay-editor-shortcuts). Move, duplicate, undo, group.
- [Widget Structure & Custom Fields](https://docs.streamelements.com/overlays/widget-structure). HTML, CSS, JS, field types, `{{name}}`, CDN script example.
- [Your First Custom Widget](https://docs.streamelements.com/overlays/first-custom-widget). `onWidgetLoad` and a follower event.
- [Widget Events](https://docs.streamelements.com/overlays/events). `onWidgetLoad`, `onEventReceived`, `onSessionUpdate`, listener names, `apiToken` on the load event.
- [Custom Widget & SE_API](https://docs.streamelements.com/overlays/custom-widget). Store, counters, queue, sandbox limits.
- [Overlay Update](https://docs.streamelements.com/websockets/topics/channel-overlay-update). `channel.overlay.update` payload: canvas size, `visible`, `locked`, CSS `top` / `left` / `z-index`.
- [Quick-Start Guide](https://support.streamelements.com/hc/en-us/articles/10474662182162-Quick-Start-Guide), updated 27 November 2026. Layers, lock, drag, settings, duplicate alert audio.
- [Overlays: The Complete Guide](https://support.streamelements.com/hc/en-us/articles/10474479981074-Overlays-The-Complete-Guide-Gallery-OBS-Setup-Widgets-Alerts-Data), updated 18 July 2026. OBS browser source size, fps, empty custom CSS.
- [Patch Notes 1.6](https://blog.streamelements.com/patch-notes-1-6-699e67a030fa), 23 January 2024. Snap to center and border, axis-locked drag, event simulator.
- [StreamElements/widgets](https://github.com/StreamElements/widgets). `widget.html`, `widget.js`, `widget.css`, `widget.json`.

The overlay JSON consumed by [se-overlay-uploader](https://github.com/CyBeRoni/se-overlay-uploader) is that tool's description of an undocumented account API. This design does not implement it.

OBS, read 6 December 2026:

- [obs-websocket protocol](https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md). `Hello` / `Identify`, the authentication string, `CurrentProgramSceneChanged` (`sceneName`, `sceneUuid`), `CurrentPreviewSceneChanged`, `StudioModeStateChanged` (`studioModeEnabled`, General subscription), `GetSceneList`, `GetCurrentProgramScene`, `SceneListChanged`, `SceneNameChanged`. `SceneListChanged` does not yet fire for a reorder.
- [Remote Control Guide](https://obsproject.com/kb/remote-control-guide), 18 April 2023. WebSocket is built into OBS Studio 28 and later. Tools → obs-websocket Settings. A password is recommended.
- [OBS Studio and obs-websocket Join Forces](https://obsproject.com/blog/obs-studio-and-obs-websocket-join-forces), 3 August 2022. Protocol v5 ships with OBS Studio 28. The usual server port, and the port this app defaults to, is 4455.

Stream Cleric, this tree:

- `src/main/server.ts`, `src/main/loopback-guard.ts`, `src/main/redeems/combined-overlay.ts`, `src/main/redeems/overlay-page.ts`, `src/main/chat/page.ts`, `src/main/stages/chat.ts`
- `src/shared/overlay-address.ts`, `src/shared/chat-overlay.ts`, `src/shared/redeems.ts`, `src/shared/overlay-audio.ts`, `src/shared/event-frame.ts`, `src/shared/stream-event.ts`, `src/shared/durable-write.ts`, `src/shared/paths.ts`, `src/shared/desk-tabs.ts`, `src/shared/brand.ts`
- `src/main/index.ts` window preferences
- `docs/architecture.md`, `docs/tts.md`, `docs/design/step-7-actions-and-alerts.md`, `README.md`
