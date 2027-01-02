# RUN REPORT — P3-5: redeem cooldown/prompt authoring (#582)

Branch `feat/582-redeem-authoring`, cut from `d4e0065` (the P3-4
bookkeeping merge). First commit `abb15bc` is the WIP claim. This
report is committed at the branch root; nothing was pushed and no PR
was opened. `collab/HANDOFF.md` was not edited.

## 1. Grounding: the platform asymmetry (headline)

The app supports channel-point redeems on **Twitch only**. `RedeemEngine`
calls `ctx.helix` (`src/main/twitch/helix.ts`), and `listCustomRewards` /
`createCustomReward` / `updateCustomReward` are the only reward platform
entries in the tree. Nothing in the Kick or YouTube layers carries
rewards. So "per platform" in this batch is Twitch's Helix
`channel_points/custom_rewards` surface.

Twitch's documented contract for the two fields, checked against the
Channel Points reference:

| Field | Create Custom Reward | Update Custom Reward |
|---|---|---|
| `prompt` | Accepted. A new reward may start with none. | **Accepted only when non-empty.** An empty or whitespace-only prompt is ignored and the saved prompt is **not** cleared. |
| `global_cooldown_seconds` + `is_global_cooldown_enabled` | Accepted as a pair. | Accepted as a pair. Specifying one field of the pair resets the other (`false` / `0`), so both must be sent together. |

**The asymmetry this batch mirrors:** a prompt can be authored on both
create and update, but it **cannot be cleared on update**. The platform
does not reject an empty prompt with an error; it silently keeps the
old one. Sending an empty prompt and reporting success would be a lie,
so the app, the service, the platform client, and the tools all refuse
an empty prompt change with the plain sentence:

> Twitch keeps the current prompt when an update leaves it empty. Type a new prompt instead.

Cooldown has no create/update asymmetry; it has a **pair rule** on
update. The Helix client sends `is_global_cooldown_enabled` and
`global_cooldown_seconds` together so setting a cooldown stays set and
`0` really turns it off.

### What the app carried before this batch

- `TwitchReward` **parsed `prompt`** from every reward row, and
  `RewardRow.prompt` crossed into the renderer, but **no editor field
  showed it and no service method wrote it**. The Redeems page's only
  Twitch edit surface was title, cost, and enabled.
- **Cooldown did not exist at all**: `TwitchReward`, `RewardRow`, the
  editor, the engine, the runtime entry, the IPC patch, and the Helix
  client had no cooldown field or payload.
- P2-4's finding stands: `redeem_create` / `redeem_update` could only
  stand on a title/cost/enabled write path. This batch builds the app
  surface first, then adds the MCP fields on top of it.

### Where the surface lives

| Layer | File | What changed |
|---|---|---|
| Shared model/validation | `src/shared/redeems.ts` | `REDEEM_PROMPT_MAX` (200), `REDEEM_COOLDOWN_MAX` (604,800 = 7 days), `REDEEM_PROMPT_CLEAR_REFUSAL`, `redeemPromptProblem`, `redeemCooldownProblem`, `RewardRow.cooldownSec`, `RedeemCreateFields`, `RedeemWriteFields`. |
| Platform client | `src/main/twitch/helix.ts` | `TwitchReward.cooldownSec`, `parseReward` reads `global_cooldown_setting`, `buildRewardBody` takes prompt/cooldown, new `buildRewardPatch`, update refuses an empty prompt, cooldown sent as a pair. |
| Engine/service | `src/main/redeems/engine.ts` | Snapshot carries `cooldownSec`; `createReward(title, cost, extras)`; `updateTwitchReward(id, patch)`; validates both fields and refuses a prompt clear. |
| Service wrapper | `src/main/redeem-import-service.ts` | `create`/`update` pass the wider field set through. |
| Runtime | `src/main/runtime.ts` | `createReward`/`updateReward` signatures widened. |
| IPC | `src/main/ipc/redeems.ts` | `app:redeems-create` takes a third `extras` argument; `app:redeems-update` passes prompt/cooldown through after type checks. |
| Preload/API type | `src/preload/index.ts`, `src/shared/api.ts` | `createReward(title, cost, extras?)`, `updateReward(id, RedeemWriteFields)`. |
| Editor UI | `src/renderer/components/RedeemsView.tsx` | Create form and Twitch-reward editor gain Prompt and Cooldown seconds, with the clear-prompt note and validation. |
| Assistant desk | `src/main/assistant-desk.ts`, `src/main/mcp-service.ts` | `redeemCreate`/`redeemUpdate` forward the wider fields through the existing seam. |
| MCP planner | `src/shared/mcp-policy.ts` | `McpCall` fields, allowed-key lists, prompt/cooldown validation, confirm sentences. |
| MCP read/redaction | `src/shared/mcp-tools.ts` | `McpRedeemRow` carries scrubbed `prompt` and `cooldownSec`; `redeems_list` description updated. |
| MCP server | `src/main/mcp-server.ts` | Desk interface, dispatch payloads, dispatch prompt-clear re-check, result fields, tool descriptions. |
| Docs | `docs/design/mcp-server.md`, `README.md` | The new write path, the asymmetry, the clear refusal, validation bounds, and audit row shape. |

## 2. What shipped

### App surface

- **Create a channel point reward** now has optional Prompt and
  Cooldown seconds fields. A blank prompt and 0 cooldown are the Twitch
  defaults; a blank prompt is omitted from the create body.
- **Twitch reward** editor (only for rewards this app created) now has
  Prompt and Cooldown seconds alongside title/cost/enabled. The editor
  sends `prompt` only when it differs from the saved value, and sends
  `cooldownSec` only when it differs.
- **Clearing:** `cooldownSec: 0` turns the cooldown off. Clearing a
  non-empty prompt is refused in the app with
  `REDEEM_PROMPT_CLEAR_REFUSAL`; the field also carries the plain note
  "Twitch keeps the current prompt when an edit leaves it empty."
- **Validation:** prompt ≤ 200 characters, no URL or filesystem path;
  cooldown a whole number from 0 to 604,800 seconds. The same shared
  helpers are used by the renderer, the engine, the Helix client, and
  the MCP planner.
- The editor note also says the prompt is shown when the reward asks
  the viewer for input, and to turn that on for the reward on Twitch.
  The app does not set `is_user_input_required` in this batch (the
  brief asked for cooldown and prompt only).

### MCP tool shapes

Both tools stay **guarded / channel**, confirmed unless the token's
category opt-out applies. No new grant category, no new tool, no new
rate bucket, no new IPC channel.

```
redeem_create  { title: string, cost: number, prompt?: string, cooldownSec?: number }
redeem_update  { id: string, title?: string, cost?: number, enabled?: boolean,
                 prompt?: string, cooldownSec?: number }
```

Planner rules:

- `prompt` is scrubbed with the shared public-text scrub, capped at 200,
  and refuses a URL, a path, or a non-string. On **create**, blank/absent
  means the new reward starts with none. On **update**, blank is refused
  with the platform clear sentence above.
- `cooldownSec` must be a whole number 0–604,800. On create, 0 is omitted
  (Twitch's default). On update, 0 is sent and turns the cooldown off.
- Any other key is refused (`That call is refused.`), the same strict
  allowlist P2-4 used.
- The pre-confirm and dispatch checks re-read the platform capability
  (`canManage`/`scopeMissing`) and the redeem row's `manageable` flag.
  Dispatch also re-checks that an update prompt is non-empty.

Confirm sentences name the new values when present, e.g.:

- `Cursor wants to create channel redeem "Horn blast" for 500 points with prompt "Say the line" and a 60-second cooldown.`
- `Cursor wants to update channel redeem "Horn blast": prompt to "New line", cooldown off.`
- `Cursor wants to update channel redeem "Horn blast": cooldown to 300 seconds.`

Results and the `redeems_list` read now show the scrubbed `prompt` and
`cooldownSec`. No media path, URL, or secret crosses.

### Audit before/after (#470 plumbing)

`McpRedeemRow` now carries `prompt` (scrubbed) and `cooldownSec`.
Therefore:

- `redeem_create`: `before: null`; `after` is the created row with
  `{ id, title, cost, enabled, mapped, prompt, cooldownSec }`.
- `redeem_update` / `redeem_set_enabled`: `before` and `after` are the
  same redeem row shape, so the prompt and cooldown values are visible
  on both sides. `redeem_set_enabled` still changes only `enabled`.
- A prompt-clear refusal is audited as `result: "error"`, `confirm:
  "none"`, with no `after` because dispatch never ran.

## 3. Tests

New `tests/redeem-authoring.test.ts` (15 tests):

- Helix reads `global_cooldown_setting` and `prompt` from a reward row.
- Helix create sends the prompt and the cooldown pair; omits an empty
  prompt; sends the pair false/0 when explicitly cleared.
- Helix update sends the prompt and pair; sends both fields when turning
  a cooldown off; refuses an empty prompt.
- Validation refuses a URL/path prompt, an over-cap prompt, and a bad
  cooldown before any request.
- Engine create/update round-trip through a fake Helix, with the snapshot
  showing the new values and other fields untouched.
- Engine turns a cooldown off with 0; refuses a prompt clear and leaves
  the saved prompt alone; refuses invalid values before Twitch.
- Renderer SSR: manageable reward shows Prompt/Cooldown and the clear
  note; another app's reward does not; create form shows both fields and
  its note; create form is hidden when rewards cannot be managed.

Extended MCP tests:

- `tests/mcp-policy.test.ts`: create/update planning with prompt and
  cooldown; empty-prompt update refusal; prompt URL/path/over-cap
  refusals; cooldown bounds; confirm-sentence content.
- `tests/mcp-write.test.ts`: create with prompt/cooldown (confirm, result,
  audit after); update prompt + cooldown-off (confirm, audit
  before/after); update cooldown set; empty-prompt refusal before the
  dialog with no confirm and no desk call; hostile prompt fixtures
  refused before the dialog.
- Existing redeem/service/desk tests were updated for the wider row and
  call shapes.

## 4. Judgment calls

1. **Prompt cap is the editor's 200 characters.** Twitch's reference page
   describes the prompt but does not print a maximum. 200 is the short
   prompt field the editor and the other public-text surfaces use; the
   docs call it the editor's cap, not a platform limit.
2. **Cooldown cap is the app's 7 days (604,800 seconds).** Twitch
   documents a minimum of 1 second (60 to show in Twitch's UI) and no
   maximum. The app shares one bound between the form, the service, and
   the planner; the docs say the cap is the app's.
3. **The app does not set `is_user_input_required`.** The brief named
   cooldown and prompt only. A prompt on a reward whose input is not
   required is carried by Twitch but may not be shown; the editor note
   tells the streamer to turn the input requirement on for the reward.
4. **The app exposes the cooldown setting, not the live expiry.**
   `cooldown_expires_at` is a transient redemption state, not an
   authoring value. The snapshot shows `cooldownSec`; it does not show a
   running countdown.
5. **`redeem_create`'s result now includes `prompt` and `cooldownSec`.**
   The created row is the honest answer; leaving them out would make the
   result disagree with the audit row. Existing exact-match tests were
   updated.
6. **A prompt clear is refused as an incomplete call, not a generic
   refusal.** The argument is well-formed but the platform will not
   perform it, so the assistant gets the plain reason it can act on
   rather than `That call is refused.` A URL/path prompt remains a
   generic refusal, matching the title rule.
7. **The prompt-clear check is repeated at dispatch.** The planner
   already refuses it before the dialog; the dispatch check is
   belt-and-braces against a malformed call and keeps the "never report
   a change Twitch did not make" rule at the last checkpoint.

## 5. Gates (this tree)

Run with `~/python3.12/bin` first on `PATH`.

- `npm run typecheck` — **clean**.
- `npm run typecheck:packages` — **clean**.
- `npm run lint` — **0 errors / 134 warnings** (ratchet ≤136).
- `npm test` — **2,901 passed / 2,902** (275 files; 35.6s), the only
  failure `tests/widget-registry.test.ts` "checks, reviews, and confirms
  from the library in a browser" — the waived macOS browser timeout
  (`Waiting failed: 30000ms exceeded`). Reproduced on two consecutive
  full runs. `tests/rvc-helper.test.ts` passes with Python 3.12 first on
  `PATH`.

## 6. Not done / residuals

- No image/background-color authoring, no `is_user_input_required`
  authoring, no per-stream or per-user redemption limits: out of scope.
- No live cooldown countdown in the app; the setting is shown, not the
  remaining time.
- The platform's own AutoMod can still reject a title or prompt. The app
  passes Twitch's error through (`redact`ed), as it already did for
  titles.
- Coordinator still owns the audit, push, and PR.
