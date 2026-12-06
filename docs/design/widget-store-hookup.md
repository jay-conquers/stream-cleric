# Widget store hookup

**Status: accepted.** The owner accepted every decision in [Decisions (Dec 6, 2026)](#decisions-dec-6-2026) on 6 December 2026. The change from the draft is that the first catalog is free: there are no paid widgets, accounts, purchases, paid-widget licenses, or download grants. That material is kept under [Deferred: possible later paid widgets](#deferred-possible-later-paid-widgets). This document does not change the app. It does not add a registry URL, a catalog, a protocol handler, a signature, or an account.

Read on 6 December 2026 against Stream Cleric 0.18.0, after the overlay layout editor phases 8a, 8b, and 9 had shipped and phase 10 had documented them. The comparison pages in [Sources](#sources) were read the same day. Where two of those pages disagree, both are named and the disagreement is left in place.

The app stays **AGPL-3.0-only**. A widget or layout package remains a separate work with its own license field, as the overlay layout editor design already decided. The first catalog does not sell packages. A later paid package would still be a separate work. Selling it, or running a website that lists it, would not relicense the app and would not add a contributor license agreement.

Defaults stay generic. No channel name, portrait, or other personal art is a sample package, an empty-state image, or a baked catalog row. The company that would run the site is Cantrip Labs LLC. The hostnames the owner already controls are `streamcleric.com` and `streamcleric.app`. Those names appear here as the proposed hosts of a future catalog. They are not written into the app by this document.

The overlay layout editor design left a website storefront out of scope and named the package format, the confirm screen, and the registry hooks as the seam a store would later call. This document is that store. It builds on the shipped seam. It does not replace it.

## Goal

A streamer can find a widget or a layout they do not already have, look at who wrote it and under which license, and install it only after the confirm screen that phase 8a already shows. They can start from a list inside the app, or from a link on the owner's website. The link opens the app on that same confirm screen. Accept stays required.

The official catalog is something the streamer turns on. The app writes its own registry file. The streamer is not asked to edit JSON.

A package from the official catalog carries a signature on top of the sha256 the app already checks. A package from a file, a folder, or another registry can stay unsigned. The confirm screen says which case it is.

Every package in the first catalog is free and has a public download URL. There is no account, no purchase, no paid-widget license, and no download grant. The overlay sandbox still has no network. A later paid catalog is a sketch only. It is not a build phase.

The website is a separate piece of work from the AGPL app: pages, a published index, file hosting, and a review queue for authors. The app's job is to read that index and to hand the zip to the importer it already has.

## What already shipped

Phase 8a installs a zip only after a confirm screen. The screen shows the package name, version, author, license, attribution, homepage, permissions, file list, sha256, and note. An empty license blocks Accept until the streamer acknowledges it. `downloadPackage` accepts https only, follows one https redirect, stops at 15 seconds, and refuses a username or password in the URL. The sha256 has to match. A mismatch throws and leaves installed widgets unchanged. The editor being off throws "The layout editor is off." before a fetch. A widget zip is capped at 8 MiB compressed and 16 MiB unpacked. A layout zip is capped at 32 MiB and 64 MiB. Import rejects `http:` and `https:` inside js, css, and html after comments are stripped. There is no SVG. Nothing is uploaded.

Phase 8b serves the widget document from the overlay host inside an opaque iframe with `sandbox="allow-scripts"` only. The page CSP is `connect-src 'none'`. Package JavaScript runs only there. It has no network permission. The app does not eval package JavaScript in tests.

Phase 9 reads `registries.json` from the config directory. The file is a JSON array of `{ "id", "indexUrl" }`. A missing file is an empty list, and an empty list does not fetch. The reader does not go through `readUserJson`, because that helper rejects arrays. The caps in `src/shared/widget-registry.ts` are 8 registries and 100 index entries. The index download cap in `src/main/widget-registry.ts` is 256 KiB (`REGISTRY_INDEX_BYTES`). An index entry is:

```ts
interface RegistryEntry {
  id: string;
  version: string;
  url: string;
  sha256: string;
  license: string;
  author: string;
  attribution: string;
  minApp: string;
  api: 1;
}
```

`WidgetRegistry.list()` returns those entries. `WidgetRegistry.fetch()` returns bytes for one entry and does not install. The update check compares versions of packages that are already installed. It does not download the zip. Extra ids in the index are ignored, so the shipped check is not a catalog. Review calls `fetch`, then the existing inspect path with the expected sha256, then the confirm screen. A failed check is a library message and does not change files. There is no package signature, no default URL, and no account. The user-facing note in `docs/widgets.md` says the same.

The shared types stay in `src/shared` with no Node. File reads and `fetch` stay in `src/main`. The renderer hears results over IPC.

The app already takes a single-instance lock in `src/main/index.ts`. A second launch focuses the existing window. The `second-instance` handler does not read the new process arguments. There is no `open-url` listener.

`brand.protocol` is `stream-cleric`. `registerAppProtocol()` handles `stream-cleric://` and maps the path onto `dist/renderer` inside a path jail. Navigation is allowed to `stream-cleric://app/` and to the dev renderer URL. That scheme is how the window loads the desk. It is the wrong scheme for a link on a public website.

`scripts/install-local.sh` writes `~/.local/share/applications/stream-cleric.desktop`. The `Exec` line already ends in `%U`. The file has no `MimeType` and does not register a URL scheme. `electron-builder.yml` has no `protocols` entry. `publish` is null. `signExecutable` is false. `verifyUpdateCodeSignature` is false. The macOS target has `identity: null`, `notarize: false`, and `gatekeeperAssess: false`. The README says the Windows and macOS builds are unsigned and tells the streamer how to get past SmartScreen and Gatekeeper. The app does not check for updates or install them. Phase 1 of the separate updater design adds a main-process module and does not publish a feed.

## How other stores do it

These are the facts the phases below are built from. They are not a request to copy any of those products.

**StreamElements has no first-party widget store the app can call.** The custom-widget guide (read 6 December 2026) describes HTML, CSS, JavaScript, and fields edited inside their overlay editor. The JavaScript runs in their page, can load external scripts, and can see the overlay session. Stream Cleric already refuses that, and this design does not reopen it. The public `StreamElements/widgets` repository is a folder of widget files accepted by pull request. It is not an installer. A Well&Content article updated 4 January 2026, which is a secondary source and not StreamElements documentation, describes sharing a widget as a Discord post or a zip of text files, and says StreamElements overlay-sharing applications are for businesses and partners. SEwidgets.com, read the same day, is a third-party site. Its public page did not show a last-updated date. It says a visitor needs an account to install, a creator account to publish, and that an administrator reviews submissions. Its "1-Click Install" is a StreamElements share link that adds the widget to the visitor's StreamElements account. The page also describes a paid listing. That price is the page's claim. It is not a model for this catalog. A seller-key scheme that can be used up, as described by third-party StreamElements market guides, is a license server the widget itself would have to reach. The overlay sandbox cannot make that call, and this design does not add a way for it to do so.

**OBS still installs most plugins as files.** The official Plugins Guide, dated 2022-09-01 on the page and read 6 December 2026, tells people to run an installer or to copy the plugin into a platform directory. It does not describe a protocol handler or a signature check. The forum guide "Plugin Manager Guide", posted 2 October 2025, says the OBS 32 manager can enable and disable installed plugins and that Browse and Updates were not available. A secondary writeup on obsguides.com, updated 4 December 2026, says in one place that the OBS 32 manager installs, updates, and removes plugins, and in another that Browse and Updates are disabled and marked "Coming Soon", including for the OBS 33.0.3 the page names. Those two sentences disagree. The forum post is the closer source. The official plugin-development docs for OBS 33.1.0 describe native modules, not a store. OBS plugins are native code in the OBS process. Stream Cleric packages are JavaScript in an opaque iframe. The plugin-template page "Codesigning On macOS" (`https://github.com/obsproject/obs-plugintemplate/wiki/Codesigning-On-macOS`, read 6 December 2026) says that from macOS 11 every binary has to be signed to run on Apple Silicon, that a Developer ID signature needs a paid Apple Developer membership, that an ad-hoc signature is valid only on the machine where it was applied, and that notarization accepts a Developer ID signature and does not accept an ad-hoc one. The wiki history records a PKCS#12 export note on that material dated 7 January 2025. The wiki git tree read on 6 December 2026 shows the page file added in a commit on 3 December 2026. Those two dates are both in the record. The page is about a native plugin sharing a process with OBS. That is a different trust problem from a zip of widget files.

**VS Code's marketplace button does not install by itself.** The command-line and extension-marketplace docs (read 6 December 2026) say a `vscode:extension/{publisher}.{name}` link opens the Extensions view. Since VS Code 1.97, the first install from a third-party publisher shows a trust dialog. The marketplace signs the extension. The client checks a signature that includes a SHA-256 for each file and a PKCS#7 signature. Failure codes include `CertificateRevoked`, `NotSigned`, and `EntryIsTampered`. A setting can turn verification off. The signature check lives in `extensionManagementService.ts` on the VS Code main branch as read that day; that file was not pinned to a release tag. Extensions run with the same permissions as VS Code. Stream Cleric packages do not. The useful part is the trust dialog and the "the link opens a review, then the user installs" step. The permission model is the part to leave behind.

Cold starts of `vscode:` links have failed to open the marketplace when the app was not already running. VS Code issues 20289 (2017) and 82869 (2019) record that. The design below handles the link both when the app is closed and when it is already open.

**Electron treats a public URL scheme as a packaged-app feature.** The Deep Links tutorial (read 6 December 2026, fiddle labeled 45.6.1) says:

- `app.setAsDefaultProtocolClient` registers the scheme. On Windows, a dev run has to pass the Electron executable and the app path. A packaged app does not.
- macOS delivers the URL through `open-url`, and the listener has to be registered before `ready`.
- Windows and Linux deliver it through `second-instance`, with the URL on the command line, and the app needs a single-instance lock or a second process starts and the link is lost.
- On macOS and Linux the feature works when the app is packaged. It does not work from `electron .`. The packaged macOS app needs `CFBundleURLTypes` in `Info.plist`. The packaged Linux app needs the scheme in the `.desktop` file.

electron-builder's Protocol interface page, read the same day, says the `Protocol` type is "macOS only" and that the app must handle `open-url`. The Linux configuration page, read the same day, says the generated desktop `MimeType` is built from `protocols` as well as from `mimeTypes` and `fileAssociations`, and that the generated `Exec` line includes `%U`. Those two pages do not describe one story. A later phase checks the built AppImage desktop file, the Windows installer registry entries, and the macOS `Info.plist`, instead of trusting either page on its own.

electron-builder issue 4035, opened 9 July 2019 and closed in 2020, records that `app.setAsDefaultProtocolClient` does not register a scheme for a Linux AppImage. The comments say Linux needs `MimeType=x-scheme-handler/<scheme>` in an installed `.desktop` file, and that the `Exec` line has to include `%U` or the running app never sees the URL. One comment also says desktop integration of an AppImage had been left to AppImageLauncher, so a file that is only double-clicked and not integrated never becomes the handler. Stream Cleric's `install-local.sh` already passes `%U` and already installs a desktop file. It does not declare a scheme.

**The built-in app updater is a different product from a widget catalog.** Electron's `autoUpdater` docs, read 6 December 2026, say Linux is not supported and that macOS updates go through Squirrel.Mac, which requires the application to be signed. Windows uses Squirrel.Windows or MSIX depending on how the app was packaged. Stream Cleric's Windows artifact is NSIS, not Squirrel and not MSIX, and the builder file sets `publish` to null. `electron-updater` is a desktop dependency as of phase 1 of `docs/design/auto-updater.md`. It is not a widget catalog client. That updater is a separate design. It is not one of the phases below.

## Browsing and installing something new

Phase 9 offers an update when the index contains a newer version of a package the streamer already installed. A catalog is the other half: entries whose id is not installed yet.

The index format grows by optional fields. A phase 9 array still parses. A row that a new field would confuse is skipped with a library message, and the other rows still show.

```ts
interface CatalogEntry extends RegistryEntry {
  /** Absent means widget, so an index published for phase 9 stays a widget list. */
  kind?: "widget" | "layout";
  name?: string;
  summary?: string;
}
```

`url` is required on every entry the first catalog publishes. A row with no `url` is skipped. It is not shown as something to buy. Extra fields are ignored, including a reserved `purchase` flag named in the deferred sketch and not read by this version. A phase 9 client already rejects a row with no `url`, so a later index can add a paid row without making this client download it.

The catalog list lives on the Overlay tab, in a section next to the library. It is not a new top-level tab and it is not a browser view of the website. Each row shows the name when the entry has one, otherwise the id, plus version, author, license, attribution, kind, and the trust label from [Signing and trust](#signing-and-trust). A preview picture is optional and is specified with the website. The picture is not a widget asset and is not given to the sandbox.

Review of a row the streamer does not have installed calls the same path as review of an update: `fetch`, then `inspectBytes` with the index sha256, then the confirm screen. `kind: "layout"` uses the layout importer. Anything else, including a missing kind, uses the widget importer. Accept writes files. Cancel writes nothing. A bad sha256 throws and leaves widgets and layouts unchanged. `minApp` above this build still refuses at inspect time.

The update check stays a button. The catalog refresh is a button. Neither is on the layout screen's two-second poll. Listing the catalog does not download zips. Only Review and the protocol path below download one zip, and only after the streamer has asked.

The 100-entry and 256 KiB caps stay the limit for a bare JSON array, which is what phase 9 fetches and what a third-party registry keeps publishing. An official catalog that grows past that is a signed page, not a bigger anonymous download:

```ts
interface CatalogPage {
  entries: CatalogEntry[];
  /** An https URL of the next page, or null on the last page. */
  next: string | null;
  signature: string;
}
```

The client requests the next page when the streamer asks for more, up to 20 pages. A `next` URL uses the same https rules as `downloadPackage`: one https redirect, 15 seconds, no username or password in the URL. A page that fails its signature is not shown and does not change files. A third-party array cannot set `next`. That stops an unsigned index from walking the client through an open-ended chain.

Search in the first catalog is a filter over the pages the app has already fetched. The filter text stays on the machine.

## One-click links from the website

The public scheme is `streamcleric`, with no hyphen. The privileged file scheme stays `stream-cleric`. A website link never uses `stream-cleric://`. The file-protocol handler never receives a `streamcleric:` URL. The public parser never reads `dist/renderer`.

The only install link is:

```text
streamcleric://install?id=<package id>&version=<semver>
```

`version` may be omitted, in which case the app uses the newest version of that id in the official index. The only other parameter is `registry`, and it may only name a registry the streamer has already turned on. There is no `url` parameter, no sha256, no license key, no bearer token, and no zip bytes. Any other parameter, a username in the URL, or a second `?` makes the link invalid. The app shows "That install link is not one this app opens." and does not fetch.

The app resolves the id from the registry index. The download URL is the `url` on that entry, not anything in the link. The sha256 is the one on that entry. The confirm screen is the phase 8a screen, with the trust label added. Accept is still required. A link cannot skip it, including when the signature is valid.

If the layout editor is off, the app shows "The layout editor is off." and does not write `overlay-layout.json`, does not enable the catalog, and does not fetch. The streamer turns the editor on themselves, then uses the link again.

If the official catalog is off, the app asks whether to turn it on. Agreeing writes the official registry row, as [Turning the official catalog on](#turning-the-official-catalog-on) describes, then continues to the confirm screen. Declining leaves the file as it was. A link does not turn the catalog on by itself.

A link that names some other registry id only works when that registry is already in `registries.json`. The link cannot add an index URL. Adding a registry is a separate control, and the streamer pastes the https URL where they can read the host.

When the app is already running, Windows and Linux deliver the URL on the second process command line. The existing `second-instance` handler focuses the window and, in this design, also scans every argument for one `streamcleric://` URL. It does not assume the URL is the last argument. The AppImage is started with `--ozone-platform-hint=auto`, so the last argument is often that flag. macOS delivers the URL through `open-url`. That listener is registered before `app.whenReady()`, which the current `boot()` function does not do.

When the app is not running, the same parse runs once the window exists, and the confirm screen is the first thing the streamer decides. The app does not install during startup.

When the app is not installed, the website shows the download links for the AppImage, the NSIS installer, and the macOS DMG. It does not embed a package in those downloads. The streamer installs the app, opens it once so the operating system will hand it links, and uses the catalog link again.

Packaging, per platform:

- **Linux AppImage.** `app.setAsDefaultProtocolClient` is not the registration path. electron-builder issue 4035 records that it does not register an AppImage. The desktop file has to contain `MimeType=x-scheme-handler/streamcleric;` and an `Exec` line that includes `%U`. `install-local.sh` already has `%U` and needs the `MimeType` line, then `update-desktop-database` and a per-user default so `x-scheme-handler/streamcleric` points at `stream-cleric.desktop`. An AppImage that was never integrated has no handler. The website says so, in plain language: the Linux build has to be installed with its desktop file, not only downloaded. The phase checks the desktop file inside the built AppImage as well as the file `install-local.sh` writes. electron-builder's Linux docs say a `protocols` entry fills `MimeType`. Its Protocol interface page says that type is macOS only. The phase treats a missing `MimeType` in the built file as a failed check, whichever page is right.
- **Windows NSIS.** The scheme is declared in the electron-builder `protocols` entry so the installer writes the per-user URL registration. The app also parses `process.argv` on a cold start and the `second-instance` argument list when it is already open. A portable copy that never ran the installer will not have the registration. The website's Windows link assumes the NSIS install.
- **macOS DMG, arm64 only, matching the current builder target.** `CFBundleURLTypes` lists `streamcleric`. `open-url` is registered before `ready`. The Deep Links tutorial says this works for a packaged app and not from `electron .`. The current build is unsigned and not notarized. Gatekeeper still stops the first launch until the streamer allows the app. The protocol can be present in that unsigned build. A link from the browser still depends on the app being allowed to run. Signing and notarizing the app are not part of this design.

Dev runs do not register the OS scheme. Tests parse link strings in process and do not call the operating system.

## Turning the official catalog on

`registries.json` stays an array the app writes. The streamer does not edit it. A hand-written file from phase 9 still loads. A file the app cannot parse is left unchanged, and the library says so, which is the phase 9 behavior.

The official row, when the streamer turns the catalog on, is:

```json
{
  "id": "official",
  "indexUrl": "https://streamcleric.com/catalog/index.json"
}
```

That URL is the host in decision 1. The id `official` is reserved. The app treats a row as the official catalog only when the id is `official` and the index URL is exactly the constant in the app. A row that uses the id with any other URL is refused and left unwritten. A pasted third-party URL cannot take the official badge by choosing that id.

The control is on the Overlay tab: "Show the Stream Cleric catalog." Turning it on writes the official row. If the file is missing, the file becomes a one-element array. If the file has other rows and fewer than 8, the official row is appended. If the file already has 8 rows, the button explains the cap and writes nothing. Turning it off removes the official row and leaves every other row. Installed widgets and layouts stay.

The constant is in the app so the button can write the file. The app does not fetch it until the streamer turns the catalog on, and does not fetch it on first launch. A fork that wants a different catalog changes the constant in the AGPL source. The shipped default remains off, so a fork that has not changed the constant still makes no request.

A third-party registry is a second control on the same tab: a text field for an https index URL, and a name the app stores as the registry id. The app checks the URL with `httpsUrlProblem` before it writes. The field is not a JSON editor. The row is labeled unofficial on every later screen. Removing it removes the row and does not delete installed packages.

The official button waits until the signature phase has shipped. Until then, the app can list whatever registries are already in the file, and it does not offer to write the official URL. Publishing an unsigned URL as "the" catalog would teach people to trust a host that has no signature yet.

## Signing and trust

The sha256 of the zip stays the check `downloadPackage` already performs. A signature is a second check. A valid signature with a bad sha256 still refuses, and the files on disk stay as they were.

The official catalog signs each page with Ed25519. The signed bytes are a canonical encoding of `entries` and `next`, with no signature field inside those bytes. The public key is a constant in `src/shared`, so the AGPL source is the trust root a reviewer can read. The private key stays with Cantrip Labs LLC. It is not in the app, not in this repository, and not in the workflow that builds the AppImage, the NSIS installer, or the DMG.

The confirm screen and the catalog row use one of these labels:

| Case | Label |
| --- | --- |
| Official row, signature valid, not revoked | Signed by Cantrip Labs |
| Official row, signature missing or invalid | Signature check failed |
| Id and version listed on the revocation list | Revoked |
| Any other registry, or a file or folder import | Not signed by Cantrip Labs |

"Signature check failed" and "Revoked" have no Accept button. "Not signed by Cantrip Labs" still has Accept. File, folder, and pasted-URL import stay on that unsigned path. Phase 8a does not grow a signature requirement.

The revocation list is a small https document at a constant next to the index, signed by the same key. The app fetches it only when the official catalog is on, with the same timeout and size rules as the index. A failed fetch leaves installed files unchanged and shows a library message. The last good list, if the app has one, stays in use and the catalog says it could not be refreshed. A revoked version cannot be installed. A version the streamer already installed is marked revoked in the library and can be removed with the existing remove control. The app does not delete it on its own. That removal behavior is decision 5.

Key rotation ships in an app release: the new public key is in the source, and the previous key is kept for a dated window so a page signed by the previous key still verifies until that date. The private key never rotates through the app. A stolen signing key is handled by a release that removes the key and by a revocation list signed by the replacement key. People on an old build keep the old key until they update the app. That is the same bound as any other pinned key, and it is why the official catalog stays opt-in and why unsigned import still works.

Third-party registries are not signed by the Cantrip Labs key. A later, separate step can let a registry publish its own key and let the streamer trust that fingerprint. This design does not do that. Until then, every third-party row is "Not signed by Cantrip Labs", and the confirm screen shows the index host.

The app code-signing certificate, when one exists, is a different key. It signs the executable. It does not sign widget zips. A widget signature does not make the executable signed. macOS notarization of the app, when it exists, does not cover JavaScript inside the overlay sandbox.

## The first catalog is free

The first catalog has no accounts and no paid packages. The overlay editor, file and folder import, pasted https URLs, catalog installs, and the running overlay all work with no account, because there is nothing to sign in to. The headless bot does not read the catalog. The SPDX license field on a package stays. That field is the package's copyright license, shown on the confirm screen. It is not a paid-widget license and not a download grant.

## Deferred: possible later paid widgets

Not part of the first catalog, and not part of the numbered phases. Decisions 6 and 11 record this as "no paid widgets at launch; paid downloads deferred." The sketch is here so a later version can add paid packages without a new zip format and without breaking an index this version already understands.

Reserved fields are optional and unused. The first client does not read them:

```ts
interface CatalogEntry {
  // The fields the first catalog reads stay as specified above.
  /** Ignored. A later catalog may set true. This version never reads it. */
  purchase?: boolean;
}
```

A future paid entry may omit `url`. This version skips a row with no `url` and does not show a price or a buy button. A future client can read the same index. Adding `purchase`, or leaving `url` off a new row, does not change the zip format, the confirm screen, or the sha256 check. The install link does not grow a license key or a bearer token.

If that later catalog is built, the sketch is:

- Checkout stays on the website. The app has no card form and no payment library.
- The public index lists the package with `purchase: true` and no zip `url`. The same author, license, and attribution fields stay.
- After purchase, the website shows the same `streamcleric://install` link. The app asks for a short-lived https download URL:

```text
GET https://streamcleric.com/catalog/download?id=<id>&version=<version>
Authorization: Bearer <token>
```

- The response is `{ "url": "<https>", "expires": "<ISO time>" }`. The app downloads that URL with `downloadPackage` and checks the sha256 published in the public index. The bearer token is sent only to that download-grant URL. It is not sent to the zip host when the grant is a self-contained https URL. It is not put in `widget-load`, the layout file, or the sandbox. The sandbox stays `connect-src 'none'`, so package JavaScript cannot call a license server.
- Sign-in starts in the system browser. The site returns `streamcleric://session?code=<one-time code>`. This version's parser rejects that link, because the only accepted path is `install`. A later version exchanges the code for a token over https. The token is never in the URL. A code that is reused fails. Signing out deletes the token file. Installed packages stay.
- The token file uses mode `0600` on platforms that honor that mode, the same way other private files are written. Windows keeps the file in the config directory without a chmod.
- A lapsed purchase stops new downloads of that package. It does not delete the installed files, and the overlay keeps running. Deleting files because a server is unreachable would make a working overlay depend on the website.
- The headless bot does not read the catalog and does not read a token.
- The AGPL app still runs with the catalog off and with no account. The website can stay a separate copyright of Cantrip Labs LLC. The client that fetches the index stays in this repository so a fork can point it somewhere else or leave it off.

## The website

The website is not the Electron app and it is not a phase that lands in the desk. Decision 1: `streamcleric.com` serves the catalog pages, the index, the revocation list, and the zip files. `streamcleric.app` redirects to the same paths. One registry row, one host. A third-party CDN is not part of the default. The sha256 still pins the bytes if a later decision puts files somewhere else.

The public index for old clients can stay a JSON array. The index the new client prefers is the signed `CatalogPage` object. The site publishes the signed object at the official URL once the client that understands it has shipped. Zips live at stable https URLs. Replacing the bytes at a URL means a new sha256 and a new index entry. Every zip URL in the first index is public.

Author submissions are a form on the site. The author uploads a zip and states the license, attribution, and whether the package is a widget or a layout. The site runs the same structural checks the app runs: size caps, the extension allowlist, no SVG, no `http:` or `https:` in js, css, or html after comment stripping, a package id, a semver version, and `api: 1`. The site does not execute the JavaScript. A person reviews the submission before it is in the signed index. There is no direct publish from an author. The app never uploads a package.

Review states are submitted, rejected, published, and revoked. Rejected and revoked are not in the public index. Revoked is also on the signed revocation list, with a short reason the app can show. A takedown removes the entry from the index. It cannot reach into a streamer's config directory. The installed copy remains until the streamer removes it.

The agreement an author accepts is a license for Cantrip Labs LLC to distribute that package on the catalog. It is not a contributor license agreement for the app, and it does not assign the app's copyright. The package keeps the SPDX identifier, or the empty license, that the confirm screen already shows.

## Privacy, offline use, and the app updater

With the catalog off, the app does not contact `streamcleric.com` or `streamcleric.app`.

With the catalog on, the app sends:

- `GET` of the index URL, and `GET` of the next page when the streamer asks.
- `GET` of the revocation list, only for the official catalog.
- `GET` of one zip, only for Review or for an install link the streamer accepted through to the download step. The confirm screen is after the download, because the importer already works that way: it has to hash the bytes it will install. The download is not an install. Cancel still deletes nothing that was installed, and a failed hash deletes nothing.

Those requests use the `StreamCleric` user agent defined in `brand.ts`, plus the app version. Today's package download does not set that header. The catalog phase does. The requests do not carry the channel name, chat, OAuth tokens for Twitch, YouTube, or Kick, the layout file, the widget store, or the list of installed package ids. The client filters the index locally, which is why the installed list stays on the machine. There is no cookie and no `Authorization` header. The first catalog has no account token to send. Search text in the first catalog is not sent, because the filter runs on pages already fetched.

A preview image, if the index grows one, is an https image with a size cap, no SVG, downloaded only when the catalog section is open. It is shown in the desk. It is not passed to the widget iframe.

Offline, a failed index or revocation fetch is a message on the Overlay tab. Installed widgets keep running. The sandbox was never going to reach the network. No registry file, layout, or widget file is rewritten because a fetch failed. A cached last index can be shown with the time it was fetched. Install from that cache still re-downloads the zip and still checks sha256, so a stale cache cannot install bytes the app has not hashed.

The app updater is the separate design in `docs/design/auto-updater.md`. Phase 1 is a main-process module. It still follows the split below:

- It updates the AppImage, the NSIS install, or the DMG. It does not install widgets or layouts, and it does not write `registries.json`.
- It uses a feed that is not the widget index. Electron's built-in `autoUpdater` does not support Linux, and on macOS it requires the app to be signed. The current builder file publishes nothing and signs nothing. An NSIS build is not the Squirrel.Windows or MSIX package that `autoUpdater` documents.
- The key that signs the app, once the owner has one, is not the key that signs catalog pages.
- An app update does not remove a revoked widget. A revoked widget does not mark the app as untrusted.
- The AGPL builds stay available from the public repository. The catalog website may link to them. It is not the only place the app can be downloaded.

## Limits

- The official catalog fetches nothing until the streamer turns it on.
- No link, signature, or registry row installs a package. Accept on the confirm screen does.
- The public scheme cannot load renderer files. The file scheme is not registered with the operating system as a public handler.
- Package JavaScript gains no network permission and no extra sandbox flag. The first version has no account token to hand it.
- The app does not upload a layout, a widget, chat, or a token to the catalog.
- Index and zip URLs are https, one redirect, 15 seconds, no credentials in the URL. The zip size caps stay 8 MiB for a widget and 32 MiB for a layout.
- A bare array index stays at 100 entries and 256 KiB. A signed official page chain stops at 20 pages.
- At most 8 registries, the same cap as phase 9.
- The official id cannot be pointed at another host.
- Unsigned import keeps working.
- The first catalog is free. There is no account, no purchase, no paid-widget license, and no download grant. There is no payment UI.
- No auto-update of the app in these phases. No OS code signing and no notarization in these phases.
- No StreamElements importer. The porting note in `docs/widgets.md` stays a note, not a converter.
- Live OBS testing of the overlay is still pending, as the phase 10 docs say. This design does not claim that pass.
- The catalog does not ship sample packages, and it does not use personal art as a placeholder. An entry with no preview is the package name on a plain background the app draws.

## Test plan for the later phases

This document adds no tests. The phases that implement it should assert at least the following, in the existing vitest setup, without a live OBS and without a live website:

- A missing `registries.json`, and a catalog toggle that is off, cause no `fetch`. The official URL constant is not requested.
- Turning the catalog on writes one official row through the app. Turning it off removes that row and leaves a third-party row in place. A row that uses the id `official` with a different URL is not given the official label.
- A catalog row whose id is not installed can be reviewed. Accept is still required. Cancel leaves widgets unchanged. A wrong sha256 leaves widgets unchanged. `kind: "layout"` is inspected as a layout. A missing kind is inspected as a widget.
- The editor being off throws "The layout editor is off." before a catalog fetch and before a protocol fetch, and does not create `overlay-layout.json`.
- A `streamcleric://install` link with an unknown parameter, a `url` parameter, or a token does not fetch. A valid link resolves the zip URL from the index. A `stream-cleric://` link is not treated as an install link, and a `streamcleric:` URL is not passed to the file-protocol handler.
- Argument scanning finds the install URL when it is not the last argument.
- A signed page with a bad signature is not shown. A revoked version cannot be accepted. An already installed revoked version stays on disk until the streamer removes it.
- File import of an unsigned zip still reaches the confirm screen.
- A catalog row with no `url` is skipped and is not downloaded. A row that includes a `purchase` field is treated like any other row when it has a public `url`, and the field is ignored. No request sends an `Authorization` header. The widget iframe document still has no token and still has `connect-src 'none'`.
- The architecture check stays green. Shared catalog types do not import Node. The renderer does not import `src/main`.
- The string the legacy-name test rejects stays out of `src/renderer`, `src/preload`, `packages/bot/src`, and `packages/relay/src`. This design document may name other products. Those source trees may not.

Packaging checks for the protocol phase are on the built artifacts, not in vitest: the AppImage desktop file contains the scheme and `%U`, `install-local.sh` writes the same `MimeType`, the NSIS installer registers the scheme, and the DMG `Info.plist` lists it. Those checks are allowed to be a script the workflow runs, or a documented manual check if the artifact is not produced in unit tests. They are not a claim that a browser on a fresh machine was clicked. That click is a later manual pass, the same way live OBS is still pending.

## Phased build

Sizes are review load, not calendar time. Each phase is its own change. None of them is started by this document. Accounts, purchases, paid-widget licenses, and download grants are not phases. They stay in the deferred sketch.

| Phase | What ships | Size |
| --- | --- | --- |
| 1 | Catalog types: `kind`, `name`, `summary`, and a parsed list of entries that are not installed. A bare array still parses. A `purchase` field, if present, is ignored. A row with no `url` is skipped. No fetch, no UI, no official URL written anywhere the app would call. | Small |
| 2 | Overlay tab list of entries from registries already in the file, including ids that are not installed. Review opens the existing confirm screen. Bad sha256 leaves files unchanged. Layout and widget kinds both go through the phase 8a importer. Refresh stays on a button. | Medium |
| 3 | "Show the Stream Cleric catalog" writes and removes the official row. Off by default. No fetch while off. Third-party add and remove is an https URL field, not a JSON editor. The official button is present only together with phase 5, or it stays hidden until phase 5. It does not ship pointed at an unsigned host. | Medium |
| 4 | Public `streamcleric://install` handling on the AppImage desktop file, the NSIS registration, and the DMG plist. Cold start and `second-instance`. `open-url` before ready. The link only opens the confirm screen. The file scheme is untouched. Editor off stops the fetch. | Medium |
| 5 | Official page signatures, the pinned public key, the revocation list, and the four trust labels. Unsigned file import unchanged. A bad signature or a revocation refuses Accept and does not change files. | Medium |
| 6 | The website: signed index, zip hosting, submission form, and human review. Every published package is free and has a public zip URL. This is a separate tree from the app. The app phase that pairs with it is a local fixture of a signed page and a revocation list, not a live dependency in tests. | Large, and outside the desk |

Explicitly not in these phases: accounts, purchases, paid-widget licenses, download grants, an app auto-updater, OS code signing, notarization, a StreamElements importer, a network permission for package JavaScript, and eval of package JavaScript.

When phase 3 exists, `docs/widgets.md` and the README gain a short description of the button and of the fact that it is off until the streamer turns it on. That doc edit is part of phase 3, not part of this document.

## Decisions (Dec 6, 2026)

Accepted 6 December 2026. These replace the open questions from the draft. Questions 6 and 11 are recorded as "no paid widgets at launch; paid downloads deferred."

1. **Which hostname is the catalog?** `streamcleric.com` serves the pages, the index, the revocation list, and the zip files. `streamcleric.app` redirects to the same paths. One official registry row.

2. **Does the official catalog ship on, opt-in, or absent?** Opt-in, and off by default. The URL constant lives in the source so a button can write `registries.json`. The app does not fetch on first launch and does not ship a populated `registries.json`. Phase 9 shipped with no default URL. This keeps that.

3. **When does the official button appear?** Only after signatures verify. The button does not point at an unsigned index.

4. **Can a signed official package skip the confirm screen?** No. A website link opens the confirm screen. Accept stays required. The signature changes the label on that screen.

5. **What happens to a package the streamer already installed, after it is revoked?** The library shows Revoked. The existing remove control is how it goes away. The app does not delete it because a revocation list arrived. A new install of that version has no Accept button.

6. **Does a lapsed purchase stop the installed widget?** No paid widgets at launch; paid downloads deferred. The first catalog has nothing to lapse. The deferred sketch keeps installed files in place if a later purchase lapses.

7. **Who holds the catalog signing key, and where does it live?** One Ed25519 key held by Cantrip Labs LLC, offline, used to sign the index and the revocation list. The public key is in the AGPL source. The private key is not in the app repository and not in the workflow that builds installers. Rotation is a new public key in an app release, with the previous key accepted until a date that release names. The certificate that later signs the Windows or macOS executable is a different key and a different project.

8. **How are unsigned and third-party registries shown, and can people add them?** Yes. From the Overlay tab, by pasting an https index URL. Every such row is labeled "Not signed by Cantrip Labs" on the list and on the confirm screen. File and folder import keep that same unsigned label and keep working. A link cannot add a third-party URL.

9. **Where does the catalog UI sit?** A section on the Overlay tab. Entries that are not installed and entries that have an update are both there. Review uses the existing confirm screen. The section is not a web view of the website.

10. **How does this meet the app updater and OS code signing?** A separate later design. The widget index is not an app update feed. Widget signatures are not the app's Authenticode or Developer ID signature. Unsigned installers can still verify a catalog signature because the trust root is the public key in the source. The README's SmartScreen and Gatekeeper steps stay accurate until the app itself is signed.

11. **Is an account required for anything in the app?** No paid widgets at launch; paid downloads deferred. The first version has no accounts. Browsing the catalog, installing a package, and running the overlay need no account. There is no sign-in and no token.

12. **Who reviews author submissions?** A person, before the entry is in the signed index. The site runs the structural checks and does not execute the package. Authors do not publish straight to the index. The app does not upload. The author's agreement covers distribution of that package and is not a CLA for the app.

## Sources

Read 6 December 2026 unless the page itself carries an earlier date, which is noted.

- Stream Cleric overlay layout editor design, `docs/design/overlay-layout-editor.md`, accepted 6 December 2026. The storefront sentence this document takes up is in the Goal and in the registry section of that file.
- Stream Cleric `docs/widgets.md` and `README.md` as of 0.18.0, including the unsigned-build notes.
- StreamElements custom widget guide, `https://docs.streamelements.com/overlays/first-custom-widget`.
- StreamElements community widget folders, `https://github.com/StreamElements/widgets`.
- Well&Content, "How to Make a Custom Chat Widget for StreamElements", updated 4 January 2026, `https://wellcontent.io/custom-chat-widget`. Secondary. Not StreamElements documentation.
- SEwidgets.com public listing, `https://www.sewidgets.com/public/theworks.php`. Third-party. The page showed no last-updated date when read.
- OBS Plugins Guide, dated 2022-09-01, `https://obsproject.com/kb/plugins-guide`.
- OBS Studio plugin documentation, version labeled 33.1.0, `https://docs.obsproject.com/plugins`. Native modules, not a store.
- OBS forum, "Plugin Manager Guide", 2 October 2025, `https://obsproject.com/forum/threads/plugin-manager-guide.190966/`.
- obsguides.com, "Useful OBS Plugins", updated 4 December 2026, `https://obsguides.com/useful-obs-plugins/`. Secondary, and internally inconsistent about whether Browse and Updates work. The forum post is preferred.
- OBS plugin template, "Codesigning On macOS", `https://github.com/obsproject/obs-plugintemplate/wiki/Codesigning-On-macOS`. Wiki history records a PKCS#12 note on 7 January 2025. The wiki git tree shows the page file added on 3 December 2026.
- VS Code, "Command line interface", `https://code.visualstudio.com/docs/configure/command-line`. The `vscode:extension/...` link opens the Extensions view.
- VS Code, "Extensions", marketplace trust and signature verification, `https://code.visualstudio.com/docs/configure/extensions/extension-marketplace`.
- VS Code issues 20289 (2017) and 82869 (2019), cold start of `vscode:` links.
- Electron Deep Links, `https://www.electronjs.org/docs/latest/tutorial/launch-app-from-url-in-another-app`. Fiddle labeled 45.6.1.
- Electron `autoUpdater`, `https://www.electronjs.org/docs/latest/api/auto-updater`. Linux unsupported. macOS requires a signed app.
- electron-builder Protocol interface, `https://www.electron.build/docs/api/app-builder-lib.interface.protocol/`. This page says the type is macOS only.
- electron-builder Linux configuration, `https://www.electron.build/docs/linux/`. This page says desktop `MimeType` is also built from `protocols`.
- electron-builder issue 4035, "app.setAsDefaultProtocolClient doesn’t work on Linux .AppImage", opened 9 July 2019, `https://github.com/electron-userland/electron-builder/issues/4035`.
