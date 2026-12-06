# App auto-updater

**Status: accepted.** The owner accepted every decision in [Decisions (Dec 6, 2026)](#decisions-dec-6-2026) on 6 December 2026.

**Phase 1 is in the app.** `src/shared/app-update.ts` and `src/main/app-updater.ts` parse a local `latest.yml` or `latest-linux.yml`, compare `MAJOR.MINOR.PATCH`, and refuse a bad SHA-512, a different size, another feed, or an `https` to `http` redirect. An unpackaged app does not read the fixture. macOS does not construct `electron-updater`. Download and restart wait for a click and refuse while Twitch, YouTube, Kick, or a connected OBS output is live. Quit does not install. A Linux replace keeps `StreamCleric.AppImage.previous`. The new copy is written before the older previous file is deleted, so a failed copy leaves the current file and the existing previous file in place. `electron-updater` 6.8.12 is the dependency that matches electron-builder 26. That version spells manual install as `autoInstallOnAppQuit = false`. `autoInstallEvent` is the electron-updater 7 name for the same decision. Phase 1 did not check GitHub and did not show a control.

**Phase 2 is the tag workflow.** `.github/workflows/release.yml` runs on a tag `vMAJOR.MINOR.PATCH`. It builds the AppImage, the NSIS installer, and the DMG. Each of those builds passes `--publish never` and passes the GitHub provider for `jay-conquers` / `stream-cleric` only on that command, so electron-builder writes `latest.yml` and `latest-linux.yml` and does not upload them. `electron-builder.yml` keeps `publish: null`. The DMG sets `writeUpdateInfo: false`, so an unsigned macOS build does not write `latest-mac.yml`. `scripts/prepare-release.mjs` writes `SHA256SUMS.txt` (digest, two spaces, file name) and refuses the release when a SHA-256 line, a SHA-512, or a size does not match the installer. The publish job is the only job with `contents: write`. Its `GH_TOKEN` is the Actions token, and that token is not in the app. A prerelease tag skips the build and the publish. The workflow does not push Docker images. Pull requests stay on `.github/workflows/appimage.yml` with `--publish never`.

**Phase 3 is in the app.** Settings → Updates can check GitHub Releases, then Download and Restart and update after a click, and only while Twitch, YouTube, Kick, and a connected OBS stream or recording are not live. The check does not download. A stream or recording that starts during a download cancels it. Quit does not install. macOS shows the DMG link. A missing `APPIMAGE` explains extract-and-run and does not replace a file. The details are in [What already ships](#what-already-ships). The OBS output read named in phase 4 is included here, because that output counts as live.

**Phase 4 is in the app.** Whenever the OBS socket is down, Settings says OBS was not checked, including while Twitch, YouTube, or Kick is live. Those platforms still block Check, Download, and Restart. A connected stream or recording still blocks those three and cancels a download in progress. `GetStreamStatus` treats `outputReconnecting` as streaming, and `OBS_WEBSOCKET_OUTPUT_RECONNECTED` stays live. An event or reply with no output fields does not clear a known stream or recording. The client still does not send `SetCurrentProgramScene`.

**Phase 5 is in the app.** Linux still keeps one `StreamCleric.AppImage.previous`. The new copy is written before the older previous file is deleted, and Restart is refused when that copy cannot be written. A second update leaves the running file and that one previous file. Windows names the previous release and opens `https://github.com/jay-conquers/stream-cleric/releases/tag/vMAJOR.MINOR.PATCH` for that version. The app does not download that exe and does not downgrade.

**Phase 6 is not armed.** Cantrip Labs LLC does not hold the certificates, so this repository does not sign. `scripts/signing-plan.mjs` refuses a Windows publisher name, `verifyUpdateCodeSignature: true`, a macOS zip, `latest-mac.yml`, and `updateManifest: false`. electron-builder stays on 26, so there is no Ed25519 manifest key. macOS stays a manual DMG. The Mac restart path stays off until a signed zip has shipped. The widget catalog key is not an app key.

Read on 6 December 2026 against Stream Cleric 0.18.0, on main `4190724`. The comparison pages in [Sources](#sources) were read the same day. Where two of those pages disagree, both are named and the disagreement is left in place.

The app stays **AGPL-3.0-only**. An update is a new build of this same app. It is not a widget, a layout, or a license check.

Defaults stay generic. No channel name, portrait, or other personal art is part of an update dialog. The company that would later hold the Apple Developer and Windows certificates is Cantrip Labs LLC. Those certificates do not exist yet. The LLC is not formed yet. This design does not invent a certificate subject and does not put one in the app.

The widget store design, decision 10, says the app updater is a separate design, the widget index is not an update feed, and a widget signature is not the app's Authenticode or Developer ID signature. This document is that separate design. It updates only the desktop app.

## Goal

A streamer running the Linux AppImage or the Windows NSIS installer can see that a newer public release exists, download it after asking, and restart into it when they are not live. The download is checked before it replaces anything. Quit does not install an update by itself. macOS keeps the manual DMG download until the app is signed. The headless bot in Docker is not updated by this path.

The feed is the GitHub Releases page this project already publishes. The widget catalog, when it exists, is a different host and a different check.

## What already ships

Public releases are on `jay-conquers/stream-cleric`. The README names the current files for 0.18.0: `StreamCleric-0.18.0.AppImage`, `StreamCleric-0.18.0-win-x64.exe`, `StreamCleric-0.18.0-mac-arm64.dmg`, and `SHA256SUMS.txt`. The checksum file is `sha256sum` form: digest, two spaces, file name. Windows and macOS builds are unsigned. The README tells the streamer how to get past SmartScreen and Gatekeeper.

`electron-builder.yml` sets `publish: null`. Windows sets `signExecutable: false`, `verifyUpdateCodeSignature: false`, and `forceCodeSigning: false`. macOS is arm64 only, with `identity: null`, `notarize: false`, and `gatekeeperAssess: false`. The mac target is a DMG, and `dmg.writeUpdateInfo` is false, so that target does not write `latest-mac.yml`. There is no zip target. Linux is an x64 AppImage. There is no `nsis` block, so the NSIS defaults in electron-builder 26.18.0 apply: `oneClick` defaults to true and `perMachine` defaults to false. That is a per-user install.

`scripts/build-appimage.sh` runs electron-builder with `--publish never`. `.github/workflows/appimage.yml` builds the AppImage, the NSIS installer, and the DMG on pull requests and on pushes to main, and uploads them as Actions artifacts. It does not create a GitHub Release and it does not write `latest.yml`. `permissions.contents` on those jobs is `read`, except the artifact upload permission. Phase 1 added `electron-updater` 6.8.12 and `src/main/app-updater.ts`. Phase 2 adds `.github/workflows/release.yml`, which is the only workflow that creates a GitHub Release. A tag that is not `v` plus the `package.json` version is not published. Phase 3 calls `checkForUpdates` from `src/main/app-updater.ts` only. Nothing in `src/` calls Electron's `autoUpdater`.

**Phase 3 is the Settings control.** A packaged AppImage or NSIS install checks GitHub Releases once when the window is ready, and only when the startup switch is on and Twitch, YouTube, Kick, and a connected OBS stream or recording are not live. That check does not download and does not restart. Settings → Updates has Check for updates, Download, and Restart and update. Download and Restart wait for a click. A stream that starts during a download cancels it and leaves the installed app unchanged. Quit does not install. The startup switch is `updateCheck` in `settings.json`, written by the app. A missing value stays on. It is not a feed URL, and the Settings form's Save button does not write it. macOS shows the version and a link to `https://github.com/jay-conquers/stream-cleric/releases/latest`. A missing `APPIMAGE`, including extract-and-run and `electron .`, explains that and shows the same link. Neither path constructs `electron-updater`. Linux restart uses the phase 1 replace, which keeps one `StreamCleric.AppImage.previous`, then starts the `APPIMAGE` path. It does not call `AppImageUpdater.doInstall`. Windows restart calls `quitAndInstall` only after the SHA-512 and size match. A connected OBS socket is read with `GetStreamStatus` and `GetRecordStatus`. Streaming or recording blocks the startup check, Download, and Restart, and cancels a download already in progress. When the socket is down, the dialog says OBS was not checked. This change does not cut a tag and does not publish a release.

**Phase 4 is the OBS dialog.** The unchecked line stays on screen while Twitch, YouTube, or Kick is live, and those platforms still block the buttons. A reconnecting stream counts as streaming. A status reply or event with no output fields does not clear a known stream or recording. The client still does not change the program scene. This change does not cut a tag and does not publish a release.

**Phase 5 is the previous copy.** Linux keeps one `StreamCleric.AppImage.previous` beside the running file. The new copy is written before the older previous file is deleted. Restart is refused when that copy cannot be written. Windows names the previous release and opens that GitHub release page. The app does not download the previous exe. This change does not cut a tag and does not publish a release.

**Phase 6 is the signing gate.** The tag workflow refuses a publisher name, a macOS zip, and an Ed25519 opt-out. Windows stays unsigned. macOS stays a manual DMG. A signed Mac restart is not enabled. electron-builder stays on 26. This change does not cut a tag and does not publish a release.

`scripts/install-local.sh` copies the AppImage to `~/Applications/StreamCleric.AppImage` and writes a desktop file whose `Exec` line points at that path. The running AppImage is that file, not a versioned name.

The desktop app already knows whether a platform is live. Twitch is `stream.live` on the runtime status. YouTube is `status.youtube.state === "live"`. Kick is the `live` boolean the desk already keeps. The update check does not call `kickStream()`. The OBS client follows the program scene and, while the socket is connected, reads `GetStreamStatus` and `GetRecordStatus`. It still does not send `SetCurrentProgramScene`. When the socket is down, the update dialog says OBS was not checked, including while a platform is live. A reconnecting stream still counts as streaming. An empty status reply does not mark the output idle.

The headless bot is `packages/bot/Dockerfile`. The image runs `bot.cjs`. It is not Electron. The workflow builds that image as a CI check and does not push it. `deploy/fly/README.md` says a bad bot deploy is rolled back by deploying the previous image. The volume is not replaced.

## Why macOS waits, and why this is not Electron's built-in updater

Electron's `autoUpdater`, read 6 December 2026 from the Electron docs on main, supports macOS and Windows. It says Linux is not supported. On macOS the module is Squirrel.Mac. The same page says the application must be signed for automatic updates on macOS, and that this is a requirement of Squirrel.Mac. The Electron code-signing tutorial says the same thing in the list of macOS APIs that require code signing: Squirrel.Mac requires the app to be signed for automatic updates to work at all.

electron-builder's key-rotation page, read the same day, says what that check is. electron-updater downloads a zip and hands it to Squirrel.Mac, which verifies that the update's code signature matches the running app, and that the update is signed by the same Apple Team ID. There is no publisher list to widen. An unsigned build has no Team ID, so there is nothing to match. An ad-hoc signature is valid only on the machine that applied it, which is the fact the OBS plugin-template codesigning page states for native binaries and which applies here for the same Apple rule: an ad-hoc signature made on the build machine does not validate on the streamer's Mac. Notarization stamps a Developer ID signature. It does not give an unsigned app a Team ID.

electron-builder's Auto Update page, read the same day, says "Code signing is required on macOS" and "macOS application must be signed in order for auto updating to work." The same page then lists the auto-updatable macOS target as "DMG" and, in the next note, says a `zip` target is required for Squirrel.Mac, because otherwise `latest-mac.yml` cannot be created. Those two sentences disagree about the file the updater consumes. This design follows the note: the first-install download stays the DMG the README already links, and a later signed updater publishes a zip. This repo's mac target is the DMG only, so it does not produce that zip today.

`electron-updater` is a different package from Electron's `autoUpdater`. The Auto Update page lists the differences: Linux is supported, Windows signature checks are supported, and the metadata files are produced by the build. `update-electron-app` wraps Electron's built-in updater and the public update service. That path has no Linux updater. Stream Cleric's first updater is the AppImage, so the client is `electron-updater`, not `update-electron-app` and not `electron.autoUpdater`.

Windows can move first while unsigned because the NSIS updater runs an installer, and `verifyUpdateCodeSignature` is already false. The file still has to match the SHA-512 in `latest.yml`. SmartScreen can still warn. The README steps stay until a certificate exists. macOS has no equivalent switch. Squirrel.Mac does not install an unsigned zip.

This repo depends on electron-builder 26.18.0. The Auto Update page also says a publishing build fails unless an Ed25519 key signs `latest*.yml`, and that `updateManifest: false` is the only opt-out. The v27 migration page, read the same day, says that requirement is new in v27. v27 was still publishing alpha notes on the changelog page read the same day (the note cited is 27.0.0-alpha.10). This design does not treat the v27 rule as the rule for 26.18.0. The first phases stay on 26. The manifest key is a later phase, after 27 is a stable release this repo has actually upgraded to. Shipping that key and then setting `updateManifest: false` is how installs get stuck: the migration page says an install that carries the public key rejects an unsigned manifest with `ERR_UPDATER_MANIFEST_NOT_SIGNED`.

## Update source

The feed is the `electron-updater` GitHub provider for owner `jay-conquers` and repo `stream-cleric`, over HTTPS. Those two names are constants. A fork changes them in the AGPL source. The shipped app does not read a feed URL from a config file the streamer can edit, so a local edit cannot point the updater at another host. The provider loads `latest.yml` or `latest-linux.yml` from that repository's releases. GitHub may redirect the installer download. The Auto Update page says a redirect from `https` to `http`, other than loopback, is rejected with `ERR_UPDATER_INSECURE_FEED`. This design does not allow an insecure feed. It does not name a second allowlist of download hosts, because the redirect target is GitHub's and can change. The pin is the repository, the provider, and HTTPS.

`streamcleric.com` is not the feed. The widget store design keeps the catalog and the app updater apart. A later release can switch the constant to a generic HTTPS directory on `streamcleric.com` that serves the same `latest*.yml` files and the same installers. That switch is a new build of the app, not a silent retarget. Until that release, the updater does not contact `streamcleric.com` or `streamcleric.app`.

The human checksum file stays. `SHA256SUMS.txt` is what the README tells a person to check. `electron-updater` does not read it. The updater reads `latest.yml` on Windows and `latest-linux.yml` on Linux. Those files carry a SHA-512 and a size for each installer. The Auto Update page says a file with no `sha512` (or the legacy `sha2`) is not downloaded (`ERR_UPDATER_NO_CHECKSUM`), and a download that exceeds the declared size stops (`ERR_UPDATER_DOWNLOAD_SIZE_EXCEEDED`). Before the installer runs, the updater hashes the file again and compares it with the SHA-512 it already accepted. A mismatch removes the download and leaves the installed app where it is.

That is the integrity check while the executables are unsigned:

- The feed is HTTPS, pinned to the GitHub provider for this repository. An `https` to `http` redirect is refused.
- The manifest names a SHA-512 and a size. Both have to match the bytes on disk.
- `SHA256SUMS.txt` remains on the release for a person who wants to check a download by hand. The app does not prefer it over the SHA-512. Publishing both means a release script checks that the SHA-256 of each installer matches `SHA256SUMS.txt` and that the SHA-512 in the yml is the hash of that same file. A release where those disagree is not published.
- This does not stop someone who can replace a GitHub release from replacing the installer and the manifest together. OS code signing is what closes that, later. The manifest Ed25519 key, when v27 is adopted, closes it for the yml before the OS certificates exist. It is not a substitute for Authenticode or Developer ID. It is a different key from the widget catalog key in the store design.

`latest-mac.yml` is not published until the signed zip exists. An unsigned Mac build does not advertise an update.

## How the download becomes the running app

`autoDownload` is false. `autoInstallEvent` is `"manual"`. Finding an update does not download it. Quitting the app does not install it. The streamer presses Download, and later presses Restart and update. Those are the only starts.

The default in current `electron-updater` is the opposite: `autoDownload` defaults to true, and `autoInstallEvent` defaults to `"onQuit"`. The Auto Update page also says `"onNextLaunch"` is planned to become the default in v28, because Windows can kill a detached NSIS installer during logoff and leave the app uninstalled (electron-builder issue 7807). This design does not wait for that default. Manual install means a quit during a stream does not spawn an installer, and a shutdown does not either.

**Linux AppImage.** The AppImage runtime sets `APPIMAGE` to the absolute path of the file, symlinks resolved. The AppImage documentation (type 2 runtime) says that variable is the one to use when the program needs to touch the AppImage file itself. `AppImageUpdater` in electron-updater, as read on main the same day, returns inactive when `APPIMAGE` is unset, and install throws `ERR_UPDATER_OLD_FILE_NOT_FOUND` in that case. `APPIMAGE_EXTRACT_AND_RUN=1`, which the README already documents for a machine without FUSE 2, does not set that variable. The updater then says the app cannot replace itself and points at the release download. A dev run is the same. Dev does not register a fake `APPIMAGE`.

When `APPIMAGE` is set, the updater downloads to its pending cache, checks the SHA-512, and on Restart replaces that file and starts it. `install-local.sh` points the desktop file at `~/Applications/StreamCleric.AppImage`. Replacing that file leaves the desktop file valid, because the path does not change and the name is not versioned. A streamer who runs a versioned AppImage from `~/Downloads` updates that path instead. The desktop file is not rewritten. The website and the README keep saying the supported Linux install is the `~/Applications` copy.

Differential download uses the blockmap electron-builder embeds in the AppImage. The AppImage docs say no separate blockmap file has to be published. If the differential download fails, the updater downloads the whole file. A correct update does not depend on the differential path.

AppImageUpdate, the separate zsync tool, is not a second updater. One client covers Linux and Windows.

**Windows NSIS.** The updater downloads the exe named in `latest.yml`, checks SHA-512 and size, and on Restart runs that installer for the per-user install. `perMachine` stays false so the update does not ask for administrator rights. `verifyUpdateCodeSignature` stays false until a certificate exists. An unsigned installer can still trip SmartScreen. The dialog says so, in the same words the README already uses, and the streamer can still choose Restart. A signature check is not pretended.

The Windows publisherName page, read the same day, says a `publisherName` still applies when `verifyUpdateCodeSignature` is false, and that a missing publisher name can fail the update. That page describes the current docs, which also describe v27 behavior this repo is not on. The first Windows phase keeps the flag false and sets no publisher name. The signing phase, after the LLC exists, sets the publisher name to the Cantrip Labs LLC certificate subject and turns verification on. A phase that upgrades electron-builder re-reads that page before it ships, and does not assume the 26.18.0 behavior matches the sentence.

**macOS, until it is signed.** The updater does not call Squirrel.Mac. Settings shows the version and a link to the DMG on the GitHub release. There is no Restart button. Gatekeeper is unchanged.

**macOS, after it is signed.** A later phase adds a zip target next to the DMG, notarizes, and publishes `latest-mac.yml`. electron-updater then downloads the zip and hands it to Squirrel.Mac. The DMG remains the first-install file. The zip is the update. The Team ID of the update has to match the running app. The widget catalog's Ed25519 key does not sign the app.

## When an update is allowed to restart the app

A check is a fetch of the manifest. A download writes only the updater's pending cache. An install quits the app, which drops the overlay browser source until the new process binds the port again. That install waits.

The Restart button is disabled while any of these is true:

- Twitch reports `stream.live`.
- YouTube reports `state === "live"`.
- Kick reports `live`.
- OBS is connected and `GetStreamStatus` or `GetRecordStatus` says the output is active. Those are obs-websocket v5 requests. The client sends them while the socket is up, and it listens for `StreamStateChanged` and `RecordStateChanged`. It still never sends `SetCurrentProgramScene`.

If OBS is not connected, the dialog says OBS was not checked. The platform flags still block the button. A streamer who is live only inside OBS, with no platform connected in the app, can still press Restart. The dialog says that, so it is a conscious click. It does not become an automatic restart.

Download is refused in those same cases. A manifest check may run only when none of them is true. A stream that goes live while a download is in progress cancels the download and deletes the partial file. The installed app is unchanged.

Nothing installs on quit, on a timer, or because the stream ended. The streamer presses the button. Closing the window during a stream leaves the installed version in place.

The check itself is off while a stream is live, so the app does not sit on the update network during a broadcast. The next launch, or the Check for updates button after the stream ends, is the next check.

## Channels

The channel is `latest`. A prerelease GitHub release is not offered. There is no beta switch in the first version. A later switch would read `latest-linux-beta.yml` and `latest-beta.yml` only after the streamer turns it on, and the default would stay stable. That switch is not in the phases below.

Version comparison is semver, the same shape the app already uses for package `minApp`. A manifest version older than the running app is not an update. Downgrade stays off.

## Privacy

With the updater idle, it sends nothing.

A check sends:

- HTTPS GET of the GitHub release metadata for `jay-conquers/stream-cleric`, and then of `latest.yml` or `latest-linux.yml`.
- The user agent `electron-updater` already sends, plus the app name and version.

A download sends HTTPS GET of that one installer, from the GitHub release asset host.

Those requests do not carry the channel name, chat, OAuth tokens, the layout, the widget store, the OBS password, or a list of installed packages. There is no account and no `Authorization` header. The repository is public, so the app holds no `GH_TOKEN`. The token that uploads a release stays in GitHub Actions.

The headless bot does not make these requests. The Docker image does not contain `electron-updater`.

## Rollback

`electron-updater` does not keep the previous app as a one-click downgrade. `allowDowngrade` stays false.

On Linux, a successful update leaves exactly two AppImage files in the directory `APPIMAGE` points at: the new file at that path, and one previous file named `StreamCleric.AppImage.previous`. The previous file is the version that was running before this update. The updater deletes any existing `StreamCleric.AppImage.previous` first, then copies the current file to that name, then replaces the current file. The older previous file is gone. A third AppImage is not kept, so old versions do not pile up. The first update has no previous file to delete. If the copy cannot be written, Restart is refused and the current file and any existing previous file stay as they are. The streamer can run the previous file by hand. The desktop file is not switched back automatically.

On Windows, the NSIS install replaces the per-user install. Rollback is running the previous release's exe from the GitHub release. The dialog names that version and opens the release page. The app does not download it by itself.

A bad SHA-512 never reaches install. A failed installer start leaves the previous install in place and reports the error. The 7807 failure mode, an installer killed mid-write, is why install is manual and never tied to shutdown. It is not eliminated for a Restart the streamer confirms and then the machine loses power. The previous AppImage file is the Linux recovery. Windows recovery is the older GitHub exe.

GitHub keeps the old releases. Deleting a release is a human action on the repository, not an action the app takes.

The bot's rollback stays the one `deploy/fly/README.md` already describes: deploy the previous image. The desktop updater does not pull, stop, or tag that image.

## What changes once code signing exists

This waits until Cantrip Labs LLC exists and holds the certificates. It is not one of the first phases.

- Windows: sign the NSIS exe with Azure Artifact Signing, enrolled as Cantrip Labs LLC once the LLC exists. Set `verifyUpdateCodeSignature` to true. Set `publisherName` to that certificate's subject. `SHA256SUMS.txt` and the SHA-512 still have to match. Signing does not make SmartScreen silent on the first signed builds. The README changes in that same release, and it still mentions SmartScreen until reputation exists.
- macOS: Developer ID for the app and the installer, notarization, a zip target beside the DMG, and `latest-mac.yml`. Squirrel.Mac then checks the Team ID. Gatekeeper's unsigned steps come out of the README in that same release.
- The update-manifest Ed25519 key, once electron-builder 27 is the version this repo builds with, signs `latest*.yml`. The private key is not the OS certificate and not the widget catalog key. The public key is in the app. After that key has shipped, the release workflow does not set `updateManifest: false`.
- A revoked widget still does not mark the app unsigned, and an app signature does not make a widget signed. Decision 10 of the store design stays in force.

Microsoft's code-signing options page, read 6 December 2026, recommends Azure Artifact Signing (formerly Trusted Signing) for apps distributed outside the Microsoft Store. The page lists the cost as about $9.99 a month. It says no hardware token is required, and that signing runs from CI, including GitHub Actions. It lists availability as organizations in the USA, Canada, the European Union, and the United Kingdom, and as individuals in the USA and Canada. The plan is to enroll as Cantrip Labs LLC after the LLC is formed, and to sign from the tag workflow. The same page says a new signed file can still show a SmartScreen warning until it has reputation, and that signing later releases with the same publisher lets that reputation carry forward. It also says an EV certificate no longer bypasses SmartScreen. That change is dated 2024 on the page. An EV certificate is not the plan.

## CI and the release workflow

Pull requests and pushes to main keep `--publish never`. They do not upload `latest.yml`. A pull request must not be able to publish a release.

A workflow on tags `v*` (the same `MAJOR.MINOR.PATCH` the app already uses, with a leading `v`) builds the AppImage, the NSIS installer, and the DMG. It writes `SHA256SUMS.txt` from those files. It writes `latest.yml` and `latest-linux.yml` with the SHA-512 and size electron-builder already puts in those files. It checks the SHA-256 lines against the files before it uploads. It uploads the installers, the checksum file, and the two yml files to that GitHub Release. It does not upload `latest-mac.yml`. The job needs `contents: write`. `GH_TOKEN` is the Actions token for that job. It is not baked into the app.

`publish` in `electron-builder.yml` becomes a GitHub provider for owner `jay-conquers` and repo `stream-cleric` only in that tag workflow. Local and pull-request builds pass `--publish never`, which they already do for the AppImage script. The Windows and macOS package scripts gain the same flag so a laptop build does not upload.

The tag workflow does not run on a prerelease tag. A prerelease is a manual GitHub release without `latest*.yml`, until a beta channel exists.

The Docker images stay a CI build check. The tag workflow does not push them unless a later decision says so. This design does not.

## Limits

- The updater replaces the desktop app only. It does not download a widget, write `registries.json`, or read the catalog.
- macOS does not auto-update until the app is signed and a zip is published.
- `autoDownload` is false. `autoInstallEvent` is `"manual"`. `allowDowngrade` is false.
- No check, download, or restart while Twitch, YouTube, Kick, or a connected OBS output is streaming or recording. A reconnecting OBS stream counts as streaming.
- When OBS is not connected, the dialog says OBS was not checked. A platform that is live still blocks the buttons.
- Quit does not install.
- The feed is the HTTPS GitHub provider for `jay-conquers/stream-cleric`. No token in the app. An `https` to `http` redirect is refused.
- Unsigned Windows updates can still show SmartScreen.
- `APPIMAGE` unset means no in-place update. Extract-and-run and `electron .` are in that set.
- Exactly one previous AppImage: the running file plus `StreamCleric.AppImage.previous`. The new previous file is written before the older previous file is deleted. Windows opens the previous release page and does not download that exe. No automatic downgrade.
- The bot container is not updated.
- No beta channel in these phases.
- No OS code signing and no notarization until Cantrip Labs LLC holds the certificates. The release check refuses a publisher name, a macOS zip, and `latest-mac.yml`.
- Dev and tests do not contact GitHub.

## Test plan for the later phases

This document adds no tests. The phases that implement it should assert at least the following, without a live OBS and without a live GitHub call:

- An unpackaged app does not construct a network request. The fixture feed is local.
- A manifest whose SHA-512 does not match the file is not installed. The previous file is unchanged.
- A second successful Linux update deletes the oldest previous AppImage. The directory then holds the running file and one previous file.
- A manifest version older than the running version is not an update.
- A feed other than the pinned GitHub provider is not used. An `https` to `http` redirect is refused.
- Twitch live, YouTube `live`, or Kick `live` disables Download and Restart. Clearing the flag enables them. Quit does not call install.
- macOS, while `identity` is null, does not call the Squirrel install path. The UI exposes the DMG link only.
- `packages/bot` and `packages/relay` do not import `electron-updater`. The renderer does not import it. The main process is the only caller.
- The architecture check stays green. Shared version comparison does not import Node.

The tag workflow is checked by reading the workflow file and, when a tag is actually cut, by looking at the release assets. A pull-request run of this design's workflow is not a published release. That is the point of `--publish never` on those runs.

## Phased build

Sizes are review load, not calendar time. Each phase is its own change. None of them is started by this document. OS code signing waits until the LLC exists. It is the last phase, and it can sit until then.

| Phase | What ships | Size |
| --- | --- | --- |
| 1 | A main-process updater module and fixture tests. Parse `latest.yml` / `latest-linux.yml`, compare versions, refuse a bad SHA-512, refuse another host. No network. No UI. Unpackaged app does not check. `electron-updater` is a dependency, unused on macOS. | Small |
| 2 | The tag workflow publishes the GitHub Release: AppImage, NSIS, DMG, `SHA256SUMS.txt`, `latest.yml`, `latest-linux.yml`. Pull requests stay `--publish never`. The app still does not check. | Medium |
| 3 | Settings shows Check for updates, Download, and Restart and update, for the AppImage and NSIS only. Download and restart wait for an explicit click and refuse while a platform is live. Quit does not install. macOS shows the DMG link. A missing `APPIMAGE` explains extract-and-run and does not replace a file. | Medium |
| 4 | When the OBS socket is connected, `GetStreamStatus` and `GetRecordStatus` also disable Download and Restart. The client still does not change the program scene. If OBS is not connected, the dialog says it was not checked. | Small |
| 5 | Linux keeps exactly one previous AppImage, `StreamCleric.AppImage.previous`, beside the running file. Each update deletes the older previous file first, then copies the current file, then replaces it. Restart is refused when that copy cannot be written. Windows links to the previous GitHub release. No automatic downgrade. | Small |
| 6 | After Cantrip Labs LLC exists: enroll in Azure Artifact Signing and sign the NSIS exe from GitHub Actions, set publisher verification, add the signed notarized macOS zip, publish `latest-mac.yml`, and only then enable the Mac restart path. If electron-builder 27 is the version in the repo by then, sign `latest*.yml` with its own Ed25519 key and do not opt out afterward. The widget catalog key is not reused. | Large, and blocked on the LLC |

Explicitly not in these phases: a widget install, a catalog fetch, a beta channel, a Docker push, an update during a live stream, and an install on quit.

When phase 3 exists, the README says the app can check GitHub Releases, that Restart waits until the stream is down, and that unsigned Windows and macOS builds still show SmartScreen and Gatekeeper. That doc edit is part of phase 3, not part of this document.

## Decisions (Dec 6, 2026)

Accepted 6 December 2026. These replace the open questions from the draft.

1. **Where do updates come from?** GitHub Releases for `jay-conquers/stream-cleric`. `streamcleric.com` can mirror the same files in a later release that changes the constant. The widget index is not the feed. The app does not contact the site until that release.

2. **Does the app check by itself?** Yes, once, when the window is ready and no platform is live. It does not download and it does not restart. Settings has Check for updates, and a switch that turns the automatic check off. The default is on. A live stream skips the check.

3. **Is there a beta channel?** No. Only `latest`. A prerelease tag does not publish `latest*.yml`. A beta switch can be a later design. The default would stay stable.

4. **Which AppImage path is the one that updates?** The file `APPIMAGE` points at. The supported install remains `~/Applications/StreamCleric.AppImage` from `install-local.sh`, so the desktop file keeps working. Extract-and-run and a dev run do not update in place. They show the release link.

5. **What is the integrity check before a certificate exists?** HTTPS, pinned to this repository, plus the SHA-512 and size in `latest*.yml`. `SHA256SUMS.txt` stays for a person checking by hand, and the release script checks that it matches the same files. Stay on electron-builder 26 for these phases. When 27 is a stable upgrade, add its Ed25519 manifest key as its own key. Do not set `updateManifest: false` after that key has shipped. That key is not the widget catalog key and not the OS certificate.

6. **What counts as "do not update while streaming"?** Download and Restart are disabled while Twitch, YouTube, or Kick reports live, and, when the OBS socket is up, while OBS reports streaming or recording. Quit never installs. A stream that starts mid-download cancels the download. If OBS is not connected, the dialog says so, and the platform flags still apply.

7. **How does rollback work?** Exactly one previous AppImage. The directory holds the running file plus `StreamCleric.AppImage.previous`. Each update deletes the older previous file, then copies the current file into that name, then replaces the current file. Restart is refused if that copy cannot be written. Windows opens the previous GitHub release. The app does not downgrade itself. The bot image is rolled back the way the Fly notes already say, by deploying the previous image.

8. **Does the updater touch the headless bot?** No. The Docker image has no `electron-updater`. A desktop update does not pull or restart a container. Release notes can tell an operator to pull a new image. This design does not add that push to the tag workflow.

9. **Ship unsigned Windows updates before the certificate?** Yes. `verifyUpdateCodeSignature` stays false. The dialog keeps the SmartScreen warning. The SHA-512 check is the bar for a corrupted download until the certificate exists. The certificate phase turns verification on.

10. **Who holds the certificates, and when?** Cantrip Labs LLC, after it exists. macOS uses an Apple Developer ID. Windows uses Azure Artifact Signing, enrolled as the LLC, signing from GitHub Actions, with no hardware token. They are not in this repository and not in CI until that phase. They are not the widget catalog key. macOS auto-update stays off until that phase has notarized a zip. A signed Windows build can still show SmartScreen until reputation builds. An EV certificate is not part of the plan.

## Sources

Read 6 December 2026 unless the page itself carries an earlier date, which is noted.

- Stream Cleric widget store design, `docs/design/widget-store-hookup.md`, decision 10, on main `4190724`. The updater is a separate design. The widget index is not the feed.
- Stream Cleric `README.md` as of 0.18.0: release file names, `SHA256SUMS.txt`, unsigned Windows and macOS, SmartScreen, Gatekeeper, `APPIMAGE_EXTRACT_AND_RUN`.
- Stream Cleric `electron-builder.yml`, `scripts/build-appimage.sh`, `scripts/install-local.sh`, `.github/workflows/appimage.yml`, `packages/bot/Dockerfile`. electron-builder 26.18.0 is the installed package.
- Electron `autoUpdater`, `https://www.electronjs.org/docs/latest/api/auto-updater`. Linux is not supported. macOS uses Squirrel.Mac and requires a signed app.
- Electron code signing, `https://www.electronjs.org/docs/latest/tutorial/code-signing`. Squirrel.Mac is listed among macOS APIs that require the app to be signed.
- electron-builder Auto Update, `https://www.electron.build/docs/features/auto-update/`. Linux via `electron-updater`. The page says code signing is required on macOS. It lists the macOS target as DMG and, in the following note, says a zip is required for `latest-mac.yml`. Both sentences are on that page.
- electron-builder AppImage, `https://www.electron.build/docs/appimage/`. Blockmap embedded in the AppImage. Differential download through `electron-updater`.
- electron-builder signed update manifests and the v27 migration notes, `https://www.electron.build/docs/features/signed-update-manifests/` and `https://www.electron.build/docs/migration/v27-build-changes`. The Ed25519 manifest requirement is described as new in v27. The changelog entry read the same day is 27.0.0-alpha.10.
- electron-builder key rotation, `https://www.electron.build/docs/features/key-rotation`. Squirrel.Mac checks the update signature against the running app's Apple Team ID.
- electron-builder Windows configuration, `https://www.electron.build/docs/win/`. `publisherName` and `verifyUpdateCodeSignature`. The page's "still applies when verification is false" sentence is the current docs, which also describe v27. This repo is on 26.18.0.
- Microsoft, "Code signing options for Windows app developers", `https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options`. Azure Artifact Signing is about $9.99 a month, needs no hardware token, and signs from GitHub Actions. SmartScreen reputation still builds over time. EV certificates no longer bypass SmartScreen; the page dates that change to 2024.
- electron-builder issue 7807, NSIS installer killed during Windows session end. Cited from the Auto Update page's `autoInstallEvent` section.
- AppImage packaging guide, environment variables, `https://docs.appimage.org/packaging-guide/environment-variables.html`. `APPIMAGE` is the absolute path of the file.
- electron-updater `AppImageUpdater.ts` on electron-builder main, `https://github.com/electron-userland/electron-builder/blob/master/packages/electron-updater/src/AppImageUpdater.ts`. Inactive when `APPIMAGE` is unset.
- OBS plugin template, "Codesigning On macOS", `https://github.com/obsproject/obs-plugintemplate/wiki/Codesigning-On-macOS`. An ad-hoc signature is valid only on the machine where it was applied. Notarization does not accept an ad-hoc signature. That page is about native plugins. The Apple rule is the part that applies to an unsigned Electron app.
- obs-websocket v5 protocol, `https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md`. `GetStreamStatus` and `GetRecordStatus` are the reads this design adds. The overlay editor design already uses this protocol for scene changes.
