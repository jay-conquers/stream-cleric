# Stream Cleric

Stream Cleric is a free, open-source desktop app for Twitch, YouTube, and Kick, with read-only Rumble chat. One window covers Unified chat with mod tools, a chat bot, channel-point alerts, OBS browser-source overlays, and a Highlights builder that turns a stream recording into a reel. The bot can also run headless on a server you control.

Get it from [streamcleric.com](https://streamcleric.com). This repository is the source code.

Kick chat arrives through a relay you run. Hosted Kick is not available yet.

## Downloads

[v0.49.0](https://github.com/jay-conquers/stream-cleric/releases/tag/v0.49.0) is the current public release. Installers are named `StreamCleric-<version>`. The [download page at streamcleric.com](https://streamcleric.com/download) carries the same files.

| Platform | File |
|---|---|
| Linux x64 | [StreamCleric-0.49.0.AppImage](https://github.com/jay-conquers/stream-cleric/releases/download/v0.49.0/StreamCleric-0.49.0.AppImage) |
| Windows x64 (NSIS) | [StreamCleric-0.49.0-win-x64.exe](https://github.com/jay-conquers/stream-cleric/releases/download/v0.49.0/StreamCleric-0.49.0-win-x64.exe) |
| macOS Apple Silicon (arm64) | [StreamCleric-0.49.0-mac-arm64.dmg](https://github.com/jay-conquers/stream-cleric/releases/download/v0.49.0/StreamCleric-0.49.0-mac-arm64.dmg) |
| Checksums | [SHA256SUMS.txt](https://github.com/jay-conquers/stream-cleric/releases/download/v0.49.0/SHA256SUMS.txt) |

macOS is Apple Silicon only. An Intel Mac build is not produced.

Windows and macOS builds are unsigned. There is no certificate and no notarization.

- Windows SmartScreen can say "Windows protected your PC". Choose **More info**, then **Run anyway**.
- macOS Gatekeeper can say Apple cannot verify the developer. Control-click Stream Cleric in Finder, choose **Open**, then **Open** again. The same approval is under System Settings → Privacy & Security → **Open Anyway**.

The Linux AppImage and the Windows installer can check GitHub Releases. Settings → App has **Check for updates**, **Download**, and **Restart and update**. The app checks once when the window opens. That check does not download. Download and Restart wait for a click, and both stay off while Twitch, YouTube, or Kick is live, or while a connected OBS output is streaming or recording. When OBS is not connected, Settings says OBS was not checked. A stream or recording that starts during a download cancels it. Quitting the app does not install an update. Linux keeps one `StreamCleric.AppImage.previous` beside the running file. On Windows, Settings names the previous release and opens that GitHub page. It does not download that installer. A switch turns the automatic check off. macOS stays a manual DMG download from the release page. A Linux copy started with extract-and-run, or a dev run, does not replace a file. Unsigned Windows and macOS builds still show SmartScreen and Gatekeeper, as above. A signed update is not offered.

`SHA256SUMS.txt` is `sha256sum` form (digest, two spaces, file name). From the folder that contains the files:

```bash
sha256sum -c SHA256SUMS.txt       # Linux
shasum -a 256 -c SHA256SUMS.txt   # macOS
```

On Windows, `Get-FileHash .\StreamCleric-0.49.0-win-x64.exe -Algorithm SHA256` should match that file's line. Letter case does not matter.

On Linux, `chmod +x StreamCleric-0.49.0.AppImage` and run it. If FUSE 2 is missing, install `fuse2`, or start with `APPIMAGE_EXTRACT_AND_RUN=1`.

## Features

- **Unified chat and mod tools** for Twitch, YouTube, and Kick. Click or right-click a message to delete, time out, ban, or unban. A private mod log stays in Stream Cleric. The Safety rail beside Chat holds it, next to Shield mode and the unban queue. Settings does not have a separate switch. It is never posted to chat or drawn on an overlay. Viewer counts sit on each platform's status. Subs, raids, cheers, follows, and YouTube Super Chats can show in the column. Each kind has a switch and defaults to on.
- **Rumble** chat joins the same chat column, read-only. Rumble's official API offers no chat posting or moderation, so Rumble messages appear in chat, on the Dashboard's Rumble card, and in live values for overlays and actions — and that is all they do. The bot never posts to Rumble.
- **Emotes** from Twitch, YouTube, and Kick. BetterTTV, FrankerFaceZ, and 7TV are on by default for Twitch and YouTube, each with its own switch. They are not applied to Kick.
- **Message sound** for new viewer messages, under Settings → Chat. **Play a sound for new messages** stays off until you turn it on. It plays while the window is in the background, and skips your own messages, the bot, duplicates, and chat history. Pick **System default** or another output, then **Refresh devices** and **Test sound**. An unplugged device falls back to the system default. Use an output OBS does not capture. The sound stays in the app. Overlay has one volume mixer for Chat beep, Alerts, Speech, and Sound timers. Those four play through the one `/overlay` browser source. A reward and an action still have their own level.
- **Bot** is one page: Commands, then Automation. Commands holds custom commands, quotes, and chat hooks, and lists the other chat commands. Automation holds timers and shoutouts. Moderation — one blocked-word list, with a switch for Bot, Speech, and Ask, plus the other chat filters, bot activity, and the private mod log — lives in Chat → Safety. Built-ins include `!followage`, `!accountage`, `!so`, `!quote`, and `!cmds`. Thank-you lines for follows, subs, gifts, cheers, raids, and redeems are on Events → Alerts. Each command, timer, and the filter set can target Twitch, YouTube, Kick, or a combination. A command with no platform target runs on Twitch. A timer can run live, offline, or both. Who posts is on Settings → Accounts & connections. Kick posts as the account you signed in with. The bot runs inside the app or as its own process.
- **Channel points and overlays.** Map a Twitch channel-point reward to a video, a sound, or nothing. A sound can hold several files and plays one at random on each redeem, including Test. In the reward editor you can also set the reward's prompt and its cooldown in seconds; 0 turns the cooldown off. Twitch keeps a saved prompt when an edit leaves it blank, so the app refuses to clear one and says so. Import is one preview on the Bot → Import / Export tab and under Settings → Integrations. It can read Twitch channel point rewards with the Twitch login, and Nightbot or StreamElements commands and timers from a paste or a one-time token. A Firebot `channel-rewards.json` can be pasted to copy local sound and video paths. Nothing is written until you confirm, and a file you already set is left alone. Speech can use Piper inside the app, or an external service over HTTP. The combined `/overlay` browser source plays speech and shows the text card along with chat and alerts. The text card can use an image you upload, your own font, and a position you set. With none of that, it stays the plain white line. `/overlay/tts` is optional and listed under Other addresses. OBS keeps that one source's fader. Stream Cleric only edits rewards it created. Delete removes a reward Stream Cleric created from Twitch and from the app. Any other row is removed from the app only, and a reward that still exists on Twitch stays off the list after refresh until you choose Show again.
- **Overlay layout.** The Overlay page, under On stream, can turn the layout editor on for that same `/overlay` source. It does not add a second browser source. The address, the volume mixer, scene switching, widgets, preview tests, and packages are on that page.
- **Voice personas** are under On stream → Voice, with two tabs: Speech and Ask. The Speech tab is the speech page. Built-in speech uses Piper in the app. External service is the other mode. The page shows the voice, speed, and Send a test line. More voice holds the extra sliders, and the experimental voice personas. That download is optional: about 400 MB for CPU, and up to about 4 GB for a graphics-card engine. Stream Cleric does not download voice personas; you can design one in the app or supply your own model files. Queue and shortcuts, Card, and Thank-yous are their own disclosures. Use an external service only when you want that instead.
- **Ask** is the Voice area's second tab. Viewers type `!ask`, a character name, and a question: `!ask jeeves What are you doing today?` If they leave the name off, the first character in the list answers. `!ask` on its own lists the names. Each character has its own prompt and its own voice. A queued answer keeps the voice it was given. Add a character asks for a name, how they talk, and a voice, then Done saves. Everything else is under More for this character. Memory is off until you turn it on. Under **Who answers** a character answers with a direct model connection, which is the default, or with your agent, an assistant, or a website. See [Assistants](#assistants) for the agent choice.
- **Highlights** turns a stream recording into a reel. Point it at the folder your recordings are in and pick a recording. It transcribes the recording on your own machine, scans the audio along with the chat and alert signals the app saved while you streamed, and offers the moments worth cutting. You approve the picks and the order; cuts land on sentence boundaries, and the clips and the reel render at the recording's own resolution. Highlights uploads nothing. It works with no model connected. If you connect one under Advanced — Model help, using the same connection Ask uses and your own key, it can propose picks by meaning instead of volume alone and draft titles for the reel. Selection and titling can each use a different model. If you have no recording, pick a past stream under **Past streams** instead; the app makes public clips on Twitch at review time and builds the reel from those clips. See [docs/highlights.md](docs/highlights.md).
- **Stream info** (a panel on the Dashboard) edits the title on every platform that is on. Twitch and Kick also edit the category. YouTube has no game field, so the game title stays in YouTube Studio. A **YouTube Studio** button beside the title opens the current livestream, the channel's livestreaming page, or Studio home. **Use the same title everywhere** can apply a title to every enabled platform. A failure on one platform does not stop the others.
- **Actions.** Off until you turn on **Run actions** at the top of Events. A follow, subscription, cheer, raid, channel-point redeem, YouTube paid chat, chat command, or tip can post through the bot, play on the alert overlay, or call an address you choose. Ko-fi and Fourthwall tips use the relay you already run. Their tokens stay on the relay. Custom actions are a page inside Events, next to Alerts and Channel points.
- **Bot commands.** A saved command has Edit beside Delete. Edit opens the same form, and Save command writes that command. Built-in commands stay listed under the list.
- **Chat hooks.** A command such as `!ask` can POST the viewer's message to an address you run. See [docs/chat-hooks.md](docs/chat-hooks.md).
- **Self-hosted bot.** Run the headless bot with Docker, or use the optional Fly.io example. Kick uses the relay in [docs/kick-relay.md](docs/kick-relay.md).

A new install asks which platforms you use. Twitch starts checked. YouTube and Kick stay off until you select them. Turning Kick on waits until you tick **I understand**. If Twitch is on and there is no client ID yet, the next card is Set up Twitch. It lists the developer-console steps and asks you to paste the client ID. Skip for now leaves that for Settings. Stream Cleric never asks for a Twitch client secret on that card.

The top bar is Dashboard, Chat, On stream, Highlights, and Bot. Settings is the gear. Chat opens the live chat and stays highlighted while that view is open. Escape returns to Chat. On stream opens a second row: Alerts & Rewards, Overlay, and Voice. Voice holds the Speech and Ask tabs, one shared voice catalogue, and one character-voice setup. Clicking On stream opens the last page used there. With none saved, it opens Overlay. Alerts & Rewards holds Alerts, Channel points, Custom actions, and Sound timers, with filter chips to show one group at a time. Channel points stays off that page while Twitch is off. Panels cannot be hidden; one tied to a platform leaves the bar only while that platform is off.

Settings lists Accounts & connections, Chat, App, and Integrations. Account fields, the chat channel, the YouTube channel, the Kick relay address, and the overlay port save when you leave the field, press Enter, change section, leave Settings, or close the window. A Saved note appears under the section list. There is no Save settings button. Save bot connection, Save Google client, Save relay secret, Save Kick app, and Save OBS connection stay as their own buttons, because each stores a secret or a connection.

## Quick setup

### Config paths

| System | Stream Cleric files |
|---|---|
| Linux | `~/.config/stream-cleric` (`XDG_CONFIG_HOME` is honored). Electron window data is `~/.config/Stream Cleric`. |
| Windows | `%APPDATA%\Stream Cleric` |
| macOS | `~/Library/Application Support/Stream Cleric` |

On Linux and macOS, secret files are mode `0600` and their directory is mode `0700`. Windows uses the user profile ACL. The desktop app also seals token and secret files with the operating system key store when that store is available. A Linux session without a key store keeps the private files. The Docker bot and a bot you run on a server do not use the key store; they keep the private files.

Default alert media is `~/Streaming/StreamCleric-Assets/Sounds` on Linux, and `StreamCleric-Assets/Sounds` inside Music on Windows and macOS (Documents if Music is missing). A `soundFolder` saved in `redeems.json` is left as it is.

`STREAMCLERIC_` is the environment prefix. An empty value counts as unset. The overlay port stays 4777 and the bot portal port stays 4788.

A chat hook with a secret is signed as `X-Stream-Cleric-Signature`.

`./scripts/install-local.sh` writes `stream-cleric.desktop`.

Old answer configs are in the Settings Import block. Stream Cleric does not read a Firebot folder on startup and does not store a StreamElements JWT or a Nightbot token from either screen.

| Source | What can be imported | What cannot |
|---|---|---|
| Twitch | Channel point custom rewards, through Helix Get Custom Reward and the existing login. The scope is `channel:read:redemptions` or `channel:manage:redemptions`. A login that has neither asks you to reconnect and leaves chat and moderation working. | Sound and video files. Twitch does not store them. The import does not create or edit rewards, and it does not create actions. |
| Nightbot | Custom commands, timers, regulars, and spam protection settings, from pasted JSON or a one-time token. `*/N * * * *` timers become live timers. | Default commands, which have no message. Other cron lines. Channel point rewards. |
| StreamElements | Commands, timers, and spam protection settings, from pasted JSON or a one-time JWT. The headless import route uses a JWT the same way. | Channel point rewards. The JWT is not saved. |
| Firebot | Local sound and video paths from a pasted v5 `channel-rewards.json`. | Writing that file back. The usual Main profile file is still `~/.config/Firebot/v5/profiles/Main/channel-rewards.json` on Linux, `%APPDATA%\Firebot\v5\profiles\Main\channel-rewards.json` on Windows, and `~/Library/Application Support/Firebot/v5/profiles/Main/channel-rewards.json` on macOS. |
| YouTube, Kick, and other bots | Nothing. YouTube memberships and Super Chat are live events, not a command or reward list. A JSON export from another bot can be read by the JSON importer. | A direct import. |

### Twitch

Stream Cleric is a public client and never asks for a client secret. Tokens stay in the config folder.

1. Register an application at <https://dev.twitch.tv/console/apps>. Redirect URL: `http://localhost`. Category: Application Integration. Client type: Public.
2. Paste the client ID on the first-run card, or later under Settings → Accounts & connections → Twitch. Leaving the field saves it.
3. On that same Twitch card, choose **Log in** and approve the code at `twitch.tv/activate`. The bot account connects there too.

For the moderator portal, also add `http://localhost:4788/portal/callback`. Twitch will not save a `127.0.0.1` redirect. The process listens on `127.0.0.1`.

### YouTube

Chat is read from the public live page and does not spend Data API quota. Sending, deletes, bans, and the live title use YouTube Data API v3. Stream Cleric does not ship a Google client.

1. Enable [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com).
2. Set the OAuth consent screen to External and Testing. Add each Google account that will post or moderate as a test user. Stream Cleric requests `https://www.googleapis.com/auth/youtube.force-ssl`.
3. Create an OAuth client. A Desktop app client accepts the loopback redirect. A Web application client needs `http://127.0.0.1:4799/youtube/callback`. Stream Cleric listens on `127.0.0.1` and on `::1`.
4. Under Settings → Accounts & connections → YouTube, paste the client ID and secret, and choose **Save Google client**. They are stored in `google-client.json` (mode `0600` on Linux and macOS) and are not logged. Or set `STREAMCLERIC_GOOGLE_CLIENT_ID` and `STREAMCLERIC_GOOGLE_CLIENT_SECRET`. A set client ID overrides the file.
5. On that same YouTube card, choose **Connect channel account**. That account is who the chat box posts as. **Connect bot account** is the optional second account. It can delete and time people out only when YouTube treats it as a moderator of that live chat. The channel owner can do those without a second account. A timeout is a temporary live-chat ban. Stream Cleric can lift a ban only when this session created it.

Check **YouTube** on the chat screen before sending there. A new install sends to Twitch only, and the checks are saved. YouTube live chat stops at 200 characters. Twitch and Kick stop at 500. When YouTube is checked, the box uses 200. Reading chat does not need the Google login.

Google's default quota is 10,000 units per day. Reading chat is free. A send is 20 units, a ban or timeout is 200, and a title save is 50 plus 1 to fetch the broadcast. The Data API chat poll stays off unless the page reader fails. Settings → Accounts & connections → YouTube → More shows the quota meter, and that switch stays off until normal reading fails.

### Kick

Kick events are webhooks, so they need a public HTTPS address. The Docker relay, the Kick app, and the webhook URL are in [docs/kick-relay.md](docs/kick-relay.md). Without a relay address and secret, status stays **No relay configured**.

The relay address and secret are on Settings → Accounts & connections → Tips relay. Kick does not have to be on. Leaving the address saves it. **Save relay secret** stores the secret only. Ko-fi and Fourthwall use that same relay. With Kick on, the Kick card does not repeat those fields. The Kick app is on the Kick card: paste the client ID and secret, then **Save Kick app**, then **Log in**. The login includes `channel:write`, which Channel uses for the Kick title and category. That call does not use the relay.

Once connected you can read chat, send as the signed-in account, and delete, time out, ban, or unban. A Kick timeout is 1 minute to 7 days, in whole minutes. Kick does not include channel-point redeems, a separate bot account, `!followage`, `!accountage`, `!so`, a viewer list beyond people who spoke this session, or follows, subscriptions, gifted subscriptions, and Kicks gifts in the chat column. Turning Kick off stops its connections and leaves the login saved.

### Rumble

Turn Rumble on in Settings and paste the keyed chat URL Rumble provides for your channel into the Rumble card. Stream Cleric reads the chat from Rumble's official API. There is no Rumble sign-in, and support is read-only by design: the official API has no chat posting or moderation to connect to.

### OBS overlays

Add one browser source. Overlay shows that address and a Copy button. The other addresses are under Other addresses on Overlay. The pages are loopback only. Leave custom CSS empty, and turn on transparency. The port is 4777 unless you change it under Settings → Integrations. OBS WebSocket host, port, and password are under Settings → Accounts & connections → OBS. Overlay keeps a status line and a link to that card.

| Source | URL |
|---|---|
| Chat, alerts, and speech | `http://127.0.0.1:4777/overlay` |
| Chat only, on that page | `http://127.0.0.1:4777/overlay?layer=chat` |
| Alerts only, on that page | `http://127.0.0.1:4777/overlay?layer=alerts` |
| Alerts | `http://127.0.0.1:4777/overlay/alerts` |
| Chat | `http://127.0.0.1:4777/overlay/chat` |
| Vertical chat | `http://127.0.0.1:4777/overlay/chat?preset=vertical` |
| One saved layout, pinned | `http://127.0.0.1:4777/overlay?layout=main` |

`/overlay` is the one OBS browser source for chat, alerts, and speech. Alert sound, speech, sound timers, and a package's sound play in that page. Set Chat beep, Alerts, Speech, and Sound timers on the Overlay mixer. OBS keeps that source's fader. Do not add a second browser source to mix them. `/overlay/alerts` and `/overlay/chat` stay as they are for sources you already added, and they are listed under Other addresses. A page counts as connected when it can show alerts, and the count drops when that page closes.

Until you turn the layout editor on, use 1920×1080. `?preset=vertical` on `/overlay` uses the vertical chat box. `?layer=chat` and `?layer=alerts` are the older single-layer pages.

#### Layout editor

On the Overlay page, **Move things around** asks before it writes anything. Pick the chat preset that matches a source which already uses `?preset=`, then confirm. Cancel writes nothing. Confirm writes `overlay-layout.json` next to `settings.json`, with chat, alerts, and speech on one layout named Main. Refresh the OBS browser source once. After that, the source stays on `http://127.0.0.1:4777/overlay` with no preset query. Delete `overlay-layout.json` to go back to the old page. The app does not turn the editor on by itself.

Set the browser source to the layout's width and height. A new layout is 1920×1080. A portrait layout is still one URL. Use that layout's width and height in OBS, for example 1080×1920, with transparency on and custom CSS empty.

**Resolution**, on the editor toolbar, changes the layout you have open. The menu includes 3840×2160 (4K), 2560×1440, 1920×1080, 1600×900, 1280×720, 1024×576, 854×480 (480p), 640×360, and portrait 2160×3840, 1440×2560, 1080×1920, and 720×1280. Custom takes a width and a height from 360 to 3840. The editor asks whether to scale widgets or keep their pixel positions. Alerts fill the new canvas either way. A shared widget moves only on this layout. Other layouts keep their own size. Set the OBS browser source to the new width and height. The editor says so next to the menu. Until the layout editor is on, `/overlay` stays 1920×1080. Percent alert placements follow the open layout. A placement saved in pixels stays at those pixels.

The editor can move, resize, and rotate a widget, snap to a grid, show guides, change layer order, lock, hide, and duplicate. Alerts stay the full canvas and have no resize handles. Number fields set x, y, width, height, and rotation. Arrow keys nudge the selection. **Update the stream while dragging** stays off until you turn it on, so OBS gets the new position when you release the pointer. The canvas is named Overlay canvas. The layer list names each widget, and adds locked or hidden when that is true. Hide, Lock, and Delete are labeled buttons.

**Duplicate layout** saves another layout, up to 32. Moving a widget that is shared across layouts changes only the layout you have open. **Use this position on every layout** is the separate action that writes that position to the others.

#### OBS scenes

The unpinned `/overlay` source shows the layout you have open, until OBS changes the program scene. Connect OBS from the Overlay page. The host starts at `127.0.0.1` and the port at `4455`. **Save OBS connection** stores the password in `obs-websocket.json`. It is not written into the layout file. A host that is not this computer is refused until you check **Allow a host that is not this computer**.

Map a program scene to a layout. **Cut** switches at once. **Fade** is 50 to 500 milliseconds. Studio mode follows the program scene. Changing only the preview scene does not change the layout. If the OBS connection drops, the overlay stays on the last layout.

`?layout=` pins a source to one layout. The first layout's id is `main`, so `?layout=main` stays on Main. A duplicated layout's id is the `id` field in `overlay-layout.json`. A pinned source does not follow scene changes. It stays quiet while the unpinned `/overlay` source is open. That unpinned source owns alert, speech, sound timers, and package sound. If no unpinned source is connected, the oldest pinned source takes the sound, and gives it back when the unpinned source connects, without replaying the current item. The editor preview never owns that sound.

Live OBS testing is still pending. These steps match the app. They have not been checked against a live OBS window.

#### Widgets

The library adds Event list, Goal, Label, Image, Video, Timer, and Now playing. A layout holds up to 32 widgets. Event list starts with follows, subscriptions, cheers, raids, and tips, and the settings choose which kinds to show. Goal has a reset button. Now playing shows the sound timer that is playing. That audio still plays when the widget is missing. Image, video, and sound files are chosen on this computer. Two decorative videos can play at once. A third stays on its first frame until one of the others is hidden or removed.

A label's text and a goal's label can hold a live value, such as `{twitch.game|Offline}`. The layout stores that text. The overlay draws the current value, or the word after the pipe when the desk does not have one. **Insert value** on those two fields inserts `{twitch.game|}` and leaves the cursor between the pipe and the closing brace so you can type the fallback. The menu is grouped into Twitch, YouTube, Kick, OBS, Sound timers, and Combined. **YouTube has no category** is listed and inserts nothing. A line under the field shows the preview the overlay would draw. Chat messages stay as typed.

**Primary platform** sits beside the layout list. It is Twitch, YouTube, or Kick, and a new layout uses Twitch. `{title}`, `{game}`, `{viewers}`, and `{uptime}` come from the one platform that is live. When two or more are live, they come from this platform. When this platform is offline and two others are live, those four show their fallback. `{live}` is `true` when any connected platform is live. A label that must stay on one site uses that site's own key, such as `{twitch.game|Offline}`. YouTube has no category, so `{game}` shows the fallback when YouTube is the platform that fills it. The field is saved on the layout.

Settings → Accounts & connections has **Show subscriber count** while Twitch is on, and **Show member count** while YouTube is on. Both start off. Turning one on, or placing `{twitch.subs}` or `{youtube.members}` on an open layout, shows one line and **Allow**. Twitch says "Twitch will ask to see your subscriber list. Chat keeps working if you say no." YouTube says "YouTube will ask to see your members. Chat keeps working if you say no." Allow starts a login that asks for the usual scopes plus that one. Closing or denying the prompt leaves the saved login where it was. A new token is kept only when it still has every scope the saved token had. The ordinary Twitch and YouTube logins do not ask for these two. A count is read at most once an hour. Turning the switch off stops that read and clears the number. It does not log you out. Until a count exists, the overlay shows the fallback you typed. An empty fallback shows nothing. A known zero shows `0`. If Twitch cannot return a count, the editor says "Twitch did not return a subscriber count." If YouTube cannot, it says "YouTube did not return a member count." A package cannot press Allow.

**Upload font** accepts a `.ttf`, `.otf`, `.woff`, or `.woff2` file, up to 2 MiB, and the library holds 32 fonts. The family name is read from the file. A second file with the same family is refused. The picker lists **System font** first, then the installed families. System font is the default, and there is no box for a CSS font name. The same picker is on a label, a goal, an event list, a timer, now playing, alerts, each chat preset, and the speech card. **Smooth edges** starts on. Turning it off uses a whole-pixel size and turns edge smoothing off. The app ships no font files.

**Export layout** lists the uploaded fonts that layout uses and shows **Include fonts**, unchecked. The note reads: "Include this font file. Only check this if you have the right to give the file to other people. Stream Cleric does not check the license." Leave it unchecked and the zip records each family and leaves the file out. Check it and the zip includes the file and its sha256. A layout that uses no uploaded font skips that step. On import, a family you already have is reused. A bundled file whose sha256 matches is installed, and the confirm screen says "The exporter said this font can be shared: " followed by the family. A family that is missing, with no file in the zip, still imports the layout. Those widgets use the system font, and the editor says "Missing font: " followed by the family and ". Using the system font." A file that does not match its sha256 is refused. **Export widget** does not copy fonts out of the shared library.

**Preview test** sends a chat line, follow, subscription, cheer, raid, tip, redeem, or speech line. **Also show on the stream** stays off, so only the editor preview sees it. The test is not saved as a real event. **Play sounds in the preview** stays off.

#### Packages

**Import package**, **Import folder**, or **Check URL** opens a confirm screen. Check URL needs an https address and its sha256. The screen shows the name, author, license, attribution, files, and hash. Nothing is installed until you choose **Accept**. An empty license stays blocked until you acknowledge it. **Export layout** and **Export widget** write a zip. When the layout uses an uploaded font, **Include fonts** is the step before the save dialog, and it starts unchecked. An installed package runs in a sandbox on the overlay. It cannot reach the network, other widgets, or files on this computer. A layout holds up to 8 of those widgets. A package that reads live values, and a package `fonts` list, are described in [docs/widgets.md](docs/widgets.md).

The app does not ship a registry, a catalog, or a default registry URL. `registries.json` in the config folder is optional. A missing file means there is nothing to check. **Check for updates** compares versions and does not download. **Review update** downloads that zip, checks the sha256, and opens the same confirm screen. A hash that does not match leaves the installed widgets unchanged. There is no package signature and no account.

StreamElements overlay files are not imported. The field and event names a widget author rewrites are in [docs/widgets.md](docs/widgets.md). That note is not a converter.

Overlay has three sub-tabs: Layout, Chat look, and Audio. Audio is the one mixer. The **Speech** slider sets built-in speech on `/overlay`. Gain on the Speech page is added on top, then the page clamps it. An empty speech output device plays only through the overlay. A chosen device also plays the line at full level and does not follow the slider. The **Alerts** slider scales redeem sounds, redeem video audio, and action sounds. 100% keeps each item's own level. Chat beep plays in the app, and its volume is the **Chat beep** slider on Overlay → Audio. With the layout editor on, the speech card is a widget on the canvas. Moving it updates the card position. Card art, font, and colors are on that Speech widget. See [docs/tts.md](docs/tts.md).

Sound timers are a group on the Alerts & Rewards page under On stream. Each one plays one of its files at random, only while Twitch, YouTube, or Kick is confirmed live. The wait after a sound, and the random wait after that, are set in minutes (0.5 is 30 seconds). Live sounds play through `/overlay` (and through `/overlay/alerts` if that source is the one you already added), at the Sound timers volume. That volume is on the Overlay mixer and on the Sound timers group. It does not change redeem alerts, speech, or the chat beep. Test plays in Stream Cleric at the same volume and does not also play on the overlay. The timers are saved in `sound-timers.json`. An older install with no such file loads with none.

Polls is a panel on the Dashboard. Type a question and at least two options, pick 30 seconds, 1 minute, 2 minutes, 5 minutes, or a custom time, and press Start. Viewers vote with `!a`, `!b`, and so on. Twitch, YouTube, and Kick count together. One person has one vote and can change it by typing another option. The panel shows the counts, the percentages, and the time left. End poll shows the winner. Cancel discards the poll. A tie names every option that shares the top count. Recent polls can be run again. Announce in chat starts on. The bot account posts one message when the poll starts and one when it ends, when a bot account is connected. Show real-time graph starts on, next to Start, and stays available while the poll runs. Horizontal bars is the default. Vertical bars and a pie chart are the other choices, on the Poll widget under Overlay → Layout. Uncheck the graph to hide it on `/overlay`, including during the few seconds the winner stays up. Add Poll in the overlay editor to place the graph. A new Poll widget starts in the bottom-left corner. A layout that already has one keeps that spot. Until a Poll widget is on that layout, the graph uses the same corner. The choice to announce, the graph, the style, and the recent polls are saved in `polls.json`. An older `polls.json` still loads.

## Assistants

Settings → Integrations → Assistants lets a program on this computer read the stream and, when you allow it, act on it. The address is `http://127.0.0.1:<overlay port>/mcp`. The overlay port is 4777 unless you changed it. Nothing answers until **Allow an assistant on this computer** is on.

Generate a token on that screen. It is shown once. Category grants, **Act without asking**, and **Don't ask for this** are checkboxes on that token. You do not edit the token file.

Reads need no confirmation. They cover the stream status and live values, stream info and category search, recent chat and events, layouts and the overlay settings, actions, redeems, sound timers, event alerts, speech settings and character voices, Ask profiles and memory, the bot's commands, timers, hooks, and link state, polls, app settings and update status, blocked terms, highlights runs and their files, selections, proposals, reviews, and settings, and the audit log. Three reads need a grant: the unban request queue needs Moderation, Ask memory needs Speech, and the assistant audit log needs Safety. No read returns a token, a password, a webhook address, a file path, or a model API key; credential values cross as set or not set.

Live tools ask in the app before they run: post in chat, speak aloud, show a layout, test or turn on or off a redeem, run or turn on or off saved actions, start, end, cancel, rerun, or announce a poll, show or hide the poll graph, test a hook, an alert, a shoutout clip, or an Ask profile (the Ask test is text only, so nothing is spoken or posted, and the token needs its speech grant to run it), run a saved bot command or one of the bot's built-in commands as the bot, press a widget button, reset a goal, set a widget timer, and start, cancel, retry, review, render, or generate thumbnails for a highlights run while it is a draft or in review. Pinning and unpinning a Twitch message do not ask, because they are reversible. Local tools do not ask: test a sound timer, skip speech, skip the alert that is playing, clear the alert queue, mark a highlight, and stop all actions. They are still listed under Recent assistant actions.

Running a bot command (`bot_command_invoke`) takes one platform, a command name or alias, and an optional argument. The bot runs it the way it runs a line from chat, with a viewer's permissions: nothing runs that needs mod, VIP, subscriber, or streamer rights, the command's cooldowns apply, and the moderation commands (`!timeout`, `!ban`, `!unban`, `!permit`) never run through it, so use the moderation tools for those. The reply posts as the account the bot is set to post as on that platform, which is the channel's own account where the bot is set to post as the channel, and on Kick. The confirmation names that account. The bot's chat filters apply to the argument in check-only form: a line a filter would catch is refused and nothing is deleted, timed out, or banned. The argument cannot contain a web address, a file path, a control character, or start with `!`, `/`, or `.`. The answer says what became of the command: it ran (with the lines that posted), it is on cooldown (with the time left), it needs a higher level, a chat filter would have caught it, or the command is unknown or turned off. Each attempt is signed with the assistant's label in Bot activity on the Bot page.

Moderation, channel edits, and deletes stay hidden until that token's category is on, and each of those still asks until **Don't ask for this** is on for that category. The other guarded tools create and edit actions, bot commands and timers, sound timers, event alerts, redeems, overlay layouts and scene maps, speech and Ask profiles, the allowlisted app settings, the shared blocked-word list, the highlights selections, titles, review decisions, thumbnail choice, export, and publish. Each is hidden until its category grant is on and asks first unless that category's **Don't ask for this** is on.

**Act without asking** skips the confirmation for live tools and for every granted category. Two more boxes let an assistant post in chat as you, and use new webhook addresses in saved actions; each explains the risk under it, and both are off by default. Logout, reading token files, installing a package, and changing the OBS program scene are refused. The token is never written to Stream Cleric's files or logs. The catalog holds 39 read, 8 local, 31 live, and 56 guarded tools, plus the two Ask-session tools and 12 resources.

The settings read leaves the Twitch client id, the Kick relay address, and the chime file path out (the two credentials as set or not set), and the update status read never starts a check.

**Ask can be answered by your agent.** An Ask character answers with a direct model connection by default, and that stays the recommendation: it is the quickest answer and needs no assistant. To let your agent answer instead, turn on that token's Ask grant, then open On stream → Voice → Ask, edit a character, and under **Who answers** choose **My agent answers**. The page shows the warning at that choice: answers route through your agent, so expect roughly 30 seconds between question and spoken answer. Each question is offered to every connected assistant that holds the Ask grant, and the first reply is the answer. A question lapses 60 seconds after it is offered. Nothing plays after that: a reply that arrives later is refused and appears under Recent assistant actions, and the lapse is kept in the Ask history file (`ask-history.json`). With no assistant connected, the question simply waits out the same 60 seconds. The Ask test (`ask_test`) works the same way on such a character and returns the answer as text, so you can time your agent before going live with it; it needs the token's speech grant as well as its Ask grant, because the test uses the character's stored memory. Choosing who answers is yours in Settings: no assistant tool can set it.

Recent assistant actions keeps up to 1,000 of those calls, newest first. A read of recent chat or of recent events is listed too, since both show what viewers typed. When the list is full, those reads are dropped first, the oldest first, so that a long run of reads never pushes an action out. Choose **Show detail** on a row to see the full call, the error, and what the call changed. You can filter the list by token, tool, outcome, or session. Export saves the whole list, with every detail, as JSON. Clear removes them.

An assistant that only speaks on its standard input can run `scripts/mcp-stdio.mjs` from a checkout of this repo. The script does not listen. It forwards to the address above. Set `STREAM_CLERIC_MCP_TOKEN` in the environment, or `STREAM_CLERIC_MCP_TOKEN_FILE` to a file that is mode `0600`. Do not pass the token as an argument. Set `STREAM_CLERIC_MCP_PORT` when the overlay port is not 4777.

```json
{
  "mcpServers": {
    "stream-cleric": {
      "command": "node",
      "args": ["scripts/mcp-stdio.mjs"],
      "env": {
        "STREAM_CLERIC_MCP_TOKEN": "the token Settings showed once",
        "STREAM_CLERIC_MCP_PORT": "4777"
      }
    }
  }
}
```

That block belongs in the assistant's own config. The token stays in the environment. It is not written into Stream Cleric's files.

## Build from source

Node.js 22 and Python 3. Python's standard library resizes the PNGs in `build/brand` during the build. No image library is required. The first package step needs network access so Electron can download.

```bash
npm install
npm test
npm run lint
npm run build:appimage
npm run build:win
npm run build:mac
```

`npm run lint` checks the TypeScript, React, and Electron sources for problems typecheck does not catch. `npm run build:appimage` writes `release/StreamCleric-0.49.0.AppImage` on Linux. `npm run build:win` packages the unsigned x64 NSIS installer on Windows. `npm run build:mac` packages the unsigned Apple Silicon DMG on macOS. `npm run dev` starts Vite and Electron from source. Tests do not contact Twitch, YouTube, Kick, or Rumble.

After an AppImage build, `./scripts/install-local.sh` copies it to `~/Applications/StreamCleric.AppImage` and writes `stream-cleric.desktop`.

How the desk and the bot share code is in [docs/architecture.md](docs/architecture.md).

## Self-host the bot

The desktop app can keep the bot on the same computer, or control one bot on a server you run. Bring your own domain and OAuth apps. See [docs/self-hosting.md](docs/self-hosting.md).

`deploy/fly` is an optional Fly.io example: one small machine in Ashburn, app name `stream-cleric`, volume `stream_cleric_bot_data`. Nothing in that folder is deployed by this repository. See [deploy/fly/README.md](deploy/fly/README.md).

## Hosted by Cantrip Labs

Stream Cleric is made by [Cantrip Labs](https://cantriplabs.com). A hosted version is launching soon: the bot runs for you around the clock, and the highlights builder can run on Cantrip's machines instead of yours. The desktop app stays free and open source either way, and self-hosting it costs nothing. See [streamcleric.com](https://streamcleric.com) for the app and [cantriplabs.com](https://cantriplabs.com) for the company.

## License

Stream Cleric is free software licensed under the GNU Affero General Public License v3.0 only. See [LICENSE](LICENSE).

Contributions are welcome through pull requests. See [CONTRIBUTING.md](CONTRIBUTING.md).
