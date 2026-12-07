# Changelog

## Unreleased

## 0.19.1

Dec 7, 2026. Overlay layouts, live values, and fonts you upload.

- 0.19.0 was never published because the Windows release build failed.
- The Overlay tab can turn the layout editor on for the existing `/overlay` source. Widgets can be moved, resized, and rotated. An OBS program scene can switch layouts. A package is installed only after the confirm screen, and it runs in a sandbox with no network.
- A label or a goal label can show `{twitch.game|Offline}` and the other values the desk already has. Twitch subscriber count and YouTube member count stay off until you allow them in Settings.
- Upload a TTF, OTF, WOFF, or WOFF2. The picker starts at System font. Exporting a layout includes those font files only when Include fonts is checked. A missing font uses the system font and says so.
- Linux and Windows can check GitHub Releases from Settings. Download and restart wait for a click, and both stay off while a channel is live or a connected OBS output is streaming or recording. macOS stays a manual DMG.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.19.1`. An Intel Mac build is not produced.

## 0.18.0

Dec 6, 2026. Internal names now match Stream Cleric.

- Config, Electron window data, and the default alert-media folder use the Stream Cleric paths. The first launch copies the previous folders (`rascal` / `Rascal`, and `Rascal-Assets`) and leaves them in place. The copy does not run when the new folder already exists, and it does not print file contents.
- `STREAMCLERIC_` is the environment prefix. `RASCAL_` is still read when the new name is unset or empty. The new name wins when both are set.
- The app id is `app.streamcleric.desktop`. The executable, desktop file, and window class are `stream-cleric`. The window loads `stream-cleric://`.
- Chat hooks sign the body as `X-Stream-Cleric-Signature` and also send that value as `X-Rascal-Signature`.
- The overlay port stays 4777 and the bot portal port stays 4788.
- A Sound Timer clip stops when the desk goes offline, the stream ends, that timer is switched off or deleted, or the app quits. It stops in the desk and on the alerts overlay. Redeem sounds, speech, and other audio keep playing.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.18.0`. An Intel Mac build is not produced.

## 0.17.0

Dec 2, 2026. The desk is now Stream Cleric, and speech runs in the app.

- The app is now called Stream Cleric. The window, logo, and icons use that name. Light and dark themes use blue and gold. Installers are named `StreamCleric-<version>`. Settings, the custom protocol, environment variables, and the other internal ids kept the names from before this release.
- The top bar starts with Chat. It opens the live chat and stays highlighted while that view is open. Clicking the tab that is already open still returns to Chat. The speech page heading is Text-to-speech. The tab stays TTS.
- A long name stays inside the moderation menu, including the ban confirmation.
- Approve and Reject on a held speech line use the id the queue sent, including a numeric id.
- Redeems can be deleted. A reward this app created is removed on Twitch and from the app. Any other row is removed from the app only, and stays off the list after refresh until you choose Show again.
- Built-in speech is the default. It downloads Piper for this computer on first use, checks the official archive, and lists voices to download, preview, and delete. Saved slider values stay until they are reset to the voice file. Thank-you wording can be edited, and each trigger can be limited to Twitch, YouTube, or Kick. A channel-point reward can read the viewer's text. System voice can write a wav on Windows. The queue stays available when the desktop voice setup is not.
- Speech can run inside the app with Piper, a system voice, or espeak-ng. The combined /overlay page plays the audio and shows the text card at the top. /overlay/tts is an optional extra page. An external TTS service over HTTP remains available, and a one-time banner offers the switch. Thank-you lines stay off until each one is selected. Cheers and Super Chats need a minimum amount. Mods can skip or clear from chat, and held lines can be removed, approved, or rejected.
- Built-in speech can read a thank-you for a follow, subscription, raid, cheer, channel-point redeem, or Super Chat. Gifted subs from the same person are read as one line. A YouTube membership is not read as a new subscriber. The subscriber's message can be read with the line.
- A Twitch shoutout clip is not played from the clip list. That list has a page address and a preview image, not a video file.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.17.0`. An Intel Mac build is not produced.

## 0.16.0

Internal groundwork for a future web dashboard, and a portal permission change.

- Each desk keeps its own engines, file notices, and alert files. The window talks to the desk through one client. Overlay pages can take a base path. The desktop path is empty, so existing OBS browser sources stay as they are.
- In the bot portal, the channel owner can change hooks, export or import, and log the bot account in or out. A moderator can edit commands, timers, quotes, and filters, and can view the bot. The desktop admin token is unchanged. A moderator who used those owner routes before is now refused. A portal login survives a restart for 12 hours.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG. An Intel Mac build is not produced.

## 0.15.1

Import, and one overlay address for chat and alerts.

- Settings → App has one Import. Paste a Nightbot, StreamElements, Firebot, or Stream Cleric export, preview it, then confirm. Nothing is written until you confirm. Commands, timers, and redeem files you already saved stay as they are.
- Twitch channel point rewards can be read with the login on this desk. Each one is saved as a redeem with no sound or video. Twitch does not include those files, and this does not create actions.
- A StreamElements JWT or a Nightbot token is used for that one read and is not saved. The headless import route works the same way. Startup no longer reads a Firebot folder.
- `/overlay` shows chat and alerts in one OBS browser source. `/overlay/chat` and `/overlay/alerts` stay as they are. `?layer=chat` or `?layer=alerts` shows one layer. Alert sound stays in the page, so Control audio via OBS still works.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG. An Intel Mac build is not produced.

## 0.15.0

Actions, and a few desk fixes since 0.14.5. Actions stay off until you turn them on.

- Settings → Alerts has **Enable actions**. It is off on a new install and on an existing one. Turning it on shows an **Actions** tab. Turning it off stops actions and hides the tab. Hiding the tab from Settings → Tabs does not stop them.
- An action runs on an event you pick: follow, subscription, gifted sub, cheer, raid, channel points, YouTube Super Chat and memberships, a chat command, or a tip. Each action can post in chat through the bot, play a sound or a picture or a video on the alert overlay, or call an address you choose.
- Alert clips use the same controls as channel-point alerts: file, volume, length, and, for video, position and size. Sounds play on the overlay, not through the message chime.
- Test plays the current draft on the overlay under the name Test. A chat post happens only if **Allow test** is on. A webhook test sends a real request and does not post the answer in chat.
- Too many actions in one minute turns the feature off and says so under Settings → Alerts. **Turn actions off** stops them immediately.
- The next Twitch login asks for permission to read cheers. A login you already saved keeps working. Cheers keep arriving in chat either way. EventSub cheers are used for actions only after that permission is granted.
- Ko-fi and Fourthwall can notify the relay you already run. Their tokens stay on the relay, not in this window. With actions on, and the relay address and secret set under Platforms, a verified payment becomes a tip action. The same payment is ignored for 48 hours. StreamElements and Streamlabs are not available.
- YouTube's live pill shows people watching now, when you are signed in, instead of the lifetime view count.
- Settings → App can be Dark, Light, or Match system. Dark stays the default.

## 0.14.5

First public release.

- Desktop app for Twitch, YouTube, and Kick: chat, moderation, a chat bot, channel-point alerts, OBS overlays, and a headless bot you can host yourself.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG. An Intel Mac build is not produced. Checksums are in `SHA256SUMS.txt`.
- macOS has the standard application menu (About, Edit, and Window), including Quit (Command+Q) and copy/paste. Linux and Windows have no application menu.
- The Windows taskbar uses the desktop app id.
- The macOS icon includes the 1024 pixel image. The window uses the system font on macOS and Windows, then Noto Sans, Liberation Sans, and DejaVu Sans.
- The message chime can play through a chosen output device. The packaged window allows a blob audio element so the chime's media-element fallback can play.
