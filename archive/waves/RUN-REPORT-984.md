# Run report — #984: bits (cheer) announcement played twice

Branch: `wave/984-cheer-dedupe` (not pushed, no PR — coordinator audits first).
Date: 2027-01-01. Author: Flash (ollama-cloud/deepseek-v4.1-flash).

## 1. Root cause

One cheer can enter the announcement pipeline twice, and the alert consumer had no dedupe of its own.

- **Two ingest routes.** The app subscribes to both `channel.cheer` (`src/main/twitch/notices.ts:390`) and `channel.chat.notification` (`:363`), and the IRC socket also parses the bits tag (`src/shared/parsers/twitch-irc.ts:220`). A cheer therefore exists as an IRC line (`id` = the IRC tag id) and as an EventSub line (`chatFromCheer`, `src/shared/parsers/eventsub-events.ts:119`). Nothing gates the IRC copy out of the alert path.
- **The alert call sat beside the feed dedupe, not behind it.** `RuntimeChat.acceptChat` offered the notice to `eventAlerts.offerChat` before it acted on the placement decision (`src/main/runtime-chat.ts:322-326`). The feed's `placeCheer` correctly recognises IRC-first + EventSub-second as the same cheer and emits `replace` (`src/shared/feed-toggles.ts:153-174`), so the feed shows one line — but the first (IRC) copy had already fired an alert, and the second (EventSub) copy fired a second alert. Whichever route loses the race is normally the one dropped, which is why only one event doubled rather than every cheer.
- **The alert consumer did not dedupe at all.** `EventAlerts.offer` (`src/main/event-alerts.ts`) went straight from `eventFromChatMessage` to `alertMatches` → enqueue → speech. `CHEER_DEDUPE_MS` / `cheerDedupeKey` (`src/shared/feed-toggles.ts:103,142`) existed only in feed placement, the chat thank-you (`src/main/runtime-chat.ts:377-402`), and the action desk (`src/main/action-desk-service.ts:236-251`). The spoken announcement path had none.
- **EventSub transport had no message-id dedupe.** `parseEventSubEnvelope` read only `message_type` and `subscription_type` (`src/shared/eventsub.ts`), and `EventSubSocket` dispatched every frame, so a redelivered/replayed notification re-entered the whole pipeline. The EventSub cheer id was derived from `hashText(text:now)` (`eventsub-events.ts:135` before the fix), so two deliveries of one notification even produced two different ids.
- **The log could not distinguish the copies.** There was no cheer-ingest line, no alert-fired line, and no attribution on speech enqueues.

## 2. Where the fix sits, and why

The fix is at the announcement consumer, `src/main/event-alerts.ts` — the one place every route converges before an alert and its speech enqueue. A second, transport-level guard sits at ingest.

1. **Alert seam (`EventAlerts.offerChat` / `offer`, `duplicateCheer`).** One announcement per cheer event:
   - the same EventSub notification redelivered has the same stable event id ⇒ dropped;
   - the same cheer on the two routes has different ids but the same user-and-bits key and a different `via` ⇒ dropped within `CHEER_DEDUPE_MS` (the established cheer window);
   - two genuine cheers on one route keep their own ids ⇒ **both** announce. No blunt per-user/per-window mute.
2. **Stable cheer identity (`chatFromCheer`).** The EventSub `metadata.message_id` is now the cheer id when present, so a redelivery is the same event.
3. **Transport ingest (`NoticeSocket.onMessage`).** Notifications are dropped by `metadata.message_id` before any consumer runs (10-minute bounded id set), with a one-line trace. `parseEventSubEnvelope` now exposes `messageId`.
4. **`RuntimeChat.acceptChat`** hands the alert path the raw notice instead of `placed.message`. A feed `replace` no longer reuses the first cheer's id, so two genuine same-user/same-amount cheers still have two ids and both announce. The action desk still receives `placed.message` unchanged.

No change to feed placement, thank-yous, or action-desk dedupe. The only shared change outside the alert consumer is the transport id drop, which is the correct seam for redelivery.

## 3. Reproduction (red → green)

New `tests/cheer-dedupe-984.test.ts` (4 tests). On the unmodified tree:

```
FAIL  drops a redelivered notification by its EventSub message id
      expected [...] to have a length of 1 but got 2
FAIL  speaks once when EventSub redelivers the same cheer notification
      expected 2 to be 1
FAIL  speaks once when one cheer arrives on both the IRC and EventSub routes
      expected 2 to be 1
PASS  still speaks for two genuinely different cheers from the same user and amount
```

The three failures are the right reasons: duplicate delivery and the dual route each enqueue speech twice. The fourth test is the guard that the fix must not become a mute — two distinct cheers (different ids, same user, same 100 bits, 2 s apart) both announce.

After the fix:

```
✓ drops a redelivered notification by its EventSub message id
✓ speaks once when EventSub redelivers the same cheer notification
✓ speaks once when one cheer arrives on both the IRC and EventSub routes
✓ still speaks for two genuinely different cheers from the same user and amount
Test Files 1 passed (1) · Tests 4 passed (4)
```

The tests also assert the drop trace and exactly one `alert speech enqueued` line.

## 4. Log lines added

All are `info`, no message text and no tokens:

- `cheer event received` — `{ user, eventId, bits }` at `channel.cheer` ingest (`notices.ts:204`).
- `eventsub notification duplicate dropped` — `{ messageId, type }` at transport ingest (`notices.ts:160`).
- `event alert fired` — `{ kind, eventKind, eventId, user, show, speak }` (`event-alerts.ts:294`).
- `alert speech enqueued` — `{ kind, eventKind, eventId, user }` immediately before every alert speech offer (`event-alerts.ts:315`).
- `duplicate cheer alert dropped` — `{ eventId, user, via }` when the alert seam rejects a duplicate (`event-alerts.ts:111`).

## 5. #885 cross-check (held TTS lines)

No speech-queue or ticket code was touched (`src/main/overlay-speech-service.ts`, shoutout clip-wait paths unchanged). Adjacent suites pass:

- `tests/overlay-speech-service.test.ts`, `tests/shoutout-speech.test.ts`, `tests/speech-routing.test.ts`, `tests/ask-speech.test.ts` — 20/20 passed.
- `tests/clip-speech.test.ts`, `tests/alert-overlay.test.ts`, `tests/event-alerts.test.ts` — passed.

The alert change only decides whether an alert is offered; it does not alter `withAlert`, ticket lifetime, `cancelClipWaits`, or the held-line behavior #885 covers.

## 6. Gates

| Gate | Result |
| --- | --- |
| `npm run typecheck` | clean (exit 0) |
| `npm run typecheck:packages` | clean (exit 0) |
| `npm run lint` | 0 errors, 136 warnings (CI ratchet 136; none added) |
| `npm test` | 4,699 passed / 1 failed — 399/400 files. The lone failure is the standing-waived macOS `tests/widget-registry.test.ts` Puppeteer 30,000 ms timeout ("checks, reviews, and confirms from the library in a browser"), matching `collab/CONTEXT.md`. |

Targeted runs: `tests/cheer-dedupe-984.test.ts` 4/4; `event-alerts`, `alert-overlay`, `clip-speech`, `eventsub-sockets`, `eventsub-socket`, `notices`, `action-desk-service`, `stream-event` 97/97.
