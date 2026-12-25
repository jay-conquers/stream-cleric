# Bot config format

Stream Cleric can write a bot's configuration as one portable JSON file and
read it back on another install. This document is the public contract for that
file: the envelope, each section's fields, what the file deliberately leaves
out, and how the importer treats foreign JSON.

The file is configuration, not a backup. Sessions, credentials, and runtime
state live in separate files and never travel in this export. For a raw
backup of everything the bot stores, use the desk's full config download.

## Canonical envelope

A canonical export is a JSON object:

```json
{
  "format": "stream-cleric-bot",
  "version": 1,
  "source": "Stream Cleric",
  "exportedAt": "2026-12-25T18:40:00.000Z",
  "commands": [],
  "timers": [],
  "filters": {},
  "regulars": [],
  "quotes": []
}
```

| Field | Type | Meaning | When absent on import |
|---|---|---|---|
| `format` | string | Always `stream-cleric-bot`. | The file is treated as foreign JSON and goes through the field-alias tier. |
| `version` | number | Format version. This document describes version `1`. | Treated as version `1`. A version newer than this desk knows is reported in the import preview. |
| `source` | string | The app that wrote the file. | Ignored. |
| `exportedAt` | string | RFC 3339 timestamp of the export. | Ignored; the file itself carries no saved time. |
| `commands` | array | The commands section below. | No commands are imported; saved commands stay as they are. |
| `timers` | array | The timers section below. | No timers are imported; saved timers stay as they are. |
| `filters` | object | The spam protection section below. | Saved filters stay as they are. |
| `regulars` | array of strings | The regulars section below. | The saved regulars list stays as it is. |
| `quotes` | array | The quotes section below. | The saved quote list stays as it is. |

An import merges section by section. A section the file does not carry is left
alone, never cleared. An empty array or object means "this section is present
and empty", which is different from "this section is absent".

## Commands

Each row is one custom command.

| Field | Type | Meaning | When absent on import |
|---|---|---|---|
| `id` | string | Stable identifier for this row inside the file. | A fresh id is derived from `name`. |
| `name` | string | Command name without the leading `!`. | The row is skipped: a command needs a name. |
| `response` | string | What the bot says. | Empty response. The command is kept but says nothing until edited. |
| `enabled` | boolean | Whether the command answers. | `true`. |
| `cooldownSec` | number | Global cooldown in seconds. `0` is no cooldown. | `5`. |
| `userCooldownSec` | number | Per-viewer cooldown in seconds. `0` is no cooldown. | `15`. |
| `level` | string | Who may use it: `everyone`, `regular`, `sub`, `vip`, `mod`, or `broadcaster`. | `everyone`. |
| `aliases` | array of strings | Other names that run the same command. | No aliases. |
| `keywords` | array of strings | Words or phrases that fire the command inside a normal message. | No keywords. |
| `count` | number | How many times the command has been used, or a counter command's value. | `0`. |
| `counter` | boolean | `true` makes this a counter command: viewers read `count`, moderators adjust it. | `false` (a normal text command). |
| `platforms` | string | Where it runs: `twitch`, `youtube`, `kick`, `all`, `twitch+youtube`, `twitch+kick`, or `youtube+kick`. | `twitch`. |

Counter values travel in `count` on the command row. There is no separate
counters section.

## Timers

Each row is one chat timer. Only configuration travels; the engine's schedule
state is not in the file.

| Field | Type | Meaning | When absent on import |
|---|---|---|---|
| `id` | string | Stable identifier for this row. | A fresh id is derived from `name`. |
| `name` | string | Timer name. | The row is skipped: a timer needs a name. |
| `enabled` | boolean | Whether the timer posts at all. | `true`. |
| `messages` | array of strings | The lines that rotate. At least one is required. | A legacy `message` string is used as the one-line list. |
| `mode` | string | `live`, `offline`, or `both`. | `both`. |
| `intervalSec` | number | Live schedule interval in seconds. | `600`. |
| `minChatLines` | number | Live schedule: chat lines required before posting. | `5`. |
| `offlineIntervalSec` | number | Offline schedule interval in seconds. | Same as `intervalSec`. |
| `offlineMinChatLines` | number | Offline schedule: chat lines required before posting. | Same as `minChatLines`. |
| `platforms` | string | Where it posts, using the same values as commands. | `twitch`. |

The canonical export never contains the timer runtime fields `messageIndex`,
`message`, `linesSince`, `lastFiredAt`, `offlineLinesSince`, or
`offlineLastFiredAt`. Those describe where the engine is in its rotation right
now, not what the streamer configured.

## Spam protection

`filters` is one object with the rules as the bot holds them.

| Field | Type | Meaning | When absent on import |
|---|---|---|---|
| `blacklist` | array | Blocked words. Each row is `{ word, action, timeoutSec }`; `action` is `delete`, `timeout`, or `ban`. | No blocked words. |
| `whitelist` | array of strings | Words allowed through the other filters. | No allowed words. |
| `links` | object | `{ enabled, action, timeoutSec, exemptRegulars }` for links. `action` is `delete` or `timeout`. | Links allowed (`enabled: false`). |
| `caps` | object | `{ enabled, minLength, maxPercent, action, timeoutSec, exemptRegulars }` for capital letters. | Caps allowed (`enabled: false`). |
| `symbols` | object | The same shape as `caps`, for symbols. | Symbols allowed (`enabled: false`). |
| `permitSec` | number | How long a `!permit` lets one viewer post links. | `60`. |
| `platforms` | string | Where the filters apply, using the command platform values. | `twitch`. |
| `blacklistExemptRegulars` | boolean | Whether regulars bypass the blocked-word list. | `true`. |
| `presetDecided` | boolean | Whether the streamer has picked a protection preset. | `false`. |

## Regulars

`regulars` is an array of login strings, lowercased and deduplicated on save.
Absent on import means the saved list is left alone; an empty array means the
list was deliberately empty.

## Quotes

| Field | Type | Meaning | When absent on import |
|---|---|---|---|
| `text` | string | The quoted line. | The row is skipped: a quote needs text. |
| `by` | string | Who said it, as the bot stored the name. | Empty attribution. |
| `at` | string | When it was added, as RFC 3339. | `1970-01-01T00:00:00.000Z` (unknown). |

A quote's numeric id is deliberately absent. The id is a local sequence number,
so an import assigns fresh ids and keeps the text, attribution, and time.

## What the format does not contain

The canonical export never contains:

- **Credentials of any kind** — Twitch, YouTube, or Kick tokens; OAuth client
  secrets; the bot API key; the portal session secret; chat-hook URLs and
  HMAC secrets; StreamElements JWTs; passwords.
- **Identity and channel linkage** — `channelLogin`, `broadcasterId`,
  `youtubeChannelId`, posting-account choices, or portal bind/public address
  settings.
- **Runtime timer state** — the rotation index, the next message, line
  counters, and last-fired times.
- **Quote ids** — local sequence numbers, not content.
- **Other settings sections** — thank-you templates and shoutout settings are
  not part of this format.

If a canonical export contains a key from that list, the file was not written
by this exporter and the importer reports it rather than trusting it.

## Foreign JSON

Any JSON file without `format: "stream-cleric-bot"` is foreign. Before import,
the desk runs a field-alias tier so common bot exports can land in the same
model:

| Foreign field | Canonical field |
|---|---|
| `command`, `trigger` | `name` |
| `message`, `reply` | `response` |
| `interval` (seconds), `intervalMinutes` (minutes × 60) | `intervalSec` |
| `chatLines`, `lines` | `minChatLines` |
| `permission`, `level` | `level` (user level) |

The user-level vocabulary accepts `everyone`, `subscriber`, `regular`,
`moderator`, and `owner`, plus foreign numeric access levels:

| Foreign value | Canonical level |
|---|---|
| `everyone` | `everyone` |
| `subscriber` | `sub` |
| `regular` | `regular` |
| `moderator` | `mod` |
| `owner` | `broadcaster` |
| numeric ≤ `100` | `everyone` |
| numeric `101`–`299` | `sub` |
| numeric `300`–`399` | `vip` |
| numeric `400`–`999` | `mod` |
| numeric ≥ `1000` | `broadcaster` |

The numeric tiers follow the StreamElements access levels the bot's
StreamElements import already uses. A missing or non-numeric level imports as
`everyone`. `vip` is a Stream Cleric level with no named foreign alias; a
foreign file that needs it uses the canonical `vip` value.

## Unknown fields are reported, never dropped

The import preview lists every field it did not recognize by name — including
its section and row where there is one. Unrecognized fields are not silently
ignored, because a silent drop makes an import look complete when it is not.
The streamer sees the names before choosing to apply the import.
