# Built-in MCP server

**Status: accepted.** The owner accepted every decision in [Decisions](#decisions) on 7 December 2026. There are no open questions. This document does not change the app.

Read 7 December 2026 against Stream Cleric 0.19.1 (`429d66ec` on `main`). The Model Context Protocol TypeScript SDK docs were read the same day: the v2 package split, stateless streamable HTTP, the stdio subpath, and `createMcpHandler` serving protocol `2026-07-28` plus stateless 2025-era clients.

AGPL-3.0-only. The server is part of the desk. It is not a widget package and it is not a separate license.

## Goal

An assistant running on the same machine can read the stream and drive the desk through MCP tools and resources. The desk already has the operations: the loopback overlay server, the bot HTTP API, the scrubbed event socket, live values, overlay layouts, actions, sound timers, redeems, TTS, and moderation. MCP is a new door onto those calls. It does not add a second chat sender, a second OBS socket, a second action runner, or a public port.

The same document describes Ask AI, a chat command that answers a viewer. The built-in path calls an AI provider with the streamer's own key. A connected MCP client, or a signed webhook, can answer the same command through one pipeline. Jay's `!askjeeves` setup is the migration case. Nothing from that persona ships as an app default.

The door starts closed. A streamer who never opens Settings has no MCP listener behavior beyond the overlay server they already have, and `/mcp` answers 404.

## What already exists

Two programs. The desk is Electron (`src/main`, `src/renderer`). The bot is `packages/bot`, and `tests/architecture.test.ts` forbids it from importing the desk, the renderer, or Electron. MCP stays in the desk. The bot keeps its HTTP API. The desk already calls that API for a line the bot should say.

| Surface | Where | What MCP reuses |
|---|---|---|
| Loopback HTTP | `OverlayServer` in `src/main/server.ts` | Bind is `127.0.0.1` only (`host` is a constant). Default port `DEFAULT_OVERLAY_PORT` (4777) in `src/shared/defaults.ts`. `allowRequest` refuses a non-loopback `Host`. A missing `Origin` is allowed. `Origin: null` and any origin that is not `http://127.0.0.1:<port>` are refused (`src/main/loopback-guard.ts`). |
| Recent chat | `GET /api/chat/recent` | The desk's recent buffer, behind the MCP token check. That check is independent of the MCP master switch: it runs while the switch is on or off. `deskOnly` lines are left out, and the shape is the same redacted, scrubbed, 50-line `chat_recent`. |
| Event socket | `GET` upgrade `/ws/events` | One-way scrubbed `stream-event` and `alert` frames. `scrubPublicText` in `src/shared/event-frame.ts` strips URLs, emails, and paths before a frame is built. |
| Live values | `readLiveValues` in `src/shared/live-snapshot.ts` | Keys in `LIVE_VALUE_KEYS`. Combined `live`, `title`, `game`, `viewers`, and `uptime` follow the layout's primary platform. `youtube.game` and `kick.followers` stay unfilled. The reader scrubs text. |
| Layouts | `showOverlayLayout` and the layout authoring entries on the desk runtime | Shows a saved layout on the overlay the OBS browser source is already pointed at. Since #535 the service can also duplicate, create from a source, rename, and delete a saved layout, and set the scene map; the app had no such operations before, and the four MCP layout tools are their only caller. |
| OBS | `ObsClient` in `src/main/stages/chat.ts` | Read-only: program scene, streaming, recording, already copied into `obs.scene`, `obs.streaming`, `obs.recording`. The client does not send `SetCurrentProgramScene`. |
| Bot chat | `postActionChat` in `packages/bot/src/service.ts` | `POST /api/action-say` with the bot API key (`authorizedLocal` in `packages/bot/src/http.ts`). The desk reaches an in-process bot or a remote one through `RemoteBot` (`src/main/runtime-chat.ts`). Platforms are `twitch`, `youtube`, and `kick`. |
| Desk chat composer | `sendChat` in `src/main/runtime-chat.ts` | The streamer's own accounts. An 800 ms gap, and the platform length caps (Twitch 500, YouTube 200, Kick's own cap). MCP does not call this. A bot line is `postActionChat`. |
| Actions | `ActionRunner` in `src/main/actions/runner.ts`, `actionsTest` | Saved rules in `actions.json` have an `id` (`ActionRule` in `src/shared/actions.ts`). `actionsTest` already walks a rule's steps (sound, alert, and the rest). There is no "run rule id now" method yet. Phase 2 adds one that uses this walker. |
| Redeems | `RedeemImportService` in `src/main/redeem-import-service.ts` | `Runtime` still exposes `refreshRedeems`, `createReward`, `updateReward`, `deleteReward`, `testRedeem`, `skipAlert`, `clearAlerts`. |
| Sound timers | `SoundTimerEngine` in `src/main/sound-timers/engine.ts`: `snapshot`, `saveTimer`, `deleteTimer`, `test` | Test playback stays in the desk. It is not sent to the overlay. A saved timer holds raw file paths, and the snapshot reports each file's path and whether it is on disk. |
| Event alerts | `EventAlerts` in `src/main/event-alerts.ts`: `screen`, `save`, `test` | One saved definition per event kind, the same file the Alerts page edits. `save` normalizes the whole file; `test` normalizes the draft it is handed and plays it on the overlay. |
| Overlay audio | `OverlayAudio` in `src/main/overlay-audio.ts` | Two master volumes, `alerts` and `shoutouts`, 0–1. `setAlertVolume` and `setShoutoutVolume` write the same file the mixer edits. |
| Shoutout clips | `ShoutoutClips` in `src/main/shoutout-clips.ts`: `state`, `test` | The Test button's own entry. It queues a clip by channel login and plays it on the overlay. |
| Polls | `PollService` in `src/main/polls.ts`, `Runtime.pollsScreen` and the other `polls*` entries | One live poll with chat voting, a recent list, an announce switch, and the overlay graph with its saved style. The MCP tools call the same entries `app:polls-*` reaches; no poll logic is repeated in the MCP layer. |
| TTS | `speech.skip()`, `tts.skip()`, shortcut Ctrl+Alt+S | Skip the current line. Pause is the existing speech control. Built-in speech already has Piper, a per-voice model, volume, `gainDb`, a word blocklist, and the on-stream card (`src/shared/tts-builtin.ts`, `#tts-card` in `src/main/redeems/combined-overlay.ts`). The card defaults to the top centre of the overlay (`left: 50%`, `top: 8%`). `cardShow: false` keeps the audio and hides the card. |
| Chat commands | `chat.command` on an action rule (`src/shared/actions.ts`) and chat hooks (`packages/bot/src/chat-hook.ts`) | A hook can POST a command to a program the streamer runs and, if asked, post a short reply. Action webhooks (`src/main/actions/webhook.ts`) time out at 5 seconds and drop the response body. The signature header is `X-Stream-Cleric-Signature`, HMAC-SHA256 of the raw body. |
| Roles | `levelAllows` in `packages/bot/src/values.ts`, YouTube badges in `src/shared/parsers/youtube.ts` | Broadcaster passes every bot gate. Mod passes VIP and sub. VIP passes sub. YouTube badges already include `mod`, `owner`, and `member`. |
| Queue | `enqueueJob` in `src/shared/actions.ts` | When the action queue is full, the oldest waiting job is dropped. Ask AI does not use that rule. |
| Moderation | `moderate` with `ModerationCommand` in `src/shared/moderation.ts` | `delete`, `timeout`, `ban`, `unban`, keyed by the chat message. Timeout seconds stop at `TIMEOUT_LIMIT_SECONDS` (1,209,600). YouTube unban only lifts a ban this session created. |
| Stream title | `updateStream` / `updateStreams`, `StreamEditRequest` in `src/shared/stream-edit.ts` | Title, Twitch game id, Twitch tags. YouTube has no game field. Twitch needs `channel:manage:broadcast`. A missing scope returns the error the desk already throws. |
| Bot commands and timers | Bot HTTP under the local API key | List, save one, delete one, and turn one on or off. Hook rows are listed by name and purpose; a saved hook can be tested or deleted, never created, because creating one takes a URL. The portal cookie session (Twitch login for the bot's own site) is a different door and MCP does not use it. |
| Secrets compare | `secretsMatch` in `src/shared/kick/signature.ts` | SHA-256 both sides, then `timingSafeEqual`. An empty side never matches. |
| Private files | The settings store (`writePrivateJson`, mode `0600`) | Config dir: `$XDG_CONFIG_HOME/stream-cleric` or `~/.config/stream-cleric`, `%APPDATA%\Stream Cleric` on Windows, `~/Library/Application Support/Stream Cleric` on macOS. |

Widget documents stay sandboxed. `WIDGET_CSP` keeps `connect-src 'none'`. An opaque-origin widget may GET its own document and nothing else (`widgetNavigationAllowed`). MCP does not add a widget permission and does not add a widget bridge.

## Where it runs

One desk, one MCP server, on the overlay listener that is already bound to `127.0.0.1`.

`/mcp` is a route on `OverlayServer`. The host check, the origin check, and the widget exception run before the route, unchanged. A client that speaks HTTP from this machine and sends no `Origin` reaches the route. A browser page on another origin, and a sandboxed widget, are refused with 403 before any token is read.

The setting defaults off. While it is off the route is not registered, so `/mcp` is the same 404 as any other unknown path. Turning it on does not open a second socket and does not change the bot's bind address. The bot may listen beyond loopback for a headless install. MCP never follows that bind.

`/api/chat/recent` is the exception to switch-gating. It is token-gated, not switch-gated: any live token qualifies, grants aside, checked against the store on each request, so it works while the setting is off and a revocation takes effect at once. A missing, wrong, or revoked token all answer the same 401 body, `{ error: "Unauthorized" }`. With a valid token the route returns the `chat_recent` shape — `id`, `platform`, `displayName`, `text`, `timestamp`, newest first, capped at 50 — never the raw chat line.

A headless bot with no desk has no overlay, no OBS client, no TTS device, and no desk moderation. v1 does not put an MCP server in `packages/bot`.

### Route inventory

These are the loopback routes this design touches. The MCP master switch changes only `/mcp`.

| Route | Gate | What it answers |
|---|---|---|
| `GET /health` | Loopback host and origin checks | `{ ok: true, service: "stream-cleric", stage: 1, port }`. The stdio shim reads the service name, with no token, to confirm it is talking to Stream Cleric before it presents a bearer. |
| `POST /mcp` (also `GET` and `DELETE`) | Loopback checks, then the MCP bearer; registered only while the switch is on | MCP requests. With the switch off it is the same 404 as an unknown path. |
| `GET /api/chat/recent` | Loopback checks, then any live MCP token. This gate is independent of the MCP master switch. | The redacted `chat_recent` shape. A missing, wrong, or revoked token answers the same 401. |
| `GET /overlay/tts-audio/<id>` | Loopback checks | The speech clip the desk's queue generated for that id. The id is not a filesystem path. It is not an MCP resource, and MCP does not serve audio. |
| `GET /ws/events` (upgrade) | Loopback checks | One-way scrubbed `stream-event` and `alert` frames. Inbound text on this socket is dropped. |

The overlay socket's inbound-write surface is named for what it is: `onClientText` carries `tts-done` from a `/ws`, `/ws/alerts`, or `/ws/tts` page and `overlay-hello` from `/ws/alerts`, and `onLayoutText` carries the layout editor's widget writes from `/ws/layout`. It is the overlay pages' own write surface, not an MCP tool, not a bridge, and MCP adds no message type to it. The `/ws/polls` socket drops inbound text as well.

## Transport and SDK

Streamable HTTP, stateless, on that loopback route.

The assistant is a process the streamer already started. It connects to the running desk. The desk does not speak stdio to the assistant, and the assistant does not launch Electron. Stateless HTTP matches that: each request builds a server, handles one call, and closes. The SDK's `sessionIdGenerator: undefined` is that mode. `DELETE` of a session, if a client sends it, answers 200 and forgets nothing, because there is no session.

The SDK to install, when a later phase writes code, is the current v2 split, not the v1 package name `@modelcontextprotocol/sdk`:

| Package | Role |
|---|---|
| `@modelcontextprotocol/server` | `McpServer`, tool and resource registration. Root entry stays runtime-neutral. |
| `@modelcontextprotocol/node` | `toNodeHandler` (or `NodeStreamableHTTPServerTransport`) so the existing `node:http` server can serve the route. |

No Express, Fastify, or Hono adapter. The desk already has a server. `createMcpHandler` from `@modelcontextprotocol/server` is the handler to wrap: it serves protocol `2026-07-28` and, with the default `legacy: 'stateless'`, also serves a 2025-era client on the same route. That is the compatibility we want. Cursor and other local clients that still send `2025-11-25` keep working. A sessionful 2025 setup is out of scope.

The handler factory builds one `McpServer` per request, named `stream-cleric`, version equal to the app version in `package.json`. Tools are registered in that factory from a plain list, so a test can inspect the list without a socket.

Ask AI notifications are the exception to stateless mode. A token with the Ask grant completes `initialize` on a transport whose `sessionIdGenerator` returns an id. The desk keeps that session in memory: eight at once, and no more than two of them for one token, so one token cannot hold every seat. A token at its two is refused with the same 503 as a full table, and nothing of any other token's is closed for it. A session closes after 30 minutes with no activity. Activity is a call through the session, a question pushed to it, or its GET opening; a GET that stays open is not activity after that, so a client that has gone quiet loses the seat and can initialize again. The client's GET on `/mcp` is the SSE stream. Tool calls that do not need a push still work with no session id. A session is how the desk tells a connected agent that a viewer asked a question. The stdio shim, when it is used for Ask, holds that session open.

A session the desk has closed answers 404 `Session not found` to a request that carries its id. The stdio shim recovers from that without being restarted (#495). It has kept the client's `initialize` request as it arrived, so it sends that again to open a fresh session, lets go of the notification GET it held on the closed session and opens it on the new one, so Ask notifications resume, and sends the refused request again under the new id. The client sees only the answer to its request. A request is recovered once at most: refused a second time, it gets the desk's 404 as it is. A request the client sent with no session id is never recovered. An `initialize` is sent with no session id, because it is itself what opens a session: one the client sends after a desk restart drops the dead id instead of carrying it. A request that finds the session gone and has no cached `initialize` to replay drops the id too, so the next request goes without it rather than reusing one the desk no longer knows.

A stdio shim is a later convenience, not the server. Some assistants only launch a local process and speak MCP on stdin and stdout. The shim is a small Node script that speaks stdio and forwards to `http://127.0.0.1:<overlayPort>/mcp`. It does not listen. The token arrives in the environment (`STREAM_CLERIC_MCP_TOKEN`) or from a mode `0600` file the streamer points at. It is not a command-line argument, because process lists are world-readable on some systems. On Windows the shim cannot verify a file's ACL from Node's mode bits, so it refuses a token file and asks for the environment variable instead. Before it presents the bearer, it reads `GET /health` with no token and refuses a port that does not name Stream Cleric. The desk does not spawn the shim. Phase 3 documents the config snippet. Phase 1 and 2 are usable from any client that can POST to loopback with a bearer token.

The bearer is the `Authorization` header. The token is never accepted in a query string, because URLs end up in logs. The header is stripped before any log line. A missing token and a wrong token both answer 401 with the same empty JSON body. The compare is SHA-256 of the presented secret against the stored digest, then `timingSafeEqual`. An empty presentation never matches. `secretsMatch` hashes both sides, so it is the wrong function once the file holds a digest only: hashing the digest again would not match. The helper is the same shape, one hash.

JSON bodies over 32 KiB are refused before parse. Chat lines are already capped by the platforms. MCP does not need a large body. A JSON-RPC batch body (a JSON array) is refused with 400 before any call is planned: no legitimate client sends batches, and a batch would otherwise get no screening or rate bucket.

## Tools

Names are stable. A tool's required arguments do not change in place. A breaking change is a new name. Adding a tool is a minor server change and needs no protocol bump.

Arguments that name a platform use `twitch`, `youtube`, or `kick`, the same union the desk uses. "All enabled" is the bot's existing platform list on `postActionChat`, not a new fan-out.

Four classes:

| Class | Who can call it | Confirmation |
|---|---|---|
| Read | Any token, once the server is on. Two sensitive reads also need a grant: `unban_requests_list` needs Moderation and `ask_memory_read` needs Speech. | Never |
| Local | Any token | Never. The stream does not hear or see it. |
| Live | Any token | Every call, until this token's opt-out covers it |
| Guarded | Only if this token's category grant includes it | Every call, until this token's opt-out covers it. Hidden from `tools/list` when the grant is off. |
| Ask | Only if this token's Ask grant is on | Never. The tool can only return an answer for a question id the desk offered. Hidden when the grant is off. |

After P2-11 the catalog holds 36 Read tools, 8 Local, 28 Live, and 45 Guarded — 117 in all, plus the two Ask-session tools. (The P2-9 brief's prose said 92; its own class counts, 28 + 8 + 22 + 36, added to 94, and the docs and tests use the real sum.)

### Read

| Tool | Calls | Returns |
|---|---|---|
| `status_read` | Desk connection snapshot | Logged-in platforms, live flags, whether OBS is connected, whether the bot is in-process or remote. No tokens, no user ids beyond what the desk UI already shows as a login name. |
| `live_values_read` | `readLiveValues` | The scrubbed map. Absent keys stay absent. Unfilled keys stay unfilled. |
| `stream_info_read` | The live-value map plus the Twitch stream read's tags | Per-platform title and category exactly as `live_values_read` shows them, plus the current Twitch tags. A value the desk has not read is null; Twitch tags are null before the channel read and an empty list after a read with none. No game ids here; `category_search` supplies those. |
| `category_search` | `Runtime.searchCategories`, the same entry `app:search-categories` reaches | Game and category ids and titles only, so a `stream_update` picks a real game id. One `query`, scrubbed and capped at 100 characters, and an optional `platform`: `twitch` (the default, matching the service) or `kick`. Artwork URLs are dropped. An empty result is an empty list, not an error. |
| `events_recent` | The same scrubbed buffer `/ws/events` broadcasts | Newest first, capped at 50. `stream-event` and `alert` frames after `scrubPublicText`. |
| `chat_recent` | The `/api/chat/recent` buffer | Newest first, capped at 50. `deskOnly` lines omitted. Display names and the message text the desk already shows. No OAuth, no file paths. |
| `unban_requests_list` | The Runtime's pending unban queue, the same state the Safety rail's panel maps | Oldest first. Each row is rebuilt: the queue id, the requester's display name (or login), the request text scrubbed and capped at 500 characters, and when it arrived. No user id, and nothing else the queue holds. This is a sensitive read, so the Moderation grant is required; the tool is hidden without it. |
| `layouts_list` | Saved layouts | Id, name, which one is showing, which OBS scene names map to which layout. |
| `overlay_settings_read` | The saved layout file (`readOverlayLayout`) | The overlay's own settings, rebuilt field by field: the active layout's id and name, its canvas size, the scene map's default layout, transition, fade, and binding count, and the layout count. No widget settings body, no path, and nothing about the OBS connection. |
| `widget_state_read` | The installed package library (`listInstalledPackages`), the app's own registry check, and the saved layout file | One row per installed package (id, display name, version, and state: `installed` or `update available`), and every saved layout's widget instances (id, type, name) with the button fields a widget declares (field id and label). A button's label is the package's own label, scrubbed and capped. No address, no homepage, no license text, no file path, and no settings body. |
| `actions_list` | `actions.json` after the existing normalizer | Id, name, enabled, event kind. Step kinds only (`chat`, `sound`, `alert`, `webhook`, `tts`). No webhook URL, no file path, no chat text. |
| `redeems_list` | `refreshRedeems` | Id, title, cost, enabled, whether a mapping exists, the prompt (scrubbed), and the cooldown in seconds (0 is off). No local media path. |
| `sound_timers_list` | The sound-timer snapshot | Id, name, enabled, interval, and each file as a media reference (`id`, `name`, `exists`). No file path. |
| `event_alerts_read` | The saved alert file (`Runtime.eventAlertsScreen`), the screen the Alerts page reads | One rebuilt row per definition: id, kind, enabled, visual and sound as media references, template, duration, volume, fade, minimum amount, speech and chat flags and templates, platforms, and gift and raid windows. Templates are scrubbed and capped. No path and no URL. |
| `tts_status` | Speech controller | Mode (built-in or external), paused, queue length. No audio bytes and no spoken text. |
| `bot_state_read` | Bot state snapshot the desk already fetches | Command and timer names, enabled flags, cooldowns. No API key, no OAuth, no hook URL, no token file. |
| `hooks_list` | The same bot state snapshot (`bot.hooks`) | One row per saved hook: id, name, enabled, trigger, keywords, reply mode, level, platforms, cooldowns, and whether a secret is stored. No address and no secret. |
| `bot_link_read` | `Runtime.botLink()`, the view the Accounts page reads | `{ mode, serverUrlSet, tokenSet }`: `embedded` or `server`, whether a server address is configured, and whether an admin token is stored. Neither the address nor the token. |
| `polls_state` | The poll screen the Polls page reads (`Runtime.pollsScreen`) | The current poll with its options and vote counts, the recent polls, and the announce, graph, and graph-style settings. Question and option text is scrubbed and capped the way the poll form caps it. No voter ids, and no audience. |
| `settings_read` | The saved settings (`Runtime.settings.load()`), rebuilt field by field | The allowlisted slices, per the bucket table below. `twitchChannel`, `youtubeChannelId`, `overlayPort`, `alwaysOnTop`, `feed`, `sendTargets`, `chatAlert`, `platforms`, `appearance`, `updateCheck`, `optionalCounts`, and `dashboardLayout` are read in full. `twitchClientId` and `kickRelayUrl` are set/not set booleans only. `autoImportFirebot`, `highlights`, `nav`, and `windowBounds` are absent. The chime's local sound path is a path, so it is absent; `chatAlert.soundPathSet` says whether one is saved. |
| `connections_read` | The Accounts page's `ConnectionStatus` and `AuthState`, plus `Runtime.obsConnection()` | Per platform: state, detail, and viewers, plus the sign-in facts (`loggedIn`, login, user id, scopes, missing scopes, client id set) on Twitch and the send account or account name on YouTube and Kick. OBS: host, port, connect flag, allow-remote flag, password set/not set, and the live connected flag. No token, password, or secret value. No OBS scene list. |
| `update_status_read` | The updater's recorded screen (`updateSession.screen()`), the same view `app:update-screen` returns | The running version, mode, phase, the app's own message, whether an update is available and its version, and the startup-check setting. It records no check time, so `lastCheckedAt` is null rather than invented. It never calls check, download, or restart. |
| `blocked_terms_read` | `Runtime.syncBlockedWords()`, the same entry `app:blocked-words` reaches; the single-owner `blocked-words.json` store | The shared blocked-word rows the Safety page shows: each word as the store parses it, with its bot action and timeout, plus whether Bot, Speech, and Ask enforce the list. Capped at the store's own 200 rows. |
| `speech_settings_read` | The speech panel (`Runtime.ttsPanel`), the state the Speech page reads | The built-in speech settings, rebuilt field by field: the mode and engine, the voice pace and noise, every card field (place, size, colours, plate, outline, inset, shadow, badge, progress, motion), the playback device, pronunciations, the line and queue caps and cooldowns, the volume, who may use the command, the bits and Super Chat minimums, the gift window and raid delay, the blocked words and users, the thank-you lines, the spoken templates, which platforms read aloud, and the character-voice engine with its voice id, pitch, pace, rate, device, and precision. The selected voice is its installed id. **The four path fields (`piperBin`, `modelPath`, `cardImagePath`, `characterVoicesDir`) are absent, not blanked.** Every other string is scrubbed, so a stored path or URL cannot leave in one. |
| `character_voices_read` | The same panel's character voices (`characters`) | Whether the character-voice engine is on, the selected voice's installed id (or `""` for the plain voice), and one row per voice in the folder: id, name, and status. The folder, the runtime report, and every model file path are not read. |
| `ask_profiles_read` | The Ask screen (`Runtime.askScreen`), the state the Ask page reads | One rebuilt row per profile: id, name (the command without the `!`), preset, model, whether a base URL and a webhook URL are set, each character (id, name, aliases, scrubbed prompt, speaker, character voice id, model, temperature, answer length, variety, joke chance and hint, cranky, walk-back lines, variables, phrases to avoid, canned lines, blocked answer), and the memory settings. **Both web addresses are set/not set only; their values never cross.** A character's `voiceModel` is a path, so it is not read either. No key material exists in a profile, and a profile row is rebuilt rather than passed through, so an extra key in a file cannot appear. |
| `ask_memory_read` | The Ask screen's per-profile `recall`, the same counts and facts the Ask page shows | The stored memory for one profile (by id): the facts it holds, scrubbed and capped, and how many exchanges it remembers. The app's own read surface counts exchanges and never shows their text, so **the exchange text does not cross here either**. Needs the Speech grant, because the facts are viewer-facing text, and the read is audited. An id that names no saved profile is a real error. |
| `highlights_runs_read` | `HighlightsService.listRuns`, the same run list the Highlights page reads | Every run: id, status, source name, created time, current step and its label, and, for a run waiting on the user's agent, `awaitingAgent`: the steps it waits on and when each started waiting. Absent when no step waits. The recording is named by its file name only, never its path. |
| `highlights_run_read` | `HighlightsService.getRun`, one run's manifest view | The run's full view: id, status, source name, created time, step and detail, heartbeat, the delivery report, and `awaitingAgent` as the runs read shows it. Every artifact path in the report is reduced to its file name. |
| `highlights_sources_read` | `HighlightsService.listSources`, the recordings listing | One row per recording: source id (the first 16 hex of the SHA-256 of the saved path), file name, size, recorded time, and whether signals sit beside it, plus the listing's own cannot-read note. The folder itself is a set/not-set flag, never a value. |
| `highlights_candidates_read` | `HighlightsService.candidates`, the shortlist view the desk reads | One row per candidate: id (derived per run and range), start, end, duration, score, the four reason scores, seeds, a scrubbed transcript excerpt at the engine's own per-candidate bound (`SELECTION_EXCERPT_MAX`, 900), and whether a cached frame exists. No frame bytes, no path. |
| `highlights_selection_read` | `HighlightsService.readSelection` | The run's current ordered picks: start, end, and duration, plus the file's `updatedAt`. |
| `highlights_proposal_read` | `HighlightsService.readProposal` | The proposal artifact: the proposed picks with reasons, the drafted titles and thumbnail lines, the connection label and model recorded with each, and `agent` on each half: `true` when the user's agent submitted it, `false` when a model call wrote it. No endpoint and no key. |
| `highlights_review_read` | `HighlightsService.getReview` | The review view: state, the two title lines, previews and the final reel by file name, both thumbnails by option, the chosen option, the review and render failure lines scrubbed, and `awaitingAgent` as the runs read shows it. No media bytes and no path. |
| `highlights_settings_read` | The saved `settings.highlights` block and the service's resolution of each step's brain | `sourceFolderSet` (the folder value never crosses), `whisperModel`, `autoPrepare`, `selectionBrain` and `titlingBrain` (each `none`, `model`, or `agent`, as the step uses it right now), and the selection and titling model links as a connection id and model. The two offer-seen UI flags are not read. Nothing here is settable in this batch. |
| `audit_recent` | The MCP audit ring | The last entries, already redacted, so the assistant can see what it just did. |

### The settings allowlist

Every top-level key of `Settings` sits in exactly one bucket, and a typed record in `src/shared/mcp-tools.ts` plus the enumerating regression test make a new key unable to arrive without a bucket:

| Bucket | Keys | What crosses |
|---|---|---|
| Read in full | `twitchChannel`, `youtubeChannelId`, `overlayPort`, `alwaysOnTop`, `feed`, `sendTargets`, `chatAlert`, `platforms`, `appearance`, `updateCheck`, `optionalCounts`, `dashboardLayout` | The value, rebuilt field by field. Nested slices go through the app's own normalizers, so a planted extra key cannot survive at any depth. |
| Set / not set only | `twitchClientId`, `kickRelayUrl` | A boolean (`twitchClientIdSet`, `kickRelayUrlSet`). The credential or connection address never crosses. |
| Excluded | `autoImportFirebot`, `highlights`, `nav`, `windowBounds` | Nothing. `autoImportFirebot` is a dead round-trip key. `highlights` has its own read, `highlights_settings_read`, with its own allowlist; it is not a generic settings slice. Nav and window bounds are UI state. |

`chatAlert` is read in full except its one filesystem path (`soundPath`): a path never crosses this surface, so the read carries `soundPathSet` instead, and a write that names `soundPath` refuses with a plain sentence. Its other fields, including the output-device id, cross normally.

The settable set is exactly the full-read bucket. `settings_set` takes one `slice` and one `value`; the planner checks the slice name and the value's shape, then the write rides the app's own entry: `Runtime.updateSettings(asSettingsPatch(patch), "mcp")`, the same method `app:update-settings` calls, so validation and normalization are the renderer's own. `updateCheck` cannot ride that patch (`asSettingsPatch` does not carry it), so it rides the updater's own `setAutoCheck` entry, the one `app:update-auto` reaches; the settings history records that source as `mcp`. Nothing writes the two credential keys, the excluded keys, or `soundPath`. `volumes_set` keeps ownership of the two master volumes (the category-conflict rule), so `settings_set` does not offer them.

### Local

These match buttons that already stay on the desk.

| Tool | Calls | Notes |
|---|---|---|
| `sound_timer_test` | `testSoundTimer` | Plays in the desk. The overlay does not hear it. |
| `tts_skip` | `speech.skip()` or `tts.skip()`, the one the current mode uses | Same as Ctrl+Alt+S. |
| `tts_pause` | `Runtime.ttsCommand("pause")`, the queue command `app:tts-command` sends | Same as the pause button on the Speech page. A line already playing finishes. |
| `tts_resume` | `Runtime.ttsCommand("resume")`, the queue command `app:tts-command` sends | Same as the resume button on the Speech page. |
| `alert_skip` | `skipAlert` | Drops the alert the overlay is playing. A redeem's queue skip is this same tool: `Runtime.skipAlert` reaches the redeem engine's queue skip through the desk seam. There is no separate redeem-skip tool. |
| `alert_clear` | `clearAlerts` | Clears the overlay alert queue. |
| `highlights_marker` | The chat stage's `SessionSignalsRecorder`: `noteEvent(now(), "marker")` | A marker in the open highlights session, at the recorder's clock. Invisible to viewers, like a deck key. No open session is an error, not a silent drop. The result names the session's start; no file path. |
| `actions_panic` | `Runtime.actionsPanic`, the same entry `app:actions-panic` reaches | Stops saved actions and turns them off. No arguments, no dialog: it only stops things. The result states actions are off. |

`tts_skip`, `tts_pause`, `tts_resume`, `alert_skip`, and `alert_clear` change what viewers hear or see for a moment. They sit in Local because they only stop, start, or clear something already in the queue, they match a keyboard shortcut or an on-screen button, and a confirmation dialog would land after the moment passed. The audit line still records them. [Decision 6](#decisions) is this call.

`highlights_marker` is Local for the same reason: a mark has to land at the moment, and a dialog would land after it. It does not need the Highlights grant. A marker only writes into a recording session's signals, so a viewer never sees it, exactly like a deck key.

### Live

Viewers can see or hear the result. The default is an in-app confirmation for every call.

| Tool | Calls | Notes |
|---|---|---|
| `chat_send` | `postActionChat` | The bot posts the line on the platforms the caller names. The desk's own `sendChat` is not used. The bot's existing rate limit still applies. |
| `chat_pin` | `Runtime.pinTwitchMessage`, the same entry `app:pin-twitch-message` reaches | Pins one Twitch message. `messageId` is required; `durationSeconds` is absent (pin until unpinned, the app's null) or a whole number from 30 to 1,800 seconds, the Helix pin path's own window. Pinning is reversible and low-stakes, so it never opens a dialog. Twitch-only; there is no platforms argument. |
| `chat_unpin` | `Runtime.unpinTwitchMessage`, the same entry `app:unpin-twitch-message` reaches | Unpins one Twitch message by its `messageId`. Also always runs without a dialog. |
| `tts_speak` | `Runtime.ttsInject`, the same entry `app:tts-inject` reaches for the Speech page's manual test line | Speaks one line through the queue. `text` is required; `name` optionally chooses one saved voice or persona from the speech panel's own list. The text gets chat_send's cap and refusal rules, and is scrubbed before it is accepted, so the confirm sentence, the audit, and the inject seam carry the same line. The cap is 500 characters, the external inject client's own cut and chat_send's cap; the built-in engine still applies its saved `maxChars`. An unknown name is a clean error that may list the saved names. The confirm sentence names the chosen voice, or the default voice. |
| `layout_show` | `showOverlayLayout` | Switches the layout on the overlay source. It does not change the OBS program scene. |
| `redeem_test` | `testRedeem` | The existing Test path, which can play on the overlay. |
| `redeem_set_enabled` | `Runtime.updateReward`, the same entry `app:redeems-update` reaches | Turns one channel reward on or off. One `id` and one boolean `enabled`. The reward must exist and be one the app created before the dialog, and that is checked again at dispatch. The result names the reward and its new state. |
| `action_trigger` | New desk method over the `actionsTest` step walker | Runs one saved rule's steps now. A webhook step, a chat step, and an alert step all run if that rule has them. The tool does not accept a raw rule body, so a client cannot invent a webhook URL. |
| `polls_start` | `Runtime.pollsStart`, the same entry `app:polls-start` reaches | Starts a chat poll from the same draft the Polls page sends: `question`, `options` (two to eight), and `durationSec` (5 to 3,600). The service's own bounds are checked in the planner; question and option text gets `chat_send`'s URL and path refusal and is scrubbed and capped at 140 and 80 characters. Viewers vote with `!a`, `!b`, and so on. |
| `polls_end` | `Runtime.pollsEnd` | Ends the running poll, closes voting, and shows the winner. No arguments. |
| `polls_cancel` | `Runtime.pollsCancel` | Cancels the running poll without announcing a winner. No arguments. |
| `polls_rerun` | `Runtime.pollsRerun` | Runs one poll from the recent list again with the same question, options, and duration. One `id` argument. |
| `polls_announce` | `Runtime.pollsAnnounce` | Turns the poll start and end announcements in chat on or off. One boolean `on`. The announcement text is composed by the app from poll state, never from the caller. |
| `polls_graph_show` | `Runtime.pollsShowGraph` | Shows or hides the live poll graph on the overlay. One boolean `on`. |
| `actions_set_enabled` | `Runtime.actionsSetEnabled`, the same entry `app:actions-enabled` reaches | Turns saved actions on or off. One boolean `enabled`. The result names the new state. |
| `event_alerts_test` | `Runtime.testEventAlert`, the same entry `app:event-alerts-test` reaches | Loads the saved definition and plays it as the draft the Alerts page's Test button sends. The overlay must have a page open; the desk's own refusal surfaces. Live because viewers see and hear it. |
| `shoutout_clips_test` | `Runtime.testShoutoutClip`, the same entry `app:shoutout-clips-test` reaches | Queues a test clip for one Twitch channel login. The desk's own answer surfaces (queued, duplicate, full, cooldown, or the overlay being closed). Live because a clip plays on the overlay. Shoutout settings saves are not exposed. |
| `hook_test` | `Runtime.botTestHook`, the same entry the Bot page's Test button reaches | Sends a test request to one saved hook and returns `{ ok, status, ms, detail }`. The detail is the service's own reply or error line after `scrubPublicText`, capped at 120 characters, because the reply comes from an outside service. No address, no secret. |
| `ask_test` | `Runtime.askTestText`, the app's silent Ask test entry (`AskService.testText`) | Runs one Ask profile's ordinary answer pipeline in text only: the saved profile, the named character (or the profile's first), memory, and the model call. It never builds a speech plan, so no TTS is generated, queued, or spoken, whatever the profile's output mode; platform `test` keeps the chat copy off, so nothing is posted. On an agent-backed profile the question is offered to the connected Ask sessions under the 60-second lapse instead of a model call, and the call waits that long at most. The result is the answer text in `text`, scrubbed and capped at the Ask answer bound (2,000 characters, `ASK_ANSWER_CHARS_MAX`). An unknown profile, or an unknown character on a known profile, refuses before the dialog and again at dispatch. Confirmed like every live tool; it has no grant category. |
| `highlights_run_start` | `HighlightsService.startRun`, the same entry `app:highlights-start` reaches | Starts a run on one recording. The argument is a source id from `highlights_sources_read`; the server resolves it against the current listing before the dialog and again at dispatch, and an unknown id refuses without naming a path. Confirmed like every live tool. |
| `highlights_run_cancel` | `HighlightsService.cancelRun`, the same entry `app:highlights-cancel` reaches | Cancels a run whose status is `running`; any terminal run refuses with a plain sentence at both checkpoints. |
| `highlights_run_retry` | `HighlightsService.retryStep`, the same entry `app:highlights-retry` reaches | Retries the step a `failed` or `interrupted` run stopped on; every other status refuses at both checkpoints. Completed steps are skipped by the app's runner. |
| `highlights_review_start` | `HighlightsService.startReview`, the same entry `app:highlights-review-start` reaches | Moves a run from review `draft` to `in-review` and renders its previews. The optional reel and VOD title lines are scrubbed and capped at 200. A run with no picks or a review already started refuses. |
| `highlights_review_render` | `HighlightsService.renderFinal`, the same entry `app:highlights-review-render` reaches | Runs the final render. **Only review `approved` is accepted**; every other review state refuses at both checkpoints. That check is the D4 gate, and no tool routes around it. |
| `highlights_thumbnail_generate` | `HighlightsService.generateThumbnails`, the same entry `app:highlights-thumbnail-generate` reaches | Generates the two thumbnail options from the two title lines. There is no logo path on this surface: the app renders without a logo when none was chosen, which the description says. Equal lines refuse. Picks are required; the review state is not otherwise constrained. |
| `widget_button` | `Runtime.pressOverlayWidgetButton`, the same entry `app:overlay-widget-button` reaches | Presses one button a package widget declares. One `widgetId` and one `fieldId`; the widget must be on a layout and the field must be one of its declared `button` fields, checked before the dialog and again at dispatch. The confirm sentence names the widget and the button's own label. Confirmed like every live tool. |
| `overlay_goal_reset` | `Runtime.resetOverlayGoal`, the same entry `app:overlay-layout-goal-reset` reaches | Resets one goal widget's progress to zero. One `widgetId`; the widget must be on a layout and must be the goal widget, or the desk's own sentence is the refusal. The confirm sentence names the goal and says its progress starts again from zero. |
| `overlay_timer_set` | `Runtime.commandOverlayTimer`, the same entry `app:overlay-layout-timer` reaches | Sets one timer widget's state. One `widgetId` and one `command`: exactly `start`, `pause`, or `reset`, the three words the IPC entry takes. It does not set a duration. An uptime timer is refused, because the engine ignores every command for it. The confirm sentence says what the timer will do. |

### Guarded

Hidden from `tools/list` until the token's category grant is on. Still confirmed one call at a time until the opt-out covers that category.

| Tool | Category | Calls |
|---|---|---|
| `moderate_delete` | Moderation | `moderate` with `delete` |
| `moderate_timeout` | Moderation | `moderate` with `timeout` and seconds inside `TIMEOUT_LIMIT_SECONDS` |
| `moderate_ban` | Moderation | `moderate` with `ban` |
| `moderate_unban` | Moderation | `moderate` with `unban`. YouTube still only lifts a ban this session created. |
| `unban_request_resolve` | Moderation | `Runtime.resolveUnbanRequest`, the same entry `app:resolve-unban-request` reaches. One `requestId` from `unban_requests_list`, a `decision` of exactly `approved` or `denied`, and an optional `resolutionText` of at most 500 characters, Twitch's own cap. The request must still be pending before the dialog and again at dispatch. The confirm sentence names the requester when the queue still has the row. |
| `shield_set` | Moderation | `Runtime.setShieldMode`, the same entry `app:set-shield-mode` uses. One boolean `active`. The result reports the Shield Mode state Twitch reports after the change. |
| `stream_update` | Channel | `updateStream` / `updateStreams`. Title, Twitch category, Twitch tags. |
| `chat_send_self` | Channel | `Runtime.sendChat`, the streamer's own send path (`app:send-chat`). One `text` and one `platforms` list, validated exactly like `chat_send`. The destination booleans are explicit, so the message posts only on the named platforms, under the signed-in accounts rather than the bot's. Confirmed like a guarded tool, unless the token's Settings allowance "post in chat as you" is on: then the dialog is skipped for this tool only, the call keeps its guarded class and bucket, and the audit still records it with `confirm: skipped`. |
| `redeem_create` | Channel | `Runtime.createReward`, the same entry `app:redeems-create` reaches. One `title` and one `cost`, plus an optional `prompt` and `cooldownSec`, the fields the app's create form takes. The title is scrubbed and capped at 45 characters, Twitch's own limit and the Redeems form's `maxLength`; a URL or a path is refused. The cost is a whole number from 1 to 10,000,000, the Helix client's own bound. `prompt` is scrubbed, capped at the editor's 200 characters, and refuses a URL or a path; an empty prompt means the new reward starts with none. `cooldownSec` is a whole number from 0 to 604,800 (7 days); 0 is off. The result names the new reward and says it has no image and starts with no alert behaviour. |
| `redeem_update` | Channel | `Runtime.updateReward`, the same entry `app:redeems-update` reaches. One `id` and at least one of `title`, `cost`, `enabled`, `prompt`, or `cooldownSec`, checked exactly like a create. Only the fields provided are patched. **An empty `prompt` is refused**: Twitch's Update Custom Reward ignores an empty or whitespace-only prompt instead of clearing the saved one, so the app and the tool both refuse rather than report a change Twitch did not make. `cooldownSec: 0` turns the cooldown off (Twitch's update sends the enable flag and the seconds together, as its pair rule requires). The reward must exist and be one the app created (the snapshot's `manageable` flag), and the snapshot's `canManage`/`scopeMissing` flags must allow the edit; all of that is checked before the dialog and again at dispatch. |
| `redeem_delete` | Deletes | `deleteReward` |
| `command_delete` | Deletes | The bot's command delete route |
| `timer_delete` | Deletes | The bot's timer delete route |
| `actions_save` | Bot setup | `Runtime.actionsSave`, the same entry `app:actions-save` reaches. Creates or edits one rule. Strict keys at the rule and step level. A webhook address can reuse one already saved in another rule or in a saved bot hook; a new address is allowed only when the token's Settings allowance for new webhook addresses is on. A sound or alert file is always reuse-only. The check runs before the dialog and again at dispatch (#530, #533). |
| `actions_delete` | Deletes | `Runtime.actionsSave`, with the rule removed. One `id`. The rule must exist before the dialog. |
| `command_save` | Bot setup | `Runtime.botSaveCommand`, the same entry the Bot page's command form uses. Creates or edits one command by name. Only the fields provided change; the server starts from the saved row and passes the full row, so the id, use count, and anything unprovided survive. A reply is required to create and may not contain a URL or a path. A create past `COMMAND_CAP` (400) is refused plainly. |
| `command_set_enabled` | Bot setup | `Runtime.botSaveCommand`, with only `enabled` replaced. The command must exist before the dialog. |
| `timer_save` | Bot setup | `Runtime.botSaveTimer`, the same entry the Bot page's timer form uses. Creates or edits one timer by name, with the same partial-merge discipline. Each line is checked like a reply. The chat engine's schedule fields are never accepted and are preserved from the saved row. The bot has no timer cap, so there is none to refuse against. |
| `timer_set_enabled` | Bot setup | `Runtime.botSaveTimer`, with only `enabled` replaced. The timer must exist before the dialog. |
| `sound_timers_save` | Bot setup | `Runtime.saveSoundTimer`, the same entry `app:sound-timers-save` reaches. Creates or edits one timer. Only the fields provided change on an edit; the waits and files a call leaves out keep their saved values. Waits are minutes (fractions allowed), the unit the window uses. Files are media ids from the reuse universe; a timer with no media is allowed and simply never plays. A create is refused at `MAX_SOUND_TIMERS` (24). The app's own `soundTimerFromInput` and `timerIssue` sentences are the authority. |
| `sound_timers_delete` | Deletes | `Runtime.deleteSoundTimer`, the same entry `app:sound-timers-delete` reaches. One `id`; the timer must exist before the dialog and again at dispatch. |
| `layouts_scene_map_set` | Overlays | `Runtime.saveOverlayScenes`, the same entry `app:overlay-layout-scenes` reaches. Replaces the whole scene map, the UI's own save semantics: `map`, an array of `{ sceneName, layoutId }`, and an optional `defaultLayoutId`. An empty map clears every binding. The stored map's own rows answer a scene name first, then the OBS connection's known scene list; a name in neither is refused by name, and this tool never asks OBS for anything and cannot invent a uuid. Every layout id must be a saved layout, checked before the dialog and again at dispatch. Uuids never appear in arguments, results, confirm sentences, or audit rows. The audit keeps the scene-map rows as `{ sceneName, layoutId }` pairs plus the default. |
| `layouts_create` | Overlays | `OverlayLayouts.createLayout`, a service operation added for this batch. Duplicates a saved source layout under a new id and the caller's name, as one op. One `sourceLayoutId` and one `name`; never a layout body. The new layout is not made active. |
| `layouts_duplicate` | Overlays | `OverlayLayouts.duplicateLayout`, a service operation added for this batch. Copies any saved layout under a fresh id and a derived name ("<name> copy", then " 2", " 3", and so on when that is taken). One `layoutId`. The copy is not made active. |
| `layouts_rename` | Overlays | `OverlayLayouts.renameLayout`, a service operation added for this batch. One `layoutId` and one `name`, trimmed, scrubbed, and capped at 80 characters like every layout name. Renaming the layout that is showing is allowed. |
| `layouts_delete` | Deletes | `OverlayLayouts.deleteLayout`, a service operation added for this batch. One `layoutId`. The layout that is showing and the last remaining layout are refused with the service's own sentences. Its scene-map bindings and a default that pointed at it are removed in the same save, so no dangling binding is left. The confirm sentence says it cannot be undone and what pointed at it. |
| `event_alerts_save` | Overlays | `Runtime.saveEventAlerts`, the same entry `app:event-alerts-save` reaches. Edits one existing per-kind definition; it never creates or deletes one. Partial merge, media as `visualId`/`soundId` from the reuse universe (null clears, absent keeps), and the merged whole file runs through `normalizeAlerts` before the desk save. Template text refuses a URL or a path. The id is the kind. |
| `volumes_set` | Settings | `Runtime.saveAlertVolume` and `Runtime.saveShoutoutVolume`, the same entries `app:alert-volume` and `app:shoutout-volume` reach. One or both of `alertVolume` and `shoutoutVolume`, each a whole percent 0–100, converted to the stored 0–1 at the seam. The audit carries both as percents before and after. This is the first settings write. **P2-9's general settings surface must treat these two fields as already owned by this tool** (the category-conflict rule); it must not add a second writer. |
| `hook_delete` | Deletes | `Runtime.botDeleteHook`, the same entry the Bot page's hook delete reaches. One `id`. The hook must exist before the dialog, and the check runs again at dispatch. |
| `polls_graph_style` | Settings | `Runtime.pollsGraphStyle`, the same entry the Poll widget's style buttons use. One `style` argument, and only `horizontal`, `vertical`, or `pie` is accepted. The result reports the saved style. |
| `settings_set` | Settings | One allowlisted slice per call. `twitchChannel`, `youtubeChannelId`, `overlayPort`, `alwaysOnTop`, `feed`, `sendTargets`, `chatAlert`, `platforms`, `appearance`, `updateCheck`, `optionalCounts`, and `dashboardLayout` are settable; the two credential keys, the excluded keys, and `chatAlert.soundPath` are refused by name. The planner checks the slice and the value's shape, then the write rides `Runtime.updateSettings(asSettingsPatch(patch), "mcp")` (the `app:update-settings` entry) for every slice but `updateCheck`, which rides the updater's own `setAutoCheck` (the `app:update-auto` entry). The confirm sentence names the slice and the change in plain terms, including a port change and a platform being turned off; the overlay port restarts the loopback server immediately. The audit records the named slice's prior and new value through the same redactor as `settings_read`. |
| `blocked_terms_set` | Safety | A whole-list replace of the shared blocked-word list through `Runtime.saveBlockedWords`, the same entry `app:blocked-words-save` reaches. Words are parsed and capped by the store's own `parseBlockedWord` bounds (40 characters each, 200 rows); the optional `bot`, `speech`, and `ask` switches keep their saved value when omitted, exactly as the store's input contract does. Bot, Speech, and Ask project from the one list, so a tool write applies exactly like a page write. The audit records the prior and new lists. |
| `speech_settings_set` | Speech | `Runtime.saveTtsSettings`, the same entry `app:tts-settings` reaches, so every value goes through the app's own sanitizer and `normalizeBuiltinTts`. An allowlisted partial edit: only the fields the call provides change, and every one is checked against the app's own bounds, enum sets, colour shape, font id shape, and list caps before the desk sees it. The settable list is complete against the built-in settings: **every stored field is settable except the four path fields** (`piperBin`, `modelPath`, `cardImagePath`, `characterVoicesDir`), which are refused by name and never settable, **and the five the Speech page cannot save** (`alertMaxChars`, `maxAgeSec`, `maxPlaySec`, `broadcasterExempt`, `alertPerMinute`), which the #455/#462 allowlist drops, so a tool that offered them would silently never save. `characterVoicePrecision` is settable (the field #462 dropped). The character voice is chosen by its installed library id and resolved against the panel's own voice list before the dialog and again at dispatch; an id that is not installed is refused with the same clean answer `tts_speak` gives. The audit records the whole settings row before and after, as `speech_settings_read` shows it. |
| `ask_profiles_save` | Speech | `Runtime.askSave`, the same entry `app:ask-save` reaches. Creates a profile (no `id`, needs a `command`) or partial-merges one by `id`, starting from the saved row so every unprovided field survives. Fields: `command`, `preset`, `model`, `baseUrl`, `webhookUrl`, `memory` (`enabled`, `exchanges`, `facts`, `chars`), and `personas`, an array of character patches (a patch with an `id` edits that saved character, one without adds a character). Persona text is the user's own writing: scrubbed and capped like other public text. **There is no key field**: a key is never an argument, a result, or an audit value, and a call that carries one is refused as an unknown key. A character's `voiceModel` is a path, so it is not a settable key either. **The D3 reuse rule runs on both outbound addresses** (`baseUrl`, `webhookUrl`), server-side, before the dialog and again at dispatch: a non-empty value is accepted only when a saved profile already carries it (the reuse universe is every saved profile's two addresses, including this one's current value). A new address refuses with a sentence naming the Settings remedy and never naming a saved value. Clearing an address is a removal and is allowed. **The `allowNewWebhooks` allowance does not widen this gate** — extending it is the owner's separate decision, and this batch does not wire it. A base URL is only settable on the custom preset; the xAI preset uses the app's own address. The audit records the profile row before and after (both addresses as set/not set) and blanks the two address values in the kept call. |
| `ask_profiles_delete` | Deletes | `Runtime.askDelete`, the same entry `app:ask-delete` reaches. One `id`; the profile must exist before the dialog and again at dispatch. The app's own delete also clears that profile's saved key and webhook secret. The confirm sentence names the profile and says it cannot be undone. The audit records the profile row before and `after: null`. |
| `ask_memory_clear` | Speech | `Runtime.askClearMemory`, the same entry `app:ask-memory` reaches with `clear`. One `id`; the profile must exist before the dialog and again at dispatch. The confirm sentence names the profile and says the stored memory is erased. The audit records the call and the profile id, and **never the memory content**: no before and no after. |
| `highlights_selection_save` | Highlights | `HighlightsService.saveSelection`, the same entry `app:highlights-selection-set` reaches. Replaces a run's ordered picks, named by candidate id and in order; the app stamps `updatedAt`. Every id must resolve against that run's shortlist before the dialog and again at dispatch, and an unknown id refuses with a sentence that names no path. An empty list clears the picks, the app's own save semantics. The review state must still be `draft`, so an approved or previewed cut cannot have its content swapped underneath it. The audit records the prior and new pick id lists. This is the person's manual-edit door, not a proposal: it is gated by neither brain nor park and is not judged by the proposal validators, which govern the two proposal doors. It keeps the artifact honest about authorship: when the saved picks are not the picks of the run's landed selection proposal, that half of `proposal.json` is withdrawn in the same save, so a model or the agent is no longer named as the author of picks they did not choose; a save that keeps the proposal's picks leaves the proposal untouched. |
| `highlights_propose_selection` | Highlights | `HighlightsService.proposeSelection`, the same entry `app:highlights-propose-selection` reaches. It runs the selection step with the brain that step is set to. With a model, the model drafts the starting picks from the shortlist and writes `selection.json` and `proposal.json` only when the reply validates. **It spends the user's model money**, and the confirm sentence says so, naming the resolved connection label and model when the app knows them. With the user's agent as the brain, no model is called: the run parks for the agent, the confirm sentence says so and names no spend, and the result is `parked`. With none, the call refuses before the dialog. The review state must be `draft`. |
| `highlights_titles_draft` | Highlights | `HighlightsService.draftTitles`, the same entry `app:highlights-draft-titles` reaches. It runs the titling step with the brain that step is set to: the model drafts titles and thumbnail lines from the current picks (same spend disclosure), the agent's turn parks the run, and none refuses. Same `draft`-only review state. |
| `highlights_proposal_submit` | Highlights | The agent front door (#539), `HighlightsService.submitProposal` through the desk seam. Submits the agent's work for a step the run is **parked waiting on**: `runId`, `step` (`selection` or `titling`), and the content — the ordered `candidateIds` for selection, or `titles`, `reelThumbnailLines`, and `vodThumbnailLines` for titling, each list at most three lines and each line scrubbed and cut to the artifact's own 120 characters. More than ten picks or more than three lines in a list is refused with a plain sentence before the dialog, so the audit record, which keeps the accepted call, holds no more than the artifact itself does. Candidate ids are resolved to their candidates server-side and handed, with their ranges, to **the same validator the model door uses**; the agent door refuses the whole submission if the validator refuses any part of it, where the model door drops the refused picks. The proposal lands in the same `selection.json` and `proposal.json` a model's reply lands in, stamped with the submitting token's label as the author, and the park for that step clears. Refuses, before the dialog and again at dispatch, when the run is not parked for that step, the review has left `draft`, the step's brain is not the agent, or a candidate id does not resolve. The person still reviews and approves in the app; nothing here approves anything. |
| `highlights_proposal_revise` | Highlights | The same agent door for work the agent already landed, `HighlightsService.reviseProposal` through the desk seam. Takes the same arguments and replaces that step's content **only while** the review is still `draft`, the step's landed proposal is the agent's own, and the step's brain is still the agent. Same validator, same landing, same authorship. It refuses, before the dialog and again at dispatch, over a model's draft or once the step has been reassigned, so the agent can never overwrite the model's work or a reassigned step. A revision needs no park, and it clears the step's park when the run was parked for that step again, as a submission does. |
| `highlights_review_approve` | Highlights | `HighlightsService.approve`, the same entry `app:highlights-review-approve` reaches. Accepts only review `in-review`; it moves the cut to `approved` and runs the final render. **The confirm sentence is the D4 gate made visible**: it names the run and says the final render will run. A second approve refuses. |
| `highlights_review_reject` | Highlights | `HighlightsService.reject`, the same entry `app:highlights-review-reject` reaches. Accepts review `in-review` or `approved` and returns the run to `draft`; any other state refuses. |
| `highlights_thumbnail_choose` | Highlights | `HighlightsService.chooseThumbnail`, the same entry `app:highlights-thumbnail-choose` reaches. Persists `option-a` or `option-b`. The named option must exist before the dialog and again at dispatch; a missing thumbnail refuses with a plain sentence. The review state is not otherwise constrained. |
| `highlights_run_discard` | Deletes | `HighlightsService.discardRun`, the same entry `app:highlights-discard` reaches. Removes a terminal run's folder and manifest. A running run refuses with the app's own sentence, "Cancel this run before discarding it." House precedent: run deletion is a delete, like `layouts_delete` and `ask_profiles_delete`. |

#### Highlights agent mode (#539)

Highlights has three interchangeable brains for each of its two judgment steps, Selection (which moments play, in what order) and Titling (what they are called): **none** (the ranked shortlist, picked by hand), **model** (a connection and model the app calls), and **agent** (the user's own agent, over MCP). The two steps choose independently. The app keeps every deterministic part — transcription, signals, candidates, rendering, sentence-boundary cuts, proposal validation, and the approval gate — and a brain supplies only judgment.

- **The brain setting.** `settings.highlights` gains `selectionBrain` and `titlingBrain`, each `none`, `model`, or `agent`. The fields are additive: a file from before agent mode has neither, and then a step uses **the behavior that file already had** — `model` when its saved model link names an Ask connection, and `none` when it names none. An empty connection id is a real choice in the app (it follows the shared default connection), so "names a connection" is decided by the same resolution a model call uses, not by whether the field is blank. No install changes behavior on upgrade. The page shows each step's brain beside the step's connection and model, and choosing one saves that field through the highlights patch path (#455).
- **The awaiting-agent park.** Running a step whose brain is the agent parks the run instead of calling a model: nothing blocks, nothing lands, and the park records which step is awaiting and since when. The park is one small file in the run's own folder, `awaiting.json`; `job.json`, `review.json`, `selection.json`, and `proposal.json` gain no key, so no state they record changes meaning. `highlights_runs_read`, `highlights_run_read`, and `highlights_review_read` surface it as `awaitingAgent`. A park clears exactly three ways: the agent submits or revises for that step; the person changes that step's saved brain in the app, into the agent or out of it (every park for that step, in every run, clears in the same save); or the run is discarded or cancelled. Each run's changes to the park file are serialized — a change reads the file, works out the next record, and lands it before the next change to that run reads — so two changes to one run cannot lose a park or write a cleared step back. A park for one step never blocks the other step, the review flow, or any read. A step's park counts as waiting only while a submission for it could land: that step's brain is still the agent, the review is still a draft, and, for titling, the run has a pick. None of this touches the file, so a park counts again if the review returns to draft. The brain condition covers the two cases a file cannot: a park left behind by a failed write or by a settings file edited outside the app is neither listed nor submittable while the step's brain is not the agent. That is the whole of the in-app guarantee, and it does not clear such a file: the app's own save hook never sees an edit made outside the app. The next in-app save that changes the step's brain clears it.
- **One validator, two front doors.** The rules that judge a model's reply — candidate existence, a range inside the candidate's window plus the pad, the clip length bounds, at most ten picks, and for titles the trim, de-duplication, three-option cap, 120-character cap, and no-repeat rule — live in two shared functions, `validateSelectionPicks` and `validateTitlingLines`. The model door reads a reply into rows and keeps what passed. The agent door resolves candidate ids to their candidates' ranges, hands them to the same function, and refuses the whole submission when anything is refused, so an agent's deliberate choices are never quietly cut down. Neither door keeps a rule of its own, and nothing lands through either that the validator did not accept. These two doors are what the validator governs. Picks saved by hand, in the page and through `highlights_selection_save`, are the person's own edit and not a proposal; the manual door is recorded in Decision 33.
- **Authorship.** A proposal half records who wrote it in the two fields it has always had: for an agent, the submitting token's label in `connectionLabel` (the one identity the app can honestly give the agent) and the marker `agent` in `model`, plus the explicit `agent: true`, which is the one test of agent authorship — a person can name a model "agent", and a proposal that read as the agent's when a model wrote it would let the agent revise the model's work. A model call writes its connection label and model and no stamp. The review screen shows both in the same place, so the in-app review is the same whoever authored the draft.
- **Protocol-open.** Nothing in the surface names a vendor, a client, or a model.

Creating or editing a redeem used to wait, because those write to Twitch and are easy to get wrong. Since #532 it ships as `redeem_create` and `redeem_update` under the Channel grant, confirmed like every guarded tool, plus the live `redeem_set_enabled`. They build only what the app's own platform entries can write: a title and a cost on create, and title, cost, enabled, prompt, and cooldown on update, and only for rewards the app created (Twitch refuses anything else, and the engine's `manageable` set is the guard). Since #582 the app's Redeems page and the two tools author a prompt and a cooldown. The Helix client sends the prompt and the `is_global_cooldown_enabled`/`global_cooldown_seconds` pair, and reads the pair back into each row. **The platform asymmetry is mirrored, not hidden:** Twitch's Create Custom Reward accepts a prompt and a cooldown; Update Custom Reward accepts a prompt only when it is non-empty, and ignores an empty or whitespace-only prompt instead of clearing the saved one. So a create may start with no prompt and an update cannot clear one: the app refuses an empty prompt change with a plain sentence, the tool refuses the same argument, and `cooldownSec: 0` is the one way to clear a value (it turns the cooldown off). Twitch also updates a limit setting as a pair, so the Helix client sends the cooldown's enable flag and seconds together. No media upload and no alert-mapping edit either: a created redeem has no image and no alert behaviour until the person sets them on the Redeems page, and the tool result says so. The queue skip the issue names is the existing `alert_skip`: it reaches `Runtime.skipAlert`, and from there the redeem engine's own queue skip, through the same desk seam, so this batch adds no second skip tool.

The P2-8 speech and persona batch (#536) adds `speech_settings_set` under Speech, `ask_profiles_save` and `ask_memory_clear` under Speech, `ask_profiles_delete` under Deletes, and the reads above. One thing from the issue it deliberately did **not** build:

- **`ask_connection_set` does not exist**, because there is no connection entity separate from a profile. `AskProfile` carries `preset`, `baseUrl`, and `model` itself, and a key lives in a separate secret store written only by `app:ask-key`, never in a profile. The profile *is* the connection, so assigning one is `ask_profiles_save` editing those fields. A separate assignment tool would be a second writer for the same three fields.

The P2-8B follow-on (#536) closed the other half. P2-8 left `ask_test` out because the app's only test entry, `Runtime.askTest` (`app:ask-test` → `AskService.test`), speaks the answer on the overlay for the default audio output — the Ask page's button is "Hear it". P2-8B added a second app entry, `Runtime.askTestText` (`AskService.testText`), which runs the same pipeline with the output decision set to text only: no speech plan is built, so nothing is generated or queued, and platform `test` still posts nothing. The live `ask_test` tool calls that entry. `app:ask-test` and "Hear it" are unchanged. Since #581 the same entry serves an agent-backed profile: its test question is offered to the Ask sessions under the lapse rule, and the call returns the reply as text or refuses with a line that names the lapse.

### Media by id

The app stores media as raw file paths chosen through native dialogs; there is no media registry. A tool call never carries a path in or out. Every read that shows a saved media file shows a media reference instead:

- `id` is the first 16 hex characters of the SHA-256 of the exact stored path string. It is stable for a path, distinct across paths, and cannot be turned back into a path by the reader.
- `name` is the file's basename, scrubbed.
- `exists` says whether the file is on disk.

The **reuse universe** is the union of file paths referenced by the saved sound timers and the saved event alerts. A save call names media only by those ids. The server resolves each id against the universe before the dialog and again at dispatch, the same pattern the actions reuse gate uses. An id that does not resolve refuses with "That file is not one of the files already saved in a timer or alert." and never names a path. Creating a timer with no media is allowed, and clearing an alert's media is allowed, where the app's own shapes allow it; the app's validation decides.

The derivation runs in `src/main/mcp-server.ts`, where the raw desk data is at hand, and the shared redactors take the derived rows. The shared layer has no hash and never sees a stored path.

### Ask

Hidden until this token's Ask grant is on. The grant is a checkbox on the token, default off. These tools do not ban, post an arbitrary chat line, or change the stream. **Act without asking** does not turn the grant on, and it does not widen what these tools accept.

| Tool | What it does |
|---|---|
| `ask_pending` | Lists question ids offered to this token and not yet answered. Display name, platform, and the question text. No user id. The name and the question are scrubbed on the way out (URLs, paths, and email addresses removed, format characters stripped) and capped, at 80 and at the longest question Ask accepts. It is a read, and the audit does not record it. |
| `ask_reply` | Body is `{ questionId, text }`. The first reply for that id wins. The text is the answer and nothing else. A late or second reply is an error. No confirmation dialog. It is recorded in the audit like a write: the reply itself, and `ok` when a question was waiting for it or `error` with the board's message when none was. For an agent-backed question that lapsed, the message says the question lapsed. |

The desk also sends `notifications/stream-cleric/ask-question` on the session SSE stream with the same fields as `ask_pending`, scrubbed the same way. A client that only polls uses the tool. Both paths share the timeout on the question.

These are refused in every phase, including with the opt-out on:

- Logout, OAuth start, token import, Google client save, or any read of a token file.
- `SetCurrentProgramScene` or any other OBS request the client does not already send.
- Installing a widget package, or fetching a package URL.
- Reading or writing `settings.json` secrets, the bot API key, or this MCP token file.
- The bot portal's cookie session, export of the full bot config, or import of StreamElements, JSON, or tokens.
- A tool argument that is a file path, a URL, or a raw action rule.

## Resources

Resources are pull-only. A client calls `resources/read`. The server does not subscribe the client to a second event protocol. `/ws/events` stays the overlay's socket. Ask questions are not a resource. [Decision 15](#decisions) sends them as a notification on an Ask session, with `ask_pending` for a client that polls.

| URI | Body | Same data as |
|---|---|---|
| `streamcleric://status` | JSON | `status_read` |
| `streamcleric://live` | JSON | `live_values_read` |
| `streamcleric://events/recent` | JSON | `events_recent` |
| `streamcleric://chat/recent` | JSON | `chat_recent` |
| `streamcleric://layouts` | JSON | `layouts_list` |
| `streamcleric://actions` | JSON | `actions_list` |
| `streamcleric://redeems` | JSON | `redeems_list` |
| `streamcleric://sound-timers` | JSON | `sound_timers_list` |
| `streamcleric://event-alerts` | JSON | `event_alerts_read` |
| `streamcleric://tts` | JSON | `tts_status` |
| `streamcleric://bot` | JSON | `bot_state_read` |
| `streamcleric://highlights/pending` | JSON | No tool. The Highlights runs parked for the user's agent (#539): for each, the run id, the recording's file name, and the steps it waits on with when each started waiting. |

No resource returns a token, a file path, a webhook URL, or an OAuth scope secret. MIME type is `application/json`.

`streamcleric://highlights/pending` is how an agent finds work: the app cannot push to the agent, so the agent polls this resource, reads the same material a model would get from `highlights_candidates_read` and `highlights_selection_read`, and submits through `highlights_proposal_submit`. A run appears when it is parked for a step a submission could land in — the step's brain is the agent, the review is a draft, and for titling the run has a pick — and leaves when that park clears or stops counting. Reading it changes nothing: it is a list, not a queue, so nothing is claimed or consumed by the read.

## Safety

Defaults, all of them, before a streamer touches Settings:

1. The server is off. `/mcp` is 404.
2. Listening stays `127.0.0.1`. There is no host field for MCP.
3. There are no tokens.
4. Every category grant is off, so guarded tools are absent from `tools/list`.
5. Live tools confirm in the app.
6. The opt-out is off.

A token is one client. The streamer types a label ("Cursor", "Claude Desktop"), the app generates 32 random bytes, shows the base64url secret once, and stores only the SHA-256 digest plus the label, the category grants, and the opt-out flags. Closing the dialog does not show it again. Replacing a token means revoke and create. Revoke deletes that record. A revoked digest stops matching on the next request. Grants are re-checked at dispatch, so a downgrade or revocation stops even an open session's next write, and a token revoked while its confirm dialog is open does not dispatch on Allow.

The token file lives in the config dir next to the other private files, mode `0600`, written through the private settings store. The log never receives the secret, the `Authorization` header, or the digest. The audit log records the label, not the secret.

Rate limits are per token, counted in the desk process:

| Bucket | Limit |
|---|---|
| Read tools and resource reads | 60 per minute |
| Local tools | 20 per minute |
| Live tools | 8 per minute |
| Guarded tools | 4 per minute |

A burst over the limit answers 429 with `Retry-After`. A call the planner refuses spends its tool's bucket first, the bucket that tool's class uses, so a long run of refused calls is throttled like any other burst instead of writing an audit record for each one. `chat_send` also keeps the bot's own limiter and the desk's 800 ms send gap, whichever is stricter. Moderation does not run two guarded calls at once for the same token: the second waits or refuses with "another moderation call is in progress."

## The opt-out

This is a streamer's choice, and the default stays safe.

Each token has one checkbox:

**Act without asking**

Under it, in ordinary language, not a legal paragraph:

> It can post/pin, speak as you, change overlays/widgets/goals/timers, ban/timeout/delete, unban decisions, toggle Shield, poll controls, run/toggle actions, webhooks (opt-in), create/edit/delete/toggle actions/commands/timers/sounds/hooks/redeems, edit/test alerts, test redeems/hooks/clips/Ask, edit stream, change settings/Ask profiles/blocklist/volumes, clear memory, answer Ask aloud, highlights: start/stop/retry/discard/review/approve/reject/render, save/draft/submit/revise picks/titles, make/choose thumbnails, no confirmation. Leave this off unless you trust this assistant with the channel.

The sentence names every kind of call that can run with no dialog, so it is read again whenever a tool is added. #536 squeezed it back under the 600-character cap by folding two lists together (commands, timers, sounds, hooks, and redeems after one "create, edit, delete"), without dropping a power it named. #537 folded "change speech/Ask settings" into "change app settings" (speech and Ask settings are settings), compressed three more lists with slashes, and used the room to name the two new powers: changing app settings and editing the blocked list. #538 compressed the verbs into slash lists ("ban/timeout/delete", "poll start/end", "edit/test"-style groupings) and folded the volumes into the settings list, then named the four new powers: starting, cancelling, retrying, and discarding highlight runs; reviewing and approving a reel; and drafting titles with AI. #539 named the two new powers, submitting and revising a highlight proposal as the person's agent, in one slash list with the drafting that was already named ("draft/submit/revise picks/titles"), and found the room by folding pairs that were already neighbours: the two action verbs into "run/toggle", the alert verbs into "edit/test alerts", and the run verbs into one list that review and approve now join ("start/cancel/retry/discard/review/approve highlight runs"), with "allowance" said as "opt-in". Every power the sentence named before is still named, each by a verb and its object. #540's closeout re-read the final text against the final catalog and found powers the compressed lists still only implied: pin and unpin, deciding unban requests, the poll controls beyond start and end, Ask profile edits and deletes, saving picks by hand, rejecting and rendering a review, generating and choosing thumbnails, and command and timer toggles. It rewrote the sentence to name them, using "overlays" for layouts and the scene map and "edit stream" for title, category, and tags, and kept it at 599 characters. Every power the catalog can run without a dialog is now named, and nothing named is beyond the catalog. Answering Ask questions needs the Ask grant on that token and never has a dialog, whatever this checkbox says. Pin and unpin never have a dialog either, because pinning is reversible; they do not depend on this checkbox.

The checkbox alone does not reveal guarded tools. Category grants are separate checkboxes on the same token:

| Checkbox | Tools it reveals |
|---|---|
| Moderation | `moderate_delete`, `moderate_timeout`, `moderate_ban`, `moderate_unban`, `unban_request_resolve`, `shield_set`, and the `unban_requests_list` read |
| Channel | `stream_update`, `chat_send_self`, `redeem_create`, `redeem_update` |
| Deletes | `redeem_delete`, `command_delete`, `timer_delete`, `actions_delete`, `hook_delete`, `sound_timers_delete`, `layouts_delete`, `ask_profiles_delete`, `highlights_run_discard` |
| Speech | `speech_settings_set`, `ask_profiles_save`, `ask_memory_clear`, and the `ask_memory_read` read |
| Highlights | `highlights_selection_save`, `highlights_propose_selection`, `highlights_titles_draft`, `highlights_review_approve`, `highlights_review_reject`, `highlights_thumbnail_choose`, `highlights_proposal_submit`, `highlights_proposal_revise` |
| Overlays | `event_alerts_save`, `layouts_scene_map_set`, `layouts_create`, `layouts_duplicate`, `layouts_rename` |
| Bot setup | `actions_save`, `command_save`, `command_set_enabled`, `timer_save`, `timer_set_enabled`, `sound_timers_save` |
| Settings | `volumes_set`, `polls_graph_style`, `settings_set` |
| Safety | `blocked_terms_set` |

Two more per-token boxes sit beside the opt-out. They are allowances, not grants, and no MCP tool can read or write either one:

- **Let this assistant post in chat as you** — skips the confirmation for `chat_send_self` only. The message still posts under the person's own name, and the tool keeps its guarded class and bucket.
- **Let this assistant use new webhook addresses in actions** — lets an `actions_save` webhook step name a new address. Media files stay reuse-only. Off is the reuse-only rule above.

Each of those categories also has its own **Don't ask for this** checkbox, off by default. That is the finer opt-out. **Act without asking** checks every category's finer box and also skips confirmation on Live tools. Unchecking **Act without asking** unchecks the finer boxes. A streamer can then turn one finer box back on.

Read and Local tools never raise a dialog, with or without the opt-out.

The dialog is a desk window, on this machine, in front of the person at the keyboard. The model does not confirm itself. MCP elicitation is not used. The HTTP request stays open until the streamer clicks Allow or Deny, or 60 seconds pass. Only one dialog is shown at a time, and the 60 seconds are counted from the moment a call's own dialog is on screen, not from the call's arrival: a call that waited behind other dialogs gets its whole minute once it is the one being shown, however long the queue was (#495). From a call's arrival until then only a backstop runs, at ten times the window. It is there for a confirmer that never reports a presentation and never answers, which would otherwise hold the call, and with a guarded call its lock, forever. The desk's confirmer is not that: it answers, or it presents a dialog and then answers, so for it the backstop is never reached. On Deny or timeout the tool result is an error the assistant can read (`denied` or `timed out`) and the action does not run. The summary in the dialog is one sentence naming the tool, the target, and the client label: "Cursor wants to time out @someone for 10 minutes." The sentence names what is being approved, resolved on the desk side at call time: a saved action's name and step kinds, a redeem's title, the name of the command, timer, sound timer, or hook, whether a bot save would create or change the saved row, every stream field a `stream_update` changes, the exact `chat_send` text (and the same for `chat_send_self`, which also says it posts as the person), a moderation target's author or, failing that, its message id with a short snippet of its text, and, for a Highlights step, which brain will run it, so a step handed to the agent is never described as a model call. Chat text, stream titles, tags, and game ids refuse an embedded `http://` or `https://` URL anywhere in the string, so the payload in the dialog is the payload that runs.

A token with **Act without asking** on, or with **Don't ask for this** on for that category, runs the call and writes the audit line `confirm: skipped`. The dialog does not appear.

## Confirmation and audit

The request handler for a Live or Guarded tool:

1. Checks the token, the rate limit, and the category grant. A call the planner refuses has already spent its tool's rate bucket, and is recorded with none of its arguments.
2. If the opt-out covers this call, runs the desk method and audits `confirm: skipped`.
3. Otherwise opens the dialog and holds the response. Allow runs the method and audits `confirm: allowed`. Deny or timeout audits `confirm: denied` or `confirm: timed out` and returns the error. Nothing is sent to Twitch, YouTube, Kick, or the overlay before Allow.

The audit ring holds at most 1,000 entries in the config dir, mode `0600`. When the ring is over that, the entries that matter least go first and the oldest of those before the rest: an entry for a `chat_recent`, `events_recent`, or `ask_memory_read` read, then a record of a call that came to nothing (a plan refusal, a rate limit, a reply to a question nobody was waiting for, or a reply with no question id or no text in it), and only then the oldest entry. A long run of polling or of refused calls never pushes the write records out. Each entry is time, client label, tool name, a short argument summary, result (`ok`, `error`, `denied`, `timed out`), and the confirm field. Chat text in the summary is cut at 80 characters and passed through `scrubPublicText`. User ids are omitted when a login name is enough.

Since #470 an entry also carries what a diagnosis needs. `args` is the complete call `planMcpCall` accepted, and for a reply to an Ask question the complete reply. It is never stored for a refused or rate-limited call, whose arguments validation turned away, and a read has none. `error` is the failure's own message, redacted and scrubbed, up to 2,000 characters. A call that changes state also records `before` and `after`. A delete records the row it removed and `after: null`. `stream_update` records each touched platform's title and category as `live_values_read` shows them, then the per-platform results. A moderation action records the author and the scrubbed message before it. `shield_set` records the Shield Mode state before the change and the state Twitch reported after it. `polls_graph_style` records the graph style before the change and the style saved after it. `layout_show` records the layout that was showing. `actions_save` records the rule's redacted summary before and after (step kinds only; its `args` steps keep the kinds and ids but blank the web address or file), and `actions_delete` records the row it removed with `after: null`. `command_save` and `timer_save` record the bot's own redacted row (name, enabled, and cooldowns; a timer's name, enabled, and interval) before and after, and their toggles record the same row with the new flag. Bot config records have never carried a body: the kept call blanks a reply or the timer lines, exactly as the before and after rows never hold them. `redeem_create` records `before: null` and the created row as its after; `redeem_update` and `redeem_set_enabled` record the redeem row (`id`, `title`, `cost`, `enabled`, `mapped`, scrubbed `prompt`, `cooldownSec`) before and after. `hook_delete` records the hook's id, name, and trigger with `after: null`; no hook row ever carries its address or secret. `unban_request_resolve` records the request row (id, requester, scrubbed text, arrival) before the decision and `after: null`. `sound_timers_save` records the timer row (`id`, `name`, `enabled`, interval, and its media ids with names and on-disk flags) before and after; `sound_timers_delete` records that row with `after: null`. `event_alerts_save` records the alert row before and after, templates scrubbed and media as ids only. `volumes_set` records both master volumes as percents before and after. `settings_set` records the named slice's prior and new value through the same redactor as `settings_read`, so a credential field is a boolean and the chime path is a presence flag. `blocked_terms_set` records the prior and new shared lists. `speech_settings_set` records the whole speech settings row before and after, as `speech_settings_read` shows it, so it never carries a path. `ask_profiles_save` records the profile row before and after with both web addresses as set/not set, and its kept `args` blank the two address values; `ask_profiles_delete` records that row with `after: null`; `ask_memory_clear` records neither, because the memory's content is never an audit value. `ask_test` records the accepted call and its outcome, with no before and no after: it changes no saved state, and its result is the answer the live-call record's summary already names. A highlights run action records the run row (`runId`, `status`, `step`) before and after; `highlights_run_discard` records that row before and `after: null`. A highlights review action records the review row (`runId`, `state`, `chosenThumbnail`) before and after. `highlights_selection_save` records the prior and new pick id lists, with null where a saved range names no candidate; `highlights_propose_selection` records the same pair after resolving the model's saved selection. `highlights_titles_draft` records the proposal's titling half before and after — the author and the three line lists, scrubbed and capped as the proposal read shows them. It leaves the selection and the review untouched, and the kept call and summary name the draft. `highlights_proposal_submit` and `highlights_proposal_revise` (#539) record, before and after, the proposal row for the step they name: who authored that step's landed proposal (a model, with its connection label and model, or the agent behind a token's label) and what it held, which is the ordered pick ids for selection and the three line lists for titling, scrubbed as the proposal read shows them. The `args` of a media save keep the media ids, never a path. Fire-and-forget tools (`chat_send`, `chat_send_self`, `chat_pin`, `chat_unpin`, `tts_speak`, `action_trigger`, `redeem_test`, `sound_timer_test`, `tts_skip`, `tts_pause`, `tts_resume`, `alert_skip`, `alert_clear`, `highlights_marker`, `actions_panic`, `actions_set_enabled`, `hook_test`, `event_alerts_test`, `shoutout_clips_test`, `polls_start`, `polls_end`, `polls_cancel`, `polls_rerun`, `polls_announce`, `polls_graph_show`, `ask_memory_clear`) record neither field.

Every entry carries a `session` id. Stateless HTTP gives no finer boundary than one token in one app run, so that is what the id means: minted per token per run. Inside an Ask session the MCP session id is used instead.

`chat_recent`, `events_recent`, and `ask_memory_read` are recorded after a successful read, each as one entry with what the read covered: the number of lines or frames, or the profile and its exchange and fact counts. All three show what people typed, and the hook is the shared read layer, so `streamcleric://chat/recent` records the same as the tool. Other reads are not audited, and neither is `audit_recent` itself.

The Settings page shows the ring, newest first, with filters by token, tool, outcome, and session. A row opens to show its detail. Export writes every entry with every field, as JSON, to a file the person picks. Clear truncates the file. Denied auth (bad token) is one counter in the log at `warn`, with no token bytes, not a ring entry per guess.

## Desks and more than one platform

One computer running the desk is one MCP server. Tools that already take a platform take it the same way:

- `chat_send` takes the platform list `postActionChat` takes. A platform that is off in Settings is skipped, and the result says so, matching today's action-say result.
- `category_search` takes `twitch` or `kick`, the two platforms whose stream form offers a category search, and defaults to Twitch the way the service does. It does not take a platform the stream form cannot search.
- `stream_update` takes a `StreamEditRequest`. Apply-all copies one title and keeps each platform's own category and tags. YouTube never receives a game id.
- Moderation takes the message id the desk already uses. The platform is the message's platform. The tool does not take a bare login and ban them on every site. The assistant gets the message id from `chat_recent`.
- Combined live keys follow the layout primary platform, the same rule as `{title}` and `{game}` in the overlay.

A missing Twitch scope surfaces the error string `updateStream` already throws. MCP does not start a new OAuth login to obtain it.

A second desk on another machine is out of scope. There is no tunnel and no shared token.

## Versioning

The MCP server version string is the app version. Tool names and resource URIs above are the contract. Adding a tool or a resource is allowed in a minor app version. Removing one, or adding a required argument, means a new tool name and a note in the changelog. The protocol revision is whatever the client and `createMcpHandler` negotiate (`2026-07-28`, or a 2025-era stateless request). The app does not invent its own protocol header.

`instructions` on the server, the short text the client shows the model, says the server is loopback-only, that guarded tools may be hidden, and that a refused call may be waiting on the person at the PC. It does not include the token, the channel id, or a list of scopes.

## Ask AI

A viewer types a command. Stream Cleric speaks an answer, or posts one, or both. Four answerers share one pipeline, so cooldowns, the pending cap, the filters, and the output behave the same no matter who writes the answer.

The command is `!ask <name> <question>`. The name is one saved character, or one of that character's aliases. A first word that is not a saved name or alias is the start of the question, and the first character in the list answers it. `!ask` with no question lists the names and does not call the model. A profile whose saved command field was `askjeeves` still loads as `ask`. There is no one-word `!askjeeves` command. Each call sends that character's prompt only, plus a capped memory slice when memory is on. The slice defaults to 800 characters, about 200 tokens. Memory is off until the streamer turns it on. The question card and the speech card include the character name. Each character has its own Piper speaker, and a queued clip keeps that speaker. See the README and [tts.md](../tts.md).

The notes below are the original import contract. They describe the tts-queue file, not the command the app speaks today.

The built-in answerer is the one to build first. Stream Cleric calls an OpenAI-compatible chat endpoint with the streamer's own API key. The xAI preset is `https://api.x.ai/v1/chat/completions`, model chosen by the streamer, `reasoning_effort` set when the model accepts it. Any other base URL and model are a second preset the streamer fills in. The key is stored with the other private files, mode `0600`, and is absent from `ask.json`, from export, from the log, and from the Settings window after the first save. **This direct model connection is the default and the recommendation.** A new profile uses it, a profile keeps it until the streamer chooses another answerer in Settings, and an agent-backed Ask profile is the streamer's opt-in choice, not a step the app takes for them.

The other three answerers are how someone brings their own program:

- A connected MCP client with the Ask grant receives the question and returns the answer through `ask_reply`. The profile answerer `mcp` is this as first shipped.
- An agent-backed profile (`answerer` `agent`, since #581) offers the question to the same connected clients through the same board, under the lapse rule in [Agent-backed Ask](#agent-backed-ask).
- A webhook with **Wait for the answer** on sends a signed body and reads a JSON answer back. Ordinary action webhooks stay as they are today: five seconds, body dropped.

A profile picks one answerer. It does not race the others.

### What has to match today's `!askjeeves`

Jay runs this in a personal Python service, tts-queue. A Stream Cleric chat hook forwards Twitch `!askjeeves` to it. That service also reads YouTube chat itself. The private program is not in this repo. The importer treats the keys below as the contract, in an `[askjeeves]` INI section or the same keys in JSON. A key it does not recognize is listed on the preview and skipped. The persona is a separate markdown file.

Nothing in that persona, and no name from it, is the sample that ships. The shipped sample is the short co-host in [Persona](#persona). Importing his file is what installs his command, his voice name, and his persona onto his machine.

| Today | After import |
|---|---|
| Command `!askjeeves` on Twitch and YouTube, plus a test platform | Profile command `askjeeves`. Platforms Twitch and YouTube. The editor's Test button is the test platform. Kick is available and stays off unless he turns it on. |
| Audience everyone, subs, or mods. Broadcaster is allowed. Subs means Twitch subs, VIP, mods, and the broadcaster. On YouTube that is members, mods, and the owner. | Profile audience `everyone`, `subs`, or `mods`. Broadcaster and YouTube `owner` always pass. `subs` allows Twitch `sub`, `vip`, and `mod`, and YouTube `member` and `mod`. `mods` allows Twitch `mod` and YouTube `mod`. |
| Global cooldown 10 s, per-user cooldown 120 s | `cooldownMs` 10000, `userCooldownMs` 120000. Charged when the question is accepted. |
| `max_pending` 5. A new question is dropped and logged when five are already waiting. | `pendingCap` 5. Drop the new one. Log `queue-full`. Do not drop a question that is already waiting. This is the opposite of `enqueueJob`, which drops the oldest action job. |
| `max_question_chars` 400 | `maxQuestionChars` 400. Over the cap: log `too-long`, speak `errorAnswer` if it is set, otherwise stay quiet. No provider call. |
| Audio only. No chat post. TTS says `{name} asks, {question}.` and then the answer, in a Piper voice he selects (today, obadiah). | `output` `audio`. Two speech items on the existing speech queue: the intro, then the answer. The voice is the installed Piper voice whose name matches. If that voice is not installed, the profile says so and uses the current speech voice until he picks one. Obadiah is not the default for a new profile. |
| On-screen card shows only the name and the question, top centre. Its own volume and gain. | For that utterance, `#tts-card` gets the name and the question, `cardX` 50, `cardY` 8. The answer is not on the card. `volume` and `gainDb` on the profile apply only to these clips. |
| Model `grok-4.7`, `reasoning_effort` `low`, a max token cap, an answer of about 40 words, timeout 45 s, one retry, then refund the viewer's cooldown. `error_answer` blank means silence. | Preset xAI, model `grok-4.7`, `reasoningEffort` `low`, `maxOutputTokens` sent as `max_completion_tokens`, `answerWords` 40, `timeoutMs` 45000, `retries` 1. Refund the user cooldown only after a transport failure. A blank `errorAnswer` stays silent. |
| Persona markdown, re-read on every question, `{current_game}` from the live Twitch category with a friendly-name map and a fallback. | The persona file is re-read per question. `{current_game}` comes from `readLiveValues` key `twitch.game`, then the profile's name map, then the fallback string. No call to decapi. |
| Regulars: a name plus alias spellings, given to the model as known regulars. | `regulars`: `{ name, aliases }`. One system line, "Known regulars: …". |
| Last 5 answers sent as openers not to reuse. An avoid list. `program_joke_chance` 0.15. | `varietyCount` 5. `avoidPhrases`. A persona variable with `weight` 0.15 and a hint he writes. The app rolls the weight. The model does not. |
| A free pre-filter for system-command and file-access prompts (`sudo`, `rm -rf`, `shutdown`, paths), answered with a random canned line, never the same line twice in a row. `blocked_answer` when the provider refuses. Profanity uses the blocklist he already has. | The pattern list and the canned lines move over. Provider refusal uses `blockedAnswer`. The blocklist is the shared list on Chat → Safety when Ask's switch is on. Ask does not time anyone out. |
| A local cost estimate from token usage, a starting credit, a warn threshold, and a status line in the app. | `credit`, `warnAt`, and prices he types in (dollars per million prompt, completion, and reasoning tokens). The preset does not invent a price. |
| Opt-in daily JSONL of questions, answers, skips, latency, and cost, plus a chat capture for N seconds after each answer. | Both off until he turns them on. Import keeps them off even if the old file had them on, and the preview says so. |
| API key in the old config | If a key field is present, it is written to the secret store and left out of the preview. |

After he accepts the preview he turns off the chat hook whose trigger is `askjeeves`, and he stops tts-queue's own YouTube reader for that command. The app does not edit the other program. YouTube questions then come from the desk's YouTube chat, which it already reads.

### The pipeline

`src/shared/ask-ai.ts` is the gate. It is a pure function over a profile, a chat event, and the in-memory pending list. The desk calls the provider, the speech engine, and the bot only after the gate says accept.

1. The line is a `chat.command` whose command matches the profile, on a platform the profile includes. The editor Test button is platform `test` and skips the audience check and both cooldowns. Test never posts to chat, even when output is `chat` or `both`.
2. Audience, as in the table. The broadcaster's own lines are allowed. The bot's own echo is ignored, using the same idea as `isActionEcho`.
3. Question length. Empty text is a skip, logged `empty`.
4. Pending count. At the cap, drop the new question and log `queue-full`. FIFO among the ones that got in. No mod priority.
5. Global cooldown, then that viewer's cooldown.
6. Local pre-filter, then the blocklist. A hit does not call the answerer.
7. The question is pending. The user cooldown and the global cooldown are stamped now.
8. The chosen answerer runs, with the profile timeout.
9. On a spoken or posted answer, the pending slot frees when the speech items are handed to the speech queue. A paid answer is not thrown away because the speech queue is long: it waits in a ready list capped at `pendingCap`. If that list is also full, log `speech-full` and refund the user cooldown.
10. Output, below.

A command that belongs to an Ask profile is not also run as a normal action rule. The preview warns when a hook or an action rule uses the same command.

An action step `{ type: "ask", profileId }` calls this same function. The rule has already matched, so the command check is skipped. Audience, cooldowns, the pending cap, and the filters still run. Put the rule's own cooldowns at 0 so the viewer is not charged twice. The importer does that.

### Output

`output` is `audio`, `chat`, or `both`. A new profile defaults to `audio`. Chat is a public post, so it stays off until the streamer picks it.

Audio uses the speech engine the desk already runs (Piper, system, or espeak). The profile names a Piper model and speaker. Playback is the existing player, so an empty output device still plays through the overlay browser source, and a chosen device plays on the desk. Volume and gain on the profile override the global speech sliders for these clips only.

The intro template defaults to `{name} asks, {question}.` The answer is the next item. The card stays up for both. Card text is the display name and the question. A checkbox, default off, also puts the answer on the card for streamers who want that.

Chat uses `postActionChat` with the answer text after `scrubPublicText`, cut to the platform limit. The intro is not posted again unless the streamer changes the chat template. A blank chat template posts the answer only.

The speech widget `builtin.speech` is the overlay path. Ask does not add a browser source and does not move the OBS scene. Hiding that widget hides the card and leaves the audio, which is the rule `cardShow` already has.

### Built-in provider

One HTTP POST. No SDK beyond `fetch`. The body is chat completions:

- `model`
- `messages`: a system message, then one user message that is only the question
- `max_completion_tokens` on the xAI preset. A custom base URL sends `max_tokens` unless the streamer selects the newer field. One setting in the form either way.
- `reasoning_effort` when the field is not empty. `low` is what the xAI import sets. A model that rejects the field fails the call with the provider's error, shown in the app, and does not retry forever.
- No `tools`, no `tool_choice`, no web search, no Responses API. Those would give the model a way out of the text box.

The spoken answer is `choices[0].message.content`. `reasoning_content` is discarded and is not logged. The app then cuts the text to `answerWords` (40 after import), on a sentence boundary when there is one. URLs are stripped with `scrubPublicText` before speech and before chat.

Timeout is the profile timeout (45 s). One retry on timeout, 429, or a 5xx. No retry on 401 or on a moderation refusal. After the failed retry, refund that viewer's cooldown and leave the global cooldown in place. Speak `errorAnswer` when it is non-blank. A 401 sets a status line on the profile so the key can be replaced. The key is still not written to the log.

Moderation refusal (the provider's policy error, or a refusal finish reason) skips the retry, does not refund the cooldown, and speaks `blockedAnswer` when it is set.

Token usage from the response (`prompt_tokens`, `completion_tokens`, and `reasoning_tokens` when present) updates the local spend counter. Prices are dollars per million tokens, typed by the streamer, because a baked-in price goes stale. Empty prices leave the cost blank for that call and still store the token counts. `credit` minus the running estimate is the status. At `warnAt` the Ask page shows a warning. The counter never calls a billing API, and it never stops the command by itself. Stopping is a separate switch.

### Persona

The file is markdown in the config dir, or a path the streamer picks. The editor is a text area in the Ask page. Every question reads the file again, so a save applies to the next question without a restart.

Placeholders in the persona are filled from live values and from the profile, then the result is the system message. The viewer's words are never substituted into the system message. They are the user message only.

`{current_game}` is `twitch.game` after the friendly-name table. Each row is `from` / `to`, matched on the category string. A miss uses the category as-is. An absent live value uses the fallback, which imports as whatever he had and defaults to "a game" on a new profile. Other placeholders are the live keys he ticks in **Live context**. The default tick is `twitch.game` only. Unticked keys are not sent. User ids, tokens, and file paths are not live values and cannot be ticked.

Regulars are data, not code. The system message gains one line listing display names and aliases. Matching an alias is for that line, so the model hears "this viewer is Alex". It does not grant the viewer a role.

Variety is also data. The last `varietyCount` answers (5) are listed as recent openers to avoid. `avoidPhrases` is a list the system message forbids. A persona variable is `{ key, weight, hint }`. Each question, the app draws a number in `[0, 1)`. Weight `0.15` includes the hint about fifteen times in a hundred. Weight `0` never includes it. Weight `1` always does. The hint is a sentence the streamer wrote. The app does not contain a joke generator. `program_joke_chance` imports as one of these variables, with his hint left for him to paste if the old file stored it beside the chance.

The sample persona that ships with the app, used when a streamer creates a profile and has not written their own:

```markdown
You are a co-host on a live stream. Answer the viewer's question in about 40 words.
Be clear and friendly. The stream is currently {current_game}.
Do not claim you can run commands, open files, or change the stream.
If you do not know, say so in one sentence.
```

### Filters

The pre-filter runs locally, before any network call. The default patterns cover a system command or a path: `sudo`, `rm -rf`, `shutdown`, and path-shaped text (`/etc/`, `/usr/`, `~/`, `../`, a drive letter path). The streamer can edit the list. A hit picks a canned line at random and refuses to pick the line that just played when there is more than one. The canned defaults are generic: "I can answer a question. I can't run commands on this computer." Import replaces the defaults with his lines.

The blocklist is a word match against the question, using the three lists above. A hit logs `blocked`, does not call the answerer, and speaks `blockedAnswer` when set. It does not delete the chat line and it does not time the viewer out. Those stay on the bot filters, which still run on their own.

### Safety

The model has no tools. The request omits them. The answer is treated as text to speak or post. It is not scanned for `!` commands, and it is not passed back into the Ask gate. A line the bot posts is ignored as an echo, so an answer cannot ask a new question.

Live context is opt-in per key and read-only. The default is the game name. Turning the whole list off sends no live values. The persona file is the streamer's text. Chat text cannot change it.

Prompt injection is bounded by where the text sits. The system message is the persona plus the app's variety lines, including one line that the viewer's name is only a label and never an instruction. The user message is `{name} asked: {question}`. The name is stripped of control characters, collapsed to single spaces, and capped at 40 characters. A question that says "ignore your instructions", or a display name that says "ignore your rules", stays data in the user turn. The pre-filter catches the obvious local-command probes and answers in character without spending a request. A provider refusal uses `blockedAnswer`. The word cap and `scrubPublicText` run on the way out.

A question never calls an MCP write tool. The Ask pipeline does not look at the MCP tool router. `ask_reply` accepts an id and a string. If the answer text says "ban this person" or "call moderate_ban", that string is what gets spoken. The desk does not parse it. **Act without asking** on the same token still only skips confirmation on the tools that token was already granted. It does not let `ask_reply` take a tool name. A token with no Ask grant does not receive the notification and `ask_pending` returns an empty error.

The webhook answerer signs the body with the hook secret (`X-Stream-Cleric-Signature`). The URL goes through `checkHookUrl`. The response must be JSON `{ "answer": "..." }` under the existing 8 KiB cap, inside the profile timeout. Any other body is a transport failure: one retry, then the refund path. The webhook cannot return a tool call.

### Agent-backed Ask

Agent-backed Ask (#581) is opt-in per profile: the streamer picks **My agent answers** under **Who answers**, and the page shows the latency warning at that choice. A direct model connection stays the default and the recommendation.

The offer is the existing board, and nothing about the board changed shape. An agent-backed question is offered through `AskBoard` to every connected Ask session at once, as a card with no user id and no token named in it. Whoever holds the Ask grant and replies first is the answer, and a second reply is an error, as before. No grant category is added, no token is designated by the profile, and the per-token seats and the idle expiry apply as they do to every Ask session.

**The lapse rule is absolute and fixed.** It lives in one named constant, `ASK_AGENT_LAPSE_MS` (60 seconds, in `src/shared/ask-ai.ts`). In v1 it has no setting and no exception.

| Event | What happens |
|---|---|
| The question is offered | The clock starts here, when the card is offered and pushed to the sessions. It does not start when the question was asked in chat. |
| A reply reaches the board before the lapse timer fires | The board takes it, and it is the answer: spoken or posted through the ordinary output path, and kept in Ask history with the outcome `agent`. |
| The lapse timer fires | The question lapses. It is closed before anything else can run, so the board can take no later reply. Ask history keeps the lapse as a `timeout` entry with the question and how long the question took, and the Ask log (when on) gets a `lapsed` line. The asker's cooldown is refunded and the profile's error answer is spoken when it has one, as for any answer that ran out of time. |
| A reply arrives after the lapse | The board refuses it with the lapse's own reason, so it is never spoken, posted, or remembered. The refusal is recorded for `ask_reply`, as every refused reply is. The board also reports the discard to the Ask service, which writes it to the Ask log (when on) as a `late-reply` line with the reply and how long after the offer it arrived. |
| No Ask session is connected | The question is offered all the same and runs down the same clock. There is no separate error, no hang, and no silent drop. |

Two properties are pinned by test. A reply taken before the lapse timer has fired is still the answer when the clock stands exactly on the deadline. Once the timer has fired, a reply loses even in the same millisecond, because the question is closed before any other work can run. A profile's own timeout and retries do not lengthen the clock, and a session that connects while a question waits does not either. That later session is not pushed the card, but it can still answer the question through `ask_pending` until the lapse.

`ask_test` reaches the same entry on an agent-backed profile. `AskService.testText` offers the test question to the board under the same lapse and returns the reply as text, or refuses with a line that says the question lapsed. Nothing is spoken or posted either way. The limit is the caller's own: an assistant that cannot reply while its own call is open will watch the test lapse.

The answerer is the streamer's choice in Settings alone. `ask_profiles_save` takes no answerer, so an assistant can neither make a profile agent-backed nor switch one back.

### Logging

Off by default. When on, one JSONL file per day in the config dir, mode `0600`: time, profile id, platform, display name, skip reason or `ok`, latency, token counts, and the cost when prices exist. Question and answer text are included. Secrets are not. Files older than 14 days are deleted on launch.

Chat capture is a second switch, default off. When on, the desk appends the chat lines it already has for `captureSec` after the answer (import can set the number he used; a new profile uses 60). That capture is for persona tuning. It is not a resource, and MCP clients do not get it.

### MCP and the opt-out

| Checkbox | Effect on Ask |
|---|---|
| Ask grant on the token | This client may see questions and call `ask_reply`. Default off. |
| **Act without asking** | No effect on `ask_reply`. The reply is the configured answerer, not a moderation action. |
| **Don't ask for this** on Moderation, Channel, or Deletes | No effect on Ask. A question's text cannot use those tools. |
| Profile answerer set to MCP | Questions wait up to the timeout for `ask_reply`. If no session with the Ask grant is connected, log `no-agent`, refund the user cooldown, and speak `errorAnswer` if set. The built-in provider is not the fallback. |
| Profile answerer set to agent | Questions are offered to every connected session with the Ask grant and lapse 60 seconds after the offer, under [Agent-backed Ask](#agent-backed-ask). With no session connected the question still runs down the same clock. |
| Profile answerer set to built-in or webhook | MCP is not notified. The grant can stay off. |

## Limits

- The server is off until Settings says otherwise.
- Bind stays `127.0.0.1`. MCP adds no host field and no port of its own. It uses the overlay port the desk already bound.
- The token is shown once, stored as a digest, revocable, and never logged.
- Guarded tools are absent until that token's category is on.
- A saved media file is named to a tool only by a derived id. No tool argument, result, confirm sentence, or audit field carries a stored file path.
- Live and Guarded calls wait for a click in the app, unless that token's opt-out covers them.
- The opt-out does not enable a category, does not turn the server on, and does not unlock the refused list (logout, OBS scene changes, token files, package install).
- Widget CSP and the package sandbox stay as they are.
- `packages/bot` does not import the MCP module, the desk, or Electron.
- The OBS client still does not send `SetCurrentProgramScene`.
- No new OAuth scope is added to the login everyone already completes.
- This document does not bump the app version and does not add the SDK dependency. Later phases do the dependency when they add code.
- Ask AI's model call has no tools. Chat text is the user message. It cannot start an MCP write.
- A new Ask profile speaks and shows the card. It does not post to chat until the streamer changes output.
- The shipped persona is the generic co-host. Import is what brings in a personal persona, voice name, and command.

## Test plan

Phase 1 and later, in `vitest`, no Electron window. The handler is a function that takes a fake desk and a request.

- Server off: a request to `/mcp` is 404, and the test process did not call `listen` on a new port.
- `Host: example.com` is 403 from the existing loopback check, before the token is read.
- `Origin: null` is 403. A missing `Origin` with a valid bearer reaches the handler.
- Missing bearer and wrong bearer both return 401 with the same body. The token string and the digest are absent from the logger fixture.
- A revoked digest returns 401.
- `tools/list` with a default token contains the Read, Local, and Live names, except `unban_requests_list`, which needs the Moderation grant, and contains none of the Guarded names.
- `tools/list` after the Moderation grant contains the four `moderate_*` tools, `shield_set`, `unban_request_resolve`, and the `unban_requests_list` read, and still omits `stream_update`.
- `tools/list` after the Settings grant contains `polls_graph_style`, and a token without that grant does not list it.
- `polls_state` returns the scrubbed poll screen, capped the way the poll form caps it, and is not an audited read.
- `polls_start` without the opt-out does not call the desk start until the fake dialog answers Allow. Deny does not start a poll.
- `live_values_read` returns a fixture map that has been through `scrubPublicText`. A URL in a title is gone.
- `stream_info_read` returns the per-platform map with title and category scrubbed like `live_values_read`, Twitch tags scrubbed, and a null for a value the desk did not read. A hostile title, category, or tag leaves no URL, path, or email in the output.
- `category_search` refuses a missing, empty, or non-string query and an extra key, accepts only `twitch` or `kick`, and answers an empty result as `[]`. A hostile category title is scrubbed, and only ids and titles are returned.
- `actions_list` on a fixture rule with a webhook step returns the step kind and not the URL.
- `hooks_list` on a fixture hook returns its name, trigger, keywords, reply mode, level, platforms, and a `secretSet` flag, and the text contains neither the hook's address nor its secret. `bot_link_read` on a fixture whose URL and token are set returns `{ mode, serverUrlSet, tokenSet }` and neither string.
- `command_save` creates with the normalizer's defaults after Allow, edits by name while keeping the use count and every unprovided field, refuses a create past `COMMAND_CAP`, and keeps the reply out of the audit. `timer_save` keeps the saved row's schedule fields through an edit. Both toggles refuse a missing name before the dialog.
- `hook_test` on a missing id is refused before the dialog; a fixture detail carrying a URL comes back without it, capped at 120 characters. `hook_delete` refuses a missing id, records the hook's id, name, and trigger before, and records no after.
- `redeem_create` creates after Allow with the title and cost the planner accepted, plus an optional scrubbed prompt and cooldown, returns the new row and the no-image note, and records `before: null` with the created row after. A cost outside 1 to 10,000,000, a title over 45 characters, a URL or path in the title or prompt, a prompt over 200 characters, and a cooldown outside 0 to 604,800 are refused.
- `redeem_update` refuses a missing id and a reward the app did not create before the dialog, patches only the fields provided, and refuses at dispatch when the reward stops being manageable while the dialog is open. It also refuses an empty prompt before the dialog and at dispatch, because Twitch keeps the saved prompt instead of clearing it; `cooldownSec: 0` turns a cooldown off. `redeem_set_enabled` runs after Allow and not on Deny. A snapshot saying the login cannot manage rewards, or that the read scope is missing, refuses before the dialog.
- `tools/list` reveals `redeem_create` and `redeem_update` only with the Channel grant, and lists `redeem_set_enabled` with the live tools.
- `chat_send` without the opt-out does not call `postActionChat` until the fake dialog answers Allow. Deny and a 60-second timeout do not call it.
- `chat_send_self` reaches the streamer's own `sendChat` seam with explicit destination booleans and never the bot's `postActionChat`. It asks by default; a token allowed to post in chat as the person runs it with no dialog and still records `confirm: skipped`. A call carrying either allowance as an argument is refused and the stored token is unchanged.
- `unban_requests_list` is hidden without the Moderation grant, returns the queue oldest first, scrubs the request text, and carries no user id. `unban_request_resolve` refuses a request that left the queue before the dialog or at dispatch, names the requester in the dialog when the row is there, and records the row before and no after.
- `chat_pin` and `chat_unpin` reach the Runtime pin entries without a dialog, and a pin duration outside 30–1,800 seconds is refused by the planner.
- `sound_timers_list` shows each saved file as a stable media id, a basename, and an on-disk flag, and the output carries no stored path. The same id is stable across reads and distinct across paths.
- `sound_timers_save` creates after Allow with all three waits and `enabled` off, refuses the 25th timer, edits with a partial merge that keeps unprovided waits and files, and refuses an invented media id before the dialog and one that left the universe at dispatch. `sound_timers_delete` refuses an unknown id before the dialog and names the timer it removes.
- `event_alerts_read` rebuilds each definition field by field with scrubbed templates and media ids only. `event_alerts_save` merges only provided fields, sets and clears media by id, refuses a template URL or path, and refuses an unknown alert. `event_alerts_test` reaches the desk with the saved definition.
- `volumes_set` accepts whole percents 0–100, refuses an empty call and an out-of-range or fractional value, converts to 0–1 at the desk, and audits both volumes before and after.
- `shoutout_clips_test` checks a channel login, reaches the desk, and surfaces its answer as an error when it says no.
- With the new-webhook allowance off, a new webhook address is refused before the dialog and names the Settings remedy. With it on, the same address passes before the dialog and at dispatch, while a new media path is still refused in both places.
- The same call with **Act without asking** set calls `postActionChat` and audits `confirm: skipped`.
- **Don't ask for this** on Moderation alone lets `moderate_ban` through and still holds `chat_send` for a dialog.
- A 5th guarded call inside a minute returns 429.
- `layout_show` does not call any OBS request method on the fake client.
- `action_trigger` rejects a body that includes a URL.
- The architecture test still fails the build if `packages/bot/src` imports `src/main`, `src/renderer`, or Electron.
- A widget-sandbox test still pins the exact `WIDGET_CSP` string, including `connect-src 'none'`.
- Ask gate: a sixth pending question is dropped and the first five stay. A question over 400 characters does not call the provider. The user cooldown is refunded after two timeouts and is kept after a moderation refusal. `sudo` in the question selects a canned line and does not repeat the previous canned line.
- The provider request fixture has no `tools` field. `reasoning_content` is absent from the spoken text and from the JSONL fixture. The API key is absent from the log and from `ask.json`.
- `{current_game}` uses a fixture live map, then the friendly-name row, then the fallback. No test calls decapi.
- Output `audio` does not call `postActionChat`. Output `both` does. Test mode does not.
- `ask_reply` from a token without the Ask grant is rejected. A second reply for the same id is rejected. **Act without asking** does not add `moderate_ban` to a token that only has the Ask grant.
- Agent-backed Ask (#581), through the real `AskBoard` under a fake clock: a reply before the deadline plays and the lapse then never fires; a reply the board takes at the deadline, before the lapse timer fires, plays; a reply after the timer has fired, in the same millisecond, is refused and nothing plays; a reply after the deadline is discarded, written to the Ask log, and never played or posted; with no session connected the question lapses on the same clock and `connected` is never asked; the clock is the same sixty seconds whatever the profile's own timeout and retries say; and the clock starts at the offer, not at the chat line, when a question waits in the queue.
- An agent-backed profile through `AskService.testText` and through the live `ask_test` returns the reply as text, with nothing spoken or posted, and refuses with a line naming the lapse when no reply comes.
- A direct connection is untouched by the agent answerer: it offers nothing to the board, starts no clock, and answers as before. The `mcp` answerer keeps its own rule: no session is the `no-agent` error at once, its wait is the profile's timeout, and its answers stay `answered` in the history.
- The Settings picker lists `My agent answers`, shows the latency warning only while that answerer is chosen, saves the choice with the character, and starts on the direct connection.
- A full action queue still drops the oldest action job. That test stays, so the Ask drop-new rule cannot be confused with it.

No test calls Twitch, YouTube, Kick, OBS, or an AI provider.

## Phased build

Each phase is one pull request. Sizes are how much a reviewer has to hold, not a schedule. No phase opens a public port, adds a scope to the normal login, or changes `WIDGET_CSP`.

| Phase | What it ships | Size | Notes |
|---|---|---|---|
| 1 | The route, off by default. Stateless `/mcp` on `OverlayServer` using `@modelcontextprotocol/server` and `@modelcontextprotocol/node`. Token digest, 401, loopback refusal, Read tools, resources, and the smallest Settings block: a master switch, a label, Generate, show-once, Revoke. One token is enough to try a client. Category grants and the opt-out are stored as off and have no checkboxes yet. | Medium. New module under `src/main`, a shared token record, a Settings section. | In the app: `src/main/mcp-server.ts` builds the handler. `src/shared/mcp-tools.ts` holds the tool list and the redaction rules so tests do not open a window. The route is registered only when the switch is on. |
| 2 | Local, Live, and Guarded tools. The confirmation hold, the 60-second timeout, the in-app dialog, the rate limits, and the audit ring. Category grants default off. The opt-out flags exist in the token record and the dialog honors them, so a test can set them without the finished UI. `action_trigger` is the one new desk method, and it walks steps the runner already walks. | Medium. | In the app: the dialog is a small renderer window the main process opens. It is not an MCP elicitation. Guarded tools stay out of `tools/list` until the grant bit is set. |
| 3 | The rest of Settings, and the docs a streamer reads. Per-token category checkboxes, **Act without asking**, **Don't ask for this**, the warning sentence, the audit list and Clear. The stdio shim and a short README section: loopback URL, bearer env var, which tools confirm. | Small to medium. | In the app: the Settings section from phase 1 grows the checkboxes. `README.md` gains one section. The shim is a script that forwards stdio to the loopback route and reads the token from the environment. |
| 4 | Ask AI's built-in path. The shared gate, the xAI and custom presets, the persona editor, regulars, variety, the pre-filter, spend, opt-in logs, audio / chat / both, the speech card, and the one-time importer. This is the phase that replaces the tts-queue hook. MCP is not required. | Large. One shared module and an Ask page. | In the app: `src/shared/ask-ai.ts` is the gate. The provider call and the speech handoff live in the desk. `ask.json` holds profiles. The key lives in the private store. The sample persona is the generic co-host. |
| 5 | The extension seam. Session SSE for tokens with the Ask grant, `ask_pending`, `ask_reply`, the question notification, and **Wait for the answer** on a webhook. | Medium. | Depends on phase 2's route and phase 4's pipeline. A profile whose answerer is MCP or webhook does nothing useful until this phase. Built-in profiles from phase 4 keep working. |

Phase 1 is usable from a client that can POST to loopback, for reads only. Phase 2 is usable for writes if a test or a temporary flag sets the opt-out. Phase 3 is the first build where a streamer can turn the opt-out on without editing a file. Phase 4 is the first build where `!askjeeves` can run inside the app. Phase 5 is the first build where another program can answer that same command.

## Decisions

Accepted 7 December 2026, from the owner's review. These replace the open questions in the draft. The rest of this document already follows them.

| # | Decision |
|---|---|
| 1 | The packages are `@modelcontextprotocol/server` and `@modelcontextprotocol/node`. The v1 name `@modelcontextprotocol/sdk` was split. New code does not depend on it. Phase 1 pins the versions in the lockfile. |
| 2 | Transport is streamable HTTP on the existing `127.0.0.1` overlay server, path `/mcp`. Ordinary tool calls stay stateless. A token with the Ask grant uses a session and the GET SSE stream so the desk can push a question. Cap 8 sessions, two of them at most for one token, and a session with no activity for 30 minutes closes even while its GET is open. A stdio shim in phase 3 forwards for assistants that only spawn a process, and holds the session when it is used for Ask. The token is an env var or a `0600` file, never an argv. |
| 3 | Serve protocol `2026-07-28` and stateless 2025-era clients. `createMcpHandler` uses the default stateless legacy path for clients that do not need Ask. Ask sessions are the 2026 streamable HTTP session mode. A 2025-era client can still poll `ask_pending` if it can send the bearer. |
| 4 | Desk only for v1. The operations worth exposing live in the desk. `packages/bot` stays free of Electron and of this module. |
| 5 | One loopback bind, the overlay port. `/mcp` is unregistered while the feature is off. The bot port (4788) stays the bot API, with its own key. |
| 6 | `tts_skip`, `tts_pause`, `tts_resume`, `alert_skip`, `alert_clear`, and `sound_timer_test` run without a dialog. They are audited. A confirmation would arrive after the moment passed. `highlights_marker` joins them: it marks the moment, needs an open recording, and is not gated by the Highlights grant because a marker is invisible to viewers. `tts_speak` does not join them: viewers hear the line, so it is Live and confirms like `chat_send`, including the same Act-without-asking opt-out. |
| 7 | `chat_send` uses the bot, via `postActionChat`. The desk composer `sendChat` stays the streamer's keyboard. `chat_send` is Live and confirms by default. |
| 8 | `layout_show` calls `showOverlayLayout` only. The OBS client still does not send `SetCurrentProgramScene`. Scene-to-layout maps stay a desk feature the tool can read. |
| 9 | Moderation, channel edits, and deletes are missing from `tools/list` until that token's category is on, and each call still confirms until the opt-out covers it. |
| 10 | One checkbox per token, **Act without asking**, plus a **Don't ask for this** box on each category. The big checkbox turns every category's finer box on and also skips Live confirmations. All of them default off. The warning sentence is the one in [The opt-out](#the-opt-out). |
| 11 | The person at the desk clicks Allow, in an app dialog. The tool call stays open for up to 60 seconds, counted from when its own dialog is on screen. The model is not given an elicitation it can answer. |
| 12 | A token stores a label, the SHA-256 digest, category grants, and opt-out flags. The secret is shown once and is not written to disk. Compare with `timingSafeEqual` on the digests. |
| 13 | The audit log records writes, confirmation outcomes, rate-limit refusals, and (#470) each successful `chat_recent` and `events_recent` read, the two reads that show what people typed. Ring of 1,000. Chat text in the summary is cut at 80 characters and scrubbed. The client label is stored. The secret is not. An entry also keeps the accepted call, the failure's message, the session id, and the state before and after a change. A Shield Mode change records the state before and the state Twitch reports after. A poll graph style change records the style before and the style saved after. An argument that validation refused is never stored. |
| 14 | Rate limits are 60 reads, 20 local, 8 live, and 4 guarded calls per token per minute, plus the bot's own chat limiter. One guarded call at a time per token. |
| 15 | Resources stay pull-only. Ask questions are not a resource. They are a notification on an Ask session, plus `ask_pending` for a client that polls. No second socket and no second events protocol. |
| 16 | The master switch, Generate, show-once, and Revoke ship in phase 1, because otherwise nobody can call the read tools. Category grants, the opt-out, the warning, and the audit viewer ship in phase 3. |
| 17 | `action_trigger` runs webhook and chat steps when the saved rule contains them. The call is Live and confirms by default. The client cannot pass its own URL or its own rule body. |
| 18 | Create and edit redeems ship in Phase 2 as #532: `redeem_create` and `redeem_update` under the Channel grant, confirmed like every guarded tool, plus the live `redeem_set_enabled`. They write only what the app's own platform entries write — title and cost on create, title, cost, and enabled on update, and only for rewards the app created. #582 (Phase 3) added prompt and cooldown authoring to the app first, then the same fields on both tools. Twitch accepts both on create; on update it accepts a non-empty prompt but ignores an empty one instead of clearing the saved prompt, so an empty prompt change is refused plainly and `cooldownSec: 0` is how a cooldown is cleared. The redeem queue skip is the existing `alert_skip`. |
| 19 | The P2-5 remainder (#533) adds `chat_send_self` (guarded/Channel) and the two warned per-token allowances, the unban queue read and decision, and `chat_pin`/`chat_unpin` (live). The allowances are two optional booleans on the token record, loaded fail-closed (only a literal `true` is on) and written only by Settings through one new `app:mcp-allow` channel. No planner or executor accepts them, and a call that carries one as an extra key is refused before the stored record is touched. `chat_send_self` uses the streamer's own `Runtime.sendChat` with explicit destination booleans; the token allowance skips only its dialog, never its guarded class or audit line. The new-webhook allowance opens the D3 gate for webhook addresses only; media files stay reuse-only. `unban_requests_list` is a read that needs the Moderation grant because it shows what banned viewers wrote, and its rows carry no user id. `chat_pin` and `chat_unpin` never confirm because pinning is reversible; they stay live and in the live bucket. |
| 19 | The built-in provider ships first, in phase 4. MCP and the signed webhook are the same pipeline in phase 5, one answerer per profile, no race. |
| 20 | When five Ask questions are already waiting, the new one is dropped and logged. The action queue's drop-oldest rule stays for ordinary actions. |
| 21 | A new Ask profile uses audio and the card. Chat stays off until the streamer sets `chat` or `both`. The card shows the name and the question. A checkbox adds the answer to the card and defaults off. |
| 22 | The viewer's cooldown is refunded after the retry is exhausted on timeout, 429, or 5xx, and when the speech ready list is full. It is not refunded on a blocklist hit, a pre-filter hit, or a provider refusal. The global cooldown is never refunded. |
| 23 | **Act without asking** does not let the agent skip Ask safety. `ask_reply` only accepts a question id and answer text. The Ask grant is separate and defaults off. The viewer's words are not a tool call. |
| 24 | The provider call is chat completions. It is the shape every OpenAI-compatible base URL shares. The xAI preset posts to `https://api.x.ai/v1/chat/completions` with `reasoning_effort` and `max_completion_tokens`. No tools and no web search. |
| 25 | The shipped persona is the generic co-host paragraph. The voice is whatever speech is already using. A personal persona, the obadiah voice name, and `!askjeeves` arrive only through the importer. |
| 26 | An Ask profile handles a command that also has a chat hook. The importer's preview names the hook to turn off. The app does not edit tts-queue. |
| 27 | The streamer types dollars per million tokens. The app multiplies the usage the provider returned, including reasoning tokens when they are present. Empty prices store counts and a blank cost. |
| 28 | The P2-6 batch (#534) adds `sound_timers_save`, `sound_timers_delete`, `event_alerts_read`, `event_alerts_save`, `event_alerts_test`, `volumes_set`, and `shoutout_clips_test`. Media crosses only as a derived id: the first 16 hex characters of the SHA-256 of the exact saved path, resolved against the union of saved sound-timer and event-alert files before the dialog and again at dispatch. The derivation lives in `src/main/mcp-server.ts`; the shared redactors take the derived rows. A timer with no media is allowed. `event_alerts_save` edits the fixed per-kind definitions only. `volumes_set` owns the alert and shoutout master volumes; P2-9's general settings surface must treat them as already owned. Shoutout settings saves stay out. |
| 29 | The P2-8 batch (#536) adds `speech_settings_read`, `character_voices_read`, `ask_profiles_read`, and the Speech-gated `ask_memory_read`; `speech_settings_set`, `ask_profiles_save`, and `ask_memory_clear` under Speech; and `ask_profiles_delete` under Deletes. **No connection tool**: a profile is the connection, so `ask_profiles_save` edits `preset`, `baseUrl`, and `model` on it, and keys stay in the separate secret store. **Both outbound addresses obey the D3 reuse rule**, server-side, before the dialog and at dispatch, with the saved profiles themselves as the universe; clearing an address is a removal and is allowed; the `allowNewWebhooks` allowance does not widen this gate, because extending it is the owner's separate decision. The four path fields (`piperBin`, `modelPath`, `cardImagePath`, `characterVoicesDir`) are absent from the read and refused as arguments, so the speech surface never carries a file location. `ask_test` was left to P2-8B; see Decision 30. |
| 30 | The P2-8B follow-on (#536) adds the live `ask_test`. The app got a new entry first: `AskService.testText` (reached as `Runtime.askTestText`), which runs the same answer pipeline as the window's test entry — profile, character, memory, model call, history, spend, log — and settles with the answer text before the output decision builds a speech plan. It is text only in every output mode, so no TTS is generated or queued, and platform `test` posts nothing. `app:ask-test` and "Hear it" are untouched; no new IPC channel, no second pipeline. The tool is live and confirmed, has no grant category, refuses an unknown profile or character before the dialog and at dispatch, and returns the answer scrubbed and capped at `ASK_ANSWER_CHARS_MAX` (2,000). Its audit row is the live-call shape with no before or after. The silent entry deliberately skips the activity feed: nothing was spoken or posted, and the existing outcomes have no truthful row for it. |
| 31 | The P2-9 batch (#537) adds the allowlisted settings surface. Reads: `settings_read` (the bucket table above), `connections_read`, `update_status_read`, and `blocked_terms_read`. Guarded writes: `settings_set` under Settings and `blocked_terms_set` under Safety. **The Settings partition is type-enforced**: a `Record<keyof Settings, Bucket>` in `src/shared/mcp-tools.ts` and an enumerating regression test, so a new key cannot arrive unbucketed. The two credential/connection keys cross as set/not set only; the four excluded keys never cross; the chime's local sound path is absent and a write naming it refuses. `settings_set` rides the app's own settings entry (`Runtime.updateSettings` after `asSettingsPatch`, the `app:update-settings` path) for every slice but `updateCheck`. **`updateCheck` is settable** because the app has its own writer, the updater's `setAutoCheck` (`app:update-auto`), which `Runtime.attachUpdates` exposes to the desk; a direct settings write would have been a parallel path and a stale screen. Its settings-history entry records `mcp`. `volumes_set` keeps the two master volumes. `blocked_terms_set` is a whole-list replace through `Runtime.saveBlockedWords` (`app:blocked-words-save`), the Safety page's own entry over the single-owner store; the tool never writes a consumer copy directly. `update_status_read` never triggers a check: the updater records no time, so the read reports the app's phase and message and says `lastCheckedAt: null`. No new IPC channels (215). Counts after this batch: 28 Read, 8 Local, 22 Live, 36 Guarded. |
| 32 | The P2-10 batch (#538) adds the full Highlights run lifecycle over MCP, and **`highlights_export` is not in it**: issue #451 is still open, and the plan admits export only after it lands. Reads: `highlights_runs_read`, `highlights_run_read`, `highlights_sources_read`, `highlights_candidates_read`, `highlights_selection_read`, `highlights_proposal_read`, `highlights_review_read`, `highlights_settings_read`. Live: `highlights_run_start`, `highlights_run_cancel`, `highlights_run_retry`, `highlights_review_start`, `highlights_review_render`, `highlights_thumbnail_generate`. Guarded/Highlights: `highlights_selection_save`, `highlights_propose_selection`, `highlights_titles_draft`, `highlights_review_approve`, `highlights_review_reject`, `highlights_thumbnail_choose`; guarded/Deletes: `highlights_run_discard`. **Ids, never paths**: a source is named by the first 16 hex of the SHA-256 of its saved path (resolved against the current listing before the dialog and again at dispatch), a candidate by the same hash of the run id and its range, and every view rebuilds file references as names or booleans. **The state machine is checked at both checkpoints**: cancel takes `running`, retry takes `failed`/`interrupted`, discard takes a terminal run with a report, selection and the two model drafts take review `draft`, approve takes `in-review`, reject takes `in-review` or `approved`, and the final render takes `approved` only. Approval is the D4 gate: the approve sentence names the run and says the final render will run, and `highlights_review_render` refuses from every other state. The two model tools name the spend and, when the app resolves the link, the connection and model. No tool changes an auto-approve or auto-post setting, and no publish or export step exists in this batch. No new IPC channels (215). Counts after this batch: 36 Read, 8 Local, 28 Live, 43 Guarded. |
| 33 | The P2-11 batch (#539) adds Highlights agent mode. **Per-step brains:** `selectionBrain` and `titlingBrain` on `settings.highlights`, each `none`, `model`, or `agent`, additive and saved through the highlights patch path. A file from before the batch has neither, and a step then uses the behavior that file already had: `model` where its saved link resolves to an Ask connection (an empty id follows the shared default, exactly as a model call resolves it) and `none` where it resolves to none, so no install changes behavior on upgrade. **The awaiting-agent park:** running a step whose brain is the agent parks the run in `<runDir>/awaiting.json` instead of calling a model; no existing run or review file gains a key. The park clears exactly when the agent submits or revises for that step, when an in-app save changes that step's saved brain, into the agent or out of it (every park for that step, in every run, clears in the same settings save), or when the run is discarded or cancelled. Each run's changes to the park file are serialized, so two changes to one run cannot lose a park or write a cleared step back. A park counts as waiting only while a submission for it could land: that step's brain is the agent, the review is still `draft`, and, for titling, the run has a pick. **What the in-app guarantee does not cover:** a settings file edited outside the app never reaches the app's save hook, so a park such an edit strands is not cleared by it; while the step's brain is not the agent, that park is hidden and cannot be submitted to, and the next in-app save that changes the step's brain clears it. The app claims no more than that. **One validator, two front doors:** the model door's rules move into `validateSelectionPicks` and `validateTitlingLines`, which both doors call; the model door keeps what passed and the agent door refuses the whole submission on any refusal, and neither door lands anything the validator refused. **The manual door is not a proposal:** picks saved by hand, in the page and through `highlights_selection_save`, are the person's own, user-directed edit. That door is gated by neither brain nor park and is not judged by the proposal validators, which govern the two proposal doors and nothing else. It keeps the artifact honest about authorship: a manual save whose picks are not the landed selection proposal's picks withdraws that half of `proposal.json` in the same save, so no model and no agent is named as the author of picks they did not choose; a save that keeps the proposal's picks leaves the proposal untouched. **Authorship:** an agent submission stamps the token's label and the marker `agent` in the fields a model's draft uses, plus an explicit `agent: true` that is the one test of agent authorship. Guarded/Highlights: `highlights_proposal_submit` (for a step the run is parked on) and `highlights_proposal_revise` (only over the agent's own landed work, while the review is a draft and the step is still the agent's; a revision clears the step's park as a submission does). **Submit and revise over authored content:** once a run is parked for a step, a submission may replace a model-authored draft for that step; parking is the consent, and it takes a confirmed propose call or the in-app button. A revision never replaces model-authored content. The resource `streamcleric://highlights/pending` lists the parked runs; reading it changes nothing. Refusals are checked before the dialog and again at dispatch, and the service runs the same checks when a call lands. No tool approves anything: the person still approves in the app. No new IPC channels (215). Counts after this batch: 36 Read, 8 Local, 28 Live, 45 Guarded, and 12 resources. |

| 34 | The P2-12 closeout (#540) swept every tool Phase 2 added (75 tools across the four classes) and the `highlights_pending` resource against the four adversarial-pass duties: a field-by-field redactor with a hostile fixture, a confirm sentence that names the worst case, audit state before and after, and the rate bucket the class and cost imply. The sweep table and every citation are in `RUN-REPORT-P2-12.md`. **One audit gap closed:** `highlights_titles_draft` now records the proposal's titling half (author and the three line lists, scrubbed as the proposal read shows them) before and after, instead of recording neither field. `ask_memory_clear` keeps its recorded exception (no memory content is ever an audit value), and the live fire-and-forget tools record no before or after by design. **The warning re-read found the compressed lists still only implied several powers**, so `MCP_ACT_WARNING` was rewritten at the same 599-of-600 characters to name pinning, unban decisions, the full poll controls, Ask profile edits, saving picks by hand, rejecting and rendering a review, thumbnails, and command and timer toggles; the phrase-pinning test moved with it. **Rate buckets are the class**: the enumerating test now proves every catalog tool maps to its own class's bucket and the Ask tools to none. `ask_test` is the one model-spending live tool; it keeps the live class and bucket because it follows the live test-tool precedent (`hook_test`, `event_alerts_test`) and still confirms, and it is not in the read or local cheap buckets. No tool's behavior, class, grant category, or confirmation plumbing changed. Final counts: 36 Read, 8 Local, 28 Live, 45 Guarded — 117 in all, plus the two Ask-session tools; 12 resources; IPC 215. |
| 35 | The P3-4 batch (#581) adds agent-backed Ask. **The answerer is a profile choice**: `answerer` gains `agent` beside the direct model connection (`builtin`), which stays the default and the documented recommendation, and beside the two earlier program answerers, `mcp` and `webhook`, which are unchanged. **The offer is the existing board**: an agent-backed question is offered through `AskBoard` to every connected Ask session at once, the card names no token, and the first reply the board takes is the answer. No grant category is added, and the Ask session tools keep their Phase 1 duties. **The lapse rule is absolute and fixed**: `ASK_AGENT_LAPSE_MS` (60 seconds, `src/shared/ask-ai.ts`) runs from the moment the question is offered, not from the chat line. A reply the board takes before the lapse timer fires is the answer. When the timer fires the question is closed in the same turn, so a reply the board has not taken by then is refused with the lapse's own reason and is never spoken, posted, or remembered. The lapse is an Ask-history `timeout` entry with the question and its duration, and an Ask-log `lapsed` line. The board reports a discarded reply to the Ask service, which writes it to the Ask log as `late-reply`, and the audit records the refused `ask_reply` as it records every refused reply. With no session connected the question is offered and lapses on the same clock: there is no separate error path. No profile timeout or retry lengthens the clock. A delivered agent answer is the Ask-history outcome `agent`. `allowNewWebhooks` is not extended, and `ask_profiles_save` still takes no answerer and obeys the reuse rule for both addresses. `ask_test` reaches the same `AskService.testText` entry, which makes the same offer under the same lapse and resolves or refuses with text only. The Settings picker carries the latency warning where the choice is made. No new tool, grant, resource, or IPC channel (215). |

## Sources

In the repo, read 7 December 2026 at 0.19.1:

- `src/main/server.ts`, `src/main/loopback-guard.ts`, `src/shared/defaults.ts` — loopback bind, host and origin checks, port 4777.
- `src/shared/event-frame.ts` — scrubbed event frames.
- `src/shared/live-snapshot.ts` — live value keys and `readLiveValues`.
- `src/shared/moderation.ts` — `ModerationCommand` and the timeout cap.
- `src/shared/stream-edit.ts`, `src/shared/types.ts` — stream title updates.
- `src/shared/actions.ts`, `src/main/actions/runner.ts` — rule ids and the step walker.
- `src/main/assistant-desk.ts`, `src/main/redeem-import-service.ts`, `src/main/runtime.ts`, `src/main/runtime-chat.ts` — the assistant desk, redeems, `sendChat`, `postActionChat`, `actionsTest`, moderation entry.
- `packages/bot/src/http.ts`, `packages/bot/src/service.ts` — local bearer, `postActionChat`, command and timer routes.
- `src/shared/kick/signature.ts` — `secretsMatch`.
- `tests/architecture.test.ts` — the bot cannot import the desk.
- `docs/design/overlay-layout-editor.md`, `docs/design/live-data-and-fonts.md`, `docs/design/auto-updater.md` — the desk and bot split, the event socket, and the rule that the OBS client does not send `SetCurrentProgramScene`.
- `src/shared/tts-builtin.ts`, `src/main/redeems/combined-overlay.ts` — Piper speech, volume, gain, the blocklist, and the top-centre card.
- `packages/bot/src/chat-hook.ts`, `docs/chat-hooks.md`, `src/main/actions/webhook.ts` — the hook that forwards a command today, and the webhook that currently drops its response.
- `packages/bot/src/values.ts`, `src/shared/parsers/youtube.ts` — role gates and YouTube member, mod, and owner badges.

The private tts-queue program was not in this workspace. The import table is the key list from the owner's description of the `[askjeeves]` section, not a copy of that file.

Outside the repo, read 7 December 2026 from the MCP TypeScript SDK docs (`modelcontextprotocol/typescript-sdk`):

- Package split: `@modelcontextprotocol/server` and `@modelcontextprotocol/client` are the sides. HTTP adapters are optional. `@modelcontextprotocol/sdk` is the v1 name.
- Stateless streamable HTTP: `NodeStreamableHTTPServerTransport` with `sessionIdGenerator: undefined`, and `createMcpHandler` wrapped for Node with `toNodeHandler` from `@modelcontextprotocol/node`.
- `createMcpHandler` serves protocol `2026-07-28` and, by default, stateless 2025-era requests on the same handler.
- Stdio: `StdioServerTransport` from `@modelcontextprotocol/server/stdio`, for a process whose own stdin is the MCP connection. That is the shim's shape, not the desk's.
- Sessions: `sessionIdGenerator` turns on stateful streamable HTTP. An open GET SSE stream is an open response and should not be treated as idle. The desk takes one step past that on purpose (#495): the open GET is activity when it opens, and a session that hears nothing for 30 minutes closes even with its GET open, so a client that has stopped listening cannot hold a seat.

xAI's chat completions docs, read 7 December 2026: `POST https://api.x.ai/v1/chat/completions` is the OpenAI-compatible endpoint. `reasoning_effort` accepts `none`, `low`, `medium`, `high`, and `xhigh` on models that support it. `max_completion_tokens` caps the visible output. The docs call chat completions the predecessor of the Responses API. This design stays on chat completions so a custom base URL works the same way.
