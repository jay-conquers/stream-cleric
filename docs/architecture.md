# Architecture

Stream Cleric is two programs that share one chat model.

The **desk** is the Electron app. It reads chat, shows the window, and serves the OBS overlay. The **bot** is a plain Node service. It can run inside the desk or on its own (Docker, `packages/bot`). Commands, timers, filters, quotes, and hooks live in the bot. The desk talks to a bot that is in-process or to one you host, over the same HTTP API.

```
src/main        Electron main process: window, IPC, chat sockets, overlay server
src/preload     the narrow bridge the window is allowed to call
src/renderer    the React window
src/shared      code both the desk and the bot may import
packages/bot    the headless bot: config, command engine, HTTP API, portal
```

`packages/bot` does not import `src/main`, `src/renderer`, or Electron. `src/shared` does not import those at runtime either. The window does not import Electron or the main process. `tests/architecture.test.ts` keeps those three rules. A type-only import of the bot snapshot into `src/shared/api.ts` is the IPC contract and stays a type.

The desktop updater lives in `src/main/app-updater.ts`. It is the only file that imports `electron-updater`, and the only file that calls `checkForUpdates`. `src/main/update-session.ts` decides when that call, a download, or a restart is allowed. `src/shared/app-update.ts` compares versions and builds the Settings screen. That file does not import Node. The headless bot and the relay do not import any of those modules, and their Docker images do not install `electron-updater`. Settings stores `updateCheck`, the on/off switch for the one startup check. The updater does not read a feed URL from `settings.json`. A connected OBS stream or recording is part of that live check. When the socket is down, Settings says OBS was not checked, and a platform that is live still blocks the buttons. Linux keeps one `StreamCleric.AppImage.previous`. Windows names the previous release and opens that GitHub page. The app does not download that exe. The tag workflow refuses Windows publisher verification, a macOS zip, and an Ed25519 manifest key until Cantrip Labs LLC holds the certificates. macOS stays a manual DMG. A stable tag is published by `.github/workflows/release.yml`. Pull requests and pushes to main do not publish.

## Chat platforms

A platform is a `ChatPlatform` (`src/shared/platform/types.ts`): connect, send, delete, timeout, ban, unban, look up a user, and report whether the channel is live. Incoming chat is a `NormalizedChatMessage`. Twitch, YouTube, and Kick each have an adapter in `packages/bot/src/platform/`. `PlatformRegistry` lives in `src/shared/platform/registry.ts`. The desk's `DeskPlatform` shape is `src/shared/platform/desk.ts`. The desk registers Twitch, YouTube, and Kick in `src/main/runtime-core.ts`. Starting the app and sending a chat line walk that list. Twitch IRC, EventSub, and the YouTube page reader stay behind those adapters. The page reader lives in `src/shared/youtube/page-reader.ts`. Kick chat is not a socket on Kick's side. A relay (`packages/relay`) checks Kick's webhook signature and forwards the event. The desktop and the bot both connect out to that relay. See [kick-relay.md](kick-relay.md).

`BotService` extends `BotChat`, which extends `BotEditing`, which extends `BotState`. The `BotState` constructor registers a Twitch adapter, a YouTube adapter, and a Kick adapter on `PlatformRegistry`. Chat, timers, moderation, login, and the snapshot walk that list. The adapters implement `BotPlatform` (`src/shared/platform/bot-platform.ts`), which extends `ChatPlatform`. Commands and filters ask `targetsPlatform` for the saved target string.

### Adding a platform

1. Implement `ChatPlatform` for the new site. Keep tokens and HTTP in the adapter. Do not log a token, a client secret, or a URL that still has its query string.
2. Register it next to the Twitch, YouTube, and Kick adapters in the `BotState` constructor. Snapshot cards, timers, and chat already walk the registry.
3. Extend `PlatformTarget` in `src/shared/platform/target.ts`. Today a saved target is `"twitch"`, `"youtube"`, `"kick"`, `"all"`, or a pair such as `"twitch+kick"`. An unknown value loads as `"twitch"`. Adding another site changes `bot.json`. Ship that with `normalizeBotFile` and a golden file under `tests/fixtures/config/` so an existing config still loads.
4. Add the checkbox in the bot window. `targetFromChecks` and `checksFromTarget` map the Twitch, YouTube, and Kick checks onto that stored string.
5. If the desk should show the chat, add a reader that emits `NormalizedChatMessage` and a send path. The bot adapter and the desk reader can share the protocol code in `src/shared`.
6. If the site only delivers events to a public webhook, receive them in the relay and forward them on the existing socket. Do not open a public port from the desktop app.

Kick is wired that way. Rumble and TikTok can follow the same steps. Nothing in this tree speaks to them yet.

## Bot config and engine

`packages/bot/src/config.ts` loads and normalizes `bot.json`: commands, timers, filters, quotes, hooks, thanks, and shoutouts. `packages/bot/src/engine.ts` decides what one chat line does and when a timer is due. `packages/bot/src/model.ts` re-exports both, so either import path works. The golden files in `tests/fixtures/config/` are that contract.

## Saved files

The desk and the bot share one config directory (`~/.config/stream-cleric` on Linux). Secret files are mode `0600` on Linux and macOS. The bot's own API key, Twitch tokens, and YouTube tokens are separate files from `settings.json`. Kick login, the Kick app, and the relay secret are `kick-tokens.json`, `kick-client.json`, and `kick-relay.json`. See the README for paths on Windows and macOS and for what Import can read. Import previews first. A StreamElements JWT or Nightbot token used there is not written down. `settings.json` still keeps `autoImportFirebot` so older files round-trip; startup does not read a Firebot folder. The headless `POST /api/import/streamelements` route uses a JWT for that read and does not store it. A saved alert-media folder is left as it is. The README lists the default folder and the copy from the previous location.

## Desk tabs

The top bar is Chat, On stream, Bot, and Channel. Chat opens the live chat and is highlighted while that view is open. Escape returns to Chat. On stream opens a second row: Channel points, Background sounds, Overlay, Speech, Ask, and Actions. Actions is on that row only while Run actions is on. Chat cannot be hidden. Settings is the gear and stays in the bar so a hidden panel can be turned back on. Settings lists Accounts, Chat, Look, Updates, and More. There is no Save settings button. Safe fields save when you leave them. The choice of hidden panels is `tabs.hidden` in `settings.json` (`src/shared/desk-tabs.ts`). A file with no `tabs` key shows every panel. A saved list that names Chat shows Chat. Channel is where the YouTube card opens YouTube Studio. The message sound's output device is Settings → Chat.

Hiding a panel removes its button. If that panel is open, the desk returns to Chat. The bot, platform connections, and overlays keep running. The headless bot does not read `tabs`.

A sound redeem stores one path in `filePath`. Several paths also set `filePaths` (the full list, `filePath` first). A single file omits `filePaths`, so an older `redeems.json` still round-trips. Each live redeem and each Test picks one file that is on disk. The alerts page requests `/overlay/media/<rewardId>?job=<jobId>`, and that request serves the file chosen for the job. A request with no job id still serves `filePath`. The `alert-play` frame is unchanged.

Background sounds are a page under On stream, saved in `sound-timers.json` next to `settings.json`. Each timer has its own on/off switch, a list of sound files, a delay, and a random min–max. A play picks one file that is on disk. They run only while Twitch (Helix stream info), YouTube (the page reader), or Kick (the signed-in channel identity) is confirmed live. Unknown live status does not play. Going live starts the delay, then the random wait. Going offline cancels a pending wait and stops a clip that already started, in the desk and on the overlay. That sound does not play later. Switching a timer off or deleting it stops that timer's clip and leaves any other timer, redeem, action, or speech audio running. Quitting stops the same Sound Timer clips. A live sound is sent on `/ws/alerts` at the Sound Timers volume and played by its own audio element on `/overlay` and on `/overlay/alerts`. That volume does not change redeem, action, or speech playback. Test plays in the window at that volume and is not sent to the overlay.

The combined `/overlay` page is the one OBS browser source for chat, alerts, and speech. OBS keeps that source's fader. The Overlay page has one mixer for chat beep, alert audio, speech, and background sounds. Alert audio is redeem sounds, redeem video audio, and action sounds. The alerts page multiplies those by the slider in `overlay-audio.json` (missing means full volume, so older setups stay the same). The `alert-play` frame is unchanged. Speech audio and its text card are in that page. A custom card image, font, and placement are saved in `tts.json`. With no image and the default placement, the card is the plain white line. `/overlay/tts` is an optional extra and is not required. `/overlay/chat` and `/overlay/alerts` stay as they are. A reward this app created can be edited here. Channel points is also hidden while Twitch is off in the platform picker. Turning Twitch off does not add that panel to `tabs.hidden`. Turning Twitch back on shows Channel points again, unless the user hid it under Settings → More → Panels. Delete on a reward this app created removes it on Twitch and from the app. Delete on any other row removes it from the app only. Those Twitch ids are stored in `redeems.json` and stay off the list after refresh or import until Show again.
