# Built-in MCP server

**Status: proposal.** This document does not change the app. [Open questions](#open-questions) each have a recommended answer. Accepting that table is the whole review.

Read 7 December 2026 against Stream Cleric 0.19.1 (`429d66ec` on `main`). The Model Context Protocol TypeScript SDK docs were read the same day: the v2 package split, stateless streamable HTTP, the stdio subpath, and `createMcpHandler` serving protocol `2026-07-28` plus stateless 2025-era clients.

AGPL-3.0-only. The server is part of the desk. It is not a widget package and it is not a separate license.

## Goal

An assistant running on the same machine can read the stream and drive the desk through MCP tools and resources. The desk already has the operations: the loopback overlay server, the bot HTTP API, the scrubbed event socket, live values, overlay layouts, actions, sound timers, redeems, TTS, and moderation. MCP is a new door onto those calls. It does not add a second chat sender, a second OBS socket, a second action runner, or a public port.

The door starts closed. A streamer who never opens Settings has no MCP listener behavior beyond the overlay server they already have, and `/mcp` answers 404.

## What already exists

Two programs. The desk is Electron (`src/main`, `src/renderer`). The bot is `packages/bot`, and `tests/architecture.test.ts` forbids it from importing the desk, the renderer, or Electron. MCP stays in the desk. The bot keeps its HTTP API. The desk already calls that API for a line the bot should say.

| Surface | Where | What MCP reuses |
|---|---|---|
| Loopback HTTP | `OverlayServer` in `src/main/server.ts` | Bind is `127.0.0.1` only (`host` is a constant). Default port `DEFAULT_OVERLAY_PORT` (4777) in `src/shared/defaults.ts`. `allowRequest` refuses a non-loopback `Host`. A missing `Origin` is allowed. `Origin: null` and any origin that is not `http://127.0.0.1:<port>` are refused (`src/main/loopback-guard.ts`). |
| Recent chat | `GET /api/chat/recent` | The desk's recent buffer, with `deskOnly` lines left out. |
| Event socket | `GET` upgrade `/ws/events` | One-way scrubbed `stream-event` and `alert` frames. `scrubPublicText` in `src/shared/event-frame.ts` strips URLs, emails, and paths before a frame is built. |
| Live values | `readLiveValues` in `src/shared/live-snapshot.ts` | Keys in `LIVE_VALUE_KEYS`. Combined `live`, `title`, `game`, `viewers`, and `uptime` follow the layout's primary platform. `youtube.game` and `kick.followers` stay unfilled. The reader scrubs text. |
| Layouts | `showOverlayLayout` on the desk runtime | Shows a saved layout on the overlay the OBS browser source is already pointed at. |
| OBS | `ObsClient` in `src/main/stages/chat.ts` | Read-only: program scene, streaming, recording, already copied into `obs.scene`, `obs.streaming`, `obs.recording`. The client does not send `SetCurrentProgramScene`. |
| Bot chat | `postActionChat` in `packages/bot/src/service.ts` | `POST /api/action-say` with the bot API key (`authorizedLocal` in `packages/bot/src/http.ts`). The desk reaches an in-process bot or a remote one through `RemoteBot` (`src/main/runtime-chat.ts`). Platforms are `twitch`, `youtube`, and `kick`. |
| Desk chat composer | `sendChat` in `src/main/runtime-chat.ts` | The streamer's own accounts. An 800 ms gap, and the platform length caps (Twitch 500, YouTube 200, Kick's own cap). MCP does not call this. A bot line is `postActionChat`. |
| Actions | `ActionRunner` in `src/main/actions/runner.ts`, `actionsTest` | Saved rules in `actions.json` have an `id` (`ActionRule` in `src/shared/actions.ts`). `actionsTest` already walks a rule's steps (sound, alert, and the rest). There is no "run rule id now" method yet. Phase 2 adds one that uses this walker. |
| Redeems | `src/main/runtime.ts` | `refreshRedeems`, `createReward`, `updateReward`, `deleteReward`, `testRedeem`, `skipAlert`, `clearAlerts`. |
| Sound timers | `testSoundTimer` | Test playback stays in the desk. It is not sent to the overlay. |
| TTS | `speech.skip()`, `tts.skip()`, shortcut Ctrl+Alt+S | Skip the current line. Pause is the existing speech control. |
| Moderation | `moderate` with `ModerationCommand` in `src/shared/moderation.ts` | `delete`, `timeout`, `ban`, `unban`, keyed by the chat message. Timeout seconds stop at `TIMEOUT_LIMIT_SECONDS` (1,209,600). YouTube unban only lifts a ban this session created. |
| Stream title | `updateStream` / `updateStreams`, `StreamEditRequest` in `src/shared/stream-edit.ts` | Title, Twitch game id, Twitch tags. YouTube has no game field. Twitch needs `channel:manage:broadcast`. A missing scope returns the error the desk already throws. |
| Bot commands and timers | Bot HTTP under the local API key | List, and the existing delete routes. The portal cookie session (Twitch login for the bot's own site) is a different door and MCP does not use it. |
| Secrets compare | `secretsMatch` in `src/shared/kick/signature.ts` | SHA-256 both sides, then `timingSafeEqual`. An empty side never matches. |
| Private files | The settings store (`writePrivateJson`, mode `0600`) | Config dir: `$XDG_CONFIG_HOME/stream-cleric` or `~/.config/stream-cleric`, `%APPDATA%\Stream Cleric` on Windows, `~/Library/Application Support/Stream Cleric` on macOS. |

Widget documents stay sandboxed. `WIDGET_CSP` keeps `connect-src 'none'`. An opaque-origin widget may GET its own document and nothing else (`widgetNavigationAllowed`). MCP does not add a widget permission and does not add a widget bridge.

## Where it runs

One desk, one MCP server, on the overlay listener that is already bound to `127.0.0.1`.

`/mcp` is a route on `OverlayServer`. The host check, the origin check, and the widget exception run before the route, unchanged. A client that speaks HTTP from this machine and sends no `Origin` reaches the route. A browser page on another origin, and a sandboxed widget, are refused with 403 before any token is read.

The setting defaults off. While it is off the route is not registered, so `/mcp` is the same 404 as any other unknown path. Turning it on does not open a second socket and does not change the bot's bind address. The bot may listen beyond loopback for a headless install. MCP never follows that bind.

A headless bot with no desk has no overlay, no OBS client, no TTS device, and no desk moderation. v1 does not put an MCP server in `packages/bot`.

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

A stdio shim is a later convenience, not the server. Some assistants only launch a local process and speak MCP on stdin and stdout. The shim is a small Node script that speaks stdio and forwards to `http://127.0.0.1:<overlayPort>/mcp`. It does not listen. The token arrives in the environment (`STREAM_CLERIC_MCP_TOKEN`) or from a mode `0600` file the streamer points at. It is not a command-line argument, because process lists are world-readable on some systems. The desk does not spawn the shim. Phase 3 documents the config snippet. Phase 1 and 2 are usable from any client that can POST to loopback with a bearer token.

The bearer is the `Authorization` header. The token is never accepted in a query string, because URLs end up in logs. The header is stripped before any log line. A missing token and a wrong token both answer 401 with the same empty JSON body. The compare is SHA-256 of the presented secret against the stored digest, then `timingSafeEqual`. An empty presentation never matches. `secretsMatch` hashes both sides, so it is the wrong function once the file holds a digest only: hashing the digest again would not match. The helper is the same shape, one hash.

JSON bodies over 32 KiB are refused before parse. Chat lines are already capped by the platforms. MCP does not need a large body.

## Tools

Names are stable. A tool's required arguments do not change in place. A breaking change is a new name. Adding a tool is a minor server change and needs no protocol bump.

Arguments that name a platform use `twitch`, `youtube`, or `kick`, the same union the desk uses. "All enabled" is the bot's existing platform list on `postActionChat`, not a new fan-out.

Four classes:

| Class | Who can call it | Confirmation |
|---|---|---|
| Read | Any token, once the server is on | Never |
| Local | Any token | Never. The stream does not hear or see it. |
| Live | Any token | Every call, until this token's opt-out covers it |
| Guarded | Only if this token's category grant includes it | Every call, until this token's opt-out covers it. Hidden from `tools/list` when the grant is off. |

### Read

| Tool | Calls | Returns |
|---|---|---|
| `status_read` | Desk connection snapshot | Logged-in platforms, live flags, whether OBS is connected, whether the bot is in-process or remote. No tokens, no user ids beyond what the desk UI already shows as a login name. |
| `live_values_read` | `readLiveValues` | The scrubbed map. Absent keys stay absent. Unfilled keys stay unfilled. |
| `events_recent` | The same scrubbed buffer `/ws/events` broadcasts | Newest first, capped at 50. `stream-event` and `alert` frames after `scrubPublicText`. |
| `chat_recent` | The `/api/chat/recent` buffer | Newest first, capped at 50. `deskOnly` lines omitted. Display names and the message text the desk already shows. No OAuth, no file paths. |
| `layouts_list` | Saved layouts | Id, name, which one is showing, which OBS scene names map to which layout. |
| `actions_list` | `actions.json` after the existing normalizer | Id, name, enabled, event kind. Step kinds only (`chat`, `sound`, `alert`, `webhook`, `tts`). No webhook URL, no file path, no chat text. |
| `redeems_list` | `refreshRedeems` | Id, title, cost, enabled, and whether a mapping exists. No local media path. |
| `sound_timers_list` | The sound-timer snapshot | Id, name, enabled, interval. No file path. |
| `tts_status` | Speech controller | Mode (built-in or external), paused, queue length. No audio bytes and no spoken text. |
| `bot_state_read` | Bot state snapshot the desk already fetches | Command and timer names, enabled flags, cooldowns. No API key, no OAuth, no hook URL, no token file. |
| `audit_recent` | The MCP audit ring | The last entries, already redacted, so the assistant can see what it just did. |

### Local

These match buttons that already stay on the desk.

| Tool | Calls | Notes |
|---|---|---|
| `sound_timer_test` | `testSoundTimer` | Plays in the desk. The overlay does not hear it. |
| `tts_skip` | `speech.skip()` or `tts.skip()`, the one the current mode uses | Same as Ctrl+Alt+S. |
| `alert_skip` | `skipAlert` | Drops the alert the overlay is playing. |
| `alert_clear` | `clearAlerts` | Clears the overlay alert queue. |

`tts_skip`, `alert_skip`, and `alert_clear` change what viewers hear or see for a moment. They sit in Local because they only stop something already playing, they match a keyboard shortcut or an on-screen button, and a confirmation dialog would land after the moment passed. The audit line still records them. Open question 6 records this call.

### Live

Viewers can see or hear the result. The default is an in-app confirmation for every call.

| Tool | Calls | Notes |
|---|---|---|
| `chat_send` | `postActionChat` | The bot posts the line on the platforms the caller names. The desk's own `sendChat` is not used. The bot's existing rate limit still applies. |
| `layout_show` | `showOverlayLayout` | Switches the layout on the overlay source. It does not change the OBS program scene. |
| `redeem_test` | `testRedeem` | The existing Test path, which can play on the overlay. |
| `action_trigger` | New desk method over the `actionsTest` step walker | Runs one saved rule's steps now. A webhook step, a chat step, and an alert step all run if that rule has them. The tool does not accept a raw rule body, so a client cannot invent a webhook URL. |

### Guarded

Hidden from `tools/list` until the token's category grant is on. Still confirmed one call at a time until the opt-out covers that category.

| Tool | Category | Calls |
|---|---|---|
| `moderate_delete` | Moderation | `moderate` with `delete` |
| `moderate_timeout` | Moderation | `moderate` with `timeout` and seconds inside `TIMEOUT_LIMIT_SECONDS` |
| `moderate_ban` | Moderation | `moderate` with `ban` |
| `moderate_unban` | Moderation | `moderate` with `unban`. YouTube still only lifts a ban this session created. |
| `stream_update` | Channel | `updateStream` / `updateStreams`. Title, Twitch category, Twitch tags. |
| `redeem_delete` | Deletes | `deleteReward` |
| `command_delete` | Deletes | The bot's command delete route |
| `timer_delete` | Deletes | The bot's timer delete route |

Creating or editing a redeem (`createReward`, `updateReward`) waits. Those write to Twitch and are easy to get wrong. They are not in v1. A later phase can add them under Deletes or a new category, still confirmed.

These are refused in every phase, including with the opt-out on:

- Logout, OAuth start, token import, Google client save, or any read of a token file.
- `SetCurrentProgramScene` or any other OBS request the client does not already send.
- Installing a widget package, or fetching a package URL.
- Reading or writing `settings.json` secrets, the bot API key, or this MCP token file.
- The bot portal's cookie session, export of the full bot config, or import of StreamElements, JSON, or tokens.
- A tool argument that is a file path, a URL, or a raw action rule.

## Resources

Resources are pull-only in v1. A client calls `resources/read`. The server does not subscribe the client to a second event protocol. `/ws/events` stays the overlay's socket. If the SDK's resource-subscribe helper is a thin poll later, it can sit on the same readers. v1 does not add it.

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
| `streamcleric://tts` | JSON | `tts_status` |
| `streamcleric://bot` | JSON | `bot_state_read` |

No resource returns a token, a file path, a webhook URL, or an OAuth scope secret. MIME type is `application/json`.

## Safety

Defaults, all of them, before a streamer touches Settings:

1. The server is off. `/mcp` is 404.
2. Listening stays `127.0.0.1`. There is no host field for MCP.
3. There are no tokens.
4. Every category grant is off, so guarded tools are absent from `tools/list`.
5. Live tools confirm in the app.
6. The opt-out is off.

A token is one client. The streamer types a label ("Cursor", "Claude Desktop"), the app generates 32 random bytes, shows the base64url secret once, and stores only the SHA-256 digest plus the label, the category grants, and the opt-out flags. Closing the dialog does not show it again. Replacing a token means revoke and create. Revoke deletes that record. A revoked digest stops matching on the next request.

The token file lives in the config dir next to the other private files, mode `0600`, written through the private settings store. The log never receives the secret, the `Authorization` header, or the digest. The audit log records the label, not the secret.

Rate limits are per token, counted in the desk process:

| Bucket | Limit |
|---|---|
| Read tools and resource reads | 60 per minute |
| Local tools | 20 per minute |
| Live tools | 8 per minute |
| Guarded tools | 4 per minute |

A burst over the limit answers 429 with `Retry-After`. `chat_send` also keeps the bot's own limiter and the desk's 800 ms send gap, whichever is stricter. Moderation does not run two guarded calls at once for the same token: the second waits or refuses with "another moderation call is in progress."

## The opt-out

This is a streamer's choice, and the default stays safe.

Each token has one checkbox:

**Act without asking**

Under it, in ordinary language, not a legal paragraph:

> This assistant can post in chat, change the overlay, ban, time out, delete, and edit the stream title without a confirmation in Stream Cleric. Leave this off unless you trust this assistant with the channel.

The checkbox alone does not reveal guarded tools. Category grants are separate checkboxes on the same token:

| Checkbox | Tools it reveals |
|---|---|
| Moderation | `moderate_delete`, `moderate_timeout`, `moderate_ban`, `moderate_unban` |
| Channel | `stream_update` |
| Deletes | `redeem_delete`, `command_delete`, `timer_delete` |

Each of those three also has its own **Don't ask for this** checkbox, off by default. That is the finer opt-out. **Act without asking** checks all three finer boxes and also skips confirmation on Live tools. Unchecking **Act without asking** unchecks the finer boxes. A streamer can then turn one finer box back on.

Read and Local tools never raise a dialog, with or without the opt-out.

The dialog is a desk window, on this machine, in front of the person at the keyboard. The model does not confirm itself. MCP elicitation is not used. The HTTP request stays open until the streamer clicks Allow or Deny, or 60 seconds pass. On Deny or timeout the tool result is an error the assistant can read (`denied` or `timed out`) and the action does not run. The summary in the dialog is one sentence naming the tool, the target, and the client label: "Cursor wants to time out @someone for 10 minutes."

A token with **Act without asking** on, or with **Don't ask for this** on for that category, runs the call and writes the audit line `confirm: skipped`. The dialog does not appear.

## Confirmation and audit

The request handler for a Live or Guarded tool:

1. Checks the token, the rate limit, and the category grant.
2. If the opt-out covers this call, runs the desk method and audits `confirm: skipped`.
3. Otherwise opens the dialog and holds the response. Allow runs the method and audits `confirm: allowed`. Deny or timeout audits `confirm: denied` or `confirm: timed out` and returns the error. Nothing is sent to Twitch, YouTube, Kick, or the overlay before Allow.

The audit ring is 200 entries in the config dir, mode `0600`. Each entry is time, client label, tool name, a short argument summary, result (`ok`, `error`, `denied`, `timed out`), and the confirm field. Chat text in the summary is cut at 80 characters and passed through `scrubPublicText`. User ids are omitted when a login name is enough. The Settings page shows the ring, newest first, with a Clear button that truncates the file. Reads are not audited. Denied auth (bad token) is one counter in the log at `warn`, with no token bytes, not a ring entry per guess.

## Desks and more than one platform

One computer running the desk is one MCP server. Tools that already take a platform take it the same way:

- `chat_send` takes the platform list `postActionChat` takes. A platform that is off in Settings is skipped, and the result says so, matching today's action-say result.
- `stream_update` takes a `StreamEditRequest`. Apply-all copies one title and keeps each platform's own category and tags. YouTube never receives a game id.
- Moderation takes the message id the desk already uses. The platform is the message's platform. The tool does not take a bare login and ban them on every site. The assistant gets the message id from `chat_recent`.
- Combined live keys follow the layout primary platform, the same rule as `{title}` and `{game}` in the overlay.

A missing Twitch scope surfaces the error string `updateStream` already throws. MCP does not start a new OAuth login to obtain it.

A second desk on another machine is out of scope. There is no tunnel and no shared token.

## Versioning

The MCP server version string is the app version. Tool names and resource URIs above are the contract. Adding a tool or a resource is allowed in a minor app version. Removing one, or adding a required argument, means a new tool name and a note in the changelog. The protocol revision is whatever the client and `createMcpHandler` negotiate (`2026-07-28`, or a 2025-era stateless request). The app does not invent its own protocol header.

`instructions` on the server, the short text the client shows the model, says the server is loopback-only, that guarded tools may be hidden, and that a refused call may be waiting on the person at the PC. It does not include the token, the channel id, or a list of scopes.

## Limits

- The server is off until Settings says otherwise.
- Bind stays `127.0.0.1`. MCP adds no host field and no port of its own. It uses the overlay port the desk already bound.
- The token is shown once, stored as a digest, revocable, and never logged.
- Guarded tools are absent until that token's category is on.
- Live and Guarded calls wait for a click in the app, unless that token's opt-out covers them.
- The opt-out does not enable a category, does not turn the server on, and does not unlock the refused list (logout, OBS scene changes, token files, package install).
- Widget CSP and the package sandbox stay as they are.
- `packages/bot` does not import the MCP module, the desk, or Electron.
- The OBS client still does not send `SetCurrentProgramScene`.
- No new OAuth scope is added to the login everyone already completes.
- This document does not bump the app version and does not add the SDK dependency. Later phases do the dependency when they add code.

## Test plan

Phase 1 and later, in `vitest`, no Electron window. The handler is a function that takes a fake desk and a request.

- Server off: a request to `/mcp` is 404, and the test process did not call `listen` on a new port.
- `Host: example.com` is 403 from the existing loopback check, before the token is read.
- `Origin: null` is 403. A missing `Origin` with a valid bearer reaches the handler.
- Missing bearer and wrong bearer both return 401 with the same body. The token string and the digest are absent from the logger fixture.
- A revoked digest returns 401.
- `tools/list` with a default token contains the Read, Local, and Live names, and contains none of the Guarded names.
- `tools/list` after the Moderation grant contains the four `moderate_*` tools and still omits `stream_update`.
- `live_values_read` returns a fixture map that has been through `scrubPublicText`. A URL in a title is gone.
- `actions_list` on a fixture rule with a webhook step returns the step kind and not the URL.
- `chat_send` without the opt-out does not call `postActionChat` until the fake dialog answers Allow. Deny and a 60-second timeout do not call it.
- The same call with **Act without asking** set calls `postActionChat` and audits `confirm: skipped`.
- **Don't ask for this** on Moderation alone lets `moderate_ban` through and still holds `chat_send` for a dialog.
- A 5th guarded call inside a minute returns 429.
- `layout_show` does not call any OBS request method on the fake client.
- `action_trigger` rejects a body that includes a URL.
- The architecture test still fails the build if `packages/bot/src` imports `src/main`, `src/renderer`, or Electron.
- A widget-sandbox test still pins the exact `WIDGET_CSP` string, including `connect-src 'none'`.

No test calls Twitch, YouTube, Kick, or OBS.

## Phased build

Each phase is one pull request. Sizes are how much a reviewer has to hold, not a schedule. No phase opens a public port, adds a scope to the normal login, or changes `WIDGET_CSP`.

| Phase | What it ships | Size | Notes |
|---|---|---|---|
| 1 | The route, off by default. Stateless `/mcp` on `OverlayServer` using `@modelcontextprotocol/server` and `@modelcontextprotocol/node`. Token digest, 401, loopback refusal, Read tools, resources, and the smallest Settings block: a master switch, a label, Generate, show-once, Revoke. One token is enough to try a client. Category grants and the opt-out are stored as off and have no checkboxes yet. | Medium. New module under `src/main`, a shared token record, a Settings section. | In the app: `src/main/mcp-server.ts` builds the handler. `src/shared/mcp-tools.ts` holds the tool list and the redaction rules so tests do not open a window. The route is registered only when the switch is on. |
| 2 | Local, Live, and Guarded tools. The confirmation hold, the 60-second timeout, the in-app dialog, the rate limits, and the audit ring. Category grants default off. The opt-out flags exist in the token record and the dialog honors them, so a test can set them without the finished UI. `action_trigger` is the one new desk method, and it walks steps the runner already walks. | Medium. | In the app: the dialog is a small renderer window the main process opens. It is not an MCP elicitation. Guarded tools stay out of `tools/list` until the grant bit is set. |
| 3 | The rest of Settings, and the docs a streamer reads. Per-token category checkboxes, **Act without asking**, **Don't ask for this**, the warning sentence, the audit list and Clear. The stdio shim and a short README section: loopback URL, bearer env var, which tools confirm. | Small to medium. | In the app: the Settings section from phase 1 grows the checkboxes. `README.md` gains one section. The shim is a script that forwards stdio to the loopback route and reads the token from the environment. |

Phase 1 is usable from a client that can POST to loopback, for reads only. Phase 2 is usable for writes if a test or a temporary flag sets the opt-out. Phase 3 is the first build where a streamer can turn the opt-out on without editing a file.

## Open questions

Recommended answers are the ones to accept or replace. The rest of the document assumes the recommended column.

| # | Question | Recommended answer |
|---|---|---|
| 1 | Which SDK package? Jay named `@modelcontextprotocol/sdk`. | Install the v2 packages `@modelcontextprotocol/server` and `@modelcontextprotocol/node`. The v1 name is the package that was split. New code should not depend on it. Pin the versions in phase 1's lockfile. |
| 2 | Stdio inside Electron, or HTTP? | Streamable HTTP on the existing `127.0.0.1` overlay server, path `/mcp`, stateless. A stdio shim in phase 3 forwards for assistants that only spawn a process. The token is an env var or a `0600` file, never an argv. |
| 3 | Serve `2026-07-28` only, or also 2025-era clients? | Both. `createMcpHandler` with the default stateless legacy path. Sessionful 2025 is out. |
| 4 | Desk only, or the headless bot too? | Desk only for v1. The operations worth exposing live in the desk. `packages/bot` stays free of Electron and of this module. |
| 5 | A new port, or the overlay port? | The overlay port. One loopback bind. `/mcp` is unregistered while the feature is off. The bot port (4788) stays the bot API, with its own key. |
| 6 | Are skip and clear "safe"? | Yes. `tts_skip`, `alert_skip`, `alert_clear`, and `sound_timer_test` run without a dialog. They are audited. A confirmation would arrive after the sound finished. |
| 7 | Does `chat_send` use the bot or the streamer's accounts? | The bot, via `postActionChat`. The desk composer `sendChat` stays the streamer's keyboard. `chat_send` is Live and confirms by default. |
| 8 | Can MCP change the OBS program scene? | No. `layout_show` calls `showOverlayLayout` only. The OBS client still does not send `SetCurrentProgramScene`. Scene-to-layout maps stay a desk feature the tool can read. |
| 9 | Hide risky tools, or only confirm them? | Both. Moderation, channel edits, and deletes are missing from `tools/list` until that token's category is on, and each call still confirms until the opt-out covers it. |
| 10 | How fine is the opt-out? | One checkbox per token, **Act without asking**, plus a **Don't ask for this** box on Moderation, Channel, and Deletes. The big checkbox turns the three finer ones on and also skips Live confirmations. All of them default off. The warning sentence is the one in [The opt-out](#the-opt-out). |
| 11 | Who clicks Allow? | The person at the desk, in an app dialog. The tool call stays open for up to 60 seconds. The model is not given an elicitation it can answer. |
| 12 | What is stored for the token? | A label, the SHA-256 digest, category grants, and opt-out flags. The secret is shown once and is not written to disk. Compare with `timingSafeEqual` on the digests. |
| 13 | What goes in the audit log? | Writes, confirmation outcomes, and rate-limit refusals. Not successful reads. Ring of 200. Chat text cut at 80 characters and scrubbed. The client label is stored, the secret is not. |
| 14 | Rate limits? | 60 reads, 20 local, 8 live, and 4 guarded calls per token per minute, plus the bot's own chat limiter. One guarded call at a time per token. |
| 15 | Resource subscriptions? | Pull only in v1. Clients poll `resources/read` or call the read tools. No second events protocol. |
| 16 | When does the token UI appear? | The master switch, Generate, show-once, and Revoke ship in phase 1, because otherwise nobody can call the read tools. Category grants, the opt-out, the warning, and the audit viewer ship in phase 3. |
| 17 | May `action_trigger` run webhook and chat steps? | Yes, when the saved rule contains them. The call is Live and confirms by default. The client cannot pass its own URL or its own rule body. |
| 18 | Create and edit redeems in v1? | No. Delete is the guarded tool. Create and edit can be a later phase under the same confirmation rules. |

## Sources

In the repo, read 7 December 2026 at 0.19.1:

- `src/main/server.ts`, `src/main/loopback-guard.ts`, `src/shared/defaults.ts` — loopback bind, host and origin checks, port 4777.
- `src/shared/event-frame.ts` — scrubbed event frames.
- `src/shared/live-snapshot.ts` — live value keys and `readLiveValues`.
- `src/shared/moderation.ts` — `ModerationCommand` and the timeout cap.
- `src/shared/stream-edit.ts`, `src/shared/types.ts` — stream title updates.
- `src/shared/actions.ts`, `src/main/actions/runner.ts` — rule ids and the step walker.
- `src/main/runtime.ts`, `src/main/runtime-chat.ts` — redeems, `sendChat`, `postActionChat`, `actionsTest`, moderation entry.
- `packages/bot/src/http.ts`, `packages/bot/src/service.ts` — local bearer, `postActionChat`, command and timer routes.
- `src/shared/kick/signature.ts` — `secretsMatch`.
- `tests/architecture.test.ts` — the bot cannot import the desk.
- `docs/design/overlay-layout-editor.md`, `docs/design/live-data-and-fonts.md`, `docs/design/auto-updater.md` — the desk and bot split, the event socket, and the rule that the OBS client does not send `SetCurrentProgramScene`.

Outside the repo, read 7 December 2026 from the MCP TypeScript SDK docs (`modelcontextprotocol/typescript-sdk`):

- Package split: `@modelcontextprotocol/server` and `@modelcontextprotocol/client` are the sides. HTTP adapters are optional. `@modelcontextprotocol/sdk` is the v1 name.
- Stateless streamable HTTP: `NodeStreamableHTTPServerTransport` with `sessionIdGenerator: undefined`, and `createMcpHandler` wrapped for Node with `toNodeHandler` from `@modelcontextprotocol/node`.
- `createMcpHandler` serves protocol `2026-07-28` and, by default, stateless 2025-era requests on the same handler.
- Stdio: `StdioServerTransport` from `@modelcontextprotocol/server/stdio`, for a process whose own stdin is the MCP connection. That is the shim's shape, not the desk's.
