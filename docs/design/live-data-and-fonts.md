# Live stream data and user fonts

Status: accepted. The decisions at the end are the ones to build.

This document does not change the app. It was read against Stream Cleric 0.18.0 on 7 December 2026, at main `6f018dc` (`6f018dcb79f7d6cbd93328943757b6002f402496`). The app stays AGPL-3.0-only. Defaults stay generic. No channel name, portrait, or font ships with the app.

The owner wants to rebuild a bottom bar he currently runs in StreamElements. The bar is a row of slim labels, about 28 pixels tall, sitting on the bottom edge of the canvas. One of them is a "now playing" chip whose text is the Twitch category. StreamElements fills that chip by asking `decapi.me` for the category on a five-minute timer. That site is the motivation for this work. Stream Cleric will not call it.

Two gaps in the app today make that bar impossible:

- The built-in now-playing widget shows the Sound Timers clip name. It does not show the Twitch category. A third-party widget cannot go and fetch the category, because the widget sandbox has no network.
- A label's font is a free-text CSS family. There is no way to upload a font, and an exported layout cannot carry one.

The app already holds the connections. Twitch, YouTube, Kick, OBS, and Sound Timers are logged in or connected on the desk. This design has the desk publish a small set of text values, and has widgets read those values. The widget never sees a token, and it never opens a socket of its own.

## Goal

A label can say `{twitch.game|Offline}` and show the current Twitch category, or the word Offline when the desk does not know it. The same mechanism covers the other values a bottom bar, a goal, or a third-party widget usually wants. The desk fills them from connections it already has. Two counts need a scope the login does not ask for today. Those scopes are optional. A streamer who never uses the counts is never sent through login again.

A streamer can install a TTF, OTF, WOFF, or WOFF2 file and pick it on every text widget. A layout export includes the font bytes only after the streamer says the font may be redistributed. That box starts unchecked. The app does not judge the license. The owner's own fonts are not defaults and are not bundled.

## Current architecture

The overlay page is `GET /overlay` on `127.0.0.1:4777`, built in `src/main/redeems/combined-overlay.ts`. Custom widgets are served into an iframe whose sandbox is `allow-scripts` only, with `connect-src 'none'`. That rule is in `docs/design/overlay-layout-editor.md` and in `src/shared/widget-sandbox.ts`. A package that contains `http:` or `https:` after comments are stripped is refused. This design does not add a network permission. Decision 6 of the overlay document still holds: package code cannot `fetch`.

`builtin.label` stores `text` (max 200), `color`, `size` (12–160, default 48), `align`, and `fontFamily`. `fontFamily` is a string of up to 200 characters. Empty becomes `DEFAULT_FONT` from `src/shared/chat-overlay.ts`: `Noto Sans, Liberation Sans, DejaVu Sans, sans-serif`. The chat preset, the goal label, and the speech card each have their own font string. The speech card is the only one with a real file: `cardFontPath` in `tts.json`, served at `GET /overlay/tts-font`. The route allows `.ttf`, `.otf`, `.woff`, and `.woff2`. The path stays in `tts.json`. It is not a font the other widgets can pick.

A widget's rectangle already allows a height of 16 pixels (`src/shared/overlay-layout.ts`). A 28-pixel chip is a short label placed on the bottom edge. This design does not add a chip type.

`builtin.now-playing` stores an optional Sound Timers id and shows that timer's name while it is playing. The name is never a file path (`src/main/sound-timers/engine.ts`). Playback does not consult the widget. That widget stays a song label. The category chip is a label with a placeholder, not a second mode on now-playing.

### What the desk already knows

Twitch login asks for the scopes in `src/shared/scopes.ts`. The ones that matter here are already on that list: `channel:manage:broadcast` (editing the title, not reading it), `moderator:read:followers`, `bits:read`, and `user:read:chat`. `channel:read:subscriptions` is not requested. A saved token from before a scope was added does not gain it on refresh. The next login asks.

`Helix.getStreamInfo` (`src/main/twitch/helix.ts`) calls Get Channel Information and Get Streams. The desk polls that pair every 60 seconds while Twitch is logged in (`armPoll` in `src/main/stream-info-service.ts`, called through `armStreamPoll`). The result is `StreamInfo`: title, game id, game name, tags, language, live, viewer count, and `startedAt`. Viewer count and `startedAt` are null when Get Streams has no row. The channel's title and category are still returned when the channel is offline. The desk does not subscribe to `channel.update`.

Notices (`src/main/twitch/notices.ts`) already subscribe, when the scope is present, to:

| Subscription | Scope already requested | What it carries |
|---|---|---|
| `channel.follow` v2 | `moderator:read:followers` | A new follower |
| `channel.cheer` v1 | `bits:read` | A cheer and its bits |
| `channel.chat.notification` v1 | `user:read:chat` | Subs, resubs, gift subs, raids |
| `stream.online` / `stream.offline` | none | Live and offline |

`channel.subscribe` is a different subscription. Twitch's EventSub reference (read 7 December 2026) requires `channel:read:subscriptions` for it. We do not subscribe, and this design does not start. Latest sub, gift, and raid names already arrive on `channel.chat.notification`. A subscriber *count* is the thing we do not have.

`channel.update` v2 needs no scope. The payload includes `title`, `category_id`, and `category_name`. Twitch's managing-subscriptions page says a subscription that names a user who has already authorized the app costs nothing. The existing user token qualifies. `channel.raid` v1 also needs no scope. Raids already arrive as chat notifications, so this design does not add a raid subscription.

YouTube login is `https://www.googleapis.com/auth/youtube.force-ssl` (`src/shared/platform/youtube-oauth.ts`). `liveBroadcasts.list` returns the broadcast title and lifecycle. There is no game field. `snippet.categoryId` is YouTube's video category, not a game, and `src/shared/platform/youtube-broadcast.ts` already says so. Concurrent viewers are a separate `videos.list` of `liveStreamingDetails` (1 quota unit). The quota meter in `src/shared/platform/youtube-quota.ts` treats the daily budget as 10,000 units and already slows or stops chat polling when the budget is low. Membership *events* are parsed from live chat (`eventFromYoutubeNotice`). A member count is not.

Kick login includes `channel:read` (`src/shared/kick/oauth.ts`). The connection re-reads the channel every 60 seconds. The parsed channel has title, category name, category id, live, viewer count, and start time (`src/shared/kick/api.ts`). It does not parse a follower count. This design does not add a Kick call to go looking for one.

OBS is connected from the desk (`src/main/obs/client.ts`). The client already follows the program scene (`GetCurrentProgramScene`, `CurrentProgramSceneChanged`) and the stream and recording outputs. It never sends `SetCurrentProgramScene`. A disconnected socket has no current scene. The overlay design's older line "no OBS connection today" was written before this client existed. It is not the current tree.

Tips, cheers, follows, subs, raids, super chats, and memberships already become `StreamEvent` values (`src/shared/stream-event.ts`). The public copy is `streamEventFrame` in `src/shared/event-frame.ts`. That copy runs the text through `scrubPublicText`, which strips URLs, email addresses, and filesystem paths, then drops control characters. The public event still carries `actor.id`, because that is the existing `events` contract. This design does not put that id into the new snapshot, and it does not change the existing event frame.

### What a widget is allowed to hear

`permissions` on a package is a subset of `events`, `chat`, `store`, and `audio` (`src/shared/widget-package.ts`). Any other token refuses the import. The confirm screen lists the tokens. `widget-load` carries no token, no email, and no path. `font-src` on the widget document is `data:` and `blob:` only. A package may contain a `woff2` up to `PACKAGE_FONT_BYTES` (2 MiB). That file is an asset of the package, not a font the rest of the app can pick.

Layout export is an `.sc-layout` zip: manifest, `packages/`, and `media/`. It does not contain `chat-overlay.json`, `tts.json`, or a font library. Media bytes are copied by generated id. There is no license question, because today the export does not carry a font someone else might own.

Config lives in the directory from `src/shared/paths.ts`: `$XDG_CONFIG_HOME/stream-cleric` or `~/.config/stream-cleric` on Linux, `%APPDATA%\Stream Cleric` on Windows, `~/Library/Application Support/Stream Cleric` on macOS. Durable JSON is written with mode `0600`.

## Design

### The snapshot

The desk keeps one in-memory snapshot. It is not a file. It is not written into `overlay-layouts.json`. A restart rebuilds it from the connections. Widgets receive a copy of the fields they are allowed to see. They do not receive the object the desk mutates.

Each value is a string or absent. Absent means unknown. The number 0 is a known zero and is the string `"0"`. Live flags are `"true"` or `"false"` when the connection has answered, and absent when it has not. Text is passed through `scrubPublicText` with the same limits as the public event fields (names 40, titles and categories 80, longer notes 200). A value that scrubs to empty is absent.

The snapshot has no access token, no refresh token, no client secret, no broadcaster user id, no viewer user id, no login used as an id, and no file path. "Latest follower" is the display name only.

### Inventory

"New scope" means a scope that is not in `REQUIRED_SCOPES`, `YOUTUBE_OAUTH_SCOPE`, or `KICK_SCOPES` today. The every-login list stays as it is. The two optional scopes below are requested only after the streamer clicks Allow. A token refresh does not add a scope the login never asked for.

| Key | What it is | Where it comes from | Scope | New scope | How it updates |
|---|---|---|---|---|---|
| `twitch.live` | Channel is live | Get Streams row present | none beyond the user token | no | 60s poll, plus `stream.online` / `stream.offline` |
| `twitch.title` | Channel title | Get Channel Information, then `channel.update` | none | no | Event when subscribed, and the 60s poll |
| `twitch.game` | Category name | Same. Twitch calls it a category. The chip treats that as the game. | none | no | Same as the title |
| `twitch.viewers` | Viewer count | Get Streams `viewer_count` | none | no | 60s poll. Absent when not live. |
| `twitch.uptime` | Time since `started_at` | Get Streams | none | no | Recomputed each minute while live. Absent when not live. |
| `twitch.followers` | Follower total | Get Channel Followers `total` | `moderator:read:followers` | no | The same 60s Twitch poll, one extra call. A follow event may refresh it once, debounced. |
| `twitch.latestFollower` | Display name | `channel.follow` | `moderator:read:followers` | no | The event. Empty until the first follow this session. |
| `twitch.latestSub` | Display name of the latest sub, resub, or gift | `channel.chat.notification` | `user:read:chat` | no | The event |
| `twitch.subs` | Subscriber count, the response `total` only | Get Broadcaster Subscriptions, `first=1`, no `user_id` | `channel:read:subscriptions` | **yes, optional** | At most once an hour, and only after the streamer allows it. See Optional counts. |
| `twitch.latestCheer` | Display name | `channel.cheer`, or the IRC bits tag until that subscription is up | `bits:read` | no | The event |
| `twitch.latestCheerAmount` | Scrubbed amount, such as `100 bits` | The same event | `bits:read` | no | The event |
| `twitch.topCheerer` | Display name of the largest cheer this stream | The cheers already received | `bits:read` | no | Recomputed from those events. Cleared on `stream.online`. |
| `twitch.topCheerAmount` | That cheer's scrubbed amount | The same | `bits:read` | no | The same |
| `twitch.latestRaid` | Raider display name | `channel.chat.notification` | `user:read:chat` | no | The event |
| `twitch.latestRaidViewers` | Viewer count on that raid | The notice's viewer count | `user:read:chat` | no | The event |
| `youtube.live` | A broadcast is live | `liveBroadcasts.list` status | `youtube.force-ssl` | no | The desk's existing broadcast read. Not a new timer. |
| `youtube.title` | Broadcast title | Broadcast snippet | `youtube.force-ssl` | no | The same read |
| `youtube.game` | Does not exist | YouTube has no game field | — | — | Always absent. `categoryId` is not a substitute. |
| `youtube.viewers` | Concurrent viewers | `videos.list` `liveStreamingDetails` | `youtube.force-ssl` | no | At most once a minute, and only while live. Skipped when the quota meter is low, backing off, or exhausted. |
| `youtube.uptime` | Time since the broadcast's actual start, when that read included it | The broadcast the desk already fetched | `youtube.force-ssl` | no | Same cadence as the viewers read. Absent when not live. |
| `youtube.subscribers` | Subscriber count | `channels.list` `part=statistics` `mine=true` (1 unit) | the existing `youtube.force-ssl` token, if Google accepts it | no | At most once an hour. A 403 leaves the value absent. No scope is added to make it succeed. |
| `youtube.members` | Member count, `pageInfo.totalResults` only | `members.list`, one page, `maxResults=1` | `youtube.channel-memberships.creator` | **yes, optional** | At most once an hour, and only after the streamer allows it. Often unavailable. See Optional counts. |
| `youtube.latestMember` | Display name | Live chat membership notice | the existing chat read | no | The event |
| `youtube.latestSuperChat` | Display name | Live chat super chat notice | the existing chat read | no | The event |
| `youtube.latestSuperChatAmount` | Scrubbed amount | The same notice | the existing chat read | no | The event |
| `kick.live` | `stream.is_live` | `GET /channels` on the 60s identity refresh | `channel:read` | no | That refresh |
| `kick.title` | `stream_title` | The same | `channel:read` | no | The same |
| `kick.game` | Category name | The same. Kick's name for this is category. | `channel:read` | no | The same |
| `kick.viewers` | `viewer_count` | The same | `channel:read` | no | Absent when not live |
| `kick.uptime` | Time since `start_time` | The same | `channel:read` | no | Absent when not live |
| `kick.followers` | Not parsed from the payload we already store | — | — | — | Absent. No new request is added to find it. |
| `kick.latestSub` | Display name, when a Kick sub event is already a `StreamEvent` | The existing Kick event parser | `events:subscribe` | no | The event |
| `obs.scene` | Program scene name | `GetCurrentProgramScene` and `CurrentProgramSceneChanged` | the OBS password the desk already has | no | The event. No poll. |
| `obs.streaming` | Output is streaming, including reconnecting | The status the updater work already defined | the same | no | `StreamStateChanged` |
| `obs.recording` | Output is recording, including reconnecting | The same | the same | no | `RecordStateChanged` |
| `soundtimers.track` | Name of the Sound Timer that is playing | `sound-timer-play` / `sound-timer-stop` | none | no | The event. Empty string when nothing is playing, which is known, not absent. |
| `latestTip` | Display name | A `tip` `StreamEvent` from Ko-fi, Fourthwall, StreamElements, or Streamlabs | whatever already feeds tips | no | The event |
| `latestTipAmount` | Scrubbed amount | The same | the same | no | The event |
| `live` | Some connected platform is live | Twitch, YouTube, or Kick | — | no | Whichever of those changed |
| `title` | Title from the one live platform | See combined rules | — | no | The same |
| `game` | Category from the one live platform | See combined rules | — | no | The same |
| `viewers` | Viewers from the one live platform | See combined rules | — | no | The same |
| `uptime` | Uptime from the one live platform | See combined rules | — | no | The same |

Get Bits Leaderboard also uses `bits:read`, which we already have. This design does not call it. A lifetime leaderboard is a different fact from "biggest cheer this stream", and it is another poll. Session top is enough for a chip.

Helix rate limits are a point bucket per client id, per user, per minute. Twitch's API concepts page (read 7 December 2026) says the default cost is 1 point, and shows a bucket of 800 in the sample `Ratelimit-Limit` header. The live bucket is whatever that header says on the response, not a number this design hard-codes. The poll the desk already runs is Get Channel Information plus Get Streams. This design adds Get Channel Followers on that same once-a-minute tick, not a faster loop. If that endpoint's own page costs more than 1, the phase that adds it says so and still does not poll faster. `channel.update` is how title and category move without waiting for that minute.

YouTube's default quota is the 10,000 units already coded. A viewers read once a minute for a four-hour stream is on the order of a few hundred units. The quota meter remains the authority. When it says stop, the viewers value stays at the last success and then becomes absent after three minutes, the same stale rule as below.

### Optional counts

`twitch.subs` and `youtube.members` are the two values that need a scope the current login does not request.

| Count | Scope | Where it is documented |
|---|---|---|
| `twitch.subs` | `channel:read:subscriptions` | [Get Broadcaster Subscriptions](https://dev.twitch.tv/docs/api/reference/subscriptions/), read 7 December 2026. The user id on the token must be the broadcaster. The response `total` is the subscriber count. Passing `user_id` omits `total`, so the call does not pass it. |
| `youtube.members` | `https://www.googleapis.com/auth/youtube.channel-memberships.creator` | [members.list](https://developers.google.com/youtube/v3/docs/members/list) and the [members resource](https://developers.google.com/youtube/v3/docs/members), both updated 3 December 2026 and read 7 December 2026. |

These scopes are not added to `REQUIRED_SCOPES` or to `YOUTUBE_OAUTH_SCOPE`. The Twitch device-code login and the YouTube connect button keep requesting the scopes they request today. `missingScopes()` keeps comparing against `REQUIRED_SCOPES` only, so the existing "log in again" banner does not appear for a streamer who has never asked for a count. Chat, titles, categories, followers, and the rest of the desk keep working on the token they already have.

The app asks in exactly two places, and both wait for a click:

- The streamer inserts `{twitch.subs}` or `{youtube.members}`, or opens a layout or a package that already uses that key, and the current token does not include the scope.
- Settings has two controls, both off by default: "Read Twitch subscriber count" and "Read YouTube member count."

The Twitch line is: "Subscriber count needs permission to read your subscriber list. Everything else keeps working until you allow it."

The YouTube line is: "Member count needs permission to read your channel members. Everything else keeps working until you allow it."

An **Allow** button starts a login that asks for the existing scopes plus the one new scope. Closing or denying that prompt leaves the saved token where it was. The new token replaces the saved one only when it still contains every scope the saved token had. A YouTube response that drops `youtube.force-ssl` is discarded. A Twitch response that drops any scope the saved token had is discarded. Nothing in startup, and no package, starts this login by itself.

Turning a Settings control off stops the poll and clears that count. It does not log the streamer out. Twitch and Google do not offer a way to drop one scope and keep the rest, so the permission can remain on the account until the streamer disconnects that platform. The overlay simply stops showing the number.

The live overlay never shows the explanation. The placeholder fallback is what viewers see until a count exists. `{twitch.subs|—}` shows the em dash the streamer typed. An empty fallback shows nothing.

What the count itself does:

- **Not granted.** The value is absent. The editor shows the one line and Allow. The overlay shows the fallback.
- **Twitch `total`, including 0.** That number is the value. A known zero is `"0"`, not the fallback.
- **Twitch error, including a channel that cannot read subscriptions.** The value is absent. The editor says "Twitch did not return a subscriber count." The overlay shows the fallback. An error is not stored as zero.
- **YouTube `pageInfo.totalResults`, including 0.** That number is the value.
- **YouTube refuses.** The members resource says access is limited to creators who have a dedicated YouTube Partner Manager, and that the project has to be allowlisted by that manager. The scope does not go through Google's normal OAuth verification, so the consent screen can warn that the app is unverified for it. `members.list` also requires a channel that has memberships enabled, authorized by the owner or by someone who picked that channel and can view its revenue or manage its settings. A grant is not enough. A 403, or the memberships-not-enabled error, leaves the value absent immediately. The editor says "YouTube did not return a member count. Turning memberships on in Studio is not enough unless YouTube has allowed this app to read the member list." The overlay shows the fallback. The app does not retry that 403 on the hourly timer. The streamer can press Allow again later, or turn the Settings control off and on, to try once more.
- **YouTube omits `totalResults`.** The value is absent, with the same editor line. The app does not add up `items`. A partial page is not a count.
- **Rate limit, quota, or a 5xx.** The last successful number stays. The editor marks it stale. Three failed reads in a row, or a logout, clear it. The hourly timer does not speed up.

The call is one page. Twitch uses `first=1`. YouTube uses `maxResults=1`. Both responses include other people's ids and names: Twitch `data[]` has `user_id`, `user_login`, and `user_name`, and YouTube `items[]` has the member's channel id, handle, and image URL. The desk reads `total` or `totalResults` and drops the rest before the body is logged and before the snapshot is built. The snapshot gains a decimal string and nothing else. Member and subscriber rows are not written to disk.

The poll runs only while the Settings control is on, or while an open layout or an installed widget lists the key. It does not run for a streamer who never used the count. It does not run faster than once an hour. It uses the quota meter, and it does not start when the meter is low, backing off, or exhausted.

A package that lists `live:twitch.subs` or `live:youtube.members` does not open the consent screen. The confirm screen adds a sentence: "Reads the subscriber count" or "Reads the member count. The count stays unknown until you allow it in Settings." The widget sees the key only after the streamer has allowed it and a read has succeeded.

### Combined values

Per-platform keys always exist. Combined keys are only the five in the table: `live`, `title`, `game`, `viewers`, `uptime`.

`live` is `"true"` when any connected platform has said it is live. It is `"false"` when every connected platform has said it is not. It is absent when none of them have answered.

`title`, `game`, `viewers`, and `uptime` come from the single platform that is live. When more than one is live, they come from the layout's primary platform. That field is `primaryPlatform`: `twitch`, `youtube`, or `kick`, default `twitch`. It lives on the layout, so an exported layout still means the same thing on another machine. It is not an account id. When the primary is not the one that is live, and exactly one other platform is live, that other platform is used. When two others are live and the primary is offline, the value is absent rather than a string joined out of both. A chip that must show Twitch even while YouTube is also live uses `{twitch.game}`, not `{game}`.

YouTube never fills `game`. If YouTube is the chosen platform, `{game}` is absent and the fallback shows. The implementation does not copy `categoryId` into it.

### Unknown, offline, and stale

Three states, and they are not the same:

- **Unknown.** The desk has no successful read, the platform is logged out, OBS is disconnected, or the platform has no such field. The placeholder uses its fallback. There is no em dash invented by the app. A fallback of empty shows nothing.
- **Offline.** The platform has answered and is not live. `{twitch.viewers}`, `{twitch.uptime}`, `{kick.viewers}`, `{kick.uptime}`, `{youtube.viewers}`, and `{youtube.uptime}` are absent. `{twitch.title}`, `{twitch.game}`, `{kick.title}`, and `{kick.game}` still show the channel's saved title and category, because those endpoints return them while offline. `{youtube.title}` is absent while no broadcast is live, because the title we have is the broadcast's.
- **Stale.** A later poll failed. The last successful title, category, follower total, and viewer counts stay for three minutes. After that, viewers, uptime, and live fall back to absent. Title and category stay until a successful read replaces them, because a failed poll is not evidence that the channel cleared its category. The editor's preview marks a stale value, the overlay does not flash empty at the first failure. `twitch.subs` and `youtube.members` follow the hourly rule in Optional counts instead of this three-minute one.

`soundtimers.track` is the empty string when no timer is playing. That is a known answer. The fallback is not used. A fallback on that key is used only when Sound Timers has never reported, which is the unknown state at startup before the first message.

Opening the app in the middle of a stream does not zero `{twitch.uptime}`. `started_at` is on the stream row. This is deliberately different from `builtin.timer` in uptime mode, which shows `0:00` until the next `stream.online`. That timer is unchanged.

A value is never a leftover from the previous channel. Logging out of a platform drops that platform's keys to absent immediately.

### Placeholders

Label text, the goal's label, and any other built-in string that is drawn as text may contain placeholders. The layout file stores the template. Substitution happens in the shell, and the result is set as text content. It is not HTML.

```
{twitch.game|Offline}
```

Rules:

- `{` starts a placeholder and `}` ends it. `\{` and `\}` are literal braces.
- The first `|` splits the key and the fallback. No `|` means the fallback is empty.
- The key is `name` or `platform.name`, lowercase, from the inventory. Anything else is an unknown key.
- The fallback is literal text, at most 80 characters, and may not contain `{`, `}`, or a newline.
- An unknown key, an absent value, or a failed scrub uses the fallback.
- A known empty string, used for `soundtimers.track` when nothing is playing, does not use the fallback.
- No nesting, no functions, no arithmetic, no second pipe.
- The whole template is still capped at 200 characters, which is the label's existing limit. The goal label stays at 80, so a long template there is clipped by the existing setter before display.

`{twitch.game|Offline}` while the category is `Science & Technology` displays that category. While Twitch is logged out it displays `Offline`. The braces are what the text field shows in the editor. The canvas shows the substituted line.

Chat message text is not a template. A viewer who types `{twitch.game}` in chat sees those characters. Substitution applies to widget settings the streamer wrote, not to event text.

### Editor

The label settings, and the goal label, gain an **Insert value** menu. It is grouped: Twitch, YouTube, Kick, OBS, Sound Timers, Combined. Each row is the human name ("Twitch category") and inserts `{twitch.game|}` at the caret, with the caret between the pipe and the brace so the streamer types the fallback. Choosing a row does not resolve the value into the stored text.

Under the field, one line shows the preview: `Preview: Science & Technology`, or `Preview: Offline` when the fallback is what would be drawn. The canvas draws the same string. The preview uses the live snapshot. It does not invent sample data when the snapshot has a real value. When the value is absent, the preview uses the fallback and nothing else.

The menu lists `youtube.game` as "YouTube has no category" and does not insert it. Subscriber count and member count are in the menu. Inserting one while the scope is missing leaves the braces in the label and shows the one line from Optional counts. The insert does not start a login. Allow does.

A 28-pixel bar is four or five labels, each with height 28, placed along the bottom. Alignment, color, and size are the settings the label already has. Snap and the existing guides are how they line up. No new widget, no new layout type.

### Third-party widgets

A package lists the keys it reads as permission tokens:

```json
"permissions": ["events", "live:twitch.game", "live:twitch.live"]
```

A token that is not `events`, `chat`, `store`, `audio`, or `live:` plus a key from the inventory refuses the import. The confirm screen does not show the raw token. It shows a sentence: "Reads the Twitch category and whether Twitch is live." The `events` line stays the line the confirm screen already has.

On `widget-load`, and again whenever a granted value changes, the host posts:

```json
{ "v": 1, "type": "live", "data": { "twitch.game": "Science & Technology", "twitch.live": "true" } }
```

Keys the package did not list are omitted. Absent values are omitted, not sent as `null`, so a missing key and a refused key look the same to the widget: it does not have them. The widget cannot request a key later. There is no `live-get` message.

The iframe's CSP is unchanged. `connect-src` stays `'none'`. The snapshot is not a URL. A test loads a package that lists one key and asserts the message has that key only, and asserts the document cannot `fetch`.

Built-in widgets do not use this message. They are host code and read the snapshot directly. A built-in does not need a permission token.

### Privacy

The layout file stores templates and a font id. It does not store resolved names, totals, tokens, or user ids. An export of the layout therefore does not freeze a follower's name into the zip.

The snapshot sent to a package uses `scrubPublicText` on every string, the same function as `streamEventFrame`. Amounts are the scrubbed display string already on the event, not a raw minor-unit integer and not a currency code by itself. Display names are capped at 40.

`actor.id` stays on the existing `stream-event` message for packages that already asked for `events`. It is not copied into `live`. A package that wants the event log asks for `events`. A package that wants the current category asks for `live:twitch.game`. One permission is not the other.

OBS scene names are the program scene only. The full scene list is not sent. The OBS password is not sent. Sound Timers sends the timer name, never the audio path, which is the rule the engine already follows.

Logging out clears that platform's snapshot before the next `live` message. The message after logout simply omits the keys.

### Fonts

A streamer uploads a font from the desk. The file dialog accepts `.ttf`, `.otf`, `.woff`, and `.woff2`, the same four extensions as the speech-card picker. The file is copied into `fonts/` under the config directory, mode `0600`, under a generated id. The original path is not kept. `fonts.json` next to it stores id, family name, format, byte length, and sha256. It does not store a URL. It does not store the source path.

Validation, in order, refusing the file with the reason:

1. Extension is one of the four.
2. Size is at most `PACKAGE_FONT_BYTES` (2 MiB), the cap a package font already has.
3. Magic matches the extension. TTF is `00 01 00 00`, `true`, or `typ1`. OTF is `OTTO`. WOFF is `wOFF`. WOFF2 is `wOF2`.
4. The name table yields a non-empty family name. The checker reads that table and nothing else. It does not interpret glyph bytecode, CFF charstrings, or layout programs. WOFF2 is accepted only when the header's table directory can be read far enough to reach the name table. A file whose name table does not decompress is refused.
5. The family name is not already installed. One file per family in this version. The second upload is refused, and the first stays.
6. The name records are not fetched. A name that looks like a URL is still just a name. The checker never opens a network connection.

The family name is the name in the picker and the name a package requests. The layout stores the id. Renaming the file on disk does nothing, because the id is the filename we wrote. Editing `fonts.json` by hand to point the id at a different path is ignored: the loader only opens `fonts/<id>.<ext>` for the format it recorded.

The system stack remains the default, listed first in every picker as "System font" and stored as an empty font id, which renders `DEFAULT_FONT`. No uploaded font is the default. The app ships no font files of its own beyond what the operating system and the existing CSS stack already use. The owner's fonts and any branding around them are not part of the repository, the installer, or the default layout.

Chat presets and labels already store a free-text `fontFamily`. The speech card stores `cardFontPath`. Those three become a picker. Event list, goals, timers, now-playing, and alert captions get a picker they do not have today; their text is currently a hardcoded sans-serif in the overlay page. A saved family string that is not an installed id and not empty becomes the system font on load. That drops a hand-typed family such as `Comic Sans MS` unless the streamer also uploaded it. That is intentional. A typed string was able to name a font that only exists on one machine, and it was able to carry a `url()`. The picker cannot name a remote font. `cardFontPath` moves to a font id in the same phase. The old path is not copied into the layout file. The loopback route stays, addressed by id (`GET /overlay/font/<id>`), still on `127.0.0.1`, still with `nosniff` and `no-store`. The URL contains no path.

The overlay page loads installed fonts with `@font-face` whose `src` is that loopback URL. Widget documents do not get that URL. For a package, the host inlines the granted font as a blob URL in an `@font-face` rule, which `font-src data: blob:` already allows. The package's CSS uses the family name. It does not receive the blob URL in a message, so it cannot exfiltrate the bytes through a string the log would show. It also cannot read the bytes back out of the font as a network request.

A package requests faces by family name:

```json
"fonts": ["Name From The Name Table"]
```

The array is at most eight names, each at most 80 characters. The confirm screen lists them: "Uses the installed font Name From The Name Table." A name that is not installed does not refuse the import. The widget loads, the face is missing, and the host reports that family as unavailable in the widget log. The widget's CSS fallback then applies. A package cannot write into `fonts/` and cannot refer to a package `woff2` by this list. Package assets stay inside the package, as they do today.

### Pixel fonts

Text widgets gain `smoothing`, default on, so existing labels look the same. Off means integer pixel sizes only (the size control already uses integers) and, on the element:

```css
-webkit-font-smoothing: none;
font-smooth: never;
text-rendering: geometricPrecision;
```

`image-rendering: pixelated` is not set. It does not apply to text in Chromium, which is what the OBS browser source is. The option is a hint those three properties provide. It is not a promise that every font's hinting turns off. The test is a screenshot-free assertion that the element style contains those declarations when the flag is off, and that a fractional size is rounded to an integer before it is written.

### Export and the missing font

`.sc-layout` gains an optional `fonts/` directory. Export walks the font ids the layout uses. For each one, the save dialog's confirm step shows the family name and a checkbox:

> Include this font file. Only check this if you have the right to give the file to other people. Stream Cleric does not check the license.

The checkbox starts unchecked. Unchecked, the manifest records the family name and not the bytes. Checked, the zip contains `fonts/<id>.<ext>` and a manifest entry with the family name, the format, and the sha256. The checkbox is the streamer's claim. The app does not read the font's license table and does not send the file anywhere.

Import of a layout that names a family:

- Bytes present and the sha256 matches: the font is installed under a new local id if that family is not already installed. The confirm screen lists the file and repeats that the exporter said it could be shared. The streamer still has to accept the import.
- Bytes absent, family already installed: the widgets bind to the local id. No notice.
- Bytes absent, family not installed: the widgets fall back to the system font. The editor shows a notice on each of those widgets: "Missing font: <family>. Using the system font." The template and the rest of the layout import. The import is not refused.

A widget package does not gain a way to carry a user font. Its own `woff2` assets are unchanged. An `.sc-widget` export does not include fonts from `fonts/`.

### What this does not do

- It does not call `decapi.me`, StreamElements, or any other site to learn the category.
- It does not add `channel:read:subscriptions` or the YouTube memberships scope to the login everyone already completes. Those two are optional, and only after Allow.
- It does not put a token or a user id in the layout file, the export, or the `live` message. The subscriber and member calls discard the rows that carry those ids.
- It does not give the sandbox a network permission, a filesystem path, or a font URL it can fetch.
- It does not change `builtin.now-playing` into a category widget, and it does not change the uptime timer's `stream.online` rule.
- It does not add a chip widget. Height 16 is already legal, and 28 fits.
- It does not ship a font, a channel name, or branding.
- It does not verify that a font license allows redistribution. The checkbox is the record of the streamer's answer.
- It does not open a second OBS socket and does not send `SetCurrentProgramScene`.

## Limits

| Item | Limit |
|---|---|
| Label template | 200 characters, as today |
| Goal label template | 80 characters, as today |
| Placeholder fallback | 80 characters |
| Snapshot text, names | 40, after scrub |
| Snapshot text, title or category | 80, after scrub |
| Installed fonts | 32 |
| One font file | 2 MiB (`PACKAGE_FONT_BYTES`) |
| Fonts a package may name | 8 |
| Twitch live poll | 60 seconds, never faster |
| YouTube viewers poll | 60 seconds, only while live, and only when the quota meter allows |
| YouTube subscriber read | 1 hour |
| Twitch subscriber count | 1 hour, one page (`first=1`), only after Allow |
| YouTube member count | 1 hour, one page (`maxResults=1`), only after Allow |
| Stale viewers, uptime, and live | 3 minutes, then absent |
| `fonts.json` | one object per installed font, no URLs |

## Test plan

Pure tests, no network:

- The placeholder parser covers a known value, an absent value with a fallback, a known empty `soundtimers.track`, an unknown key, a literal `\{`, a second pipe, and a fallback that is too long.
- Combined `game` uses the only live platform, uses `primaryPlatform` when two are live, and is absent when YouTube is the chosen platform.
- Logout drops that platform's keys. A failed poll keeps the title and clears viewers after three minutes.
- `live` message construction drops keys the package did not list, drops absent keys, and never includes an id, a token, a path, or a URL. Strings have been through `scrubPublicText`.
- The font checker accepts a tiny valid TTF and refuses a renamed PNG, a file over 2 MiB, a WOFF2 whose magic is wrong, a second file with the same family, and a file whose name table is empty. The fixture fonts are generated in the test, not taken from a commercial face.
- Export with the checkbox off writes the family name and no bytes. Import then produces the missing-font notice and the system font. Export with the checkbox on writes bytes and sha256, and a tampered byte fails the import's hash check.
- `smoothing: false` writes the three CSS declarations and an integer size.

Desk tests with fakes:

- A fake Helix returns a category and a viewer count. The label preview shows the category. Stopping the fake moves viewers to the fallback and leaves the category.
- `channel.update` with a new category changes the label without waiting for the 60-second poll.
- A package fixture with `live:twitch.game` receives that key and no other. The widget document's CSP still has `connect-src 'none'`.
- The speech card, a label, and the chat preset can select the installed family. A layout that names a missing id renders `DEFAULT_FONT`.
- The ordinary Twitch and YouTube login strings do not contain `channel:read:subscriptions` or `youtube.channel-memberships.creator`. `missingScopes()` on a token that lacks only those two is empty.
- A layout containing `{twitch.subs}` does not start a login. The editor exposes Allow. Until Allow succeeds, the snapshot has no `twitch.subs` and the overlay shows the fallback.
- A fixture subscription body includes `total` and a `data` row with a `user_id`. The snapshot receives the total and the test asserts the user id is absent from the snapshot, the layout file, and the log line.
- A fixture `members.list` body includes `pageInfo.totalResults` and an item channel id. The snapshot receives the total. A 403 fixture leaves the count absent and does not schedule the hourly retry. A body with items and no `totalResults` leaves the count absent.

No test calls Twitch, YouTube, Kick, or `decapi.me`.

## Phased build

Each phase is one pull request. Sizes are how much a reviewer has to hold, not a schedule. No phase adds a scope to the login everyone already completes, and no phase lets a widget open a network connection. Phase 3b is the only phase that asks for a new scope, and only after the streamer clicks Allow.

| Phase | What it ships | Size | Notes |
|---|---|---|---|
| 1 | The snapshot type, the placeholder parser, and the combined-value rules. Tests with plain objects. No UI and no new poll. The inventory includes `twitch.subs` and `youtube.members` so those templates parse. Their values stay absent until phase 3b. | Small. One shared module. | In the app: `src/shared/live-snapshot.ts`. Review the absent-versus-empty rules here, before any widget reads them. |
| 2 | The desk fills the snapshot from data it already has: the Twitch 60-second poll, the Kick 60-second channel read, the YouTube broadcast it already fetched, OBS program scene and outputs, Sound Timers, and the stream events it already handles. Subscribe to `channel.update` v2 on the existing EventSub socket. `primaryPlatform` on the layout. Labels, goal labels, and the insert menu. Preview line. | Medium. | In the app: `src/shared/live-feed.ts`. The category chip works in this phase. No follower total yet, no package API yet. |
| 3 | Follower total on the existing Twitch poll, one Get Channel Followers call. YouTube viewers at the cadence above, through the quota meter. Channel subscriber count (`youtube.subscribers`) at most hourly, left absent on 403. | Small. | In the app: `src/main/twitch/helix.ts` reads `total` only, `src/shared/platform/youtube-api.ts` reads viewers and `statistics.subscriberCount` through the quota meter, and `src/shared/live-feed.ts` keeps the three-minute viewer clock and the hourly subscriber clock. No new scope. Diff should show no new string in `REQUIRED_SCOPES` or `YOUTUBE_OAUTH_SCOPE`. |
| 3b | Optional `twitch.subs` and `youtube.members`. Settings controls, the one-line Allow prompt, the superset-token rule, the hourly single-page read, and dropping the subscriber and member rows. | Medium. | In the app: `src/shared/optional-counts.ts` holds the Allow lines, the superset-token rule, and the parsers. The two Settings controls default off. `src/main/optional-count-service.ts` runs the hourly read and does not start Allow. The desk calls it through `syncOptionalCounts`. A normal login still requests only `REQUIRED_SCOPES` and `YOUTUBE_OAUTH_SCOPE`. A 403 from YouTube is not retried on the timer. |
| 4 | `live:<key>` permissions, the confirm-screen sentences, and the `live` postMessage. | Medium. | In the app: `src/shared/live-package.ts` is the allow-list, the confirm sentences, and the message filter. `src/main/widget-host.ts` posts `live` on widget-load and when a granted value changes. `WIDGET_CSP` in `src/shared/widget-sandbox.ts` stays `connect-src 'none'`. A package that lists a count cannot start Allow. |
| 5 | Font upload, `fonts.json`, the checker, the picker on every text widget, the speech card moving from a path to an id, the loopback font route, and `smoothing`. | Medium. | In the app: `src/shared/font-file.ts` checks magic bytes and the name table. `src/main/font-library.ts` writes `fonts.json` and `fonts/<id>.<ext>` through the private settings store. `GET /overlay/font/<id>` serves those bytes. The picker is `src/renderer/components/FontPicker.tsx`. Fixture fonts are generated. No font file is added to the repo. |
| 6 | Export checkbox, default off, and the missing-font notice on import. The package `fonts` array and the blob `@font-face`. | Medium. | In the app: `src/renderer/components/LayoutFontExport.tsx` is the unchecked Include fonts box. `src/main/widget-packages.ts` writes `fonts/<id>.<ext>` only when the box is checked. A missing family becomes `missingFont` on the widget and the editor says it is using the system font. A package `fonts` list is family names only. `src/main/widget-document.ts` turns those bytes into a blob `@font-face` inside the sandbox. The package does not get the loopback URL, and it cannot write `fonts/`. |
| 7 | README and the widget author note describe placeholders, the `live:` permission, the optional counts, and the font checkbox. | Small. | In the app: `README.md` describes `{key\|fallback}`, Primary platform, the two Settings counts, font upload, and Include fonts. `docs/widgets.md` describes the `live:` permission, the `live` message, and the package `fonts` list. |

Phase 2 is the one that unblocks the bottom bar: a 28-pixel label, `{twitch.game|Offline}`, and, once phase 5 has landed, a font the streamer installed. Phases 3, 3b, and 4 can follow in either order after phase 2, except that 3b waits until the placeholder parser from phase 1 can see `{twitch.subs}` and `{youtube.members}`. Phase 6 waits for phase 5.

## Decisions

Accepted 7 December 2026, from the owner's review. These replace the open questions in the draft.

| # | Decision |
|---|---|
| 1 | Subscriber count is in. The scope is `channel:read:subscriptions`. It is not added to `REQUIRED_SCOPES`. Existing logins keep working, and the count stays absent until the streamer clicks Allow on a layout that uses `{twitch.subs}` or turns the Settings control on. The one line is "Subscriber count needs permission to read your subscriber list. Everything else keeps working until you allow it." The call reads `total` from one page and discards the subscriber rows. |
| 2 | YouTube member count is in. The scope is `https://www.googleapis.com/auth/youtube.channel-memberships.creator`. It is not added to the every-login YouTube scope. The same Allow rule as decision 1 applies, with the line "Member count needs permission to read your channel members. Everything else keeps working until you allow it." YouTube limits this endpoint to allowlisted projects and to channels with memberships enabled. When YouTube refuses, or omits `totalResults`, the count is absent and the overlay shows the fallback. The editor says a Studio memberships switch is not enough unless YouTube has allowed this app to read the member list. The call keeps `pageInfo.totalResults` and discards the member rows. |
| 3 | The category chip does not call `decapi.me`. The desk reads `game_name` from Helix. `channel.update` moves the title and category without waiting for the poll. |
| 4 | When two platforms are live, `{game}` uses the layout's `primaryPlatform`, default Twitch. It does not join the names. A chip that must stay on Twitch uses `{twitch.game}`. |
| 5 | `{twitch.game}` stays when the channel goes offline, because Get Channel Information still returns the category. Viewers and uptime clear. `{youtube.game}` is always absent. YouTube has no game field. |
| 6 | The uptime timer widget stays on `stream.online` and `stream.offline`. The placeholder uses `started_at`, so a restart mid-stream still shows uptime. |
| 7 | Top cheerer is the largest cheer this stream, from events the app already receives, cleared on `stream.online`. Get Bits Leaderboard is not called. |
| 8 | The `live` message carries display names only, after `scrubPublicText`. No viewer user id and no login. The existing `events` message is unchanged, including its `actor.id`. |
| 9 | There is no chip widget. Label height may already be 16. The 28-pixel bar is ordinary labels. |
| 10 | Font bytes are included in an export only when the streamer checks the box. The box starts unchecked. The app does not check the license. An unchecked export records the family name. |
| 11 | The default face is the system stack, `DEFAULT_FONT`. The owner's fonts are not in the app, the installer, or the default layout. |
| 12 | A package cannot install a font into the shared library. Its own `woff2` assets stay inside the package. The `fonts` array only names faces the streamer has already installed. |
| 13 | Font validation reads the magic bytes and the name table. It does not run glyph bytecode. A file with no family name, or a family that is already installed, is refused. |
| 14 | The free-text CSS font field goes away. The picker lists the system stack and installed families. |
| 15 | `primaryPlatform` is stored on the layout as `twitch`, `youtube`, or `kick`. It is not in `settings.json` and it is not an account id. |

## Sources

Twitch, read 7 December 2026:

- [Channel EventSub reference](https://dev.twitch.tv/docs/eventsub/reference/channel/). `channel.update` v2 needs no authorization and carries `title` and `category_name`. `channel.follow` v2 needs `moderator:read:followers`. `channel.cheer` needs `bits:read`. `channel.subscribe` needs `channel:read:subscriptions`. `channel.raid` v1 needs no authorization.
- [Managing EventSub subscriptions](https://dev.twitch.tv/docs/eventsub/manage-subscriptions/). A user who has authorized the app makes `channel.update` cost 0. WebSocket subscriptions use a user token.
- [Helix API reference](https://dev.twitch.tv/docs/api/reference/). Get Channel Information, Get Streams, Get Channel Followers, Get Bits Leaderboard.
- [Get Broadcaster Subscriptions](https://dev.twitch.tv/docs/api/reference/subscriptions/). Scope `channel:read:subscriptions`. `total` is the subscriber count. A `user_id` filter omits `total`. The `data` rows include subscriber user ids and logins.
- [Twitch API concepts](https://dev.twitch.tv/docs/api/guide/). Rate limits are a point bucket per client id per user per minute. The default cost is 1. The sample `Ratelimit-Limit` header is 800.

YouTube, as already cited in this repo:

- `src/shared/platform/youtube-broadcast.ts` quotes the liveBroadcasts update behavior and the missing game field. [liveBroadcasts.update](https://developers.google.com/youtube/v3/live/docs/liveBroadcasts/update).
- Quota units in `src/shared/platform/youtube-quota.ts`, from [YouTube Data API quota](https://developers.google.com/youtube/v3/getting-started). `videos.list` and `channels.list` are 1 unit. The daily figure coded here is 10,000.
- [members.list](https://developers.google.com/youtube/v3/docs/members/list) and [REST Resource: members](https://developers.google.com/youtube/v3/docs/members), both last updated 3 December 2026. Scope `youtube.channel-memberships.creator`. Access is allowlisted through a YouTube Partner Manager, and that scope skips the normal OAuth verification process. The list call returns member channel ids. `pageInfo.totalResults` is the count this design keeps.

Stream Cleric, this tree:

- `src/shared/scopes.ts`, `src/main/twitch/helix.ts`, `src/main/twitch/notices.ts`, `src/main/runtime-chat.ts`
- `src/shared/platform/youtube-api.ts`, `src/shared/platform/youtube-oauth.ts`, `src/shared/kick/api.ts`, `src/shared/kick/oauth.ts`
- `src/main/obs/client.ts`, `src/main/sound-timers/engine.ts`
- `src/shared/stream-event.ts`, `src/shared/event-frame.ts`, `src/shared/overlay-layout.ts`, `src/shared/widget-package.ts`, `src/shared/chat-overlay.ts`
- `docs/design/overlay-layout-editor.md`, `docs/design/auto-updater.md`

`decapi.me` is named only as the site the current StreamElements chip uses. This design does not call it, and it is not a source for the values above.
