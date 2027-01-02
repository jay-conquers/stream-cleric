# Changelog

## Unreleased

## 0.49.1

Jan 2, 2027. A patch of fixes from the New Year's Eve stream and the days around it. Closing the app now quits it for real, and relaunching restores the window or creates a fresh one instead of erroring on a window that is already gone; helper windows no longer keep the app running after the main window closes. A cheer that arrived through both chat and EventSub is now announced once instead of twice. The Shoutout clips volume slider also lives in the Shoutout settings now, where people look for it first. Under the hood, the hosted bot gained a live events feed that the hosted overlay reads chat and stream state from, plus two networking fixes for the bot on hosted machines; in the desktop app the feed stays off unless a bot API key is configured.

## 0.49.0

Dec 31, 2026. The Assistants release. An assistant connected over MCP can now publish a finished highlights run to YouTube, with the highlights permission switched on for its token and the usual in-app confirmation before anything posts. Assistants can also save webhooks, start, stop, and restart the bot, read and change highlights settings such as the lead-in skip and auto-prepare, read and change the Reel and VOD thumbnail style profiles, and export the assistant audit log; the catalog stands at 134 tools, and the standing limits hold: no assistant can administer its own access, and file paths inside thumbnail profiles never cross to the assistant. Token housekeeping gets safer: two tokens can no longer share a name, creating one confirms plainly what happened and shows the secret once with its name attached, and every token line carries a short ID so older tokens can be told apart. The Assistants settings panel itself is fixed too: token cards lay out in a single column again instead of spilling past the edge of the window.

## 0.48.1

Dec 30, 2026. A patch of fixes from the Dec 30 stream test. Publishing a highlights reel now also applies the title to the source VOD, instead of titling only the reel and leaving the VOD under its stream title. A compilation's review now shows only the clips you picked for it — the full candidate list no longer crowds the review, so what you see is exactly what renders. The thumbnail designer splits into two style profiles, one for the Reel and one for the VOD, and each publish path honors its own. And the chat moderation menu behaves near the bottom of the window: it opens on-screen with every action reachable, long usernames truncate instead of spilling out, and the platform label stays inside the box. The release also clears new high-severity advisories in two bundled dependencies (js-yaml and ws) that were published the same day: the first release run's dependency audit caught them and stopped the build, the patched versions are pinned in, and no audit rule was relaxed to ship.

## 0.48.0

Dec 29, 2026. Highlights picking changes hands. When a model is connected — the in-app model, or your own agent over MCP — the model now does the picking itself: it reads the transcript and pulls its moments straight from it, most landing in the thirty-to-ninety-second shape a reel wants, shorter or longer when the moment itself calls for it. The heuristic script picker stands down entirely in that mode — no candidate list is built or shown — and remains the picker when no model is connected. If a model call fails mid-run, the run stops, says so, and waits; the script picker takes over only when you press the button that asks for it. Agents get the same door: a new MCP read hands an agent the run's transcript in pages, and agent span proposals land through the same validation as the in-app model's. Two honesty fixes ride along: the renderer no longer quietly trims a pick longer than ninety seconds — the reel renders the spans the review showed, all the way — and published thumbnails actually reach YouTube now, having previously been posted to an endpoint that refuses image uploads, so every set failed. A run also knows where its content starts: a recording that opens on a Starting Soon screen replaying old pool clips no longer offers that playback as a moment, with the boundary observed from the stream's own session signals where they exist and a lead-in skip you can set as the fallback. Every pick row gains a Remove button, for picks no candidate card could unpick. Clip-pull completes its live proof: Twitch clip creates are paced a minute apart, with bounded backoff when Twitch rate-limits instead of a failed segment, and the review lists what it made under "Clips on your channel", each clip linked to its public page, with the terms stated upfront — clips live on your channel, and the app cannot delete them. The thumbnail designer gains precise placement: the logo and both text lines take a canvas- or panel-relative anchor plus pixel nudges, panel text is fitted and clipped inside the panel on both axes so it cannot spill onto the frame, and the panel can now run along the top as well as the sides and bottom. Finally, the publish panel is rearranged the way people think about it: a self-contained Reel section on top, and the VOD section beneath it, collapsed until you want it.

## 0.47.3

Dec 28, 2026. A thumbnail style designer, built the same evening it was designed. In Settings → Highlights you now build one style profile and every generated thumbnail honors it: a bundled font — or your own font file — with its fill, accent, outline and shadow; title and subtitle lines placed and sized independently of each other; a logo that doubles as a watermark, with opacity and corner controls; and a panel on either side or along the bottom, filled with a colour or your own image. Reel and VOD get their own layout variations on the one profile, three neutral starter presets give a new user somewhere decent to begin, and nothing saves until you have seen the style on real frames from your own streams. With no profile set, thumbnails generate exactly as they did in 0.47.2. The bundled fonts are all under the SIL Open Font License, each with its licence file in the repository: Anton, Archivo Black, Bebas Neue, Bangers, Montserrat, and Press Start 2P for a pixel face.

## 0.47.2

Dec 28, 2026. Highlights picking, rebuilt from the Dec 28 live proof of 0.47.1. The candidate picker no longer stamps out fixed ten-second windows: it first groups nearby action into whole events — activity is measured against the stream's own 85th percentile, gaps of up to twenty quiet seconds are bridged, and no event runs longer than five minutes, longer ones splitting at their quietest moment — then stretches each event to the surrounding sentence boundaries. A model can now pick for itself: it reads a compact timeline of the whole stream (transcript, loudness, chat, scene changes) and proposes its own spans of any length, refined against the word-level transcript, with the script picker as the fallback when the model path fails. Publishing got its fixes too: the reel and VOD thumbnail pickers offer different option sets instead of the same pair twice, the VOD is identified through the channel's uploads so its thumbnail actually gets set, and a thumbnail refused because YouTube is still processing is retried with backoff, with YouTube's real reason shown when it ultimately fails. On the review card, the VOD title and the VOD thumbnail line are separate fields at last, and Start review sits at the bottom of the card where the committing step belongs. The dashboard layout editor's Chat position buttons are un-mirrored, and every directional pair in that editor was checked for the same defect.

## 0.47.1

Dec 28, 2026. A small fix release from a hands-on walkthrough of 0.47.0 the evening it shipped. On the dashboard, dragging a panel onto another one now swaps the two panels into each other's places instead of pushing everything else down, and the columns lay out independently, so a tall panel no longer stretches the panels beside it to match its height. Transcription setup now gives a settled answer when it finishes: it confirms when setup is complete, and says plainly when the environment and model were already on the computer, instead of leaving the click looking like it did nothing. In Highlights, candidate clips no longer all come out at exactly ten seconds: a moment whose window is too short now grows outward to the neighbouring sentence boundaries, so candidates run to their natural length, and the old symmetric padding to ten seconds survives only for moments with no transcript around them to grow into. No new features.

## 0.47.0

Dec 27, 2026. The rest of the adversarial audit, fixed — all of it. The full bug-and-security pass over everything that shipped across Christmas confirmed 89 findings; the seven Blockers were patched within hours in 0.46.1, and this release closes out everything else: all 26 Majors, every Minor and Nit, and the follow-ups the verification work itself surfaced — 99 items in total, each one re-checked by a closing sweep that re-ran the audit's own probes before this release was cut. The substance, by area: overlay socket sessions could be quietly refreshed forever, so a leaked overlay URL never really expired — there is now an absolute 24-hour cap from first connect, after which the overlay needs a fresh page load (normal streams never notice; rotation still kills a connection instantly). Agents could save pool entries over existing ones — deleting the old entries and their media — without holding the deletes grant; that door now checks the grant before and during the save, and the compilation candidate list no longer advertises per-source ids that picking would refuse. The bot portal no longer hands moderators the full chat-hook webhook URLs, an import's preview now matches what applying it actually does, and filters removed by an import stay removed. In Highlights, pool entries saved with their own media now actually feed compilations instead of being silently unusable, the startup sweep can no longer race a pool save made in the app's first seconds, overlapping sweeps can't lose cleanup events, a pool save that lands after its run was discarded now rolls itself back, and recording identity no longer depends on the exact spelling of a path. YouTube publishing can't silently fall back to the bot account's identity, and its upload-scope check is re-verified at the moment of use rather than once at the start. Clip-pull keeps each proposal's source identity through save and review, a render spec defaulted to 1080p30 for an unready source now recomputes when the source resolves, a failed re-transcription can no longer overwrite a good transcript with an empty one, and clip titles are capped at 100 characters. Smaller polish rides along: the overlay's 401 page now tells you where to copy the keyed URL from, and the bot portal refuses cross-site form posts. No new features — this is the audit, closed.

## 0.46.1

Dec 27, 2026. A Highlights stability patch — the blocker fixes from a full adversarial audit of the features that shipped over Christmas, and no new features. Clip-pull worked out its candidate moments in session time and then cut them as VOD offsets, so a stream that started recording before it went live, or restarted mid-stream, would have had clips cut at the wrong moment: public, and permanent. Candidates are now anchored to the VOD itself, a clip's identity is recorded durably before it can be duplicated, and a clip creation that times out or is cancelled can no longer run on in the background and create a second clip. Publishing a reel to YouTube now reconciles a completed upload before starting a new one, so an upload that finished but was never written down can't become a duplicate public video, and review records are written through one serialized lane, so a published run can't slip back to rendered and lose its video id. The auto-delete sweep now fails closed: if the segment-pool index is missing, corrupt, or the wrong version, no source recording is deleted at all, and a run whose moments were prepared but never reviewed protects its source recording the way a reviewed one does. With these in, the two live checks that were held for them — the clip-pull live spike and in-app YouTube publishing — are safe to run again.

## 0.46.0

Dec 26, 2026. Highlights learns to tell a longer story: a reel no longer has to come from a single stream. A run can now draw on many streams at once — local recordings and Twitch VOD sources mixed — with each stream's moments prepared the way they always were, then merged into one grouped review. While you review a run, a "save for compilation" checkbox sets its picks aside in a segment pool; pooled moments can be filed into named collections, and one moment can belong to several collections at once — the daily reel, the weekly reel, and the full-playthrough reel can all draw on the same clip, stored once. The app proposes a filing and waits for your say; nothing is filed silently. Anything you have kept can be compiled, one stream or fifteen: the review leads with a shortlist aimed at a target length you set — a soft target with a running total, never a cap — and the full candidate list stays one click away behind each source. Rendering normalizes the mixed sources so a single reel can hold them all. Publishing carries every source with it: the YouTube description links each stream's VOD, and every VOD takes its own thumbnail pick from its own stream's frames — skip a pick and that VOD is left exactly as it is, never handed a copy of the reel's image. Two rough edges retire along the way: discarding a run can no longer leave its folder quietly recreated by a late write, and the auto-delete sweep now knows pooled material and protects it. Agents reach the pool and compilations through the same MCP guardrails as the rest of Highlights.

## 0.45.1

Dec 26, 2026. A Highlights patch, two fixes. A clip download that stalled at its time limit could be treated as finished, the partial file kept as if the clip had arrived whole; the download now fails at the deadline the way it was always supposed to, and a test pins it. And exporting a run that had already been published to YouTube could quietly set the run back to rendered, reopening the door to publishing the same reel a second time; export now re-reads the run's state before writing, the way publish already did, so a published run stays published. The same pass tidies the auto-delete sweep: a published run counts as delivered and no longer blocks cleanup of its source recording forever, and VOD-only runs no longer record phantom deletions for a source file they never had.

## 0.45.0

Dec 25, 2026. Highlights learns two new ways to finish a stream's story. A run no longer needs a local recording: while you stream, the app keeps the session's signals, and afterwards it can bind the session to the published Twitch VOD and build the run from clips it creates on your own channel at the moments you pick — clips on Twitch are public and permanent, and the app says so before it makes one — then downloads and transcribes them into the same review and approval flow as a recording. And an approved reel can now be published to YouTube from inside the app, through your own Google connection: the upload is resumable, so an interrupted upload picks up where it stopped instead of starting over, publishing stays a single deliberate step out of the approved state, and the reel and the full VOD take separate thumbnail picks — if you never pick a VOD thumbnail, the VOD is left exactly as it is, and the run card says that. Connecting upload access is its own explicit step in Settings → Accounts; nothing widens your Google grant silently. Around those two: an AI preferences box in Highlights → Advanced options, written in your own words and handed to the model alongside the built-in rules when it picks and titles moments; two independent auto-delete options, both off by default, that clear a run's intermediate files or its source recording after export and a retention window you set; and a guard that asks before the app closes while a highlights job is still running, naming the recording and the stage. Smaller and quieter: overlay document pages now require their own scope of overlay ticket — a widget ticket is refused there — the Voice page gains the same !tts cooldown editors the Bot page has, and a race that could bite when a run was discarded while it was still writing its progress has been fixed, with a test that pins it.

## 0.44.0

Dec 25, 2026. The Bot section has been rebuilt. It opens on a tabbed workspace now — Commands, Shoutouts, Timers, Moderation, and Import/Export. Commands split into Default, Custom, and Quotes views: the built-ins sit in one grouped reference, !tts and Ask are configured there (their live operation stays on the Voice page), custom commands gain per-user cooldowns, aliases, a clickable variables helper, and counters a moderator can adjust from chat, and custom actions exposed as chat commands appear in Default like any other built-in. Moderation is a full tab on the same settings as Chat → Safety — edit in either place and both agree — with one shape for every filter, a protection preset (Off, Light, Standard, Strict) that sets every filter at once and never locks anything, a Regulars list that filters and command levels can use, an honest per-platform moderator indicator, and one Activity view merging the bot log, the platform moderation log, and a config-change record that is visible for the first time. Import/Export earns its tab: export downloads commands, timers, filters, Regulars, and quotes as one documented JSON file (the format is written down in docs/bot-config-format.md) plus a readable summary, and import brings a configuration in from Nightbot, from StreamElements, or from a JSON file — always through a preview that names what will be added, what collides, and what could not be mapped before anything applies. The Dashboard is a drag-and-drop grid with chat pinned left or right, and the rest of the app received a space, wording, and tooltip pass, including a Support / Donations section that says plainly what Stream Cleric is. Nothing about overlays, the assistant (MCP) surface, or your saved settings changes: a bot configuration saved by an earlier version loads as it was.

## 0.43.0

Dec 25, 2026. Overlay sources and overlay sockets are authenticated now. An overlay page is served only to a source that presents the app's overlay key, so an OBS browser source pasted before this release shows a short explanation page until it is given the current URL — copy it from Settings, Integrations, under Overlay key. That URL carries a private key, so keep it to yourself: anyone holding it can load the overlay. If you think it has leaked, Rotate key issues a new one in a single step: every overlay source connected at that moment is dropped and every old URL stops working, so paste the new URL into OBS once and carry on. Sockets follow the same key: every overlay page now connects with a short-lived ticket, and the app renews it on the live connection, so a page can run all night without a reload. The one break is `/ws/events`, the reserved custom-source socket: no built-in page has ever used it, and a socket there now needs a ticket that this release mints for no page, so a custom source reading that socket will be refused until the hosted custom-source path lands. Installed package widgets are bound to the layout connection that hosts them, which means a widget's traffic reaches the app only from the overlay page that is actually showing it. Nothing else changes: settings, the bot, and the assistant (MCP) surface are untouched. The app shows a one-time notice after the upgrade with a link to the setting, and dismissing it is permanent.

## 0.42.0

Dec 24, 2026. Highlights jobs no longer die silently at the transcription step (#655). Transcription is set up before it is needed: the speech environment and the pinned Whisper model are installed from Settings, with progress shown, and a job that starts without them fails immediately with a visible reason instead of hanging on a network fetch partway through a stream's recordings. The transcription helper is supervised while it works: it reports progress chunk by chunk, is restarted once if it stops answering, and resumes from the last finished chunk instead of starting over. When transcription cannot run at all, the job degrades to a signals-only pass and marks that in the manifest, the candidate list, and the UI, rather than producing nothing. Highlights job records are reconciled at startup, and an interrupted job names the step it stopped at. Speech lines no longer stall behind a bloated system temp folder: the leftover-file sweep that ran before every spoken line is throttled and moved off the speech path (#654). Durable writes now retry transient rename failures, so a momentary OS hiccup can no longer silently lose a saved record (#665).

## 0.41.0

Dec 24, 2026. The rest of the post-build adversarial pass fix wave (#602), completing the staged follow-up to 0.40.2: 22 of the pass's 26 findings are now closed. Confirmations on the assistant (MCP) surface now say exactly what will happen: a bot post names the account it will post as, a save names the change it makes, and a filter refusal is reported as a refusal rather than a success (#613, #614, #609, #615, #625). Highlights approval now binds what ships: the title and thumbnail approved in review are the ones exported, with no substitution in between (#611). A pooled webhook URL can no longer become an Ask profile endpoint and receive its API key (#612); the Ask test action now sits behind the speech grant, like the speech it produces (#626); and the panic stop now also stops action triggers (#610). The audit log is complete and properly gated: recent-audit reads require the safety grant, and recorded arguments are redacted when they are written (#617-#622). The overlay sockets gain their desktop hardening, but the full socket-auth redesign is its own wave, so #627-#630 remain open. Settings and consent copy now match shipped behavior (#616, #623, #624), media ids no longer derive from file paths (#631), and the stdio shim no longer hands its token to a look-alike local service (#632).

## 0.40.2

Dec 24, 2026. A security patch for the assistant (MCP) surface, carrying the two High findings of the post-build adversarial pass (#602). A session now follows its token's stored state: category-gated reads served inside a session re-check the token's current grants on every call, so narrowing a token's grants takes effect immediately instead of at the next session (#607); and an Ask session is torn down the moment its token is revoked, expires, or is disabled, instead of continuing to receive pushes over an already-open stream (#608). Nothing else changes.

## 0.40.1

Dec 24, 2026. A cleanup patch. The speech layer in the combined overlay now keeps itself alive: the speech socket heartbeats and reconnects on its own instead of going silently stale (the Dec 23 dead-!tts failure), and the app logs speech lines that had no overlay listener instead of dropping them silently. Highlights reconcile now settles render and review steps orphaned by a crash mid-render instead of leaving them running forever. Five QA nits are fixed: an invalid OBS port reverts with an explanation instead of sticking; bot library edits surface their own failure message instead of failing silently; the Ask character delete lives in an always-visible danger row instead of a buried disclosure; whisper transcription Retry respawns the worker fresh, so a failed worker no longer poisons retries until restart; and the MCP audit Token filter lists saved token labels as well as tokens already in the log. Bookkeeping only, no code: #349 was verified already fixed and closed, and #471 and #336 are closed as completed records.

## 0.40.0

Dec 24, 2026. This release completes Phase 3 of the assistant (MCP) expansion, bringing the catalog to 119 tools plus 2 Ask-session tools and 12 resources. Finished Highlights pieces can now leave the app: an export bundle — the reel, its thumbnails, and a title-options file under one shared name — is copied, never moved, to a destination you save in Settings, with a reveal action to open it where it landed. The new guarded highlights_export tool runs the same export for an assistant, by run id and only from states after approval; the approval rules themselves are unchanged. A new live tool, bot_command_invoke, lets an assistant run built-in and custom bot commands as the bot's posting account: moderation-path commands are excluded, cooldowns are honored in full, permissions are evaluated with no elevation, an argument that trips the chat filters is refused and reported as filter-refused, and every outcome is classified in the result, the bot log, and the audit. Ask profiles can now name your own agent as the answerer, working through the Ask board; a reply that takes longer than 60 seconds is discarded and the discard recorded, and a direct model connection remains the recommended setup. Channel point redeems gain cooldown and prompt authoring in the app, with the matching fields on the assistant's redeem tools. The Highlights proposal file now writes through the durable-write lane, closing a race between its two kinds of writers.

## 0.39.0

Dec 23, 2026. The assistant (MCP) surface grows again: this release completes Phase 2 of the assistant expansion, bringing the catalog to 117 tools plus 2 Ask-session tools and 12 resources. Assistant tokens can now carry an optional expiry, checked fail-closed at every sign-in point. With your approval, an assistant can save, delete, enable, and panic-stop your custom actions — new web addresses in an action still have to be ones already in use elsewhere in the app — manage bot configuration and channel point redeems, pin and unpin chat messages, list and resolve unban requests, save sound timers and event alerts, set the alert and shoutout master volumes, and run overlay layout operations. It can also post to chat as you, but only when you have switched that allowance on for that token in Settings; the same kind of Settings-only switch lets a token use brand-new web addresses instead of only reused ones, and neither allowance can be changed by a tool. Speech settings and Ask profiles are writable now, Ask profiles follow the same reused-address rule for their web addresses, and a new silent, text-only Ask test checks a profile without speaking or posting anything. A guarded, allowlisted settings surface covers the remaining Settings keys. Highlights gains its full tool suite: 21 tools covering runs, candidates, proposals, and rendering, with rendering only ever starting from an approved proposal; export is still to come. Highlights steps can now be driven three ways, chosen per step: the built-in heuristics, a model the app calls directly, or your own agent over MCP, with a run parking in an awaiting-agent state until the agent submits a proposal through the same validation as the model path — approval in the app is unchanged. The phase closed with an audit sweep over all 75 Phase 2 tools.

## 0.38.1

Dec 23, 2026. A fix release for the OBS connection. OBS WebSocket now connects: the client was speaking the wrong obs-websocket v5 opcodes after login, so OBS refused every session instantly — and silently, because the client had no logging. It has connection logging now (the password is never logged), and the connection drives recording signals, Highlights auto-prepare, scene state, and stream health again. Shoutout clips and !so commands also log their source and every outcome now — gate, follow check, lookup, send — so a clip that plays without its chat text can be traced on the next stream.

## 0.38.0

Dec 23, 2026. The assistant (MCP) surface grows: this release completes Phase 1 of the assistant expansion. An assistant can now drop a marker into a recording in progress — and gets an honest “not recording” answer when there isn’t one — toggle Twitch Shield Mode with your approval, speak a line through text-to-speech in one of your saved voices and pause or resume speech, and run polls end to end: start, end, cancel, rerun, announce, and show the results graph, plus set the poll graph style with your approval. It can also read your current stream title, category, and tags on each platform and search the category catalog. Connecting an assistant is easier too: Settings → Assistants has a Copy client config button covering both connection styles, and the stdio bridge now ships inside the app instead of as a separate download.

## 0.37.5

Dec 23, 2026. A record-keeping release: when something goes wrong, the app now keeps the receipts. The assistant (MCP) audit log holds 1,000 entries instead of 200, with the full call, the real error message, and before-and-after values on changes, and it can be exported from Settings. The overlay’s recent-chat route now requires an assistant token, like the rest of that surface. Settings saves, bot moderation actions and config edits, Ask questions, Highlights runs, and the relay each keep their own persistent history now, and Settings → App has an Export diagnostics button that bundles all of it — secrets redacted — into one file you can attach to a bug report. The app log keeps five rotated archives instead of three.

## 0.37.4

Dec 23, 2026. Three fixes from a full pre-launch QA pass over every screen and setting. The Character voices Precision (fp16) choice now actually saves — before, it silently reverted to fp32. A blocked word cleared in Chat → Safety no longer comes back after an unrelated Speech save. And Highlights transcription works again: the bundled transcription environment shipped with mismatched pieces, so every transcription failed while the error blamed your connection. The environment is repaired, existing installs re-provision themselves on next use, and transcription errors now say what actually went wrong.

## 0.37.3

Dec 22, 2026. Two fixes for things that dead-ended or failed silently live. Reconnecting YouTube after closing the Google sign-in page now cancels the waiting attempt and starts fresh, instead of refusing until the app restarts; Kick's login recovers the same way. And the Highlights page now says plainly when the app is not connected to OBS, since automatic preparation and stream signals cannot run without that connection.

## 0.37.2

Dec 22, 2026. A same-day fix for Highlights model help: the choices you make there now actually save. Connections are labelled by their provider instead of your Ask command, and the model field offers the models your connection provides, so there is no guessing the exact model name.

- Fixed Highlights settings not being saved: the Model help connection and model, and the auto-prepare choice, could be silently overwritten by a stale save and were gone after a restart. Overlapping saves can no longer undo each other.
- Highlights connections are now labelled by provider (for example Meta) rather than the Ask command name.
- The Model field under Highlights → Advanced — Model help now lists the models available on the chosen connection; any model name can still be typed by hand.


## 0.37.1

Dec 22, 2026. Highlights can now ask a model for help — your model, on your own key. Point it at the same connection you already use for Ask and it will propose the cut and draft your titles. You still review and approve everything.

- Added optional model help for Highlights. Under Advanced — Model help, point Selection and Titling at any Ask connection and name a model (or leave the field empty to use the connection's own). "Propose picks with model" drafts the starting cut from the shortlist with a reason for each pick; "Draft titles with model" offers title and thumbnail-line options that fill the review fields.
- Nothing about Highlights requires a model: none is configured by default, every step still works by hand, and if the model is unreachable or its reply can't be used, your shortlist is left exactly as it was and the page says why.

## 0.37.0

Dec 22, 2026. Stream Cleric can now build highlight reels from your own recordings: it transcribes the stream, shortlists the moments worth a second look from loudness, chat, and event signals, and renders a reel — but only after you review and approve the cut. Nothing publishes itself.

- Added Highlights. Pick a recording and the app transcribes it on your own machine (Whisper, downloaded once with verified hashes), scans it for loud moments, chat spikes, and stream events, and proposes candidate clips with the reason for each one attached.
- Added the review and approval screen. Watch a preview cut of each pick, reorder or nudge clips, reject what doesn't land — clips snap to sentence boundaries so nobody is cut off mid-thought — then approve. The reel renders only from an approved cut, loudness-normalized to about −14 LUFS, at your recording's own resolution and framerate.
- Added thumbnails. Two 1280×720 options generated from your picks with your title lines; the reel thumbnail's line can't repeat your VOD title line.
- Added live signal recording. While you stream with recording on, the app notes chat velocity and events (follows, raids, cheers, subs) against the recording's clock, so the shortlist knows where the room reacted.
- Added auto-prepare (off by default). Turn it on and the app transcribes and shortlists each recording when it finishes; rendering and approval always wait for you.
- Runs survive the app closing: an interrupted job is reported honestly, and Retry resumes it from the step it died on. Finished prep audio is cleaned up, and a reel you never get to can be discarded from the run list.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.37.0`. An Intel Mac build is not produced.

## 0.36.0

Dec 19, 2026. You can pin Twitch chat messages from the app, the dashboard now shows what happened to recent Ask questions, setting up character voices explains itself, connecting an account says exactly which account it connected, and the Speech page is tidier and names where your speech actually plays.

- Added Twitch pinned messages. Pin and unpin chat messages from the app, see the current pin, and pick from duration presets. The permissions were already requested, so no re-connect is needed.
- Added a Recent Ask panel on the dashboard. It shows the last 10 Ask outcomes — spoken, posted to chat, or rejected with the reason — so a question turned away by the per-user cooldown no longer looks like nothing happened. It also notes when an Ask profile is audio-only with chat backup off, the setup where a muted overlay means viewers see no answer.
- Improved the character-voice setup card. It is now a sequenced card with named blockers, an install progress bar with real byte counts, a per-file checklist for the base models (verified, missing, or hash mismatch), import confirmations, a post-install device switcher, and install failures explained in the card instead of vanishing.
- Improved account connections. Channel and bot connect flows are separate, clearly labelled cards; a finished flow names the account it connected as and flags the other slot if it is still empty; the browser page no longer claims "connected" before the identity check passes; if the browser cannot open, you get a copyable URL; and approving a YouTube bot sign-in with a Google identity that has no channel now explains to pick the Brand Account instead of showing a bare "HTTP 404".
- Improved the Speech page. Sections are collapsible like the Ask sheet, and the Output section shows the effective device ("Plays on: System default (…)"), warns about overlay double-play only when a local device is selected, and flags likely virtual or capture outputs that may be inaudible in the room.
- Under the hood: test-suite flake fixes (deterministic waits instead of wall-clock deadlines) and grouped dependency updates. No settings changed, except the dashboard's default panel order now includes the Recent Ask panel.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.36.0`. An Intel Mac build is not produced.

## 0.35.0

Dec 19, 2026. Character voices get an off switch for when your graphics card needs the room, a character answer that cannot be spoken in its own voice now arrives as chat text instead of the wrong voice, the Ask chat backup is yours to tune, and the Ask character sheet is tidier.

- Added a character voice engine switch. It lives on the Dashboard's Tonight panel, in the Ask sheet's Character voices box, and on the Speech page — one saved setting in all three places, and off stays off until you turn it back on. Switching it off stops the voice engine and frees your graphics card. Characters who need the engine answer in chat text instead, posted as `Name: "their answer"`, and plain-voice characters keep speaking as normal. Character voices run on your graphics card, so if a game or your stream starts to stutter, this is the switch to reach for.
- A character answer whose conversion runs too slowly now goes to chat as text too, instead of being spoken in the plain voice.
- Ask profiles in Out loud mode get a "Post in chat if the speech queue is backed up" switch and a "Backup after (seconds)" setting, so you decide whether an answer that waits too long is posted as text and how long it may wait first. Profiles you already have behave exactly as before until you change them.
- The Ask character sheet is reorganized: the character-voice controls sit in their own box, and the long tail of settings is split into labeled sections that start closed.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.35.0`. An Intel Mac build is not produced.

## 0.34.0

Dec 18, 2026. Character voices get their own speed control, and previewing or downloading a voice in the library no longer changes your main Speech voice.

- Added per-voice speed control for character voices. The Speech page's Character voices section has a character length scale, and each Ask character can override it with its own. A character line uses the character's own pace when one is set, then the Speech page's character pace, then the regular voice pace. Plain lines always keep the regular pace, and voices you already have set up sound exactly as before until you set a pace.
- Fixed the voice library changing your main Speech voice by itself. Previewing or downloading a voice - including from an Ask character's editor, which shows the same library - silently saved that voice as the Speech page's voice, so auditioning a voice for one character changed every voice. Preview now plays the sample in that voice for that line only and saves nothing, and Download only saves the file. Picking a voice on the Speech page still sets it as your voice, as an explicit choice.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.34.0`. An Intel Mac build is not produced.

## 0.33.7

Dec 17, 2026. Character voice conversion on AMD graphics now finishes in time, and the voice engine no longer keeps itself warm in the background.

- Fixed character voices always falling back to the plain voice on AMD (ROCm) graphics. The graphics library's default solver search ran again for every line, because each line's audio is a different length, and added tens of seconds per line - far longer than a line can wait. The voice helper now starts with the library's fast find mode, so even a first-time conversion at a new length takes a couple of seconds.
- Removed the engine warm-keeping added in 0.33.6. The app no longer warms the voice engine at launch, keeps a selected voice loaded, or re-warms on chat activity, and the Speech settings note about graphics memory is gone. The engine starts when a character line needs it - for an Ask answer, loading starts when the question arrives, so it overlaps the answer being written - and it releases its graphics memory after five minutes with no character lines, down from an hour.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.33.7`. An Intel Mac build is not produced.

## 0.33.6

Dec 17, 2026. Character voices warm the engine instead of loading every voice, and the YouTube bot account can no longer be silently replaced by the channel account when its sign-in refreshes.

- Changed how character voices warm up. The previous release loaded the assigned voices at startup and held them all in graphics memory — up to about 2 GB of VRAM for three voices. The app now warms only the shared voice engine at launch (about 0.5 GB of VRAM) and keeps just the Speech page's selected voice loaded; other voices load on their first line against the already-warm engine, so the first line is still fast. Selecting a voice, or adding one and rescanning, warms that voice in the background. After an hour with no character lines, the engine releases its graphics memory on its own; chat activity or a new line warms it again. The Speech page's Character voices section now states the graphics-memory cost. Lines are never charged for warm-up time.
- Fixed the YouTube bot account binding not surviving a sign-in refresh. When the app relaunched, overlapping token refreshes could write the channel account's refreshed sign-in over the bot account's file, silently rebinding the bot to the channel account. A refresh now writes back only to the account it came from, and a save whose channel does not match the account on file is refused with a visible reconnect error instead of replacing the binding. The app also warns when the channel and bot slots hold the same channel.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.33.6`. An Intel Mac build is not produced.

## 0.33.5

Dec 17, 2026. Character voices now warm up in the background, so the first line in a character voice plays in that voice instead of falling back to the plain voice.

- Fixed character voices always falling back to the plain voice with "Character voice was too slow" on graphics-card installs. The first conversion in a session pays a one-time cost — loading the voice models and tuning the graphics card — that took longer than one line's time budget, and the app threw that work away every time, so each attempt started over and failed the same way. The app now warms voices up in the background with no line waiting on it: at startup it loads the voices that are assigned (the Speech page's selected voice first, then Ask characters' voices, up to three at once), and a conversion that is slow only because the engine was still loading no longer counts toward the pause that follows repeated slow lines.
- The Speech page's Character voices section now notes that up to 3 voices stay loaded for instant use. Voices beyond that stay in the folder and still work; they take a few seconds on their first line.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.33.5`. An Intel Mac build is not produced.

## 0.33.4

Dec 17, 2026. One fix: character voice conversion on a graphics card works again.

- Fixed character voice conversion always failing on a graphics card with "That character voice could not be read." The vendored RVC inference code imports a `configs` module for its GPU device selection that was never included in the vendored slice, so every conversion on an AMD or NVIDIA graphics card stopped before it started; only CPU conversion worked. The slice now carries the upstream device/dtype selection code from the same pinned commit, and GPU conversion runs as intended.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.33.4`. An Intel Mac build is not produced.

## 0.33.3

Dec 17, 2026. One fix: character voice models saved with ZIP64 records now load instead of being refused.

- Fixed character voice models being rejected as "Unsafe format" with a note claiming the file was over the size limit, when the model's .pth file uses ZIP64 zip records — a container format PyTorch writes routinely, including for small models. A 55 MB model was refused against a 500 MB limit. The archive inspector now reads ZIP64 end-of-directory records and per-entry ZIP64 fields, and applies the same safety limits to the resolved values, so a model that is genuinely too large is still refused.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.33.3`. An Intel Mac build is not produced.

## 0.33.2

Dec 17, 2026. One fix: a banner appearing inside a page no longer blanks the page.

- Fixed pages going blank when a banner appeared inside them — for example the "Approve YouTube for the bot account in the browser" banner while connecting a YouTube bot account in Settings, which left the whole Settings page empty and the flow impossible to complete. The window shell switched to its banner layout whenever any banner existed anywhere in the window; it now only does so for banners at the top level of the window, next to the header, which is what the layout was built for. In-view banners (account sign-ins, Ask, Polls, Redeems, Actions, Sound timers) no longer disturb the layout.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.33.2`. An Intel Mac build is not produced.

## 0.33.1

Dec 17, 2026. Three fixes from the first real test pass of 0.33.0.

- Character voices on Linux with an AMD graphics card now install a self-contained PyTorch 2.11.0 (ROCm 7.2) engine. The 0.33.0 engine pinned AMD's lightweight wheel, which cannot start without a system ROCm install that stock desktops do not have, so the install failed its self-test and nothing was installed. The new wheel carries its ROCm libraries with it; no system ROCm is needed. The download is larger, about 6.2 GB.
- The Show voices button on the Speech page and the Ask page now hides the Piper voice catalog again: it toggles between Show voices and Hide voices, and the loaded catalog is kept, so showing it again does not reload anything.
- Ask's question intro now waits for the answer: when a question arrives and nothing is speaking, the intro card and spoken readout fire when the answer is ready, or after 2 seconds, whichever comes first, so a character voice has time to engage instead of the intro going out ahead of it. Queued questions are unchanged.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.33.1`. An Intel Mac build is not produced.

## 0.33.0

Dec 16, 2026. Character voices arrive: Speech and Ask can speak in a converted voice, and a hardening wave lands underneath.

- Character voices (experimental) can convert a spoken line after the plain voice, on the Speech page and per Ask character, each with its own pitch. The optional engine download is about 400 MB for CPU, and up to about 4 GB for a graphics-card engine. Stream Cleric does not download character voices, and it does not provide or link the generic base model files. If you already have them, choose I already have them. You are responsible for having the right to use every voice you load. A graphics-card engine that runs out of memory tries the CPU once, and that is logged once. The experimental DirectML graphics-card engine was removed before release, because its pinned PyTorch 2.4.1 sat in the CVE-2025-32434 range and no patched torch-directml exists. See [docs/tts.md](docs/tts.md).
- The character-voice engines now download PyTorch 2.10.0 on every platform (previously 2.7.1, and 2.9.1 for AMD). The bump fixes CVE-2026-24747, a flaw in PyTorch's safe checkpoint loading that affected every PyTorch release up to 2.9.1.
- Character voices: the app now finds the voice engine in the folder the installer actually writes to. Before this release the helper looked in the wrong place, so an installed engine could sit unused while lines played in the plain voice. Removing or repairing an engine now finishes the job, and a failed voice re-import no longer loses the voice that was already working.
- Ask is a list of characters. Add a character asks for a name, how they talk, and a voice. Done saves that character. Hear it saves first, then speaks, and it is not posted to chat. A question with no name is answered by the first character in the list. Move up and Move down change that order. A default you already saved is moved to the front, and that character's aliases stay. The one-word `!askjeeves` command is gone. Viewers ask Jeeves with `!ask jeeves`, the same as any other character.
- Ask checks an answer's freshness at the moment it would be spoken, not when it was queued, so a stale answer is posted to chat as text instead of being read out late. An answer is only treated as delivered once the fallback post is seen to land, answers from every provider are cleaned up the same way, and reasoning tokens are no longer counted twice against a character's spend.
- The Rumble poller gives a stuck poll a deadline, drops results from an older poll instead of applying them, re-seeds when Rumble is turned back on, and reports a failed poll instead of failing silently. The parser caps how much it holds from one response, keeps large chat ids exact, and holds unknown totals as unknown rather than zero.
- The dashboard no longer overstates readiness: alerts muted at the source fail the readiness check, and OBS health goes stale instead of looking live after OBS disconnects. Dashboard editor drafts survive a refresh, and a damaged saved layout is repaired value by value instead of being thrown away.
- Moderation refreshes say when they failed instead of quietly showing old data, the unban-request queue merges new pages without losing entries, and a repeated warning is recognised across the desk and EventSub reports of it. Chat-settings saves are diffed against what you saw when you started editing, so another moderator's change mid-edit is never patched back by your save.
- macOS release builds now run on a self-hosted Apple Silicon runner instead of GitHub's hosted Macs. The installers are unchanged.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.33.0`. An Intel Mac build is not produced.

## 0.32.0

Dec 15, 2026. The desk opens on a dashboard, Twitch moderation covers warnings through blocked terms, Rumble is a read-only platform, and Ask can be more than one persona.

- Dashboard is the landing tab. Chat stays in the column on the right. Tonight shows how long you have been live, viewers on each platform, and how many messages this session, with toggles for Run actions and All alerts. Go-live readiness lists each platform and a short checklist, and can send a test alert. It folds to a summary while you are live. Stream info cards edit the title and category in place. Quick actions, a recent-events feed, and a quick poll sit on the same page. The poll uses the same `!a` and `!b` votes as Polls. A first-run guide shows only while the desk is still untouched. Edit layout reorders the panels and hides the ones you do not want. That order is `settings.dashboardLayout`. Hiding the Dashboard tab makes the desk open on Chat.
- OBS stream health shows bitrate, dropped frames, and how long the stream has been going, and stays blank while OBS is disconnected. A Hype Train shows its level, and Tonight calls out a new all-time record. Mod attention shows the newest lines from the private mod log. None of that mod data goes to an overlay.
- Bot → Moderation can warn a Twitch chatter, and a reason is required. It can work the unban-request queue, change chat settings and Shield Mode, and add or remove blocked terms. The blocked-terms list is only the terms Twitch does not mark private. These controls stay in the window. YouTube and Kick moderation are unchanged. AutoMod settings are not in this release.
- Rumble is read-only. Turn it on, then paste the Live Stream API URL from rumble.com/account/livestream-api into Settings → Accounts → Rumble. Chat, follows, subscriptions, gifted subs, and paid rants come in on the same poll. Stream Cleric does not post in Rumble chat, and a Rumble alert does not send its thank-you into Twitch chat. The dashboard card shows the Rumble title and category and says they cannot be edited here. The poll stays on https://rumble.com, or a subdomain, follows at most two redirects, and reads at most 4 MB.
- Ask can hold more than one persona. `!ask <name> <question>` uses that persona, including its own Piper voice when one is set. An empty voice uses the Speech page voice. A first word that is not a saved name is the start of the question, answered by the default persona. `!ask` with no question lists the names and does not call the model. `!askjeeves` still reaches the persona named Jeeves, or the default persona if that name is gone. Shared memory is off until you turn it on. `ask.json` is version 2. An older Stream Cleric cannot read that file. Back it up before you downgrade.
- Ask waits 30 seconds for a built-in provider. An answer that cannot be spoken while it is still fresh is posted in chat as text, and that viewer's cooldown stays. The question sent to the model starts with the viewer's name, as a label only. When nothing is already speaking or queued, Ask speaks the question intro right away, in that persona's voice, and the answer follows without repeating it.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.32.0`. An Intel Mac build is not produced.

## 0.31.1

Dec 14, 2026. A security and hardening release: the portal's extras belong to the owner, every portal session can be signed out at once, and failures say less about the inside of the app.

- In the web portal, the thanks, shoutout, and quotes extras can now only be changed by the channel owner. Before this release any signed-in moderator could rewrite them, even with moderator writes turned off.
- The portal owner can sign out everywhere, ending all portal sessions at once instead of one at a time.
- Every internal channel in the desktop app now checks which window sent a message before acting on it.
- A bot API failure that is not the caller's fault returns a plain internal-error message instead of the exception text, and the app reads at most 4 MB from a bot response.
- Release builds are pinned and gated: build steps are fixed to exact commits, the publish step installs nothing, and a version tag must pass the full test suite and the dependency audit before anything is published.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.31.1`. An Intel Mac build is not produced.

## 0.31.0

Dec 13, 2026. A reliability release: dropped connections come back on their own, quitting never hangs, and the desk pages read cleaner.

- Twitch, YouTube, and Kick connections recover by themselves. A Twitch connection that silently dies is noticed and rebuilt, Kick reconnects with a growing wait instead of hammering, and a login you cancel stops at once instead of finishing behind your back. A result that arrives after you disconnect is dropped instead of applied.
- Quitting the app no longer hangs. Settings and state are saved with a three-second limit, then the app exits, and the overlay server closes its connections instead of waiting on them.
- The overlay server refuses messages past the size limit and lets go of a client that stops reading, so one stuck overlay cannot take the others down. A client that vanishes without closing, the way a killed OBS does, is forgotten at once.
- If the app window crashes again and again, the app stops reloading it in a loop and writes one plain line to the log instead.
- Updating shows an installing step while the new version is put in place, so a slow swap no longer looks stuck.
- Settings says when no system key store is available on this computer. Logins are then stored as private files only, and the app log says the same at startup.
- Settings errors appear at the card and button that caused them. The Twitch Connect bot account button stays off until a client ID is entered, with the same hint the Log in button shows.
- Polls fields look like fields, with labels and examples. The Ask page has the same padding as the other pages. Events, then Alerts, opens on a short note that alerts are off, with a Show all alerts button, instead of the full list of off rows.
- The app no longer pops up system alert boxes. Warnings and delete confirmations appear inside the app, in the page where you are working.
- For bot hosts, a moderator portal session can no longer change commands, timers, or filters unless the new `portalModeratorWrites` setting is turned on in the bot file. Reading the portal is unchanged, and the desk and the owner's own session are never limited.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.31.0`. An Intel Mac build is not produced.

## 0.30.1

Dec 12, 2026. The in-app updater finds its update file again.

- Check for updates no longer fails with an error naming app-update.yml in your home folder. The updater was handed a path under the folder the app was launched from, instead of the resources folder inside the install where electron-builder writes app-update.yml. It now reads that file from the install, and the updater cache sits in the app's own data folder. Installs on 0.29.0 and 0.30.0 cannot update themselves to this fix, because their updater is the part that was broken. Download 0.30.1 once from the release page. Updates work in the app from 0.30.1 on.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.30.1`. An Intel Mac build is not produced.

## 0.30.0

Dec 12, 2026. Settings gathers account setup on one page, Overlay is the home for what appears or plays on stream, alerts, channel points, and actions share one Events tab, and Bot splits into Commands, Automation, and Moderation.

- On stream remembers the last page you opened there. Clicking On stream again returns to that page. A new install, and a settings file with no saved page, opens Overlay. That group used to open Channel points. The choice is `nav.onStream` in `settings.json`. An older name such as redeems is read as Events.
- The stream title page is named Stream info. The timer page is named Sound timers. Saved tab ids, `sound-timers.json`, and old links stay the same.
- Ask splits the old More section into What it says and How it runs. What it says holds the persona, variety, and the link to blocked words on Bot → Moderation. How it runs holds the provider, spend, limits, and the private log.
- The Mod log switch is gone from Settings. The button at the bottom of Chat and the log on Bot → Moderation stay. A saved `feed.modLog` value is left as it is.
- Bot has three pages: Commands, Automation, and Moderation. Commands opens first and lists every chat command, with links to !so, !tts, Ask, and custom action commands. Automation keeps timers and shoutouts. Moderation keeps chat filters, bot activity, and the private mod log. The mod log button on Chat stays.
- Blocked words are one list on Bot → Moderation, with a switch for Bot, Speech, and Ask. Words already saved in those three places are copied in together, once, without dropping or repeating a word. Each switch stays on when that place already had words. Ask's switch also starts on when it was already using the Speech or Bot words. Speech and Ask link here instead of editing a second list.
- The old Bot → Connection section is gone. Sign-in stays on Settings → Accounts & connections. Who posts, for Twitch and YouTube, is on those cards. A YouTube connect link that used to open Bot opens that Settings page.
- Settings is Accounts & connections, Chat, App, and Integrations. Twitch, YouTube, Kick, OBS, the tips relay, and where the bot runs are each one card. YouTube channel Connect and Log out are on the YouTube card. The relay address and secret stay available when Kick is off, and Kick uses that same card instead of a second copy. Import answers sits with the other import. The overlay address stays on the Overlay tab. A saved `autoImportFirebot` value in `settings.json` is left as it is.
- Overlay is the home for what appears or plays on stream. It has Layout, Chat look, and Audio. Audio is the only volume mixer. Speech card styling is on the Speech widget, poll graph style is on the Poll widget, and shoutout clip placement is on the Shoutout widget. Those controls still write the same saved settings. Speech keeps the live controls, and Who can use !tts is its own section.
- On stream has one Events tab. Alerts, Channel points, and Custom actions are pages inside it. Alerts opens first. Old links to those pages open the matching page, including the Alerts widget's Edit text & sounds link. A saved panel list that hid all three hides Events. A list that hid only some of them still shows Events. Channel points stays off that page while Twitch is off.
- Run actions sits at the top of Events. The checkbox under Settings → Chat is gone. The saved on or off value is the same one.
- Alerts can now cover a tip, Kicks, a milestone, stream start, and stream end, with the same picture, sound, spoken line, and chat reply as the other rows. Kick follows, subscriptions, and gifted subs stay on those rows, with Kick checked.
- Spoken thank-yous and chat thank-yous for an event are set on that event's row. Lines and switches already saved are copied once. The old Speech thank-you list and the Bot "Thank viewers in chat" card are gone. An event does not thank twice.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.30.0`. An Intel Mac build is not produced.

## 0.29.0

Dec 11, 2026. The overlay layout preview runs again, a chat overlay can hide your own messages, Polls is its own tab with an optional graph, and shoutout clips are leveled once.

- The overlay layout preview shows chat, alerts, speech, and package widgets again. The desk page policy was also applied to that preview, so its scripts were refused and the refusal was written to the app log. The policy now applies only to the desk and the confirm window.
- Hidden users on a chat overlay preset match with or without a leading `@`, and letter case does not matter. Each preset has Hide my own messages, off on a preset you already saved. When it is on, `/overlay` drops messages from the connected Twitch account and YouTube channel, including bot posts sent as those accounts. A handle change still hides them. The in-app chat keeps every message.
- Polls is a top-level tab, next to Chat, so a poll can be started, watched, and ended without opening On stream.
- Show real-time graph starts on, next to Start, and can be changed while a poll is running. Horizontal bars, vertical bars, or a pie chart. The overlay follows the votes, keeps the winner up for a few seconds, then hides. Uncheck the graph to hide it immediately. The choice is saved in `polls.json`. An older file still loads, with the graph on and horizontal bars.
- A new Poll widget starts as a compact box in the bottom-left corner of the overlay. A layout that already placed one keeps that spot. With no Poll widget, the graph uses the same corner.
- Shoutout and raid clips are leveled once per clip, to about -16 LUFS, instead of turning the volume up and down while the clip plays. A quiet line followed by loud laughter keeps its own dynamics. The same clip uses that level immediately the next time. A limiter still catches peaks. If the clip cannot be measured, it plays at the slider.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.29.0`. An Intel Mac build is not produced.

## 0.28.0

Dec 11, 2026. The alert overlay shows whether it is connected, shoutout clips wait for speech, and the speech card has more styling controls.

- The Alerts page shows Overlay connected or Overlay not connected, with a count when more than one browser source is connected. Send test alert with no overlay connected says to refresh the Stream Cleric browser source in OBS, instead of playing to nobody. Live alerts are unchanged.
- The `/overlay` page checks its alerts connection and reconnects on its own, waiting from half a second up to 15 seconds between tries. After Stream Cleric restarts, the OBS browser source no longer needs Refresh cache. Connects, disconnects, and reconnects are written to the app log.
- A shoutout clip, from a raid or from `!so`, waits while speech or an alert is playing and keeps its turn until the clip ends, so a raid thank-you no longer talks over the clip. If speech is off, fails, or runs past 90 seconds, the clip still plays.
- Speech → Card has fill opacity, corner radius down to 0px, Shrink to the line, an outer outline, an inner line, a Soft, Hard, or no shadow, badge text size and color, line spacing, and Smooth or Stepped animation. The defaults match the card from 0.27.1. The preview and `/overlay` follow these settings.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.28.0`. An Intel Mac build is not produced.

## 0.27.1

Dec 10, 2026. Alerts shows on the On stream row.

- Alerts shows on the On stream row, after Channel points. In 0.27.0 that button was missing, so the page could not be opened. The page buttons sit closer together so that row still fits on one line in the smallest window. Settings → More → Panels lists Alerts with the other pages.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.27.1`. An Intel Mac build is not produced.

## 0.27.0

Dec 10, 2026. Alerts share one queue with speech, and YouTube going live is noticed again.

- YouTube going live is noticed again while Stream Cleric is already open. The live check was rejected by YouTube on every try, so a stream that started later was missed, and the log filled with that rejection. With nobody live, the log stays quiet. The next check, about every three minutes, picks up a stream that has started. Changing the YouTube title uses the same lookup.
- Alerts is a page under On stream. Each follow, sub, resub, gifted sub, raid, cheer, Super Chat, Super Sticker, YouTube membership, gifted membership, Hype Train, goal, and charity donation can show text, a picture or video, a separate sound, and an optional spoken line. Alerts and other speech take turns. Existing thank-you lines for those events were copied onto the matching alert. Channel-point redeems stay on Channel points. The app does not ship art, fonts, or sounds. Hype Train, goals, and charity ask you to log in again if the Twitch permission is missing.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.27.0`. An Intel Mac build is not produced.

## 0.26.0

Dec 9, 2026. Chat polls, shoutout clips at one loudness, and clickable links from the broadcaster and mods.

- Polls is a page under On stream. Type a question and two or more options, up to eight, lettered A through H. Pick 30 seconds, 1 minute, 2 minutes, 5 minutes, or a custom time from 5 seconds to 60 minutes, and press Start. Viewers vote with `!a`, `!b`, and so on through `!h` in Twitch, YouTube, and Kick chat. The command is the whole message. One person gets one vote and can change it. A letter this poll does not have, and any vote after the poll ends, is ignored. The page shows the counts, the percentages, and a countdown. End poll closes voting and shows the winner. Cancel discards the poll. A tie names every option that landed on the top count. Recent polls can be run again. Only one poll runs at a time.
- Announce in chat starts on. The bot account posts one message when a poll starts and one when it ends, when a bot account is connected. Cancel does not announce. A missing bot account does not stop the poll.
- Add Poll in the overlay editor to place the card. Each layout keeps its own spot. Until then the card sits at the bottom center of the one overlay, then shows the winner for a few seconds and hides.
- Shoutout and raid clips played as clean video are leveled to one loudness while they play. Level clip loudness starts on. The Shoutout clips slider on Overlay still sets how loud that is, and the same switch is under Bot, Shoutouts. If leveling cannot run, the clip plays at the slider. The official Twitch player cannot use it.
- Clip size and position is under Bot, Shoutouts: Default spot, Large centered, Corner, and Full screen, plus X, Y, Width, and Height. With the layout editor on, those controls move the Shoutout clip widget on the open layout, so each OBS scene can keep its own spot. Drag that widget on the overlay canvas to place it by hand. Until a spot is chosen, the clip stays at the top center.
- A link from the broadcaster or a moderator in Twitch chat is clickable in Stream Cleric's chat and opens in the browser. Only http and https are opened. Links from everyone else stay plain text. The OBS chat overlay does not make links clickable.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.26.0`. An Intel Mac build is not produced.

## 0.25.0

Dec 9, 2026. Shoutouts and raids can play a Twitch clip, and fixes from using 0.24.0.

- `!so` and `!shoutout` still post the chat shoutout, and can also send Twitch's own shoutout. They play a clip from that channel on the overlay. The clip is a Shoutout clip widget. Add it in the overlay editor to move the video. Until then it uses the default spot. The player starts as clean video. If that file cannot play, the page uses the official Twitch player. Official Twitch player can be selected on its own. Clip choice starts at Random. Maximum length starts at 60 seconds. The same channel waits 60 seconds before another clip. Mods can type `!stopclip`.
- The Bot page has Shoutouts. Who can use `!so` is Mods, VIPs, Subscribers, Followers, and Everyone. Mods starts checked. The broadcaster always can. If nothing is checked, only the broadcaster can. A viewer is allowed when any checked group includes them. Followers asks Twitch whether that viewer follows. If that check cannot be done, the shoutout says so instead of treating them as not following.
- Play a clip when someone raids starts off. A raid clip waits for the raid delay, then for the raid thank-you if one is being read aloud. Minimum raid viewers starts at 0, which plays a clip for every raid once the switch is on.
- With Settings open, Chat, Bot, and Channel leave Settings.
- A speech test with no voice ready says so under Queue test line. It says no voice is ready, and to choose or download one, then queue the test again.
- Changing the overlay resolution keeps every widget on the canvas and does not stretch them. Scale keeps each widget's shape when the canvas aspect changes. Keep pixel positions still leaves a box that already fits. Alerts still fill the canvas. A layout that is not being resized is left as it was saved.
- The shoutout name card stays under the clean video, including when the clip is silent. It shows the name, the login, and the title.
- With no channel and nobody signed in, the chat banner and the Channel page say to set a Twitch channel before chat can be read. Once a channel is set, they say reading chat already works. Send is faded while logged out.
- The Panels list for Actions says to turn them off with Run actions under Settings, Chat. Hiding the tab does not stop them.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.25.0`. An Intel Mac build is not produced.

## 0.24.0

Dec 9, 2026. A resolution menu in the overlay editor, fixes from using 0.23.0, and status pills that stay readable in a narrow window.

- The overlay layout editor has a Resolution menu. It includes common landscape and portrait sizes, from 640×360 and 854×480 up to 3840×2160, and a custom width and height from 360 to 3840. Changing the size asks whether to scale widgets or keep pixel positions. Alerts fill the new canvas. A shared widget moves only on the layout you have open, and the other layouts keep their size. Set the OBS browser source to the new width and height. The editor says so next to the menu. The page without the layout editor stays 1920×1080.
- Check for updates no longer shows a JavaScript error. A check that cannot finish is a sentence on the page. The raw error stays in the log.
- YouTube with no channel ID says to set one in Settings, instead of staying on "Waiting to check YouTube". That sentence is there at launch, and it stays after YouTube is turned off and on.
- Empty chat says chat shows up when a channel is connected, and that the channel does not have to be live. Kick on its own still says a relay is needed first.
- Add client ID opens the Twitch client ID field under Settings → More → Twitch app. Accounts names that place, and Open the Twitch client ID goes to the same field.
- YouTube directions point to Settings → Accounts, under YouTube. Add Google client opens those fields. Connect YouTube opens the Bot page, which is where the account is connected. Saving a title no longer mentions quota units.
- The first-run buttons stay on screen at the smallest window. Continue, Save and log in, Skip for now, and the Kick confirmation stay put. The steps scroll inside the card when they do not fit.
- A dropped Twitch connection shows the channel and "Disconnected. Retrying…" on the status pill. "Set a Twitch channel in Settings." and "Set a YouTube channel ID in Settings." are written on the pill as well.
- Quotes can be added and removed with a text box. Import a saved list is still there for a JSON list.
- Before login, the Bot page's Not connected state is neutral. Red is kept for a failed connection.
- The Twitch and YouTube status pills stay visible and readable when the window is narrow. A long sentence shortens inside its own pill, and the full sentence stays the tooltip. The channel name keeps its space ahead of that sentence. When the pills do not fit beside the tabs, they move to their own row under the name and the buttons.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.24.0`. An Intel Mac build is not produced.

## 0.23.0

Dec 8, 2026. Chat fills the column, saved logins are sealed, and the installers are smaller.

- The chat feed fills the column, including when the mod log is open. The stream title form is gone from Chat. Titles, categories, and tags stay on the Channel tab. The Twitch status pill shows the viewer count after the channel name. A long channel name shortens, and the word "watching" stays visible.
- On stream's page row sits on the right, lined up with the main tabs. Its right edge meets the settings button. A line that wraps stays on that edge.
- Saved logins and secrets are sealed with the operating system's key store: macOS Keychain, Windows DPAPI, or the Linux keyring. A plain file is replaced only after the sealed copy opens to the same value. If that check fails, the plain file stays and the saved login still loads. Linux without a keyring, and a bot you run on a server or in Docker, keep the private files. Chat-hook secrets stay in the bot config, because the headless bot signs those hooks and has no key store.
- Startup no longer copies folders, logs, or alert media from the previous product, and it no longer reads that product's environment prefix or signature header. `STREAMCLERIC_` is the only environment prefix. Chat hooks sign with `X-Stream-Cleric-Signature` only. The Linux install script no longer removes the previous desktop launcher.
- The installers leave out source maps and a second copy of libraries the app already bundles. The Linux AppImage is about 6 MB smaller. Windows and macOS use the same file list, so those installers leave the same files out.
- The app log rotates before it passes 5 MiB and keeps three older files. Voice models, speech audio, and overlay files are read off the main thread, so a large file does not freeze the window. Actions, the bot page, and the overlay editor update when something changes, instead of asking every two seconds. A bot running on another computer still refreshes every two seconds, and only while the Bot page is open.
- Overlay browser scripts are type-checked and still served on the same addresses. The desk is split into smaller services. The window behaves the same.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.23.0`. An Intel Mac build is not produced.

## 0.22.0

Dec 8, 2026. A simpler desk, and fixes from using it.

- The top bar is Chat, On stream, Bot, and Channel. On stream's pages sit on their own row: channel points, background sounds, overlay, speech, Ask, and actions when that page is open. Clicking the page you already have open stays there.
- A new install that includes Twitch walks through the developer-console steps and a client ID. Skip for now still opens the desk. A client ID that is already saved skips that card. YouTube's channel field accepts a channel link and stores the id. Kick's relay address, relay secret, and Kick app are steps on the Kick card.
- Overlay shows one OBS browser-source address, with Copy. Chat only, alerts only, and speech only stay under Other addresses. One mixer sets Chat beep, Alerts, Speech, and Background sounds. On a narrow window the sliders stay above the form.
- Speech and Ask open as short forms. The voice, queue, and a test line stay up front. Who answers an Ask, prices, filters, limits, the speech card, thank-you lines, and extra voice settings sit under More.
- The Channel points and Actions pages each start with two buttons, Channel points and When something happens, that switch between those pages. The buttons show once Actions is on. Actions still run only after they are turned on. A new step comes from one menu: say in chat, play a sound, show on stream, read aloud, or send to a website.
- Settings are Accounts, Chat, Look, Updates, and More. Safe fields save when you leave them, press Enter, change section, leave Settings, or close the window. The Save settings button is gone. Secrets still use their own buttons. The bot page opens on the command list. Saved commands can be edited, and the built-in commands list stays visible.
- Chat notices are grouped by Twitch, YouTube, and Either. The message chime's volume and sound show only after the chime is on. An assistant's address shows only after Allow an assistant is on. Import can take a file, or a one-time Nightbot or StreamElements token. Thank-you lines have Insert buttons for the name, amount, and count.
- The layout editor canvas loads and draws each widget's name and outline. Error messages are the plain sentence, without the internal wrapper. Channel points Refresh while logged out says "Log in with Twitch first." on the page. A speech test that cannot play says why. Ask test with no key says no key is saved. A chat action test with Allow test off says to turn Allow test on first. The overlay preview sample scales to fit the chat column.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.22.0`. An Intel Mac build is not produced.

## 0.21.0

Dec 8, 2026. Ask answers a chat command, YouTube counts stay current, and Linux updates find the AppImage.

- Ask stays off until you turn a profile on and save a key. The key is typed once, stored on this computer, and is not written into the profile or the log. A one-time import reads a tts-queue !askjeeves setup. You preview it, then accept. The other program is left alone.
- The Ask page edits the persona, who can ask, spend limits, and whether the answer is spoken, posted in chat, or both. Test speaks a line and does not post to chat. The sample persona is a generic co-host.
- Each Ask profile picks one answerer: the built-in AI, a connected assistant, or a signed webhook. An assistant needs the Ask grant on its token. It receives the question and can send one answer. That grant does not add moderation, channel edits, or deletes. The webhook secret is saved on this computer and is not shown again.
- On Linux, Check for updates and Restart and update now work when the AppImage is started through AppImageLauncher and APPIMAGE is unset. Settings says whether it is checking, up to date, downloading, ready to restart, or what went wrong, and the same events are written to the app log. If the AppImage cannot be found, Settings links to the release page.
- YouTube viewer and subscriber counts refresh with the saved login. Being offline is no longer shown as a broken connection.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.21.0`. An Intel Mac build is not produced.

## 0.20.0

Dec 8, 2026. Assistants on this computer, and overlay editor fixes.

- Settings → Assistants can let a program on this computer read the stream and, when you allow it, act on it. Nothing answers until **Allow an assistant on this computer** is on. Generate a token for each assistant. It is shown once. Revoke removes it. The category grants and the confirmation boxes are on that token. You do not edit the token file.
- The address is `http://127.0.0.1:<overlay port>/mcp`. The overlay port is 4777 unless you changed it.
- Posting in chat, showing a layout, testing a redeem, and running a saved action ask in the app before they run. Testing a sound timer, skipping speech, skipping the alert that is playing, and clearing the alert queue do not ask. Those calls still appear under Recent assistant actions.
- Moderation, channel edits, and deletes stay off until that token's category is on. Each of those still asks until **Don't ask for this** is on for that category. **Act without asking** skips the confirmation for live tools and for every granted category. Leave it off unless you trust that assistant with the channel: it can post in chat, change the overlay, ban, time out, delete, and edit the stream title without a confirmation in Stream Cleric.
- Logout, reading token files, installing a package, and changing the OBS program scene are refused.
- Recent assistant actions is the last 200 calls, newest first. You can filter by token, tool, or outcome. Clear removes them.
- An assistant that only speaks on its standard input can run `scripts/mcp-stdio.mjs` from a checkout. The token is `STREAM_CLERIC_MCP_TOKEN`, or a mode `0600` file named by `STREAM_CLERIC_MCP_TOKEN_FILE`. It is not a command-line argument.
- In the overlay editor, X, Y, Width, Height, and Rotation stay as you type them. Enter or leaving the field saves the number. Package widget settings are separate sections, with the heading on top and the checkbox beside its label.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.20.0`. An Intel Mac build is not produced.

## 0.19.1

Dec 7, 2026. Overlay layouts, live values, and fonts you upload.

- 0.19.0 was never published because the Windows release build failed.
- The Overlay tab can turn the layout editor on for the existing `/overlay` source. Widgets can be moved, resized, and rotated. An OBS program scene can switch layouts. A package is installed only after the confirm screen, and it runs in a sandbox with no network.
- A label or a goal label can show `{twitch.game|Offline}` and the other values the desk already has. Twitch subscriber count and YouTube member count stay off until you allow them in Settings.
- Upload a TTF, OTF, WOFF, or WOFF2. The picker starts at System font. Exporting a layout includes those font files only when Include fonts is checked. A missing font uses the system font and says so.
- Linux and Windows can check GitHub Releases from Settings. Download and restart wait for a click, and both stay off while a channel is live or a connected OBS output is streaming or recording. macOS stays a manual DMG.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.19.1`. An Intel Mac build is not produced.

## 0.18.0

Dec 6, 2026. Internal names now match Stream Cleric.

- Config, Electron window data, and the default alert-media folder use the Stream Cleric paths. The first launch copies the previous folders (`rascal` / `Rascal`, and `Rascal-Assets`) and leaves them in place. The copy does not run when the new folder already exists, and it does not print file contents.
- `STREAMCLERIC_` is the environment prefix. `RASCAL_` is still read when the new name is unset or empty. The new name wins when both are set.
- The app id is `app.streamcleric.desktop`. The executable, desktop file, and window class are `stream-cleric`. The window loads `stream-cleric://`.
- Chat hooks sign the body as `X-Stream-Cleric-Signature` and also send that value as `X-Rascal-Signature`.
- The overlay port stays 4777 and the bot portal port stays 4788.
- A Sound Timer clip stops when the desk goes offline, the stream ends, that timer is switched off or deleted, or the app quits. It stops in the desk and on the alerts overlay. Redeem sounds, speech, and other audio keep playing.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.18.0`. An Intel Mac build is not produced.

## 0.17.0

Dec 2, 2026. The desk is now Stream Cleric, and speech runs in the app.

- The app is now called Stream Cleric. The window, logo, and icons use that name. Light and dark themes use blue and gold. Installers are named `StreamCleric-<version>`. Settings, the custom protocol, environment variables, and the other internal ids kept the names from before this release.
- The top bar starts with Chat. It opens the live chat and stays highlighted while that view is open. Clicking the tab that is already open still returns to Chat. The speech page heading is Text-to-speech. The tab stays TTS.
- A long name stays inside the moderation menu, including the ban confirmation.
- Approve and Reject on a held speech line use the id the queue sent, including a numeric id.
- Redeems can be deleted. A reward this app created is removed on Twitch and from the app. Any other row is removed from the app only, and stays off the list after refresh until you choose Show again.
- Built-in speech is the default. It downloads Piper for this computer on first use, checks the official archive, and lists voices to download, preview, and delete. Saved slider values stay until they are reset to the voice file. Thank-you wording can be edited, and each trigger can be limited to Twitch, YouTube, or Kick. A channel-point reward can read the viewer's text. System voice can write a wav on Windows. The queue stays available when the desktop voice setup is not.
- Speech can run inside the app with Piper, a system voice, or espeak-ng. The combined /overlay page plays the audio and shows the text card at the top. /overlay/tts is an optional extra page. An external TTS service over HTTP remains available, and a one-time banner offers the switch. Thank-you lines stay off until each one is selected. Cheers and Super Chats need a minimum amount. Mods can skip or clear from chat, and held lines can be removed, approved, or rejected.
- Built-in speech can read a thank-you for a follow, subscription, raid, cheer, channel-point redeem, or Super Chat. Gifted subs from the same person are read as one line. A YouTube membership is not read as a new subscriber. The subscriber's message can be read with the line.
- A Twitch shoutout clip is not played from the clip list. That list has a page address and a preview image, not a video file.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG, named `StreamCleric-0.17.0`. An Intel Mac build is not produced.

## 0.16.0

Internal groundwork for a future web dashboard, and a portal permission change.

- Each desk keeps its own engines, file notices, and alert files. The window talks to the desk through one client. Overlay pages can take a base path. The desktop path is empty, so existing OBS browser sources stay as they are.
- In the bot portal, the channel owner can change hooks, export or import, and log the bot account in or out. A moderator can edit commands, timers, quotes, and filters, and can view the bot. The desktop admin token is unchanged. A moderator who used those owner routes before is now refused. A portal login survives a restart for 12 hours.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG. An Intel Mac build is not produced.

## 0.15.1

Import, and one overlay address for chat and alerts.

- Settings → App has one Import. Paste a Nightbot, StreamElements, Firebot, or Stream Cleric export, preview it, then confirm. Nothing is written until you confirm. Commands, timers, and redeem files you already saved stay as they are.
- Twitch channel point rewards can be read with the login on this desk. Each one is saved as a redeem with no sound or video. Twitch does not include those files, and this does not create actions.
- A StreamElements JWT or a Nightbot token is used for that one read and is not saved. The headless import route works the same way. Startup no longer reads a Firebot folder.
- `/overlay` shows chat and alerts in one OBS browser source. `/overlay/chat` and `/overlay/alerts` stay as they are. `?layer=chat` or `?layer=alerts` shows one layer. Alert sound stays in the page, so Control audio via OBS still works.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG. An Intel Mac build is not produced.

## 0.15.0

Actions, and a few desk fixes since 0.14.5. Actions stay off until you turn them on.

- Settings → Alerts has **Enable actions**. It is off on a new install and on an existing one. Turning it on shows an **Actions** tab. Turning it off stops actions and hides the tab. Hiding the tab from Settings → Tabs does not stop them.
- An action runs on an event you pick: follow, subscription, gifted sub, cheer, raid, channel points, YouTube Super Chat and memberships, a chat command, or a tip. Each action can post in chat through the bot, play a sound or a picture or a video on the alert overlay, or call an address you choose.
- Alert clips use the same controls as channel-point alerts: file, volume, length, and, for video, position and size. Sounds play on the overlay, not through the message chime.
- Test plays the current draft on the overlay under the name Test. A chat post happens only if **Allow test** is on. A webhook test sends a real request and does not post the answer in chat.
- Too many actions in one minute turns the feature off and says so under Settings → Alerts. **Turn actions off** stops them immediately.
- The next Twitch login asks for permission to read cheers. A login you already saved keeps working. Cheers keep arriving in chat either way. EventSub cheers are used for actions only after that permission is granted.
- Ko-fi and Fourthwall can notify the relay you already run. Their tokens stay on the relay, not in this window. With actions on, and the relay address and secret set under Platforms, a verified payment becomes a tip action. The same payment is ignored for 48 hours. StreamElements and Streamlabs are not available.
- YouTube's live pill shows people watching now, when you are signed in, instead of the lifetime view count.
- Settings → App can be Dark, Light, or Match system. Dark stays the default.

## 0.14.5

First public release.

- Desktop app for Twitch, YouTube, and Kick: chat, moderation, a chat bot, channel-point alerts, OBS overlays, and a headless bot you can host yourself.
- Linux x64 AppImage, unsigned Windows x64 NSIS installer, and unsigned macOS Apple Silicon (arm64) DMG. An Intel Mac build is not produced. Checksums are in `SHA256SUMS.txt`.
- macOS has the standard application menu (About, Edit, and Window), including Quit (Command+Q) and copy/paste. Linux and Windows have no application menu.
- The Windows taskbar uses the desktop app id.
- The macOS icon includes the 1024 pixel image. The window uses the system font on macOS and Windows, then Noto Sans, Liberation Sans, and DejaVu Sans.
- The message chime can play through a chosen output device. The packaged window allows a blob audio element so the chime's media-element fallback can play.
