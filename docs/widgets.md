# Widget packages

A widget package is a zip the streamer inspects before it is installed. The confirm screen always runs. Nothing is installed because a list on the internet named it. After install, the package runs in a sandbox on the overlay. It cannot reach the network, other widgets, or files on this computer.

The app does not ship a registry, a catalog, or a default registry URL. `registries.json` in the config directory is a list of `{ "id", "indexUrl" }`. A missing file means the list is empty. `indexUrl` is `https` and returns a JSON array of entries. Each entry has `id`, `version`, `url`, `sha256`, `license`, `author`, `attribution`, `minApp`, and `"api": 1`.

Checking for updates compares the installed version with the entry of the same id. That check does not download the zip. A failed check is a message in the library and does not change the installed files. When the streamer reviews an update, the app downloads `url`, checks `sha256`, and opens the same confirm screen as a file import. A sha256 that does not match is refused, and `widgets` is left unchanged. There are no package signatures and no account.

The library row and the settings panel show the package name, author, license, and attribution text.

## Porting note

This is not a converter. This app does not import a StreamElements fields object or an overlay JSON. A widget author rewrites four things:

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
