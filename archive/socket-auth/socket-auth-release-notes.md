# Socket auth — release notes for the next release

Draft for the coordinator. It covers the SA wave — socket-auth Option C, the
hard-break migration — as merged: SA-1 (#673), SA-1F (#675), SA-2 (#677),
SA-2F (#679), SA-3 (#681), and SA-4 (this batch). The version number and date
are the coordinator's to set; `CHANGELOG.md`'s existing `Unreleased` heading
carries a mirror of the prose below.

---

## Prose for the release body

Dec 25, 2026. Overlay sources and overlay sockets are authenticated now. An overlay page is served only to a source that presents the app's overlay key, so an OBS browser source pasted before this release shows a short explanation page until it is given the current URL — copy it from Settings, Integrations, under Overlay key. That URL carries a private key, so keep it to yourself: anyone holding it can load the overlay. If you think it has leaked, Rotate key issues a new one in a single step: every overlay source connected at that moment is dropped and every old URL stops working, so paste the new URL into OBS once and carry on. Sockets follow the same key: every overlay page now connects with a short-lived ticket, and the app renews it on the live connection, so a page can run all night without a reload. The one break is `/ws/events`, the reserved custom-source socket: no built-in page has ever used it, and a socket there now needs a ticket that this release mints for no page, so a custom source reading that socket will be refused until the hosted custom-source path lands. Installed package widgets are bound to the layout connection that hosts them, which means a widget's traffic reaches the app only from the overlay page that is actually showing it. Nothing else changes: settings, the bot, and the assistant (MCP) surface are untouched.

## Short version (release highlight bullets)

- **Overlay URLs are keyed.** An overlay source must present the current URL, and the old one no longer loads. It lives in Settings → Integrations → Overlay key.
- **Rotate key** replaces the key in one click. It drops every connected overlay source and invalidates every old URL; paste the new URL into OBS afterwards.
- **Sockets and overlay documents are authenticated**, with short-lived tickets that renew on the live connection. A long stream never needs a reload.
- **`/ws/events` is refused for custom sources in this release.** No first-party page ever used it, and the scope stays reserved for the hosted/custom-source path; nothing in this release mints an events ticket.
- **Package widgets are bound to their layout connection.** A package's traffic is accepted only for the instance on the connection that is showing it.

## What a streamer has to do

1. Open Settings → Integrations → Overlay key.
2. Copy the URL and paste it into the browser source in OBS, replacing the old one. Do this for each overlay source (combined, chat, alerts, speech, and any per-scene source).
3. Only if you believe the URL leaked: use **Rotate key**, then paste the new URL into every source once.

The app also shows a one-time notice on the first run after upgrading, with a button straight to that setting. Dismissing it is permanent.

## What does not change

- No setting, account, or login is affected; nothing needs re-authorizing.
- The bot, the assistant (MCP) token surface, `/api/chat/recent`, and the loopback Host/Origin checks are untouched.
- Media, fonts, and widget assets are still served without a credential; they carry no authority.

## Notes for support

- A source showing the explanation page means its URL is stale (an upgrade, or a rotation). Paste the current URL; the page reloads and carries on.
- A source that shows the page immediately after pasting is presenting a URL from a different install or a rotated key; re-copy from Settings.
- A package widget that renders nothing after the upgrade is on a layout connection the app did not bind it to (for example a source pasted from an old scene collection with a stale URL). Re-paste the parent overlay URL.
- A custom source on `/ws/events` will be refused. That is expected in this release, not a regression to chase.
