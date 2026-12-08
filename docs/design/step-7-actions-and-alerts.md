# Step 7: Actions and alerts

**Status: accepted** on 29 November 2026. The owner accepted the decisions below. Implementation follows the phased plan, one slice at a time.

The documents and API pages cited here were read on 29 November 2026. Where a vendor page and a second page disagree, both are quoted and the disagreement is left unresolved. Nothing in this document invents an event, a scope, a quota cost, or a transport that those pages did not describe.

## Accepted decisions

| Topic | Recommendation |
|---|---|
| Where actions run | Accepted. The runner stays in the desk, and only while `actions.json` has `enabled: true`. Routing chat through the bot does not move the matcher into the headless bot. |
| Chat posting | Decided. Through `BotChat.say`, the same call commands, thank-yous, and timers use. Embedded: a direct method. Remote: `POST /api/action-say` with the admin token. Never `RuntimeChat.sendChat`. |
| Twitch cheers | Decided. Add `bits:read` to the desk login and take cheers from `channel.cheer` version 1. IRC remains the source only until that scope is on the token. Do not subscribe to `channel.bits.use`. |
| Default | Off. A missing `actions.json` is off. No new EventSub subscription, Kick subscription, socket, or poll starts while it is off. |
| v1 steps | `chat`, `sound`, `alert`, `webhook`. A `feature` step is reserved and skipped until an allowlist exists. The allowlist is empty. |
| Config | New `actions.json` plus `action-secrets.json`. No new fields on `settings.json` or `bot.json`. |
| Chat text | A new interpolator with a fixed placeholder list. Do not pass action text through `expandTemplate`. |
| Sounds | Local cue on a chosen output, separate from the message chime. The future overlay frame carries no filesystem path. |
| Overlay | New loopback socket `/ws/events`. Leave `/ws/alerts` and `/ws/overlay-chat` alone. Do not design the overlay page. |
| Donations | Ko-fi and Fourthwall enter through the existing relay, on new paths, when those slices are reached. StreamElements and Streamlabs stay **not available yet**: the dashboard JWT's `tips:read` scope and a Streamlabs loopback redirect are still not stated in the official docs. No new dependency for either. Stream Cleric never handles a payment. |
| Duplicate platform events | Donation adapters emit tips only. They do not import follows, subs, cheers, or raids from StreamElements or Streamlabs. |
| Panic | One switch sets `enabled` to false, drops the queue, and closes donation sockets. A rate breaker can trip the same switch. |

## Current state

Stream Cleric 0.14.5 is two programs on one chat model. The desk is Electron. The bot is a Node service that can run inside the desk or on its own. `packages/bot` does not import `src/main`, `src/renderer`, or Electron. `src/shared` does not import those at runtime. `tests/architecture.test.ts` locks that. The window talks to the main process through `src/preload/index.ts` and the `StreamClericApi` contract in `src/shared/api.ts`.

There is no feature-flag module. Behavior is gated by settings, by `enabled` on bot items, and by environment variables such as `STREAMCLERIC_HOOK_PRIVATE_HTTP`.

### What already reacts to events

| Area | Where it lives | What it does today |
|---|---|---|
| Chat column | `RuntimeChat.acceptChat` in `src/main/runtime-chat.ts` | Shows a line, or drops it when its notice kind is hidden. |
| Notice feed | `src/shared/feed-toggles.ts` | Per-kind visibility. Hidden lines never reach the bot thank-you path. |
| Message chime | `src/shared/chat-alert.ts`, `src/renderer/chat-sound.ts`, Settings → Alerts | Optional local sound for new viewer messages. Off until turned on. `playChatChime` is the only caller. |
| Thank-you lines | `packages/bot/src/thanks.ts`, `BotChat.noteNotice` | Optional chat replies for follow, sub, resub, subgift, cheer, raid, and redemption. Off until turned on. Gift subs are held for 4 seconds so a burst can become one line. |
| Commands, keywords, timers, filters, quotes, hooks | `packages/bot/src/engine.ts`, `config.ts`, `chat-hook.ts` | The bot decides from a chat line or a timer tick. Hooks POST to a URL the streamer chose. |
| Redeems | `src/main/redeems/engine.ts`, `queue.ts`, `src/shared/redeems.ts` | Twitch channel-point redemptions. One queue. OBS hears them through `/overlay/alerts` and `/ws/alerts`. |
| Mod log | `src/shared/types.ts` `ModAction`, `src/main/runtime-chat.ts` | Private. Never posted to chat and never put on an overlay. |
| Stream info poll | `RuntimeChat.refreshStream`, every 60 seconds | Twitch Helix `GET /channels` and `GET /streams`. This fills the Stream info panel. |

`acceptChat` is the choke point for lines that are already parsed. It checks the platform switch, then the notice toggle, then `placeNotice`, then the chime, then `noteNotice`, then the chat bus. A hidden notice returns before the chime and before the thank-you. Actions must not hook in after that return, or hiding a follow in the column would silently disable the action.

Follow lines are `deskOnly` (`chatFromFollow` in `src/shared/parsers/eventsub-events.ts`). The overlay, the alert page, and `GET /api/chat/recent` skip `deskOnly` lines.

### Events the desk already receives

Twitch chat is IRC (`src/main/twitch/irc.ts`). A bits tag on PRIVMSG or USERNOTICE becomes `noticeKind: "cheer"` (`src/shared/parsers/twitch-irc.ts`).

Twitch EventSub uses two sockets. `NoticeSocket` (`src/main/twitch/notices.ts`) subscribes, when the scopes are present, to:

- `channel.moderate` version 2, for the private mod log
- `channel.chat.notification` version 1, for subs, resubs, gifts, raids, watch streaks, and mod anniversaries
- `channel.follow` version 2, scope `moderator:read:followers`

The redeem socket subscribes only to `channel.channel_points_custom_reward_redemption.add` (`src/main/redeems/eventsub.ts`). The login scopes are `REQUIRED_SCOPES` in `src/shared/scopes.ts`. `bits:read` is not among them, so the desk does not subscribe to `channel.cheer` or `channel.bits.use`.

`chatFromNotification` returns null for notice types it does not show. That includes `charity_donation`, `announcement`, `bits_badge_tier`, `pay_it_forward`, and `unknown`. `shared_chat_sub`, `shared_chat_resub`, `shared_chat_raid`, and the shared gift types are rendered as the ordinary sub, resub, raid, and gift kinds, with "shared from …" appended when Twitch names the other channel. `unraid` is rendered as a raid notice. An action mapper that trusted `noticeKind` alone would fire for another channel's shared chat and for a raid ending.

YouTube chat, Super Chats, Super Stickers, memberships, gifted memberships, and milestones come from the page reader (`src/shared/youtube/page-reader.ts`, `src/shared/parsers/youtube.ts`). That read does not spend Data API quota. Sending, deletes, bans, and the title do. Costs and the default 10,000 units per day are recorded in `src/shared/platform/youtube-quota.ts`, from Google's quota calculator, read November 2026. `bot.json` `youtubeApiPoll` stays off unless the page reader keeps failing.

Kick events are webhooks. The desk and the bot connect out to a relay. The relay checks Kick's signature and fans the event out. `KICK_EVENT_SUBSCRIPTIONS` in `src/shared/kick/api.ts` is `chat.message.sent`, `livestream.status.updated`, and `moderation.banned`. `KickConnection.take` (`src/shared/kick/connection.ts`) returns immediately when `event.source` is not `"kick"`. A new source on the same socket is ignored by today's client. The relay's WebSocket clients cannot inject events. `onFrame` accepts an auth message and then ignores further text frames (`packages/relay/src/server.ts`).

### Overlays and audio

`OverlayServer` (`src/main/server.ts`) listens on `127.0.0.1` only. The port defaults to 4777. Host and Origin checks are `src/main/loopback-guard.ts`.

| Path | Role |
|---|---|
| `GET /overlay` | Chat and alerts together. `?layer=chat` or `?layer=alerts` shows one. Alert audio stays in the top page. |
| `GET /overlay/alerts`, `/ws/alerts` | Redeem video and sound queue. Frames are `overlay-hello`, `alert-play`, and `alert-stop`. |
| `GET /overlay/chat`, `/ws/overlay-chat` | Chat overlay. |
| `GET /api/chat/recent` | Recent chat, without `deskOnly` lines. |

The redeem queue plays one job at a time (`AlertQueue` in `src/main/redeems/queue.ts`). A stalled job is timed out from the job's own duration. That protocol is the OBS browser source streamers already use. A generic alert must not be pushed onto it. A redeem sound is heard by the stream because OBS plays the browser source. The message chime is the opposite: Settings tells the streamer to pick an output OBS does not capture.

Output listing and fallback live in `src/shared/audio-output.ts`. Playback uses Web Audio `setSinkId` when Chromium exposes it, then an `HTMLAudioElement` sink, then the default output (`src/renderer/chat-sound.ts`). The renderer may request `speaker-selection` and nothing else audio-related (`src/main/session-permissions.ts`). Camera, microphone, and screen capture stay denied. A local file is accepted only by `isSafeSoundPath` (absolute path, no `..`, no URL, audio extension) and `sniffAudio` on the first bytes.

### Bot, hooks, and secrets

`bot.json` is normalized on load by `normalizeBotFile` (`packages/bot/src/config.ts`). There is no version field. Golden pairs under `tests/fixtures/config/` are the compatibility contract. Hooks are capped at 20. A hook URL is checked by `checkHookUrl` and again, after DNS, by `packages/bot/src/hook-guard.ts`. Link-local, metadata addresses, and non-canonical IP spellings are refused. Redirects are not followed. The body is HMAC-SHA256 in `X-Stream-Cleric-Signature` when a secret is set. A line Stream Cleric just posted is remembered by `noteOutgoing` / `consumeOutgoing` so the echo cannot fire the hook. History older than about 12 seconds is skipped (`HOOK_BACKFILL_MS`).

`expandTemplate` (`packages/bot/src/template.ts`) substitutes `{user}`, `{amount}`, `{random:…}`, and the channel facts. The replacement value is inserted without a second scan. A `{random:…}` choice is scanned again. Viewer text that lands inside a random choice would be scanned. Action chat must not use this function.

Commands, thank-yous, hook replies, and timers all post through `BotChat.say` (`packages/bot/src/bot-chat.ts`). `say` checks `platformAllowed`, records the line with `noteOutgoing`, then calls `platform.sendMessage`. `postBot` is the thank-you wrapper: it trims to 450 characters and calls `say`. `noteNotice` maps every platform other than YouTube onto Twitch before that post. Action chat does not go through `noteNotice`, and it does not copy that remap. A Kick chat action posts on Kick.

Who `say` posts as:

| Platform | Account | Length the sender enforces |
|---|---|---|
| Twitch | `bot.json` `accounts.twitch`. `channel` uses the signed-in channel token through the desk bridge (`bot-state.ts`). `bot` uses the separate bot login. `sendMessage` in `twitch-adapter.ts` trims to 450 and returns without throwing when the broadcaster id or the sender id is empty. | 450 |
| YouTube | `accounts.youtube`, same two modes. `insertMessage` trims to 200. `ensureChat` throws "YouTube is not live, so the bot cannot post yet." A successful insert costs 20 quota units (`liveChatMessagesInsert`). | 200 |
| Kick | No second account. `KickChatPlatform` posts as the signed-in Kick user. `connection.send` throws above `KICK_CHAT_MAX` (500). Kick stays off until the enabled-platform list names it (`platformAllowed`). | 500 |

The desk reaches an embedded bot by calling `getBot().service` (`src/main/stages/bot.ts`). In server mode it does not start that process. `RuntimeBot.botOps` (`src/main/runtime-bot.ts`) uses `RemoteBot` (`src/main/bot-remote.ts`), which sends `Authorization: Bearer` with the admin token from `bot-link.json`. The bot accepts that token as its API key (`authorizedLocal` in `packages/bot/src/http.ts`). There is no say route today. The HTTP server allows 600 requests per minute per client address. Portal routes under `/portal/api/` use a moderator cookie, not that key.

`decideChat` ignores a line whose user id is empty or equals the posting identity. Hooks skip a line `echoOfOurs` matches against `noteOutgoing`, including when the bot posts as the channel. The desk composer is a different sender: `RuntimeChat.sendChat` posts as the signed-in desk account, waits 800 ms between sends, and is not used by the bot.

Secrets are written with `writePrivateJson` (`src/shared/private-file.ts`): mode `0600` and directory `0700` on Linux and macOS. Windows keeps the profile ACL (`src/shared/private-mode.ts`). Kick's relay secret is `kick-relay.json`, not `settings.json`. The StreamElements JWT used by the one-shot importer is a bot secret. Logs go through `src/shared/redact.ts`.

Config paths are `src/shared/paths.ts`. Linux uses `$XDG_CONFIG_HOME/stream-cleric` or `~/.config/stream-cleric`. Windows uses `%APPDATA%\Stream Cleric`. macOS uses `~/Library/Application Support/Stream Cleric`.

### Tabs and settings

The top bar is `DESK_TABS` in `src/shared/desk-tabs.ts`: Chat (locked), Redeems (also hidden while Twitch is off), Stream info, Chat overlay, TTS, Bot. Settings is the gear and is not in that list. `tabs.hidden` removes a button. It does not stop the bot, a connection, or an overlay. A file with no `tabs` key shows every tab in `DESK_TABS`. Adding an id to that array would put a new button on every existing install. The Actions tab has to be gated before `tabInBar`.

Settings sections are `SETTINGS_SECTIONS` in `src/renderer/settings-form.ts`: Platforms, Chat & Bot, Tabs, Alerts, Moderation, App, Advanced. The Save button writes `SettingsFormDraft` only. The bot link and several secrets already save through their own calls.

### Tests that lock today's behavior

Vitest, `npm test`, no network. The files an actions change is most likely to disturb:

- `tests/architecture.test.ts`
- `tests/config-files.test.ts` and `tests/fixtures/config/`
- `tests/redeems.test.ts`, `tests/overlay-handshake.test.ts`, `tests/overlay-pages.test.ts`, `tests/chat-overlay.test.ts`
- `tests/notices.test.ts`, `tests/eventsub-sockets.test.ts`
- `tests/chat-alert.test.ts`, `tests/audio-output.test.ts`
- `tests/chat-hook.test.ts`, `tests/bot.test.ts`, `tests/bot-service.test.ts`, `tests/bot-http-api.test.ts`, `tests/timers.test.ts`
- `tests/kick-relay.test.ts`, `tests/security.test.ts`, `tests/secrets.test.ts`
- `tests/settings-screen.test.ts`, `tests/moderation.test.ts`, `tests/mod-log.test.ts`

## Goals and non-goals

### Goals

1. A streamer can define a small list of actions that run when something happens on Twitch, YouTube, or Kick, using events those platforms actually deliver.
2. One platform-neutral event is the input. The same event is what a later browser-source overlay subscribes to.
3. Ko-fi, Fourthwall, StreamElements, and Streamlabs can notify Stream Cleric of a tip. Stream Cleric stores no card data, starts no checkout, and calls no payout or refund API.
4. A desktop with no public port can still receive the services that only offer webhooks, by the relay pattern Kick already uses.
5. Each slice can merge on its own, stays off until the streamer turns it on, and can be reverted without migrating `settings.json` or `bot.json`.

### Non-goals

- The overlay page, its layout, its CSS, and its OBS setup. This step only names the socket and the frame.
- Replacing bot commands, timers, filters, quotes, hooks, or thank-yous.
- Posting action chat through `RuntimeChat.sendChat` or any other desk-account sender.
- Changing redeem mappings, the redeem queue, or `/ws/alerts`.
- Playing action audio through the redeem overlay.
- A generic "run any Stream Cleric feature" step. Moderation, shell, and "send this viewer text as a command" are out.
- Twitch charity donations. `charity_donation` already returns null from `describeNotice` and stays that way.
- `channel.bits.use`, custom Power-up redemptions, the Bits leaderboard, and Get Custom Power-up. `bits:read` allows them. This design does not call them.
- Hype trains, polls, predictions, goals, ads, announcements, watch streaks, and mod anniversaries as action triggers.
- YouTube Data API chat polling or `liveChatMessages.streamList` as an alert source. The page reader already delivers the paid and membership events.
- Payment processing, tip jars inside Stream Cleric, currency conversion, and receipts.
- A hosted Stream Cleric relay. The self-host relay remains the path. Hosting can run that same process later, which is the note already in `docs/kick-relay.md`.
- New runtime dependencies.

## Unified event schema

Proposed module: `src/shared/stream-event.ts`. Pure data. No Electron, no network.

```ts
type StreamPlatform = "twitch" | "youtube" | "kick" | "donation";

type StreamEventKind =
  | "follow"
  | "sub"
  | "resub"
  | "gift"
  | "cheer"
  | "raid"
  | "redeem"
  | "superchat"
  | "supersticker"
  | "membership"
  | "gift-membership"
  | "milestone"
  | "kicks"
  | "stream.online"
  | "stream.offline"
  | "chat.command"
  | "tip";

interface StreamEvent {
  v: 1;
  id: string;            // stream-cleric id, stable for one occurrence
  sourceId: string;      // platform or provider id, used for dedupe
  kind: StreamEventKind;
  platform: StreamPlatform;
  provider: "" | "kofi" | "fourthwall" | "streamelements" | "streamlabs";
  channel: string;
  at: number;            // unix ms
  actor: { id: string; login: string; displayName: string };
  amount: { minor: number; currency: string; display: string } | null;
  text: string;          // plain text, already sanitized, may be empty
  count: number;         // 1 when the source has no count
  test: boolean;
  origin: "live" | "shared" | "replay";
}
```

`origin: "shared"` is defined so a later version can represent shared chat. v1 producers do not emit it. Shared-chat Twitch notice types are dropped before an event exists.

Rules for every producer:

- The kind union is closed. An unknown kind does not become `tip` or `chat.command`.
- `text`, names, and `amount.display` pass through one sanitizer: strip NUL and other C0 controls, strip newlines, cap the length (40 for a display name, 200 for text, 40 for a display amount), and reject a value that is not a string.
- No raw provider body is attached. Email, shipping, verification tokens, OAuth tokens, and signature headers never get a field.
- `amount.minor` is an integer in the currency's minor unit (cents for USD). `null` means the source did not give a trustworthy number. A rule with a minimum amount does not match an event whose amount is null. Null is not zero.
- `id` is `kind + ":" + platform + ":" + provider + ":" + sourceId`, clipped. Producers that lack a source id do not invent one from the display name alone. A follow uses Twitch's user id plus `followed_at`, which `chatFromFollow` already uses.
- `test: true` is set by the in-app test button and by a provider payload that says it is a test. Rules ignore test events unless that rule sets `allowTest: true`.

### Amount parsing

Do not add a decimal library.

- A decimal string (`"3.00"`, `"13.37"`, `"3.5"`) is accepted when it is digits, with at most two digits after a dot. A leading minus, an exponent, and a thousands separator are rejected. The fractional part is padded to two digits, so `"3.5"` and `"3.50"` are both 350 minor units and `"3"` is 300.
- A JSON number is accepted only when it is finite, non-negative, and within `1e-6` of a whole minor unit after scaling by 100. Otherwise the amount is null and the event is skipped when the rule required an amount. This refuses a float that is not a clean cent value instead of guessing.
- YouTube's `amountDisplayString` may be kept as `display`. Minor units come from `amountMicros` divided by 10,000 when that integer division is exact (micros to cents). The page reader today stores a display string on `ChatMessage.amount`. v1 may leave `minor` null for page-reader events and still show `display`. A minimum-amount filter then will not match those events until a mapper reads the numeric field. That limit is deliberate.

### What emits an event

| Kind | v1 source | Held back |
|---|---|---|
| `follow` | Twitch `channel.follow` v2, already subscribed | YouTube has no follow push. Kick `channel.followed` exists and is not subscribed. |
| `sub`, `resub`, `gift` | Twitch `channel.chat.notification` notice types `sub`, `resub`, `sub_gift`, `community_sub_gift`, `gift_paid_upgrade`, `prime_paid_upgrade` | Any `shared_chat_*` type. `prime_paid_upgrade` is a `sub` because the column already shows it as one. |
| `cheer` | Twitch `channel.cheer` version 1 once `bits:read` is on the desk token. Until then, the IRC bits tag. | `channel.bits.use` and any payload whose `type` is present and is not `cheer`. `bits_badge_tier` stays dropped. |
| `raid` | Twitch notice type `raid` only | `unraid`. `shared_chat_raid`. Kick's published event list has no raid. YouTube has no raid in the Data API. |
| `redeem` | The redeem engine's existing redemption callback, once | The chat-column redemption line, so one redeem cannot fire twice. Kick `channel.reward.redemption.updated` is not subscribed. |
| `superchat`, `supersticker`, `membership`, `gift-membership`, `milestone` | YouTube page-reader lines that already use those notice kinds | A Data API poll of the same chat. |
| `kicks` | None in v1 | Kick `kicks.gifted`, until a later gated subscription. It is not a `cheer` and not a `tip`. |
| `stream.online`, `stream.offline` | None until the stream-status slice | The 60-second Helix poll. Edge-detecting that poll as well as EventSub would double-fire. |
| `chat.command` | A chat line on Twitch, YouTube, or Kick whose first token is the rule's command | Bot decisions. The bot still runs on its own. |
| `tip` | The donation adapters below | Streamlabs or StreamElements follows, subs, bits, and raids. |

Twitch mapping uses the raw `notice_type` inside `NoticeSocket`, next to the call that already builds the chat line. It does not parse the rendered sentence. YouTube mapping uses the `noticeKind` the page-reader parser already assigns, because that parser does not fold an unrelated type into those kinds. Kick mapping, when the later slice subscribes, uses `Kick-Event-Type` and not the chat text.

Feed toggles do not apply. A follow hidden in the column can still run an action. Platform switches do apply. A platform that is off produces no event and no action.

`chat.command` is matched on the desk from the same chat lines the column sees, including lines the bot also handles. The match is one word, case-insensitive, with an optional leading `!`. No regular expressions.

## Action model and storage

Proposed module: `src/shared/actions.ts`, same purity rules as the event module.

### File

`actions.json` in the config directory from `configDir()`.

```json
{
  "version": 1,
  "enabled": false,
  "sound": { "volume": 0.7, "outputDeviceId": "" },
  "limits": { "stepsPerMinute": 60, "chatPerMinute": 8, "queueCap": 20 },
  "rules": []
}
```

`enabled: false` is the panic switch as well as the feature switch. One boolean, so there is no second flag to forget.

A rule:

```ts
interface ActionRule {
  id: string;
  name: string;
  enabled: boolean;
  kinds: StreamEventKind[];
  platforms: Array<"twitch" | "youtube" | "kick" | "donation">; // empty = every platform that emits the kind
  providers: Array<"kofi" | "fourthwall" | "streamelements" | "streamlabs">; // empty = all providers
  command: string;          // required when kinds includes chat.command, otherwise empty
  rewardTitle: string;      // optional redeem filter, matched on title, case-insensitive
  minMinor: number | null;  // null = no minimum
  currency: string;         // required when minMinor is set. No conversion.
  cooldownMs: number;
  userCooldownMs: number;
  allowTest: boolean;
  steps: ActionStep[];
}

type ActionStep =
  | { id: string; type: "chat"; text: string; platforms: Array<"twitch" | "youtube" | "kick"> }
  | { id: string; type: "sound"; path: string; volume: number | null }
  | { id: string; type: "alert"; title: string; durationMs: number }
  | { id: string; type: "webhook"; url: string; secretSet: boolean }
  | { id: string; type: "feature"; feature: string };
```

v1 caps, applied by the normalizer: 30 rules, 5 steps each, name and command clipped, template text clipped at 450 characters (the thank-you cap), cooldown from 0 to 24 hours, alert duration from 1 second to 30 seconds, sound volume from 0 to 1. `feature` steps are kept in the file but the runner skips them. The normalizer does not delete them, so a later allowlist can start honoring one without a migration.

Empty `platforms` on a chat step means the event's own platform when that platform is twitch, youtube, or kick. A `tip` has platform `donation`, so a chat step on a tip must name at least one real chat platform or the step fails and is logged. Those names are the platforms passed to the bot. They are not a desk send target.

### Secrets

`action-secrets.json`, written only through `writePrivateJson`. Shape:

```json
{
  "webhooks": { "<ruleId>.<stepId>": "hmac secret" },
  "donations": {
    "streamelements": { "token": "", "tokenType": "jwt", "room": "" },
    "streamlabs": { "accessToken": "", "refreshToken": "", "clientId": "", "clientSecret": "" }
  }
}
```

Ko-fi and Fourthwall secrets stay on the relay, in its environment, because the relay is what verifies those webhooks. They are not copied into the desktop file. The renderer receives booleans (`secretSet`, `streamelements`, `streamlabs`) and never the secret. IPC that saves a secret takes the new value and returns only the boolean.

The bot's StreamElements import token is a different file. The actions UI can offer "copy the import token", which copies once. Clearing the import token does not clear the actions token.

### Versioning and migration

`normalizeActions(value, currentVersion)` is the reader, in the style of `normalizeBotFile`.

- Missing file, empty file, or `enabled` absent: version 1 defaults, `enabled` false. The runner does not start.
- `version` missing on an otherwise empty object: treat as version 1.
- `version` equal to the current version: normalize in memory. Unknown rule fields are dropped from the in-memory copy. Unknown step `type` strings are preserved and skipped.
- `version` lower than current: run `migrateActions` from that version to current, then normalize. v1 has no older version. The function exists so the next change has somewhere to go.
- `version` higher than this build, or not an integer: do not rewrite the file. Force `enabled` false in memory and surface "This actions file was written by a newer Stream Cleric." The streamer can turn nothing on until they update or move the file aside.

Writes happen in three places only:

1. The Actions editor saves the rules it is editing.
2. The Settings checkbox writes `enabled` by reading the JSON, setting that boolean, and writing it back. It does not pass the file through the lossy normalizer.
3. The panic switch and the rate breaker use that same boolean write.

Loading never writes. A golden fixture `tests/fixtures/config/actions-v1.json` with `actions-v1.expected.json` locks the normalize result. A second fixture with `version: 99` locks the refusal.

`action-seen.json` stores dedupe keys and expiry only, no message text and no amounts. It is pruned on load to 48 hours and 1,000 keys. It is private. It is not part of the versioned config.

## Execution engine

Proposed home: `src/main/actions/runner.ts`, constructed from the desk runtime only when the normalized file is `enabled`. The headless bot does not construct it and does not read `actions.json`. A chat step asks the bot to post. It never calls `RuntimeChat.sendChat`, the desk platform `deliver` methods, or the chat box.

### How the runner reaches the bot

One method, implemented on `BotService` in `packages/bot`. No Electron import. `tests/architecture.test.ts` stays as it is, because `packages/bot` still does not import `src/main`, `src/renderer`, or Electron, and `src/shared` still does not import the bot at runtime. The result type can live next to the method. `src/main` already imports the bot. The renderer only sees log strings over IPC.

```ts
interface ActionSayRequest {
  text: string;
  platforms: Array<"twitch" | "youtube" | "kick">;
}

type ActionSaySkip =
  | "bot-stopped"
  | "platform-off"
  | "no-account"
  | "cannot-send"
  | "not-live"
  | "too-long"
  | "empty"
  | "refused"
  | "unreachable"
  | "rate"
  | "error";

interface ActionSayPlatformResult {
  platform: "twitch" | "youtube" | "kick";
  posted: boolean;
  reason: "" | ActionSaySkip;
  detail: string;
  sentText: string;
}
```

`postActionChat` checks each requested platform, then calls the existing `say` for the ones that pass. `say` is what records `noteOutgoing` and calls `sendMessage`. Command, timer, and thank-you code keeps calling `say` the way it does now. `postActionChat` does not call `decideChat`, `noteNotice`, or `expandTemplate`.

Both setups call that one method:

| Bot link | Call | What it must not do |
|---|---|---|
| `embedded` | `getBot().service.postActionChat(...)` in process. | Do not HTTP-loop to the bot's own port. If `getBot()` is null, every platform is `bot-stopped`. |
| `server` | `RemoteBot` posts `POST /api/action-say` with the admin bearer token, the same header as the other admin routes. | Do not call the embedded service. Do not start a local bot to "help". |

The route is `/api/action-say` only. It is not registered with `apiPath`, so `/portal/api/action-say` does not exist and a moderator cookie cannot post. Auth is the existing API-key check. The body is `{ "text", "platforms" }`. An unknown platform name is HTTP 400 and posts nothing. A stopped bot returns 200 with `bot-stopped` on each platform rather than a transport error, so the desk can show the reason. HTTP 401 and a connection failure become `unreachable` for every requested platform. HTTP 429 becomes `rate` and is not retried.

The desk runner treats any throw, any `posted: false`, and any missing bot as a skip. There is no second sender. In particular, a Twitch bot account that is logged out does not fall through to the channel token, and a YouTube or Kick failure does not fall through to `sendChat`.

`postActionChat` returns a reason instead of copying today's silent returns. `say` still returns immediately when the platform is off, and Twitch `sendMessage` still returns without throwing when the sender id is empty. Those stay, so commands do not change. The action method checks first:

| Check | Skip reason |
|---|---|
| Service stopped, or no bot handle | `bot-stopped` |
| `platformAllowed` is false, including Kick left out of the enabled list | `platform-off` |
| Platform has no `send` capability | `cannot-send` |
| `postingIdentity()` is null (no Twitch sender, no YouTube account, no Kick token) | `no-account` |
| Twitch text longer than 450, YouTube longer than 200, Kick longer than 500 code points | `too-long` |
| Empty after trim | `empty` |
| First visible character is `!`, `/`, or `.` | `refused` |
| YouTube `ensureChat` throws because the broadcast is not live | `not-live` |
| `sendMessage` throws | `error`, detail from `safeError` |

A platform that passes is posted as whatever account the bot is already configured to use. `accounts.twitch: "channel"` and `accounts.youtube: "channel"` post as the channel, because that is how commands post. That is the bot path. It is not the desk fallback. `accounts.twitch: "bot"` with no separate login is `no-account`, and the channel token is not used. Kick has no second account, so a connected Kick bot posts as its own signed-in Kick user (`kick-tokens.json` on that bot). A missing Kick login is `no-account`. The desk's Kick sender is not used in either case.

Per platform, one result. A YouTube skip does not cancel a Twitch post in the same step. `sentText` is the text `say` actually handed to `sendMessage` (YouTube collapses whitespace). The action log stores the reason and the platform, not `sentText`.

### Queue and order

One queue in the main process. A matching event enqueues one job per matching rule, in file order. Steps inside a job run in array order. The worker runs one job at a time so two chat lines cannot interleave.

The queue holds at most `queueCap` waiting jobs (default 20). The job that is already running stays. A new job past the cap drops the oldest waiting job and logs the drop. Waiting jobs are not persisted. A quit drops them.

### Cooldowns and limits

Cooldowns use a monotonic clock (`performance.now`), not `Date.now()`, so a wall-clock step does not expire or extend them. Event `at` stays wall-clock because it is a timestamp from the provider.

Checked before enqueue, in order:

1. Master `enabled`.
2. Test events require `allowTest`.
3. Kind, platform, provider, command, reward title, and minimum amount.
4. Rule cooldown, then per-actor cooldown. Actor key is `platform + ":" + (id or login lowercased)`. An empty actor shares one bucket so anonymous events cannot bypass the user cooldown by omitting an id.
5. Global step budget and global chat budget, counted when the job is enqueued.

Defaults: 60 steps and 8 chat steps in a rolling 60 seconds, per the file's `limits`, clamped by the normalizer to at most 120 and 20. A chat step counts against both. Crossing either budget trips the breaker: `enabled` is written false, the queue is cleared, donation sockets close, and a toast says actions paused because too many ran in one minute. The streamer turns them back on. The numbers are a starting point; see the open questions.

A gift bomb of 50 is 50 events. The user cooldown and the global budget are what stop 50 chats. v1 does not batch gifts. The bot's 4-second gift hold stays inside thank-yous and is not reused here, so the two features cannot block each other.

### Chat interpolation and loops

Action chat uses a separate interpolator. Placeholders are exactly `{user}`, `{login}`, `{amount}`, `{currency}`, `{text}`, `{count}`, `{platform}`, and `{kind}`. Each value is inserted after sanitizing, and the result is not scanned again. Unknown braces stay as text. There is no `{random}`.

The runner refuses the whole step, and does not call the bot, when the finished line is empty or its first visible character is `!`, `/`, or `.`. That refusal is what stops an action from invoking a bot command or a slash command. Viewer text cannot add a second line because newlines were stripped. Length is per platform inside `postActionChat`, so a 300-character line can post on Twitch and Kick and skip on YouTube with `too-long`.

Loop prevention has three layers, and all three stay:

1. `say` calls `noteOutgoing` before `sendMessage`. The echo comes back through the bot's own reader. `decideChat` drops it when the author id is the posting identity. `echoOfOurs` drops it for hooks, including when the posting identity is the channel account. Action code must not add a second send that skips `say`.
2. The desk's `chat.command` matcher does not trust the bot's memory, because the echo also arrives on the desk's IRC, page reader, or Kick socket. When a result says `posted`, the runner stores `{ platform, sentText }` for two minutes and runs `consumeOutgoing` before a command match. It also skips a line whose author id is the posting identity from the bot snapshot (`platforms[].account` / the ids `alertPosters` already collects). A viewer who copies the text can still match. The posting account cannot.
3. A chat step does not emit a `StreamEvent`. A webhook response is not posted and is not parsed as an action.

While the bot posts as the channel, the streamer's own typed lines share that author id, so they do not match `chat.command` actions. Viewer lines still do. The test button does not depend on a chat echo.

The desk's 800 ms `sendChat` gap does not apply, and it is not bypassed, because `sendChat` is not called. The bot has no per-message gap of its own. Timers and commands can already post in the same second. Action chat uses the runner's budget instead: 8 chat steps in a rolling 60 seconds, counted when the job is enqueued, including a step whose every platform skips. The worker is serial. A remote 429 is `rate`, with no retry loop. The bot's 600 requests per minute stay in front of `/api/action-say` and are not raised. Twitch, YouTube, and Kick keep the limits inside the existing `sendMessage` implementations. A YouTube post still costs 20 Data API units, the same as a bot command, and only after `ensureChat` finds a live chat.

### The alert frame and the overlay seam

`/ws/events` is a new path on the existing loopback server, with the same host and Origin checks. It is registered in the slice that publishes events, not before. Clients receive text frames. Client text is ignored, same as an authenticated relay client.

```json
{ "v": 1, "type": "stream-event", "event": { } }
{ "v": 1, "type": "alert", "alert": {
  "v": 1,
  "id": "alert-id",
  "eventId": "event-id",
  "title": "New follower",
  "user": "Ada",
  "amount": "",
  "text": "",
  "durationMs": 5000
} }
```

`stream-event` is sent for every event the runner accepts, including ones that match no rule, so a future overlay can show follows without a duplicate subscription to Twitch. It is sent only while actions are enabled. `alert` is sent when an `alert` step runs.

The frame has no file path, no URL, no email, and no raw body. v1's `sound` step plays locally inside the desk. It does not add a sound to this frame. When an overlay later plays audio, it plays from media the streamer assigned in that overlay, not from a path the desk sent. Putting both on the same step would play twice. Keeping them apart is the point of two step types.

`/ws/alerts` frames stay `alert-play` and `alert-stop`. Redeem tests should snapshot a redeem frame so a change to that JSON fails CI.

### Sound

The sound step reads a local file through the existing IPC that already checks `isSafeSoundPath` and `sniffAudio`. Playback is a sibling of `playChatChime`, not a call to it, so a chime cooldown cannot mute an action and an action cannot move the chime's device. Volume falls back to `actions.json` `sound.volume`, then 0.7. The device falls back to `sound.outputDeviceId`, then the message-chime device, then the system default. Unplugged devices use `resolveOutputDeviceId`.

### Webhook step

Outbound POST of the sanitized `StreamEvent` JSON. URL checks are `checkHookUrl` plus the DNS re-check in `hook-guard.ts`. Timeout default 5 seconds, clamped 500 ms to 15 seconds, the hook bounds. No redirects. When a secret is set, `X-Stream-Cleric-Signature: sha256=<hex>` over the raw body, the same header chats hooks use. The response body is discarded. Failure is a log line with the hook-style redacted URL (origin and path, no query).

### Failure, logging, panic

A failed step logs and the next step in that job still runs. One chat failure does not skip the sound.

The log is a ring of 200 entries in memory: time, rule id, event kind, platform, step type, and a short result. It is shown on the Actions tab. It is not written to chat, not broadcast on `/ws/events`, and not put in the mod log. Message text is omitted. Secrets, query strings, and emails are omitted. The existing redactor still wraps any thrown error.

The panic control writes `enabled: false`, clears the queue, and closes StreamElements and Streamlabs sockets. It does not delete rules or secrets.

## Per-platform event availability

Twitch limits below are from [Managing EventSub Subscriptions](https://dev.twitch.tv/docs/eventsub/manage-subscriptions/) and the subscription-type pages, read 29 November 2026. WebSocket transport: at most 3 connections per user token and client id, 300 enabled subscriptions per connection, and `max_total_cost` 10. Stream Cleric already opens two connections (notices and redeems). Stream status has to join the notice socket. A third socket is not part of this design.

Subscriptions that require the user to authorize the app cost 0. `stream.online` costs 0 when that broadcaster has authorized the app, and costs 1 when they have not. The manage-subscriptions page states both. Stream Cleric's token already carries scopes for the logged-in user, so `stream.online` and `stream.offline` for that user should cost 0. A `twitchChannel` that is a different broadcaster, who has not authorized this client, would cost 1 each. Either way the pair fits under 10. They are still gated on `enabled`, so today's installs do not gain the subscription.

| Event | Twitch | YouTube | Kick |
|---|---|---|---|
| Follow | Available now. `channel.follow` v2, scope `moderator:read:followers`. | No push in the Data API. The page reader does not emit follows. Not available. | `channel.followed` v1 is in Kick's event list. Stream Cleric does not subscribe. |
| New sub | Available now, inside `channel.chat.notification` (`sub`). A separate `channel.subscribe` subscription would duplicate it and is not added. | No Twitch-style sub. Memberships come from the live chat the page reader already parses. | `channel.subscription.new` v1 exists. Not subscribed. |
| Resub | Available now (`resub`). | No equivalent event found. | `channel.subscription.renewal` v1 exists. Not subscribed. |
| Gifted sub | Available now (`sub_gift`, `community_sub_gift`). | Gifted memberships come from the page reader. | `channel.subscription.gifts` v1 exists. Not subscribed. Anonymous gifters are in Kick's sample payload. |
| Cheer / bits | `channel.cheer` version 1, scope `bits:read`, condition `broadcaster_user_id` only. IRC bits tag until that scope is granted. | No bits. Super Chat is the paid chat event. | No bits event. `kicks.gifted` is a different currency. Not subscribed. |
| Raid | Available now (`raid`). `unraid` is not a raid action. | No raid event in the Data API pages read. | No raid event in the Kick event-type list read. |
| Channel points | Available now on the redeem socket. | No channel points. | `channel.reward.redemption.updated` v1 exists, with status `pending`, `accepted`, or `rejected`. Not subscribed. The Redeems panel stays Twitch-only. |
| Super Chat, Super Sticker, membership, gift membership, milestone | No. | Available now from the page reader, without quota. | No. |
| Chat command | Available now from IRC. | Available now from the page reader. | Available now from `chat.message.sent`. |
| Stream start / end | `stream.online` and `stream.offline` v1 exist, no scope of their own. Not subscribed today. The 60-second Helix poll stays the Stream info source and is not an action source. | The desk already tracks live from the page reader. A later slice can edge-detect that status. No extra Data API call. | `livestream.status.updated` is already subscribed. `is_live` distinguishes start from end. A later slice can map it. |
| Donation / tip | Not a Twitch event. Charity notices stay dropped. | Not a Data API event. Super Chat is not a tip. | Not a Kick event. |

YouTube quota, if someone later proposes polling chat anyway: `liveChatMessages.list` costs 5 units per call. Polling every 10 seconds for 8 hours is 2,880 calls, 14,400 units, above the default 10,000, and those units are shared with sends (20), bans (200), and title updates (50 plus 1). `liveChatMessages.streamList` is documented at 5 units per call and is described as one long-lived connection. This design does not verify how many units a reconnecting multi-hour stream spends, and it does not add that call. The page reader remains the YouTube source.

Kick subscription limits stated in the public swagger: 10,000 subscriptions per event type per app, and 1,000 for `chat.message.sent` on an unverified app. Webhooks that fail for more than a day are unsubscribed by Kick. The relay already answers `204` after a verified Kick event. New Kick event types are a separate slice and are not added to `KICK_EVENT_SUBSCRIPTIONS` while actions are off.

Action chat uses the bot's existing `sendMessage` limits: Twitch 450, YouTube 200 and 20 quota units, Kick 500. This design does not raise them and does not add a desk send path beside them.

## Twitch cheers

Decided. Cheers use `channel.cheer`. The pages below were read on 29 November 2026.

Verified from [Channel Cheer](https://dev.twitch.tv/docs/eventsub/reference/channel/) and [Twitch scopes](https://dev.twitch.tv/docs/authentication/scopes/):

| Item | Value |
|---|---|
| Subscription type | `channel.cheer` |
| Version | `1` |
| Scope | `bits:read` on a user access token. Stream Cleric's EventSub already uses a user token, which WebSocket transport requires. |
| Condition | `broadcaster_user_id` only. No `moderator_user_id`. |
| Payload used | `is_anonymous`, `user_id`, `user_login`, `user_name` (the three user fields are null when anonymous), `message` (a string), `bits` (an integer). |
| Cost | A subscription that requires the user to authorize the app costs 0. The manage-subscriptions page uses `channel.cheer` with `bits:read` as that example. It joins the existing notice socket. It does not open a third WebSocket. |

`bits:read` is documented as "View Bits-related products and redemptions for a channel." The same row lists Get Custom Power-up, Get Bits Leaderboard, EventSub `channel.bits.use`, `channel.cheer`, and custom Power-up redemption. `channel.bits.use` version 1 fires for `cheer`, `power_up`, and `custom_power_up`. This design requests the scope and subscribes only to `channel.cheer`. It does not call the Bits leaderboard or the custom Power-up endpoints, and it does not subscribe to `channel.bits.use` or the custom Power-up redemption event. `channel.chat.notification` type `bits_badge_tier` stays a null notice, as `describeNotice` already returns null for it.

`channel.cheer` does not document a `type` field. If a payload has `type` and the value is not `cheer`, the mapper drops it. Unknown extra fields are ignored. A cheer amount is `currency: "BITS"` and `minor` equal to `event.bits`. A rule whose currency is `USD` does not match it. An anonymous cheer uses an empty actor id and the display name `someone`.

Unverified: whether `bits:read` on the logged-in user authorizes `channel.cheer` when `twitchChannel` is a different broadcaster. The notice socket already looks up that broadcaster id for follows. The cheer subscribe uses the same id. A 403 is logged, the other notice subscriptions stay up, and IRC remains the cheer source. There is no documented shared id between this event and the IRC `bits` tag, so dedupe cannot use one.

### Scope change

Add `bits:read` to `REQUIRED_SCOPES` in `src/shared/scopes.ts`. The device-code login in `src/main/twitch/oauth.ts` already sends that array as `scopes`. A new login is the only request. Do not add a second OAuth flow.

Refresh does not grant it. `refresh` stores the scopes returned for the existing token. It does not send `REQUIRED_SCOPES`. An old token stays valid for every scope it already has. Do not clear it, and do not disconnect IRC, the redeem socket, or moderation because `bits:read` is absent.

`missingScopes()` will list `bits:read` on that old token, because it diffs the token against `REQUIRED_SCOPES`. Detection is that list. Nothing else needs a new store.

`NoticeSocket.subscribeAll` gains one more guarded subscribe, in the same style as follows:

- The scope is missing: do not call subscribe for `channel.cheer`. Append `bits:read for cheers` to the existing one-time scope sentence. Chat, redeems, follows, subs, and the mod log still subscribe exactly as they do now.
- The scope is present: subscribe to `channel.cheer` version `1` with `{ broadcaster_user_id }` on the notice socket. A 403 or other failure uses `trySubscribe`. It does not cancel `channel.moderate`, `channel.chat.notification`, or `channel.follow`.
- `BOT_SCOPES` in `packages/bot/src/config.ts` does not gain `bits:read`. The bot does not subscribe to cheers. The separate bot login is not asked to consent again.

### What the window shows

Settings → Platforms already prints "This login is missing a permission. Log out and log in again to grant it." when `auth.missingScopes` is non-empty. When `bits:read` is one of those scopes, that sentence names it: log in again to grant cheers from EventSub, and chat, redeems, and moderation keep working until then. If other scopes are also missing, they stay in the sentence. The mod-log prompt stays tied to `twitchLoginMissesReadScopes`. `bits:read` alone does not turn that prompt on.

Settings → Advanced lists every consent scope in `TWITCH_SCOPE_REASONS`. Add `bits:read` with the reason "Cheers from EventSub (`channel.cheer`). The Bits leaderboard and Power-ups are not read." The note under that list, which already tells an older login to approve the new prompt, mentions `bits:read` the same way it mentions `moderator:read:followers`.

The redeem panel's "missing channel point access" check stays `channel:read:redemptions`. Moderation stays on `moderator:manage:chat_messages` and `moderator:manage:banned_users`. Stream title stays on `channel:manage:broadcast`. `bits:read` is not added to those gates.

### One cheer, one event

While `channel.cheer` is subscribed, that event is the only cheer source for the chat notice, the thank-you `noteNotice`, and the action event. The IRC bits tag still parses, and it does not emit a second action.

The column keeps a single cheer line. Remember `user id + bit count`, or `anonymous + message text + bit count` when `is_anonymous` is true, for 15 seconds. The first arrival is shown. The second is dropped. If the later copy has emote images and the first does not, replace the segments only, the way `placeNotice` already prefers the richer notice. If EventSub never arrives, the IRC line stays in the column and no action fires. That gap is accepted: IRC is the action source only when the scope is missing or the subscribe did not succeed.

While the scope is missing, or the subscribe failed, behavior matches today. One IRC cheer becomes one chat line, one thank-you chance, and one action event. No `channel.cheer` frame is invented.

Two anonymous cheers with the same text and the same bit count inside 15 seconds can collapse. Twitch does not document a shared id that would separate them.

## Donation adapters

Stream Cleric receives a notification after a payment that happened somewhere else. The adapters share one pipeline: verify, dedupe, strip sensitive fields, build a `tip` event, hand it to the runner.

A tip event uses `platform: "donation"` and the provider name. It does not use `twitch` or `youtube`, even when the provider also reports those. StreamElements `channel.activities` and the Streamlabs socket both carry follows, subs, and raids. Those topics are not subscribed and those socket types are not accepted. Accepting them would double-fire with EventSub and the page reader.

Turning the feature on does not walk a provider's history. StreamElements events whose `createdAt` is older than the connect time minus 15 seconds are dropped. Streamlabs sets the cursor to the newest `donation_id` and ignores that page. The relay spool is narrower: it only refills a desk that reconnects within 10 minutes, and the seen-file drops any id the desk already handled.

### How a desktop receives them

| Service | What the vendor documents | v1 transport | Public URL on the streamer's PC |
|---|---|---|---|
| Ko-fi | Webhook POST when a payment happens. Public help article: no API for non-payment events, and no read API is described. | Relay path | No. The relay has the HTTPS URL. |
| Fourthwall | Webhook POST, plus a list API that can reconcile. | Relay path for `DONATION` | No. |
| StreamElements | WebSocket the client opens. | Desk connects out | No. |
| Streamlabs | Socket.IO socket, and `GET /donations`. | Desk polls `GET /donations` | No. |

The relay already binds a public HTTPS name for Kick. Donation paths are added beside `POST /webhooks/kick`, not on it. With the new environment variables unset, those paths answer 404 and the Kick handler is untouched. Docker Compose stays Kick-only until the streamer sets the variables.

Verified events are broadcast on the existing `/v1/events` socket with `source` set to `kofi` or `fourthwall`. Today's `KickConnection.take` drops any source other than `kick`, so an old desk ignores them. The actions runner opens its own outbound socket to the same relay URL and secret. It does not register a callback inside `KickConnection.take`. That second socket is one of the relay's existing clients (the cap is 32). It accepts only `kofi` and `fourthwall`, and only after the same secret check the Kick socket already performs.

The relay answers the provider quickly, then broadcasts. It does not wait for the desk. v1 keeps an in-memory spool of the last 50 sanitized tip events for 10 minutes and replays them to a client after `ready`. The spool is not written to disk. A relay restart loses it. The desktop's 48-hour seen-file stops a replay from posting twice.

### Ko-fi

Public article, read 29 November 2026: <https://help.ko-fi.com/hc/en-us/articles/360004162298-Does-Ko-fi-have-an-API-or-webhook>

Verified from that article:

- Ko-fi sends an HTTP POST to a URL the creator configures when a payment happens.
- The listener must return HTTP 200. Otherwise Ko-fi retries a reasonable number of times with the same `message_id`.
- The API is limited to payments. A membership ending does not send a webhook. The article says so directly.
- The webhooks page can send a test payment.
- No polling or WebSocket API is described.

Not in the public article: the field list. Ko-fi's own webhooks page is behind login. A copy of that page, posted on Discourse, describes `application/x-www-form-urlencoded` with a `data` field of JSON, a `verification_token` in the JSON, types `Donation`, `Subscription`, `Commission`, and `Shop Order`, `is_public`, `is_subscription_payment`, `is_first_subscription_payment`, `message_id`, `amount`, `currency`, `from_name`, and `message`. Ko-fi's text on that page says the token is a lightweight check, sent in plain text, and that the integrator should decide whether that confidence is enough. It also says a public display must hide the message when `is_public` is false.

Until a test webhook is captured in `tests/fixtures/donations/kofi-*.json`, the parser treats every field except the ones just named as unknown. The implementation slice records the captured headers and a redacted body in the fixture.

Once a captured fixture confirms the fields, v1 accepts type `Donation`, and type `Subscription` only when `is_first_subscription_payment` is true. A subscription payload that does not contain that field is not an event. Renewals, commissions, and shop orders are acknowledged with 200, deduped, and not turned into events. That keeps a shop order from announcing as a tip. The owner can add them later as separate kinds. If the captured payload uses different type strings, the parser follows the fixture and this paragraph is updated in that PR.

Verification: compare `verification_token` to the relay's `KOFI_VERIFICATION_TOKEN` with the existing `secretsMatch` (hash both sides, then `timingSafeEqual`). Missing or wrong token is 401 and is not broadcast. The token is not logged. The raw body is not logged.

`is_public: false` sets `text` to empty. The hidden message is not put in the spool, the log, or the event. This is a Ko-fi display rule, not a preference.

Dedupe key: `message_id`. Amount: the decimal-string parser. There is no documented HMAC and no documented timestamp. Replay protection is the token plus the dedupe window (relay memory 10 minutes, desktop seen-file 48 hours). A captured body can be replayed after that. The token-in-body design is weaker than Fourthwall's HMAC. The design accepts it because it is the mechanism Ko-fi documents, and because the relay still requires HTTPS.

### Fourthwall

Read 29 November 2026:

- Signature: <https://docs.fourthwall.com/webhooks/signature-verification>
- Envelope: <https://docs.fourthwall.com/webhooks/webhook-model>
- Donation object: <https://docs.fourthwall.com/api-reference/platform/donations/get-donation> and the list endpoint
- Create webhook: <https://docs.fourthwall.com/webhooks/api-management>
- Help center, including retries: <https://help.fourthwall.com/manage-my-shop/apps-features-and-integrations/webhooks-for-memberships-and-orders>

Verified:

- `DONATION` is an event type. `ORDER_PLACED`, membership events, and `THANK_YOU_SENT` are other types. v1 handles `DONATION` only. Other types get 200 and are not broadcast.
- The envelope has `id`, `type`, `shopId`, `createdAt`, `data`, `apiVersion`, and `testMode`. Duplicate `id` values are the same event. `testMode: true` means test data.
- Signature header `X-Fourthwall-Hmac-SHA256` is base64 HMAC-SHA256 of the raw body, keyed with the shop webhook secret. Compare in constant time. The platform-app header `X-Fourthwall-Hmac-Apps-SHA256` is a different product. v1 checks the shop header only.
- The signature covers the body only. The signature page does not describe a timestamp. Replay protection is the event id.
- Donation `data` on the REST schema includes `id`, `status` (`OPEN`, `COMPLETED`, `ABANDONED`, `CANCELLED`, `FAILED`), `email`, `username`, `message`, `amounts.total.value`, `amounts.total.currency`. `email` is required on that schema. It is stripped before the event is built and it is not forwarded to the desk.
- The help center says to return 200 within 2 seconds. Failed deliveries retry, up to 5 attempts, 5-second timeout each. The relay answers after verify and spool, not after the desk acts.
- List and get exist (`GET /open-api/v1.0/donations`, 100 requests per 10 seconds per shop on the get endpoint's note). They need shop API credentials. v1 does not call them. They are the recovery path if a later slice needs to fill a gap. Those credentials can read orders, so they stay out of the desktop app until that slice has its own review.
- The dashboard can send a test notification.

Unverified until a fixture is captured: that the webhook `data` object matches the REST `DonationV1` schema field for field. The parser accepts a `DONATION` whose `status` is `COMPLETED`. Any other status, or a missing status, is not an event. `testMode: true` is forwarded with `test: true` and does not run rules unless the rule sets `allowTest`.

Amount: prefer the raw JSON text of `amounts.total.value` when extracting, so a value of `10.2` is not passed through a binary float first. If the raw token is not a clean decimal, `amount` is null.

### StreamElements

**Not available yet.** Re-checked on 29 November 2026. [channel.tips](https://docs.streamelements.com/websockets/topics/channel-tips) requires scope `tips:read`. The [WebSocket authentication](https://docs.streamelements.com/websockets) page says to copy a dashboard JWT. It does not say that JWT includes `tips:read`. The adapter is not built, and no dependency is added, until an official page says the copied token can subscribe to `channel.tips`.

The notes below stay as the plan for that later slice. They are not a license to implement it now.

### StreamElements plan, when the token scope is verified

Read 29 November 2026:

- Gateway: <https://docs.streamelements.com/websockets>
- Tips topic: <https://docs.streamelements.com/websockets/topics/channel-tips>

Verified:

- Connect to `wss://astro.streamelements.com/`. This is a WebSocket, not Socket.IO. Node's global `WebSocket` is enough. No new dependency.
- After connect the server sends `welcome`. Subscribe with `{ "type": "subscribe", "data": { "topic": "channel.tips", "room": "<channel id>", "token": "<token>", "token_type": "jwt" | "oauth2" | "apikey" } }`.
- `channel.tips` requires scope `tips:read`.
- The sample tip has `data._id`, `data.status`, `data.approved`, `data.donation.amount` (a JSON number), `currency`, `message`, `data.donation.user.username`, and `data.donation.user.email`.
- Heartbeats are WebSocket ping/pong. The server closes the connection if no pong arrives within 70 seconds. Libraries answer pong themselves. A hand-rolled socket must answer ping.
- Reconnect: the server may send `reconnect` with `reconnect_token`. The next URL is `wss://astro.streamelements.com/?reconnect_token=...`. Invalid tokens are closed. The token is treated as a secret and is not logged.
- Command rate: 1 subscribe or unsubscribe per 100 ms, burst 100 per 10 seconds. Connection rate limit answers 429 with `Retry-After: 2`. Honor `Retry-After`.
- A private or unlisted YouTube stream does not produce YouTube activities, per their troubleshooting note. Tips are a separate topic. Whether a tip during a private YouTube stream still arrives was not verified.
- The JWT is account-specific. The docs say to copy it while the dashboard is on the channel whose activity you want.

When that adapter is built, it subscribes only to `channel.tips`. An event becomes a tip when `status` is `success` and `approved` is `allowed`. Any other combination is logged as skipped, without the message text. `email` and `geo` are dropped. Dedupe key is `data._id`. Amount uses the JSON-number rule. The sample amount `4.2` should be accepted as 420 minor units if the float check passes, and skipped if it does not. The fixture from the docs is the test.

Unverified: whether the JWT the bot importer already stores includes `tips:read`. A subscribe error `err_unauthorized` is shown in the action log as "StreamElements refused the token." Also unverified: whether connecting replays recent tips. The 15-second `createdAt` cutoff and the seen-file cover that either way.

The legacy Socket.IO endpoint `realtime.streamelements.com` is not used.

### Streamlabs

**Not available yet.** Re-checked on 29 November 2026. [Register your application](https://dev.streamlabs.com/docs/register-your-application) and [Connecting to an account](https://dev.streamlabs.com/docs/connecting-to-an-account) describe a `redirect_uri` and do not say a loopback address is accepted. A Streamlabs demo README uses `http://localhost:8080/auth`. That is not the API reference. The adapter is not built. No Socket.IO dependency is added.

The notes below stay as the plan if an official page later allows a loopback redirect.

### Streamlabs plan, if loopback OAuth is later documented

Read 29 November 2026:

- Socket: <https://dev.streamlabs.com/docs/socket-api>
- Donations list: <https://dev.streamlabs.com/reference/donations>
- OAuth: <https://dev.streamlabs.com/docs/obtain-an-access_token>
- Scopes: <https://dev.streamlabs.com/docs/scopes>
- Pagination: <https://dev.streamlabs.com/docs/pagination>

The socket is Socket.IO. Their sample loads `socket.io` 2.0.3 and connects to `https://sockets.streamlabs.com?token=<socket token>`. The socket token comes from `GET /socket/token`, scope `socket.token`. Adding a Socket.IO client would be the first runtime dependency of that kind. v1 does not.

The same socket page disagrees with itself about donation filtering. The sample handler requires `!eventData.for` and the sample donation JSON has no `for` field. The table on that page lists `for` as `streamlabs`. The readme.io copy lists `''` or `streamlabs`. The socket also emits Twitch follows, subscriptions, bits, and raids, and YouTube follows, subscriptions, and superchats. Those must not enter this pipeline. Polling the donations list avoids the ambiguous filter and avoids the extra event types.

`GET https://streamlabs.com/api/v2.0/donations` with scope `donations.read` returns donations newest first. Cursor parameters are `before` and `after` (a donation id) and `limit` (max 100). `verified=1` returns donations verified from PayPal, credit card, Skrill, and Unitpay. `verified=0` returns donations the streamer added by hand on the My Donations page. If the adapter is built, it sends `verified=1`, so a manually typed donation does not announce. The in-app test button is how a streamer tests.

Poll interval is 20 seconds while enabled and the desk is running. On HTTP 429, back off to at least 2 minutes. The vendor pages read did not state a donations rate limit. The interval is a guess and should move if a real 429 arrives. The first response sets the cursor and creates no events.

OAuth is authorization code against `https://streamlabs.com/api/v2.0/token`, with a client id and secret the streamer creates. Stream Cleric does not ship a Streamlabs client. The documented sample redirect is `https://test.streamlabs.com/auth`. Whether Streamlabs allows a loopback redirect (`http://127.0.0.1:<port>/...`) was not verified. The implementation slice confirms that against the current OAuth docs before writing a flow. If loopback is refused, that slice stops. Streamlabs then waits for a hosted redirect, which this step does not build.

Tokens go in `action-secrets.json`. Refresh uses the refresh token when the token response included one. The access token is not logged.

### Relay abuse limits

Donation routes, separate from Kick:

- Body cap 64 KiB. Over that, 413.
- Unverified request: 401, no broadcast.
- Verified duplicate id: 200 for Ko-fi (they retry otherwise) and 204 for Fourthwall, no second broadcast.
- Verified and over a per-address budget of 30 per minute: 200 or 204, no broadcast, one log line. Returning 429 to Ko-fi would make them retry the same payment.
- Kick's route, signature check, dedupe, and 204 stay as they are. A donation bug returns from the donation handler only.

## Security and threat model

Incoming text is hostile. Names, chat, donation messages, redeem input, and webhook bodies are untrusted. A chat step's authority is the bot's posting account, which is the channel account only when the bot is already configured that way. A webhook step can call a network address the streamer configured. The runner cannot post as the desk login by catching a bot error.

| Threat | What stops it |
|---|---|
| Viewer text runs a command, a slash command, or a second chat line | Sanitizer strips controls and newlines. Interpolator does not rescan. Leading `!` `/` `.` fails the step. `feature` steps do not run. |
| Viewer text becomes HTML or a script in the desk | The event is plain text. The Actions log and any later overlay render it as text. No `innerHTML`, no overlay URL built from the text. |
| A chat action retriggers a command, a hook, or another action | `say` records `noteOutgoing`. `decideChat` ignores the posting identity. Hooks use `echoOfOurs`. The desk matcher ignores that identity and the `sentText` just posted. The action does not emit a `StreamEvent`. Webhook bodies are not executed. |
| A failed bot post is retried as the streamer | No desk fallback. `posted: false`, a missing bot, and a remote 401 are log lines. `sendChat` is not on this path. |
| A portal moderator calls the say route | `/api/action-say` is admin-key only. It is not mounted under `/portal/api/`. |
| A donation provider's follow or sub event double-fires with Twitch | Adapters accept tip types only. |
| Shared chat on another channel fires a local alert | Raw `notice_type` prefix `shared_chat_` is dropped. |
| Forged Ko-fi or Fourthwall POST | Token compare or HMAC before parse. Failed checks are not broadcast. The desktop still ignores a relay source it did not ask for. |
| Replayed webhook | Provider id in relay memory (10 minutes) and in `action-seen.json` (48 hours). |
| Stolen relay secret used to inject a tip | Relay clients cannot broadcast. Injection requires a verified provider POST, or control of the relay host. That is the same trust the Kick path already has. |
| Donation email or Ko-fi token in a log, overlay, or chat | Stripped before the event exists. Bodies are not logged. `redact.ts` still wraps errors. |
| Webhook step used as an SSRF pivot | `checkHookUrl` and the DNS re-check. No redirects. Private HTTP only when `STREAMCLERIC_HOOK_PRIVATE_HTTP=1`, which is the hook rule already. |
| Secret copied into the renderer or `settings.json` | Secrets stay in `action-secrets.json` or the relay environment. IPC returns booleans. |
| Path from an event is opened as audio | Sound paths come from the rule the streamer saved, checked by `isSafeSoundPath`. Event payloads have no path field. |
| Queue runs away during a raid or a gift bomb | Per-rule cooldown, per-actor cooldown, global budgets, queue cap, breaker that clears the queue and sets `enabled` false. |
| A bug in a new relay route takes down Kick | Separate handler. Unset env means 404. Kick tests cover the old path with the new routes absent. |
| Moderation or a shell from a tip | No such step. The `feature` allowlist is empty. |
| Test button or a provider test posts to a live chat | `test: true` does not match a rule unless `allowTest` is set. The default test button targets the log and a local sound, and its chat step is skipped unless the streamer ticks allow-test on that rule. |

The in-app test event uses a fixed actor, display name `Test`, login `test`, empty text, and `test: true`. It does not read from a form field into `sourceId`. The streamer can type a sample amount. That amount is parsed with the same decimal parser and then marked test.

## Cross-platform

One playback path, the Chromium path the chime already uses. No `aplay`, `afplay`, `powershell`, or Core Audio wrapper.

| Topic | Linux | Windows | macOS |
|---|---|---|---|
| Config directory | `$XDG_CONFIG_HOME/stream-cleric` or `~/.config/stream-cleric` | `%APPDATA%\Stream Cleric` | `~/Library/Application Support/Stream Cleric` |
| Secret files | mode `0600`, directory `0700` | profile ACL, `chmod` is a no-op | mode `0600`, directory `0700` |
| Sound device | `setSinkId` through PipeWire or Pulse, when Chromium exposes it. Empty labels become "Audio output N", which the picker already does. | WASAPI via the same Chromium API. An unplugged id falls back through `resolveOutputDeviceId`. | Same Chromium API. Device labels can be blank until the system allows them. The picker already treats blank labels as unlabeled. |
| Permission | `speaker-selection` is already granted to the renderer. Microphone stays denied. | Same. | Same. An unsigned build still needs the Gatekeeper approval the README describes. This design adds no entitlement. |
| Listening ports | None added. The overlay server stays on `127.0.0.1`. Binding `0.0.0.0` would trip host firewalls and is not part of any slice. | A new public listen can raise a firewall prompt. No new listen. | No new listen. |
| Outbound donation sockets | Normal HTTPS and WSS. An AppImage does not need extra FUSE rules for outbound traffic. | Outbound HTTPS is enough for StreamElements and Streamlabs. | Connecting to a relay on the LAN can raise a local-network prompt on recent macOS. The exact prompt text was not verified. Document it in the relay steps when the donation slice ships. |
| Sound paths | Absolute path, the check `isSafeSoundPath` already requires. | Drive letter plus `\` or `/`, already accepted by that check. | Absolute path. |
| Clock | Monotonic cooldowns. | Same. | Same. |

The relay process is the one the streamer already runs under Docker. It is not shipped inside the AppImage, the NSIS installer, or the DMG. The desktop only connects out.

`normalizeRelayUrl` allows `ws://` only for `localhost` and `127.0.0.1`. That stays as it is. This work does not widen it.

## UI sketch

The message chime stays Settings → Alerts, including its output picker, volume, cooldown, and notice switch. Those fields stay on `settings.chatAlert`.

At the bottom of that section, one checkbox: **Enable actions**. It saves through its own IPC into `actions.json` `enabled`. It is not part of `SettingsFormDraft` and it does not dirty the main Save button. Off on a new install. While it is off, the rest of this UI is absent, not merely hidden in `tabs.hidden`.

While it is on, the top bar gains **Actions**, a new `DESK_TABS` entry with no platform gate. `tabInBar` shows it only when actions are enabled and the id is not in `tabs.hidden`. Hiding it does not stop the runner. Turning the checkbox off removes the button and stops the runner. Chat stays locked. Redeems stay tied to Twitch.

The Actions panel, matching the bot editors more than the settings form:

- A status line: on, paused by the breaker, or "file from a newer Stream Cleric".
- **Turn actions off**. Immediate. This is the panic control.
- A short log (the ring buffer). No message text.
- **Send test event**, with a kind picker and an optional amount. Runs the matcher with `test: true`.
- The rule list. Each rule shows name, kinds, platforms, cooldown, and enabled. Add, edit, delete. A rule is off until the streamer enables it, the same default as hooks.
- The editor: kinds (checkboxes from the closed list), platforms, optional command, optional reward title, optional minimum amount and currency, cooldowns, allow-test, and up to five steps.
- Chat step: template field with the placeholder names listed beside it, and platform checks. Under the checks, a live warning from the bot snapshot the desk already loads. Examples: "The bot has no Twitch account, so this step will not post." "Twitch is set to the channel account, so this posts as the streamer, the same as a command." "Kick posts as the signed-in Kick account. There is no second Kick account." "YouTube posts only while that broadcast is live, and each post spends 20 Data API units." "The bot server is not linked." The warning is the same condition `postActionChat` uses. It is not a second policy.
- Sound step: the existing file picker and the existing output-device picker component, storing into the step and into `sound.outputDeviceId`. A test-sound button plays that file at the step's volume.
- Alert step: title template and duration.
- Webhook step: URL and a secret field that never round-trips the stored secret. It shows "Secret saved" or "No secret".
- A note when a selected kind is also an enabled thank-you: "The bot thank-you for follows is on, so a follow can post twice." The same note when the command matches an enabled bot command. The note does not change either feature.
- Donation section, off until the streamer opens it: four rows. Ko-fi and Fourthwall explain that the URL is the relay's `https://<host>/webhooks/kofi` or `/webhooks/fourthwall`, and that the secret is set on the relay, not in this window. StreamElements and Streamlabs each say **not available yet**. They have no token field and no connect button.

Settings → Tabs lists Actions only while the feature is enabled, so a disabled feature does not add a row.

The renderer talks to new `StreamClericApi` methods: `actionsGet`, `actionsSetEnabled`, `actionsSave`, `actionsTest`, `actionsPanic`, `actionsSecretStatus`. Adding them is an IPC change in the UI slice and updates the architecture test's view of the contract. No method returns a secret or a raw provider body.

## What must stay the same

While `actions.json` is missing or `enabled` is false, observable behavior matches this tree.

| Area | How it stays |
|---|---|
| `settings.json`, `bot.json`, `redeems.json`, `chat-overlay.json` | No new keys. Normalizers untouched until a slice has a reason, and the early slices have none. |
| Chat column, notice toggles, `deskOnly`, mod log | `acceptChat` keeps its order. The Twitch action mapper is a second call beside `chatFromNotification`, not a change to what that function returns. Shared-chat lines still render. |
| Message chime | `playChatChime` and `shouldPlayChatAlert` untouched. Sound actions call a sibling. |
| Thank-yous, commands, timers, filters, quotes, hooks | `decideChat`, `noteNotice`, and the command `say` path stay. The new method is additive and calls `say`. Actions do not call `decideChat` or `decideChatHook`. |
| Redeems and `/ws/alerts` | No new frame types. Redeem audio still comes from OBS. |
| Chat overlay and `/api/chat/recent` | Untouched. `/ws/events` is additive and only in its own slice. |
| Kick login, the three subscriptions, signature verification | `KICK_EVENT_SUBSCRIPTIONS` unchanged until the Kick-events slice, which is gated. Unknown sources stay ignored. |
| YouTube quota | No new Data API call for alerts. |
| Twitch scopes | `bits:read` joins the desk login list in its own slice. A saved token that lacks it keeps chat, redeems, and moderation. Refresh does not add the scope. `BOT_SCOPES` does not gain it. |
| Overlay bind address and CSP | Still loopback. No new public port. |
| Headless bot and the moderator portal | They do not read `actions.json`. The new route is absent from `/portal/api/`. A headless bot that receives `/api/action-say` can post a line, and nothing in v1 calls that route unless the desk runner is enabled. |
| Dependencies and license | No package changes. AGPL-3.0-only stays. |

### Regression checks

Every implementation PR runs `npm test`. In addition:

- With no `actions.json`, a fixture boot of the desk runtime shows the same subscriptions as today: the notice types in `NoticeSocket` and the three Kick events. A test can assert the subscribe list.
- Redeem overlay frames in `tests/redeems.test.ts` and `tests/overlay-handshake.test.ts` stay byte-compatible. Add a snapshot if one is not already strict enough when `/ws/events` is added.
- `tests/chat-alert.test.ts` still covers the chime skips (own message, bot, backfill, notice, cooldown).
- `tests/chat-hook.test.ts` still covers loop suppression and URL rejection.
- `tests/kick-relay.test.ts` still passes with donation env vars unset.
- Golden config fixtures still match. The actions golden file is new; it does not replace a bot fixture.
- Settings save still writes only `SettingsFormDraft`. A test that the actions checkbox does not set `settingsFormDirty`.
- A token without `bits:read` still sends chat, still subscribes redeems, and still does not subscribe to `channel.cheer`. `tests/eventsub-sockets.test.ts` and `tests/moderation.test.ts` are updated in the cheer slice rather than left failing. `BOT_SCOPES` in `tests/bot-http-api.test.ts` stays without `bits:read`.

Revert is git revert of that PR. Old builds ignore `actions.json`. A file written by a newer build is refused by the version check rather than half-applied.

## Testing strategy

Unit tests are the default. `npm test` stays offline.

Fixtures under `tests/fixtures/events/` and `tests/fixtures/donations/`:

- Twitch notification bodies for `sub`, `resub`, `sub_gift`, `raid`, `unraid`, `shared_chat_raid`, `charity_donation`, and a follow. `unraid`, shared chat, and charity produce no event.
- An IRC cheer tag and an IRC PRIVMSG with no bits tag.
- A `channel.cheer` body with `bits`, a string `message`, and a null user when `is_anonymous` is true. A second copy with the same user and bit count does not emit a second event. A body with `type: "power_up"` does not emit a cheer.
- YouTube page-reader fixtures that already exist for Super Chat and membership, asserted through the new mapper.
- The StreamElements tip sample from their docs, with `email` removed from the expected event.
- A Fourthwall envelope once captured. Until then, a fixture built from the published schema, labeled as synthetic in the file header.
- Ko-fi only after a test webhook is captured. The PR that adds the parser adds the fixture in the same commit. A synthetic fixture is allowed before that, labeled synthetic, and it is not the acceptance test.

Pure tests, no timers that wait for real minutes:

- Sanitizer: newlines, NUL, long names, HTML-looking names, leading `!`.
- Amount parser: `"3.00"`, `"13.37"`, `4.2`, `0.1 + 0.2` style residues, exponent strings, negative.
- Matcher: kind, platform, minimum amount with a null amount, command token, reward title.
- Cooldowns on a fake monotonic clock, including a backwards wall clock that must not clear them.
- Queue cap drops the oldest waiter.
- Breaker trips, writes enabled false, and clears the queue. The write is an injected function in the test.
- Outgoing chat is not a command trigger. A second event with the same `sourceId` is ignored.
- `feature` steps are skipped. A version `99` file does not call the writer.
- Webhook URL cases already in the hook tests, reused against the action step: metadata address, redirect refusal, unsigned body when no secret, HMAC when a secret is set.
- Relay: bad Ko-fi token 401, bad Fourthwall HMAC 401, duplicate id suppressed, Kick path still verifies and broadcasts with donation env unset.

The test button is covered by calling the runner with `test: true` and asserting the log line and that `postActionChat` was not called when `allowTest` is false. A separate test asserts `RuntimeChat.sendChat` and the desk `deliver` methods are never called from the runner, including when every platform returns `no-account`.

`postActionChat` tests, with a fake platform registry: platform off, missing identity, YouTube not live, over-length per platform, leading `!`, and a successful `say` that records `noteOutgoing`. The HTTP test covers admin-key required, portal path 404, and a 400 on an unknown platform. The architecture test still scans `packages/bot/src` for Electron and `src/main` imports.

A simulator is a vitest helper that feeds a list of `StreamEvent` values and records the `postActionChat`, sound, alert, and webhook calls. It is the stand-in for a live raid. No Twitch, YouTube, Kick, or payment account.

Manual pass, after the UI slice, on one platform first: turn the feature on, send a test event, hear the sound on the chosen device, hide the tab and confirm the runner still pauses when the checkbox goes off, then turn it off and confirm a test event does nothing. Real money is not part of the test. Provider dashboard test buttons are used only to capture fixtures, with `allowTest` off so they cannot post.

## Phased implementation

Each PR merges to main on its own, keeps `npm test` green, and leaves current behavior in place until the streamer turns actions on. The cheer slice is the exception: a new Twitch login is asked for `bits:read`, and a saved token is unchanged until that login. None of them change `package.json`.

### PR 1. Event type, sanitizer, mappers

Add `src/shared/stream-event.ts` and unit tests. Map Twitch raw notice types, the IRC cheer fallback, YouTube notice kinds, and redeem ids. The `channel.cheer` subscription is PR 2b, not this one. No runtime call. No IPC.

Acceptance: shared-chat and `unraid` and `charity_donation` map to nothing. A follow maps to one event. An IRC bits tag maps to one cheer, and a PRIVMSG without bits does not. Architecture test still passes.

Risk: low. Unused module. Do not import it from `acceptChat` in this PR.

### PR 2. Config, matcher, queue policy

Add `src/shared/actions.ts`, migration hook, golden fixtures, matcher, cooldown, and queue policy as pure functions. No file is written by product code yet. Tests write temp files.

Acceptance: version 99 does not produce an enabled runtime config. A chat template with `{text}` does not expand braces that were inside the text. Leading `!` fails.

Risk: low. Keep the normalizer from rewriting unknown step types.

### PR 2b. `bits:read` and `channel.cheer`

Its own slice, after the pure event types and before the runner needs a live cheer. Add `bits:read` to `REQUIRED_SCOPES` and `TWITCH_SCOPE_REASONS`. Subscribe from `NoticeSocket` only when the token has the scope. Map `channel.cheer` to one cheer event and one chat line. Keep the IRC bits tag as the source when the scope is missing or the subscribe fails. Do not add the scope to `BOT_SCOPES`. Do not subscribe to `channel.bits.use`.

Acceptance: an old scope list still connects chat, redeems, follows, and moderation, and the notice socket's subscribe calls omit `channel.cheer`. A token that includes `bits:read` adds one subscribe, type `channel.cheer`, version `1`, condition `broadcaster_user_id`. A fixture pair of EventSub plus IRC with the same user and bit count produces one chat line and one action event. A `power_up` payload produces neither. `missingScopes` on a token that has every current scope except `bits:read` returns that one scope, and `twitchLoginMissesReadScopes` stays false. Refresh of an old token does not grow its scope list to `REQUIRED_SCOPES`.

Risk: medium, because it changes the next Twitch consent screen. It does not change a saved token until that login. A bad subscribe must not drop the other notice subscriptions. `tests/eventsub-sockets.test.ts` and `tests/settings-screen.test.ts` need their expected copy updated in this PR.

### PR 3. Desk runner and bot say, still default off

Add `postActionChat` and `POST /api/action-say` on the bot, then the desk runner. Wire Twitch, YouTube, and redeem producers. The chat step calls the embedded service or `RemoteBot`, chosen the same way `botOps` chooses today. Test-event IPC. No tab yet. The Settings checkbox can land here or in PR 6. If it lands here, it is the only UI, and it defaults off.

Acceptance: a fixture with no `actions.json` shows unchanged EventSub and Kick subscribe lists, and the new route is the only HTTP addition. A fixture with `enabled: true` and one chat rule calls `postActionChat` once and does not call it again inside the cooldown. A `no-account` result is a log line and does not call `sendChat`. An echoed line from the posting identity does not match `chat.command`. `npm test` includes the architecture test.

Risk: medium. A mistake in `acceptChat` would hide notices or double-thank. Do not change `acceptChat`'s control flow. Call the producer from `NoticeSocket`, the YouTube reader path, and the redeem engine, behind `if (runner)`. Do not change `say`'s behavior for commands. The new route must not be reachable from the portal.

### PR 4. Sound step

Sibling player, device fallback, file sniff. Chime tests unchanged.

Acceptance: a sound step does not call `playChatChime`. A missing device uses the default. A non-audio file is refused.

Risk: medium on Linux audio devices. Manual check of the test-sound button on at least the OS the PR author can run. The other two OS paths stay the same Chromium calls.

### PR 5. `/ws/events`

Publish `stream-event` and `alert` while enabled. Ignore client text. Extend server tests. Snapshot a redeem `alert-play` so it cannot change quietly.

Acceptance: a client on `/ws/alerts` never sees `type: "stream-event"`. A client on `/ws/events` never sees a filesystem path. Origin checks reject a non-loopback page.

Risk: medium. Overlay routing regressions. Keep the path list explicit in `server.ts`.

### PR 6. Actions tab

The panel described above, the checkbox if it was not in PR 3, and the hideable tab gated on `enabled`.

Acceptance: with the flag off, `DESK_TABS` does not show Actions and settings save does not gain fields. With the flag on, the tab hides from the bar without stopping a running queue until the checkbox is cleared. Test button with `allowTest` false does not call `postActionChat`. The editor warning is shown when the bot snapshot has no account for a checked platform.

Risk: medium for the settings screen tests. Update them in this PR.

### PR 7. Outbound webhook step

Reuse hook-guard. No response handling.

Acceptance: the hook test cases for blocked hosts pass for action webhooks. A response body of `{"reply":"hi"}` is not posted.

`src/shared` must not import `packages/bot` (`tests/architecture.test.ts`). `src/main` may. The normalizer still needs to reject a bad URL at save time, so this PR moves the pure URL check into `src/shared` and has the bot call that module. Hook tests stay pointed at the same behavior. No hook rule changes. The DNS re-check stays beside the sender.

### PR 8. Relay donation routes

New paths, env-gated, default 404. Spool in memory. Kick handler untouched.

Acceptance: existing kick relay tests pass with the variables unset. A bad signature does not broadcast. A verified Ko-fi body with `is_public: false` broadcasts an event with empty text and no email. Duplicate id does not broadcast twice.

Risk: high, because this process carries live chat. Ship behind unset env. Roll back by revert. Do not refactor `webhook()` for Kick in the same PR.

### PR 9. Desktop tip client

Relay sources `kofi` and `fourthwall` only. StreamElements and Streamlabs are not in this PR.

Acceptance: a relay event with `source: "kick"` still follows today's connection. A `kofi` event becomes one tip and a replayed id does not become a second. StreamElements sample fixture drops `email`. Reconnect honors `Retry-After`. No subscribe to `channel.activities`.

Risk: medium. A reconnect loop against Astro. Cap retries with backoff and stop after the breaker.

### PR 10. Streamlabs poll

Not opened. Official docs still do not say a loopback redirect is allowed. The UI row stays "not available yet."

Acceptance: `verified=1` is present. The first page sets the cursor and sends nothing. A later new id sends one tip. 429 backs off. No Socket.IO dependency.

Risk: medium, OAuth secrets on disk. Same private-file helper as the other tokens.

### PR 11. Extra platform subscriptions

Gated on `enabled`. One concern per commit if it splits cleanly: Twitch `stream.online` and `stream.offline` on the notice socket; Kick follow, sub, resub, and gift added to the subscribe list; YouTube live edge-detect; Kick `kicks.gifted` only if the owner wants that kind.

Acceptance: with the flag off, the subscribe lists are exactly today's. With the flag on, shared-chat types still do not emit. Kick `channel.reward.redemption.updated` is still absent. A stream start emits one event, not one from EventSub and one from the Helix poll.

Risk: high for Kick, because a bad subscribe can error `ensureSubscriptions`. On a Kick error, keep the previous three subscriptions and log the new type. Do not remove `chat.message.sent` if a new type is refused.

## Recorded decisions

1. **Chat actions post through the bot.** Decided by the owner for v1. The runner calls `BotChat.say` via `postActionChat`. An embedded bot is a direct method call. A remote bot is `POST /api/action-say` with the admin token. The account is whatever `accounts.twitch`, `accounts.youtube`, and the Kick login already use for commands, thank-yous, and timers. A missing or disabled bot account is a visible skip and an editor warning. The desk composer is not a fallback.

2. **Cheers use `channel.cheer`.** Decided by the owner for v1. Add `bits:read` to the desk login. A saved token keeps working until the next login, and IRC cheers remain the source until `bits:read` is on that token. The subscription is `channel.cheer` version 1 with `broadcaster_user_id` only, on the existing notice socket. `channel.bits.use`, the Bits leaderboard, and custom Power-ups are not used. The review summary numbered this as question 6. In the list below it is question 8. Question 6 is still the command-overlap question.

## Accepted answers

The owner accepted these recommendations. Routing chat through the bot does not change answer 2.

2. **Actions run only in the desk.** The headless bot does not match events. A tip while the desk is quit lives in the relay memory spool for at most 10 minutes.
3. **Breaker defaults are 60 steps and 8 chats per minute**, plus the per-actor cooldown. Crossing the budget pauses every action.
4. **Gifted subs are one event each.** No gift-bomb batching in v1.
5. **Thank-you overlap warns in the editor and changes nothing.**
6. **Command overlap warns, and a chat step that starts with `!`, `/`, or `.` is refused.**
7. **A Prime upgrade is a `sub`**, matching the column.
8. **Cheers use `channel.cheer`.** Recorded above.
9. **Kick follows, subs, and gifts wait for a later gated slice.** `kicks.gifted` waits until asked. Kick channel points stay out of the Redeems panel.
10. **Minimum amounts compare one currency.** No conversion.
11. **Ko-fi v1 is donations plus a first subscription payment.** Shop orders and commissions stay silent.
12. **Ko-fi's plain-text verification token is accepted** on HTTPS, compared in constant time, and never logged.
13. **Fourthwall v1 is the `DONATION` webhook only.** The order-reading list API stays out.
14. **StreamElements is not available yet.** The websocket is documented. Official docs do not say the dashboard JWT includes `tips:read`. No adapter and no new dependency until they do. A later slice would keep a separate actions secret, with a one-time copy from the import token.
15. **Streamlabs is not available yet.** Official docs do not say a loopback redirect is allowed. No adapter and no Socket.IO dependency. If that changes, polls use `verified=1`.
16. **A future Streamlabs poll waits 20 seconds** and backs off on HTTP 429. It is not built while the adapter is unavailable.
17. **The relay spool is 50 sanitized tips for 10 minutes, in memory only.**
18. **Anonymous actors use the display name `someone`, an empty id, and one shared cooldown bucket.**
19. **Provider test events are marked `test` and do not run rules unless `allowTest` is on.**
20. **The enable checkbox sits at the bottom of Settings → Alerts.** The Actions tab appears only after it is on.
21. **Sound output is a separate device id**, falling back to the chime's device when blank.
22. **The `feature` allowlist stays empty.**

## Appendix: pages read on 29 November 2026

Twitch

- <https://dev.twitch.tv/docs/eventsub/manage-subscriptions/>
- <https://dev.twitch.tv/docs/eventsub/reference/channel/> (`channel.cheer` version 1, condition `broadcaster_user_id`, scope `bits:read`; `channel.bits.use` version 1 with types `cheer`, `power_up`, `custom_power_up`)
- <https://dev.twitch.tv/docs/authentication/scopes/> (`bits:read` also lists the Bits leaderboard, Get Custom Power-up, and custom Power-up redemption; those are not used)
- <https://dev.twitch.tv/docs/eventsub/manage-subscriptions/> (`channel.cheer` with `bits:read` is the documented cost-0 example)
- <https://dev.twitch.tv/docs/eventsub/reference/chat/> (`channel.chat.notification` notice types)

YouTube

- <https://developers.google.com/youtube/data/determine_quota_cost> (`src/shared/platform/youtube-quota.ts` cites the same calculator at `/youtube/v3/determine_quota_cost`)
- <https://developers.google.com/youtube/data/live/reference/rest/v3/liveChatMessages>
- <https://developers.google.com/youtube/data/live/reference/rest/v3/liveChatMessages/list>
- <https://developers.google.com/youtube/data/live/reference/rest/v3/liveChatMessages/streamList>

Kick

- <https://github.com/KickEngineering/KickDevDocs/blob/main/events/event-types.md>
- <https://github.com/KickEngineering/KickDevDocs/blob/main/events/webhook-security.md>
- <https://github.com/KickEngineering/KickDevDocs/blob/main/events/introduction.md>
- <https://api.kick.com/swagger/doc.yaml> (subscription limits)

Ko-fi

- <https://help.ko-fi.com/hc/en-us/articles/360004162298-Does-Ko-fi-have-an-API-or-webhook>
- Field list: not on that public article. Confirm with a test webhook before the parser is treated as done.

Fourthwall

- <https://docs.fourthwall.com/webhooks/signature-verification>
- <https://docs.fourthwall.com/webhooks/webhook-model>
- <https://docs.fourthwall.com/webhooks/api-management>
- <https://docs.fourthwall.com/api-reference/platform/donations/get-donation>
- <https://docs.fourthwall.com/api-reference/platform/donations/list-donations>
- <https://help.fourthwall.com/manage-my-shop/apps-features-and-integrations/webhooks-for-memberships-and-orders>

StreamElements

- <https://docs.streamelements.com/websockets>
- <https://docs.streamelements.com/websockets/topics/channel-tips>

Streamlabs

- <https://dev.streamlabs.com/docs/socket-api>
- <https://dev.streamlabs.com/reference/donations>
- <https://dev.streamlabs.com/docs/obtain-an-access_token>
- <https://dev.streamlabs.com/docs/scopes>
- <https://dev.streamlabs.com/docs/pagination>
