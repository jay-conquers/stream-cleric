# Widget packages

A widget package is a zip the streamer inspects before it is installed. The confirm screen always runs. Nothing is installed because a list on the internet named it. After install, the package runs in a sandbox on the overlay. It cannot reach the network, other widgets, or files on this computer.

The app does not ship a registry, a catalog, or a default registry URL. `registries.json` in the config directory is a list of `{ "id", "indexUrl" }`. A missing file means the list is empty. `indexUrl` is `https` and returns a JSON array of entries. Each entry has `id`, `version`, `url`, `sha256`, `license`, `author`, `attribution`, `minApp`, and `"api": 1`.

Checking for updates compares the installed version with the entry of the same id. That check does not download the zip. A failed check is a message in the library and does not change the installed files. When the streamer reviews an update, the app downloads `url`, checks `sha256`, and opens the same confirm screen as a file import. A sha256 that does not match is refused, and `widgets` is left unchanged. There are no package signatures and no account.

The library row and the settings panel show the package name, author, license, and attribution text.

## Where a package runs

The Overlay tab's layout editor is where a streamer places the widget. The OBS browser source stays `http://127.0.0.1:4777/overlay`. That one source plays chat, alerts, speech, Sound Timers, and a package's sound. A `?layout=` URL, such as `?layout=main`, pins one saved layout. It does not follow an OBS program-scene change, and it stays quiet while the unpinned source is open.

Chat, alerts, and speech are built in, along with Event list, Goal, Label, Image, Video, Timer, and Now playing. Those are not packages. **Preview test** can send a follow, subscription, cheer, raid, tip, or the other preview kinds. **Also show on the stream** stays off, so the test stays in the editor.

Import and export use the confirm screen. Nothing installs because a registry listed it. The app ships no registry and no default URL.

Live OBS testing is still pending. This note matches the app. It has not been checked against a live OBS window.

## Porting note

This is not a converter. This app does not import a StreamElements fields object or an overlay JSON. The names in the left column are not accepted as aliases. A widget author rewrites the pieces in this table. The package then runs in the sandbox described above. It still cannot reach the network, and there is still no account token.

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
