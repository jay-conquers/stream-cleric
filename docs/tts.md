# Speech

The Speech page, under On stream, has two modes.

**Built-in** speaks with a Piper program and a `.onnx` voice on this computer. A successful Piper run is what plays. espeak is used only when Piper is not selected or did not write audio. The app log records `speech line` with `engine` `piper` or `fallback` for each line that played. **External service** uses an external TTS service over HTTP.

## One overlay

Add one OBS browser source: `http://127.0.0.1:4777/overlay`. That page plays chat, alerts, speech audio, and the speech text card. OBS keeps that source's fader. Do not add a second browser source for speech, redeem alerts, or sound timers. Set Chat beep, Alerts, Speech, and Sound timers on the Overlay mixer.

`/overlay/chat` and `/overlay/alerts` still work if a source already uses them. `/overlay/tts` is an optional extra page. It is not required.

### Layout editor

The Overlay page can turn on a layout editor for that same URL. **Move things around** writes `overlay-layout.json` only after you confirm. Cancel writes nothing. The speech card becomes a widget on the canvas, next to chat and alerts. Refresh the OBS source once. It stays on `http://127.0.0.1:4777/overlay` with no preset query. Delete `overlay-layout.json` to go back to the old page.

Moving the speech widget writes the card's x percent, y percent, and width. Those are the same fields the Speech widget saves. Card art, the font, colors, the badge, and the progress bar are on that widget, under Overlay → Layout. Speech volume is the Speech slider on Overlay → Audio. Changing them still updates an open `/overlay` source.

Set the browser source to the layout's width and height. A new layout is 1920×1080. Transparency stays on, and custom CSS stays empty. **Resolution** on the editor toolbar changes the open layout. It includes 3840×2160 and 854×480, portrait sizes, and a custom width and height from 360 to 3840. Choose scale widgets or keep pixel positions. Alerts fill the new canvas. A shared widget, including the speech card, moves only on the layout you have open. Set the OBS browser source to that width and height. The page without the layout editor stays 1920×1080.

`?layout=main` pins a second source to the Main layout. That source does not follow OBS scene changes. It stays quiet while the unpinned `/overlay` source is open, because the unpinned source owns speech, alerts, and sound timers. The editor preview never owns that sound. A duplicated layout's id is in `overlay-layout.json`. Put that id after `?layout=`.

From the Overlay page you can connect OBS and map a program scene to a layout. The switch can cut or fade. Studio mode follows the program scene, not the preview. If OBS disconnects, the overlay stays on the last layout. The password is stored in `obs-websocket.json`, not in the layout file.

**Preview test** can send a speech line. **Also show on the stream** stays off, so only the editor preview sees it. **Play sounds in the preview** stays off.

A widget package is not how speech works. Speech stays the built-in card. Packages, and the note for someone porting a StreamElements widget, are in [docs/widgets.md](docs/widgets.md). That note is not a converter. The app does not import a StreamElements overlay.

Live OBS testing is still pending. This page matches the app. It has not been checked against a live OBS window.

### Speech volume

**Speech** on Overlay → Audio is the built-in speech level on `/overlay`. It is the only speech volume slider. Gain is added on top of that slider, then the page clamps the level. Leave the output device empty and speech plays only through the overlay. If an output device is selected, that device also plays the line at full level. The overlay slider does not change the device.

Redeem sounds, redeem videos that have audio, and action sounds share the **Alerts** slider on the Overlay mixer. 100% keeps each reward or action at its own level. Sound timers have their own slider on that mixer and on the Sound timers page. The message sound stays in the app and is not on the overlay. Shoutout clips have their own slider. Level clip loudness starts on and brings clean video to one loudness before that slider. If leveling cannot run, the clip plays at the slider. The official Twitch player cannot use either.

### Text card

The same card is used for `!tts` and for thank-you lines that are read aloud. It is drawn on the one `/overlay` source. Chat chime audio stays in the app.

With no image, a neutral dark plate holds the line. The plate also shows through a transparent image. Fill, border, border width, and padding are on the Speech widget, under Overlay → Layout. Fill opacity starts at 100%, so the plate stays solid. A lower value lets the stream show through the fill. The border and the words stay solid. Corner radius starts at 8. Set it to 0 for a sharp corner. Shrink to the line is off, so the card stays at its full width, up to the plate max width. Turn it on and a short line hugs the words, still stopping at that width. Upload an empty frame if you want your own art. Don't paint the name, the platform badge, or the progress bar into the image. The app draws those.

Show the card is on by default. Turning it off hides the card and still plays the audio. The name can sit above the message, in front of it as "Name: message", or be left off. Name color and name size start from the body color and size. The name stays on one line and ends in an ellipsis. The message wraps. Line spacing starts at 1.25. On an image, text width is the text-width control. On the plate, max width starts at 560 pixels.

Outer outline and inner line are off. Shadow starts as the soft blur. Hard is a flat offset, 4 pixels down and to the right, in black, until you change the offset or the color. None removes the shadow.

The platform badge is on by default and sits to the left of the name. The labels are TW, YT, Kick, and TEST. Each platform has its own color: Twitch purple, YouTube red, Kick green, and a neutral gray for TEST. Badge text starts at 12px in near-black. The progress bar is on by default. It follows this line's audio from left to right, starts over for the next line, and hides with the card when the line ends. Fill, track, and thickness are on the Speech widget, under Overlay → Layout. The card fades and slides for about a quarter of a second when it appears and when it hides. That motion is on by default. Animation starts on Smooth, which eases that move. Stepped jumps the same fade and slide in four steps. Turning fade and slide off stops both.

The 16:9 preview shows a sample TEST badge and a half-full bar so those can be placed on the art. The preview shows size, color, and placement. The stream uses the font you picked.

Remove image clears the art. Reset card clears the art and puts the card back to the neutral defaults, including the plate, badge, bar, and motion. The card uses the same font picker as a label: **System font**, or a `.ttf`, `.otf`, `.woff`, or `.woff2` you uploaded. **Smooth edges** starts on. Text size, color, align, where the card sits, and where the words sit on the image are on the Speech widget, under Overlay → Layout. **Save voice** writes the fields you changed. An empty Piper program, voice file, speaker, or font that you did not clear is left as it was. Changing a card control updates `/overlay` while it is open.

## An existing Piper voice

Set the Piper program path and the `.onnx` file. The speaker list is the names in that file's `speaker_id_map`. These values are sent to Piper as its own flags:

- `length_scale` (default 1.15)
- `noise_scale` (default 0.3)
- `noise_w` (default 0.3)
- `sentence_silence` (default 0.3)

The first time built-in speech is turned on, the app downloads the official Piper 2023.11.14-2 archive for this computer into the app data folder, checks its sha256, and unpacks it. Voices come from the rhasspy/piper-voices list. Search, filter by language or quality, preview, and delete them there. Use a voice file is for a `.onnx` you already have. Slider values already saved stay until Reset to voice defaults.

Piper loads an `.onnx` voice once when that process starts, then reads more lines without loading it again. Stream Cleric keeps up to three of those processes warm. A different speaker in the same file, such as one Ask persona then another, is another line to the process that is already loaded. A different voice file uses another warm process, up to that cap of three. A voice that has not been spoken for 10 minutes is stopped. A medium voice file is often 60–80 MB. The running process is commonly about 150–400 MB once the model and espeak data are loaded, so three warm voices are about 0.5–1.2 GB. The first line for a cold model waits for that load. Piper reports the load time itself; a medium voice is often under a couple of seconds, and a larger voice takes longer. After that, switching speakers does not load the model again. The wait is the synthesis of the line. Changing the speed or noise sliders starts that model over, because those values are fixed when the process starts. espeak and the system voice do not use this cache. External HTTP speech is one remote voice and does not switch Piper speakers.

New installs use built-in speech. If an external service was already chosen, the Speech page offers a one-time switch.

## Character voices (experimental)

Character voices are off until you set them up on the Speech page, under More voice. Nothing changes for a setup that never turns them on. External speech hides the section. The hosted bot does not run them.

The download is the voice engine. A CPU install is a few hundred megabytes. An NVIDIA or AMD install can be about 1 GB or more. Stream Cleric does not download character voices. It also does not download the two generic base model files, a HuBERT folder and `rmvpe.pt`. Their license is still unclear. The checksums match the files from the upstream Hugging Face repo `lj1995/VoiceConversionWebUI` at the pinned commit. The app does not fetch them. After the engine is installed, choose **I already have them** and point at a folder that already contains those files. The app checks the checksums and copies them.

Put a `.pth` file, and an optional `.index` with the same name, in the voices folder. A `.zip` of those files is unpacked once. The default folder sits beside Sounds: `~/Streaming/StreamCleric-Assets/Character Voices` on Linux, and `StreamCleric-Assets/Character Voices` inside Music on Windows and macOS (Documents if Music is missing). You can pick another folder in settings. Add character voice copies a file in. If that name is already in the folder, the app asks before it replaces the file. There is no search and no list of voices to browse.

The dropdown stays disabled, with "Set up character voices to use this", until the engine is installed and the base model files are in place. Then it lists None (plain voice) and each file name. The pitch slider runs from −12 to +12. Hear it speaks the dropdown and the slider without saving. Save voice writes them.

One muted line sits by that dropdown. A graphics-card engine says it uses the graphics card while converting. A CPU engine says it uses a lot of CPU. That line is not a dialog.

Character voices are converted on your computer from files you add. You are responsible for having the right to use every voice you load. Stream Cleric does not provide, search for, or download character voices.

If a character voice cannot be made, the line plays in the plain voice and the page says why. An out-of-memory conversion tries the CPU once. The page notes that, and the app log records the out-of-memory result once rather than on every later line.

Ask can give each character the Speech page voice, the plain voice, or one file from the same folder. An old ask file keeps following the Speech page.

The engines you can install, and what has actually been run, are listed in [character-voices-release.md](character-voices-release.md). A real install on a graphics card has not been run in CI.

Follows, subscriptions, gifted subs, raids, cheers, and Super Chats are spoken from the Alerts page, together with the on-screen alert. See [alerts.md](alerts.md). A YouTube membership is not a new subscriber. The live chat feed does not include a free new-subscriber event. A channel-point reward can be set to Read with TTS so the viewer's text input is spoken. The same step is available on an action.

## Thank-you lines

Stream start, stream end, and channel-point lines stay on the Speech page. Each is off until selected. Follows, subscriptions, gifted subs, raids, cheers, and Super Chats moved to Alerts. Lines that were already turned on were copied there, including the minimum, the gift window, and the raid delay.

## Shoutout clips

On Twitch, `!so` and `!shoutout` still post the chat shoutout. They also play a clip from that channel on `/overlay`. The clip waits if speech or an alert is already playing. An incoming raid does the same after the raid alert and its spoken thank-you. If that speech fails, is turned off, or never finishes, the clip still plays. The clip list comes from Helix when the signed-in account can call it. The video file comes from Twitch's website player data, requested at the moment of playback. The overlay asks this app for that file and does not see the signed address. If that file cannot be played, or the setting is Official Twitch player, the page uses Twitch's clip embed instead. Kick and YouTube do not play these clips.

Clean video starts at once. Each clip is measured once, to about -16 LUFS, and that one gain is used for the whole clip. A later play of the same clip reuses the measurement. A limiter only catches peaks. Level clip loudness can be turned off under Bot → Shoutouts or under the slider. The embed player is unchanged.

The clip stays 640 pixels wide, centered, near the top, until a spot is chosen. The Shoutout widget on Overlay → Layout has Default spot, Large centered, Corner, and Full screen, and X, Y, Width, and Height. With the layout editor on, those controls move that widget. Drag it on the canvas to place it for one OBS scene. Other layouts keep their own spot. Bot → Shoutouts keeps the player, the clip choice, and loudness leveling.
