# Widget packages

A widget package is a zip the streamer inspects before it is installed. The confirm screen always runs. Nothing is installed because a list on the internet named it. After install, the package runs in a sandbox on the overlay. It cannot reach the network, other widgets, or files on this computer.

The app does not ship a registry, a catalog, or a default registry URL. `registries.json` in the config directory is a list of `{ "id", "indexUrl" }`. A missing file means the list is empty. `indexUrl` is `https` and returns a JSON array of entries. Each entry has `id`, `version`, `url`, `sha256`, `license`, `author`, `attribution`, `minApp`, and `"api": 1`.

Checking for updates compares the installed version with the entry of the same id. That check does not download the zip. A failed check is a message in the library and does not change the installed files. When the streamer reviews an update, the app downloads `url`, checks `sha256`, and opens the same confirm screen as a file import. A sha256 that does not match is refused, and `widgets` is left unchanged. There are no package signatures and no account.

The library row and the settings panel show the package name, author, license, and attribution text.

## Where a package runs

The Overlay page, under On stream, holds the layout editor, which is where a streamer places the widget. The OBS browser source stays `http://127.0.0.1:4777/overlay`. That one source plays chat, alerts, speech, background sounds, and a package's sound. A `?layout=` URL, such as `?layout=main`, pins one saved layout. It does not follow an OBS program-scene change, and it stays quiet while the unpinned source is open.

Chat, alerts, and speech are built in, along with Event list, Goal, Label, Image, Video, Timer, Now playing, and Poll. Those are not packages. The Poll widget draws the live poll from the Polls tab. A new one starts in the bottom-left corner. The graph style is chosen on the Poll widget. **Preview test** can send a follow, subscription, cheer, raid, tip, or the other preview kinds. **Also show on the stream** stays off, so the test stays in the editor.

Import and export use the confirm screen. Nothing installs because a registry listed it. The app ships no registry and no default URL.

Live OBS testing is still pending. This note matches the app. It has not been checked against a live OBS window.

## Porting note

This is not a converter. This app does not import a StreamElements fields object or an overlay JSON. The names in the left column are not accepted as aliases. A widget author rewrites the pieces in this table. The package then runs in the sandbox described above. It still cannot reach the network, and there is still no account token.

| Theirs | Ours |
|---|---|
| `colorpicker` | `color` |
| `image-input`, `sound-input`, `video-input` | `image`, `sound`, `video`. One file each. No `multiple` array of remote URLs. |
| `googleFont` | A `fonts` name for a family the streamer already installed, a `woff2` kept inside the package, or the system font. There is no CSS font field and no request to a font host. |
| `{{name}}` in JS | `fieldData.name` on `widget-load`. |
| `follower-latest`, `subscriber-latest`, `cheer-latest`, `tip-latest`, `raid-latest` | `stream-event` kinds `follow`, `sub`, `cheer`, `tip`, `raid`. |
| `onWidgetLoad` `channel.apiToken` | Absent. There is no account token. |
| `SE_API.store` | `store-set` / `store-get` for this instance only. |
| `SE_API.resumeQueue`, `widgetDuration` | Absent. A widget cannot hold the alert queue. |

## Live values

A label's text and a goal's label store a template. The overlay replaces each placeholder when it draws. The layout file keeps the braces. Chat text is left as typed.

```
{twitch.game|Offline}
```

`{` starts a placeholder and `}` ends it. `\{` and `\}` are the brace characters. The first `|` splits the key and the fallback. No `|` means the fallback is empty. The fallback is at most 80 characters and cannot contain `{`, `}`, or a newline. An unknown key, a missing value, or a value that cannot be shown uses the fallback. A second `|`, a nested `{`, or a fallback that is too long leaves the original `{…}` in the text. A label template is still at most 200 characters. A goal label is still at most 80. `{soundtimers.track|Idle}` shows `Idle` only before Sound Timers has reported. After that, an empty track means nothing is playing, and `Idle` is not used.

**Insert value** writes `{key|}` into the label or the goal label and puts the cursor after the pipe. **Primary platform** is saved on the layout as `primaryPlatform`: `twitch`, `youtube`, or `kick`. A new layout uses `twitch`. `{title}`, `{game}`, `{viewers}`, and `{uptime}` come from the one platform that is live. When two or more are live, they come from `primaryPlatform`. When that platform is offline and two others are live, those four are absent. `{live}` is `true` when any connected platform has said it is live, and `false` when every connected platform has said it is not. YouTube never fills `{game}`. `youtube.game` and `kick.followers` stay absent. Viewers, uptime, and the live flag for a platform drop out after three minutes without a successful read. Title and category stay until a later read replaces them. Logging out clears that platform's keys. A known zero is the string `0`.

The keys a built-in template can name:

| Key | What it shows |
|---|---|
| `twitch.live`, `youtube.live`, `kick.live` | `true` or `false` once that connection has answered |
| `twitch.title`, `twitch.game`, `kick.title`, `kick.game` | Title or category, including while offline |
| `youtube.title` | Broadcast title while that broadcast is live |
| `twitch.viewers`, `twitch.uptime`, `youtube.viewers`, `youtube.uptime`, `kick.viewers`, `kick.uptime` | Present while that platform is live |
| `twitch.followers` | Follower total |
| `twitch.latestFollower`, `twitch.latestSub`, `twitch.latestCheer`, `twitch.latestCheerAmount`, `twitch.topCheerer`, `twitch.topCheerAmount`, `twitch.latestRaid`, `twitch.latestRaidViewers` | The latest name or amount from this session |
| `twitch.subs` | Subscriber total, after the streamer allows it |
| `youtube.subscribers` | Subscriber total from the existing YouTube login, when that read succeeds |
| `youtube.members` | Member total, after the streamer allows it |
| `youtube.latestMember`, `youtube.latestSuperChat`, `youtube.latestSuperChatAmount` | The latest name or amount from live chat |
| `kick.latestSub` | Latest Kick sub name, when a Kick sub is already an event |
| `obs.scene`, `obs.streaming`, `obs.recording` | Program scene name, and `true` or `false` for the outputs |
| `soundtimers.track` | Timer name, or empty when nothing is playing |
| `latestTip`, `latestTipAmount` | Latest tip name and amount |
| `live`, `title`, `game`, `viewers`, `uptime` | The combined values above |
| `youtube.game`, `kick.followers` | Always absent |

## Optional counts

`twitch.subs` and `youtube.members` need a scope the ordinary login does not request. Settings → Accounts & connections shows **Show subscriber count** and **Show member count**. Both start off. **Allow** is the only control that starts the extra login. The Twitch line is "Twitch will ask to see your subscriber list. Chat keeps working if you say no." The YouTube line is "YouTube will ask to see your members. Chat keeps working if you say no." Closing or denying that prompt leaves the saved token in place. A replacement token is kept only when it still contains every scope the saved token had. Each count is read at most once an hour, one page, and only the total is kept. Turning the switch off stops the read and clears the number.

A package that lists `live:twitch.subs` or `live:youtube.members` does not open Allow. The confirm screen adds its own sentence: "Reads the subscriber count" or "Reads the member count. The count stays unknown until you allow it in Settings." The widget receives the key only after the streamer has allowed it and a read has succeeded.

## What a package may read

`permissions` may contain `events`, `chat`, `store`, `audio`, and `live:` plus one key from the table. Any other token refuses the import. The confirm screen does not show the raw `live:` token. It shows one sentence for the ordinary keys, such as "Reads the Twitch category and whether Twitch is live." The two count sentences stay on their own lines. `events` stays on the line it already had. A package that wants the event log asks for `events`. A package that wants the current category asks for `live:twitch.game`.

```json
"permissions": ["events", "live:twitch.game", "live:twitch.live"]
```

When the widget sends `ready`, the host posts `widget-load`, then a separate message:

```json
{ "v": 1, "type": "live", "data": { "twitch.game": "Example category", "twitch.live": "true" } }
```

The same message is posted again when a granted value changes. Keys the package did not list are omitted. Absent values are omitted, not sent as `null`. An empty `data` object is a later update whose granted keys are gone, such as after logout. There is no `live-get`. Built-in widgets do not receive this message. The widget document still has `connect-src 'none'`. The message has no token, no user id, and no file path. `primaryPlatform` is not a field in `data`.

## Fonts

A streamer uploads a `.ttf`, `.otf`, `.woff`, or `.woff2` file, up to 2 MiB, into a library of 32 fonts. The picker lists **System font** first. System font is the default. **Smooth edges** starts on. **Export layout** shows **Include fonts**, unchecked, with the sentence "Include this font file. Only check this if you have the right to give the file to other people. Stream Cleric does not check the license." Unchecked, the layout zip records the family and omits the file. Checked, it includes `fonts/<id>.<ext>` and the sha256. A missing family still imports. The editor says "Missing font: Example Face. Using the system font." and those widgets use the system font. A byte that does not match the recorded sha256 refuses the import.

A package names installed families. It does not install a font, and it does not write `fonts/` or `fonts.json`.

```json
"fonts": ["Example Face"]
```

The list has at most 8 names. Each name is plain text, 1 to 80 characters, and a name may appear once. The confirm screen says "Uses the installed font Example Face." A name that is not installed still imports. The host log says "Example Face is unavailable." and the widget's own CSS fallback applies. An installed family is painted inside the sandbox as an `@font-face` for that family name. The widget document and the widget messages do not contain `/overlay/font/`. A `woff2` under `assets/` stays inside the package. An `.sc-widget` export does not take fonts from the shared library. The app ships no font files.
