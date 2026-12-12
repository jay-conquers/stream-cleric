# Alerts

Alerts is a page under On stream → Events. Each stream event has one alert. It stays off until you turn it on. The page is the only place that sets the on-screen line, the spoken line, and the chat reply for that event.

A follow, subscription, resubscription, gifted sub, raid, cheer, Super Chat, Super Sticker, YouTube membership, gifted membership, Kick follow or sub, Hype Train start, Hype Train record, goal start, goal reached, or charity donation can show text, a picture or video, and a separate sound. Gif and webm are pictures and video. Fade in and out starts on. The words use the Alerts font on the Overlay page. The app does not ship art, a font, or a sound.

**Speak with the alert** reads the spoken line with the speech engine. The line starts while the alert is on screen. The next alert, and any other speech such as `!tts`, waits until both the alert and that spoken line are finished. Speech that is already playing holds the next alert. Channel-point redeems keep their own queue. A shoutout clip waits while speech or an alert is already playing. A raid clip also waits for the raid alert queued with that raid, including its spoken thank-you, and then plays. If that speech fails, is turned off, or never finishes, the clip still plays. Background sounds keep the coordination they already had.

Cheers, Super Chats, Super Stickers, and charity donations can require a minimum. Blank means any amount. Gifted subs from the same person inside the window are one alert. A raid alert does not play for a raid that is ending, or for a raid shared from another channel. A YouTube membership is not a subscription. There is no free new-subscriber event from YouTube.

Hype Train, goals, and charity need a Twitch login that includes those permissions. If the alerts stay quiet, log in again under Settings. Chat keeps working before you do. Those subscriptions start when the alert is on, even if Actions is off. Kick follows and subs are received for alerts the same way.

**Send test alert** plays the alert you are editing. Save writes it.

If you already had thank-you lines for a follow, sub, resub, gift, raid, cheer, or Super Chat, those lines were copied onto the matching alert and that alert was turned on. Stream start, stream end, and a channel-point redeem that was read aloud were copied the same way. A chat thank-you that was already on was copied onto that event's chat reply and turned off in the bot, so it is not posted twice. Later edits stay on Events → Alerts.

The OBS browser source stays `http://127.0.0.1:4777/overlay`. Alerts play on that page, full canvas, with chat and speech.
