# Run report — P2-9 (#537): the allowlisted settings surface

**Branch:** `feat/537-settings-surface`, cut from `main` at `d19176c`.
**Commits:** `a9da3a7` (claim), `6c1c3b9` (feature), `672cc75` (tests), `286d542` (docs), this report, `46786b6` (a fix that keeps each blocked word's action and timeout on a whole-list replace; the store's parser was being handed only the word string), and `9d6dd38` (a fix that requires a complete `platforms` and `dashboardLayout` slice).
**Not pushed. No PR opened.** The coordinator reviews, pushes, and opens the PR with "Closes #537".

## 1. What shipped

### Reads (4)

- `settings_read` — the allowlisted slices, rebuilt field by field. The two credential/connection fields are set/not set only; the four excluded keys are absent.
- `connections_read` — each platform's connection side (state, detail, viewers), Twitch's `AuthState`, YouTube/Kick account facts, and the OBS connection as host, port, connect, allow-remote, password set/not set, and live connected. No token, password, secret value, or OBS scene list.
- `update_status_read` — the updater's recorded screen, in the app's own terms. It never calls check, download, or restart.
- `blocked_terms_read` — the shared blocked-word list from the single-owner store, with each word's bot action/timeout and the Bot/Speech/Ask switches.

### Guarded writes (2)

- `settings_set` (Settings) — one allowlisted slice per call; the write rides the app's own settings entry.
- `blocked_terms_set` (Safety) — whole-list replace through the store's own save + apply entry.

### Counts

Read 24 → 28, Guarded 34 → 36, Local 8 and Live 22 unchanged. **94 across the four classes** (28 + 8 + 22 + 36), plus the two Ask-session tools. The brief's prose said 92, but its own class counts add to 94; the docs and tests use the real sum. No new IPC channels (215).

## 2. Every Settings key, in its final bucket

The type-level floor is `SETTINGS_BUCKETS: Record<keyof Settings, SettingsBucket>` in `src/shared/mcp-tools.ts` (`as const satisfies Record<keyof Settings, SettingsBucket>`). Adding a key to `Settings` without bucketing it fails typecheck; the enumerating test also asserts each key sits in exactly one bucket.

| Settings key | Bucket | What crosses |
|---|---|---|
| `twitchClientId` | set / not set only | `twitchClientIdSet: boolean`. The value never crosses. |
| `twitchChannel` | read in full | The channel login, scrubbed. |
| `youtubeChannelId` | read in full | The channel id, scrubbed. |
| `kickRelayUrl` | set / not set only | `kickRelayUrlSet: boolean`. The address never crosses. |
| `overlayPort` | read in full | The saved loopback port. |
| `alwaysOnTop` | read in full | Boolean. |
| `autoImportFirebot` | excluded | Nothing (a dead round-trip key). |
| `feed` | read in full | Emote flags, notice switches, and the mod-log flag, rebuilt. |
| `sendTargets` | read in full | Twitch/YouTube/Kick booleans, rebuilt. |
| `chatAlert` | read in full | Enabled, volume, cooldown, notices, and output device. The one local sound path is absent; `soundPathSet` is its presence. |
| `platforms` | read in full | Confirmed, enabled platform ids, Kick acknowledgement, through `parseSavedSelection`. |
| `appearance` | read in full | `dark`, `light`, or `system`. |
| `updateCheck` | read in full | Boolean, and **settable** (see §3). |
| `optionalCounts` | read in full | Subscriber/member count switches. |
| `dashboardLayout` | read in full | Panel order and hidden panels, through `parseDashboardLayout`. |
| `highlights` | excluded | Nothing (P2-10's surface). |
| `nav` | excluded | Nothing (UI state). |
| `windowBounds` | excluded | Nothing (UI state). |

Settable slices are exactly the full-read bucket: `twitchChannel`, `youtubeChannelId`, `overlayPort`, `alwaysOnTop`, `feed`, `sendTargets`, `chatAlert`, `platforms`, `appearance`, `updateCheck`, `optionalCounts`, `dashboardLayout`. `twitchClientId` and `kickRelayUrl` refuse with a plain "set on the Settings page" sentence; `highlights` refuses as the highlight tools' surface; the other excluded keys refuse as not part of this surface. `volumes_set` keeps ownership of the alert and shoutout master volumes, so this surface does not offer them.

## 3. Where `updateCheck` landed, and why

**Settable**, through the app's own updater entry — not through `asSettingsPatch`.

The window's settings form does not carry `updateCheck`: `asSettingsPatch` drops it, so a settings write through `app:update-settings` could never save it. The window's own writer is the updater: `app:update-auto` → `createUpdateSession().setAutoCheck` → `runtime.settings.update({ updateCheck }, { source: "ui" })`. `Runtime` did not previously expose that session to the desk, so this batch added a small seam: `Runtime.attachUpdates(session)` (called by `index.ts` after `createUpdateSession`), `Runtime.updateStatus()` for the read, and `Runtime.setUpdateAutoCheck(on)` for the write. The desk calls the updater's own `setAutoCheck(on, "mcp")`, which saves through the same store method and publishes the update screen. `setAutoCheck` and the `setAuto` callback gained an optional `SettingsChangeSource`, so the settings history records the change as `mcp` rather than `ui`; the window path still defaults to `ui`.

This is not a parallel settings path: it is the one writer the app already uses for this key. It also keeps the open Update settings screen truthful (the session publishes its new view), which a direct `settings.update` call would not.

## 4. The blocked-terms write model I grounded

The Safety page's shared list does **not** add/remove one row at a time. `SafetyRail` loads `api().blockedWords()` (`app:blocked-words` → `Runtime.syncBlockedWords`) and saves through `api().saveBlockedWords({ ...next, migrated: true })` (`app:blocked-words-save` → `Runtime.saveBlockedWords`). That method runs `syncBlockedWords`, then `sharedBlockedFromInput` (the store's own parser, `parseBlockedWord` and `wordsFrom`), then `saveSharedBlockedWords`, which writes `blocked-words.json` and projects the list to Bot, Speech, and Ask. So:

- `blocked_terms_read` calls `Runtime.syncBlockedWords()`, the same entry the page reads. It can fold legacy copies and re-project, exactly as the page's read does; the redactor only takes the shared rows and switches.
- `blocked_terms_set` is a **whole-list replace** through `Runtime.saveBlockedWords`. Words are parsed and capped by the store's own bounds (40 characters each, 200 rows) and deduplicated by the store's key. The optional `bot`, `speech`, and `ask` switches keep their saved value when omitted, which is the store's own input contract; the page always sends all three. No tool writes a consumer copy directly.
- The audit records the prior and new shared lists (the user's own blocklist, visible in Settings — not secret-shaped), capped like the read.

## 5. Judgment calls

1. **`chatAlert.soundPath` is absent from the read and refused as a write.** The brief lists `chatAlert` as full value, but this field is a local filesystem path, and every prior batch keeps paths off the tool surface. The read carries `soundPathSet` instead; the write refuses with a plain "choose it on the Settings page" sentence. Every other chime field (including the output device id) crosses normally.
2. **Nested settings writes are strict.** `settings_set` refuses unknown nested keys in `feed`, `sendTargets`, `chatAlert`, `platforms`, `optionalCounts`, and `dashboardLayout` rather than letting the app silently drop them. The values still go through the app's own merge/normalizers, so validation and normalization stay the renderer's own.
3. **`settings_set` requires a complete `platforms` and `dashboardLayout` slice.** The app's own patch semantics are not safe for a partial object here: a `platforms` object without `enabled` resets the list to the default, and a `dashboardLayout` object missing `order` or `hidden` resets that part. The planner asks for `enabled` (and requires `kickAcknowledged: true` when Kick is in the list, the app's own rule) and for both layout fields, so the value confirmed is the value saved. `feed`, `sendTargets`, `chatAlert`, and `optionalCounts` remain partial merges because the app's own merges preserve the unprovided fields.
4. **`update_status_read` reports `lastCheckedAt: null`.** The updater records no check timestamp. Rather than invent one, the read returns the app's recorded `phase` and `message` (the app's own terms) and says plainly that no time is recorded. It never calls `check()`.
5. **`connections_read` includes Twitch's `AuthState` and the account facts the status already carries for YouTube/Kick.** There is only one `AuthState` type; YouTube and Kick do not have one, so their rows carry `sendAccount`/`account`, `canSend`, `sendGap`, and `title` where the status has them. No token or password value is read; OBS exposes `hasPassword` as `passwordSet`.
6. **`blocked_terms_read` uses the page's sync read, not a new pure read.** The store has no pure read function; the Safety page itself uses `syncBlockedWords`, so the tool does too. It is idempotent and applies the same projections the page applies.
7. **The warning fold.** `"change speech/Ask settings"` became `"change app settings"` (speech and Ask settings are settings), three lists were compressed with slashes, and `"turn actions on/off"` became `"toggle actions"`. That made room for `"edit the blocked list"` and explicitly names the app-settings power. Final warning is **598 characters** (see §8).
8. **One-off test flake.** The first final `npm test` run had a third failure, `tests/rvc-runtime.test.ts` ("surfaces received and total bytes…") timing out under full-suite load. It passes 28/28 in isolation and passed on the next full run; it is not one of the known pre-existing failures and is recorded here for honesty.
9. **No stop condition triggered.** Every readable slice reads without a secret-shaped value crossing (the credential fields are booleans; the chime path is absent). Every settable slice writes through an app entry (`updateSettings(asSettingsPatch(...))` for eleven slices, the updater's `setAutoCheck` for `updateCheck`); no parallel write path was needed. The blocked-words page writes through the single-owner store, so the grounding matched section 1. Nothing touched token, grant, confirmation-plumbing, or rate-limit code, and nothing triggers an update check or download.

## 6. Files changed

- `src/shared/mcp-tools.ts` — four read tools, the `Settings` bucket record and types, `settings_read`/`connections_read`/`update_status_read`/`blocked_terms_read` redactors, audit row types.
- `src/shared/mcp-policy.ts` — `settings_set` and `blocked_terms_set` calls, strict planners, category map, confirm sentences.
- `src/shared/mcp.ts` — category copy for Settings and Safety; `MCP_ACT_WARNING` at 598.
- `src/shared/blocked-words.ts` — exported `BLOCKED_WORD_MAX` and `BLOCKED_WORDS_MAX` so the tool and store share the same bounds.
- `src/main/mcp-server.ts` — desk methods, readers, write descriptions, dispatch, before/after audit, public results.
- `src/main/assistant-desk.ts` — desk seam for settings, connections, update status, blocked words.
- `src/main/runtime.ts` — `attachUpdates`, `updateStatus`, `setUpdateAutoCheck`, and the settings/blocked-word desk wiring.
- `src/main/update-session.ts` — optional `SettingsChangeSource` on `setAutoCheck`/`setAuto`.
- `src/main/index.ts` — attach the update session; pass the source through.
- `tests/mcp-settings-surface.test.ts` — the enumerating regression test, hostile fixtures, route reads, guarded writes, audit rows.
- `tests/mcp.test.ts`, `tests/mcp-policy.test.ts`, `tests/mcp-fuzz.test.ts`, `tests/assistant-desk.test.ts` — counts, warning phrases, category placement, base shapes, desk fixture.
- `docs/design/mcp-server.md` — catalog rows, counts, the settings bucket table, warning quote, audit note, Decision 31.
- `README.md` — one prose sentence for the guarded settings/blocked-list behavior and the read exclusions.
- `collab/WIP.md` — the claim row.

## 7. Gates (exact output)

All run on the final tree, after the commits above.

```
$ npm run typecheck
> stream-cleric@0.38.0 typecheck
> tsc --noEmit
(no diagnostics; exit 0)

$ npm run typecheck:packages
> stream-cleric@0.38.0 typecheck:packages
> tsc --noEmit -p tsconfig.packages.json
(no diagnostics; exit 0)

$ npm run lint
exit 0
135 warnings
0 errors
```

`npm test` final run:

```
Test Files  2 failed | 266 passed (268)
     Tests  2 failed | 2720 passed (2722)
```

The only failures are the two known pre-existing ones:

- `tests/rvc-helper.test.ts` — this machine's `python3` is 3.9 and the helper uses `str | None`.
- `tests/widget-registry.test.ts` — the waived macOS browser flake (`waitForFunction` timeout).

Both reproduce identically on the base commit `d19176c` in a clean worktree (2 failed / 49 passed for the pair), so neither is caused by this branch.

## 8. Final Act-without-asking warning

**598 characters** (cap 600), one paragraph:

> It can post in chat, speak in your voice/persona's, change overlay layouts/scene map/widget buttons/goals/timers, ban, timeout, delete, toggle Shield Mode, start/end polls, run saved actions, webhook steps (new addresses only with Settings allowance), create/edit/delete actions/commands/timers/sounds/hooks/redeems, toggle actions, edit/test alerts, set alert/shoutout volumes, test redeems/hooks/clips, edit title/category/tags, change app settings, edit the blocked list, clear memory, answer Ask aloud, test Ask, no confirmation. Leave this off unless you trust this assistant with the channel.

Every power the previous warning named is still named. The phrase-pinning test in `tests/mcp.test.ts` was updated to the new wording.
