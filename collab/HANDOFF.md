# Handoff log

Newest first. Format: `## YYYY-MM-DD — <agent> — <one-line summary>`,
then the facts: what changed (PRs/SHAs), verification, what's next,
anything not to undo. See `README.md` for the protocol.

This log runs in both directions. Grok: an entry after a coding session
that changed code is not optional paperwork — it's how Muse knows what
you built before it touches the same area. Muse: same obligation for
every PR wave, release, and plan. If it isn't in here, the other agent
is entitled to assume it didn't happen.

---

## 2026-12-25 — Muse — Bot Phase 1 COMPLETE: tabbed shell + status header (#688)

- **Phase 1 of the Bot section redo is complete; issue #688 closed with this bookkeeping.** Two batches, both coordinator-audited with gates re-run independently. Main tip after both merges: 0305fb8.
- **Batch A — PR #689, merged a7c0b8b (Flash, \$0.2211).** The Bot page is a tabbed workspace on the shared SubNav: Commands (default landing) / Shoutouts / Timers / Moderation / Import-Export under the persistent header. Contents are moves of existing UI — Commands keeps the commands UI; Timers holds the TimerEditor (panels stay mounted-but-hidden so an unsaved timer draft survives a tab switch, pinned by test); the data-bot-anchor=automation group renders in Shoutouts with Twitch connected and in Timers without; BotLibrary parts split automation into shoutouts + timers. The "Other chat commands" strip is deleted with its App wiring. R4: one purpose line per tab (verbatim-approved copy in the PR) plus native title tooltips on panel headings. tests/bot-subtabs.test.ts rewritten to pin the tabbed structure. CI fully green; CodeQL alert #38 (js/double-escaping in the test file plain() helper) dismissed as used-in-tests with the coordinator verdict on the alert and a PR comment — test-only, no production path.
- **Batch B — PR #690, merged 0305fb8 (V4 Pro, \$0.8587).** R3's genuinely new piece: PlatformSection/PlatformAccountCard gain moderator: boolean | null. TwitchSession.refreshModerator() computes and caches the bot's own standing on session establish/revalidate and token refresh (reset on logout); snapshot() never fetches. Honesty rules: channel account = true with no request; missing moderation:read scope / no session / no broadcaster id = null with no request; non-OK or thrown fetch = null; false only from an OK moderated-channels list omitting the channel. moderation:read added to BOT_SCOPES (existing bot tokens report cannot-tell until re-login — no forced re-login). YouTube/Kick report null; the portal-login path in http.ts is untouched. Header: per-platform rows (posting identity, Connected/Reconnecting/Not connected from each adapter's own status text) plus the Twitch-only moderator chip and the /mod fix line naming the bot login. Coordinator touch-ups in their own commit: moderated-channels requests first=100 (a one-page false would overclaim the check) and the NOT-a-moderator chip wears the warning tone, not the green ok pill.
- **Gates (both batches, coordinator re-runs):** typecheck x2 clean; lint 0 errors (133-134 warnings, baseline); suites 3,265/3,266 (A) and 3,276/3,277 (B) — sole failure each time the documented widget-registry browser timeout, the standing waived flake. PR CI fully green on both.
- **Wave cost:** \$1.0798 total at the binding Ollama meter (A \$0.2211 Flash + B \$0.8587 V4 Pro; V4 Pro pre-justified for multi-file async-cache plumbing). Zero send-backs, no GLM. No release cut by this wave.
- **Next:** Phase 2 (Commands depth, R6-R10 + R25) is a separate wave. Known Phase 1 residuals for later phases: the Moderation tab is a pointer to Chat → Safety until Phase 3 builds the full tab (D1(a)); Import/Export holds the config download until Phase 5; bot accounts logged in before this release show cannot-tell for moderator state until their next login grants moderation:read.

---

## 2026-12-25 — Muse — v0.43.0 released (socket-auth hard break; #627–#630)

- **Bump 963868b on main, tag v0.43.0 on the bump commit.** Same six-file bump shape as v0.42.0 (package.json, package-lock.json, packages/bot/package.json, .github/ISSUE_TEMPLATE/bug.yml, CHANGELOG.md, README.md — all README download rows moved to 0.43.0). Cut from main @ d6cc701, the SA wave's final tip (bookkeeping #685 over the code-complete tip de94810). This is the hard-break release Jay ruled for the socket-auth migration — no grace period — timed for his Fri–Sun Dec 25–27 OBS redo window.
- **Contents:** the complete socket-auth wave (Option C capability tickets): SA-1 #673 (ticket core; the four unauthenticated HTTP side doors gated), SA-1F #675 (Ember audit fixes plus the writeAtomically tmp-name race product fix), SA-2 #677 / SA-2F #679 (widget instance binding: pre-minted per-(connection, instance) tickets, verify-before-dispatch), SA-3 #681 (page plumbing, document-route auth, and the enforcement flip), SA-4 #683 (staging flag deleted, first-run migration notice, release notes). Issues #627, #628, #629, #630 are CLOSED. Final tree: 3,264 tests.
- **The break, plainly:** unkeyed overlay URLs now return a 401 explanation page — OBS browser sources must use the keyed URL, copied from Settings → Integrations → Overlay key; Rotate key there drops every connected overlay source and invalidates every old URL. Custom /ws/events sources are refused (the scope is reserved; nothing in this release mints an events ticket). Tickets are v1.<claims>.<HMAC> with TTLs of 600s (socket) and 3600s (doc/widget) and per-scope connection caps; the root secret lives in its own overlay-auth.json, separate from the MCP install secret.
- **Release run 51776774001: all five jobs success on the first attempt** (gate, appimage, windows, macos, publish) — no re-runs, no flakes to disclose. The gate job ran the full suite on the tagged commit green. Release published, not a draft, marked latest: https://github.com/jay-conquers/stream-cleric/releases/tag/v0.43.0
- **Artifact-verified:** AppImage sha256 three-way match — CI artifact (run 51776774001, release-linux) = downloaded release asset = SHA256SUMS.txt: 1c3d50a9cb455effd7630e21def685733f7f80953eeef1f3363c1107ffdf1a37. All assets present (AppImage, win exe, mac dmg, SHA256SUMS.txt, latest.yml, latest-linux.yml).
- **Release body:** set by edit after publish to the socket-auth prose from docs/socket-auth-release-notes.md (the same prose as the CHANGELOG 0.43.0 entry).
- **SA wave cost:** $3.0503 at the binding Ollama meter, no GLM (Flash default, V4 Pro ceiling for the ticket core, Ember audits).
- **Next / residuals:** Jay's OBS redo (keyed URL into every source) happens on this build during his Dec 25–27 window. documentAuthorized still accepts a widget-scope ticket for the same instance alongside the per-instance doc credential (flagged in the SA closeout, undecided). The hosted delta pass remains a separate pre-launch gate.

---

## 2026-12-25 — Muse — SA WAVE COMPLETE: SA-4 merged (PR #683, de94810); #627–#630 CLOSED

- **The socket-auth (Option C) wave is complete.** SA-4 merged as PR #683 (de94810) — staging flag removed, first-run migration notice, release-notes text (`docs/socket-auth-release-notes.md`, mirrored into CHANGELOG's Unreleased), and the closeout evidence (`docs/socket-auth-closeout.md`). The builder's own SA-4 entry sits directly below this one; its "(NOT merged)" wording is superseded by this entry. The SA-4 WIP claim is released by the same bookkeeping PR as this entry.
- **Issues #627, #628, #629, #630 are CLOSED**, each with the closeout document's evidence comment (admission half + per-scope caps + widget binding + side-door gating, pinned suites named per issue). The one §12 line without a dedicated test is named in the closeout: the engine-level "ticketless alerts client cannot reach `begin()`" holds by admission and is pinned by the 401 matrix over `/ws/alerts`, but has no separate engine counter test.
- **Final main tip: de94810.** Wave PRs: SA-0 design (in #673), SA-1 #673, SA-1F #675, SA-2 #677, SA-2F #679, SA-3 #681 (the flip), SA-4 #683, plus bookkeeping #674/#676/#678/#680/#682 and this one. Full suite on the final pre-bookkeeping tree: 3264 tests, green apart from the standing waived flakes (each occurrence log-verified and disclosed in its batch entry).
- **Wave cost (binding Ollama meter): $3.0503 total (corrected at closeout: the first version of this entry double-counted SA-2F; per-batch figures were always right)** — SA-1 $0.6858, SA-1F $0.6343, SA-2 $0.6722, SA-2F $0.5587, SA-3 $0.3360, SA-4 $0.1633, SA-1F send-back (CI fix) included in SA-1F. Both Ember audits (SA-1 core, SA-2 binding + SA-1F closure) are Meta-account cash, unmetered. No GLM was used: the tightened ladder held (Flash default, V4 Pro ceiling, Ember audits).
- **Carried forward, deliberately:** (1) `documentAuthorized` still accepts a widget-scope ticket for the same instance alongside the per-instance doc credential — widest acceptance left in that check, flagged by the SA-4 builder for a later decision, not silently changed. (2) The hosted delta pass remains a separate pre-launch gate. (3) **v0.43.0 is cut separately** from this tip, timed for Jay's Fri–Sun OBS redo window; the release body comes from `docs/socket-auth-release-notes.md`. (4) The CI finding folded into SA-1F (run 51731708000) closed a real product defect — `writeAtomically`'s per-process tmp name — now pinned by a deterministic concurrency regression test; do not regress it.
- **Do not undo:** enforcement has no off switch by design now — the auth wiring seam (constructed-with-auth = enforcing) is the only seam, and RuntimeCore always wires it. The keyed URL is the product: OBS sources, the desk preview, and copy surfaces compose it on demand; status snapshots stay unkeyed on purpose.

---

## 2026-12-25 — Flash — SA-4 built on `sa/4-closeout`: flag removed, migration notice, release notes, #627–#630 closeout (NOT merged)

- **Branch `sa/4-closeout` from `main` @ `17113bf` (the SA-3 merge). Not pushed, no PR** — Jay/coordinator's call. Four commits: `778b1f2` (flag removal), `fda2d45` (migration notice), `4f9a9b3` (release notes + closeout doc), `6861ce4` (golden config fixtures).
- **The staging flag is gone.** `SOCKET_AUTH_ENFORCED` deleted; `grep -rn SOCKET_AUTH_ENFORCED src/ tests/` returns nothing. The **auth wiring seam is now the only seam**: `OverlayServerAuth`/`WidgetAuth` no longer carry an `enforce` field, and "constructed with auth" *is* enforcement (RuntimeCore always wires it; test servers built without it keep admitting as before). The legacy flag-off upgrade order is gone — §5's pinned order is the only order, with the per-scope cap inside the wired path and the global cap after the whitelist for everyone. The layout shell has no `scTokenEnforce` and no `var enforced`: it stamps widget frames, holds its queue, and uses the per-instance doc credential unconditionally.
- **First-run notice.** `overlayNotice.dismissed` in `settings.json` (absent on every pre-SA install → shown), a plain desk banner (`OverlayKeyNotice.tsx`) with Open Settings / Dismiss, deep-linking to Settings → Integrations → Overlay key (that element now carries `id="settings-overlay-key"`). Pattern followed: `dismissedBuiltinBanner` in the speech settings. Adding a Settings key is a six-surface change — the `SETTINGS_BUCKETS` type floor in `mcp-tools.ts` and the golden config fixtures both caught it at typecheck/test time. Bucket is `excluded` (local UI state, like `nav`).
- **Docs.** `docs/socket-auth-release-notes.md` (release-body prose, highlights, what a streamer does, support notes) with the same prose mirrored into `CHANGELOG.md`'s **existing** `Unreleased` heading — no new CHANGELOG convention. `docs/socket-auth-closeout.md`: per-issue annotation scope, what shipped and where (PRs #673, #675, #677, #679, #681, this batch), the suites/test names that pin each, a paste-ready closing comment per issue, plus a claims re-read of design §1 and §12.
- **Gates:** typecheck ×2 clean, lint 0 errors / 134 warnings (baseline), full suite **3,264/3,264 (299/299 files)**. An earlier run had only the standing rvc-runtime download-progress timeout, which passes in isolation (named waived flake).
- **Next:** coordinator diff audit + PR + CI + merge, then it posts the four issue closures from `docs/socket-auth-closeout.md`. v0.43.0 is cut separately, from the release-notes draft.
- **Do not undo:** the auth wiring seam (removing it would break every test server and the hosted-seam story); the notice's `excluded` settings bucket; the golden-fixture update (a new additive key is what they record, not a migration).

---

## 2026-12-25 — Muse — SA-3: page plumbing + enforcement FLIP (PR #681 merged 17113bf)

- **Socket-auth enforcement is LIVE on main.** SA wave batch 3 of 4 flipped `SOCKET_AUTH_ENFORCED` to `true` as its final commit (c76f401 — one line, alone in the commit, after all plumbing was green). Design §4/§12/§13.
- **What changed:** the four document routes (`/overlay`, `/overlay/chat`, `/overlay/alerts`, `/overlay/tts`) require `?key=<root>` or `?doc=<doc ticket>`; refusals render the small HTML explanation page (401, `text/html`, `no-store`, `Referrer-Policy: no-referrer`, **no `WWW-Authenticate`**). Key fetches take identity from the query with the **resolved** layout id; doc fetches take identity from the ticket only (contradicting identity param → 401) with audiences bound to the **resolved logical page** (`src/main/overlay-documents.ts`). Builders emit the bare `__SC_TICKETS__` sentinel; every document route `replaceAll`s it with the minted set on the final response (hashes cover the template, hello/reload unaffected). The combined page's chat iframe carries a server-minted doc ticket with layout-derived claims. Widget documents ride the SA-2F-decided per-instance **doc** credential (`aud = widget:<instanceId>`) in the iframe URL — never the held widget ticket. All five socket clients present their page ticket and consume `ticket-refresh`; the alerts page sends its current ticket in `X-Overlay-Ticket` for the side-door POSTs; the layout shell clears its widget-ticket holder on every (re)connect. Refusal recovery: 401/close-before-open → document reload rate-limited to one per 10 s; framed sub-documents bubble `sc-auth-failed` and the parent reloads the top document; 503 is never a reload trigger — clients distinguish it via a new read-only probe, `GET /overlay/socket-status` (browsers can't read WS handshake status; the probe runs the same `readTicket` + cap reads and mutates nothing — coordinator-verified). Desk: status snapshots stay **unkeyed**; keyed URLs are composed with the URL API at point of use from an on-demand IPC fetch (transient UI state only; the `overlayLinks` regex, speech-URL replace, and `?editor=1` concat string surgery are gone); diagnostics never touch `overlay-auth.json` (source-asserted). **Rotate UI**: Settings → Integrations → Overlay key — two-step inline confirm, calls the existing `rotateOverlayAuth()` seam (rotate + drop all clients), then re-displays the new keyed URL.
- **Verification:** builder pre-flip 3258/3260 (both waived flakes) and post-flip 3259/3260; coordinator re-run on the post-flip tree — typecheck ×2 clean, lint 0/134, targeted 95/95, full suite 3259/3260, sole failure the waived widget-registry timeout. PR #681 CI: all jobs green on the first head; after the bookkeeping-merge resolution, the re-run's macOS job's sole failure was the same waived flake (log-verified, 3259/3260). New suite `tests/overlay-document-auth.test.ts` (453 lines) pins resolution/audiences/refusal/rotation end-to-end incl. restart-after-rotate.
- **Cost (binding meter):** Flash build $0.3360 (first launch died instantly on a nonexistent model id — `deepseek-v4-flash`; relaunched as `deepseek-v4.1-flash` at zero cost). SA wave Ollama total so far: $3.4457.
- **Blast radius (the hard break, as ruled):** unkeyed overlay URLs now get the 401 explanation page and unkeyed sockets are refused; OBS sources must use the keyed URL (Settings → Integrations → Overlay key or the Overlay view). Custom `/ws/events` sources break (no first-party client exists; scope stays reserved). Jay's Fri–Sun redo window is the migration path; **v0.43.0 is cut separately** from the post-SA-4 tree.
- **Next:** SA-4 — first-run migration notice, release-notes text, staging-flag removal, and the register sweep closing #627–#630 with evidence.

---

## 2026-12-24 — Muse — SA-2F: Ember audit fixes for the SA-2 widget binding (PR #679 merged 595f78f)

- **SA wave, post-SA-2 audit batch.** The Ember audit of SA-2 returned **PASS WITH FIXES, no Blockers** (audit of record: `docs/design/socket-auth-ember-audit-sa2.md`); the same pass confirmed all six SA-1F items CLOSED. SA-2F landed audit items 1–4 and 6–7; item 5 (document presentation) is SA-3's, decided as a per-instance doc credential — never the held widget ticket in the iframe URL.
- **F1 (the near-miss):** the layout shell's `enforced` flag could never be true — the builder baked `JSON.stringify(flag)` (a bare boolean literal) while the shell compared `scTokenEnforce === "true"` (string). With the flag flipped, the shell would never have stamped a frame and every package widget would have died at enforcement, silently and totally. Dormant only because the flag is off. Fixed to a boolean token compared `=== true`, with a regression test that renders the shell script, evaluates the baked expression, and shape-pins it (verified red against the old comparison).
- **F3:** `mintTicketsFor` no longer replaces a still-valid held ticket on layout re-sends (instances with >120 s of life are skipped; in-flight frames stamped just before a re-send — layout broadcasts fire per pointer-move during editor drags — survive), and design §6's lapse bootstrap is implemented: an unstamped `ready` is accepted only for an instance the server itself bound to the connection, only for the `ready` command, never for a stamped-but-invalid frame; the shell sends its synthetic ready unstamped when the held ticket has already expired. **F2:** the refresh-ready path is pinned (valid/invalid/expired refresh, no-session fall-through; the audit's verify-skipping mutation now fails three tests). **F4:** the shell holder's pending queue is capped at 32, `forget()` is wired into widget removal, `current()` returns a copy. **F6/F7/F8:** `drop()` prunes never-readied instances' held tickets; a WS-level test decodes a real minted ticket's claims; the host refresh branch is gated on `enforce`; mint call sites got try/catch discipline; design §6's frame shape is amended to the shipped array form. Binding suite 13 → 31 tests. Disclosed unpinned: the `layout.ts` timer-arming glue itself (the pure `refreshDelayMs` is pinned; the audit's minimum).
- **Verification:** builder gates + coordinator re-run — typecheck ×2 clean, lint 0 errors / 134 warnings, targeted 76/76, full suite 3242/3243 (sole failure the waived widget-registry timeout). PR #679 CI: all jobs green except the macOS test job, whose two failures were **both** standing waived flakes with job-log evidence (widget-registry `TimeoutError: Waiting failed: 30000ms exceeded`; rvc-runtime `TestTimeoutError: Test timed out in 20000ms`) — merged under the waived-flake rule, disclosed here. A WIP.md claim-row conflict with the SA-2 bookkeeping merge was resolved by hand en route.
- **Cost (binding meter):** V4 Pro $0.5587. SA wave Ollama total so far: $3.1097.
- **Next:** SA-3 (Flash) — page plumbing, document auth + the F5 presentation wiring, desk keyed URLs, Rotate UI, and the `SOCKET_AUTH_ENFORCED` flip as its final commit. SA-4 closes #627–#630.
- **Do not undo:** the §6 bootstrap's narrow shape (unstamped + `ready`-only + server-bound instance) is the designed lapse recovery, not a verification hole — widening it to other commands or to stamped-invalid frames would be. The >120 s skip in `mintTicketsFor` is what keeps the shell's exp − 60 s refresh timer effective; don't "simplify" it back to always-replace (that was F3).

---

## 2026-12-24 — Muse — SA-2: widget instance binding (PR #677 merged 568a816)

- **SA wave batch 2 of 4.** Package-widget instances are now bound to (connection, instance) with capability tickets, staged behind `SOCKET_AUTH_ENFORCED = false` — nothing enforces yet. Design §6/§8.
- **What changed:** `TicketSigner.mintWidgetTicket(inst, conn)` (widget scope, 3600 s). The server pre-mints per package instance when a layout frame is delivered to a layout client (and at layout connect), delivering a `widget-tickets` frame (`{type, tickets:[{instanceId, ticket, exp}]}` — `exp` rides because the shell cannot decode the opaque ticket; design §6's map-shaped pin is amended to the shipped array in SA-2F). `conn` is the server-assigned per-connection socket id. `WidgetHost.handleText` verifies a frame's stamp **before** locate/dispatch: presented ticket must equal the host's currently-held ticket for (client, instance), verify under the current signer, `widget` scope, matching `inst`/`conn`, unexpired — any failure drops the frame silently. The layout shell holds tickets in a pure holder closure (`src/shared/widget-ticket-shell.ts`) — never on `window`/DOM, never posted into the package iframe; up-frames queue until the ticket arrives, then stamp and relay in order; a timer at exp − 60 s sends a synthetic refresh-ready and the host re-mints without duplicating the widget load. Built-in widgets never enter `WidgetHost` (shell renders them natively), so the page-ticket ride-along needs no code. The widget document route reads `?ticket=`/`?doc=` and, while enforcing, serves a package document only with a valid widget ticket for the instance or a valid doc ticket (the check seam; audience tightening + presentation are SA-3's).
- **Ember audit: PASS WITH FIXES, no Blockers** (audit of record lands in SA-2F as `docs/design/socket-auth-ember-audit-sa2.md`). The same pass confirmed **all six SA-1F items CLOSED**, including the durable-write tmp fix. Five Majors, all pre-flip, landing in SA-2F (items 1–4) and SA-3 (item 5): **F1 — the `scTokenEnforce` baking/comparison type mismatch (baked boolean literal vs `=== "true"` string compare) means the shell's `enforced` could never be true; dormant only because the flag is off, it would have silently killed every package widget at the flip.** F2 refresh-ready unpinned (a verify-skipping mutation passed the suite). F3 re-mint-on-layout-resend invalidates in-flight frames + no lapse recovery (design §6's unstamped bootstrap unimplemented). F4 holder queue unbounded, no forget lifecycle. F5 document presentation must be custody-safe (never the held widget ticket in the iframe URL — SA-3 mints a per-instance doc credential instead).
- **Verification:** builder gates + coordinator re-run — typecheck ×2 clean, lint 0 errors / 134 warnings, targeted suites 58/58, full suite 3224/3225 with the sole failure the waived widget-registry browser timeout. 13 new tests in `tests/overlay-widget-binding.test.ts`. PR #677 CI all green (a WIP.md claim-row conflict with the SA-1F bookkeeping merge was resolved by hand en route — SA-2 row kept, stale SA-1F row dropped).
- **Cost (binding meter):** V4 Pro build $0.6722. Ember audit is Meta-account cash (unmetered). SA wave Ollama total so far: $1.9923.
- **Next:** SA-2F (audit fixes F1–F4 + F6/F7 pins), then SA-3 (page plumbing, document presentation per F5, and the flag flip as its final commit).
- **Do not undo:** stamp verification sits before locate/dispatch and requires the host's held ticket — the held-equality is what makes superseded tickets die at replacement; SA-2F's F3 change (don't replace a still-valid held ticket on layout re-send) refines *when* tickets are replaced, not the equality check.

---

## 2026-12-24 — Muse — SA-1F: Ember audit fixes + writeAtomically tmp-race fix (PR #675 merged ea39c58)

- **SA wave, post-SA-1 audit batch.** The commissioned Ember audit of the SA-1 ticket core returned **PASS WITH FIXES, no Blockers** (audit of record: `docs/design/socket-auth-ember-audit-sa1.md`). SA-1F landed all six required items: (1) the rotation write queue can no longer be poisoned by a failed write — serialized `then(run, run)` units, whole generate→persist→swap rotations, a failed initial persist is tracked and recovered persist-current-first (the audit's one Major code defect, F1/F8); (2) unknown ticket claims are **rejected**, not dropped (F5); (3) canonical ticket encoding — 1024-char cap, signature exactly 43 unpadded base64url chars, payload alphabet-checked before any HMAC (F6); (4) `redactProse` scrubs bare tickets and `ticket=`/`key=`/`doc=` values from prose error messages at the two server catches (F7); (5) the side-door × {wrong-scope, expired, bad-signature} matrix for all four routes + the 11-case claim-validation matrix (F2/F3); (6) canary strengthened to a real ticket + root secret across `Logger.lines` **and** a real log file, rotation pinned at upgrade level, push-refresh binding preservation pinned (F4). Should-fixes: `signingKey()` copy-on-return, claims-path `layout` trim, upgrade whitelist derived from `PATH_SCOPE`, and design §5 amended (failed-ticket attempts are silent by design — the Logger has no debug level).
- **CI finding folded in (run 51731708000, the #674 merge's ubuntu Coverage job): a real product defect, fixed in this PR.** fw6 failed with `ENOENT … chmod '…/overlay-auth.json.<pid>.tmp'` at `writeAtomically`. Root cause: the tmp name was `` `${file}.${process.pid}.tmp` `` — unique per process, not per write — so overlapping same-target writes shared one tmp path; the first rename removed it under the second writer (worse interleavings could truncate/rename a sibling's fsynced bytes). The fw6 trigger was its `afterEach` `rmSync` racing the store's fire-and-forget initial persist under coverage timing. Fix: unique tmp per write (counter + random suffix) in `src/shared/durable-write.ts`, a deterministic fake-`DiskOps` regression test (verified red against the pid-only name and green with the fix, independently by builder and coordinator), and fw6's teardown now awaits `flushDurableWrites()` before deleting dirs.
- **Verification:** builder gates + coordinator re-run on the final tree — typecheck ×2 clean, lint 0 errors / 134 warnings, targeted suites 76/76, full suite 3211/3212 with the sole failure the waived widget-registry browser timeout. PR #675 CI: all jobs green except the macOS test job, whose sole failure was the same waived widget-registry timeout (job-log evidence: `TimeoutError: Waiting failed: 30000ms exceeded`, 295/296 files passed) — merged under the standing waived-flake rule, disclosed here.
- **Cost (binding meter):** V4 Pro build $0.4920 + send-back 1 (CI fix) $0.1423 = $0.6343. SA wave Ollama total so far: $1.3201. Ember audits are Meta-account cash (unmetered).
- **Next:** SA-2 (widget instance binding), then its Ember audit (which also confirms SA-1F's items closed). The staging flag stays off until SA-3.
- **Do not undo:** `writeAtomically`'s per-write unique tmp names (all durable-write callers rely on the concurrency contract now, and the regression test pins it); the overlay store's queue contract (a failed unit rejects only its own caller — do not "simplify" it back to a bare `then` chain; that was audit F1).

---

## 2026-12-24 — Muse — SA-1: socket-auth server core (PR #673 merged c680830)

- **SA wave batch 1 of 4.** Design of record: `docs/design/socket-auth.md` (SA-0, Ember review verdict APPROVE WITH CHANGES, all 13 changes folded; review of record at `docs/design/socket-auth-ember-review.md`). Both docs reached main inside PR #673. Issues #627–#630 stay open; nothing enforces yet.
- **What changed:** `src/main/overlay-tickets.ts` — stateless HMAC capability tickets (`v1.<base64url claims>.<sig>`), scope enum + path→scope table, constant-time verify, pinned claim validation, TTLs 600 s socket / 3600 s doc / 3600 s widget. `src/main/overlay-auth.ts` — `OverlayAuthStore`: per-install overlay root secret in `overlay-auth.json` (0600 private-file patterns; deliberately separate from the MCP install secret so rotation can't churn media/source ids), hash-then-`timingSafeEqual` key verify, **write-then-swap** `rotate()`. `src/main/server.ts` — enforcement behind the module staging flag `SOCKET_AUTH_ENFORCED = false` (design §13): §5's pinned upgrade order (Host/Origin → whitelist → WS headers → ticket 401 → per-scope cap → global cap → 101), identity (`preset`/`editor`/`layoutId`) from verified claims only, per-scope caps (chat 8 / alerts 6 / tts 6 / events 4 / polls 4 / layout 8), push-refresh of live sockets' tickets before expiry, the §5 text-dispatch gate (`tts-done` only from `/ws/tts`, `overlay-hello` only from `/ws/alerts`), `dropAllClients()`, `checkSideDoor()`. `runtime-core.ts` wires the store's signer in (flag off) and adds the `rotateOverlayAuth()` seam (rotate + drop clients; desk trigger is SA-3). The four side-door POSTs (alerts done/log/connection, shoutout-clip DONE) check `checkSideDoor(req, "alerts")` first — 401 + no state change when enforcing, pass-through while the flag is off. Log discipline: the two audited URL-bearing log sites strip query strings; a canary test pins ticket/key strings out of the log.
- **Verification:** 16 new tests in `tests/overlay-socket-auth.test.ts` (401 matrix on all 8 paths, claims-vs-query identity, pinned order, caps, cross-scope text gate, push-refresh, side doors, rotation incl. restart-after-rotate, canary, flag-off). Builder gates + coordinator re-run on the final tree: typecheck ×2 clean, lint 0 errors / 134 warnings, targeted overlay suites 36/36, full suite 3194/3195 — sole failure the standing waived widget-registry browser timeout (isolated re-run: `TimeoutError: Waiting failed: 30000ms exceeded`). PR #673 CI: all checks green.
- **Coordinator audit caught one real defect pre-merge:** `pushRefresh` recorded the *new* expiry in `refreshSentForExp`, so refresh fired exactly once per connection and a live page's ticket went stale ~20 min into a stream. Send-back 1 (commit b2fd657) records the expiry the refresh was sent *for*, with a two-refresh regression test verified in both directions.
- **Cost (binding meter):** V4 Pro build $0.6127 + send-back $0.0731 = $0.6858. SA-0's Ember review is Meta-account cash (unmetered by tooling).
- **Next:** the commissioned Ember audit of the SA-1 ticket core, then SA-2 (widget instance binding). SA-3 flips the staging flag once pages present tickets; SA-4 removes it and closes #627–#630.
- **Do not undo:** with the flag off, the upgrade path preserves today's check order exactly (global cap before the whitelist) — the existing fw6 cap test pins it. The pinned §5 order applies only when enforcing. Per-scope caps sum to 36 < the global 40 by design (§7); the global cap is a backstop, not dead code to "fix".

---

## 2026-12-24 — Muse — v0.42.0 released (Highlights reliability fix #655 + Mac fixes #654/#665/#657)

- **Bump 53c61bb on main, tag v0.42.0 on the bump commit.** Same six-file bump shape as v0.41.0 (package.json, package-lock.json, packages/bot/package.json, .github/ISSUE_TEMPLATE/bug.yml, CHANGELOG.md, README.md — all README download rows moved to 0.42.0). Cut from main @ fece375, the Highlights wave's final tip (bookkeeping #671). Minor bump per Jay's ruling: the Highlights reliability fix and the Mac fixes ship next, ahead of the socket-auth wave.
- **Contents:** the Highlights reliability fix (#655, all four parts): HF-1 offline job time (PR #659 — speech env and pinned Whisper model resolve at setup with progress; a job start asserts both and fails immediately and visibly; the helper loads local-only), HF-2 supervised helper (PR #663, V4 Pro — chunk progress, one respawn on untyped death, 300s chunking with resume-from-chunk), HF-3 job-record audit and reconcile (PR #668 — an interrupted job names the step it stopped at; readActiveJob seam left for #640), HF-4 signals-only degradation (PR #670 — {stalled, model, env} failures degrade to a marked signals-only run through manifest, candidates, and UI). Also #654 (PR #656 — the synthesizeLine() temp-dir sweep is throttled and non-blocking; the character-voices root cause), #665 (PR #666 — writeAtomically retries transient renames), and #657 (PR #661 — test-suite temp reaper; repo hygiene). Wave gates at the cut tip: typecheck ×2 clean, lint 0 errors / 134 baseline warnings, suite 3,178/3,179 with the sole failure the waived widget-registry flake.
- **Release run 51715978787: all five jobs success on the first attempt** (gate, appimage, windows, macos, publish) — no re-runs, no flakes to disclose. The gate job ran the full suite on the tagged commit green, character-voices included. Release published, not a draft, marked latest: https://github.com/jay-conquers/stream-cleric/releases/tag/v0.42.0
- **Artifact-verified:** AppImage sha256 three-way match — CI artifact (run 51715978787, release-linux) = downloaded release asset = SHA256SUMS.txt: 17f7941aab09d65effd75147af0436ef85317d88fcfc0589e1714c95973147a4. All assets present (AppImage, win exe, mac dmg, SHA256SUMS.txt, latest.yml, latest-linux.yml).
- **Release body:** set by edit after publish to the CHANGELOG 0.42.0 prose.
- **Next:** the SA wave (socket-auth Option C, hard break) owns the #627–#630 remainders and is the remaining precondition for the hosted delta pass; #633 (Highlights AI preferences) and #640 (close-guard, its readActiveJob seam now in place) follow.

---

## 2026-12-24 — Muse — #655 HF-4: signals-only degradation (PR #670 merged). HIGHLIGHTS RELIABILITY WAVE COMPLETE.

- **PR #670 merged (6961311).** Highlights reliability wave (#655), batch 4 of 4 — the wave is complete; #655 is closed by this entry's companion comment. When transcription cannot run on the machine but the run's own activity signals are usable, the run now degrades to an honestly marked signals-only candidate list instead of dying with nothing.
- **What changed:** `StepError` carries the helper's typed failure `code` (never derived from message text); HF-1's setup assertions carry `env`/`model` the same way. The degrade set is exactly `stalled`, `model`, `env` — `audio`/`unsafe`/`internal`/`protocol` never degrade, and neither does `busy` (transient). On an unavailable code with a signals file that parses and overlaps the recording: the transcribe step ends done with detail "Skipped: transcription unavailable — signals only.", `transcript.json` is written as `{ segments: [], noTranscript: true }`, the manifest gains `noTranscript: true` (round-trips through parse/view), `candidates.json` carries the flag, and the success summary names the degradation (the quiet-run summary is unchanged when there are also no candidates). No usable signals → the original failure stands. A degraded run's transcribe step is done, so Retry does not re-attempt transcription for it; fixing setup and starting a fresh run is the path back (comment at the branch). The empty-transcript path is test-proven through shortlist, snap, and the review render; the run card and review header badge "No transcript — built from activity signals".
- **Verification:** builder gates plus coordinator re-run on the final tree — typecheck ×2 clean, lint 0 errors / 134 warnings (base), targeted suites 114/114, full suite 3,178/3,179 with the sole failure being the standing widget-registry browser-timeout flake, named in the log (the builder's run matched). PR CI: **all checks green, no flakes**. 11 new tests: the degrade, env-code carriage, no-signals and non-overlap refusals, the `audio` no-degrade case, retry semantics, and the downstream shortlist/snap/render paths.
- **Model/cost:** Flash (ollama-cloud/deepseek-v4.1-flash) via OpenCode, one run, **$0.08** at the Ollama binding meter ($155.5234 → $155.44826). Session `ses_d54e4b5a3ffeHYDNOmNKVV2ixD`. Run report: `RUN-REPORT-HF-4.md`.
- **Wave totals (#655, all four batches):** HF-1 $0.24 (Flash, PR #659) · HF-2 $0.48 (V4 Pro, PR #663) · HF-3 $0.09 (Flash, PR #668) · HF-4 $0.08 (Flash, PR #670) = **$0.89** at the binding meter ($156.33513 → $155.44826), zero send-backs. Main also carries the wave's two companions: the #654 speech fix (PR #656) and the #666 durable-write hardening (from the #665 investigation). **Next:** v0.42.0 is cut from main @ 6961311 (plus this bookkeeping) by a separate release agent; the SA wave follows v0.42.0. Jay's end-to-end proof is still owed on the real machine: with transcription set up in Settings, the next stream's highlights job should transcribe locally with visible chunk progress.

---

## 2026-12-24 — Muse — #655 HF-3: job-record audit, restart pinning, readActiveJob seam (PR #668 merged)

- **PR #668 merged (c870ff8).** Highlights reliability wave (#655), batch 3 of 4. An audit batch: the persisted job record chain — record → restart reconcile → page surfacing → resume — was largely built by #447/HF-1/HF-2; HF-3 proved it end to end, pinned it with tests, fixed the one gap found, and added the seam #640 will consume.
- **Audit outcome:** record completeness and restart reconcile were found as-is and are now pinned — including a genuine restart test (abandon mid-transcribe → fresh store/index/runner over the same root → forced reconcile → `interrupted` → retry succeeds reusing persisted chunks) and a structural test that startup reconcile is kicked off before any highlights handler is registered. One gap fixed: the interrupted note on the Highlights page now names the step it stopped at ("It stopped at the transcribing step.", from `report.failedStep`). New module `src/main/highlights/job-state.ts`: `readActiveJob(runsRoot, index)` — a pure read (no writes, no reconcile, no service construction) over the same sources the page uses; an index-terminal run counts as finished even if its manifest lagged. Nothing imports it yet; #640 is the consumer, and no close handling was built. Kept deliberately: an interrupted run's in-flight step stays `running` with no `endedAt` (the #447 shape; the report timestamps the run's end).
- **Base note:** the branch was rebased onto main @ bdb4598 before merge so it builds on the #666 durable-write hardening (transient-rename retries in `writeAtomically`, from the #665 investigation); HF-3's record chain is pinned against the hardened writer, and the run report carries a coordinator addendum recording the rebase. Design assumption updated: a manifest write is retried-not-guaranteed at the rename.
- **Verification:** builder gates (3,164/3,164 on its qualifying run; one of its three runs had a single failure whose name was lost to output filtering and did not reproduce — disclosed in the run report, not claimed as a flake) plus coordinator re-run on the rebased tree — typecheck ×2 clean, lint 0 errors / 134 warnings (base), targeted suites 88/88 (incl. the #666 durable-write tests), full suite 3,167/3,168 with the sole failure being the standing widget-registry browser-timeout flake, named in the log. PR CI: **all checks green, no flakes**.
- **Model/cost:** Flash (ollama-cloud/deepseek-v4.1-flash) via OpenCode, one run, **$0.09** at the Ollama binding meter ($155.61595 → $155.5234). Session `ses_d550a230fffeKVN6rlo9PF8BCL`. Run report: `RUN-REPORT-HF-3.md`.
- **Next:** HF-4 (signals-only degradation) completes the wave; v0.42.0 follows with the #654 fix (PR #656) and the #666 hardening already on main.

---

## 2026-12-24 — Muse — #655 HF-2: supervised helper — progress, one respawn, chunked resume (PR #663 merged)

- **PR #663 merged (60bf220).** Highlights reliability wave (#655), batch 2 of 4. HF-1 made job time offline; HF-2 makes a dying or stalled transcription visible, self-healing once, and resumable instead of restarting from zero.
- **What changed:** the Python helper emits transcribe-phase progress lines (one before the segment loop, then throttled to one per 2s) carrying `doneSec`/`totalSec`, and caches the loaded `WhisperModel` across ops in one process (`--fetch-model` still constructs its own, outside the cache). The TS helper splits liveness from startup: in-request reads use `WHISPER_LIVENESS_MS` (120s) instead of the cold-start wait; a request that dies without a typed result (stall or exit) drops its session and is re-issued **once** on a fresh session; a second untyped death returns the new `stalled` code (stall, stderr tail as detail) or the existing `internal` failure (exit). Typed results are never retried; the #465 drop-on-failure rule stands. One narrowing vs the batch brief, named in `RUN-REPORT-HF-2.md`: an abort/close during the read is not a respawn case. The runner transcribes in 300s chunks of the prepared WAV: each finished chunk persists `transcript-chunk-<i>.json` with absolute segment/word times, an existing parseable chunk file is reused at step start, so `retryStep` after a mid-transcription failure transcribes only the missing chunks; progress lands on the step detail ("Transcribing chunk n of N"). `transcript.json` keeps its previous shape; scan/shortlist untouched. The runner now takes the service's log: run started, step started/done/failed (with reason), run finished, retry started — no transcript text.
- **Verification:** builder gates plus coordinator re-run on the final tree — typecheck ×2 clean, lint 0 errors / 134 warnings (base), targeted suites 48/48, full suite **3,152/3,152 (293/293 files)**. New tests: helper respawn/stalled/typed-no-retry/progress (+4 TS), Python progress + model cache (+2), runner 3-chunk stall → visible failure → resume-only-missing-chunk + transition logs (+3). PR CI: all jobs green except macOS typecheck+test, whose only failures were the two standing waived flakes (rvc-runtime download-progress, widget-registry browser timeout), verified from the job log; merged under the flake rule with this disclosure. The builder's own full run had the widget-registry flake as its sole failure; it passed in the coordinator's run.
- **Model/cost:** V4 Pro (ollama-cloud/deepseek-v4-pro) via OpenCode, one run, **$0.48** at the Ollama binding meter ($156.0977 → $155.61595). Pre-justified for this batch: concurrency/lifecycle plumbing across the helper boundary. Session `ses_d55305d7fffeU0oenm0ssyLVxK`. Run report: `RUN-REPORT-HF-2.md`.
- **Next:** HF-3 (persisted job-record audit + the `readActiveJob` seam for #640), then HF-4 (signals-only degradation). The wave ships in v0.42.0 alongside the #654 fix (PR #656, already merged).

---

## 2026-12-24 — Muse — #665 fixed: durable-write rename retry + agent-runtime test teardown (PR #666 merged)

- **PR #666 merged (c69acd9). Issue #665 CLOSED.** Two fixes from the investigation of main run 51703565893 (the #662 docs-only merge that failed macOS and Windows in the highlights area):
  - `writeAtomically` (`src/shared/durable-write.ts`) now retries the rename on transient codes (ENOENT/EPERM/EACCES/EBUSY) — 3 retries at 25/75/225 ms, then reports the last error; non-transient codes fail at once and the happy-path DiskOps call sequence is unchanged. Four deterministic regression tests through the fake-ops seam (ENOENT-once and EPERM-twice recover, always-ENOENT rejects after exactly 4 attempts, EINVAL never retries); sabotage-verified red on base (3 of 4 — the EINVAL behavior pin passes on both, as intended).
  - `tests/mcp-highlights-agent.test.ts` now tracks the two Runtimes its "the app's own save un-parks" tests construct and stops them first in `afterEach` (`Runtime.stop()` flushes durable writes and the log), closing the teardown race behind the macOS ENOTEMPTY.
- **Investigation verdicts:** (1) Windows — the `job.json` lane write's `chmod(tmp)` succeeded and its `rename` failed ENOENT a moment later, losing the manifest write (hence cancel's "That run could not be found"). Code reading rules out a concurrent in-process writer: per-file lanes serialize writes, the tmp name is per file+pid, the store root is a unique mkdtemp per test, and the creation write precedes every other write to that file. The tmp vanished to an actor outside the write path — the transient OS/filter-driver class on Windows runners. The defect in our control was zero tolerance for that transient; now fixed. **Flag for the Highlights wave: this is the exact path HF-3's persisted job record is built on (job-store → enqueueDurableWrite → writeAtomically); a transient rename failure previously meant a silently lost manifest write.** (2) macOS — an unstopped Runtime's async logger appending into `<dir>/logs/` during the test's `rmSync` teardown; fixed at the source by stopping the Runtimes. (3) The #657 temp reaper is CLEARED for both failures: both dirs are unique-suffix mkdtemp dirs seconds old, and the reaper only removes whole top-level `cleric-*` dirs over 1 hour old, once, at global setup. (Recorded caveat, not this incident: directory-mtime staleness is blunt for long-lived dirs with only deep-file activity.)
- **Reproduction attempts (pre-fix):** `tests/highlights-job.test.ts` 80 consecutive runs (40 under 8-core busy load) and `tests/mcp-highlights-agent.test.ts` 20 runs (12 under load) — all passing on the Mac; a 400-iteration Logger-vs-rmSync micro-repro produced 0 hits (sub-millisecond window: at most one append in flight, which must straddle the unlink→rmdir gap under load). CI history: the three failed main runs before this one were the documented widget-registry / rvc-runtime flakes only — no prior occurrence of either signature in the sampled window.
- **Verification (coordinator re-run):** typecheck ×2 clean; lint 0 errors / 134 warnings (baseline unchanged); targeted files 100/100; local full suite 3,149/3,150 — sole failure the documented widget-registry browser-timeout flake under load, verified from the log. PR CI: windows, ubuntu, appimage, NSIS, and DMG jobs all green (windows is the platform that caught the original failure); the macOS job's sole failure was the same widget-registry flake, verified from its job log; merged under the standing flake rule with this disclosure.
- **Model/cost:** Flash (ollama-cloud/deepseek-v4.1-flash) via OpenCode, one run, no send-backs. Binding meter across the whole investigation window: $155.61595 → $155.5234 ($0.09 total movement, shared with the Highlights wave running concurrently — the single small Flash build is only part of it). Run report: `RUN-REPORT-665.md`.
- **Next:** nothing outstanding on #665. The fix is on main and rides v0.42.0 when it is cut.

---

## 2026-12-24 — Muse — #657 fixed: leaked cleric-* test temp dirs are now reaped at every suite start (PR #661 merged)

- **PR #661 merged (c6db275). Issue #657 CLOSED.** New `tests/temp-reaper.ts` (`reapStaleClericTempDirs`) plus `tests/global-setup-temp-reaper.ts`, wired by one `globalSetup` line in `vitest.config.ts` (the mutation config inherits it via merge; the standalone live config is untouched). At every suite start the reaper removes `cleric-*` directories in `os.tmpdir()` older than 1 hour: exact-prefix only, real directories only (lstat, symlinks never followed), capped at 50,000 deletions and a 30s soft budget per pass, and it never throws. A CI-only prune step was weighed and rejected — local/coordinator runs on the shared Mac are the heavy leakers, and the global setup covers every suite run on any machine.
- **Root cause:** ~158 `mkdtemp` call sites across ~140 test files create `cleric-*` dirs; tests that finish cleanly remove them in teardown, but a killed Vitest worker (CI timeout, coordinator kill, interrupted run) never runs teardown, and nothing ever reaped the result — 557,451 dirs by Dec 24 (the backlog behind #654). Production creates no `cleric-*` dirs in the shared temp root (its temp files are `stream-cleric-tts-*.wav`, owned by the product sweepers), so the prefix discipline can never touch a running app; the 1-hour age bound means a concurrent suite's dirs are untouchable (a live test's dir is minutes old at most).
- **Safety proof:** `tests/temp-reaper.test.ts` plants a stale `cleric-*` dir, a fresh one, a stale foreign dir, and a stale `cleric-*` file in a sandbox root — exactly the stale dir is reaped (summary reaped = 1).
- **Measured on the Mac runner:** before — 42,661 total temp entries, 33,129 `cleric-*`, 4,865 stale (>1h) dirs, readdir 172ms. After several suite starts — stale (>1h) `cleric-*` dirs **0**, total entries 36,864 (the rest is <1h-old active work that ages out and is reaped by later runs), readdir **30ms**. A standalone verification pass reaped exactly the 1,946 stale dirs an independent probe counted, in 1.4s, uncapped; PR #661's own macOS CI shows the reaper firing at suite start. Accumulation is now bounded by ~1 hour of leak instead of growing for months.
- **Verification (coordinator re-run):** typecheck x2 clean; lint 0 errors / 134 warnings (baseline unchanged); new test 3/3 targeted runs; local full suite 3,115/3,116 and PR CI the same shape — the sole failure both times was the documented widget-registry browser-timeout flake under load, verified from the job logs, and the PR was merged under the standing flake rule with this disclosure.
- **Model/cost:** Flash (ollama-cloud/deepseek-v4.1-flash) via OpenCode, one run, no send-backs, **$0.17** at the Ollama binding meter ($156.0977 → $155.92988). Run log: `657-run1.log` in the Mac home directory.
- **Next:** nothing outstanding on #657. The #654 fix and this fix are both v0.42.0 components per Jay's Dec 24 queue ruling.

---

## 2026-12-24 — Muse — #655 HF-1: no network at job time (PR #659 merged)

- **PR #659 merged (ec35cec).** Highlights reliability wave (#655), batch 1 of 4. Root cause was confirmed on the issue before building: the transcribe path resolved the Python environment and the whisper model at job time, online and unauthenticated; on Dec 24 the model download stalled under HF throttling, the helper was killed as "stopped answering", and the run failed with a misleading reason.
- **What changed:** job time is fully offline — `helperEnv()` gains `HF_HUB_OFFLINE=1`, the Python transcribe path loads with `local_files_only=True`, and the `model` failure sentence is now "could not be loaded from this computer" in both the TS fallback and Python's `ModelProblem`. The runner asserts instead of provisioning: new `whisperModelPresent(root, model)` answers from the local HF cache layout (refs/main → snapshot `model.bin`, inside-root, ≥50 MiB); the transcribe step fails immediately with a sentence naming transcription setup when the environment or model is missing. Setup lives in the service: `transcriptionSetupState()` / `setupTranscription()` install the pinned environment, then fetch the selected model only when absent (the helper script's new `--fetch-model` mode via `whisper-fetch.ts` — the feature's only network path; success requires the done line + exit 0, and presence is re-verified after), with progress the settings row polls. Optional HF token mirrors the Ask keys pattern: `whisper-keys.json` (private durable write, on the secret-file lists); the renderer only ever sees `hasToken`, and the value is redacted from fetch failure sentences. No new AppSettings key. Settings UI: a transcription setup row in Highlights → Advanced — Transcription (Ready / Not set up / Setting up… / Failed: reason, setup button, token field whose value is never rendered back). Four new window IPC channels (217 → 221). Deviations from the batch brief, all named in `RUN-REPORT-HF-1.md`: the `WhisperProvisioner` seam dropped `ensureInstalled` (the runner never calls it now), and no MCP/desk method was added for setup (a local user-initiated action; the renderer path is wired).
- **Verification:** builder gates plus coordinator re-run on the final tree — typecheck ×2 clean, lint 0 errors / 134 warnings (base count), full suite **3,144/3,144 (293/293 files)**. 30 new vitest tests + a Python suite that runs the real helper against a stub `faster_whisper` recording its kwargs (transcribe passes `local_files_only=True`, fetch passes False). PR CI: all jobs green including macOS. Disclosure: the builder's own final full run had one failure in `tests/widget-registry.test.ts` (browser timeout, standing waived flake) — verified failing identically on pristine main @ 3c5c9cd on this machine, and green in the coordinator's full run and in isolation.
- **Model/cost:** Flash (ollama-cloud/deepseek-v4.1-flash) via OpenCode, one run, **$0.24** at the Ollama binding meter ($156.33513 → $156.0977). Session `ses_d5558db25ffeF3P8fqAI5zNkkj`. Run report: `RUN-REPORT-HF-1.md`.
- **Next:** HF-2 (supervised helper: progress during transcription, one respawn, chunked resume, stage-transition logging), then HF-3 (job-record surfacing + #640 seam) and HF-4 (signals-only degradation). The wave ships in v0.42.0 alongside the #654 fix (PR #656, already merged).

---

## 2026-12-24 — Muse — #654 investigated and fixed: the character-voices "flake" was a temp-dir sweep on the speech hot path (PR #656 merged)

- **PR #656 merged (a30269d). Issue #654 CLOSED.** `synthesizeLine` (`src/main/tts/speak.ts`) no longer awaits `sweepLeftoverSpeechWavs()` on every line; the sweep now runs throttled (at most once per 5 minutes per process) and in the background, and the sweep function itself is unchanged. New proving test in `tests/tts-speak.test.ts` (64 stale wavs observed still present while synthesis runs; the background sweep still deletes them) plus a `resetSpeechSweepClockForTests` seam in the `setSpeechProcessRunner` style.
- **Investigation verdict: the preview fallback was never broken.** Instrumented copy of the test on the Mac runner under load: the fallback completed at **58,698ms** with the awaited sweep in place, **100ms** with it disabled. Root cause pair: (1) the awaited full `readdir(os.tmpdir())` on the speech hot path — a real production latency bug on any machine with a bloated temp dir; (2) the runner temp dir held **565,197 entries, 557,451 of them leaked `cleric-*` test mkdtemp dirs** (one readdir measured 3.5s). One-time cleanup Dec 24: 565,197 → 24,950 entries, readdir ~20ms. A durable prune is tracked as **#657**. This closes the open investigation noted in the v0.41.0 entry below.
- **Verification (coordinator re-run):** typecheck x2 clean; lint 0 errors / 134 warnings; targeted tts-speak + character-voices 62/62 three times; the preview test passed in **129ms** under 8 busy loops saturating all cores; the proving test verified red on base by assertion (`expected +0 to be 64`), and the character-voices test verified still red when the fallback note is deliberately broken (sabotage check, restored). Two post-cleanup local full suites: 3,114/3,115 each (documented widget-registry flake only). PR CI: all jobs green including macOS. Disclosure: the first CI attempt failed the proving test itself — the original 2,000-file version timed out at 20s on the loaded runner — and the same job also hit the documented rvc-runtime timeout; the test was cut to 64 files in a coordinator fixup, re-verified red/green, and CI passed on the repush.
- **Model/cost:** Flash (ollama-cloud/deepseek-v4.1-flash) via OpenCode, two runs (build + fixup), **$0.29 total** at the Ollama binding meter. Sessions `ses_d55704690ffeonfT8987HFneog`, `ses_d554c6e00ffejD1Fs8oueQYF50`. Run report: `RUN-REPORT-CV-654.md`.
- **Next:** this fix is a **v0.42.0** component per the Dec 24 queue ruling from Jay, alongside the Highlights reliability wave; the SA wave follows v0.42.0.

---

## 2026-12-24 — Muse — v0.41.0 released (adversarial-pass fix wave, FW-2 through FW-8)

- **Bump 9cacbd1 on main, tag v0.41.0 on the bump commit.** Same six-file bump shape as v0.40.2 (package.json, package-lock.json, packages/bot/package.json, .github/ISSUE_TEMPLATE/bug.yml, CHANGELOG.md, README.md — all README download rows moved to 0.41.0). Cut from main @ 2722714, the fix wave's final tip (bookkeeping #652). Staged release per Jay's ruling: v0.40.2 carried FW-1 alone; v0.41.0 carries the rest of the fix wave. The fresh release clone was approved by Jay after the first release agent stopped at the runtime clone gate.
- **Contents:** FW-2 through FW-8 of the adversarial-pass fix wave (#602) — confirmation fidelity (#613, #614, #609, #615, #625), Highlights integrity (#611), live-class reach (#612, #626 — ask_test behind the speech grant per Jay's ruling (a) — #610), audit completeness and gating (#617-#622, audit_recent behind the safety grant per Jay's ruling), overlay-socket desktop halves (#627, #629, #630 — those issues stay OPEN, annotated for the SA wave), consent copy and stragglers (#616, #623, #624, #631, #632), and the FW-8 closeout claims corrections. 22 of the pass's 26 findings are closed; the remaining four are the socket-auth items. Coordinator gates at the cut tip: typecheck x2 clean, lint 0 errors / 134 baseline warnings, suite 3,114/3,114 locally.
- **Release run 51691344863: all five jobs success on the first attempt** (gate, appimage, windows, macos, publish) — no re-runs, no flakes to disclose. Release published, not a draft, marked latest: https://github.com/jay-conquers/stream-cleric/releases/tag/v0.41.0
- **Artifact-verified:** AppImage sha256 three-way match — CI artifact (run 51691344863, release-linux) = downloaded release asset = SHA256SUMS.txt: 361124daef17c6a2ac5503380c62f07dcd0a192af11be8b312ac920bde25a050. All assets present (AppImage, win exe, mac dmg, SHA256SUMS.txt, latest.yml, latest-linux.yml).
- **Release body:** set by edit after publish to the CHANGELOG 0.41.0 prose.
- **Flake note:** the character-voices timing failure did not occur in this release run. It remains under separate investigation (four consecutive sole-failure macOS runs on main earlier today; passes in isolation and in idle local runs).
- **Next:** the SA wave (socket-auth Option C, hard break) owns the #627-#630 remainders and is the remaining precondition for the hosted delta pass; #633 (Highlights AI preferences) builds alongside SA planning.

---

## 2026-12-24 — Muse — Fix wave FW-8: closeout — register sweep verified, claims re-read corrected (PR #651 merged). FIX WAVE COMPLETE.

- **PR #651 merged (01c2fce).** Fix wave batch FW-8 (register #602), the final batch. No issues closed by this PR — the sweep certifies the register's end state.
- **Register sweep (verified against run reports, HANDOFF entries, merge commits, and the live tracker):** **22 closed by fix** — #607, #608 (FW-1, PR #634) · #609, #613, #614, #615, #625 (FW-2, PR #638) · #611 (FW-3, PR #641) · #610, #612, #626 (FW-4, PR #643) · #617–#622 (FW-5, PR #645) · #616, #623, #624, #631, #632 (FW-7, PR #649). **4 open + annotated for the SA wave** — #627, #628, #629, #630 (FW-6 desktop halves, PR #647; each annotated naming the SA wave — Option C capability tickets, hard break — as its destination). 26 of 26 accounted for; no discrepancies in the repo record.
- **Claims re-read (verdict memo call (a), in-repo halves) — corrections on all three surfaces, copy-only:** seven Settings category details completed against the policy maps (unnamed gated reads and always-on powers now named; chat-as-self named under Channel; the Highlights detail carries the #611 caveat — thumbnails generate **before approval**); `MCP_ACT_WARNING`'s one still-unnamed no-dialog power (`alert_clear`) restored — the string sits at exactly 600/600 chars, pinned by test; Highlights approval language corrected in the tool description, README, and design doc (generation refused once approved/rendered; approval freezes the generated thumbnails; reject-to-draft reopens), and the FW-5 copy drift repaired (three grant-gated reads, incl. the audit log under Safety, in README + design doc). Surfaces verified accurate as shipped are listed in `RUN-REPORT-FW-8.md` and left unchanged. One observation recorded for a future polish pass (not a defect): the app's Generate-thumbnails button stays visible after approval; the service refuses with the correct sentence.
- **Model/cost:** Flash via OpenCode, one run, no send-backs, no HOLDs, **$0.14** at Ollama's binding meter ($156.52534 → $156.3808). Session `ses_d55a40145ffeWTVSqcxZBSqNkH`. Run report: `RUN-REPORT-FW-8.md`. **Wave total: $20.36 at the binding meter across FW-1…FW-8, zero send-backs** (plus the FW-6 Ember split review, $0.0006 OpenCode-reported).
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 134 warnings; targeted suites 249/249; full suite **3,114/3,114 fully green**. CI on #651: ubuntu/windows green; the macOS job failed twice on the timing flakes only (attempt 1: character-voices + rvc-runtime + widget-registry; attempt 2: character-voices + widget-registry — verified from both job logs, nothing else failed) and was merged under the waived-flake rule with this disclosure; CodeRabbit still pending at merge (triage-only).
- **The fix wave is complete.** Remaining from the register: the SA wave (socket-auth redesign, Option C, hard break) owns #627–#630's remainders and is the precondition for the hosted delta pass. v0.41.0 is cut from main by the main chat.

---
## 2026-12-24 — Muse — Fix wave FW-7: claims & scrubbing, #616/#623/#624/#631/#632 fixed (PR #649 merged)

- **PR #649 merged (13a2f03).** Issues #616, #623, #624, #631, #632 CLOSED by the PR. Fix wave batch FW-7 (register #602).
- **What shipped:** (#616, copy only — no class/gating change) the Settings category details now match the shipped class reality: live powers are described as always on for any token in the categories that list them, each toggle lists the guarded powers it actually covers, Deletes names highlights-run discard, and Speech keeps FW-4's `ask_test` line; `MCP_ACT_WARNING` names every no-dialog power again (panic, pause/resume, skip, marker, layouts/scenes, Ask-profile deletion, chat-as-self distinguished) at 597/600 chars with a name-by-name test. (#623) client-facing MCP errors pass through one scrubbed exit (`redactError` + `scrubPublicText`) — a dead bot/TTS service reports unreachable without leaking its origin/base URL. (#624) `scrubPublicText` removes punctuation-attached absolute paths and extension-bearing relative paths; prose (dates, fractions, `and/or`, versions) survives; uncovered forms stated in the run report. (#631) media/source ids are `HMAC-SHA256` under a per-install secret (32 random bytes in the private `mcp.json`, 0600; never in public state/logs/audit/diagnostics) — the path-confirmation oracle is closed; ids stay stable per install. (#632) `/health` returns a fresh challenge + per-token proofs (`HMAC-SHA256` keyed by the token's SHA-256 digest); the stdio shim verifies a proof in constant time before sending its bearer and refuses a right-name squatter with a clear stderr message.
- **Evidence:** probes fail on base e5a4e43 (10/12 in the new suite — 2 controls — plus both new squatter cases in `tests/mcp-stdio.test.ts`); all green on the branch.
- **Model/cost:** Flash via OpenCode, one run, no send-backs, **$0.17** at Ollama's binding meter ($156.69717 → $156.52534). Session `ses_d55c03eacffeB4KKkBaxP5rl6S`. Run report: `RUN-REPORT-FW-7.md`.
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 134 warnings (the builder's mid-run 135 did not reproduce on the committed tree); targeted suites 163/163; full suite **3,113/3,113 fully green**. CI: ubuntu + macOS green pre-merge; windows typecheck/test + NSIS confirmed green post-merge (the merge landed while the windows job was still pending — the repo does not block on it); CodeRabbit's status check failed post-merge (triage-only, as on prior batches).
- **Carried disclosure:** bookkeeping PR #648's macOS Test step failed and the failing test was not identifiable from the job log; the PR was docs-only over code that passed macOS CI on #647's re-run, and FW-7's full local + CI runs over the same code were green.
- **Next:** FW-8 closeout — register sweep (#607–#632), claims re-read for the in-repo halves, summary on #602, wave completion report; then v0.41.0 is cut from main by the main chat.

---
## 2026-12-24 — Muse — Fix wave FW-6: overlay socket desktop halves (PR #647 merged); #627–#630 stay OPEN for the SA wave

- **PR #647 merged (e28b3ec).** No issues closed by this batch, by design: #627, #628, #629, #630 each carry a coordinator annotation naming the destination — **the SA wave** (socket-auth redesign commissioned Dec 24, 2026: Option C capability tickets, hard-break migration, tickets for installed package widgets with built-ins under the page ticket). Note: GitHub auto-closed #627 at the merge; the coordinator reopened it the same hour — its annotation stands and the issue is OPEN.
- **Split review first (Ember, session `ses_d55d9a58bffe2PiDRC44lzVFUy`, $0.0006 OpenCode-reported):** `FW6-SPLIT-REVIEW.md` (carried in the PR) verified per item that the desktop halves change nothing a genuine overlay page must send, and corrected the split twice in the builder's favor: the alerts and shoutout done-signal legs already enforce active-id matching (pins only, no rebuild), and the overlay server is hand-rolled (no `ws` library). #628 and #629 item 2 confirmed wholly SA.
- **What shipped:** (#627 data half) the `/ws` + `/ws/chat` snapshot and live chat frames carry only the redacted `{id, platform, displayName, text, timestamp}` shape; live chat, `chat-delete`, and `chat-clear` broadcasts are scoped to the chat paths (both aliases). (#629) `BuiltinSpeech.done()` no longer treats an empty id as a wildcard release; the alerts/shoutout id-matching is pinned by regression tests; a valid matching-hash `overlay-hello` clears the `staleOverlay` latch. (#630 liveness half) protocol-level ping/pong reaping in the overlay server (opcode `0x9`, unref'd 30s interval, close-cleanup frees `MAX_CLIENTS` slots) — a protocol-compliant auto-ponging client can still hold a slot; per-identity/per-path limits are SA's.
- **Evidence:** `tests/fw6-overlay-desktop.test.ts` — 6 fail on base b8a6d36 at the findings' assertions (the 7th, the alerts pin, already passed on base, as the review predicted); 27 existing `speech.done("")` harness call sites updated to the speaking line's real id.
- **Model/cost:** Flash build via OpenCode, one run, no send-backs, no HOLDs, **$0.07** at Ollama's binding meter ($156.7676 → $156.69717). Session `ses_d55d58cc2ffe3pKcaamhbKX5bk`. Run report: `RUN-REPORT-FW-6.md`.
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 134 warnings; targeted suites 85/85; full suite 3,097/3,099 (waived widget-registry + a kick-relay timing failure that passes 8/8 in isolation and does not touch the overlay server — disclosed load flake). CI: macOS job failed once on the character-voices timing flake only (verified in the job log), passed on re-run; all other jobs green (CodeRabbit still pending at merge — triage-only).
- **Next:** FW-7 (claims & scrubbing: #616, #623, #624, #631, #632, Flash).

---
## 2026-12-24 — Muse — Fix wave FW-5: audit completeness, gating, and integrity, #617–#622 fixed (PR #645 merged)

- **PR #645 merged (60e909e).** Issues #617, #618, #619, #620, #621, #622 CLOSED by the PR. Fix wave batch FW-5 (register #602).
- **What shipped:** (#617) the `/api/chat/recent` route read is recorded in the guard in the same shape as the MCP `chat_recent` read, and the route + handler now share one rate-limit instance (they were separate — double-rate reads); the audited-read list grew from three to five (`unban_requests_list`, `ask_pending`); Ask question pushes record one entry per push. (#618, Jay's ruling) `audit_recent` sits behind the existing **safety** category — hidden from ungranted tokens, refused on the read path's re-check — and a granted call is itself recorded as an ordinary entry (not audited-read class, so it cannot self-efface). (#619) ungranted guarded / unknown tool calls spend the guarded bucket and record a row; failed sensitive reads record with their error; `runWrite` preflight throws record as error rows; pre-auth refusals (no-token, batch, oversize) record as **counted summaries** — one coalesced entry per refusal kind, updated in place, so a flood cannot write the log it probes. (#620) truncation is explicit: caps raised to the largest accepted call (strings 20,000 / arrays 200) with marked excerpts + true lengths beyond; `actions_panic`/`actions_set_enabled` record before/after for the global enabled flag; `before: null` now means only "did not exist" — a failed snapshot records `{ unavailable: true }`. (#621) entries carry a monotonic `seq`; the audit file persists an `evicted` count and `exportJson` carries `evicted` + the sequence range (ring size and trim policy unchanged). (#622) recorded args get `redactText` at record time like errors already did; the diagnostics exemption for the audit section stays with the reason documented in the module (args redacted at source by construction, shown by test; the generic `redactDeep` pass would blank the audit's non-secret session correlation ids).
- **Evidence:** `tests/fw5-audit-integrity.test.ts` — 18 tests, 18/18 fail on base a4e8a19, 18/18 on the branch. Sixteen pinned expectations updated, each traced to its finding in `RUN-REPORT-FW-5.md`.
- **Model/cost:** DeepSeek V4 Pro via OpenCode, one run, no send-backs, **$2.09** at Ollama's binding meter ($158.86133 → $156.7676). Session `ses_d55fedc36ffeHKaEBwX36EbeRH`. Run report: `RUN-REPORT-FW-5.md`.
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 134 warnings; targeted suites 82/82; full suite **3,091/3,091 fully green**. CI: macOS job failed once on the character-voices timing flake only (verified in the job log; nothing else failed), passed on re-run; all other jobs green (CodeRabbit still pending at merge — triage-only).
- **Next:** FW-6 (overlay socket desktop halves: #627 data half, #629 items 1+3 desktop halves, #630; #627–#630 stay OPEN, annotated for the commissioned SA wave — Option C capability tickets, hard break).

---
## 2026-12-24 — Muse — Fix wave FW-4: live-class reach, #612/#626/#610 fixed (PR #643 merged)

- **PR #643 merged (150189f).** Issues #612, #626, #610 CLOSED by the PR. Fix wave batch FW-4 (register #602).
- **What shipped:** (#612) the D3 reuse universe for Ask profiles is scoped per field — a `baseUrl` reuses only saved `baseUrl`s, a `webhookUrl` only saved `webhookUrl`s; the refusal and tool description state the same-field rule and still name no saved or refused value. (#626, Jay's ruling (a)) `ask_test` sits behind the speech grant via a `LIVE_CATEGORY` table: visibility, planning (`screened()`), and the existing entry/dispatch grant re-checks enforce it with the established not-found refusal; the tool keeps its live class, bucket, and confirmation rule (class counts unchanged), and its confirmation sentence now quotes the question (marked digest when long). Docs/design note (Decision 36), the Speech grant's Settings line, and the README updated. (#610) `ActionDeskService.trigger()` refuses while the global actions switch is off (after the rule lookup, before the rule's own flag — the runner's order); the editor Test button's `test()` bypass is untouched, grounded and pinned.
- **Evidence:** three new test files (23 tests) — 16 fail on a pristine base a4e9ef9 export at the findings' assertions, 7 controls pass both ways; mutation check 12/12 killed. Recorded from the run report: an `action_trigger` under the stop still opens its dialog (the desk refuses on Allow; nothing runs), and a stop pressed mid-run does not halt steps already running.
- **Model/cost:** GLM 5.4 via OpenCode, one run, no send-backs, **$7.73** at Ollama's binding meter ($166.59326 → $158.86133). Session `ses_d561aba1dffeqiDDcyufUCm5HO`. Run report: `RUN-REPORT-FW-4.md`.
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 134 warnings; targeted suites 66/66; full suite 3,071/3,073 (the two waived flakes only). CI: every job green (CodeRabbit still pending at merge — triage-only).
- **Next:** FW-5 (audit completeness/gating/integrity #617–#622, V4 Pro).

---
## 2026-12-24 — Muse — Fix wave FW-3: Highlights integrity, #611 fixed (PR #641 merged)

- **PR #641 merged (754a29f).** Issue #611 CLOSED by the PR. Fix wave batch FW-3 (register #602).
- **What shipped:** `highlights_thumbnail_generate` is refused unless the review is in `draft` or `in-review`, in both places the sibling rules live, following the `highlights_export` dual-check precedent: the MCP preflight refuses before any dialog, and `HighlightsService.generateThumbnails` refuses at entry before rendering or writing — "The thumbnails can only be generated before the review is approved." No state added, no transition changed; the D4 machine is untouched and `draft`/`in-review` generation is unchanged. (FW-2's sentence fix already names the lines being set.)
- **Evidence:** `tests/highlights-thumbnail-state-gate.test.ts` (4 tests) — both refusal tests fail on a pristine base d443181 export (the base resolves with the hostile lines written); controls pass both ways; the preflight refusal is pinned in `tests/mcp-highlights-suite.test.ts`.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, **$0.05** at Ollama's binding meter ($166.63934 → $166.59326). Session `ses_d5636a691ffeLiP4boFBaYmZXs`. Run report: `RUN-REPORT-FW-3.md`.
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 134 warnings; targeted Highlights suites 98/98; full suite **3,049/3,049, zero failures**. CI: every job green except macos-latest, whose only failure was the waived widget-registry test, verified from the job log.
- **Next:** FW-4 (live-class reach: #612/#626/#610, GLM).

---
## 2026-12-24 — Muse — Fix wave FW-2: confirmation fidelity, #613/#614/#609/#615/#625 fixed (PR #638 merged)

- **PR #638 merged (8152fb0).** Issues #613, #614, #609, #615, #625 CLOSED by the PR. Fix wave batch FW-2 (register #602).
- **What shipped:** one pattern — confirmation sentences are built from the post-merge / post-plan result, never the request patch. #613: `sendTargets` sentences list the merged destinations; `blocked_terms_set` clauses describe each switch's post-save state (omitted = saved value); `stream_update`'s plan now keeps saved tags when an edit omits them (`draftFor` yields `undefined`; `saveTwitch` no longer converts that to `[]`) and the category is named via the desk's `searchCategories` where resolvable. #614: save-class sentences name the payload or a marked digest (webhook URL/method/body, command reply text, Ask model + both URL destinations + persona prompt/lines, alert templates + enabled/media changes, every speech field — the "and N more" omission is gone, scene-map bindings, unban resolution text, Highlights picks as time ranges and title/thumbnail lines); `highlights_export` unchanged per the P3-2 ruling. #609: `runWrite`'s skip decision re-resolves the token (`refreshToken()`), covering the D2 `allowChatAsSelf` read at the same point. #615: `polls_end`/`polls_cancel` bind the poll id at arrival and refuse at dispatch if the current poll differs. #625: the planner refuses `blockedWords` in `speech_settings_set` with a pointer to `blocked_terms_set`.
- **Evidence:** `tests/mcp-confirmation-fidelity.test.ts` (21 tests) — 19 fail on a pristine base 9534076 export at the findings' assertions (2 named boundary guards pass both ways); 23 pinned-sentence expectations updated, each traced to a finding in `RUN-REPORT-FW-2.md`.
- **Model/cost:** DeepSeek V4 Pro via OpenCode, one run, no send-backs, **$2.00** at Ollama's binding meter ($168.63761 → $166.63934). Session `ses_d56617da1ffeGcoEYfCrx3xC9H`. Run report: `RUN-REPORT-FW-2.md`.
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 134 warnings; targeted suites 350/350; full suite 3,043/3,044 (waived widget-registry only). CI: ubuntu/windows green; macos-latest's first attempt failed the character-voices pitch-preview timing test and the waived rvc-runtime download test (both untouched areas; the character-voices file also flaked once in FW-1's builder runs) — the job was re-run with no code change and passed in full; disclosed here per flake practice.
- **Next:** FW-3 (Highlights integrity #611, Flash).

---
## 2026-12-24 — Muse — v0.40.2 released (MCP security patch — FW-1 fast-follow)

- **Bump 4298dcb on main, tag v0.40.2 on the bump commit.** Same six-file bump shape as v0.40.1 (package.json, package-lock.json, packages/bot/package.json, .github/ISSUE_TEMPLATE/bug.yml, CHANGELOG.md, README.md — all README download rows moved to 0.40.2). Cut from main @ c032371, the FW-1 merge (PR #634). Staged release per Jay's ruling: v0.40.2 carries FW-1 alone; the rest of the fix wave ships as v0.41.0. The fresh release clone needed no approval gate.
- **Contents:** FW-1 of the adversarial-pass fix wave — the two High findings of the post-build pass (#602), both G1 revocation-propagation failures. #607: category-gated reads served inside a session re-check the token's stored grants on every call, so narrowing or revoking grants takes effect immediately rather than at the next session. #608: Ask sessions are torn down when their token is revoked, expires, or is disabled, instead of continuing to receive pushes over an already-open stream (AskSessions tokenLive teardown). Coordinator gates at the cut tip: typecheck ×2 clean, lint 0 errors / 134 baseline warnings, suite 3,022/3,023 locally (waived widget-registry flake only); PR #634 CI green except macos, whose only failure was the same waived flake, verified from the job log.
- **Release run 51655368558: all five jobs success on the first attempt** (gate, appimage, windows, macos, publish) — no re-runs, no flakes to disclose. Release published, not a draft, marked latest: https://github.com/jay-conquers/stream-cleric/releases/tag/v0.40.2
- **Artifact-verified:** AppImage sha256 three-way match — CI artifact (run 51655368558, release-linux) = downloaded release asset = SHA256SUMS.txt: 8983469a48dcca83b858094241b7f03d03b2bff2d3946910425b635214006e98. All assets present (AppImage, win exe, mac dmg, SHA256SUMS.txt, latest.yml, latest-linux.yml).
- **Release body:** set by edit after publish to the CHANGELOG 0.40.2 prose.
- **Next:** the fix wave continues under its coordinator (FW-2 onward); v0.41.0 carries the remaining batches. The socket-auth (SA) wave follows the fix wave.

---

## 2026-12-24 — Muse — Fix wave FW-1: G1 revocation propagation, #607/#608 fixed (PR #634 merged)

- **PR #634 merged (c032371).** Issues #607 and #608 CLOSED by the PR. Fix wave batch FW-1 (register #602), the two Highs, shipped alone so the main chat cuts **v0.40.2** from this tip.
- **What shipped:** (#607) the generic read branch in `buildServer` (`src/main/mcp-server.ts`) re-checks per call for any read that has a grant category — `refreshToken()` + `toolGranted` against the classification the tool list is built from — and answers `Tool <name> not found` when the fresh record no longer grants it; ungated reads unchanged, no per-call server rebuild. (#608) `AskSessions` takes a required `tokenLive` callback answered from the live store (record present, MCP switch on, unexpired, Ask grant held); `push()` drops a dead token's session before sending and `prune()` drops such sessions too, so `board.connected()` stops counting them at once; `McpService` hands the handler the store's switch in one line. The HTTP session path needed no change (door authenticates every request against the current store) and is pinned by tests.
- **Evidence:** probes re-materialized as `tests/mcp-revocation.test.ts` (12 tests) — 11 fail on a pristine base 704a383 export at the findings' own assertions (the 12th is a boundary guard), 12/12 on the branch; mutation check killed 11/13 deliberate breaks (1 verified-equivalent, 1 the disclosed ungated-reads in-flight boundary). Recorded, not changed: ungated reads/local tools admitted before a revoke are not re-checked after admission (writes re-check at dispatch; ungated reads carry no grant-protected data), and resources are registered for every token — a guard test now fails the day a resource names a category-gated read.
- **Model/cost:** GLM 5.4 via OpenCode, one run, no send-backs, **$8.11** at Ollama's binding meter ($176.74858 → $168.63761). Session `ses_d568b5deeffe26ts3xTrYlEG9I`. Run report: `RUN-REPORT-FW-1.md`.
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 134 warnings (identical to base); targeted MCP suites 31/31; full suite 3,022/3,023 with only the waived widget-registry timeout. CI: every job green except macos-latest, whose only failure was the same waived widget-registry test, verified from the job log. Builder disclosure: one character-voices timing failure in 1 of 5 builder runs (untouched area; passed isolation ×3 and runs 2–5).
- **Next:** fix wave continues — FW-2 (confirmation fidelity, V4 Pro). v0.41.0 carries FW-2…FW-8 at wave end.

---

## 2026-12-24 — Muse — v0.40.1 released (cleanup patch)

- **Bump 20984f0 on main, tag v0.40.1 on the bump commit.** Mirrors the v0.40.0 bump shape (6 files: package.json, package-lock.json, packages/bot/package.json, .github/ISSUE_TEMPLATE/bug.yml, CHANGELOG.md, README.md — all README download rows moved to 0.40.1). Cut from main @ b337606, the cleanup wave final tip (bookkeeping #605). The fresh release clone needed no approval gate.
- **Contents:** the cleanup wave three code batches — #556 speech-layer resilience (PR #601): the speech socket in the combined overlay heartbeats and reconnects on its own instead of going silently stale, and speech lines with no overlay listener are logged instead of dropped silently; #447 (PR #603): Highlights reconcile settles render/review steps orphaned by a crash mid-render; #465 (PR #604): all five QA nits (OBS port revert-with-explanation, bot library edits surfacing their own failure message, Ask character delete in an always-visible danger row, whisper Retry respawning the worker fresh, MCP audit Token filter listing saved token labels). Paper closures, no code: #349 (verified already fixed), #471 and #336 (completed records). Suite at the cut tip: 3,011 tests.
- **Release run 51604804240: all jobs success on the first attempt** (gate, windows, appimage, macos, publish) — no re-runs, no flakes to disclose. Release published, target 20984f0, not a draft, marked latest: https://github.com/jay-conquers/stream-cleric/releases/tag/v0.40.1
- **Artifact-verified:** AppImage sha256 three-way match — local download = SHA256SUMS.txt = GitHub asset digest: 03f722ed6c2e0b2830b2e3b09c5b508770d2cd6ef99db7a50cb8a7cd72833f4c. All assets present (AppImage, win exe, mac dmg, SHA256SUMS.txt, latest.yml, latest-linux.yml).
- **Release body:** replaced by edit after publish with the full v0.40.1 notes (same prose as the CHANGELOG 0.40.1 entry).
- **Next:** the post-build adversarial pass (#602) runs against this tag, per its scope. #554 structural fix still awaits Jay Dec 24 stream evidence.

---

## 2026-12-24 — Muse — Cleanup wave batch 4: #465 QA nits, all five fixed (PR #604 merged)

- **PR #604 merged (15cb7c8).** Issue #465 CLOSED by the PR; a per-nit summary is posted on the issue. This PR also clears the batch's WIP claim row (bookkeeping PR follows).
- **What shipped, one commit per nit:** (1) OBS port — shared `parseObsPort` (the one integer/1–65535 rule); a rejected typed port now reverts the field to the saved value and shows "That port isn't valid — kept 4455." (2) Bot library — every mutation (quotes add/remove/import, shoutout save, timer save/delete, filter toggles, blocked-words save) runs through a wrapper that renders the failed action's own sentence next to the cards (`bot-library-error`, role="alert"); the audit found the shared runner already set the page banner — the action-local surface was the missing piece. (3) Ask — "Delete this character" moved unchanged (testid, confirm, path) out of the collapsed "What they can mention" disclosure into an always-visible danger row before Done; the command-delete button stayed put. (4) Whisper retry — root cause in code: `WhisperHelper` reused any worker that hadn't exited, and a worker that answers a transcribe failure doesn't exit, so Retry kept the one process state a restart cleared (runner and provisioning hold no latch — both traced); a failed transcribe now drops the session and Retry respawns a fresh worker. (5) MCP audit Token filter — options are saved token labels ∪ audit labels, so a fresh token is filterable before first use and revoked tokens stay listed.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, ≈$0.24 at Ollama's binding meter (session-reported $0.1221). Session `ses_d57a711b2ffeFSEuBG8tR8XpRp`. Run report: `RUN-REPORT-CLEANUP-465.md`.
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 134 warnings; suite 282 files, 3,011/3,011 passed — no flakes at all. CI: macos + ubuntu green first attempt; the windows job's single failure was `tests/desk-refresh.test.ts` (unrelated token-refresh test; passed on the other two platforms and in both local runs) — the failed job was re-run with no code change and passed; disclosed here per flake practice.
- **Next:** the main chat cuts v0.40.1 from this wave's final tip.

---

## 2026-12-24 — Muse — Cleanup wave batch 3: #447 reconcile settles crash-orphaned steps (PR #603 merged)

- **PR #603 merged (0e6304d).** Issue #447 CLOSED by the PR. This PR also clears the batch's WIP claim row (bookkeeping PR follows).
- **What shipped:** `reconcileInterruptedRuns` (`src/main/highlights/job-store.ts`) no longer skips reported manifests outright. Under the same liveness guard as the no-report path (force at app start, or a stale heartbeat), each step still `running` under a finished report is settled the way the runner records a failure (`failed`, startedAt kept, endedAt set, detail "The app stopped while this step was running."); the report, run status, and artifacts are untouched, and the manifest counts once in the return value. The run-index row carries no step state (`runIndexRow` never reads `manifest.steps`), so no index write is needed; the #485 index-first ordering for the no-report path is unchanged. One exclusion, caught by the builder and verified in audit: manifests whose report status is `interrupted` are skipped — reconcile writes those itself and deliberately keeps the in-flight step `running` as the marker `retryStep` recognises (pinned by existing tests). Five new tests pin settle-at-force, settle-on-stale, fresh-heartbeat no-settle, no-op byte-identical, and idempotency.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, ≈$0.05 at Ollama's binding meter (session-reported $0.0229). Session `ses_d57b66dcaffevq7EPh6U816c3y`. Run report: `RUN-REPORT-CLEANUP-447.md`.
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 134 warnings; suite 3,003/3,004 with only the waived widget-registry browser timeout. CI: ubuntu/windows green; the macos job's first attempt failed 6 tests in character-voices/tts-speak/widget-registry while it overlapped the coordinator's local gate run on the same MacBook — the idle re-run (no code change) failed only the waived widget-registry browser test at 3,003/3,004, verified from the job log before merging.

---

## 2026-12-24 — Muse — Cleanup wave batch 1: #556 speech-layer resilience (PR #601 merged)

- **PR #601 merged (ce17d5c).** Issue #556 CLOSED by the PR. This PR also clears the batch's WIP claim row (bookkeeping PR follows).
- **What shipped:** the issue's routing premise was stale — the combined overlay already carries speech (verified in code); the Dec 23 live failure was the speech socket inside that page going silently stale. The fix mirrors the alerts socket's proven liveness design onto `/ws/tts`: a pure policy module (`src/overlay/tts-socket.ts`, same constants — ping 5 s, silence 12 s, connect timeout 8 s, backoff 500 ms→15 s); the speech page (`src/overlay/tts.ts`) now pings, watchdogs, and reconnects with generation-guarded handlers (playback semantics unchanged; `tts-done` null-safe); the server answers `tts-ping` with `tts-pong` before the generic text listeners and logs `speech overlay connected/disconnected` with client counts, mirroring alerts; and `BuiltinSpeech.present()` now warns `speech line had no overlay listener` (id/user/platform) before releasing a line with no listener and no local device, instead of dropping it silently. On reconnect the server's existing `pushTtsStyle` re-syncs the page — no extra resync was added.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, ≈$0.15 at Ollama's binding meter (session-reported $0.0702). Session `ses_d57c142fdffeynPY4GOQjA2JMH`. Run report: `RUN-REPORT-CLEANUP-556.md`.
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 134 warnings; suite 280 files, 2,999/2,999 passed. CI fully green on every job, macos included — no flakes to disclose.
- **Also in this wave (paper, no PRs):** #349 closed as already fixed (commit 6b948a4 + `tests/youtube-connection-clarity.test.ts`, re-verified at 7940124); #471 closed (the program it gated shipped in v0.38.0/v0.39.0/v0.40.0; duty evidence in the P3-7 sweep); #336 closed (PRs #314–#335 verified merged, 22/22). #554 deliberately untouched — its structural fix awaits Jay's Dec 24 stream evidence. Wave total at the binding meter: $0.43 ($177.18258 → $176.74858).

---

## 2026-12-24 — Muse — v0.40.0 released (MCP Phase 3 complete)

- **Bump 5c91a2e on main, tag v0.40.0 on the bump commit.** Mirrors the v0.39.0 bump shape (6 files: package.json, package-lock.json, packages/bot/package.json, .github/ISSUE_TEMPLATE/bug.yml, CHANGELOG.md, README.md — all README download rows moved to 0.40.0). Cut from main @ 3659115, the Phase 3 closeout tip (P3-7 merge 9c18af7 + bookkeeping #598). The fresh release clone needed no approval gate this time.
- **Contents:** MCP Phase 3, all seven batches (umbrella #578, PRs #585–#597): the #451 Highlights export bundle in the app (reel + thumbnails + title-options file under one shared basename, copy-not-move, saved destination + reveal action); the guarded `highlights_export` tool (runs by id, post-approval states only, D4 unchanged); `bot_command_invoke` (live class — built-in and custom commands through the bot engine's synthetic door as the posting account, moderation-path built-ins excluded, cooldowns honored in full, permission evaluated with no elevation, filter-tripping arguments refused as the seventh outcome `filter-refused`, every outcome classified in the result, the bot log, and the audit; built on Jay's Dec 24 rulings Q1 = (a) posting-account identity and Q2 = (b) check-only filters); agent-backed Ask (a per-profile agent answerer working through the Ask board, 60-second lapse rule, late replies discarded and the discard recorded, direct model connection still the recommended setup); redeem cooldown/prompt authoring (app editor and service surface first, then the MCP fields; Helix's pair-sent cooldown and no-prompt-clear-on-update mirrored honestly); `proposal.json` durable-write hardening (one lane per proposal file, reads and writes inside it); and the P3-7 closeout sweep, which caught `MCP_ACT_WARNING` no longer naming `sound_timers_save` and restored it. Final catalog: 119 tools (36 read / 8 local / 29 live / 46 guarded) + 2 Ask-session tools, 12 resources, IPC 217. Phase 3 total spend: $26.96 at Ollama's binding meter.
- **Release run 51590856040: all jobs success on the first attempt** (gate, windows, appimage, macos, publish) — no re-runs, no flakes to disclose. Release published, target 5c91a2e, not a draft, marked latest: https://github.com/jay-conquers/stream-cleric/releases/tag/v0.40.0
- **Artifact-verified:** AppImage sha256 three-way match — local download = SHA256SUMS.txt = GitHub asset digest: bcce61030c742486db2114cad2f33492f232a7c650ef1a079570626f269c07c3. All assets present (AppImage, win exe, mac dmg, SHA256SUMS.txt, latest.yml, latest-linux.yml).
- **Release body:** the workflow published the usual one-line body; replaced by edit after publish with the full Phase 3 notes (same prose as the CHANGELOG 0.40.0 entry).
- **Next:** Jay's live pass on the installed build. The MCP expansion's three planned phases are now complete; #554's structural single-path fix and #556's speech-client resilience remain open as separate work, neither in this release.

---

## 2026-12-24 — Muse — MCP Phase 3 batch P3-7: closeout (PR #597 merged)

- **PR #597 merged (9c18af7).** Phase 3 batch P3-7 (umbrella #578), the final batch. **Issue #584 CLOSED by the PR.** This PR also clears the batch's WIP claim row. CI fully green on every job, macos-latest included..
- **What shipped:** the closeout duty sweep over the whole Phase 3 MCP surface, with a proving test or code citation for every cell (`RUN-REPORT-P3-7.md`). One real gap caught and fixed: P3-3's `MCP_ACT_WARNING` compression had dropped `sounds` from the create/edit list, so sound-timer create/edit (`sound_timers_save`) was no longer named in the act-without-asking warning; restored at 599/600 chars, the room taken from the connective "change" before the overlay list (which named no power), and the `tests/mcp.test.ts` phrase list corrected with per-change comments (including P3-3's own comment, which had claimed sound timers were covered by "timers"). `docs/design/mcp-server.md` gained the two missing Phase 3 tool rows (`bot_command_invoke`, `highlights_export`) and the final counts (119 tools: 36 Read / 8 Local / 29 Live / 46 Guarded, + 2 Ask tools, 12 resources, IPC 217). Everything else verified as shipped: `highlights_export` duties, `bot_command_invoke` duties, agent-backed Ask (60 s lapse constant, late replies discarded and never played, shared scrubbing intake, `ask_test` parity), P3-5 redeem fields (planner, audit, confirm sentence). One recorded judgment: the `highlights_export` confirm sentence names the run and the fact of export but no destination (P3-2's binding rule; the final bundle name isn't knowable before export) — recorded, not changed. The warning re-read judges agent-backed Ask need not be named in `MCP_ACT_WARNING`: it is a Settings-side answerer choice, not a token power.
- **The disclosed P3-4 deviation was verified as-is and left unchanged:** a late agent reply is discarded into the Ask log + assistant audit; the lapse itself is the Ask-history row (outcome `timeout`). Proving tests in the run report §2.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode (the plan's routing for the closeout), one run, no send-backs, **$0.3133** at Ollama's binding meter (API balance delta $177.49592 → $177.18258). Session `ses_d57ef5f30ffe4DHbKmhnB0BuSu`. Run report: `RUN-REPORT-P3-7.md`.
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 134 warnings; suite 2,989/2,990 with only the waived widget-registry timeout.
- **Phase 3 is complete with this batch.** The finisher coordinator's completion report (all batches, final counts, total spend) goes to the main chat; **v0.40.0 is cut by the main chat from that report.** Phase 3 totals at the binding meter: $12.65 overnight (P3-1…P3-6) + $14.0014 (P3-3 Stage B) + $0.3133 (P3-7) = **$26.96**.

---

## 2026-12-24 — Muse — MCP Phase 3 batch P3-3: `bot_command_invoke` (PR #595 merged)

- **PR #595 merged (05caae4).** Phase 3 batch P3-3 (umbrella #578). **Issue #580 CLOSED by the PR.** This PR also clears the batch's WIP claim row. CI green on every job except macos-latest, whose only failure was the waived widget-registry browser timeout (suite 2,989/2,990 on that job, verified from the job log).
- **What shipped:** one live-class MCP tool, `bot_command_invoke` (no grant category, live bucket), running one saved or built-in bot command on one platform through the bot engine's new synthetic door. The engine builds the line with the posting account's identity and `roles: []`, decides it, and its terminal reporter classifies the result: fired (canonical name + kind, `sent[]` in the result only) / on-cooldown (longer bucket, tie → global) / permission-refused / filter-refused / unknown-command / disabled-command / engine-error. Moderation-path built-ins (permit, timeout, ban, unban, quote-writes — the table is 6 groups / 12 names, pinned by a hardened enumerating test) are refused before the engine with `reason: "excluded-moderation"`. A single `elevationLeak` gate at the top of settlement (and again on the follow-gate retry) runs nothing a viewer's line cannot produce and rolls a caught link permit back synchronously. Settlement is shared with the chat path (`settle`/`execute` extraction; chat behavior unchanged). Audit: `before: null`, `after` carries the outcome and never `sent`; engine-error is the ordinary failure record (`engine-error:` text, no `after`). Every bot-log row the attempt writes is signed `synthetic:<token label>` (label from dispatch, never an argument), and the Bot activity page renders it as "via assistant <label>". `MCP_ACT_WARNING` names the power ("run bot commands with any argument") at 599/600 chars. Catalog: 119 tools (36 read / 8 local / 29 live / 46 guarded) + 2 Ask tools, 12 resources. 85 new tests (suite 2,905 → 2,990).
- **Jay's rulings (Dec 24, 2026, recorded on #580):** Q1 = (a) — "the bot account" is whichever account the bot engine is set to post as; invoke runs everywhere including Kick and channel mode (trigger carries the streamer's id, replies post under the streamer's name, roles stay empty, the confirm sentence names the account). Chosen with the grant-equivalence trade-off in front of him. Q2 = (b) — the bot's chat filters apply to the synthetic line in check-only mode (`DecideExtra.filters`); a caught line is refused as the seventh outcome `filter-refused`; the door never punishes.
- **Model/cost:** GLM 5.4 via OpenCode (stated reason: the synthetic entry re-plumbs the bot engine's trust core), one run, no send-backs, **$14.0014** at Ollama's binding meter (API balance delta $191.49729 → $177.49592). Session `ses_d58130594ffeSLL3CZmtu1hkyV`. Stage A (design note + grounding) was a separate earlier run, $4.00. Run report: `RUN-REPORT-P3-3B.md`. One coordinator touch-up after audit: a mangled import line restored (`eeed465`).
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 134 warnings (the base commit's own count); suite 2,988/2,990 — the waived widget-registry timeout plus the rvc-runtime download-progress timeout (28/28 in isolation).
- **Next:** P3-7 (#584) closeout — duty sweep, final warning re-read, docs — then the phase completion report; v0.40.0 is cut by the main chat from that report.

---

## 2026-12-24 — Muse — MCP Phase 3 batch P3-6: `proposal.json` durable-write hardening (PR #593 merged)

- **PR #593 merged (f4fa722).** Phase 3 batch P3-6 (umbrella #578). **Issue #583 CLOSED by the PR.** This PR also clears the batch's WIP claim row. CI was fully green on this PR, macos-latest included.
- **What shipped:** the P2-11 residual, closed. Grounding found the precise shape of the split: every `proposal.json` writer already sent its bytes through `enqueueDurableWrite`, but the **read** that built the merged record ran outside any lane — two writers (the pipeline landing one half, an agent submitting or revising the other) could both read the same stale file, and the later write silently dropped the earlier half. Demonstrated first: the new `tests/highlights-proposal-contention.test.ts` (3 tests) fails on a pristine export of the base commit `fb24917` with the three exact lost updates, and passes on the fixed tree, five consecutive runs. The fix: one lane per resolved proposal file in `src/main/highlights/proposal.ts`, the same pattern the awaiting-agent park uses (`awaiting.ts`). `writeSelectionProposal` / `writeTitlingProposal` now read and write inside the lane; `clearSelectionProposal` and the (currently caller-less) `writeProposal` ride it too, via unlocked internals so there is no re-entrant wait. A failed change rejects for its caller and does not poison the lane; different runs never wait on each other; `readProposal` takes no lane. The manual door is included: `savePicksWithProposalWithdrawal` runs `saveSelection`'s read-decide-withdraw as one lane turn, then the caller's `selection.json` save — the old order (withdraw before the new picks land; a save that keeps the proposal's picks writes no proposal) is preserved. No file-format change (still version 1, same halves, validators, stamps, agent flag), no behaviour change, no scope beyond `proposal.json`; Decision 33 and the park mechanics untouched.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, **$0.07** at Ollama's binding meter (API balance delta $191.57229 → $191.49729). Session `ses_d58c34d62ffeVidAsii0Hk3Jda`. Run report: `RUN-REPORT-P3-6.md`.
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 134 warnings; suite 2,904/2,905 with only the waived widget-registry timeout (the builder's own full run passed 2,905/2,905).
- **Next:** P3-3 Stage B (#580) when Jay answers the design note's Q1/Q2, then P3-7 (#584) closeout.

---

## 2026-12-24 — Muse — MCP Phase 3 batch P3-5: redeem cooldown/prompt authoring (PR #591 merged)

- **PR #591 merged (25b4e5a).** Phase 3 batch P3-5 (umbrella #578). **Issue #582 CLOSED by the PR.** This PR also clears the batch's WIP claim row.
- **What shipped:** redeem authoring grows past P2-4's title/cost/enabled — cooldown and prompt, app surface first, then the tools. Grounding (the headline): channel-point redeems exist on Twitch only in this app, and Helix has a create/update asymmetry — a prompt can be authored on create and update but **cannot be cleared on update** (an empty prompt is silently ignored and the saved prompt kept), and the cooldown is a **pair** (`is_global_cooldown_enabled` + `global_cooldown_seconds` must be sent together or one resets the other). The batch mirrors the platform honestly: shared model/validation in `src/shared/redeems.ts` (prompt cap 200, cooldown cap 604,800 = 7 days — both the app's own bounds, documented as such), the Helix client (parses `global_cooldown_setting`, pair-sent cooldown, empty-prompt refusal), engine/service/runtime, IPC, preload/API, and the Redeems editor (Prompt + Cooldown seconds on create and on the Twitch-reward editor). An empty prompt change is refused at every layer with the same plain sentence ("Twitch keeps the current prompt when an update leaves it empty. Type a new prompt instead.") — the app never reports a change Twitch did not make; `cooldownSec: 0` turns the cooldown off on create and update. Tools: `redeem_create` gains optional `prompt`/`cooldownSec`; `redeem_update` gains optional `prompt`/`cooldownSec` — same guarded/channel class and confirm/opt-out semantics, no new grant category, tool, rate bucket, or IPC channel. Strict allowlists unchanged in kind; validation refuses URL/path/over-cap prompts and out-of-range cooldowns before any dialog; pre-confirm and dispatch re-check platform capability and the redeem row, and dispatch re-checks the prompt-clear rule. Confirm sentences name the new values. Results, `redeems_list`, and the #470 audit rows now carry the scrubbed `prompt` and `cooldownSec` on both sides, so result, read, and audit agree. Not built (out of scope, stated in the editor and docs): `is_user_input_required` authoring (the editor tells the streamer to enable the reward's input requirement on Twitch), image/color authoring, per-user/per-stream limits, a live cooldown countdown. Tests: new `tests/redeem-authoring.test.ts` (15) plus extended planner and write-path suites.
- **CI note:** macos-latest failed on exactly one test — the waived `tests/widget-registry.test.ts` browser timeout (suite 2,901/2,902 in the job log) — and the PR merged under Jay's standing waived-flake rule. All other checks green.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, **$0.25** at Ollama's binding meter (API balance delta $191.81965 → $191.57229). Session `ses_d58d6b7b4ffefsVbqFjJxga5m5`. (The run wrapper recorded exit=1 because OpenCode errored after its final step on an unanswerable Web Search input request; all work, gates, and the run report were already committed.) Run report: `RUN-REPORT-P3-5.md`.
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 134 warnings; suite 2,901/2,902 (widget-registry only).
- **Next:** P3-6 (#583) — `proposal.json` durable-write hardening. P3-3 Stage B still waits on Jay's Q1/Q2 answers.

---

## 2026-12-24 — Muse — MCP Phase 3 batch P3-4: agent-backed Ask (PR #589 merged)

- **PR #589 merged (05e3de7).** Phase 3 batch P3-4 (umbrella #578), built ahead of P3-3's Stage B because that build is parked on two of Jay's rulings (see the P3-3 design note's §7; escalated to the main chat Dec 24). **Issue #581 CLOSED by the PR.** This PR also clears the batch's WIP claim row.
- **What shipped:** the third Model-help mode from the Dec 23 decisions. `agent` is a fourth `AskProfile.answerer` value, chosen in Settings only ("My agent answers") — `ask_profiles_save` cannot set it (field list unchanged, pinned by test). The older `mcp` answerer is untouched and keeps its own timeout/retries/`no-agent` behaviour; `builtin` (direct connection) remains the default and the documented recommendation. The question is offered through the shipped Ask board exactly as Phase 1 built it — every connected Ask session at once, no token designated (the brief's stop condition was checked against the shipped board and did not trigger), first reply wins, seats and idle expiry unchanged. **The lapse (Jay's ruling: 60 seconds, fixed):** `ASK_AGENT_LAPSE_MS = 60_000` in `src/shared/ask-ai.ts`, a named constant, not a profile field; a profile's own timeout/retries never lengthen it (pinned). The clock starts at the offer, not at the ask. On lapse the question is closed before anything else can run, so a reply the board has not taken by then can never be spoken, posted, or remembered; the lapse is the existing `timeout` history outcome, and the discarded reply is written to the Ask log (`late-reply` line with the reply text and its latency) and recorded in the assistant audit as every refused reply already was. One small additive board extension makes that record possible: a close may leave a refusal reason and a discard callback; a plain close behaves exactly as before. **No-session case:** the question is offered anyway and runs down the same 60-second clock (the agent path never asks who is connected — spy-tested). **`ask_test` parity:** the silent entry runs the same offer and lapse; a reply returns as text only, a lapse refuses with a line that names the lapse. Settings picker and docs carry the latency warning verbatim plus the lapse rule and the direct-connection recommendation. `allowNewWebhooks` does NOT extend to Ask profiles (Jay's ruling, closed) — unchanged code, now pinned by a test with the allowance on. 27 new race tests enumerate the orderings (reply before deadline; at the deadline taken first; at the deadline lapse first; after the deadline; no session; test-entry parity both ways; clock-start at offer; profile timeout ignored), each mutation-checked by the builder. No new tool, grant, resource, or IPC channel (118 tools + 2 Ask-session tools, IPC 217 unchanged).
- **One disclosed deviation from the issue text:** #581 said the late-reply discard is recorded in Ask history; it is recorded in the Ask log and the assistant audit instead, because history entries are completed-question records and the lapse itself is the history row (outcome `timeout`). Flagged for the P3-7 closeout sweep.
- **CI note:** macos-latest failed on exactly one test — the waived `tests/widget-registry.test.ts` browser timeout (suite 2,877/2,878 in the job log) — and the PR merged under Jay's standing waived-flake rule. All other checks green. The coordinator's local re-run also saw `tests/rvc-runtime.test.ts` fail once under full-suite load; it passes 28/28 in isolation and this diff touches no RVC code.
- **Model/cost:** GLM 5.4 via OpenCode (stated reason: the lapse race sits on the speech output path), one run, no send-backs, **$8.12** at Ollama's binding meter (API balance delta $199.93773 → $191.81965). Session `ses_d58fe2c2affepeoL5TDjDRGpeG`. Run report: `RUN-REPORT-P3-4.md`.
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 134 warnings; suite 2,877/2,878 (rvc-runtime load flake, isolated-green; the builder's run failed only on the waived widget-registry timeout).
- **Next:** P3-5 (#582) — redeem cooldown/prompt authoring. P3-3 Stage B follows when Jay answers Q1/Q2.

---

## 2026-12-24 — Muse — MCP Phase 3 batch P3-2: `highlights_export` (PR #587 merged)

- **PR #587 merged (93c7b7c).** Phase 3 batch P3-2 (umbrella #578). **Issue #579 CLOSED by the PR.** This PR also clears the batch's WIP claim row.
- **What shipped:** the deferred P2-10 tool, on top of P3-1's (#451) export surface. `highlights_export` — guarded class, highlights grant category, guarded rate bucket; the only argument is the run id (strict allowlist through the existing `planHighlightsRunTool`, `safeId` shape check, resolved server-side at both checkpoints). Eligibility is inherited, not re-implemented: the tool calls `HighlightsService.exportRun` through the desk seam (review state `rendered` required); preflight repeats the state check plus a destination-presence check before the dialog, and the service re-checks at dispatch (the P2-2/P2-4 precedent). The destination is the #451 app setting — never an argument, never reported; the public result is `{ ok, bundleName }` with the bundle name sanitized to a plain `a-z0-9-` folder name. Audit (#470 shape): before row is the review state with `bundleName: null`; after row adds the sanitized bundle name; the destination path appears in no result, confirm sentence, or audit row (hostile-fixture tested, including a path-shaped bundle name dropped from both). The confirm sentence names the run's human label and the fact of export only. `MCP_ACT_WARNING` now names export — power-by-power compression, 599/600, every previously named power retained (coordinator verified the diff word by word). Catalog: guarded 45 → 46 (**118 tools** + 2 Ask-session tools, 12 resources, IPC 217 unchanged). `boundDesk` forwarder added; the parity-guard test enumerates it. D4 unchanged — the tool cannot approve, render, or publish; no state transition is reachable through it. One non-feature edit: `safeId`'s return type narrowed (`string | "refused" | null` → `string | null`; `"refused"` was subsumed) to hold the lint gate, no runtime change.
- **CI note:** macos-latest failed on exactly one test — the waived `tests/widget-registry.test.ts` browser timeout (suite 2,849/2,850 in the job log) — and the PR merged under Jay's standing waived-flake rule. All other checks green.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, **$0.1087** at Ollama's binding meter (API balance delta $204.04151 → $203.93285). Session `ses_d5922d820ffelWuT2bqZy5bKsE`. Run report: `RUN-REPORT-P3-2.md`.
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 134 warnings; suite 2,850/2,850 on the coordinator's re-run (the builder's run was 2,849/2,850 with only the waived widget-registry timeout).
- **Next:** P3-3 (#580) — `bot_command_invoke`: grounding + design note on GLM, an Ember design review, then the build.

---

## 2026-12-23 — Muse — MCP Phase 3 batch P3-1: #451 export bundle (PR #585 merged)

- **PR #585 merged (cfc55ea).** Phase 3 batch P3-1 (umbrella #578). **Issue #451 CLOSED by the PR.** This PR also clears the batch's WIP claim row.
- **What shipped:** the app-side export surface the deferred `highlights_export` tool waits on. A saved export destination (`HighlightsSettings.exportFolder`, inside the existing `highlights` slice, set in the app only; it rides `asSettingsPatch` and persistence is pinned by a relaunch test; MCP's `redactHighlightsSettings` whitelist does not read it, so the destination never crosses MCP — pinned by test). `HighlightsService.exportRun` copies — never moves — a **rendered** run's reel, the thumbnails that exist, and a title-options text file into a bundle folder under the destination: one run-derived basename (`<UTC day>-<source stem slug>`), collision suffixes instead of overwrites, and a staged copy renamed into place so a failed export leaves no half bundle. Export requires review state `rendered` (`approved` has no reel yet); an unset/missing destination, an unrendered run, or a missing reel refuses with a plain sentence. Reveal (`app:highlights-reveal`) shows the bundle via `shell.showItemInFolder` with the target validated in main (plain bundle name directly under the saved destination; traversal refused by test). The existing folder picker gained an optional source/export purpose instead of a second picker. **IPC 215 → 217** (two new channels, pinned in `tests/window-ipc.test.ts`).
- **CI note:** windows-latest failed the first attempt on an unrelated `tests/desk-refresh.test.ts` timing flake ("Matcher did not succeed in time" on a token-refresh poll; nothing in this diff touches that surface) and passed on re-run. macos-latest failed both attempts on exactly one test — the waived `tests/widget-registry.test.ts` browser timeout (suite 2,841/2,842 in the job log) — and the PR merged under Jay's standing waived-flake rule. All other checks green.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, **$0.1043** at Ollama's binding meter (API balance delta $204.14584 → $204.04151). Session `ses_d593c16acffeu8nLtsrVP0nfm5`. Run report: `RUN-REPORT-P3-1.md`.
- **Gates (coordinator re-run, final tree):** typecheck ×2 clean; lint 0 errors / 135 warnings; suite 2,841/2,842 — the waived widget-registry flake only (rvc-helper passes with python3.12 first on PATH).
- **Next:** P3-2 (#579) — the `highlights_export` tool on top of this surface. Its eligibility grounds to the shipped state name: export is a `rendered`-state action, re-checked pre-confirm and at dispatch.

---

## 2026-12-23 — Muse — v0.39.0 released (MCP Phase 2 complete)

- **Bump 56ddc08 on main, tag v0.39.0 on the bump commit.** Mirrors the v0.38.0/v0.38.1 bump shape (6 files: package.json, package-lock.json, packages/bot/package.json, .github/ISSUE_TEMPLATE/bug.yml, CHANGELOG.md, README.md — all README download rows moved to 0.39.0). Cut from main @ 03cb450, the Phase 2 closeout tip (P2-12 merge 5c6d029 + bookkeeping #576). Jay approved the fresh clone in the main chat before the cut.
- **Contents:** MCP Phase 2, all twelve batches (#529–#540, PRs #541–#575): token expiry (fail-closed at all three auth sites) plus the /api/chat/recent rate bucket; actions save/delete/set_enabled/panic with the D3 reuse gate enforced pre-confirm and at dispatch; eight bot-config tools; redeem create/update/set_enabled; chat_send_self with the per-token D2 allowance and the per-token D3 opt-out (both written only via Settings through app:mcp-allow, never readable or settable by a tool); unban request list/resolve and chat pin/unpin; sound timers, event alerts, master volumes, shoutout clip test, media referenced by id only; scene-map and overlay layout tools including the new OverlayLayouts service operations Jay approved in-batch; speech settings and Ask profiles (D3 reuse rule on both Ask URLs) plus the silent text-only ask_test entry; the allowlisted settings surface; the 21-tool Highlights suite (export deferred, waits on #451); Highlights agent mode (per-step brains, awaiting-agent park, proposals through the same validators as the model path); and the P2-12 closeout audit sweep over all 75 Phase 2 tools. Final catalog: 117 tools (36 read / 8 local / 28 live / 45 guarded) + 2 Ask-session tools, 12 resources, IPC 215 unchanged.
- **Release run 51521618646: all jobs success** (gate, windows, appimage, macos, publish) — on the second attempt. The first gate run went 2,826/2,827 with the only failure a 20-second test timeout in tests/rvc-runtime.test.ts (a download-progress test at 20,013ms against the 20,000ms limit); the failed-jobs re-run passed the gate cleanly with no code change in between, so it is recorded as a flake. Release published, target 56ddc08, not a draft, marked latest: https://github.com/jay-conquers/stream-cleric/releases/tag/v0.39.0
- **Artifact-verified:** AppImage sha256 three-way match — local download = SHA256SUMS.txt = GitHub asset digest: 5121449a20a08a0bf19bad2edbdfd5e240db9506074ef454a57b9c2121fcd04e. All assets present (AppImage, win exe, mac dmg, SHA256SUMS.txt, latest.yml, latest-linux.yml).
- **Release body:** the workflow published the usual one-line body; replaced by edit after publish with the full Phase 2 notes (same prose as the CHANGELOG 0.39.0 entry).
- **Bookkeeping:** this PR also carries the missing PR #458 handoff entry (next entry below). PR #570, which held that entry on a stale branch whose checks failed on an outdated tree, is closed as superseded by this PR; the entry itself is preserved here.
- **Next:** Jay's live pass on the installed build. Phase 3 (bot_command_invoke design, agent-backed Ask, redeem cooldown/prompt authoring) is not started and waits for Jay.

---

## 2026-12-23 — Muse — README refresh for v0.38.0 (PR #458 merged)

- **PR #458 merged (72fbada).** Jay approved the merge in the main chat Dec 23. CI all green on every check (CodeRabbit skipped, triage-only). Branch `docs/readme-0.37.2` was based on the v0.37.2 bump, so the merge resolved it against main first.
- **What shipped:** README gains the Highlights bullet and the Rumble read-only bullet + `### Rumble` section; the top-bar page list is corrected to "Dashboard, Chat, On stream, Highlights, and Bot"; every version reference moved to **0.38.0**, including all four download rows (Linux/Windows/macOS/SHA256SUMS), matching the verified v0.38.0 release assets.
- **Merge resolution (the judgment calls):** the newer README copy on main from the MCP Phase 1/2 work wins where the two overlapped — the 1,000-entry audit wording and the D2/D3 token-allowance text are preserved verbatim; the downloads table takes 0.38.0 on all rows; `collab/WIP.md` taken from main (the stale WIP claim row in the PR cleared in the merge itself).
- **Verification:** zero remaining 0.37.2/0.36.0/0.33.4 strings in the merged README; the Highlights bullet and Rumble section from the PR present; line 9 reads "[v0.38.0] … is the current public release."
- **Next:** nothing for the README. The website copy pass is a separate, still-open discussion (pre-launch pass on the Stream Cleric website goal).

---

## 2026-12-23 — Muse — v0.38.1 released (#547 OBS WebSocket fix + #554 shoutout logging)

- **Bump 2a64b93 on main, tag v0.38.1 on the bump commit.** Mirrors the v0.38.0 bump shape (6 files: package.json, package-lock.json, packages/bot/package.json, README.md — all download rows this time, since PR #458 had brought them current — .github/ISSUE_TEMPLATE/bug.yml, CHANGELOG.md). Cut from main @ e3ad93a, the obs547 wave closeout tip.
- **Contents:** the #547 fix (PR #566, merged c05526d) — ObsClient was speaking the wrong obs-websocket v5 opcodes after login (it sent 6/7/8, the Request/RequestBatch/Event codes, where Hello/Identify/Identified are 0/1/2), so OBS closed every session instantly; the opcodes are corrected, the client now logs its connection attempts and outcomes (password never logged), and non-local hosts are refused. Plus the #554 logging slice (PR #568, merged 90a3963): shoutout clip log rows carry their source and requester, and the bot logs every !so outcome — gate decision with reason, follows-gate outcome, Helix lookup outcome, and send success/failure — so a clip that plays without its chat text can be traced on the next stream. The structural single-path fix for #554 is NOT in this release; it waits on the evidence these logs produce.
- **Release run 51507552493: all jobs success** (gate, windows, appimage, macos, publish). The gate job ran typecheck x2 and the full suite on the tagged commit. Release published, target 2a64b93, not a draft, marked latest: https://github.com/jay-conquers/stream-cleric/releases/tag/v0.38.1
- **Artifact-verified:** AppImage sha256 three-way match — local download = SHA256SUMS.txt = GitHub asset digest: 1de9c17ec645307a26014bb16e21e72e2c9170d97663f30b26d05f1e9a936b71. All assets present (AppImage, win exe, mac dmg, SHA256SUMS.txt).
- **Release body:** the workflow published the usual one-line body; the #547 and #554 items were added to it by edit after publish. The full prose lives in the CHANGELOG 0.38.1 entry, as usual.
- **Still open:** PR #570 (the PR #458 handoff entry) — its typecheck-and-test (macos-latest) check failed, so it was left unmerged rather than blocking this release.
- **Next:** Jay's live verification on the installed build — OBS connects, then the end-to-end Highlights test that #547 was blocking. MCP Phase 2 continues separately and ships as v0.39.0.

---

## 2026-12-23 — Muse — OBS WebSocket opcode fix (#547, PR #566 merged) + shoutout logging slice (#554, PR #568 merged)

- **PR #566 merged (c05526d). Issue #547 CLOSED by the PR.** Root cause, proven against OBS's own Dec 23 session log (11,653 closes with code 4006 "Unknown OpCode: 5" at a flat ~1s cadence): `src/main/obs/client.ts` spoke the wrong obs-websocket v5 opcode map after Identify — Requests sent as op 5, replies routed at op 6, events at op 4 (which does not exist). The official map now lives in one named constant, `OBS_OPCODE` in `src/main/obs/protocol.ts` (Hello 0, Identify 1, Identified 2, Event 5, Request 6, RequestResponse 7). The client also had no logging at all, which is why the failure was silent; it now takes a required `log` dep (wired from the chat stage) and logs dial attempts (host/port, never the password), identification, socket-open failures, and closes before/after identifying with code/reason and the scheduled retry delay.
- **Tests:** `tests/obs-websocket.test.ts` previously spoke the same wrong map, which is why the bug shipped; it now speaks the documented protocol, pins `OBS_OPCODE` whole, and adds an enforcing-fake regression test whose fake server closes 4006 on any invalid client op exactly like OBS — verified to fail on the pre-fix client with the same 4006. Logging tests assert the password appears in no log line. Run report: `RUN-REPORT-547.md`.
- **PR #568 merged (90a3963). Refs #554 — the logging slice only; the structural single-path redesign stays open on #554.** Clip side: every shoutout clip log line (played, skipped, failed) carries the ticket `source` (command/raid/test); command clips also record the requester login on the played line, threaded onto the ticket at enqueue on both command paths. Bot side: every `!so` outcome lands in bot-log.json as `{action: "shoutout", user, text, by}` — gate deny (previously silent; the entry is carried through `decideChat` and attached to the decision the line ends up with, so fall-through to filters/custom commands is unchanged), follow-gate deny/scope/unknown, lookup answered/nothing, send sent/failed (redacted via `safeError`, then re-thrown so the existing error entry still follows). No gate, template, queue, or say/play behaviour changed. 9 new tests + the successful-`!so` case extended to the three-entry gate → lookup → send story. Run report: `RUN-REPORT-554.md`.
- **CI note for #568:** the first head failed the GitHub-hosted macos-latest suite only on the waived `tests/widget-registry.test.ts` browser timeout; the re-run failed only on that plus `tests/rvc-runtime.test.ts` download-bytes, both documented load flakes in files this PR does not touch. After the WIP.md merge-conflict resolution against current main, the final head passed all 13 checks.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode for both builds, first-pass merges with no send-backs (coordinator audits + gate re-runs clean). OpenCode-recorded session cost: #547 run $0.0580 (163,585 in / 33,898 out tokens), #554 run $0.0869 (155,596 in / 57,580 out).
- **Gates (coordinator re-runs):** #547 — typecheck x2 clean, lint 0 errors / 135 warnings (= base), suite passed (only pre-existing `tests/rvc-helper.test.ts`, Mac python3 is 3.9). #554 — typecheck x2 clean, lint 0 errors / 135 warnings (= base), suite 2,720/2,721 with the same single pre-existing failure; targeted clip/bot suites 51/51.
- **Next:** both PRs ship in **v0.38.1** (release cut by the main chat). With OBS connecting again, Jay's owed live tests unblock: in-app Highlights end-to-end and the #554 question (bot-missed vs raid-triggered textless clips) gets its evidence on the next stream from the new logs.

---

## 2026-12-23 — Muse — MCP Phase 2 COMPLETE: batch P2-12 closeout (#540, PR #575 merged) — the phase is done

- **PR #575 merged (5c6d029).** Phase 2 batch P2-12 (umbrella #528). The macOS CI job failed only on the waived widget-registry flake (verified in the job log; all other checks green) and merged under the standing rule. Issue #540 closed by the PR. **With this merge, all twelve Phase 2 batches (P2-1..P2-12, issues #529-#540) are merged and closed, and umbrella #528 is closed.** The main chat cuts **v0.39.0** from the coordinators completion report.
- **The closeout sweep** re-verified all 75 Phase 2 tools plus the `highlights_pending` resource against the four adversarial-pass duties (redactor + hostile fixture, worst-case confirm sentence, audit before/after, rate bucket), with the evidence table in `RUN-REPORT-P2-12.md`. One real gap closed: `highlights_titles_draft` now records the proposals titling half before and after. Evidence gaps pinned: `highlights_selection_read` exercised by name, four guarded audit rows asserted, several confirm sentences pinned, three hostile fixtures thickened, and an enumerating rate-bucket test over all 117 names. One judgment stands recorded: `ask_test` stays live class (it always confirms; the test-tool precedent). The final `MCP_ACT_WARNING` was re-read power by power against the final catalog and rewritten at 599/600 to name powers the earlier compressions had only implied (pin/unpin, unban decisions, full poll controls, Ask profile edits/deletes, manual pick saves, review reject/render, thumbnail generate/choose, command/timer toggles). The README Assistants section is refreshed to the shipped surface with no full-control claim (D1).
- **Final catalog:** 36 read / 8 local / 28 live / 45 guarded = **117 tools**, plus the two Ask-session tools; **12 resources**; IPC channels **215** (unchanged all phase). Phase 2 added 75 tools and 1 resource over Phase 1.
- **Phase totals:** ≈ **$33.90** at Ollamas meter across all batches (P2-1 GLM $7.15 incl. its Flash change-2; P2-2..P2-10 + P2-12 Flash, $0.17-$0.51 each, zero coordinator send-backs except P2-11; P2-11 GLM $19.05 + its Ember-review send-back $4.23 — the phases largest batch and the only GLM work besides P2-1, both with the ladders stated security reasons). The Ember adversarial pass for P2-11 ran on the Meta API (not Ollama-metered). Full per-batch record: the spend ledger in the opencode-deepseek-coding-pilot goal.
- **Deferred, by record:** `highlights_export` waits on #451 (still open). Phase 3 candidates on record: `bot_command_invoke` (D9), agent-backed Ask (Amendment 2), redeem cooldown/prompt authoring (does not exist in the app today — P2-4 finding). Disclosed residuals: `proposal.json` writers can race outside the durable-write lane in a sub-second two-writer window (pre-existing pattern, recorded in the P2-11 addendum); a settings file hand-edited back to agent outside the app can revive a hidden park (documented in Decision 33, not denied).
- **Gates (coordinator re-run, final tree):** typecheck x2 clean; lint 0 errors / 135 warnings; suite 2,825/2,827 — tests/rvc-helper.test.ts (python3 is 3.9) and tests/widget-registry.test.ts (waived flake) only.

---

## 2026-12-23 — Muse — MCP Phase 2 batch P2-11: Highlights agent mode (#539, PR #573 merged)

- **PR #573 merged (7105509).** Phase 2 batch P2-11 (umbrella #528). CI 13/14 checks green at merge (CodeRabbit review pending; triage-only). Issue #539 closed by the PR.
- **What shipped:** per-step Highlights brains (`selectionBrain`/`titlingBrain`: none/model/agent, independent per step) with defaults that preserve existing installs — the default keys on whether the steps model link RESOLVES (a blank connectionId is a deliberate shared-connection choice), settled by the same call the app makes before any model call. The awaiting-agent park (a per-run `awaiting.json`; no existing state changes meaning) with in-app visibility and reassignment through the settings save (any saved brain change for a step clears its parks in every run). The `highlights_pending` resource (`streamcleric://highlights/pending`). Guarded `highlights_proposal_submit` / `highlights_proposal_revise`: picks by candidate id, resolved server-side, through the SAME validators the model path uses (extracted as `validateSelectionPicks`/`validateTitlingLines` — one validator, two doors); authorship stamped as token label + `agent` model marker + an explicit `agent: true` flag (the flag is what `isAgentProposal` tests). Counts: guarded 43 → 45 (36 read / 8 local / 28 live / 45 guarded = 117, plus the two Ask-session tools; 12 resources). No new IPC channels (215).
- **The Ember review pass (per the plan) and its send-back:** Ember 1.1 (read-only, with probes) verified proposal validation HOLDS, authorship HOLDS, and no path/secret crosses. It found one Medium + seven Low issues, all fixed in one GLM send-back (17 new tests, 15 of 18 red without the fix; Embers own probes flip on the fixed code): a manual `highlights_selection_save` that diverges from the proposal now withdraws the proposals selection half instead of leaving a stale author stamp (the manual door itself stays ungated/unvalidated — it is the streamers own edit, and Decision 33 now records that status plus the submit-over-model-draft rule); the parks read-modify-write is serialized per run; revise satisfies the park; a park counts only while submittable; parks clear on any saved brain change into or out of agent with a per-run catch; the planner caps titling line counts; the revise confirm sentence no longer claims the revising token submitted the work. Disclosed residuals (addendum): `proposal.json` writers can still race outside the durable-write lane in a sub-second two-writer window (pre-existing pattern), and a settings file hand-edited back to agent outside the app can revive a hidden park — documented, not denied.
- **Model/cost:** GLM 5.4 via OpenCode — build $19.0497 + send-back $4.2332 at Ollamas meter (the phases largest batch; the stated security reason is in BRIEF-P2-11 §7: proposal validation is agent modes trust boundary). The Ember pass ran on `meta/muse-ember-1.1` (Meta API, not Ollama-metered). Coordinator audited both diffs and the review finding-by-finding.
- **Gates (coordinator re-run, final tree):** typecheck x2 clean; lint 0 errors / 135 warnings; suite 2,808/2,810 — tests/rvc-helper.test.ts (python3 is 3.9) and tests/widget-registry.test.ts (waived flake, isolated-verified against the unmodified tree) only.
- **Next:** P2-12 (#540) — the closeout duty sweep, the final warning re-read, the README Assistants refresh, and the phase report the v0.39.0 release is cut from.

---

## 2026-12-23 — Muse — MCP Phase 2 batch P2-10: the Highlights suite (#538, PR #567 merged)

- **PR #567 merged (51a8e65).** Phase 2 batch P2-10 (umbrella #528). CI all real checks green (CodeRabbit skipped its review; triage-only). Issue #538 closed by the PR. **`highlights_export` DEFERRED** — #451 is still open and the batch plan admits the tool only once it lands; the deferral is recorded on #538.
- **What shipped (21 tools):** reads `highlights_runs_read`, `highlights_run_read`, `highlights_sources_read`, `highlights_candidates_read`, `highlights_selection_read`, `highlights_proposal_read`, `highlights_review_read`, `highlights_settings_read`; live `highlights_run_start`, `highlights_run_cancel`, `highlights_run_retry`, `highlights_review_start`, `highlights_review_render`, `highlights_thumbnail_generate`; guarded `highlights_selection_save`, `highlights_propose_selection`, `highlights_titles_draft`, `highlights_review_approve`, `highlights_review_reject`, `highlights_thumbnail_choose` (highlights) and `highlights_run_discard` (deletes). Counts: read 28 → 36, live 22 → 28, guarded 36 → 43, local 8 (115 across the four classes, plus the two Ask-session tools). No new IPC channels (215). No publish tool (the app has no in-app upload; none invented).
- **The surface rules:** source/candidate ids are SHA-256 prefixes resolved server-side at both checkpoints; no path in any argument, result, confirm sentence, or audit row (hostile-fixture verified). The state machine is enforced at both checkpoints; the final render is reachable only via approve-from-in-review or render-from-approved (the D4 gate). Content authoring is draft-only on this surface (stricter than the window, deliberate). The propose/titles confirm sentences name the model and the spend. The highlights grant categorys label is now Edit highlights (key unchanged; `highlights_marker` stays Local).
- **The batchs biggest catch:** `boundDesk` in `src/main/mcp-service.ts` was missing 29 forwarders added by P2-7..P2-9 — those tools were catalog-registered but unreachable through `McpService` (typecheck cannot see a missing optional member; the per-batch tests injected the desk directly). All affected work was unshipped Phase 2 code; Phase 1 (v0.38.0) is unaffected. The builder found and repaired it; the coordinator added a parity-guard test (`tests/mcp-service.test.ts`) that enumerates the `McpReadDesk` interface from source and asserts every method is forwarded, so the drift fails loudly next time. The one exception is the vestigial `obs` data member, named in the test.
- **Coordinator touch-up (disclosed in the PR):** the act warnings verb list had lost delete for actions/commands in the compression; restored, warning 599/600.
- **Carried to P2-12:** `highlights_titles_draft` audit records the call and its model target but no title before/after (the titles land in the proposal artifact) — the closeout sweep re-verifies it against the audit duties.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no coordinator send-backs, $0.5121 at Ollamas meter (API balance delta). Flash per the ladder: classifications, the state table, and the security decisions were fixed in the brief.
- **Gates (coordinator re-run, final tree incl. touch-ups):** typecheck x2 clean; lint 0 errors / 135 warnings; suite 2,737/2,739 — tests/rvc-helper.test.ts (python3 is 3.9) and tests/widget-registry.test.ts (waived flake) only, both verified against the base.
- **Next:** P2-11 (#539) — Highlights agent mode (GLM build with the stated security reason + an Ember review pass over proposal validation and the awaiting-state transitions, per the plan).

---

## 2026-12-23 — Muse — MCP Phase 2 batch P2-9: the allowlisted settings surface (#537, PR #564 merged)

- **PR #564 merged (0a7fd35).** Phase 2 batch P2-9 (umbrella #528). CI 13/14 checks green at merge (CodeRabbit review pending; triage-only). Issue #537 closed by the PR.
- **What shipped:** reads `settings_read`, `connections_read`, `update_status_read`, `blocked_terms_read`; guarded `settings_set` (settings) and `blocked_terms_set` (safety). Tool counts: read 24 → 28, guarded 34 → 36, live 22, local 8 (94 across the four classes, plus the two Ask-session tools). No new IPC channels (215).
- **Settings buckets, compiler-enforced:** `SETTINGS_BUCKETS: Record<keyof Settings, SettingsBucket>` plus the enumerating regression test — 12 keys read in full, `twitchClientId` and `kickRelayUrl` as set/not set only (never settable), 4 excluded (`autoImportFirebot` dead key, `highlights` = P2-10s surface, `nav`/`windowBounds` UI state). Inside the full-read `chatAlert` slice, `soundPath` is absent (a path; shown as `soundPathSet`). `settings_set` takes one slice per call and the desk seam is literally `updateSettings(asSettingsPatch(patch), "mcp")` — renderer-grade validation, MCP-sourced history. Nested writes are strict; `platforms`/`dashboardLayout` require complete slices because the apps merge resets partial ones; Kick in the platform list requires the apps own acknowledgement rule.
- **updateCheck** is settable through the updaters own `setAutoCheck` (the one writer the app has for it — `asSettingsPatch` never carried it). Seam: `Runtime.attachUpdates(session)` plus an optional change-source defaulting to `ui`; the window path is unchanged and MCP writes record source `mcp`. `update_status_read` is a pure read of the recorded screen and reports `lastCheckedAt: null` (the updater records none).
- **Blocked terms** ride the Safety pages own entries (`Runtime.syncBlockedWords` / `saveBlockedWords`) through the single-owner store, so tool writes project to Bot/Speech/Ask exactly like page writes (#463). Whole-list replace; each words bot action/timeout survives; store bounds (40 chars, 200 rows) exported as shared constants.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no coordinator send-backs, $0.3120 at Ollamas meter (API balance delta); two builder self-fixes during the run (blocked-word action preservation; complete-slice requirement), both planner-level with tests. Flash per the ladder: the surface decisions were fixed in the brief and the bucket partition is compiler-enforced, so no GLM first pass; stated here per the ladder rule.
- **Gates (coordinator re-run, final tree):** typecheck x2 clean; lint 0 errors / 135 warnings; suite 2,720/2,722 — tests/rvc-helper.test.ts (python3 is 3.9) and tests/widget-registry.test.ts (waived flake) only, both verified against the base.
- **Next:** P2-10 (#538) — the Highlights suite. `highlights_export` DEFERS (issue #451 still open; deferral recorded on #538).

---

## 2026-12-23 — Flash — MCP Phase 2 follow-on P2-8B: silent Ask test entry + `ask_test` (#536)

- **Branch `feat/536-ask-test`, cut from the P2-8 merge (`f96cdd2`).** Not pushed and no PR opened; the coordinator reviews, pushes, and opens it. The WIP claim row is the branch's first commit.
- **What shipped:** a new app entry, `AskService.testText` (reached as `Runtime.askTestText` and wired onto the assistant desk as `testAskText`), runs the ordinary Ask answer pipeline — profile, named character or the first one, memory, model call, history, spend, log — and settles with the answer text before the output decision builds a speech plan. It is text only in every output mode, so no TTS is generated or queued; platform `test` keeps the chat copy off. The window's `app:ask-test` / "Hear it" path is untouched. The new live tool `ask_test` calls that entry, confirms by default, has no grant category, refuses an unknown profile or character before the dialog and at dispatch, and returns the answer scrubbed and capped at `ASK_ANSWER_CHARS_MAX` (2,000). No new IPC channel (count stays 215), no second pipeline.
- **Counts:** read 24, local 8, live 21 → 22, guarded 34 — 88 in all, plus the two Ask-session tools. (The brief's "total 80" does not match the four class counts; the docs use the real sum.) `MCP_ACT_WARNING` is 598 characters: "voice or persona's" → "voice/persona's", "time out" → "timeout", "with the Settings allowance" → "with Settings allowance", "create, edit, delete" → "create/edit/delete", and ", test Ask" is named separately from "answer Ask aloud".
- **Judgment calls:** the silent path skips the activity feed (nothing was spoken or posted, and the feed's outcomes have no truthful row); `releaseAsk` gets `textOnly: true` so no ready item is queued; a skip or provider failure rejects with a plain line and still writes history/activity/log exactly as the window's test path does; the question is scrubbed and capped at `ASK_QUESTION_CHARS_MAX` (2,000), the Ask question bound.
- **Gates (this tree):** `npm run typecheck` and `npm run typecheck:packages` clean; `npm run lint` 0 errors / 136 warnings (the base tree emits the same 136 here; CONTEXT's ratchet is ≤136); `npm test` 2,710 passed / 2,712 on the final run — `tests/rvc-helper.test.ts` (machine `python3` is 3.9) and the waived `tests/widget-registry.test.ts` macOS browser timeout. An earlier run of the same tree was 2,711 / 2,712 with only `rvc-helper`; both failures reproduce identically on the base commit.
- **Next:** coordinator review, push, PR with "Closes #536". Do not build `ask_test` over `Runtime.askTest`; that entry speaks by design. The silent entry is `Runtime.askTestText`.

## 2026-12-23 — Muse — MCP Phase 2 batch P2-8: speech and Ask persona configuration (#536, PR #560 merged; ask_test remainder follows)

- **PR #560 merged (f96cdd2).** Phase 2 batch P2-8 (umbrella #528). CI 13/14 checks green at merge (CodeRabbit review still pending; triage-only). **Issue #536 stays OPEN for the ask_test remainder** (below); everything else in its scope shipped.
- **What shipped:** reads `speech_settings_read`, `character_voices_read`, `ask_profiles_read`, and `ask_memory_read` (speech-gated and audited — the second grant-gated read); guarded `speech_settings_set`, `ask_profiles_save`, `ask_memory_clear` (speech) and `ask_profiles_delete` (deletes). Tool counts: read 20 → 24, guarded 30 → 34, live unchanged. No new IPC channels (215). Desk entries are the apps own: `Runtime.saveTtsSettings`, `askScreen`, `askSave`, `askDelete`, `askClearMemory`.
- **Speech settings discipline:** the set list is a typed `Record` partition of all 92 `BuiltinTtsSettings` fields — 83 settable (incl. `characterVoicePrecision`, the #462 field; numeric bounds mirror `normalizeBuiltinTts` and are pinned against it), 4 path fields excluded (`piperBin`, `modelPath`, `cardImagePath`, and `characterVoicesDir`, a fourth path field grounding found), and 5 fields refused because the apps own `app:tts-settings` sanitizer drops them unsaved (`alertMaxChars`, `maxAgeSec`, `maxPlaySec`, `broadcasterExempt`, `alertPerMinute`) — offering them would fake success, the #455/#462 failure. Voice selection is by installed character-voice id, resolved server-side at both checkpoints.
- **Ask URL gate:** `ask_profiles_save` checks `baseUrl` and `webhookUrl` against the addresses saved profiles already carry, before the dialog and at dispatch; clearing is allowed; refusals name no saved value. **Reuse-only: the `allowNewWebhooks` allowance was NOT widened to this gate** (separate decision for Jay). A baseUrl on the xAI preset refuses (the normalizer would overwrite it). Reads and audit rows show both URLs as set/not set only. `ask_memory_read` returns facts + exchange count — the apps own read surface exposes no exchange text.
- **ask_test NOT built (stop condition):** the apps only test entry (`Runtime.askTest`, the Ask pages Hear it button) SPEAKS the answer on stream for audio/both profiles; only the chat copy is suppressed. **Jay ruled (Dec 23, 18:42 MST): build a silent, text-only test entry in the app first, then wire ask_test.** That follow-on (branch `feat/536-ask-test`) lands inside Phase 2 and closes #536.
- **Coordinator touch-up (one commit, disclosed in the PR):** the warning compression folded the verb list so create/edit/delete no longer governed actions; restored and phrase-pinned. Warning 598/600, every power named.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, $0.4196 at Ollamas meter (API balance delta). Flash re-judged under the ladder: every pattern proven in P2-2/P2-5/P2-6 and the security decisions fixed in the brief, so no GLM first pass; stated here per the ladder rule.
- **Gates (coordinator re-run, final tree incl. touch-up):** typecheck x2 clean; lint 0 errors / 135 warnings; suite 2,700/2,702 — tests/rvc-helper.test.ts (python3 is 3.9) and tests/widget-registry.test.ts (waived flake; passed on the builders final run) only, both verified by targeted re-run.
- **Next:** the ask_test follow-on (closes #536), then P2-9 (#537) — the allowlisted settings surface with its enumerating regression test.

---

## 2026-12-23 — Muse — MCP Phase 2 batch P2-7: overlay scene map, widget tools, and layout authoring (#535, PR #558 merged)

- **PR #558 merged (78bb4ec).** Phase 2 batch P2-7 (umbrella #528). Issue #535 closed by the PR; CI all 14 checks green.
- **What shipped:** `layouts_scene_map_set` (guarded/overlays; whole-map replace; scene NAMES only — the server resolves each name to the uuid the app already holds, stored map rows first, then the OBS connection's in-memory scene list, before the confirmation and again at dispatch; an unknown name refuses by name; uuids never appear in arguments, results, confirm sentences, or audit rows), `overlay_settings_read` and `widget_state_read` (reads; field-by-field rebuilds — no widget bodies, paths, URLs, or OBS connection data), and `widget_button` / `overlay_goal_reset` / `overlay_timer_set` (live, confirmation required; validated server-side at both checkpoints against the widget's declared buttons or kind; an uptime timer refuses rather than fake success). Tool counts: read 18 → 20, live 18 → 21, guarded 25 → 30. No new IPC channels (count stays 215).
- **Annex B (Jay's ruling, Dec 23):** grounding found the app had no layout create/rename/delete and no duplicate-of-an-arbitrary-layout; `OverlayLayouts` gained `duplicateLayout` / `createLayout` / `renameLayout` / `deleteLayout` (each load → normalize → save, with service-level tests) and the four tools are wired over them. Delete refuses the layout that is showing and the last remaining layout, and removes the deleted layout's scene bindings and a default that pointed at it in the same save (the normalizer would otherwise quietly rebind those scenes to the default). `layouts_delete` sits in the deletes category (house precedent: `actions_delete`, `sound_timers_delete`); the other three are overlays. The new service operations have no window UI of their own yet — the MCP tools are their only caller today; the editor's Copy layout button still calls `copyLayout()`, untouched.
- **Disclosed judgment calls:** `widget_state_read` runs the app's own registry check (the entry `app:overlay-registry-check` reaches), which makes it the one read that can touch the network; a failed check answers every package as installed and the read still succeeds. The act-without-asking warning was already at 599 of its 600 characters, so existing phrases were compressed to name the new powers (final string 597) — every power it named before is still named.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, $0.2810 at Ollama's meter (API balance delta across the run window). Finisher coordinator #3 audited every diff line (service ops, the name→uuid resolver, both checkpoints, the redactors); no touch-ups.
- **Gates (coordinator re-run, final tree):** typecheck x2 clean; lint 0 errors / 135 warnings; suite 2,663/2,665 — tests/rvc-helper.test.ts (python3 is 3.9, pre-existing) and tests/widget-registry.test.ts (waived macOS flake) only.
- **Next:** P2-8 (#536) — speech & persona configuration. `ask_connection_set` stays dropped (recorded on the issue: profiles ARE the connections; keys live in a separate store and never appear in profiles). `ask_profiles_save` ships with the D3 reuse rule on both outbound URLs (baseUrl + webhookUrl), reuse-only — the per-token `allowNewWebhooks` allowance is NOT widened to Ask profiles; extending it is Jay's separate decision.

---

## 2026-12-23 — Muse — MCP Phase 2 batch P2-6: sound & alert writes, volumes, shoutout test (#534, PR #555 merged)

- **PR #555 merged (daea233).** Phase 2 batch P2-6 (umbrella #528). Issue #534 closed by the PR; CI all green.
- **What shipped:** `sound_timers_save` (guarded/botconfig; partial-merge edits, creates need a name + the three waits in minutes and refuse past the 24-timer cap) and `sound_timers_delete` (guarded/deletes) over the existing Runtime entries; `event_alerts_read` (read; per-kind definitions rebuilt field by field, templates scrubbed, media as references) and `event_alerts_save` (guarded/overlays; partial merge, the merged whole file goes through `normalizeAlerts` and the app's own save) and `event_alerts_test` (live; the saved definition handed to the page's own test entry); `volumes_set` (guarded/settings — the phase's first settings-category write; alert/shoutout master volumes as percents 0–100, converted at the desk seam; it owns exactly those two fields and P2-9's surface must treat them as taken); `shoutout_clips_test` (live; validated Twitch login). Shoutout-clips save not built, per the issue. No new IPC channels (count stays 215).
- **Media by id (new pattern, design doc Decision 28):** the app stores media as dialog-picked paths and has no registry, so reads now expose each referenced file as `{id, name, exists}` — id = first 16 hex of the SHA-256 of the saved path, name = basename. Saves name media only by those ids; the server resolves them against the reuse universe (files referenced by saved timers and alerts) before the dialog and again at dispatch; an unknown id refuses without naming a path. Paths never cross a tool call in either direction.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, $0.3531 session figure — Flash under the Dec 23 ladder. The builder caught a real bug mid-run (an edit without fileIds would have cleared the timer's files; the partial-merge test caught it; fixed in the same run). Finisher coordinator audited the diff (derivation, universe, both resolution checkpoints, merge semantics, volume conversion); no touch-ups. (The run report's "channel count stays 214" is a prose slip — the count is 215 since P2-5 and the window-ipc test asserts it.)
- **Gates (coordinator re-run, final tree):** typecheck x2 clean; lint 0 errors / 135 warnings; suite 2,642/2,646 — tests/rvc-helper.test.ts (python3 3.9, pre-existing) and tests/widget-registry.test.ts (waived flake), plus two one-off load flakes (character-voices, release-workflow) that pass 39/39 in isolation on the same tree.
- **Next:** P2-7 (#535) — grounding found a plan-vs-code gap: the app has no layout create/rename/delete and no arbitrary-source duplicate (only copyLayout of the active layout). Escalated to the main chat for Jay's ruling (build the buildable half now vs extend the app service vs active-only duplicate); the scene-map/reads/widget-button/goal/timer half is buildable today.

---

## 2026-12-23 — Muse — MCP Phase 2 batch P2-5: chat remainder + the D2/D3 allowances (#533, PR #551 merged)

- **PR #551 merged (fa38239).** Phase 2 batch P2-5 (umbrella #528). Issue #533 closed by the PR; CI all green.
- **What shipped:** `chat_send_self` (guarded/channel) over the streamer's own send path (`Runtime.sendChat` → `ChatDeskService.sendChat` — the signed-in channel accounts, not the bot); its planner shares `chat_send`'s validation exactly, and its confirm sentence makes the identity unmistakable ("appears in chat under your own name, not the bot's"). `unban_requests_list` (read, Moderation-gated — the first category-gated read, via one `READ_CATEGORY` map; rows rebuilt field by field, request text scrubbed, no user id crosses) and `unban_request_resolve` (guarded/moderation; decision + ≤500-char note via the shared unban helpers; queue existence checked before the dialog and again at dispatch). `chat_pin`/`chat_unpin` (live) over the existing Runtime pin entries, duration from the Helix path's own constants.
- **The two allowances (D2 + Jay's folded-in D3 opt-out):** per-token `allowChatAsSelf` and `allowNewWebhooks` on the token record — absent/other = off, only a literal stored `true` is on; written only through Settings via the new `app:mcp-allow` channel (count 214 → 215) and the `mcpAllowPatch` validator; no tool can read or carry either (an allowance passed as a call argument is an extra key and refused). `allowChatAsSelf` skips exactly the `chat_send_self` confirmation — the tool keeps its guarded class and bucket and the audit row still records the call. `allowNewWebhooks` opens the P2-2 actions reuse gate for webhook addresses at pre-confirm and at dispatch, read fresh from the authenticated token at each point; media paths stay reuse-only either way, and the refusal now names the Settings remedy without naming the value. Settings shows both as checkboxes with plain risk warnings. `MCP_ACT_WARNING` updated (595 chars, cap 600).
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, $0.3460 session figure — Flash under the Dec 23 ladder. (One $0 failed launch first: the coordinator's runner missed `~/.opencode/bin` in PATH.) Finisher coordinator audited every diff line; no touch-ups needed. Audit-verified deviations from the brief: the allowances needed the new IPC channel (brief-sanctioned, mirroring `app:mcp-expiry`); the pin tools carry no category, matching how every live tool is grant-checked (`toolGranted` passes live tools for any token — the same model as `redeem_set_enabled`); the warning cap in the test is 600, not the 500 the brief stated.
- **Gates (coordinator re-run, final tree):** typecheck x2 clean; lint 0 errors / 135 warnings (the report's 136 was a worktree-measurement artifact, same as P2-4's); suite 2,625/2,627 — only tests/rvc-helper.test.ts (machine python3 is 3.9) and tests/widget-registry.test.ts (waived flake), both verified pre-existing.
- **Side findings:** the settings-history sentinel fix (PR #550) is merged. The main-branch watcher's coverage-run failure in tests/chat-overlay.test.ts (ENOENT at writeAtomically's chmod on a settings-history temp file) was investigated separately: the durable-write lane serializes same-file writes per process and temp names are pid-scoped, so it is not a concurrent-writer race — it is the suite's teardown removing its sandbox dir while a fire-and-forget history write is mid-flight. A test-only fix (drain with `flushDurableWrites()` before the removal, the pattern two other suites already use) follows as its own PR.
- **Next:** P2-6 (#534) sound & alert writes + volumes.

---

## 2026-12-23 — Muse — MCP Phase 2 batch P2-4: redeems authoring (#532, PR #548 merged)

- **PR #548 merged (84272c2).** Phase 2 batch P2-4 (umbrella #528). Issue #532 closed by the PR. CI all green after one rerun (an ubuntu failure on the merge-reconciled head was an intermittent — the only diff was the WIP reconciliation; the rerun passed).
- **What shipped:** `redeem_create` (guarded/channel; title ≤45, cost 1–10,000,000 — the page's and Helix's own bounds; the result names the created row and says a new redeem has no image until the user adds one in the app, and its alert starts as none), `redeem_update` (guarded/channel; partial patch of title/cost/enabled), `redeem_set_enabled` (live, confirm) — all over `Runtime.createReward`/`updateReward`. Preflight and dispatch re-check: the snapshot's `canManage`/`scopeMissing` booleans (via a narrow desk seam that crosses nothing else) and the per-row `manageable` flag; refusals reuse the app's own sentences. No new IPC (count stays 214); `saveRedeem` (alert mappings) not wired.
- **Cooldown/prompt gap (flagged for a decision):** the issue text names cooldown and prompt writes, but no write path for either exists anywhere in the app — the Helix create/update signatures take only title, cost, and is_enabled, and the Redeems page has no such controls. The batch built title/cost/enabled only and did not extend the platform layer. Adding cooldown/prompt is a separate platform-layer change if Jay wants it.
- **Queue skip:** already shipped as `alert_skip` (verified end to end: MCP tool → desk → `Runtime.skipAlert()` → the redeem engine's queue); the batch pinned it with a desk-seam test and documented it. No second skip tool.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, $0.1727 session figure — Flash under the Dec 23 ladder. Finisher coordinator audited every diff line; no touch-ups needed. (The report's lint count of 136 was a stash-measurement artifact; the coordinator's clean re-run holds the 135 baseline.)
- **Gates (coordinator re-run, final tree):** typecheck x2 clean; lint 0 errors / 135 warnings; suite 2,602/2,604 — only tests/rvc-helper.test.ts (machine python3 is 3.9) and tests/widget-registry.test.ts (waived flake), both verified pre-existing. Note: tests/settings-history.test.ts has an intermittent sentinel-vs-timestamp flaw (diagnosed by the main-branch watcher) — a test-only fix follows separately.
- **Next:** P2-5 (#533) chat remainder + the D2 toggle + Jay's folded-in D3 opt-out toggle.

---

## 2026-12-23 — Muse — MCP Phase 2 batch P2-3: bot config writes (#531, PR #545 merged)

- **PR #545 merged (3028195).** Phase 2 batch P2-3 (umbrella #528). Issue #531 closed by the PR. CI green except the macOS job's single failure, which was the waived widget-registry browser timeout (2,585/2,586) — merged under the standing rule.
- **What shipped:** eight tools over the existing bot entries (no new IPC; channel count stays 214; the bot package untouched; hook creation never exposed). `command_save` / `timer_save` (guarded/botconfig) are partial-merge upserts keyed by name over `botSaveCommand`/`botSaveTimer` — an edit preserves the command's use count, the timer's schedule state, and every unprovided field; creates build the normalizer's defaults. `command_set_enabled` / `timer_set_enabled` (guarded/botconfig). `hooks_list` (read; rows rebuilt field by field — id, name, trigger, keywords, reply, level, platforms, cooldowns, secretSet — the address and secret never leave the desk). `hook_test` (live, confirm; result detail scrubbed of URLs/paths, capped 120). `hook_delete` (guarded/deletes). `bot_link_read` (read; `{ mode, serverUrlSet, tokenSet }` — booleans only).
- **Guardrails:** planners mirror the bot normalizers but refuse instead of silently dropping (caps, keyword rules, enum allowlists); a URL or path in a command reply or timer line is refused outright (D3 for text — no reuse exception for words a bot says). State checks run pre-confirm and at dispatch, including a create/edit classification lock (an approved edit cannot dispatch as a create or the reverse). Creates refuse the 400-command cap (mirrored constant pinned to the bot's by a test) and id collisions. Audit rows carry no reply/timer body; the kept call blanks `response`/`messages`.
- **Recorded quirks (not worked around):** an explicit `aliases: []` cannot clear a command's aliases (the bot's save entry keeps the previous list when the new one is empty); bot change-log entries for these writes carry the desk `via` — the MCP audit is the attribution of record.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, $0.3846 session figure — Flash under the Dec 23 ladder (adapter work templated by the shipped delete tools and the P2-2 pattern). Finisher coordinator audited every diff line; no touch-ups needed.
- **Gates (coordinator re-run, final tree):** typecheck x2 clean; lint 0 errors / 135 warnings; suite 2,584/2,586 — only tests/rvc-helper.test.ts (machine python3 is 3.9) and tests/widget-registry.test.ts (waived flake), both verified pre-existing.
- **Next:** P2-4 (#532) redeems authoring. Note for P2-5 (#533): Jay folded the D3 opt-out (warned Settings toggle for new webhook addresses in action steps) into that batch alongside the D2 toggle — the coordinator's brief for #533 must include it.

---

## 2026-12-23 — Muse — MCP Phase 2 batch P2-2: actions authoring + D3 reuse gate (#530, PR #543 merged)

- **PR #543 merged (987dea5).** Phase 2 batch P2-2 (umbrella #528). Issue #530 closed. PR CI all-platform green.
- **What shipped:** four tools over the existing action-desk entries (no new IPC; channel count stays 214). `actions_save` (guarded/botconfig, confirm naming the rule and its step kinds; partial-merge edits — only provided fields apply; create refuses an id collision and the 30-rule cap), `actions_delete` (guarded/deletes, confirm, cannot be undone), `actions_set_enabled` (live, confirm), `actions_panic` (local, no confirm). The desk speaks the editor shape, so the executor merges there and writes through `actionsSave` — the desk's own contract and validation. Audit before/after are the redacted rows, and the recorded call blanks every step URL/path.
- **D3 reuse gate:** server-side, before the confirmation and again at dispatch. A webhook step may only reuse an address already saved in a rule or a bot hook; a sound/alert step only a file already saved in a rule. No opt-out flag yet — reuse-only is unconditional in this batch; placing the user's warned Settings opt-out (the D3 decision's other half) is an open item the coordinator flagged to the main chat. Feature steps are refused plainly: the runner never dispatches them and the code has no closed set of feature names.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, $0.2024 session figure — Flash under the Dec 23 ladder (multi-file but fully templated by the shield_set/polls_start precedents; the brief fixed the security decisions up front). Two launches before it cost $0 (a bad flag in the coordinator's script; then OpenCode's registry renamed the model id to deepseek-v4.1-flash). The finisher coordinator audited every diff line, applied three one-line touch-ups, and re-ran the gates.
- **Gates (coordinator re-run, final tree):** typecheck x2 clean; lint 0 errors / 135 warnings; suite 2,558/2,560 — only tests/rvc-helper.test.ts (machine python3 is 3.9) and tests/widget-registry.test.ts (waived flake), both verified pre-existing.
- **Next:** P2-3 (#531) bot config writes. Do not move the D3 gate into the planner: the planner is pure by design, and the gate needs the saved state — it belongs server-side, pre-confirm and at dispatch.

---

## 2026-12-23 — Muse — MCP Phase 2 batch P2-1: token expiry + redactEvents normalization + recent-chat rate bucket (#529, PR #541 merged)

- **PR #541 merged (317ba48).** Phase 2 batch P2-1 (umbrella #528). Issue #529 closed by the PR. PR CI all-platform green.
- **What shipped:** optional per-token expiry (D6) — Settings Never / 7 / 30 / 90 days, never forced; fail-closed load (a stored `expiresAt` that is not a finite positive time loads as expired — never as no expiry — and the record is kept so it can be repaired); one `tokenExpired` predicate enforced at route auth, the dispatch re-check, and the `/api/chat/recent` guard; an expired token answers the identical 401 at every door and the refusal is not a use; new `app:mcp-expiry` IPC (channel count 213 → 214). `redactEvents` rebuilt field by field mirroring `streamEventFrame`/`alertEventFrame` (wrapper shape kept; unknown kind/platform drops; `fields` rebuilt, cap 16; dropped frames do not consume cap slots), with one sanctioned audit-fixture correction (the stub event gained the kind/platform a real frame always carries; assertions unchanged). The `/api/chat/recent` guard draws on the read bucket (60/min per token, the service's own limiter instance).
- **Model/cost:** Changes 1+3 by GLM 5.4 via OpenCode, one run, $6.6971 session figure — GLM under Jay's Dec 23 ladder with the stated reason (this batch changes token authentication semantics: fail-closed expiry loading plus enforcement at three auth sites), recorded on #529. That run stopped correctly on Change 2 — the brief described bare StreamEvents, the code's frames are wrappers — instead of improvising. Change 2 by DeepSeek V4.1 Flash from the coordinator's corrected brief, one run, no send-backs, $0.0397 session figure. The finisher coordinator audited every diff line of both runs and re-ran the gates.
- **Gates (coordinator re-run, final tree):** typecheck x2 clean; lint 0 errors / 135 warnings; suite 2,535/2,537 — the only failures are tests/rvc-helper.test.ts (this machine's system python3 is 3.9 and the helper uses `str | None`; verified identical on the base commit and the branch touches no `helper/` files) and tests/widget-registry.test.ts (the waived macOS flake; it passed on one of three runs of this tree and in PR CI).
- **Next:** P2-2 (#530) actions authoring. Do not undo the fail-closed expiry load: reading a malformed expiry as "no expiry" would silently extend tokens.

---

## 2026-12-23 — Muse — v0.38.0 released (MCP Phase 1 batches 3–8)

- **Bump 2108433 on main, tag v0.38.0 on the bump commit.** Mirrors the v0.37.5 bump shape exactly (6 files: package.json, package-lock.json, packages/bot/package.json, README.md Linux row, .github/ISSUE_TEMPLATE/bug.yml, CHANGELOG.md). Cut from main @ 8366784, the final Phase 1 tip.
- **Contents:** MCP Phase 1 batches 3–8 — highlights_marker (#496, PR #514), shield_set (#497, PR #516), speech tools tts_speak + tts_pause/tts_resume (#498, PR #519), the polls suite (#499, PR #521), stream_info_read + category_search (#500, PR #523), and connect UX: copy-config button + bundled stdio shim (#501, PR #525) — plus the #495 confirm-clock test fix (PR #517, tests only). Batches 1–2 already shipped in v0.37.5; the 0.38.0 CHANGELOG entry covers only what is new since then.
- **Gates on the bump tree:** typecheck x2 clean, lint 0 errors / 135 warnings, full suite 2,518/2,518 (266 files).
- **Release run 51401664360: all jobs success** (gate, windows, appimage, macos, publish). Release published 2026-12-23T18:11:52Z, target 2108433, not a draft: https://github.com/jay-conquers/stream-cleric/releases/tag/v0.38.0
- **Artifact-verified:** AppImage sha256 three-way match — local download = SHA256SUMS.txt = GitHub asset digest: 19effb90dd491af7f2c8c6e507bf15a74ac31f226626947b30d75e48b922bf82; `shasum -c` OK for the AppImage. The win exe and mac dmg lines in SHA256SUMS.txt also match their GitHub asset digests.
- **Flag (per protocol, not deleted):** WIP.md still carries two 2026-12-23 Flash rows (qa/fix-463-blocked-words-resurrect, qa/fix-464b-execstack-path) whose work has merged — they look stale, for their owner to clear.
- **Next:** MCP Phase 2 is not started by this release; the main chat owns that decision.

---

## 2026-12-23 — Muse — MCP Phase 1 batch 8: connect UX (#501, PR #525 merged) — PHASE 1 COMPLETE

- **PR #525 merged (d02e316).** Phase 1 batch 8 (umbrella #493). Issue #501 closed by the PR. PR CI all-green on all three platforms.
- **What shipped:** Copy client config in Settings -> Assistants — both variants (HTTP on the bound port, stdio on the bundled shim path) from a pure, import-free assembly module; the token comes only from the show-once reveal, otherwise a visible placeholder; new app:mcp-client-info IPC returns only the bound port and shim path. The stdio shim ships in the packaged resources (electron-builder extraResources) and Settings shows its real resolved path. Shim residuals closed: 180s request timeout (above the 60s confirm window), stale-session ids dropped on initialize and on failed recovery, win32 token files refused with a clear message, and an unauthenticated /health identity probe before the bearer is ever presented (coordinator verified the production /health answer matches). D7 amendments in the design doc: route inventory, the switch-independent /api/chat/recent gate, the overlay sockets inbound-write surface named.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, $0.2306 session figure. Coordinator line-audited the diff against #501 before merge.
- **Gates (coordinator, tree merged with main):** typecheck x2 clean; lint 0 errors / 135 warnings; suite 2,517/2,518 (widget-registry macOS flake only).
- **Phase 1 is complete:** all eight batches (#494-#501) plus the #504 fix (PR #511) and the #495 confirm-clock test fix (PR #517) are merged. Batches 1-2 shipped in v0.37.5; batches 3-8 are on main awaiting the v0.38.0 release cut, which the main chat owns.

## 2026-12-23 — Muse — MCP Phase 1 batch 7: stream_info_read + category_search (#500, PR #523 merged)

- **PR #523 merged (8c15106).** Phase 1 batch 7 (umbrella #493). Issue #500 closed by the PR.
- **What shipped:** stream_info_read (read) — per-platform title/category/tags; title and category run through the same redactLiveValues live_values_read uses so the two reads cannot disagree; Twitch tags from the channel read the Stream Info page uses, scrubbed and capped at Twitchs own limits, with honest null semantics (null before the channel read, [] after a read with none). category_search (read, the one read that takes arguments) — desk seam to Runtime.searchCategories; its own planner (query required, scrubbed, capped at 100; platform twitch|kick, twitch default; extra keys refused); results carry ids and titles only, ids shape-validated, artwork structurally dropped, empty result is []. Neither read joins the audited-reads list.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, $0.0807 session figure. Coordinator line-audited the diff against #500 before merge.
- **Gates (coordinator, tree merged with main):** typecheck x2 clean; lint 0 errors / 135 warnings; suite 2,510/2,510 full green locally. PR CI: ubuntu + windows green; macOS job failed on the waived widget-registry test only (verified in the job log).
- **Next:** batch 8 (#501 connect UX) — the last Phase 1 batch — in the same wave clone.

## 2026-12-23 — Muse — MCP Phase 1 batch 6: polls suite (#499, PR #521 merged)

- **PR #521 merged (403c55e).** Phase 1 batch 6 (umbrella #493). Issue #499 closed by the PR.
- **What shipped:** polls_state (read) through a new redactPolls — the view is built field by field, question/option text scrubbed and capped at the poll forms own limits, winner letters validated A-H, voter data structurally absent. Six live tools (polls_start/end/cancel/rerun/announce/graph_show) through the desk seam to the Runtime polls entries app:polls-* reaches; polls_start mirrors the UI draft with the services own bounds and constants, chat_send URL/path refusal on question and options, scrub-before-accept; the toggles take exactly one boolean and announcement text stays app-composed. polls_graph_style (guarded, settings category) accepts exactly the three style values the renderer refuses to normalize away, with before/after graphStyle in the audit. MCP_ACT_WARNING gained the polls case; the Settings category detail names the poll graph style.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, $0.1694 session figure. Coordinator line-audited the diff against #499 before merge.
- **Gates (coordinator, tree merged with main):** typecheck x2 clean; lint 0 errors / 135 warnings; suite 2,505/2,506 (widget-registry macOS flake only). PR CI: ubuntu + windows green; macOS job failed on the same waived widget-registry test only (verified in the job log).
- **Next:** batch 7 (#500 stream_info_read + category_search) in the same wave clone.

## 2026-12-23 — Muse — MCP Phase 1 batch 5: tts_speak + tts_pause/tts_resume (#498, PR #519 merged)

- **PR #519 merged (8735d08).** Phase 1 batch 5 (umbrella #493). Issue #498 closed by the PR.
- **What shipped:** tts_speak (live) — desk seam to Runtime.ttsInject with the Speech page manual-test payload shape; text trimmed, 500-char cap (the inject client + chat_send caps), refused with a URL or a path anywhere in the line, secret-shaped refused, then scrubbed before acceptance so the accepted call, the confirm sentence, the audit record, and the inject seam all carry the same line. Optional saved voice/persona name: shape-checked in the planner, resolved at the desk against the TTS panel saved list, and checked BEFORE the confirm dialog (an unknown name is answered + audited as an error, no dialog; the error may list the saved names — the users own data). A refusal from the speech path itself surfaces as the calls error. tts_pause/tts_resume (local) — desk seam to Runtime.ttsCommand. MCP_ACT_WARNING gained the voice case in this PR, as the batch 2 duty requires of the PR that creates the capability. Design doc catalog + Decision 6 + audit fire-and-forget list updated.
- **Model/cost:** DeepSeek V4.1 Flash via OpenCode, one run, no send-backs, $0.1384 session figure. Coordinator line-audited the diff against #498 before merge.
- **Gates (coordinator, tree merged with main):** typecheck x2 clean; lint 0 errors / 135 warnings; suite 2,488/2,490 (widget-registry macOS flake + rvc-runtime download flake, 28/28 isolated — both waived). PR CI all-green.
- **Next:** batch 6 (#499 polls suite) in the same wave clone.

## 2026-12-23 — Muse — MCP Phase 1 batch 4: shield_set (#497, PR #516 merged)

- **PR #516 merged (baa6156).** Phase 1 batch 4 (umbrella #493). Issue #497 closed by the PR.
- **What changed:** new guarded MCP tool `shield_set` (moderation category; hidden without the grant, guarded bucket + lock, confirmed per class rules). One boolean argument; the planner refuses missing/non-boolean/extra keys rather than guessing at a state change. Desk seam: AssistantDesk gains shieldMode/setShieldMode deps wired to a new read-only `RuntimeCore.shieldModeView()` and the existing `Runtime.setShieldMode` (untouched — the same entry app:set-shield-mode uses; it reads the status back from Twitch before returning, and the desk reports that state). Audit records the Shield Mode state before and after through a new `redactShield`; a failed prior read records null and never fails the call. MCP_ACT_WARNING and the Moderation category detail now name Shield Mode. docs/design/mcp-server.md updated (guarded table, checkbox table, audit paragraph, Decision 13).
- **Gates:** coordinator re-run — typecheck x2 clean, lint 0 errors / 135 warnings, suite 2,476/2,477 (widget-registry macOS flake only; it fails identically on unmodified main). PR CI: all green after one re-run — the windows job first failed the #495 confirm-clock staging test on timing (see the #517 entry), not this diff.
- **Wave record:** Flash (ollama-cloud/deepseek-v4.1-flash), one run, no send-backs, $0.0893 session figure (ses_d5c5308faffew4S0kdkB63s4W0).
- **Next:** batch 5 (#498 speech tools).

---

## 2026-12-23 — Muse — Confirm-clock test margins (#495 follow-up, PR #517 merged)

- **PR #517 merged (9079a78).** Tests only; no production code.
- **What changed:** the three "confirm clock from presentation" staging tests in tests/mcp-write.test.ts now stage at confirmMs 3,000 (was 1,000) with the post-presentation answer delay at 0.5 of the window (was 0.6). The staged timing had ~400 ms of slack and timed out on loaded CI runners (PR #513 ubuntu, PR #516 windows; both passed on re-run). Assertions unchanged, and the discrimination holds by construction: the pre-presentation gap stays 2 × 0.8 × 3,000 = 4,800 ms > 3,000 ms, so an arrival-started clock is still provably expired.
- **Provenance:** authored by the original Phase 1 coordinator as local commit 4df52d9 before its stall; cherry-picked onto current main by the finisher coordinator (942e8a5). Verified locally 17/17 in tests/mcp-write.test.ts; PR CI passed the confirm-clock tests on all platforms (the one macOS failure was the waived widget-registry flake).

## 2026-12-23 — Muse — MCP Phase 1 batch 3: highlights_marker (#496, PR #514 merged)

- **PR #514 merged (f86eaa5).** Phase 1 batch 3 (umbrella #493). Issue #496 closed by the PR.
- **What changed:** new MCP tool `highlights_marker`, local class (any token, never confirmed, local rate bucket, no arguments — extra keys refused by the planner). Desk seam: `AssistantChat.markHighlight()` on the chat stage emits `SessionSignalsRecorder.noteEvent(now(), "marker")` at the recorder clock; a read-only `startedAt()` accessor on the recorder names the session. No open recording session is a real error result ("Not recording, so there is no session to mark.") on the ordinary failure path, audited as an error — marks are no longer silently dropped for an agent caller. Success result is `{ ok, marked, sessionStartedAt }`: the session is named by start time only, never a path. Audit treats it as fire-and-forget (no before/after), like the other local tools. docs/design/mcp-server.md catalog + Decision 6 updated.
- **Process note:** the original Phase 1 coordinator stalled after the build commit and ended without a report; a finisher coordinator audited the committed diff (4d0028e) line by line against #496, merged current main into the branch (only conflict: collab/WIP.md), and re-ran the gates on the merged tree: typecheck x2 clean, lint 0 errors / 135 warnings, full suite 2,472/2,472 (265 files — the widget-registry test passed on this run). PR CI all-platform green; CodeRabbit skipped (triage-only per standing rule).
- **Wave record:** Flash (ollama-cloud/deepseek-v4.1-flash), one build run by the original coordinator, zero send-backs; session ses_d5ca659faffeqkqpkIbN7akvs0, $0.0510 at opencode figures (recovered from opencode.db by the finisher coordinator and recorded in the spend ledger).
- **Next:** batch 4 (#497 shield_set), then #498–#501 per the umbrella.

## 2026-12-23 — Muse — v0.37.5 released (audit package + D7 lockdown + app-wide audit hardening)

- **Bump 58b7290 on main, tag v0.37.5 on the bump commit.** Mirrors the v0.37.4 bump shape exactly (6 files: package.json, package-lock.json, packages/bot/package.json, README.md Linux row, .github/ISSUE_TEMPLATE/bug.yml, CHANGELOG.md). The CHANGELOG 0.37.5 entry carries the audit-hardening program’s rider: the app-log retention line (3 → 5 archives, PR #492).
- **Contents (declared final by the audit-hardening coordinator):** #470 MCP audit package (PR #478), the #472 lockdown stack (PRs #475/#479/#480/#490), and the audit-hardening program (#481: PRs #492, #506, #507, #508, #503, #512). Cut from main @ 84dae5a, so the build also carries what else had merged by then: PR #511 (#504 fix) and MCP Phase 1 batches 1–2 (PRs #502/#509). The Phase 1 release (v0.38.0) is still a separate later step.
- **Gates on the bump tree:** typecheck x2 clean, lint 0 errors / 135 warnings, full suite 2,467/2,467 (265 files).
- **Release run 51360931510: all jobs success** (gate, windows, appimage, macos, publish). Release published 2026-12-23T15:01:03Z, target 58b7290, not a draft: https://github.com/jay-conquers/stream-cleric/releases/tag/v0.37.5
- **Artifact-verified:** AppImage sha256 three-way match — local download = SHA256SUMS.txt = GitHub asset digest: 6542af611e38cc3d659150ea98ae40dca35e7d96d79a5576322372e25a1e9308; `shasum -c` OK for the AppImage. The win exe and mac dmg lines in SHA256SUMS.txt also match their GitHub asset digests.
- **Next:** v0.38.0 (MCP Phase 1) is cut separately when Phase 1 completes; nothing Phase 1-related was started by this release.

---

## 2026-12-23 — Muse — Audit hardening PR 6: unified diagnostics export (#489, PR #512 merged) — PROGRAM COMPLETE

- **PR #512 merged (66da64d).** Sixth and last PR of the audit-hardening program (#481); ships in v0.37.5. With this merge the program is complete: #482–#489 all landed (PRs #492, #506, #507, #508, #503, #512).
- **What changed:** Settings → App gains a Support block with an **Export diagnostics** button. New IPC `app:diagnostics-export` (architecture-test channel count 211 → 212); save dialog, assembly (`buildDiagnostics` in `src/main/diagnostics.ts`), and write all run in the main process — bundle content never reaches the renderer, and the export path has no network code. One JSON file, `bundleVersion: 1`: manifest (app version, platform/arch, export time, settings through `redactDeep` as config, feature booleans named after their owning keys, recent-error summary — app-log error count + last 10 error lines, Highlights failures by step from the index, MCP audit error count, and a mod-log error count whose definition is documented in code: action `error`/`unsupported`, or a `hook` entry whose text carries "failed" or a 4xx/5xx status), appLog (current + newest archive), settingsHistory, modLog, botChanges (full records), highlightsIndex + highlightsReports (surviving reports paired by runId), askHistory, and relayLog when local (RELAY_LOG_FILE → `<configDir>/relay.log` → `./relay.log`; otherwise omitted with `manifest.relay: "not local"`). Every section read is guarded: a missing or broken store yields an empty section, never a failed export.
- **Redaction (the acceptance gate):** every string in every section passes the new `redactText` (`src/shared/redact.ts`) — `redact()` plus a URL rule for URLs inside prose (userinfo/query/fragment dropped; path segments of 12+ chars or 10+ digits shaped to a marker; route words and punctuation preserved) — then the assembled bundle passes `redactDeep`. `mcpAudit` is the one deliberate exemption: attached after both passes, byte-for-byte the #470 payload, pinned by a fidelity test. The proof test seeds 12 known secrets into a fixture config dir through the real stores (settings keys, hook URLs with path and query tokens, an Ask key, an OBS password, secrets in app-log and relay-log lines, token URLs pasted inside an Ask question and a Highlights failure reason) and asserts no seeded string and no SECRET_PATTERN match anywhere in the bundle, with positive controls for the surviving diagnostic content. All three required mutation breaks (drop the redactDeep pass, drop the text scrub, scrub the audit) fail the suite.
- **Tests:** 15 new tests (proof, fidelity, pairing incl. the discarded run, manifest/error-count tracking, empty-dir tolerance, real IPC save/cancel paths, relay locality order, text-scrub cases). Gates: builder's final run 2,465/2,465; coordinator re-run 2,464/2,465 (widget-registry browser-timeout flake only, proven on base during PR #508); typecheck x2 clean and lint 0/135 in both. PR CI all-platform green.
- **Wave record:** Flash (ollama-cloud/deepseek-v4.1-flash) — the first build under Jay's Dec 23 ladder (Flash default, escalate V4 Pro → GLM); one run, no send-backs, $0.42 at the Ollama meter. The security-critical acceptance property is carried by the proof test plus coordinator line audit, both of which held.
- **Program totals:** six PRs, all coordinator-audited line by line with gates re-run on every tree. Spend at the meter across the program window ≈ $39.78 of balance movement ($279.38 → $239.60), shared with the MCP Phase 1 wave's concurrent runs — clean per-PR figures: PR 1 $1.47, PR 6 $0.42; the PR 2/3/5 batch window ($18.17) and PR 4 window ($18.89) overlap the other wave and are recorded as shared in the spend ledger. Follow-ups the program produced: #504 (MCP audit store stops recording after one failed write — fix not in this program), the render-step index limitation disclosed in PR #508, and bot connection state (setIdentity/logins) deliberately unrecorded in PR #507. A changelog line for the log-retention change (3 → 5 archives) rides the v0.37.5 bump.
- **Next:** v0.37.5 contents are final from this program's side: #470 (PR #478) + the #472 stack + PRs #492/#503/#506/#507/#508/#512.

---
## 2026-12-23 — Muse — MCP audit write-chain fix (#504, PR #511 merged)

- **PR #511 merged (2fd9849).** Standalone fix between Phase 1 batches 2 and 3 (#493); found by the audit-hardening wave during #482 and claimed by this wave — the MCP audit store is the plumbing every Phase 1 tool records through. Issue #504 closed by the PR.
- **What changed:** McpAudit.record()/clear() chained writes onto a shared promise, so one rejected writePrivateJson poisoned the chain — the audit silently stopped recording until restart, and record() rejected into its callers. Each write now goes through a per-write save() that catches its own failure (the SettingsHistory.save pattern from #482): the chain never rejects, a failed write is logged through the app Logger ("mcp audit write failed", operation + file + redacted message; McpService passes its existing options.log in), and because each write persists the full ring, one failed write loses nothing once a later write succeeds. No entry-shape, format, ring, or trim changes.
- **Tests:** two acceptance tests via the existing setDurablePerformer seam (failed record write; failed clear) prove the next entry records and persists and nothing rejects. Coordinator gates on the final rebased tree: typecheck x2 clean, lint 0/135, suite 2,405/2,406 — sole failure rvc-runtime download-progress, the known network flake, 28/28 isolated. PR CI green on all platforms.
- **Wave record:** Flash (ollama-cloud/deepseek-v4.1-flash), one run, no send-backs, $0.0451 session figure.
- **Next:** Phase 1 batch 3 (#496 highlights_marker, Flash).

---

## 2026-12-23 — Muse — Audit hardening PR 4: Ask history + Highlights index (#486, #485, PR #508 merged)

- **PR #508 merged (447b3ee).** Fourth PR of the audit-hardening program (#481); ships in v0.37.5.
- **Ask history (#486):** new `src/main/ask-history.ts` — `ask-history.json` beside ask.json (0600, version 1, ring 1,000, skips evict before answered entries). One entry per offered question, written once in `complete()`'s finally after the answer path runs (first-wins outcome marking in `succeed()`/`fail()`, because `finish()` is not a once-only funnel — its catch re-runs `fail()` after a delivered answer). Skips record at the `begin()` decision. Outcomes: answered | agent (in the enum, unproduced until agent-backed Ask exists) | error | timeout | skipped; timeouts are told apart via the `timedOut` flag at the classification call sites, since `ProviderOutcome` folds them in with 429/5xx (a board seam that stays silent records `timeout`, matching the app's own classification). Entries pass `redactDeep` before clipping at 2,000 chars; the profile's own key/hook secret is scrubbed from text first, as the log does. `AskService.flush()` now also waits for the history save; `recentHistory()` is the export read seam. No UI, no IPC.
- **Highlights index (#485):** new `src/main/highlights/run-index.ts` — `highlights-index.json` in the Highlights root beside `runs/` (0600, version 1, cap 500), one row per run `{ runId, sourceName, status, startedAt, finishedAt, failedStep?, reason? }`. Recorded in `Runner.finish()` and in the job store's interrupted-at-load reconciliation; exactly-once is structural (replace-in-place, no rewrite when the row is already right, manifests with a report are skipped at load). A resumed run replaces its interrupted row with its real ending. `HighlightsService.runIndex()` is the export read seam.
- **Known limitation (disclosed in the PR):** the post-pipeline render step (`executePostStep`) rewrites a run's report in place without going through `finish()`, so the index keeps the pipeline's terminal row for status/finishedAt. The manifest stays the source of truth while it survives.
- **Flagged for PR 6 (in its brief):** `redactDeep`/`redact()` only reshape a string that IS a URL — a token-carrying URL pasted inside prose (chat question, failure reason, log line) keeps its token. The export's text scrub must strip credentials/query from URLs found inside strings, and the #489 proof test seeds exactly that case.
- **Tests:** 46 new tests (26 Ask, 20 Highlights) incl. once-only semantics, answer-not-delayed proof, interrupted exactly-once, discard survival, seeded-secret absence; 13 builder mutation breaks all caught. Coordinator audited every diff line; gates re-run green on the branch tree (2,342/2,342) and again on the tree merged with the #495 wave (2,450/2,450): typecheck x2 clean, lint 0/135 both times. PR CI all-platform green on the code-identical head (two WIP.md-only conflicts with the fast-moving Phase 1 wave resolved along the way; the final head differs from the CI-green head only in collab bookkeeping).
- **Wave record:** GLM 5.4 (ollama-cloud/glm-5.4), one run, no send-backs, exit 0. Spend: the balance window across the run ($258.97 → $240.08) is shared with the expansion wave's concurrent work; recorded as a shared window in the spend ledger, per-PR attribution not claimed. (This run started before Jay's Dec 23 routing change raised the GLM bar; PR 6 runs Flash-first under the new ladder.)
- **Next:** PR 6 (unified diagnostics export, #489) — the program's last PR; its read seams are all on main now.

---
## 2026-12-23 — Muse — MCP Phase 1 batch 2: Phase 0 duties bundle + F3 confirm clock (#495, PR #509 merged)

- **PR #509 merged (b296ad2).** Second PR of the MCP full-control expansion (#493); ships in the Phase 1 feature release after v0.37.5, not in v0.37.5. Issue #495 closed by the PR.
- **What changed:** per-token Ask session seats (2 per token inside the global 8; a capped token is refused and never evicts another token) and honest idle expiry (an open stream is no longer perpetual activity; a session silent 30 minutes is swept). The stdio shim recovers from a swept session (replays the cached initialize once, retries once, reopens the notification GET; concurrent requests share one reopen) — pulled forward from batch 8 because the idle change made it bite. Plan refusals now spend their rate bucket before being recorded, and the audit ring evicts in three tiers (audited reads, then came-to-nothing records by shape — refusals, rate limits, no-waiter replies — then writes; pre-#470 rows are never taken for refusals). ask_reply is audited in every outcome (landed / no-waiter / incomplete refusal-shaped with no args) and registers with anyArgs so SDK-refused malformed replies reach the handler and are recorded. ask_pending cards are scrubbed (name cap 80, question cap 2,000 = ASK_QUESTION_CHARS_MAX). MCP_ACT_WARNING now also names saved actions (incl. saved webhook steps), redeem tests, category/tags edits, and Ask answers aloud.
- **F3 fixed, not waived (Jay, Dec 23):** the confirm clock is presentation-relative — McpConfirmPrompt gains a presented signal, the desk confirmer fires it at ready-to-show, and the 60 s fairness clock starts then, at any queue depth. From arrival only a 10x backstop runs, documented as existing solely for a confirmer that never presents and never answers. Only a presented-but-unanswered dialog records a timeout. Disposition recorded on #471.
- **Tests:** suite 2,404/2,404 (261 files) on the final rebased tree, coordinator-run; typecheck x2 clean, lint 0 errors / 135 warnings. New coverage includes the seats table + route level, idle sweep with an open stream, ring flood/order/load-parity plus a randomized differential trim check against the old rule, refusal bucket accounting, the confirm clock behind two dialogs + the backstop case, and five shim recovery tests. PR CI green on all platforms.
- **Wave record:** GLM 5.4, two runs (build $7.2530 + one send-back $3.6595, session figures; ledger has both). The send-back: the builder's first clock was a hybrid that still failed at queue depth 2, the incomplete ask_reply record was missing, and the builder itself flagged the shim/idle interaction. Coordinator touch-up after the send-back: ask_reply anyArgs (the builder surfaced the SDK-validation gap as an explicit decision; option chosen and implemented by the coordinator, test extended to a wrong-typed field). Known residuals, accepted: ask_reply and refused tool names have no rate bucket (their records are lowest-tier, so a flood cannot evict write records); #504 (audit write chain poisoning, found by the audit-hardening wave) is claimed by this wave and lands as the next small standalone PR.
- **Next:** #504 fix, then batch 3 (#496 highlights_marker, Flash).

---

## 2026-12-23 — Muse — Audit hardening PR 3: bot moderation log + config change record (#483, #488, PR #507 merged)

- **PR #507 merged (6277af9).** Third PR of the audit-hardening program (#481); ships in v0.37.5.
- **What changed:** the bot moderation log is capped at 1,000 and persisted to `bot-log.json` (0600) through the store's queued private write path, with optional before/after on entries (chat-driven actions record after the platform action runs; before = the target record, after = the outcome; snapshots keep the desk's five-field shape). New append-only `bot-changes.json` (0600, cap 1,000) records every saved bot config mutation — commands, timers, counters, custom variables, viewers, tokens, welcome rules, plus an `extras` area (thanks/shoutout/quotes) disclosed in the PR — with record-after-save semantics (failed saves and no-ops record nothing), `via` (ui/portal) threaded from the HTTP layer, `redactDeep` on all before/after values, and `redactUrlShape` on stored webhook URLs (any path segment that could carry a token becomes a marker — stricter than the shared URL rule, because Discord/Slack hook tokens live in the path).
- **Tests:** 41 new tests (persistence across restart, cap, before/after on real chat-driven actions with seeded-secret absence over the persisted file, no-op silence, per-area records with via attribution, import accounting). Coordinator audited every diff line and re-ran the gates: typecheck x2 clean, lint 0 errors / 135 warnings, suite 2,252/2,252. PR CI green on all platforms (one transient check failure re-ran green).
- **Wave record:** GLM 5.4 (ollama-cloud/glm-5.4), one run, no send-backs; the run's exit=1 was the known post-completion "Cancelled Web Search" CLI anomaly — the work product was complete. Spend is inside the batch balance delta recorded with PR 2's entry (concurrent runs make per-PR attribution unreliable). Judgment calls recorded in the PR body: moderation `before` is the target record rather than prior ban state (avoids a blocking Helix read per action); `setIdentity`/logins/logouts are not recorded (connection state, not config edits).
- **Merge note:** landed last of the batch; the only conflict was this WIP board (both claim rows kept), resolved in 2be36f9.
- **Next:** PR 4 (Ask history + Highlights index), then PR 6 (unified diagnostics export) closes the program.

---
## 2026-12-23 — Muse — Audit hardening PR 2: settings change history (#482, PR #506 merged)

- **PR #506 merged (9c1f7e3).** Second PR of the audit-hardening program (#481); ships in v0.37.5.
- **What changed:** new `src/main/settings-history.ts` — every committed `SettingsStore.update()` records one entry per save holding only the leaf key paths that actually changed, capped at 1,000 entries / 512 KB in `settings-history.json` (0600, via `writePrivateJson` on the durable save queue). Secret-shaped paths (the rule is asked of `redactDeep` itself, so the lists cannot drift) record shape only — `{ present, type, lengthBucket }` with buckets 0 / 1-8 / 9-32 / 33+; all other values pass through `redactDeep`. Source attribution: `ui` (both settings IPC channels and the window's toggles), `app` (the app's own writes, including the load-time migration rewrite), `mcp` (threaded through the type/runtime with a proving test; no MCP settings-write tool exists yet). Churn-only entries (windowBounds/nav) evict before real change records. `record()` never throws and can never fail a save; the read path re-derives secrecy from the path and re-redacts stored values, so a hand-edited history file cannot smuggle a secret into the export. `recent(limit)` is the read seam for PR 6.
- **Tests:** 31 new tests in tests/settings-history.test.ts, including the #455/#462 shape, seeded-secret absence across the whole file, churn flood, lossless v1 load, broken-file tolerance, and the defensive read-back; the builder verified the suite goes red when eviction order, the secret-shape rule, or redaction is broken one at a time. Coordinator audited every diff line and re-ran the gates: typecheck x2 clean, lint 0 errors / 135 warnings, suite 2,241/2,242 — the one failure was tests/rvc-runtime.test.ts (download-progress), which passes 28/28 isolated: the known network flake.
- **Coordinator touch-up (043328a):** the always-on-top and update-check toggles are window user actions but reached the store through runtime helpers naming no source, so they recorded as `app`; the two call sites now pass `ui`, with the attribution test extended to prove it.
- **Wave record:** GLM 5.4, one run, no send-backs. Spend: the Ollama balance moved $277.14 → $258.97 across the window covering the PR 2 + PR 3 + PR 5 builds plus the expansion wave's concurrent GLM run, so per-PR attribution from balance deltas is not clean; the batch total is ~$18.17 shared with that wave.
- **Found while building (not fixed here):** #504 — the #470 MCP audit store silently stops recording after one failed write until restart (rejected promise poisons its write chain). Filed as its own issue; the settings history store already uses the per-write-catch pattern the fix should copy.
- **Next:** PR 4 (Ask history + Highlights index), then PR 6 (unified diagnostics export) closes the program.

---
## 2026-12-23 — Muse — Audit hardening PR 5: relay persistent rotating log (#487, PR #503 merged)

- **PR #503 merged (804be3b).** Fifth-numbered PR of the audit-hardening program (#481), landed third; ships in v0.37.5.
- **What changed:** the relay now writes a persistent rotating log through the shared Logger (PR 1 moved it to src/shared): `RELAY_LOG_FILE` or `./relay.log`, same 2 MB / 5-archive caps as the app log, 0600. Startup logs a presence-only configuration summary (booleans and set/fetch/absent — never a secret value, never a URL). Webhook rejections, Kick signature failures and public-key fetch outcomes, client connect/auth/disconnect, buffer-cap and client-cap drops (the drop helper gained a reason), and donation accept/reject outcomes all log with reasons and counts only — no message bodies, no payloads. `startRelay` takes an optional injected logger; `close()` flushes.
- **Tests:** builder gates and coordinator re-run: typecheck x2 clean, lint 0 errors / 135 warnings, suite 2,214/2,215 with only the widget-registry flake. New tests prove the startup/request lines land in the configured file, a real HTTP bad-signature 401 produces its warn line, rotation follows the shared caps, and seeded secrets never appear.
- **Coordinator fix (74eebd8):** CI's docker job caught what local gates could not — the builder's CLI flush used top-level await, which the relay's CJS esbuild bundle rejects. Startup now runs inside `main()` with an exitCode pattern (the awaited flush completes before the process drains). Verified against the exact Dockerfile esbuild command and a live CLI run: exit 1, the error line in the configured log at 0600. Lesson: package CLIs bundled to CJS cannot use top-level await; the vitest suite cannot see this — the docker CI job is the only gate that does.
- **Wave record:** Flash (ollama-cloud/deepseek-v4.1-flash), one run, no send-backs. Spend inside the batch delta recorded with PR 2's entry.
- **Next:** PR 4 (Ask history + Highlights index), then PR 6 (unified diagnostics export) closes the program.

---
## 2026-12-23 — Muse — Audit hardening PR 1: shared foundations (#481, #484, PR #492 merged)

- **PR #492 merged (ee86faa).** First of six PRs in the app-wide audit-hardening program (umbrella #481); ships in v0.37.5. The branch was based on e4a2f92 and merged the completed #472 stack (#475/#479/#480/#490) in before landing; the only conflict was the WIP board.
- **What changed:** redactDeep and redactUrl added to src/shared/redact.ts (redact() and redactError() untouched). redactDeep returns a redacted deep copy of plain data: secret-shaped keys — the list is built from the SECRET regex in the same file and the refused-argument names in src/shared/mcp-policy.ts, and the code comment names both sources — become the redacted marker whatever their type or depth; URL strings keep host and path only (userinfo, query, and fragment dropped, because webhook URLs carry their token in the query); every other string passes through the existing redact(). Non-plain values and cycles never throw: they become markers, getters are never invoked, __proto__ keys are never copied, and the copy is bounded like the MCP audit detail fields (depth 6, 64 items per array). Logger moved from src/main/logger.ts to src/shared/logger.ts (byte-identical except sibling imports) with src/main/logger.ts left as a one-line re-export shim, so no call site changed; LOG_OLD_FILES 3 → 5 (issue #484). 33 test files had their logger import updated to the shared path, import line only.
- **Tests:** 17 new tests in tests/redact-deep.test.ts, including a coverage test that reads the SECRET regex and REFUSED_KEYS from source so the key list cannot silently drift from its two sources of truth, and a control case proving ordinary config values survive unchanged; tests/logger.test.ts gains a rotation test proving five archives in order and no sixth, plus a shim-identity test. All fixtures are obviously fake strings.
- **Wave record:** GLM 5.4 (ollama-cloud/glm-5.4), one run, no send-backs, $1.47 at the Ollama meter (balance delta). Coordinator audited every diff line and re-ran the gates on both the pre-merge tree and the merged-with-main tree: typecheck x2 clean, lint 0 errors / 135 warnings, suite 2,210/2,211 on the merged tree — the one failure is the documented widget-registry macOS flake (the pre-merge builder run was 2,170/2,170). PR CI green on all platforms.
- **Carried forward to later PRs in this program:** the session key is secret-shaped, so the diagnostics export (PR 6) must not pass the #470 audit payload through redactDeep; the token substring also matches fields like promptTokens, so Ask history (PR 4) needs different field names or an exemption; a webhook URL path can itself be the secret (Discord/Slack shape), so the bot change record (PR 3) and the export proof test (PR 6) must handle path-token URLs, not just query tokens. A changelog line for the retention change rides the v0.37.5 bump.
- **Next:** PR 2 (settings change history, #482) now that the #472 stack has merged; PRs 3 (bot package, #483/#488) and 5 (relay log, #487) in parallel worktrees.

---
## 2026-12-23 — Muse — MCP Phase 1 batch 1: D5 grant categories + token last-used (#494, PR #502 merged)

- **PR #502 merged (000f546).** Issue #494 closed. First batch of the MCP Phase 1 wave (umbrella #493); ships in the feature release after v0.37.5, not in v0.37.5.
- **D5 categories:** speech / highlights / overlays / botconfig / settings / safety join moderation / channel / deletes, all driven by one shared table (MCP_CATEGORIES in src/shared/mcp.ts: key + Settings label + plain-language detail). The grant/opt-out types, defaults, the act-without-asking reconciliation, the Settings patch key lists, the store load coercion, the policy grant/skip lookups, and the Settings checkboxes all derive from that list. Existing tools keep their categories; semantics for the original three are unchanged (the policy if-chain became a data-driven lookup). Load stays fail-closed (literal true only), the token file stays version 1, and rows written before this change load losslessly.
- **D6 last-used:** McpTokenRecord.lastUsedAt is set only on successful authentication (a markUsed hook at the route handler; the token-gated /api/chat/recent guard counts as a use too). The store moves the record in memory on every use but writes the file at most once a minute per token; a pending time rides the next write made for any reason, and a failed use-write never poisons the write queue. Settings shows "Created … · Last used …" (or "Never") under each token. Token expiry stays Phase 2 — not built.
- **Coordinator touch-up on audit:** the speech/highlights category details now name the guarded families they gate (personas and speech settings; highlight reels), not the live/local tools (speaking, queue control, the marker) that need no grant.
- **Gates:** coordinator re-run on the final rebased tree: typecheck x2 clean, lint 0/135, suite 2,296/2,296 (257 files); PR CI green on all platforms. (The first local run was 2,276/2,277 with only the widget-registry macOS flake failing — waived; it passed on the rebased run.)
- **Wave record:** GLM 5.4 (ollama-cloud/glm-5.4) via OpenCode, one run, zero send-backs; session ses_d5d1df679ffeyJ6KZK8n1CnNB0, .1520 session figure recorded in the pilot ledger. Rebased once over the audit-hardening foundations PR (#492); the only conflict was collab/WIP.md.
- **Next in the wave:** batch 2 (#495, the Phase 0 fix-soon duties), then tool batches #496–#501.

---

## 2026-12-23 — Muse — D7 lockdown + Phase 0 gate-blockers (#472, #476, #477, #474), PRs #475/#479/#480/#490 merged

- **Stack merged in order:** PR #475 (merge a223d08), PR #479 (bea083a), PR #480 (0a19be2), PR #490 (e7b2c55), all on top of the #470 audit package (PR #478). Issues closed: #472, #476, #477, #474, and #473 (folded into G2). These are v0.37.5 contents together with #470 and the app-wide audit-hardening program; the release is cut separately.
- **#472 (D7/F1, as amended by Ember's review):** `GET /api/chat/recent` is token-gated via a fail-closed `OverlayServer.setChatRecentGuard` hook installed by `McpService` in its constructor (token-gated, not switch-gated; `matchingToken` against live store records; identical 401 for missing/wrong/revoked). The response is the `redactChat` shape. `redactChatLine` also filters `deleted` messages (the MCP `chat_recent` tool is fixed by the same check), and the `/ws` snapshot applies the `!deskOnly && !deleted` broadcast filter. Sockets/bookkeeping/pages otherwise unchanged — the recorded D7 design.
- **#476 (G1, gate-blocker):** the Ask-session server captured grants at session open and `runWrite` never re-checked them, so a mid-session grant downgrade did not stop writes. `runWrite` now re-resolves the token from the live store at entry and again immediately before dispatch (`refreshToken` on the request context); a withdrawn grant/token refuses with the stateless surface (`Tool <name> not found`) and is audited. Batch JSON-RPC bodies are refused with 400 at the route (they bypassed pre-screen, rate limits, and refusal audit while the SDK executed them).
- **#477 (G2, gate-blocker; folds in F2/#473):** confirm sentences now name what is being approved — rule name + step kinds, redeem/command/timer/sound-timer names (resolved via a `confirmDetail` helper using the same redacted reads as `priorState`), stream title/platforms/category/tags composed from the call, moderation target or message-id fallback plus a scrubbed snippet, and `chat_send` shows the exact payload verbatim. The planner refuses embedded URLs in chat text, titles, tags, and gameId (unanchored check; the scrubbed-preview mismatch is gone). The moderation target name is scrubbed and stripped of Unicode format characters in both `messageTarget` paths. Rider: `ActionDeskService.trigger` refuses a disabled rule ("That action is turned off."); the editor Test path is unaffected.
- **#474 (F4):** tests-only enumerating fuzz suite (`tests/mcp-fuzz.test.ts`) — JSON.parse-built refused shapes for every write tool, a duplicate-key route case, the chat-injection fixture, and light versions of the gate checklist. It found no new production defect.
- **Ember adversarial review disposition:** the Phase 0 gate conditions (G1, G2, F1 as amended, F4 extended) are met. The remaining fix-soon items (plan-refusal audit accounting, `ask_pending` card scrub, act-warning completeness, per-token session seats, shim residuals, D7 amendments short of the F1 fold-in) are recorded on #471 as Phase 1 per-tool duties — do not treat them as lost or as release scope. F3 stays a waiver candidate.
- **Gates:** every diff audited line-by-line by the coordinator; builders' gate runs green per PR; the final stack tip ran the full suite at **2,192/2,192 (256 files)** post-rebase; PR CI green on all four PRs (the widget-registry macOS flake fired only in local runs, waived per the standing rule).
- **Wave record:** Ember (meta/muse-ember-1.1) via OpenCode, four runs (one per issue), zero send-backs. Ember cash spend is on the Meta API account and is not metered per-run by the tooling (noted in the spend ledger). WIP claims for the stack were cleared by PR #490.

---

## 2026-12-23 — Muse — MCP audit full diagnostic package (#470, PR #478 merged)

- **PR #478 merged (552451a).** Issue #470 closed. The audit log Jay found too thin to debug with is now a diagnostic record; ships in the v0.37.5 hardening release alongside #472.
- **What changed:** ring 200 → 1,000 entries (MCP_AUDIT_CAP; persisted shape stays version 1 with optional fields, so existing files load losslessly). Every entry can now carry: `session` (correlation id — one token, one app run; a real MCP session id inside an Ask session), `args` (the complete validated call; refused values are never stored — the plan-failure record keeps none), `error` (the failure's own message whole, redacted, cap 2,000 vs the 180-char list summary), and `before`/`after` for state-changing writes (the deleted row, per-platform title/category for stream_update, the moderation target, the layout that was showing; fire-and-forget tools record neither; a failed prior-state read records null and never fails the write).
- **Sensitive reads audited:** chat_recent and events_recent (frames carry viewer text) record through the shared read layer, tool and resource paths alike; audit_recent never records itself; ordinary reads stay out. One list — AUDITED_READ_TOOL_NAMES in src/shared/mcp-tools.ts — drives both recording and eviction.
- **Eviction rule (coordinator send-back, commit ec4cd4e):** when the ring trims, audited-read entries go before any write record, so chat polling cannot flush the write history the log exists to keep. Proven by a flood test (400 writes + 1,200 reads: all writes survive; the same test leaves zero writes under the old trim).
- **Export:** Settings → Assistants gains an Export button (app:mcp-audit-export, IPC count 210 → 211); the save dialog and write run in the main process and the entries never pass through the window. Rows expand to full detail; a session filter joins token/tool/outcome.
- **Invariants held:** no MCP tool can clear or edit the audit (Settings-only clear unchanged); tokens digest-only; allowlists/refused list untouched; mcp-audit.json stays 0600.
- **Wave record:** GLM 5.4 (ollama-cloud/glm-5.4), two runs (one build, one send-back), coordinator audited every diff line and re-ran the gates on the final tree: typecheck x2 clean, lint 0 errors / 135 warnings, full suite 2,151/2,151 (253 files). PR CI green on all platforms. Spend recorded in the pilot ledger.
- **Do not undo:** the reads-before-writes eviction order, and the rule that a refused call's arguments never reach the file.

---

## 2026-12-23 — Muse — v0.37.4 released (QA-pass fixes #462/#463/#464, PRs #466–#469)

- **Bump a6215d9 on main (parent 4cc3074), tag v0.37.4.** Release workflow run 51287234954: gate, windows, macos, appimage, publish all success. Published 2026-12-23T08:36:33Z on target a6215d9, not draft/prerelease.
- **Carries:** PR #466 (#462 — the Character voices fp16 Precision choice now actually saves; the TTS save sanitizer carries the key, and a regression test now enumerates every sendable settings key), PR #467 (#463 — blocked words have a single owner store; a word cleared in Chat → Safety no longer resurrects after an unrelated Speech save), PRs #468 + #469 (#464 — Highlights transcription env: PyAV repinned 19.1.0 → 12.3.0, the installed.json marker gained a pyav staleness check so existing installs re-provision on next use, the ctranslate2 execstack is repaired at provisioning and its libraries are found under the provisioned Python tree, and transcription errors surface the real cause instead of blaming the connection).
- **Artifact verification (all passed):** all six assets present (AppImage, win-x64 exe, mac-arm64 dmg, latest.yml, latest-linux.yml, SHA256SUMS.txt); AppImage sha256 88081c667065dcf91a41aa8d5a98ee025cf022fb2a2051ec5e58d5c3377a5fd7 = SHA256SUMS.txt = GitHub digest; latest-linux.yml reads version 0.37.4; the extracted AppImage's asar contains the av-12.3.0 wheel pins for all three platforms, zero av-19 references, the execstack module, the marker.pyav staleness check, and whisper_errors.py's error taxonomy; asar package.json reads 0.37.4.
- Jay's installed copy updates in-app; his Wednesday test pass runs on this build. PR #458 (README) untouched — still Jay's merge.

## 2026-12-22 — Muse — Reconnect recovery (#459) + Highlights OBS notice (#460), PR #461 merged; v0.37.3

- **PR #461 merged (e69eca1).** Same-day fix release for the two defects Jay found live on v0.37.2; ships as **v0.37.3** so his Dec 23 screenshot pass runs on the fixed UI.
- **#459:** the cancel path existed end to end (`app:youtube-cancel`) but no renderer code ever called it — the fix is renderer-side recovery, not new plumbing. Shared `beginOrRecoverLogin` + `youtubeLoginPending` in `src/shared/login-recovery.ts`, purpose-scoped so one button never stomps another purpose's waiting login (desk vs bot vs members). Surfaces: the reconnect banner, Stream info (YouTube and Kick), and the Settings channel, bot, and Kick cards. The bot card handles both topologies — the embedded bot's own desk (`app:bot-youtube-cancel`) and a linked server bot's desk-purpose login (`loginForBot` on the main desk). Kick had no pending signal at all: `KickConnection.loginWaiting()` (its abort controller is set for exactly the login window) is plumbed through `AccountDeskService` into the new `KickDeskState.loginWaiting`. The Stream info Kick handler also gained the error toast it was missing (it was an unhandled rejection).
- **#460:** `highlightsObsNotice()` in `src/shared/highlights.ts` — disconnected + no password saved → the issue's password wording; disconnected + password saved → check OBS is running and the saved settings match; connected → nothing. `HighlightsView` follows the live state the way Settings does (initial `obsConnection()` fetch + pushed `obs-connection` event) and renders with the shared `banner` class — no new Highlights CSS, per the #452 style pass. Manual runs never needed OBS and are not described as blocked.
- **Wave record:** Flash (ollama-cloud/deepseek-v4.1-flash), one run, no send-backs, $0.08 at Ollama's meter. Gates re-run by the coordinator: typecheck ×2 clean, lint 0 errors / 135 warnings, suite 2,113/2,114 (the one failure is the documented widget-registry macOS flake). PR CI green on all platforms.

---

## 2026-12-22 — Muse — Highlights settings fix wave (#455, #454, #456, PR #457) merged; v0.37.2

- **PR #457 merged (b1c4dd7).** Same-day fix release for the three HL5 defects Jay found live on v0.37.1; ships as **v0.37.2**.
- **#455 root cause — remember this one:** `asSettingsPatch` in `src/main/ipc-args.ts` is an allowlist, and `highlights` was never added to it when HL1 put the slice into Settings (the sanitizer was last touched in #413, before HL1). Every Highlights save became an empty patch — the store merged nothing and rewrote the unchanged file. **When a new Settings slice ships, its key must join the `asSettingsPatch` allowlist in the same change.** Proven by a new suite (`tests/highlights-settings-persist.test.ts`, real Runtime + on-disk store + real `<App />`) failing 10/10 on base 3312be6. Behind it sat a second defect: the folder picker's save carried a pre-picker snapshot, so Highlights controls now save only the field they changed (`HighlightsPatch` in `src/shared/highlights.ts`, merged field by field by the store; `SettingsStore.update`/`mergeSettings` take the `SettingsUpdate` type).
- **#454:** connection labels are provider names now — `askProviderLabel` in `src/shared/ask-ai.ts`: the preset's provider ("xAI"), else the base URL's host, else the chat command. Ask has no Meta preset, so a Meta connection (custom preset) shows its API host. Ask's own UI unchanged.
- **#456:** `app:highlights-models` IPC (channel count 209 → 210) lists a connection's models — OpenAI-compatible `GET /models` in the main process with the saved key, session-cached per connection, empty results not cached, every failure a silent empty list. The Model field is a combobox (`datalist`); free text still saves exactly as typed. Key and endpoint never leave main; summaries now carry the label (provider or host) by design.
- **Wave record:** GLM 5.4 (ollama-cloud/glm-5.4), one run, no send-backs, $5.55 at Ollama's meter; session ses_d60a2b571ffeX4DDDpkU291j3D. Gates re-run by the coordinator: typecheck ×2 clean, lint 0 errors / 135 warnings, suite 2,101/2,101 on the Mac; PR CI green on all platforms (the Ubuntu job's one failure was the known rvc-runtime download flake, green on re-run).

## 2026-12-22 — Muse — Highlights HL5 BYOK LLM plug (#432, PR #453) merged; v0.37.1

- **PR #453 merged (246467d).** Highlights can now use a model the user already configured for Ask. Selection proposes the starting picks from the shortlist with a reason per pick; Titling drafts title and thumbnail-line options. Drafts persist in `<runDir>/proposal.json`; a proposal only ever becomes the starting selection — the review/approval state machine is unchanged, and nothing renders from a proposal without the user's approval.
- **Connections are Ask's — do not build a second store.** `readAskConnections` in `src/main/ask-service.ts` reads ask.json/ask-keys.json (enabled `builtin` profiles only, URL resolved by `chatCompletionUrl`); Highlights settings gained `selectionModel`/`titlingModel` `{connectionId, model}` slots (empty connectionId = first enabled builtin profile; empty model = the profile's own model). Keys and endpoints never leave the main process — the renderer receives `{id, label, model, hasKey}` summaries only, and run files carry label + model name only.
- **Failure honesty:** no connection, no saved key, HTTP error, timeout, unparseable reply, or zero valid picks → a plain error where the action was taken; `selection.json` and `proposal.json` are left untouched. Nothing is ever labelled a model proposal that the model did not produce.
- **Wave record:** Flash (ollama-cloud/deepseek-v4.1-flash), one run, $0.1951, no send-backs; session ses_d620912d1ffelzfOMg4MiTyxqv. Gates re-run by the coordinator: typecheck ×2 clean, lint 0 errors / 135 warnings, tests 2,063/2,064 (the one failure, tests/rvc-helper.test.ts, is the system Python 3.9 environment issue; tests/widget-registry.test.ts is the documented macOS flake — both reproduced on unmodified 4929e60).
- **v0.37.1** (this release) is the patch that carries HL5, cut the same morning so Jay can point Highlights Selection/Titling at Ember 1.1 on his existing Meta Ask connection for his Dec 22 stream test. Configure: Highlights → Advanced — Model help → Connection + Model (`Ember 1.1`) per feature.
- **Next for Highlights:** #451 export bundle (its title-options file reads the titling drafts now persisted in proposal.json), then #443 Twitch clip-pull and #444 auto-delete. HL6 upload (#433) remains deferred.

## 2026-12-22 — Muse — Highlights style pass (#450, PR #452) + plist audit fix (PR #449), v0.37.0 released

- **v0.37.0 published Dec 22, 2026** (tag re-pointed once, see below).
  The highlights release: HL1–HL4 + follow-ons. Post-publish verified:
  SHA256SUMS match GitHub digests, latest-linux.yml at 0.37.0, and the
  AppImage's bundle contains the highlights code + whisper helper
  resources and zero `poolExportFolder` (artifact-content gate).
- **PR #449 (merged 158b3aa):** the first v0.37.0 tag failed the release
  gate's audit step on a NEW advisory, GHSA-rwwr-mcmf-whxp in
  `plist` <5.0.1 (electron-builder tooling only). Fix is an npm
  `overrides` pin to plist 5.2.2 — **don't remove the override** until
  electron-builder's own tree clears the advisory; the dated tar
  allowlist (to 2027-03-13) is untouched. The unpublished tag was
  deleted and re-created on the fixed main; nothing ever published
  under the first tag attempt.
- **PR #452 (merged cc68fcc), issue #450:** presentation-only pass on
  the Highlights page. Cut the duplicate picks-persistence note;
  demoted Whisper model → `Advanced — Transcription`, auto-prepare →
  `Advanced — Automation`, per-pick nudges → per-pick `Adjust clip`,
  logo picker → `Advanced — Logo`; bespoke `highlight-*` CSS went
  45 rules → 7 justified media/button survivors, everything else is
  shared classes now. All 74 data-testids and every behaviour
  preserved; no settings/IPC changes. Reason badges lost their
  per-reason colors for the shared `chip` — Jay's Wednesday pass is
  the venue to revisit that trade if he wants the colors back.
- **Still open in Highlights:** #432 (HL5 BYOK plug, per-feature LLM
  ruling is on the issue), #433 (HL6 upload), #443 (Twitch clip-pull),
  #444 (auto-delete after posting, opportunistic sweep design),
  #447 (reconcile stale post-analysis steps, display-only), #451
  (export bundle: reel + thumbnails + title-options file to a
  discoverable folder, with reveal — outputs currently land in
  `<configDir>/highlights/runs/<runId>/`).

## 2026-12-22 — Muse — Highlights follow-on wave: pool removal + reel fidelity, #438/#439/#441/#442 (PR #446)

- **Merged as 77a7548 (PR #446).** Six Flash milestone commits, squashed.
  **Pool output removed entirely** (Jay's scope ruling: the 800×450
  StartingSoon pool spec is his personal channel workflow, not a product
  feature): render profile, `poolExportFolder` setting (dropped outright,
  no shim — it disappears from settings on next save), export copy, UI
  outputs, media whitelist entry, report artifacts. Product outputs are
  now per-pick clips at source resolution + the assembled reel. **Reel
  fidelity:** HL4's 1920×1080 intermediate cap is out — even-dimension
  rounding only, no fps conversion; tests assert no cap.
- **#438** auto-prepare: settings `autoPrepare` (default OFF) +
  `autoPrepareOfferSeen`/`reelBuildOfferSeen`; recording-stop edge
  enqueues prep only, deduped per source; one-line offers on first
  Highlights open and after the first manual build renders. **One shared
  `HighlightsService` now lives on Runtime** — IPC and the chat stage use
  the same instance so desk Cancel reaches auto-prepared runs. Don't
  split it back into two.
- **#439** interrupted runs resume from the report's `failedStep` (prep
  steps); Retry offered for `interrupted` in the UI. The post-analysis
  stale-step reconcile gap split out to **#447** (display-only; recovery
  already safe). **#441** discard end-to-end (refuses non-terminal runs)
  + `audio.wav` reclaimed on every terminal manifest write; scan
  re-derives the WAV from source when missing — don't remove that
  re-derive, the reclaim depends on it. **#442** sentence snap in one
  pure function (`shared/highlights-snap.ts`, 4 s bound, 0.25 s pad) at
  the runner's single `renderRanges` seam — previews and reel both
  consume snapped ranges; don't add a second snap site.
- **Verification:** builder gates all green (244 files / 2,029 tests);
  coordinator re-run identical modulo the two known wave-checkout
  environment failures (both green in CI); CI all platforms green first
  try. Guidance-copy rider (#443 interim) shipped: empty states point at
  OBS recording, copy only.
- **Build note:** DeepSeek V4 Flash, one run, $0.1732, no send-back. (A
  first launch died instantly on a coordinator model-id typo —
  `deepseek-v4-flash` vs `deepseek-v4.1-flash` — $0, caught by the
  done-file wrapper.)

## 2026-12-22 — Muse — Highlights HL4: render pipeline, approval gate, generic thumbnails (PR #445, issue #431)

- **Merged as f8d28b1 (PR #445).** On top of HL3's screen. Review state
  machine in `<runDir>/review.json` (`draft → in-review → approved →
  rendered`, reject → draft; one pure guard, typed errors; approve-twice /
  render-before-approval / render-twice all refuse; NO publish state —
  upload is #433). Render runs as post-analysis steps on the HL1 runner:
  per-pick preview cuts (uniform intermediates), final reel = concat
  (stream copy) + **two-pass loudnorm ≈ −14 LUFS, TP −1** (unparseable
  measurement = structured failure, never silent fallback). Generic
  thumbnails: 1280×720 JPEG, bundled Noto Sans Bold (OFL 1.1, base64-
  embedded because the font-file architecture test forbids tracked font
  binaries), two options, reel-line vs VOD-line no-repeat rule enforced
  by construction. Media playback IPC is a basename whitelist.
- **Verification:** coordinator's independent gates (typechecks clean,
  lint 0/135 = base, 1,992 passed; the 2 failures proven on base in the
  same checkout) + **real-binary loudness proof** with the pinned ffmpeg:
  reel landed **−14.05 LUFS**, pool clip 800×450/60 fps at −28.95 LUFS.
  CI green (Windows desk-runtime flake passed on re-run). **Don't undo:**
  the approval gate is the only path to a render.
- **Build note:** DeepSeek V4 Pro (trial wave 2), one run, $1.5121, no
  send-back. Two Jay rulings land in the follow-on wave: the **pool-clip
  output is being removed again** (Jay's personal OBS workflow, not a
  product feature — removal briefed, pre-release) and the intermediate
  **1080p cap is coming out** (reel must preserve source resolution/fps;
  the cap downscales >1080p sources). Crash mid-render can leave a stale
  `running` post-analysis step reconcile doesn't settle — extension filed
  on #439; recovery is safe (review.json is authoritative).

## 2026-12-22 — Muse — Highlights HL3: the Highlights screen, no-LLM flow (PR #440, issue #430)

- **Merged as 92efa24 (PR #440).** Highlights top-bar destination: source
  picker (folder listing + "Session signals" badge from HL2 + browse
  dialog), settings strip (sourceFolder / whisperModel), run list with
  heartbeat age + "stalled" after 30 s, delivery report, Cancel, Retry
  (failed runs). Candidate cards with cached midpoint thumbnails, badges
  strictly from recorded shortlist reasons, transcript excerpts. Picks
  with reorder + ±5 s nudges clamped to the 10–90 s bounds, persisted to
  `<runDir>/selection.json` (`{version: 1, picks: [{startSec, endSec}]}` —
  the shape HL4 renders from); picks matched to candidates by ≥half-of-
  shorter overlap so nudges can't misattribute. Quiet-stream empty state
  is a result, not an error. No LLM UI anywhere (visibility rule).
- **Verification:** coordinator re-run 239/239 files, 1,963 tests, lint
  0/135. CI: macos job failed twice on two different known-flaky files
  (widget-registry proven on base; rvc-runtime load case) — waiver
  documented on the PR; all other platforms green.
- **Build note:** DeepSeek V4 Flash, one run, $0.1380, no send-back.

## 2026-12-22 — Muse — Highlights HL1b: whisper environment provisioning (PR #437, issue #434)

- **Merged as 511bf8f (PR #437).** RVC-style provisioning for the
  transcription helper: pins in `src/shared/whisper-release.ts` (CPython
  3.12.16 python-build-standalone 20261211 + full offline wheel sets for
  linux-x64 / win-x64 / mac-arm64, resolved by real `pip download` per
  platform), installer in `src/main/highlights/whisper-runtime.ts`
  reusing RVC's verified-download machinery, `pip --no-index` local-only
  installs. Helper resolution: override → provisioned → typed `env`
  failure (never a bare `python3`). The runner provisions before the
  transcribe step, with progress in the step detail/heartbeat.
- **Verification:** coordinator independently verified **all 50 wheel
  pins against PyPI's published sha256+size — zero mismatches**; Linux
  CPython digest matches the RVC pin exactly. The builder's real install
  smoke test caught faster-whisper 1.1.1's undeclared `requests` import;
  pinned explicitly. Residual risk (in the PR): Linux/Windows wheel sets
  are hash-verified but were not executed on the Mac — the Arch PC live
  test is the linux-x64 execution proof.
- **Build note:** DeepSeek V4 Flash, one run, $0.1833, no send-back.

## 2026-12-22 — Muse — Highlights HL2: live signals recorder (PR #436, issue #429)

- **Merged as b8f4740 (PR #436).** Records the signals the shortlist
  needs while a stream runs: `src/main/highlights/recorder.ts` subscribes
  to the ChatBus (bounded 500-id guard against `replace()` double-
  counting) and to EventAlerts via a new `subscribe` hook (test alerts
  ignored; follow/raid/cheer/sub/host mapped with counts — cheer carries
  `amount.minor` bits, raid carries `event.count` when >1). The OBS
  client gained optional `onRecordStarted`/`onRecordStopped` (stop fires
  only on the final STOPPED state, which carries `outputPath`); wiring
  in `src/main/stages/chat.ts`. 15 s live flushes to
  `highlights/live-signals.json`; finalize writes
  `<recording>.signals.json` via HL1's `signalsPathFor`.
- **Verification:** coordinator read the recorder in full at audit; gates
  re-run green (232 files / 1,911 tests, lint 135 = base). **Don't undo:**
  the recorder must stay signal-only — no media handling; HL1's pipeline
  consumes the finalized sidecar.
- **Build note:** DeepSeek V4 Flash, one run, $0.0992, no send-back.

## 2026-12-22 — Muse — Simplification S4: hosted entry points behind Advanced (PR #426, issue #414)

- **Merged as d17206b (PR #426).** Decision 5A. MCP Assistants now render
  inside a closed "Advanced — Assistants (Developer)" disclosure whenever
  MCP is off AND no tokens exist (`McpSettings.tsx`; placement inside the
  component so the conditional follows its async state; initial state is
  off/no-tokens, so first paint is the demoted form — no flash; a failed
  state load falls back to the demoted form). Enabled OR any token present
  renders the block openly, exactly as before.
- Overlay Packages disclosure relabelled "Advanced — Packages" with a
  `form-note` that packages are third-party plug-ins running sandboxed in
  the overlay. Installed-package library and registry update notices stay
  openly rendered above the disclosure. Nothing deleted; all testids
  survive (added: `mcp-advanced`, `packages-advanced`,
  `packages-sandbox-note`). No hosting card, no config/state changes.
- **Verification:** typecheck x2, lint 0 errors / 135 warnings (baseline),
  full suite 1,852/1,853. Fail-on-pre-change split verified against base
  a214ca7: the two discriminator tests fail on base, the two open-form pins
  pass both ways. The one suite failure (widget-registry browser test, 30s
  puppeteer timeout) fails IDENTICALLY on unmodified base — known Mac
  browser flake, not a regression; CI was fully green on all platforms.
- **Build note:** DeepSeek V4 Pro (OpenCode trial wave) produced the
  complete diff in one run, then the run died silently (session
  ses_d63011535ffe4Gq2ON62pkl4u7, $0.2100 at Ollama rates). A finisher
  audited the diff against the brief, re-ran all gates, verified the test
  split, and shipped it — no re-issue needed. WIP claim cleared.

## 2026-12-22 — Muse — Simplification S1: Speech + Ask merged into one Voice area (PR #425, issue #411)

- **Merged as d8201c0 (PR #425).** Decisions 1B + 6A. The On stream row now
  shows one **Voice** panel with equal **Speech | Ask** tabs (new
  `VoiceView` shell). Legacy views `tts`/`speech` land on Voice/Speech,
  `ask` on Voice/Ask; a saved `nav.onStream` of `tts`/`ask` loads as Voice
  with the tab remembered (new `nav.voiceTab` in settings.json, round-trips
  through saves). A legacy hidden list hides Voice only when BOTH Speech
  and Ask were hidden (the S3 merged-panel rule, extended in desk-tabs).
- **Shared layer, single-sourced:** the character-voice setup (engine
  switch, picker, pitch/length/device/precision) and the voice catalogue
  are mounted ONCE in the shell (`CharacterVoiceSetup`, `VoiceView`) —
  AskView's two duplicate engine switches and both pages' separate
  catalogue/picker mounts are gone; exactly one engine switch and one
  catalogue mount exist in the Voice area (the dashboard TonightStrip keeps
  its toggle on the same one field). One `VoiceProviderPanel` with per-mode
  scopes renders the Speech engine fields and the Ask profile provider
  fields. One output-device control (Speech tab). The immersion rule was
  already single-sourced (`ask-service` `answerEngineOff` reading the one
  engine field) and is unchanged.
- **Config migration (the named gate):** tts.json and ask.json formats are
  UNCHANGED. Synthetic fixtures in `tests/voice-merge-migration.test.ts`
  (25 tests): fixture A (pre-merge tts.json) — all 14 asserted fields
  value-exact after load and save round-trip; fixture B (ask.json v2,
  askjeeves-like profile + two personas) — set values exact, inherit
  markers still `""`/`null`/`null` after round-trip, never materialised;
  fixture C — engine-off immersion through the real AskService path
  (character-voiced → text-only, `"-"` persona spoken, blank follows the
  shared setup, chatBackup off → neither posted nor spoken). Plus
  `tests/voice-area.test.ts` (15). Fail-on-pre-change: 14/25 migration +
  15/15 area tests fail on the base commit; config/immersion tests pass
  both ways, as they should — the formats did not change.
- **Reported build departure (accepted):** character voice/pitch/length in
  the shared block now save on change instead of waiting for the Speech
  page's old "Save voice" button — consistent with the app's save-on-leave
  pattern. Also noted: the shell polls speech state at 1s for the shared
  block (Speech tab now reads twice a second in total).
- **Gates (coordinator re-ran independently):** typecheck ×2 clean, lint
  0 errors / 135 warnings, 226 files / 1,849 tests passed (one rvc-runtime
  download-timeout flake on the first re-run; clean on re-run). PR CI all
  green incl. macOS DMG on the self-hosted runner.
- **Provenance:** OpenCode wave, GLM 5.4 via Ollama Cloud, one run, no
  send-backs, **$18.7222 session figure** (session
  `ses_d6336294ffferb2ozzmBu3t9y2`; Ollama's meter runs ~1.6–1.7× the GLM
  session figure, so true cost ≈ $30–32). Coordinator touch-ups in the
  same PR: README + `docs/architecture.md` + `docs/tts.md` Voice-area
  passages.
- Structural program: S1 ✓, S2 ✓, S3 ✓. Remaining: S4 hosted entry-point
  demotion (#414).

## 2026-12-22 — Muse — Simplification S3: tab show/hide retired (PR #424, issue #413)

- **Merged as a359e4f (PR #424).** Decision 4A: the tab show/hide system is
  retired outright. Removed: right-click Hide tab (plus the SubNav
  context-menu prop whose only consumer it was, and its Shift+F10 hint), the
  Panels picker in Settings → App (TabPicker), and the live machinery —
  `setTabShown`, `tabChosen`, `tabsFromPatch`, `TABS_SUMMARY`,
  `CHAT_ALWAYS_NOTE`, `defaultTabs`, `tabsPlatformSummary`. `tabs` is out of
  `Settings`, `SettingsPatch`, the IPC patch parser, and the save merge, so
  any save leaves the key out.
- **Migration (the named gate):** a legacy `tabs` value is read once at load
  (`SettingsStore.load`) via `parseLegacyTabs` — `{hidden:[...]}` and the
  hand-written `{bot:false}` forms both parse; broken values read as
  nothing-hidden and never throw. `resolveLegacyNav` moves the remembered
  On stream page off a panel the list had hidden, using the On stream
  group's own landing rule and the merged-panel table (a merged panel counts
  as hidden only when every predecessor group was hidden; tabs that joined a
  panel — sound timers, stream info, polls — hid only themselves). The
  resolved `nav.onStream` is what later saves persist; load itself never
  writes the file.
- **Platform gating behaviourally unchanged:** `resolveDeskView`,
  `tabInBar`, `platformGateNote` only lost their `tabs` input. Testid/
  data-setting/id literal set comparison vs HEAD: exactly five gone, all
  from the removed picker/menu, none added.
- **Tests:** new `tests/desk-tab-migration.test.ts` (13 tests; 12 fail on
  pre-change code, the 13th is the platform-gating invariance test that must
  pass both ways); desk-tabs / hide-tab-keyboard / settings-screen /
  nav-group / events-view re-pinned; config golden fixtures no longer list
  `tabs`. Gates (coordinator re-ran independently): typecheck ×2 clean,
  lint 0 errors / 135 warnings, 224 files / 1,806 tests passed; PR CI all
  green incl. macOS DMG on the self-hosted runner.
- **Provenance:** OpenCode wave, GLM 5.4 via Ollama Cloud, one run, no
  send-backs, **$4.5574 pool** (session `ses_d634dafb2ffe2WUGBObYKEvxSK`).
  Coordinator touch-ups in the same PR: README + `docs/architecture.md`
  stale Panels/Hide-tab passages rewritten; a `settings.tabs` precedent
  citation in `src/shared/dashboard.ts` removed.
- Structural program: S2 ✓, S3 ✓. Remaining: S1 Voice merge (#411), S4
  hosted entry-point demotion (#414).

## 2026-12-22 — Muse — Simplification S2: slim Bot destination (PR #422, issue #412)

- PR #422 (branch `feat/412-bot-slim`, merged as c78d86d): closes #412. Decision 2B of the simplification audit: Bot stays a destination and is now ONE page — Commands sections, then Automation sections, then the moderation pointer card. The `SubNav` pane switcher is gone (T1.1 had already moved moderation itself to the Chat Safety rail).
- What changed: `BotView.tsx` renders all sections unconditionally (Automation inside a `.bot-group` wrapper that carries `data-bot-anchor="automation"`); the Safety pointer card always renders with `data-bot-anchor="moderation"`. Legacy pane names still land: `App.openBot(pane, anchor)` keeps its signature and maps through the new `botAnchorFrom` helper in `src/shared/desk-tabs.ts` (automation → its anchor or the group start; moderation → the pointer; commands → its anchor or the top; unknown → top). The anchor is handed back after scrolling (`onAnchorHandled`/`clearBotAnchor`, mirroring the Safety rail's focus pattern) so a repeat jump to the same section re-fires. `BOT_PANES` removed; `BotPane` kept as the legacy-name type. Coordinator touch-ups in the same PR: README's Bot line and the "Other chat commands" note now describe the one-page layout.
- Don't undo: every BotView content `data-testid` is byte-identical to before (verified by diff of the testid sets); no `api()` calls added, removed, or reshaped and no bot settings/snapshot/IPC changes. One behaviour note: the Shoutouts section is always mounted now, so its existing read-only `shoutoutClipState()` call in `bot-library.tsx` runs on every Bot open instead of only on the Automation pane — call sites unchanged. Reopening Bot from its tab starts at the top (there is no last-pane to remember). The mod portal and server-mode controls are untouched here — their Advanced treatment is #414 (S4).
- Verification: typecheck ×2 clean, lint 0 errors / 135 warnings, full suite 222 files / 1,782 passed — the structural coordinator re-ran every gate independently after auditing the full diff. `tests/bot-subtabs.test.ts` rewritten 7 → 18 tests (14 of 18 fail on the pre-change code); safety-rail and se-migration tests re-pointed off the removed `pane` prop. PR CI: all checks green.
- Provenance: OpenCode wave — GLM 5.4 via Ollama Cloud, one run, no send-backs, $2.5559 of pool (session ses_d6369b5b1ffeXQ4SqxU4X3prnB; 292,735 in / 74,630 out / 6,990,976 cache-read tokens); brief-template-v2 brief (`~/workspace/waves/brief-412-bot-slim.md`); Muse audited the full diff personally before merge.
- WIP: this wave's claim row removed in this same post-merge pass.
- What's next: the structural program continues — S1 Voice merge (#411), S3 tab retirement (#413), S4 hosted demotion (#414), all unblocked now that the first tranche is complete.

---

## 2026-12-22 — Muse — Simplification T1.8: speech-card styling demoted behind Advanced (PR #423, issue #410) — first tranche complete

- PR #423 (branch `feat/410-speech-card-advanced`, merged as 22469fe): closes #410. Eighth and final wave of the simplification audit's first tranche. In `SpeechCardSettings` (mounted only in the Overlay editor's Speech widget settings), the audit's six everyday fields stay on the surface — Show the card, Text size, Text colour, Horizontal, From top, Width, plus the live preview — and every other card field (image, font, text-on-image position, line spacing, align, plate, outline, shadow, badge, progress bar, animation) now renders inside a single collapsed-by-default `<details className="more-disclosure" data-testid="tts-card-advanced">` with summary "Advanced", keeping its old relative order. This is GLM's demote-in-place step; the end state (relocation into the Voice area + an "Edit speech-card look in Voice" jump) rides the tranche-2 Voice merge.
- Don't undo: pure render regrouping — `git diff -w` is 13 insertions / 9 deletions. Same draft state, `edit`/`commit` calls, save payloads, labels, and testids; no settings keys, defaults, IPC, or persistence changed. The Speech page's existing pointer (`tts-card-link` → "Open the Speech widget") is untouched.
- Disclosed departures: Line spacing and Align were split out of the group they shared with Text size/colour so exactly the six surface fields stay up top (they lead the Advanced group); per-group notes moved with their groups except the position note, which stays with Horizontal/From top.
- Verification: typecheck ×2 clean, lint 0 errors / 135 warnings, full suite 223 files / 1,787 passed — coordinator audited the whitespace-insensitive diff personally before merge. Stash-proof: with only the component reverted, `tests/tts-card-style.test.ts` fails 2 of 6 (`tts-card-advanced` missing); restored after.
- Provenance: OpenCode wave — DeepSeek V4.1 Flash via Ollama Cloud, one run, no send-backs, $0.0332 of pool (session ses_d6357e99fffeYN6Cq1y93xf2bg; 80,581 in / 26,006 out / 1,828,992 cache-read tokens); brief-template-v2 brief (`~/workspace/waves/brief-410-speech-card.md`).
- WIP: this wave's claim row removed in this same post-merge pass. **The simplification first tranche is complete: all eight items merged (PRs #415–#421, #423).**

## 2026-12-22 — Muse — Simplification T1.7: one shared voice catalogue browser + engine switch (PR #421, issue #409)

- PR #421 (branch `feat/409-voice-dedupe`, merged as c53a0b2): closes #409. Seventh wave of the simplification audit's first tranche. New shared `VoiceCatalogBrowser` (toggle, search/language/quality filters, list shell; hosts supply row actions via a render prop) replaces Speech's local `VoiceBrowser` and Ask's inline copy; new shared `CharacterEngineSwitch` in `CharacterVoicePicker.tsx` replaces the three CheckRow copies of the engine switch (Speech ×1, Ask ×2). A separate coordinator commit on the branch also deduped a fourth switch the brief's call-site list missed — the dashboard Tonight strip's `tonight-character-engine` (predates the audit) — completing "one engine switch".
- The gate ran first and PASSED, with evidence: Speech's Download calls `ttsLibrary("use-voice")` → saves the global Speech voice (`src/main/stages/chat.ts` useVoice → `speech.save`); Ask's Download calls `"download-voice"` → fetch only (`ensureVoice`, never touches saved speech settings); Ask's Use writes only the per-persona `voice`/`voiceModel`. No third writer exists, and the shared component forces no write-target change — each host keeps its exact ops, order, labels, disabled behaviour, and save path. Ask keeps its Voice select, `picked` state, and file-path details untouched.
- Don't undo: presentation dedupe only — no settings keys, defaults, IPC, or main-process code changed. Speech's search/filter text now resets if the browser unmounts (it lives in the shared component; nothing else read that state).
- Verification: typecheck ×2 clean, lint 0 errors / 135 warnings, full suite 223 files / 1,786 passed — coordinator re-ran the gates after auditing the full diff (the re-run hit only the known load-dependent `rvc-runtime` timeout, 28/28 in isolation). The builder rendered the full Speech page and Ask character editor on old and new source — HTML byte-identical — and ran a 12-point mutation check (all caught). New `tests/voice-catalog-browser.test.ts` (15 tests) pins the write contract both ways against a mocked `ttsLibrary`.
- Provenance: OpenCode wave — GLM 5.4 via Ollama Cloud, one run, no send-backs, $2.2588 of pool (session ses_d636c9fccffelZ37yMEM7K5PYO; 139,997 in / 79,616 out / 6,586,624 cache-read tokens); brief-template-v2 brief (`~/workspace/waves/brief-409-voice-dedupe.md`); Muse audited the full diff personally before merge.
- WIP: this wave's claim row removed in this same post-merge pass; the #410 claim was added in the same pass.
- What's next: tranche wave 8 (final) — speech-card styling demoted behind Advanced in the Overlay widget settings (#410).

## 2026-12-22 — Muse — Simplification T1.1: moderation consolidates onto a Chat Safety rail (PR #420, issue #403)

- PR #420 (branch `feat/403-safety-rail`, merged as 694e324): closes #403. Sixth wave of the simplification audit's first tranche; Jay's Decision 2 ruling (Bot survives slim, minus Moderation) is implemented by this wave. New `SafetyRail.tsx` on the Chat view holds the six existing moderation panels unchanged: `ShieldModePanel` pinned under the rail's sticky header, then `UnbanQueuePanel`, `ModLogPanel`, and a "Moderation rules" group (`ChatSettingsPanel`, `BlockedTermsPanel`, the BotLibrary filters editor). Twitch gating matches the old Bot pane exactly; App passes the rail the same prop objects (same permission predicates) it used to pass BotView, and the rail owns the bot-snapshot / shared blocked-words load the way BotView did — exactly one mounted editor of the shared list, as before. The rail is open by default at every width (no auto-collapse); the old Chat "Mod log" strip + toggle are replaced by a Safety toggle, and closing the rail goes through the unsaved-changes guard.
- Bot slimming: `BOT_PANES` drops Moderation (the SubNav offers Commands + Automation); a stale `pane="moderation"` renders a pointer card whose "Open Safety" button calls App's `openSafety()`. Jumps re-pointed: Ask/Speech blocked-words links and the dashboard mod-attention jump call `openSafety(section)` (Chat + rail open + section focused). `ModAttentionPanel` itself is unchanged (its panel id lives in saved dashboard layouts). Two disclosed bundling notes: `BotLibrary part="moderation"` also renders the Bot activity card, so that card now sits at the end of the rail's rules group and no longer shows on Bot (splitting BotLibrary was out of bounds); and the dashboard panel's "Review unban requests" shares the panel's single jump callback, so it lands on the mod log section with the unban queue immediately above it in the rail.
- Don't undo: no panel internals, settings objects, permission predicates, save flows, IPC, or dashboard layout ids changed; every panel keeps its controls and testids. A separate coordinator commit on the branch updated README.md and docs/design/mcp-server.md so they no longer point at Bot → Moderation.
- Verification: typecheck ×2 clean, lint 0 errors / 135 warnings, full suite 222 files / 1,771 passed — coordinator re-ran every gate independently after auditing the full diff, no flakes. New `tests/safety-rail.test.ts` (12 tests, including a real-App mount with a fake bridge); of the 22 new/updated tests, 19 fail on the unfixed source (the new file cannot load without the component; with only it kept, all 12 fail individually). PR CI: every check green except CodeRabbit (triage-only per standing rule, still pending at merge).
- Provenance: OpenCode wave — GLM 5.4 via Ollama Cloud, one run, no send-backs, $7.7551 of pool (session ses_d638226f1ffeXC3EeEbjTrXU3P; 291,625 in / 108,016 out / 26,429,184 cache-read tokens); brief-template-v2 brief (`~/workspace/waves/brief-403-safety-rail.md`); Muse audited the full diff personally before merge.
- WIP: this wave's claim row removed in this same post-merge pass; the #409 claim was added in the same pass.
- What's next: tranche wave 7 — character-voice UI dedupe (#409), gated on the in-wave write-semantics check.

## 2026-12-22 — Muse — Simplification T1.4: Events panes + Sound timers merge into one Alerts & sounds page (PR #419, issue #406)

- PR #419 (branch `feat/406-alerts-sounds`, merged as 866ded1): closes #406. Fifth wave of the simplification audit's first tranche. The `events` view is now the merged page: DESK_TABS labels it "Alerts & sounds", a filter-chip row (All / Alerts / Channel points / Custom actions / Sound timers) replaces the SubNav panes, and the four groups render stacked under All or singly per chip. The `sound-timers` tab, view, and `ON_STREAM_VIEWS`/`GROUPS` entries are removed; `resolveDeskView("sound-timers", …)` returns `"events"`, saved `nav.onStream` values of `sound-timers`/`background-sounds` parse to `"events"`, and a saved `tabs.hidden` naming `sound-timers` loads with no effect. Jump preselects ride an optional `openView` argument: dashboard/Bot/Speech links land on their chip, opening by tab defaults to All, re-clicking the open tab keeps the current chip.
- Don't undo: the four group components (`EventAlertsView`, `RedeemsView`, `ActionsView`, `SoundTimersView`) are byte-identical — same editors, save/test/delete flows, and testids; the sound-timer snapshot load effect now keys on the merged page being open. The All ↔ Alerts chip switch keeps the alerts editor mounted so unsaved edits survive it without a leave prompt (pinned by a test); switches that close the editor still prompt. No settings keys, persistence, IPC, or engine changed. A separate coordinator commit on the branch updated README.md / docs/architecture.md naming and the Run actions note ("Hiding Alerts & sounds does not change this.").
- Verification: typecheck ×2 clean, lint 0 errors / 135 warnings, full suite 221 files / 1,757 passed — coordinator verified after auditing the full diff. With `src/` stashed, 22 tests fail in the expected places (10 of 11 in the rewritten `tests/events-view.test.ts`). One load-dependent `rvc-runtime` timeout appeared in full-suite runs across the wave and passes 28/28 in isolation; it imports nothing this change touches. PR CI: every check green except CodeRabbit (triage-only per standing rule, still pending at merge).
- Provenance: OpenCode wave — GLM 5.4 via Ollama Cloud, one run, no send-backs, $3.3593 of pool (session ses_d6392fdb1ffe1wlRRZ2JX7QYUL; 173,187 in / 77,509 out / 10,676,032 cache-read tokens); brief-template-v2 brief (`~/workspace/waves/brief-406-alerts-sounds.md`); Muse audited the full diff personally before merge.
- WIP: this wave's claim row removed in this same post-merge pass; the #403 claim was added in the same pass.
- What's next: tranche wave 6 — moderation consolidates onto a Chat Safety rail (#403).

## 2026-12-22 — Muse — Simplification T1.6: polls page absorbed into the dashboard Quick poll panel (PR #418, issue #408)

- PR #418 (branch `feat/408-polls-absorbed`, merged as 74f8935): closes #408. Fourth wave of the simplification audit's first tranche, mirroring #407's pattern. The dashboard's `quick-poll` panel now holds the full `PollsView` editor (new `embedded` prop — root class only, every testid preserved): duration presets + custom seconds, graph controls, and Recent polls with Run again, none of which the compact launcher had. `QuickPollPanel.tsx` is deleted. App's inline page-branch closures (`onShowGraph`, `onRerun`) became named handlers passed through DashboardView.
- Destination removed: `src/shared/desk-tabs.ts` drops the `polls` tab, its one-tab group, and `"polls"` from `DeskView`; `resolveDeskView("polls", …)` returns `"dashboard"` as a legacy alias (Chat when the Dashboard tab is hidden). A saved `tabs.hidden` naming `polls` loads with no effect. EventsPanel Quick actions "Polls" opens the dashboard and scrolls/focuses the panel via a `focusQuickPoll` token in App.
- Don't undo: one deliberate behaviour change — the deleted launcher force-turned chat announcements on when starting a poll (restoring on failure); the merged panel keeps PollsView's semantics, where announce is the explicit "Announce in chat" toggle in the same panel following the saved engine state. The announce tests were re-pinned to that contract, not deleted. The Edit-layout slot label stays "Quick poll" (the audit's name for the destination panel). No engine, IPC, settings, or persistence changed. A separate coordinator commit on the branch updated README.md and docs/architecture.md so they no longer describe Polls as a top-bar tab/page.
- Verification: typecheck ×2 clean, lint 0 errors / 135 warnings, full suite 221 files / 1,744 passed — coordinator re-ran every gate independently after auditing the full diff. New `tests/polls-panel.test.ts`; with `src/` stashed, 22 tests fail in the expected places. The waived widget-registry flake was reproduced on untouched HEAD during the build; one load-dependent `rvc-runtime` timeout was observed once and passes repeatedly in isolation (imports nothing this change touches). PR CI: every check green except CodeRabbit (triage-only per standing rule, still pending at merge).
- Provenance: OpenCode wave — GLM 5.4 via Ollama Cloud, one run, no send-backs, $2.4209 of pool (session ses_d63a3a620ffes1dmQ5WfXbH1Rm; 149,786 in / 73,970 out / 7,252,992 cache-read tokens); brief-template-v2 brief (`~/workspace/waves/brief-408-polls.md`); Muse audited the full diff personally before merge.
- WIP: this wave's claim row removed in this same post-merge pass; the #406 claim was added in the same pass.
- What's next: tranche wave 5 — Events panes + Sound timers merge into one Alerts & sounds page (#406).

## 2026-12-21 — Muse — Simplification T1.5: stream info page absorbed into the Dashboard panel (PR #417, issue #407)

- PR #417 (branch `feat/407-stream-info-absorbed`, merged as 025e3d8): closes #407. Third wave of the simplification audit's first tranche. The dashboard's `stream-info` panel now holds the full `StreamInfoView` editor (new `embedded` prop — root class only, every inner testid/markup unchanged); the compact `StreamInfoCards` editor is retired and only its Rumble read-only card survives as `RumbleStreamCard` (`data-testid` `dashboard-stream-card-rumble`; panel container keeps `dashboard-stream-info`). App's page call-site handlers (login, settings jump, external, YouTube/Kick connect) moved verbatim to DashboardView pass-through props; the App stream-info refresh effect keeps its dashboard arm only.
- Destination removed: `src/shared/desk-tabs.ts` drops the `stream` tab, the `channel` group, and `"stream"` from `DeskView`; `resolveDeskView("stream", …)` returns `"dashboard"` as a legacy alias (Chat when the Dashboard tab is hidden, same rule as the old Events names). A saved `tabs.hidden` naming `stream` loads with no effect. Jumps: EventsPanel Quick actions "Stream info" and the setup guide's sign-in/title steps open the dashboard and scroll/focus the panel via a `focusStreamInfo` token in App (mirrors `focusSetupStep`); the guide case brings the panel up beside the guide because the guide otherwise hides every panel.
- Don't undo: no settings keys, defaults, persistence, or IPC changed; the panel renders nothing when no platform is on, matching the old compact cards; a separate coordinator commit on the branch updated README.md and docs/architecture.md so they no longer list Stream info as a top-bar destination.
- Verification: typecheck ×2 clean, lint 0 errors / 135 warnings, full suite 220 files / 1,732 passed — coordinator verified after auditing the full diff. New `tests/stream-info-panel.test.ts`; with `src/` stashed, 25 tests fail in the expected places (alias, hidden-list, panel editor, jumps). One coordinator re-run showed a single `rvc-helper` failure traced to that shell missing `~/python3.12/bin` in PATH (passes 36/36 with it) — environment artifact, not this change. PR CI: every check green except CodeRabbit (triage-only per standing rule, still pending at merge).
- Provenance: OpenCode wave — GLM 5.4 via Ollama Cloud, one run, no send-backs, $4.6929 of pool (session ses_d63b7fdecffecJsEcrdyZq8vrx; 250,004 in / 113,671 out / 14,779,968 cache-read tokens); brief-template-v2 brief (`~/workspace/waves/brief-407-stream-info.md`); Muse audited the full diff personally before merge.
- WIP: this wave's claim row removed in this same post-merge pass; the #408 claim was added in the same pass.
- What's next: tranche wave 4 — polls page absorbed into the dashboard Quick poll panel (#408).

## 2026-12-21 — Muse — Simplification T1.2: saved credentials collapse to Set ✓ rows in Settings → Accounts (PR #416, issue #404)

- PR #416 (branch `feat/404-credentials-collapse`, merged as 0d95589): closes #404. Second wave of the simplification audit's first tranche. New `CredentialField` wrapper in `src/renderer/components/settings/fields.tsx`: a credential whose value is saved renders as a compact "Set ✓ — Show / change" row (`data-testid` `<id>-set` / `<id>-show` / `<id>-hide`); unset fields, fields with validation errors, and fields named by a settings focus target always render inline. Applied to the Twitch client ID, Kick client ID + secret, and relay address + secret as individual fields, and to the bot Server URL + admin token and the Google client ID + secret as single units (a unit counts as saved only when every part is saved). The settings view model gains `focusTarget` and `botUrlSet` (`botUrlSet` is set exactly where `botTokenSet` is set: the `botLink()` load and `saveBotConnection`).
- Don't undo: folding follows the SAVED value only, never the draft — this is deliberately not the walked-back unconditional "More" hiding (a test still asserts its absence). No settings keys, defaults, persistence, save handlers, or IPC changed; every input keeps its id / `data-setting` / `data-testid` when rendered. In-page focus actions (the Kick card's "Open the relay address", the connect-error jump to the Google client ID) record their target in SettingsView state, so a folded field unfolds for them the same way it does for an App deep link.
- Verification: typecheck ×2 clean, lint 0 errors / 135 warnings, full suite 219 files / 1,714 passed — coordinator re-ran every gate independently after auditing the full diff. New `tests/settings-credentials.test.ts` (10 tests; 8 fail on the unfixed source, verified by stash). `settings-screen` assertions re-pinned to the new contract; `settings-autosave` clicks Show / change before typing, save assertions unchanged. PR CI: every check green except CodeRabbit (triage-only per standing rule, still pending at merge).
- Provenance: OpenCode wave — GLM 5.4 via Ollama Cloud, one run, no send-backs, $3.0392 of pool (session ses_d63cdd4e1ffeKDIk598Azvyyq9; 200,058 in / 92,177 out / 9,051,968 cache-read tokens); brief-template-v2 brief (`~/workspace/waves/brief-404-credentials.md`); Muse audited the full diff personally before merge.
- WIP: this wave's claim row removed in this same post-merge pass; the #407 claim was added in the same pass.
- What's next: tranche wave 3 — stream info absorbed into the Dashboard panel (#407).

## 2026-12-22 — Muse — Highlights HL1: job runner, transcription, signal scans, shortlist core (PR #435, issue #428)

- PR #435 (branch `feat/428-highlights-core`, merged as f8da528): opens the highlights epic #427 (Dec 21 scoping memo). New backend under `src/main/highlights/` + `src/shared/highlights*`: a run-manifest job runner (durable-write manifests, per-step checkpoints, heartbeats, per-step timeout that aborts the step's real child work, step-level retry seam) that ALWAYS lands a delivery report (success/partial/failed/cancelled/interrupted); a startup watchdog reconcile (forced at app start — a fresh process owns no live runs); pinned ffmpeg/ffprobe acquisition (dated yt-dlp/FFmpeg-Builds release for Linux/Windows, evermeet.cx 9.1 for macOS, sha256-verified, staged extraction, arg-array spawns only); a faster-whisper helper (`helper/whisper/`, JSON-lines protocol mirroring the RVC helper) with pins in `src/shared/whisper-release.ts`; signal scans (per-second RMS computed in-process from the decoded 16 kHz WAV, plus ffmpeg silencedetect/scene parsing); the versioned session-signals sidecar format (`src/shared/highlights-signals.ts` — read here, recorded by #429); and the pure shortlist builder (loudness + signal seeds, snap/clamp/merge, cap 24, empty list = a valid "quiet stream" success). IPC: `app:highlights-start|list|get|cancel`. Settings gained an additive `highlights` block (`sourceFolder`, `whisperModel`).
- Don't undo: the RMS-from-PCM design replaced an astats scan during audit — `astats=metadata=1:reset=1` emits an end-of-stream summary, not per-window values (proven against the pinned binary); do not reintroduce it. ffmpeg pins must stay on dated/retained releases, never a rolling `latest` tag. macOS ffmpeg is evermeet's Intel build under Rosetta 2 (no native arm64 static build exists there) — a native source is a future decision, not a silent swap. No render/LLM/upload code exists yet by design (#431/#432/#433); nothing here depends on Cantrip infrastructure.
- Verification: typecheck ×2 clean, lint 0 errors / 135 warnings, full suite 231 files / 1,897 tests — coordinator re-ran every gate independently after auditing the full diff, verified all four ffmpeg pins against upstream (evermeet files hashed locally; yt-dlp digests matched to the release's published checksums), and verified the RMS path end-to-end with the real pinned ffmpeg (generated MP4, burst at second 7 → loudest window at index 7). PR CI: all platform checks green; CodeRabbit pending at merge (triage-only per standing rule).
- Provenance: OpenCode wave — DeepSeek V4 Pro via Ollama Cloud (its second supervised trial), two runs totalling $1.8361 of pool (build ses_d62d0a6c2ffeExlrK6BInNbHkf $1.4144; send-back ses_d62adff86ffejj5WOesGtqK0LD $0.4217); one coordinator send-back (the astats defect, rolling-latest pins + missing macOS build, reconcile staleness hole, timeout not aborting child work — all fixed in one pass). Briefs: `~/workspace/waves/brief-428-highlights-core.md` + `brief-428-sendback1.md`; run report: `~/workspace/waves/run-report-428-highlights-core.md`.
- WIP: the wave's claim row is recorded and cleared in this same pass (the board was empty at merge; the wave ran under the coordinator's wave marker).
- What's next: #429 (HL2 live session signals recorder), #434 (HL1b whisper Python environment provisioning — required before the UI wave), then #430 (Highlights screen, no-LLM mode).

## 2026-12-21 — Muse — Simplification T1.3: Speech live-ops strip above configuration (PR #415, issue #405)

- PR #415 (branch `feat/405-speech-live-strip`, merged as af242d1): closes #405. First wave of the simplification audit's first tranche (report: ~/workspace/projects/stream-cleric-simplification-audit-2026-12-21.md). Pure render-order change in `src/renderer/components/TtsView.tsx`: Now playing, the transport actions (Skip/Clear/Pause/Hold/Approve next), and the Queue + Waiting-for-approval columns moved out of the collapsed "Queue and shortcuts" `<details>` into an always-visible `<section className="tts-live" data-testid="tts-live-strip">` placed after the mode toggle and before all configuration, in both builtin and external modes. The disclosure keeps the shortcuts toggle, status, stats, and Recent, renamed "Shortcuts and status" (the only copy change). With no state, the strip shows the existing waiting note and no transport buttons render.
- Don't undo: no settings keys, defaults, persistence, IPC, or `ttsCommand` verbs changed; `platformVisible` filtering and every existing `data-testid`/section id preserved; the test-line form did not move. No `styles.css` change was needed (the section inherits the page grid gap).
- Verification: typecheck ×2 clean, lint 0 errors / 135 warnings, full suite 218 files / 1,703 passed — coordinator re-ran every gate independently after auditing the full diff. New tests in `tests/tts-sections.test.ts` pin the strip's placement (outside any details, before #tts-sec-voice), the renamed disclosure, and the no-state waiting note. PR CI: all checks green except CodeRabbit (triage-only per standing rule, still pending at merge).
- Provenance: OpenCode wave — DeepSeek V4.1 Flash via Ollama Cloud, one run, no send-backs, $0.0251 of pool (session ses_d63d7507bffeEE8DPcvaq9gXY3; 89,444 in / 14,301 out / 1,024,972 cache-read tokens); brief-template-v2 brief (`~/workspace/waves/brief-405-speech-reorder.md`); Muse audited the full diff personally before merge.
- WIP: this wave's claim row removed in this same post-merge pass.
- What's next: tranche wave 2 — credentials out of the standing Settings surface (#404).

## 2026-12-21 — Muse — Character-voice fp32/fp16 precision toggle (PR #402, issue #399)

- PR #402 (branch `feat/399-fp16-toggle`, merged as a6285f1): closes #399. A persisted `characterVoicePrecision` setting (fp32 | fp16, default fp32) now sits beside the #385 engine switch in Speech settings — the toggle the #392 spike earned (fp16 measured clean on the RX 9070 XT: no NaNs, spectral correlation 0.999, ~0.45 GB less torch peak VRAM, blind-indistinguishable).
- What changed: settings field + exact-"fp16" normalizer + save-patch touch key (`src/shared/tts-builtin.ts`, helpers in `src/shared/character-voice.ts`, patch type in `src/shared/api.ts`); `RvcHelper` gained a `precision` callback and spawns `--precision` (`src/main/tts/rvc-helper.ts`); a precision change in the save path closes the helper so the next conversion respawns with the new flag — precision is chosen at model load, no mid-line swap (`src/main/stages/chat.ts`); the helper takes `--precision` and its ready reply now reports the precision that actually loaded (`helper/rvc/rvc_helper.py`); the engine resolves effective fp16 only when the probed device is the GPU (`cuda:0`, which covers CUDA and ROCm) — CPU and MPS always run fp32 — and `_Runtime` carries upstream's half window 3/10/60/65 vs the fp32 window 1/6/38/41, feeding the synthesizer (`is_half` + `net.half()`), HuBERT, and the pipeline (`helper/rvc/engine.py`). No vendored code touched, no new dependencies; the npm-install `package-lock.json` libc-field drift was reverted, not shipped.
- Don't undo: the fp32 default is today's behavior exactly, including for legacy settings files; the CPU fallback (`_to_cpu`) always lands on fp32; MPS stays fp32-only until someone verifies it; precision is global (one helper serves all voices), never per-persona; the UI disables the control with a plain note when the device can't do fp16 rather than pretending.
- Verification: typecheck ×2 clean, lint 0 errors / 135 warnings, full suite 218 files / 1,700 passed — the coordinator re-ran every gate independently after auditing the full diff. New tests: `helper/rvc/tests/test_precision.py` (window selection, the CUDA/ROCm/CPU/MPS resolution matrix, garbage → fp32, CPU fallback, protocol-only ready), spawn-arg cases in `tests/rvc-helper.test.ts`, normalization/save-patch/persistence cases in the tts-builtin suites, render cases in `tests/tts-sections.test.ts`. PR CI: every check green except CodeRabbit, still pending at merge (triage-only per standing rule; merges never held for it). Remaining acceptance, by design: the fp16 Snake test line on the RX 9070 XT gets verified on the Arch PC in Jay's next test pass — the Mac has no ROCm GPU.
- Provenance: OpenCode wave — DeepSeek V4.1 Flash via Ollama Cloud, one run, no send-backs, $0.1038 of pool (session ses_d65bac7baffePz0aOXbody42qG; 254,580 in / 44,254 out / 13,019,584 cache-read tokens); brief-template-v2 brief (`~/workspace/waves/brief-399-fp16.md`); Muse audited the full diff personally before merge.
- WIP: this wave's claim row removed in this same post-merge pass.
- What's next: the v0.37.0 release waits on PR #401 (fast-check v5, still open) and is cut from the main chat once both are in; the fp16 toggle rides it.

## 2026-12-20 — Muse — Fly runbook: substrate guardrails added (own domain, env-only config, one provisioning seam)

- What changed: `deploy/fly/README.md` gained a "Guardrails" section after the cost block, plus a pointer in step 3 (main commit `bf6b19d`). Docs only — no code changed, gates not applicable.
- The guardrails: (1) the public URL is a custom domain under `streamcleric.com` from day one, never `*.fly.dev` — at migration only DNS moves, and the Twitch OAuth redirect never needs re-registering; (2) config stays env-only and state stays in the three volume files, with nothing Fly-specific in bot code (the `deploy/self-host/` docker-compose stack is the portability proof); (3) signup provisioning goes behind one internal function, so a substrate swap touches one seam; (4) per-user isolation survives any move — per-user containers, not a shared bot process.
- Why: Jay is planning day-one hosted launches for both Stream Cleric and Cantrip Companions under Cantrip Labs and asked whether the eventual Fly → multi-tenant VPS migration would be difficult. The readiness check (2026-12-20) found the codebase's only Fly reference outside `deploy/fly/` is one test fixture string; per-user state is the three files; tokens are not machine-bound. Verdict: low-to-moderate difficulty, one-time platform work, incremental per user with rollback.
- Don't undo: the fly.dev addresses in the steps are shorthand for the public URL — the Guardrails section governs at launch. The substrate trigger stands: re-run the Fly-vs-VPS decision at roughly $150/month combined infra spend, or when Companions' voice hosting has stood up the VPS tooling, whichever comes first.
- What's next: nothing deployed; hosting setup waits on the LLC and then follows this runbook.

## 2026-12-19 — Muse — v0.36.0 released: Twitch pins (#246) + character-voice setup (#341/#387) + connection clarity (#388/#349) + wave-4 polish (#390/#389/#391/#397) + flake fixes (#379/#366)

- Tag `v0.36.0` on main `0e1e4e6` (bump commit; the CHANGELOG entry covers the bundle). Release run 50500604734: gate / macos / appimage / windows / publish all green, no flakes. Assets: `StreamCleric-0.36.0.AppImage`, `StreamCleric-0.36.0-win-x64.exe`, `StreamCleric-0.36.0-mac-arm64.dmg`, `SHA256SUMS.txt`, `latest.yml`, `latest-linux.yml`.
- Artifact-content gate PASSED: the downloaded AppImage's sha256 matches SHA256SUMS (`d126e7e6…`), and the extracted `app.asar` contains `ask-activity` (×4), `LOOPBACK_APPROVAL_MESSAGE` (×4), `twitch-pins`, the double-play and virtual-sink copy, and `YOUTUBE_NO_CHANNEL_MESSAGE` — the shipped build carries the improvement-program waves, not stale bytes.
- Contents: PR #393 (flake determinism, issues #379/#366), PR #394 (Twitch pins, issue #246), PR #395 (character-voice setup, issues #341/#387), PR #396 (connection clarity, issues #388/#349), PR #398 (wave-4 polish, issues #390/#389/#391/#397), PR #376 (Dependabot grouped bumps) — see the entries below for details. The whole Dec 19 improvement program, approved by Jay ("hit them all") and released at his word.
- This commit points the README downloads at v0.36.0.

## 2026-12-19 — Muse — Wave 4 polish: Ask activity, audio routing visibility, Speech declutter (PR #398, issues #390 + #389 + #391 + #397)

- PR #398 (branch `feat/wave4-polish`, commit `2e1ffc6`, merged as d3dba9f): closes #390, #389, #391, #397. Improvement program wave 4 of 4 — the program's last wave; only the #392 fp16 spike remains.
- #390: the ask service keeps a bounded in-process ring (last 10) of Ask outcomes — question (truncated), persona, spoken via overlay / posted to chat (freshness fallback or engine-off text path) / rejected + reason (cooldown, queue full, blocked) — surfaced on the dashboard as the `ask-activity` panel (registered in the modular panel system; default layout order updated, fixtures follow). Plus a setup-check note when an enabled Ask profile is audio-only with chat backup off. In-app state only: no files, no disk log, no network.
- #389 (display/copy only): the Speech Output section shows the effective output device (selected device, or "System default (<resolved name>)"); a calm form-note warns about overlay double-play only when a local device is selected; a conservative name-heuristic flag marks likely virtual/capture sinks as possibly inaudible in the room; Speech copy names the overlay browser strip as the primary audio path.
- #391 (presentation only): Speech page sections are now `more-disclosure` expanders, collapsed by default, stable ids `tts-sec-*`; character voices use the Ask sheet's boxed sub-panel.
- #397 (test-only): `tests/rvc-runtime.test.ts` progress test no longer waits on a hard 2,000 ms wall-clock deadline — condition-based wait with a 30,000 ms bound, per the PR #393 pattern; assertions unchanged.
- Don't undo: no settings semantics/defaults/persistence changes (the dashboard default panel order is the one deliberate exception, fixture-covered); playback routing behavior untouched; the activity ring observes #385/#381 outcomes, it does not change them; no new dependencies.
- Verification: typecheck ×2 clean, lint 0 errors / 135 warnings, suite 218 files / 1,694 passed on the build run; coordinator re-run 217/218 with the sole failure being the waived widget-registry macOS browser timeout (collab/CONTEXT.md standing rule). rvc-runtime file: 10/10 consecutive runs green. PR CI 13/14 — the macOS job's only failure was the same waived widget-registry browser timeout; everything else green, merged under the standing rule.
- Provenance: OpenCode wave — DeepSeek V4.1 Flash via Ollama Cloud, one run, no send-backs, $0.1220 of pool (session ses_d715ccfc3ffeRsdwoWaNTr0WL5); brief-template-v2 brief (~/workspace/waves/brief-wave4-polish-391-389-390.md); Muse audited the full diff personally before merge.
- WIP: this wave's claim row removed in the same post-merge pass.
- What's next: #392 fp16 measurement spike on the Arch PC (numbers first; enabling only on Jay's go-ahead) — the improvement program's last item.

## 2026-12-19 — Muse — Account connection clarity + Brand Account 404 (PR #396, issues #388 + #349)

- PR #396 (branch `feat/connection-clarity`, commit `6b948a4`, merged as 608ca01): closes #388 and #349. Improvement program wave 3b.
- What changed: YouTube's `channelNotFound` identity case (approved Google identity with no channel — the Brand Account case) now fails the login with the actionable message ("Google approved an identity that has no YouTube channel. If your channel is a Brand Account, start again and choose the Brand Account (your channel name) in Google's account chooser instead of your email identity.") instead of a bare "HTTP 404"; only that case maps, all other errors surface as before. The OAuth loopback pages (YouTube, Kick, bot public callback) say "approval received" when the code arrives and only claim "connected" after the app verifies the identity. A completed flow confirms in-app as "connected as <name>" for that slot, and when the platform's other slot is still empty it says so plainly and names the action for it. Channel and bot connect actions are separate labelled cards that state which account each connects. When the host cannot open a browser, every connect flow shows the URL to copy (shared external-open helper).
- Don't undo: no OAuth scope changes, no token storage/format changes, no identity-request changes. The YouTube bot verify-and-refuse binding rules (#355) are untouched — messages, declaration ordering, and layout only. Login prompt lifecycle semantics (the #366 fix) are pinned by the bot-http-api tests.
- Verification: typecheck ×2 clean, lint 0 errors / 135 warnings, full suite 215 files / 1,678 passed (new tests/youtube-connection-clarity.test.ts pins the 404 mapping, loopback wording, cross-slot note, and open-failure URL). PR CI 14/14 green after one rerun — the first ubuntu run flaked on the wave-3a rvc-runtime progress test's hard 2s wall-clock deadline (unrelated to this diff; fragility filed as issue #397).
- Provenance: OpenCode wave — DeepSeek V4.1 Flash via Ollama Cloud, one run, no send-backs; spend UNRECORDED (the first coordinator wedged before logging it; see the stall note in the spend ledger). Brief-template-v2 brief (~/workspace/waves/brief-connection-clarity-388-349.md); Muse audited the full diff personally before merge. (Coordinator note: the first coordinator wedged on a hung blocking-SSH gate run and was replaced; the finisher re-ran all gates detached per the new rule in AGENTS.md.)
- WIP: this wave's claim row removed in the same post-merge pass.
- What's next: improvement program wave 4 — Speech declutter (#391), audio routing (#389), Ask activity line (#390), plus the #397 flake-fix rider; then the fp16 measurement spike (#392).

## 2026-12-19 — Muse — Character-voice setup: install progress + sequenced wizard (PR #395, issues #341 + #387)

- PR #395 (branch `feat/character-voice-setup`, commit `d261e6e`, merged as 95a0f2f): closes #341 and #387. Improvement program wave 3a. Presentation and sequencing only — the setup machinery already worked; what failed was signposting.
- What changed: the Speech setup card is now a 5-step sequence (install engine → base models → add voices → pick a base voice → Hear it) with done/current/blocked states. Install shows stage text, a determinate progress bar, and received/total bytes from the runtime's existing counters; size text is derived from the active plan rows (RVC_PYTHON + pinned variant packages), not the old hardcoded "~400 MB / ~4 GB". A failed install/repair renders in the card (what/why/next) with the underlying exception in a collapsed details block. The base-model step lists the 4 pinned files with sizes, full hashes, and accepted layouts derived from RVC_BASE_MODELS dest fields, with per-file verified / missing / hash-mismatch states from the existing findProvided + hashFile path; extras are ignored explicitly. The voice dropdown/pitch/length controls name their real blocker and jump to the clearing step; the voices folder path is stated in text. Voice imports always end in feedback ("Added <name>", partial names the missing index, failure says why). The engine device switcher is available after install, and assigning a character voice with no base voice prompts with the accent-carry warning (existing persona voice/model fields).
- Don't undo: no install pins, wheel URLs, lock hashes, variant selection, or device probe order changed — rvc-release.ts gained only derived helpers computed from the existing pins. No conversion or engine on/off (#385) behavior changed. Base-model policy untouched: the app shows names/sizes/hashes/layout only; it never downloads, links, or fetches the files.
- Verification: typecheck ×2 clean, lint 0 errors / 134 warnings, full suite 214 files / 1,670 passed (new tests: per-file base-model fixtures from the pins — all-verified/one-missing/one-hash-mismatch — disabled-reason per blocker, import feedback, download progress to view, install-failure details, helper exception details, base-voice prompt). PR CI 14/14 green (13 SUCCESS, CodeRabbit skipped triage-only).
- Provenance: OpenCode wave — DeepSeek V4.1 Flash via Ollama Cloud, one run, no send-backs, $0.2041 of pool; brief-template-v2 brief (~/workspace/waves/brief-setup-wizard-341-387.md); Muse audited the full diff personally before merge.
- WIP: this wave's claim row removed in the same post-merge pass.
- What's next: improvement program wave 3b — account connection clarity (#388) + YouTube Brand Account 404 (#349).

## 2026-12-19 — Muse — Dependabot grouped minor-and-patch bumps merged (PR #376)

- PR #376 merged as 5b9e344 after a refresh: the branch was stale (based on Dec 18 main) and Dependabot refused `rebase` (branch had been edited by a non-Dependabot commit); `recreate` rebuilt it in place on current main (new head 142f2c2), CI 12/12 green. The 7 bumps were audited by Muse before merge (diff is package.json + lockfile only): Electron 45.4.1→45.7.0, @modelcontextprotocol/server 2.4.0→2.5.0, oxlint 1.98→1.99, Vite 8.4.4, puppeteer-core 26.2.0, @types/react, @vitejs/plugin-react. Note: oxlint 1.98's breaking bare `--no-ignore` change does not touch this repo's lint script.
- Standing routine (Jay, 2026-12-19): for Dependabot PRs, branch freshness is Muse's job — trigger rebase/recreate when behind, wait for CI, merge only when green.

## 2026-12-19 — Muse — Twitch pinned messages (PR #394, issue #246)

- PR #394 (branch `feat/twitch-pinned-messages`, commit `c4a4e47`, merged as `4b3daf9`): closes #246. Pin/unpin Twitch chat messages from the chat view + current-pin banner, via Helix PUT/GET/DELETE `/chat/pins`. Improvement program wave 2.
- Scope finding: `moderator:manage:chat_messages` and `moderator:read:chat_messages` were already in `REQUIRED_SCOPES` (`src/shared/scopes.ts`) — no OAuth change, existing logins need no re-connect. No-scope tokens degrade gracefully: no read scope → no Helix call and the banner stays hidden; read-but-no-manage → banner works, pin/unpin controls show the reconnect state; a Helix 403 maps to that same state. Nothing forces re-login or clears tokens.
- Helix surface re-verified against current Twitch docs before building (endpoints GA since May 2026; `duration_seconds` 30–1800; one pin replaces another; PUT 409 = same message already pinned → treated as success; DELETE 404 = already gone → success).
- No EventSub pin topic exists, so no subscription and no polling — pin state refreshes on connect and after our own pin/unpin; pins made in Twitch's own UI surface at the next connect. PATCH update-duration deliberately unwired (unpin + pin instead). Duration presets: until stream end + 1/5/10/30 min, matching the timeout-preset pattern.
- Message ids needed no threading: `parseIrcLine` already keeps the IRC `id` as `ChatMessage.id` through to the UI; a UUID guard in `src/shared/twitch-pins.ts` rejects fallback ids for pinning. The banner also renders in the dashboard chat column (same `ChatFeed`).
- Verification: typecheck ×2 clean, lint 0 errors / 134 warnings, full suite 214 files / 1,663 passed (12 new tests: request shape, duration omitted vs set, 403 reconnect state, banner state from GET, empty-clears, replace, unpin restore). PR CI 13/13 non-skipped checks green (CodeRabbit skipped, triage-only), no flakes — neither fixed class (#379/#366) recurred.
- Provenance: OpenCode wave — DeepSeek V4.1 Flash via Ollama Cloud, one run, no send-backs, $0.1599 of pool; brief-template-v2 brief (`~/workspace/waves/brief-twitch-pins-246.md`); Muse audited the full diff personally before merge.
- WIP sweep in this commit: this wave's row removed, plus all 20 remaining 2026-12-15 hardening-audit rows. Evidence they're stale: every claimed branch is absent from the remote (deleted after merge), and the hardening program closed Dec 16, 2026 with all 22 fix PRs (#314–#335) merged. Per the board's own rule this entry is the flag rather than a silent deletion; the rows' stories live in the Dec 15–16 HANDOFF entries and the audit report (`~/workspace/projects/stream-cleric-hardening-audit-2026-12-15/REPORT.md`).
- What's next: improvement program wave 3 — first-run setup series (#341, #387, #388, #349). #246 rides the next release Jay calls; no release cut for it alone.

## 2026-12-19 — Muse — CI flake determinism: #379 + #366 fixed (PR #393)

- PR #393 (branch `fix/ci-flake-determinism`, commit `d948477`, merged as `1c8b1eb`): closes #379 and #366. Test files only (+35/−5), no product changes. Improvement program wave 1.
- #379 root cause: `RvcHelper.perform()` classifies slow vs internal off a wall-clock deadline computed in truncated whole milliseconds; the timer can fire ~1 ms before the `Date.now()` deadline, so loaded CI runners flipped the classification. Both startup-budget tests now run on fake timers (the suite's established pattern) and drive the 60 ms budget / 300 ms ready line explicitly; budget values unchanged; `useRealTimers` restored in `afterEach`.
- #366 root cause: the YouTube OAuth callback responds when the code is accepted, but `finish()` clears the login prompt later on its promise chain — and `save()` writes the tokens file before `prompt = null`. The test waited only for the file, then raced the clear. It now polls `/api/state` until `youtubeLogin` is null (3 s deadline; the same poll pattern the Twitch device-login test in that file uses). Verified a test-ordering artifact, not a product bug: every settle path of `finish()` ends with `prompt === null`, so production never strands a stale login prompt.
- Verification: 20× loop over both affected files passed 20/20 twice independently (54 tests per run); negative proofs (break the budget classification / skip the prompt clear) fail the new tests in the reported shapes and were reverted after proving. Gates: typecheck ×2 clean, lint 0 errors / 134 warnings, full suite 213 files / 1,651 passed — identical to main's baseline. PR CI 14/14 green, neither flake class recurred.
- Provenance: OpenCode wave — DeepSeek V4.1 Flash via Ollama Cloud, one run, no send-backs, $0.0375 of pool; brief-template-v2 brief (`~/workspace/waves/brief-flakes-379-366.md`); Muse audited the full diff personally before merge.
- WIP: this wave's claim row removed in this commit, along with the two stale 2026-12-15 rows (`claude/audit-rvc-deadline`, `claude/audit-rvc-close-drain`) whose hardening-audit work completed long ago — flagged by the wave coordinator rather than silently deleted, cleared here.
- What's next: improvement program wave 2 — Twitch pinned messages (#246).

## 2026-12-19 — Muse — v0.35.0 released: character-voice engine switch (#385) + Ask chat-backup controls (#381) + Ask sheet declutter (#383)

- Tag `v0.35.0` on main `5309730` (bump commit; the CHANGELOG entry covers all three changes). Release run 50461234289: gate / windows / appimage / macos / publish all green in ~10 minutes, no flakes. Assets: `StreamCleric-0.35.0.AppImage`, `StreamCleric-0.35.0-win-x64.exe`, `StreamCleric-0.35.0-mac-arm64.dmg`, `SHA256SUMS.txt`, `latest.yml`, `latest-linux.yml`.
- Artifact-content gate PASSED: the downloaded AppImage's sha256 matches SHA256SUMS (`afcb9616…`), and the extracted `app.asar` contains `characterVoiceEngineEnabled` (×11), the GPU headroom note, the reworded too-slow note, and the engine-off note — the shipped build carries PR #386's code, not stale bytes.
- Contents: PR #386 (engine on/off switch, issue #385), PR #382 (Ask chat-backup controls, issues #381/#378), PR #384 (Ask sheet declutter, issue #383) — see the three entries below for details. Jay approved the bundle on the Dec 18 voice call.
- This commit points the README downloads at v0.35.0.

## 2026-12-18 — Muse — Character-voice engine on/off switch (PR #386, issue #385)

- PR #386 (branch `feat/character-voice-switch`, commit `f169e3b`, merged as `934b1b8`): closes #385. A persisted `characterVoiceEngineEnabled` flag (default on; only an explicit stored false disables) shared by three surfaces: the Tonight dashboard panel (TonightStrip — no character-voice panel exists on the dashboard, so the toggle sits with the other mid-stream switches, per the brief's fallback), the Ask sheet's boxed Character voices sub-panel, and the Speech page's character-voice section. The dashboard polls the same TTS panel the other surfaces read, so the three never disagree.
- Behavior: engine off → the helper never starts (stopped immediately if running — the switch is the kill switch), previews blocked with an engine-off note, and character-persona Ask answers deliver text-only via the desk's existing fallback post. Engine on + too-slow/breaker conversion → the conversion layer surfaces a distinguishable `cannotSpeak` outcome and the answer takes the same text route instead of the plain voice (RVC_SLOW_NOTE / RVC_BREAKER_NOTE reworded). planFallbackChat with no chat template now defaults to `PersonaName: "answer"`; a set template still wins; no persona name still posts the bare answer. GPU form-notes added (CHARACTER_GPU_NOTE / CHARACTER_GPU_SHORT_NOTE). Hard-failure fallbacks unchanged; engine.py untouched; no new dependencies.
- Provenance: OpenCode wave — DeepSeek V4.1 Flash via Ollama Cloud, one run, no send-backs, $0.1775 of pool; brief-template-v2 brief (~/workspace/waves/brief-character-voice-switch.md); Muse audited the full diff personally before merge. Gates (coordinator's independent Mac rerun): typecheck ×2 clean, lint 0 errors / 134 warnings, full tests 213 files / 1,651 passed. Proving tests negative-checked against unfixed source (12 failures incl. the too-slow signatures; 44/44 pass fixed).
- PR CI: every check green except typecheck-and-test (macos-latest), red solely on the widget-registry browser-test 30s timeout — the named flake class — on both the initial run and the automatic rerun (suite otherwise 1,650/1,651 there; ubuntu/windows fully green). Merged per the standing flake rule.
- Audit notes Muse accepted rather than sending back: (1) flipping off closes the helper immediately, so a conversion in flight at that moment fails instead of finishing — the kill switch frees the GPU at once, which is the point of it; (2) Speech/TTS lines, Ask intros/canned lines, and previews keep the plain-voice fallback on slow/hard failure — the text-only ruling applies to Ask answers only (flagged by the model per the brief, not silently decided).
- WIP: no row was ever created for this branch — the first coordinator was blocked pre-claim by an execution-risk check on the fresh Mac clone, and Jay cleared it by granting standing approval for Mac checkouts of this repo (2026-12-18). Nothing to clear.
- What's next: ships in v0.35.0 with PRs #382/#384.

## 2026-12-18 — Muse — Ask sheet declutter: boxed character-voice block + per-section expanders (PR #384, issue #383)

- PR #384 (branch `feat/ask-sheet-sections`, commits `f602d97` + `6993cb2`, merged as `afde4a3`): closes #383. Presentation-only restructure of the Ask character sheet (Jay's design pick, 2026-12-18): the character-voice block (`ask-character-voices`, both renders) is boxed in a new `.ask-page .sub-panel` class (border + `var(--bg-hot)` background, theme variables only), and the two mega-expanders (`ask-more`, `ask-even-more`) are split into eleven per-section `more-disclosure` expanders, all closed by default: `ask-sec-who-can-ask`, `ask-sec-say-it`, `ask-sec-mentions`, `ask-sec-this-character`, `ask-sec-who-answers`, `ask-sec-provider`, `ask-sec-spend`, `ask-sec-filters`, `ask-sec-answer-card`, `ask-sec-log`, `ask-sec-limits`. Every field, binding, and testid survived; boundaries verified element-by-element (each old expander's contents sit in exactly one successor, in order).
- One deliberate label call: the first section also holds the command's aliases / Enabled / Command (they topped the old "More" block), so Muse's audit touch-up (`6993cb2`) named its summary "Command & who can ask" instead of "Who can ask".
- Provenance: OpenCode wave — DeepSeek V4.1 Flash, one run, no send-backs, $0.0410 of pool; brief-template-v2 brief; Muse audited the full diff personally. Gates (coordinator's independent Mac rerun): typecheck ×2 clean, lint 0 errors / 134 warnings, full tests 213 files / 1,641 passed. Exactly one pre-existing test changed (the permitted retarget `ask-even-more` → `ask-sec-answer-card`); two tests added (eleven closed expanders + containment; sub-panel box with pitch/length inside), negative-proven against pre-change code. PR CI: all 13 checks green on the final head, no reruns. CodeRabbit nudged per the standing routine (triage-only).
- What's next: ships in the next release (not yet cut). Jay's eyeball pass on the released sheet is the verdict; if the pattern feels right, it may extend to other long pages (Speech first) in a later wave. This entry's commit clears the `feat/ask-sheet-sections` WIP row.

## 2026-12-18 — Muse — Ask chat-backup controls (PR #382, issue #381) + @types/node 26 rider (issue #378)

- PR #382 (branch `feat/ask-chat-backup-controls`, commit `37e7b74`, merged as `4c0c578`): closes #381 and #378. The Ask profile editor gains, in Out loud mode only, a "Post in chat if the speech queue is backed up" switch (profile field `chatBackup`, default on) and a "Backup after (seconds)" field (`chatBackupAfterSec`, default 90, clamped 5..3600). Legacy profiles without the fields behave exactly as before.
- Implementation shape: `speakFreshMs(profile)` in `src/shared/ask-ai.ts` is the one threshold definition (the desk's pump staleness check and the speech clips' `expiresAt` both use it). The switch gates the desk's shared `fallbackText` path in `src/main/ask-service.ts`, so it covers both the stale-answer post and the speech-full post in Out loud mode; the chat / Both primary copies are never gated. With the post suppressed, the pre-existing no-text cooldown refund applies (`expireAnswer` itself untouched).
- Rider: `@types/node` ^22.19.1 → ^26.6.12; `tests/helpers/raw-ws.ts` gained two `(chunk: Buffer)` annotations (typing-only, behavior identical). Before/after proof reproduced independently: the bumped tree without the fix fails typecheck at exactly `raw-ws.ts(70,24)` and `(154,46)`, nowhere else.
- Provenance: OpenCode wave — diff written by DeepSeek V4.1 Flash via OpenCode on the MacBook (one run, no send-backs, $0.0589 of Ollama Cloud pool); brief-template-v2 brief; Muse audited the full diff personally before merge. Gates (coordinator's independent Mac rerun): typecheck ×2 clean, lint 0 errors / 134 warnings, full tests 213 files / 1,639 passed, including new parse/clamp, backup-off, custom-threshold, and UI tests. PR CI: all 14 checks green with no reruns. CodeRabbit nudged per the standing routine (triage-only; merges never held for it).
- What's next: ships in the next release (not yet cut). This entry's commit also clears the merged WIP rows for this branch and for `chore/stryker-mutation-testing`, `test/fast-check-property-tests`, and `fix/codeql-verified-findings`.

## 2026-12-18 — Muse — v0.34.0 released: per-voice speed control (issue #362) + voice library no longer hijacks the Speech voice (issue #363)

- Release v0.34.0 (bump commit `9875bea`; tag `v0.34.0` points at it; release run 50252988915 — gate, appimage, windows, macos, publish all green with no reruns; the macos job ran on the `jays-macbook-air` runner). Assets: `StreamCleric-0.34.0.AppImage`, `StreamCleric-0.34.0-win-x64.exe`, `StreamCleric-0.34.0-mac-arm64.dmg`, `latest.yml`, `latest-linux.yml`, `SHA256SUMS.txt` (no `latest-mac.yml`, by design). README downloads pointed at v0.34.0 in `f449435`.
- Contents: PR #364 (per-voice speed control, closes #362) and PR #365 (voice library Preview/Download fix, closes #363) — entries below. Jay authorized both merges and this minor release on 2026-12-18 before bed, so he can keep testing in the morning.
- Artifact-content gate: the published AppImage was downloaded (sha256 `3e53faa88262bf9131749b50cc1e81fef63405f680aa0ba7b097f6625afd3091` matches SHA256SUMS.txt), extracted, and grepped — `app.asar` contains `characterLengthScale` (22 hits), `use-voice` (2 hits), and `"version": "0.34.0"`. The shipped binary provably carries both changes.
- Gates before tagging, on the bump tree: `prepare-release --check-tag v0.34.0` ✓, `signing-plan --check` ✓, typecheck ×2 clean, lint 134 warnings / 0 errors, full tests 1,616 passed / 8 skipped / 0 failed.
- CI note: the post-merge main run at `ff30554` (50251693544) finished red on the documented rvc-helper real-timer flake ("charges helper startup to the line budget instead of waiting for ready", expected 'slow' got 'internal', ubuntu leg) — the same tolerated signature as before; the successor main runs and the release run's own gate job are green. Issue #366 separately tracks the intermittent bot-http-api YouTube-login state flake.
- What's next: Jay's morning test pass — set Snake's persona length scale to slow him down (Jeeves keeps the base pace), and confirm previewing/downloading voices no longer changes the Speech page voice.

## 2026-12-18 — Muse — Voice library Preview/Download no longer replace the global Speech voice (PR #365, issue #363)

- PR #365 (branch `fix/voice-library-preview-select`, merged as `ff30554`): fixes #363 — the shared voice library's Preview and Download buttons routed through `useVoice`, whose last step saved the candidate as the global Speech model (tts.json `modelPath`). The Ask persona editor embeds the same library list, so previewing a candidate base voice for one character silently rewired the base voice for all speech — observed live twice on v0.33.7 (ryan-low, then ryan-high; both times the Speech modelPath tracked the persona editor's last preview exactly).
- Fix: preview is transient — the voice is ensured on disk, then the sample line plays via `speakDirect` with a per-line model override and a forced plain character voice; nothing is saved (when the external TTS service is in use, which cannot take a per-line model, preview falls back to a plain preview line without selecting anything). `download-voice` now only ensures the file exists and never selects. A new explicit `use-voice` library op preserves the old save behavior (modelPath + `nextScales`), and the Speech page's voice select action calls it, so deliberate selection on the Speech page is unchanged. AskView now takes a downloaded voice's path from the installed list (which exposes model paths) instead of the saved Speech model. The persona "Use" button was already correctly persona-scoped and is untouched.
- Provenance: OpenCode wave — diff written by DeepSeek V4.1 Flash via OpenCode on the MacBook (one run, $0.0544 of Ollama Cloud pool, no send-backs); Muse wrote the brief, root-caused the bug live in `libraryOp`/`useVoice` (src/main/stages/chat.ts), audited the full diff, and rebased the branch onto main after PR #364 merged (only conflict: the collab WIP row — both rows kept). Gates on the rebased tree: typecheck ×2 clean, lint 134 warnings / 0 errors, full tests 211 files / 1,624 passed, including the new `tests/voice-library-preview.test.ts` (preview leaves modelPath and scales untouched while the line carries the candidate model; download leaves modelPath unchanged; use-voice still saves model + scales). PR CI run 50249863913: all jobs green on attempt 3, after reruns of three documented flakes (an rvc-helper real-timer test, the widget-registry browser test, and the bot-http-api YouTube-login state flake now tracked as issue #366); the diff touches none of those areas.
- What's next: ships in v0.34.0. The WIP row for `fix/voice-library-preview-select` is cleared by this entry's commit.

## 2026-12-18 — Muse — Per-voice speed control for character voices (PR #364, issue #362)

- PR #364 (branch `feat/per-voice-speed-control`, merged as `431d858`): adds a `characterLengthScale` pair mirroring `characterPitch`, so a character voice's pace can be set at synthesis without touching the global lengthScale. One field lives in `BuiltinTtsSettings` (the Speech page's character-voice setting; null follows the base lengthScale) and one in `AskCharacterSetting` (per-persona override; null follows the Speech page). Resolution for a character-voiced line: persona override, then the Speech page character scale, then the base lengthScale — applied as the Piper lengthScale for character-voiced lines only; plain lines and RVC conversion timing are untouched. Clamp 0.5–2; a missing field loads as null, so existing settings files behave exactly as before. UI: a length-scale field beside the pitch control in both the Speech page Character voices section and the Ask persona editor (blank = follow).
- Provenance: OpenCode wave — diff written by DeepSeek V4.1 Flash via OpenCode on the MacBook (one run, $0.1474 of Ollama Cloud pool, no send-backs); Muse wrote the brief and audited the full diff against it. Gates: typecheck ×2 clean, lint 134 warnings / 0 errors, full tests 210 files / 1,621 passed (settings round-trip with missing-field-as-null, persona parse, resolution order, Piper `--length_scale` args, character vs plain line end-to-end). PR CI run 50245539289: all 7 jobs green.
- What's next: ships in v0.34.0. Jay's use case: slow Snake down a touch without changing Jeeves' pace (set Snake's persona length scale; Jeeves keeps the base). The WIP row for `feat/per-voice-speed-control` is cleared by this entry's commit.

## 2026-12-17 \u2014 Muse \u2014 v0.33.7 released: MIOpen find-mode fix for character voices on ROCm (issue #360)

- Release v0.33.7 (bump commit `6bbfaa3`; tag `v0.33.7` points at it; release run 50235194346 \u2014 gate, appimage, windows, macos, publish all green with no reruns; the macos job ran on the `jays-macbook-air` runner). Assets: `StreamCleric-0.33.7.AppImage`, `StreamCleric-0.33.7-win-x64.exe`, `StreamCleric-0.33.7-mac-arm64.dmg`, `latest.yml`, `latest-linux.yml`, `SHA256SUMS.txt` (no `latest-mac.yml`, by design). README downloads pointed at v0.33.7 in `d54aaf3` (link labels corrected in `c4d3da3`).
- Contents: PR #361 only (merged as `1bf455d` after Muse's personal full-diff read of all 752 diff lines). The RVC helper now defaults `MIOPEN_FIND_MODE=2` in its spawn environment, without overriding a value the user already set: MIOpen's default exhaustive find mode was re-running a solver search for every new tensor shape, and RVC shapes vary with audio length, so every character-voice line on AMD/ROCm paid ~20\u201345s of tuning against a ~10s budget \u2014 the real cause behind #354/#358, which no warm-up design could pre-pay. The #359 launch warm-keeping is removed (no launch warm, no resident voice, no chat-activity re-warm, the Speech settings VRAM note deleted); the idle release is back to 5 minutes; queue-time load start is kept.
- Artifact-content gate: the published AppImage was downloaded (sha256 `fff00f8c4815e4b5b534199241e569b36ab2b4eec14ddde387b24051c1887ea8` matches SHA256SUMS.txt), extracted, and grepped \u2014 `app.asar` contains `MIOPEN_FIND_MODE` and `"version": "0.33.7"`, and does NOT contain `character-warm-note` or the old VRAM note text. The shipped binary provably carries the fix.
- Gates before tagging, on the bump tree: `prepare-release --check-tag v0.33.7` \u2713, `signing-plan --check` \u2713, typecheck \u00d72 clean, lint 134 warnings / 0 errors, full tests 1,610 passed / 8 skipped / 0 failed.
- What's next: Jay's Hear-it test on v0.33.7 is the acceptance proof for #360 (a first character line on the RX 9070 XT should now convert in ~2s; standalone proof on his machine: warmup 3.4s, first-time-shape conversions 1.7\u20132.6s). The WIP row for `fix/miopen-find-mode` is cleared by this entry's commit.

## 2026-12-17 — Muse — v0.33.6 released: engine-only warm-up (issue #358) + YouTube bot binding fix (issue #355)

- Release v0.33.6 (bump commit `6f172b7`; tag `v0.33.6` points at it; release run 50214755604 — gate, appimage, windows, macos, publish all green with no reruns; the macos job ran on the `jays-macbook-air` runner). Assets: `StreamCleric-0.33.6.AppImage`, `StreamCleric-0.33.6-win-x64.exe`, `StreamCleric-0.33.6-mac-arm64.dmg`, `latest.yml`, `latest-linux.yml`, `SHA256SUMS.txt` (no `latest-mac.yml`, by design). README downloads pointed at v0.33.6 in `71074b4`.
- Contents: PR #359 (the #358 middle-ground warm-up redesign, entry below; merged as `c5d4425` after Muse's personal full-diff read) and PR #357 (the #355 YouTube bot token-refresh binding fix, merged earlier and never released until now).
- Artifact-content gate (new this release, from the v0.33.5 stale-bytes incident): the published AppImage was downloaded (sha256 matches SHA256SUMS.txt), extracted, and grepped — `resources/rvc/engine.py` contains `def evict` (line 200) and `resources/rvc/rvc_helper.py` routes the `evict` op; both files are md5-identical to the tagged source. `app.asar` contains `RVC_RELEASE_MS`, `releaseIfIdle`, the `warmup` op, the Speech settings VRAM note text, and `"version": "0.33.6"`. The shipped binary provably carries the new code.
- Gates before tagging, on the bump tree: `prepare-release --check-tag v0.33.6` ✓, `signing-plan --check` ✓, typecheck ×2 clean, lint 134 warnings / 0 errors, full tests 1,618 passed / 0 failed.
- What's next: Jay's fresh-launch Hear-it test on v0.33.6 is the final timing proof for #358. The WIP row for `fix/character-voice-launch-warmup` is cleared by this entry's commit.

## 2026-12-17 — Muse — Character-voice warm-up redesigned to the middle ground (issue #358) — code by DeepSeek Flash via OpenCode

- Branch `fix/character-voice-launch-warmup` (PR opened from this branch; merge pending Muse's main-chat diff read): fixes #358 per Jay's middle-ground decision — keep the ENGINE warm (~0.5 GB VRAM), not a loaded voice pool (~2 GB). At launch, and again on chat activity after a release, the app warms the shared models with one throwaway conversion: the Speech-selected voice stays resident if one is assigned; otherwise a stand-in voice is warmed and then evicted, leaving the engine hot and voiceless. Ask voices are no longer warmed at launch. Selecting a voice on the Speech page, or newly registering one (rescan/import), warms it as the single resident voice and evicts the previous resident. A line whose voice is still warming waits for the warm-up before its budget clock starts. After 60 minutes with no character-voice line the helper unloads everything and stops (replacing the old 5-minute idle drop); inspections never reset that clock. New surface: `RvcEngine.evict()` + the `evict` helper op (drops one voice and its warm mark; HuBERT and other voices stay), `RvcHelper.evict/isWarming/whenWarming`, `RVC_RELEASE_MS`, service-level `warmResident/warmStandIn/clearResident`, shared pure `launchWarmDecision()`. The Speech settings Character voices section gains a persistent note (`character-warm-note`) stating the ~0.5 GB VRAM cost and the one-hour auto-release.
- Provenance: OpenCode wave — diff written by DeepSeek V4.1 Flash via OpenCode on the MacBook (one run, $0.1747 of Ollama Cloud pool, no send-backs); Muse wrote the brief, audited the full diff line by line, and re-ran the gates independently. Gates: typecheck ×2 clean, lint 134 warnings / 0 errors, full tests 210 files / 1,626 passed / 0 failed, Python helper tests (protocol, safe-load, rmvpe configs) pass.
- What's next: Jay's post-release Hear-it test on a fresh launch is the timing proof. Do not reintroduce launch warming of Ask voices or a multi-voice warm-resident pool — the one-resident cap is Jay's explicit call. The WIP row for this branch clears when the PR merges.

## 2026-12-17 — Muse — v0.33.5 released: character voices warm up in the background (issue #354)

- Release v0.33.5 (bump commit `ad3f69d`, its contents corrected by `676b8d2` — see the recovery entry below; tag `v0.33.5` points at `676b8d2`; release run 50163333751 — gate, appimage, windows, macos, publish all green with no reruns; the macos job ran on the `jays-macbook-air` runner). Assets: `StreamCleric-0.33.5.AppImage`, `StreamCleric-0.33.5-win-x64.exe`, `StreamCleric-0.33.5-mac-arm64.dmg`, `latest.yml`, `latest-linux.yml`, `SHA256SUMS.txt` (no `latest-mac.yml`, by design). README downloads pointed at v0.33.5 in the same bookkeeping pass as this entry.
- Contents: exactly PR #356 — the #354 warm-up fix (entry below).
- Gates before tagging, on the bump tree: `prepare-release --check-tag v0.33.5` ✓, `signing-plan --check` ✓, typecheck ×2 clean, lint 134 warnings / 0 errors, full tests 1,605 passed / 0 failed.
- What's next: Jay's full voice test on v0.33.5 — fresh launch, assigned voices auto-warm, Hear it in Snake's voice first try.

## 2026-12-17 — Muse — Character-voice warm-up outside line budgets (PR #356, issue #354) — code by DeepSeek Flash via OpenCode — plus a push recovery

- PR #356 (branch `fix/rvc-warmup-budget`, merged as `7ab842f`, contents corrected by `676b8d2`): fixes #354 — a cold RVC conversion (18.6 s measured on ROCm) could never fit a line's ~10 s budget, and the read-timeout path dropped the helper session, so every retry started cold and two misses tripped the breaker. The fix adds a `warmup` helper op that pays the full cold path (voice, HuBERT, RMVPE, one throwaway conversion) outside any line budget; cold misses no longer count toward the breaker (warm misses still do); startup auto-loads the assigned voices (Speech selection first, then Ask characters) into a voice LRU widened from 2 to 3 (`CHARACTER_VOICE_POOL`); the Speech view's Character voices section carries the caption "Up to 3 voices stay loaded for instant use; others take a few seconds on first use." Warm-path budgets, breaker timing, and note texts are unchanged.
- Provenance: OpenCode wave — diff written by DeepSeek V4.1 Flash via OpenCode on the MacBook (two runs, $0.1693 of Ollama Cloud pool, no send-backs); Muse wrote the brief and audited every line. Gates on the branch: typecheck ×2 clean, lint 134/0, full tests 1,606 passed. PR CI: all 7 jobs green after one rerun of a pre-existing real-timer flake in `tests/rvc-helper.test.ts` on Ubuntu (the same test passes on main's own flakes pattern; the diff does not touch it).
- RECOVERY — read before trusting the `7ab842f` or `ad3f69d` trees: both pushes (the PR branch and the first bump) went through the GitHub helper, which reads file contents from the local clone's working tree — and that tree was stale (a v0.33.1-era checkout with mixed-era files), so the merged PR and the bump carried older versions of the affected files instead of the audited ones. Caught when the first v0.33.5 release run (50161349656, cancelled) failed its version check: package.json at the tag read 0.33.1. Corrective commit `676b8d2` restored the exact audited contents (fix `0768878` + bump `01f995d`) for all 23 affected paths and was verified file-by-file against the GitHub API before the tag moved. PR #357's work, which landed on main mid-wave, was not touched. Lesson, do not repeat: `git reset --hard origin/main` in the helper clone before generating any push manifest — the manifest's file list comes from git objects, but the pushed bytes come from the working tree.

## 2026-12-17 — Muse — YouTube bot binding can no longer be overwritten by a racing token refresh (PR #357) — code by DeepSeek Flash via OpenCode

- PR #357 (branch `fix/youtube-bot-refresh-identity`, merged as `c949dc8`): fixes #355 — `YoutubeDesk.freshToken()` picked its save destination by comparing the pre-refresh record against the current desk record after Google answered, with no in-flight dedupe. Concurrent refreshes at app relaunch raced, and the loser wrote the channel account's refreshed record over `bot-youtube-tokens.json`, silently rebinding the bot slot to the channel's identity (observed live 2026-12-17, both files rewritten in the same second at startup; the bot file held the channel identity).
- Fix: the desk captures the token source (desk record vs bot-file fallback) before the refresh and writes back only to that slot; overlapping calls for a slot share one in-flight refresh. Refresh saves in both the desk and `BotState` verify the record's channelId against the destination slot's stored channelId and refuse on mismatch — binding kept, mismatched token unused, visible reconnect error (new `identity` auth kind in `youtube-oauth.ts`, surfaced via the desk's reconnect state and the bot's YouTube note). `BotState.saveYoutubeSession` takes the source captured at refresh start, so an account-mode flip mid-refresh can't cross-save either. `YoutubeDesk.state()` reports `YOUTUBE_SAME_CHANNEL_WARNING` when the channel and bot slots hold the same channel.
- Gates: typecheck ×2 clean, lint 134 warnings / 0 errors, full tests 1,605 passed / 0 failed (8 new tests across desk-refresh, bot-service, account-desk-service). PR CI run 50159762849: all 7 jobs green, no reruns.
- What's next: no release in this wave — the fix rides the next release Jay approves. The live proof is Jay's next token refresh with the bot connected as Stream Cleric (a scheduled binding re-check was already watching for a recurrence).
- Not to undo: login and import saves intentionally remain able to bind a new channel — only refresh-driven saves are identity-checked. The desk's send-as-bot fallback (no desk login) is preserved, and its refresh still writes back to the bot file with the bot's identity.

## 2026-12-17 — Muse — v0.33.4 released: GPU character-voice conversion works

- Release v0.33.4 (bump commit `e9b1856`, tag `v0.33.4`; release run 50150039673 — gate, appimage, windows, macos, publish all green with no reruns; the macos job ran on the `jays-macbook-air` runner). Assets: `StreamCleric-0.33.4.AppImage`, `StreamCleric-0.33.4-win-x64.exe`, `StreamCleric-0.33.4-mac-arm64.dmg`, `latest.yml`, `latest-linux.yml`, `SHA256SUMS.txt` (no `latest-mac.yml`, by design). README downloads pointed at v0.33.4 in `7cd55a7`.
- Contents: exactly PR #353 — the vendored RVC slice gains the `configs` device/dtype selection module, so RMVPE construction on GPU devices stops dying on `ModuleNotFoundError` (issue #352, closed by the PR).
- Gates before tagging, on the bump tree: `prepare-release --check-tag v0.33.4` ✓, `signing-plan --check` ✓, typecheck ×2 clean, lint 134 warnings / 0 errors, full tests 1,597 passed / 0 failed.
- What's next: Jay's GPU Hear-it test on v0.33.4 with the original ZIP64 SSNAKE.pth on his ROCm PC — the first real-hardware GPU conversion proof for the character-voice feature.
- Not to undo: nothing in this release changes behaviour beyond the vendored-slice completion.

## 2026-12-17 — Muse — Vendored configs module completes the RVC slice; the RMVPE GPU path loads (PR #353) — code by DeepSeek Flash via OpenCode

- PR #353 (branch `fix/rmvpe-configs-vendor`, merged as `ab08f44`): fixes #352 — `infer/rmvpe.py` imports `configs.config` on its None-device and cuda-device branches, but the vendored slice never included the `configs/` package, so every GPU conversion (the engine maps ROCm to `cuda:0`) failed with `ModuleNotFoundError`, wrapped as "That character voice could not be read." The slice now carries the device/dtype selection parts of upstream `configs/config.py` from the same pinned commit `81eed5e8`: `get_device_dtype_sm` verbatim, the module-level `infer_device`/`infer_dtype` selection with the DirectML fallback, and the `configure_cuda_graph(infer_device)` call against the already-vendored `tools/cuda_graph.py`. The training/WebUI-only `Config` class, `get_training_dtype`, and the JSON model configs were not vendored — nothing in the slice references them. `configs/__init__.py` was added because the slice uses regular packages; upstream ships `configs` as a namespace package.
- New tests: `helper/rvc/tests/test_rmvpe_configs.py` — fake-torch checks performing both of rmvpe.py's import statements and the upstream GPU rules (SM 9.0 / 16 GiB → cuda:0/fp16; SM 6.1 → cuda/fp32; SM 5.0 → cpu fallback). Verified failing on the pre-fix tree with `ModuleNotFoundError: No module named 'configs'` and passing with the fix. Wired into `tests/rvc-helper.test.ts` alongside the other two helper Python checks.
- Provenance: OpenCode wave — diff written by DeepSeek V4.1 Flash via OpenCode on the MacBook ($0.0236 of Ollama Cloud pool, one run, no send-backs); Muse wrote the brief and audited every line.
- Verification: gates on the branch — typecheck ×2 clean, lint 134 warnings / 0 errors, full tests 1,597 passed / 0 failed; all three helper Python checks green standalone. PR CI run 50148462940: all 7 jobs green.
- Ships in v0.33.4 — see the release entry above.
- Not to undo: `infer/rmvpe.py` and `engine.py` were deliberately left untouched — the fix completes the vendored slice rather than patching around the import, and the device/dtype decisions are upstream's. Do not "simplify" them.

## 2026-12-17 — Muse — v0.33.3 released: ZIP64 character-voice models load

- Release v0.33.3 (bump commit `1b8e19b`, tag `v0.33.3`; release run 50129166183 — gate, appimage, windows, macos, publish all green with no reruns; the macos job ran on the `jays-macbook-air` runner). Assets: `StreamCleric-0.33.3.AppImage`, `StreamCleric-0.33.3-win-x64.exe`, `StreamCleric-0.33.3-mac-arm64.dmg`, `latest.yml`, `latest-linux.yml`, `SHA256SUMS.txt` (no `latest-mac.yml`, by design). README downloads pointed at v0.33.3 in `84aa712`.
- Contents: exactly PR #351 — the archive inspector now reads ZIP64 zip records, so PyTorch-saved character voice models load instead of being refused as "over the size limit" (issue #350, closed by the PR).
- Gates before tagging, on the bump tree: `prepare-release --check-tag v0.33.3` ✓, `signing-plan --check` ✓, typecheck ×2 clean, lint 134 warnings / 0 errors, full tests 1,597 passed / 0 failed.
- What's next: Jay's voice test on v0.33.3 with the original ZIP64 SSNAKE.pth (restored to the Character Voices folder): the voice should scan as Ready and Hear it should convert — the first real-hardware conversion proof for the character-voice feature.
- Not to undo: the inspector's safety caps are unchanged — ZIP64 values are resolved first, then the same limits apply. Do not "simplify" the ZIP64 path by raising or dropping a cap.

## 2026-12-17 — Muse — ZIP64 archives load in the character-voice inspector (PR #351) — code by DeepSeek Flash via OpenCode

- PR #351 (branch `fix/zip64-archive-support`, merged as `82d2da3`): fixes #350 — `listZipFile` in `src/shared/safe-archive.ts` refused any archive with a ZIP64 end-of-central-directory locator as "That archive is too large.", which `pthProblem` surfaced as "This file is over the size limit." plus an "Unsafe format" flag. PyTorch writes ZIP64 records routinely (the live case: a 55 MB, 461-entry RVC model against the 500 MB cap). The inspector now reads the ZIP64 EOCD record for the true entry count / central size / offset, and `parseCentral` resolves saturated per-entry fields from the ZIP64 extra field (0x0001, spec order, disk number consumed when diskStart is saturated). Corrupt ZIP64 structures are refused as invalid archives, never mislabeled as size problems. `readZipMember` needed no change. All existing caps (file size, entry count, central size, uncompressed total, per-member) apply unchanged to the resolved values.
- New tests: `tests/safe-archive.test.ts` — 11 tests over hand-built stored-method zip fixtures (saturated-classic ZIP64 EOCD, PyTorch-style agreeing ZIP64, per-entry extras incl. the disk-number case, over-cap refusals, malformed ZIP64, classic regression).
- Provenance: OpenCode wave — diff written by DeepSeek V4.1 Flash via OpenCode on the MacBook ($0.0276 of Ollama Cloud pool, one run, no send-backs); Muse wrote the brief and audited every line.
- Verification: gates on the branch — typecheck ×2 clean, lint 134 warnings / 0 errors, full tests 1,597 passed / 0 failed. PR CI run 50127790298: all 7 jobs green.
- Ships in v0.33.3 — see the release entry above.
- Not to undo: a present-but-corrupt ZIP64 record must stay a hard refusal — no fallback to the classic fields, which in a real ZIP64 archive are saturated placeholders.

## 2026-12-17 — Muse — v0.33.2 released: the #347 shell banner fix ships

- Release v0.33.2 (bump commit `849d11a`, tag `v0.33.2`; release run 50116297293 — gate, appimage, windows, macos, publish all green with no reruns; the macos job ran on the `jays-macbook-air` runner). Assets: `StreamCleric-0.33.2.AppImage`, `StreamCleric-0.33.2-win-x64.exe`, `StreamCleric-0.33.2-mac-arm64.dmg`, `latest.yml`, `latest-linux.yml`, `SHA256SUMS.txt` (no `latest-mac.yml`, by design). README downloads pointed at v0.33.2 in the follow-up docs commit.
- Contents: exactly PR #348 — the shell banner layout rule is child-scoped (`:has(> .banner)`), so in-view banners no longer collapse the active view to zero height (issue #347, closed by the PR).
- Gates before tagging, on the bump tree: `prepare-release --check-tag v0.33.2` ✓, `signing-plan --check` ✓, typecheck ×2 clean, lint 134 warnings / 0 errors, full tests 1,586 passed / 0 failed.
- What's next: with v0.33.2 installed, the YouTube bot-account connect flow is unblocked — connect the bot in Settings → Accounts (the approval banner is now visible), confirm the bot token lands on the Stream Cleric channel (UCSOk4Dt1wzcjO7nbX1h24xA), set YouTube posting to the bot, and add "Stream Cleric" to the overlay's Hidden users. Still also owed: the ROCm character-voice in-app install retest (carried over from v0.33.1).
- Not to undo: the three-row shell layout is intentional for the two App.tsx shell-level banners; only its trigger scope changed.

## 2026-12-17 — Muse — In-view banners no longer collapse the active view (PR #348) — code by DeepSeek Flash via OpenCode

- PR #348 (branch `fix/shell-banner-layout`, merged as `a144bbc`): fixes #347 — the shell's banner layout rule in `src/renderer/styles.css` used a descendant `:has(.banner)`, so any in-view banner (e.g. the YouTube bot-login banner in Settings → Accounts) flipped `.shell` into its three-row banner layout and demoted the active view's section into the `auto` row; `.settings` (size containment via `container-type: size`) collapsed to 0px and the view vanished (CDP-measured against the live app: clientHeight 0 / scrollHeight 5504, DOM complete, no JS errors). The rule is now child-scoped (`:has(> .banner)`); the two banners the three-row mode exists for (App.tsx YouTube reconnect + chat setup) were verified as direct children of `.shell` before the change.
- Regression test: "scopes the shell banner layout rule to direct-child banners" in `tests/desk-layout.test.ts`, verified failing against the old CSS.
- Provenance: OpenCode pilot — diff written by DeepSeek V4.1 Flash via OpenCode on the MacBook ($0.0091 of Ollama Cloud pool across two runs; the first run was cut off by an SSH/Tailscale drop and resumed detached); Muse wrote the brief and audited every line.
- Verification: gates on the branch — typecheck ×2 clean, lint 134 warnings / 0 errors, full tests 1,585 passed with the only failure the documented widget-registry browser flake (passed on rerun, 14/14). PR CI run 50115191961: all 7 jobs green.
- Ships in v0.33.2 — see the release entry. The YouTube bot-account connect flow that this unblocks still needs its in-app retest with Jay.

## 2026-12-17 — Muse — v0.33.1 released: the #342/#340/#343 fix wave ships

- Release v0.33.1 (bump commit `80475a9`, tag `v0.33.1`; release run 50082292831 — gate, appimage, windows, macos, publish all green; the macos job ran on the `jays-macbook-air` runner). Assets: `StreamCleric-0.33.1.AppImage`, `StreamCleric-0.33.1-win-x64.exe`, `StreamCleric-0.33.1-mac-arm64.dmg`, `latest.yml`, `latest-linux.yml`, `SHA256SUMS.txt` (no `latest-mac.yml`, by design). README downloads pointed at v0.33.1 in `c46efbe`.
- Contents are exactly PRs #344–#346: the self-contained PyTorch 2.11.0 ROCm wheel for the Linux AMD character-voice engine (#342), the Show/Hide voices toggle on the Speech and Ask pages (#340), and the Ask intro hold — the intro fires at answer-ready or 2 s, whichever comes first (#343).
- Gates before tagging, on the bump tree: `prepare-release --check-tag v0.33.1` ✓, `signing-plan --check` ✓, typecheck ×2 clean, lint 134 warnings / 0 errors, full tests on Muse's VM 1,577 passed / 8 skipped / 0 failed (the Mac checkouts counted 1,583 passed during the PR wave; zero failures in both, and the release workflow's own gate job ran the suite green).
- What's next: the ROCm fix's in-app install retest on Jay's Arch PC — update the installed app to v0.33.1, run the character-voice engine install, and confirm the engine comes up in-app; then the Snake voice end to end (add the voice, Hear it, a live `!ask snake`). The engine has still never converted a voice against a real model on real hardware.
- Not to undo: nothing in this release changes behaviour beyond the three fixes. The #342 diagnostics gap (the self-test discards the helper's stderr) remains a separate follow-up, deliberately not folded in.

## 2026-12-17 — Muse — Ask intro waits for the answer (or 2s) instead of firing into dead air (PR #346) — code by DeepSeek Flash via OpenCode

- PR #346 (branch `fix/ask-intro-hold`, merged as `b7c66c9`): implements the locked decision on #343 — when a question arrives to an idle speech queue, its intro (question card + spoken readout) is held and fires at whichever comes first: the answer ready, or `ASK_INTRO_HOLD_MS = 2000` elapsed. The answer-ready path releases the hold immediately before the answer is spoken; every exit path (failure, expiry, speech-full, question end) cancels the timer, and a question gets no hold while another intro is already held. Queued/busy questions are untouched; `introAhead` is still set in exactly one place (`speakIntro`), and the freshness fallback (`ASK_SPEAK_FRESH_MS`) is preserved.
- Provenance: OpenCode pilot wave — diff written by DeepSeek V4.1 Flash via OpenCode on the MacBook (~4 min, $0.04 of Ollama Cloud pool value); Muse wrote the brief and audited every line, including the timer-cleanup paths.
- Verification: gates on the branch — typecheck ×2 clean, lint 134 warnings / 0 errors, full tests 1,583 passed / 0 failed. Reworked fake-timer tests in `tests/ask-service.test.ts` cover: intro at exactly 2,000 ms for a slow answer (and not at 1,999), intro at readiness for a fast answer with the hold timer provably gone afterwards, no second hold while one is pending, and no hold on the busy path. PR CI run 50077832323: all 7 jobs green.
- Not to undo: never "simplify" this into delaying the answer — the hold applies to the intro only; a ready answer releases it instantly.

## 2026-12-17 — Muse — "Show voices" can hide the catalog again in both panels (PR #345) — code by DeepSeek Flash via OpenCode

- PR #345 (branch `fix/show-voices-toggle`, merged as `80d6444`): `TtsView` and `AskView` each get a per-panel `expanded` state; the button toggles between "Show voices" and "Hide voices", loads the catalog only when expanding with an empty one, and keeps it in state so reopening never refetches. Fixes #340 at both sites named in its scope-audit comment (the audit found exactly these two instances of the pattern).
- Provenance: OpenCode pilot wave — diff written by DeepSeek V4.1 Flash via OpenCode on the MacBook (~2 min, $0.03 of Ollama Cloud pool value); Muse wrote the brief and audited every line.
- Verification: gates on the branch — typecheck ×2 clean, lint 134 warnings / 0 errors, full tests 1,583 passed / 0 failed, including two new render tests (`tests/voice-catalog.test.ts`, `tests/ask-page.test.ts`) that drive the full load → hide → show cycle for both panels and assert the catalog loads exactly once. PR CI run 50077693527: all 7 jobs green.
- Not to undo: the loaded catalog intentionally stays in state while hidden — the render gate is the `expanded` flag, not the catalog length; hiding must not throw the catalog away.

## 2026-12-17 — Muse — ROCm voice engine fixed: self-contained PyTorch 2.11.0 wheel (PR #344) — code by DeepSeek Flash via OpenCode

- PR #344 (branch `fix/rocm-torch-211-self-contained`, merged as `29e4775`): the linux-x64 ROCm variant now pins the self-contained `torch 2.11.0+rocm7.2` wheel from download.pytorch.org instead of AMD's lightweight `.lw` wheel, which cannot import without a system ROCm install (issue #342, found in Jay's first real ROCm install test). Lock regenerated in the same uv hash-pinned format: `triton-rocm 3.6.0` added (a hard Torch 2.11 dependency on Linux; it is the package that provides the `triton` module in the proven environment), the repo.radeon.com Triton wheel stays (the `RVC_TRITON_SHA256` lock assertion still holds), setuptools held at 81.0.0 (Torch 2.11 requires <82). All other variants remain on PyTorch 2.10.0; the CVE-2026-24747 fix is retained (2.11.0 is newer).
- Provenance: first real OpenCode pilot wave (the smoke test was PR #339). Diff written by DeepSeek V4.1 Flash via OpenCode on the MacBook (~4 min, $0.05 of Ollama Cloud pool value); Muse wrote the brief, audited every line, and independently recomputed the pin sizes (torch bytes match the wheel's Content-Length; packagesBytes matches under the file's own convention).
- Verification: gates on the branch — typecheck ×2 clean, lint 134 warnings / 0 errors, full tests 1,581 passed / 0 failed. PR CI run 50077545592: all 7 jobs green; the ubuntu leg passed on rerun after the documented rvc-helper timing-budget flake. Stronger than the unit tests: a fresh env installed from the new lock alone on Jay's Arch PC (`pip install --require-hashes`, exit 0) ran the helper self-test to the ready banner on the RX 9070 XT: `{"event":"ready","proto":1,"python":"3.12.16","torch":"2.11.0+rocm7.2","devices":["rocm:0","cpu"],"device":"rocm:0"}`.
- Not to undo: the diagnostics gap noted in #342 (the app self-test discards the helper's stderr) is deliberately NOT fixed here — it stays a separate follow-up. The ROCm download is now ~6.2 GB; that size is the price of a self-contained engine and is shown in the install card via the pin.

## 2026-12-17 — Muse — Base-model copy free-space check merged (PR #339) — code by DeepSeek Flash via OpenCode

- PR #339 (branch `fix/rvc-base-models-free-space`, merged as `54a63c4`; WIP claim `3d21cee` cleared in the same bookkeeping commit as this entry): `copyBaseModels` in `src/main/tts/rvc-runtime.ts` now refuses before copying when the engine volume is short on space — it sums the pinned bytes of the just-verified files and compares against `freeBytes(existingDir(this.dir()))`, mirroring the install path's `assertFreeSpace`; a `null` (unknown) free-space answer still proceeds. This closes the last unfixed sub-point of hardening-audit item **05-L4**.
- Provenance: the diff was produced by **DeepSeek V4.1 Flash via OpenCode** as the winning arm of the pilot Phase 6 smoke test (same brief run blind through Ember 1.1 / Flash / GLM 5.4; Flash fastest at 59s, no fix-up on smoke criteria). Muse reviewed it, re-verified, and ran the full flow at Jay's direction.
- Wording decision (Flash's flag, Jay approved): the refusal does **not** reuse `DISK_FULL` ("Nothing was installed.") — on this path the engine is installed and only the copy is refused. New exported constant `DISK_FULL_COPY` = "The disk is full. Nothing was copied." in `rvc-install-support.ts`; `DISK_FULL` and the install path are unchanged. The new test asserts the exact `DISK_FULL_COPY` result, that nothing was copied (no `base-models`, no `.partial`), and that a null free-space answer lets the copy succeed.
- Verification: local gates on the branch — typecheck ×2 clean, lint 134 warnings / 0 errors, full tests **1,573 passed / 8 skipped / 0 failed**. PR CI run 50004489687: all 7 jobs success, no flakes, no reruns.
- Stale-claim flag (per protocol, not silently deleting): the `claude/audit-rvc-runtime-lifecycle` row dated 2026-12-15 still sits in `WIP.md` although its PR #322 merged on 2026-12-16; several other 2026-12-15 audit rows look likewise stale after the merge wave. Left in place for Jay/Grok to clear.

## 2026-12-16 — Muse — v0.33.0 released; publish-job manifest bug found and fixed (PR #338)

- Release: bump commit `71a2a1b` (the 8 release files), tag `v0.33.0`. First release run 49993256517: gate, appimage, windows, and macos all passed — the DMG was built on runner **jays-macbook-air** — but **publish failed** at the hash check with `latest.yml could not be read.`
- Root cause: `scripts/prepare-release.mjs` `verifyManifest()` wrapped the manifest file read and `await import("js-yaml")` in a single try/catch. The publish job installs no dependencies by design (nothing a dependency ships may execute next to the publishing credential), and js-yaml is only a transitive dependency present after `npm ci`, so the import always failed in the publish job even though the manifest was present and valid. Proven by reproduction in a node_modules-free directory against the real artifacts of run 49993256517: pre-fix script fails with the exact publish error, fixed script passes and the written SHA256SUMS.txt verifies.
- Fix: PR #338 (branch `claude/fix-prepare-release-manifest`, merged as `4ab66a8`): prepare-release.mjs now parses the flat electron-builder manifest format by hand, read and parse failures report distinctly, and every previous check (version, file list, bare-filename urls, SHA-512, size, path) keeps its semantics. The publish job stays dependency-free — no install step added. Gates on the branch: typecheck x2 clean, lint 134 warnings / 0 errors, tests 1,572 passed / 8 skipped. PR CI: the windows check leg flaked once on the rvc-helper timing-budget test (documented family) and passed on rerun.
- Tag move: `v0.33.0` deleted at `71a2a1b` and recreated at `4ab66a8` (nothing had published under it). Second release run 49997167415: all five jobs succeeded, publish included; the macos job ran on `jays-macbook-air`. Release: https://github.com/jay-conquers/stream-cleric/releases/tag/v0.33.0 — assets: StreamCleric-0.33.0.AppImage, StreamCleric-0.33.0-win-x64.exe, StreamCleric-0.33.0-mac-arm64.dmg, latest.yml, latest-linux.yml, SHA256SUMS.txt (no latest-mac.yml, by design).
- README downloads commit `dad9478` points the download table at v0.33.0.
- Jay's waiver: the Arch PC voice-engine install test was waived for this release only, by Jay's explicit decision on 2026-12-16. That test is still owed before the next release.
- Not to undo: keep the publish job dependency-free; do not reintroduce a YAML library (or any dependency) into prepare-release.mjs's manifest path.

---

## 2026-12-16 — Muse — Mac runner Python 3.12 fix applied; macOS check leg green

- Follow-up from the PR #337 entry below, now closed: installed user-level CPython 3.12.16 (python-build-standalone 20261215) at `~/python3.12` on the MacBook; `~/actions-runner/.path` is now `/Users/jaredmooring/python3.12/bin:/usr/bin:/bin:/usr/sbin:/sbin`; runner service restarted and verified online.
- Verification: re-ran failed jobs of AppImage run 49989796240 on main — full run green; macOS check leg (job 154092847201) passed all 209 test files / 1,578 tests, including `tests/rvc-helper.test.ts` (23 tests), with no `str | None` TypeError in the log.
- Not to undo: keep the python3.12 bin dir first in the runner `.path`; the Mac’s system python3 (3.9) cannot run `helper/rvc`.

## 2026-12-16 — Muse — macOS CI + DMG builds moved to Jay's MacBook Air self-hosted runner (PR #337, merged)

- Runner: actions/runner v2.339.1 installed at `~/actions-runner` on Jay's MacBook Air (M1), registered as repo runner **jays-macbook-air**, labels [self-hosted, macOS, ARM64, macbook-ci], running as a launchd user service, verified online. Security: repo fork-PR contributor approval set to `all_external_contributors` via the REST API, so outside contributors' workflow runs need maintainer approval before they can execute on the Mac.
- PR #337 (branch `ci/macbook-self-hosted-macos`, merged as `688f20f`): appimage.yml's check matrix is now include-style (os name + runs-on per leg); the macOS leg and the macOS DMG jobs in appimage.yml **and** release.yml run on `[self-hosted, macOS, ARM64, macbook-ci]`. `matrix.os` values are unchanged, so job names and the lint/coverage conditions behave as before. Workflow-pinning tests updated (desktop-platform, release-workflow). Local gates: typecheck ×2 clean, lint 134 warnings / 0 errors, full tests 1,570 passed / 8 skipped.
- Proof: PR run 49987413201 and post-merge main run 49988451803 both executed the `macOS DMG` job on runner `jays-macbook-air` → success, artifact `StreamCleric-macOS-DMG` (~124 MB) uploaded both times.
- Known follow-up (do not re-diagnose): the macOS check leg currently fails one test — `tests/rvc-helper.test.ts` "does not wire the helper into speech or the page" — because the Mac's system `python3` is 3.9 and `helper/rvc` uses `str | None` (needs ≥3.10; the project targets Python 3.12). Fix: install a user-level Python 3.12 on the Mac, put its bin dir in `~/actions-runner/.path`, restart the runner service. Not yet applied — SSH to the Mac over the Tailscale proxy was unreachable for the second half of the evening (the runner itself stayed online and kept taking jobs). The widget-registry browser test also flaked once on the Mac (the documented CONTEXT.md flake, waived per standing rule).
- Not to undo: don't move macOS jobs back to `macos-latest`. If the Mac is offline (travel/unplugged), the macOS legs queue until it returns — that is by design.

## 2026-12-15 — Muse — Audit fixes: Hype Train record seeding, hype clear on retarget, per-scope mod topic gating (PR, not merged)

- Branch `claude/audit-notices-hype-scopes`, from main at `b976608`. Fixes hardening-audit findings 01-M1, 01-M4, 01-L5, 02-M2. Not merged. Jay merges.
- 01-M1: `hypeProgress()` now also parses `all_time_high_level` (present only when the payload carries it, so existing payload shapes are unchanged), and `noteHypeProgress()` seeds `previousHigh` from it while that is still unknown — a train joined mid-flight can now flag the all-time record and fire the record alert. A begin's high, once known, is not overwritten by progress.
- 01-M4: `NoticeSocket.retarget()` clears `hypeTrains`/`hypeCurrent` and emits when the channel actually changes, so the old channel's train no longer lingers on the dashboard.
- 01-L5: the hype emit dedup key now includes `allTimeHigh`, so a begin arriving after progress (changing only the high) is no longer swallowed as a duplicate.
- 02-M2 scope mapping: `channel.moderate` v2 keeps the all-eight moderator read scopes gate (Twitch rejects it otherwise, per scopes.ts); `channel.warning.send`/`acknowledge` need only `moderator:read:warnings` (new `WARNINGS_READ_SCOPE`); `channel.unban_request.create`/`resolve` need `moderator:read:unban_requests` or `moderator:manage:unban_requests` (new `UNBAN_REQUESTS_READ_SCOPE`) — the same pair the runtime-core Helix unban seed already accepts on its own, so no seed change was needed. A skipped topic logs an info line naming the feature and missing scope; the aggregate re-login toast is unchanged. Moderation data stays window-only; nothing is routed anywhere new.
- Tests: new unit test in `tests/event-alerts.test.ts` (mid-flight seeding, below-high no-record, begin high not overwritten) and five socket tests in `tests/eventsub-sockets.test.ts` (mid-flight record view, begin-after-progress dedup, retarget clears hype, unban-only gating, warnings-only gating).
- Not to undo: do not re-gate the warning or unban topics on the full moderator read set, and do not drop `allTimeHigh` from the hype dedup key.
## 2026-12-15 — Muse — Chat-settings baseline diff + NaN guard (audit 02-M3, 04-area note)

- Branch `claude/audit-chat-settings-baseline`, from main at `b976608`. Not merged. Jay merges. Opened for Grok's audit.
- `ChatSettingsPanel.buildPatch()` now diffs the draft against the edit **baseline** (what the user saw when they started editing), not the live Helix read-back — a field the user never touched is never patched back when another moderator's change arrives mid-edit (audit 02-M3). Fields the user did touch still patch their value. After the baseline diff, any field Twitch already reports at the draft's value is dropped, which preserves the pinned "dirty draft that already matches Twitch counts as saved" behavior: that draft's baseline patch is non-empty but prunes to empty, so the existing empty-patch branch marks it saved without sending.
- NaN guard (04-area small note): `save()` first runs a panel-level check of the two numeric boxes (slow wait, minimum follow time) while their mode is on; a blank, non-whole, or out-of-range value stops the save with a field-named message in the panel's existing error line, and `buildPatch()` only ever assigns parsed whole numbers — a NaN can never reach the patch.
- Tests: three new cases in `tests/unsaved-changes.test.ts` (mid-edit external change patches only the edited field; cleared slow-wait names the field and sends nothing; cleared follow-time same). All three fail on the pre-fix panel and pass with the fix; the pinned already-matches-Twitch test stays green.
- Overlap note: a sibling moderation PR also touches `ChatSettingsPanel.tsx` for refresh-error surfacing — different functions (`refresh()` vs `buildPatch()`/`save()`).
- Not to undo: do not diff chat-settings saves against the live read-back again; do not let a raw text field reach the patch unparsed.
## 2026-12-15 — Muse — Audit fixes 04-M5 + 03-L5: alert toggle isolation and per-platform gift grouping

- Branch `claude/audit-alerts-integrity`, from main at `b976608`. Not merged. Jay merges. Opened for Grok's audit.
- 04-M5 (Wave C): `EventAlertsView.patch` with persist (only the Enabled checkbox) now builds the write from the last saved array with just that toggle applied, and `save(..., keepDrafts)` no longer resets the drafts on that path. Deliberate choice: toggling an alert that is itself mid-edit toggles the saved definition's enabled flag only — its other edited fields, and every other alert's, stay unsaved, and the unsaved bar/dirty state survives. Full Save, the bar, and the leave guard still save the whole drafts array as before.
- 03-L5 (Wave E): `addAlertGift` in `src/shared/alerts.ts` now keys open holds by platform + user (`GiftHold.platform` added, set from the event). The same display name on two platforms inside the gift window yields two separate alerts with their own platform/event; the same user gifting twice on one platform still groups and sums exactly as before.
- Tests: `tests/unsaved-changes.test.ts` gains the toggle-isolation test (unsaved edits on another alert and on the toggled alert itself; persisted file differs from saved state only in the toggled flag; drafts and dirty state survive; Discard still recovers the saved values). `tests/event-alerts.test.ts` gains the gift-grouping test (Sam on Twitch + Sam on Rumble stay separate; a second Twitch gift from Sam groups to the summed count). Both new tests fail on pre-fix code (2 failed / 31 passed in those two files) and pass with the fix.
- Verification: `npm run typecheck` and `npm run typecheck:packages` clean, `npm run lint` 134 warnings / 0 errors, full `npm test` 1,459 passed / 8 skipped / 1 failed — the one failure is the pre-existing timing test "skips a long CPU retry when the line's budget is already spent" in `tests/rvc-helper.test.ts`, which fails identically on unmodified main at `b976608` in Muse's VM (verified by running that file on the baseline clone); it is unrelated to this change. A first full run also flaked two more timing tests that passed on the re-run.
- Not to undo: do not let an Enabled toggle persist draft fields again, and do not group gift holds by display name alone.
## 2026-12-16 — Muse — Audit Wave E: warning dedupe, scope toast latch, shield confirm reset (02-L1, L2, I1, I2)

- Branch `claude/audit-moderation-dedupe`, from main at `b976608` (#313). PR opened for Grok's audit. **Not merged. Jay merges.**
- **02-L1 + 02-L2 (one mechanism, solved together)** in `src/shared/moderation.ts`: the audit note's framing governs — L1 is the dedupe swallowing a genuinely distinct second warning, L2 is delayed/mismatched reports of one warning double-logging. New `warningAlreadyLogged(log, incoming)` (used by `pushMod` in `runtime-chat.ts`) adds the acknowledgement barrier: an ack entry for the same viewer between the two reports proves the first warning ended, so the second logs. `duplicateWarning` now normalises reasons (trim, whitespace-collapse, case-fold) before comparing, and picks its window by report source: 30 s for a desk-vs-EventSub pair (different clocks), 300 s (`WARN_DEDUPE_EVENTSUB_WINDOW_MS`) for an EventSub-vs-EventSub pair (same envelope clock, delivery can lag). Desk records are recognised by their `desk-` id prefix. In plain terms, per Grok's audit callout: two identical warnings for the same viewer arriving via EventSub within five minutes collapse into a single mod-log entry — that collapse is deliberate, not a lost warning. Deliberately unchanged: an empty reason still never matches — that shape is also the acknowledgement's, and folding acks would be worse; the audit's empty-reason warning.send scenario stays open on that trade-off.
- **02-I1** — the scope-problem toast is no longer latched to the first problem of the session. New `ScopeProblemLatch` (`src/shared/scope-problems.ts`): per problem text, keyed by a grant-state fingerprint (login + scopes), so each distinct problem shows once, repeats are swallowed, and a problem may show again after the scopes change; `runtime-core.ts` resets the latch on auth change (replaces the `scopeNoted` boolean).
- **02-I2** — `ShieldModePanel.tsx` (the audit's file; the shield confirm does not live in ChatSettingsPanel) now resets its armed "confirm off" state whenever the observed `shield.active` / `shield.lastActivatedAt` changes, using React's adjust-state-during-render pattern (an effect version tripped the `set-state-in-effect` lint warning).
- Tests: `tests/moderation.test.ts` (case/whitespace folding, source-pair windows, ack barrier, latch unit tests), `tests/desk-runtime.test.ts` (pushMod folds a recased repeat, logs a post-ack warning; each distinct scope problem toasts once), new `tests/shield-mode-panel.test.ts` (external flip disarms an armed confirm; unchanged state keeps it). Verified failing pre-fix by stashing the src changes: 6 of the new behavioural tests failed, including the shield disarm and the toast latch.
- Gates: `npm run typecheck` and `npm run typecheck:packages` clean; `npm run lint` 134 warnings / 0 errors (baseline, none added); full `npm test` 1,466 passed / 8 skipped / 1 failed — the one failure is `tests/rvc-helper.test.ts` "skips a long CPU retry when the line's budget is already spent", a timing test verified failing identically on unmodified main (stash check). A first full run under heavy VM load also flaked `bot-http-api`, `release-workflow`, and `desk-runtime` timeouts; all three passed in isolation and in the clean rerun.
- Not to undo: do not re-widen the dedupe to a single window for all source pairs, and do not let an empty reason match in `sameReason` (that is the acknowledgement shape).
## 2026-12-15 — Muse — Hardening audit moderation runtime fixes (02-M1, 02-M4, 02-L3–L6), PR opened, not merged

- Branch `claude/audit-moderation-runtime`, from main at `b976608`. Not merged. Jay merges. Grok audits.
- 02-M4: `refreshUnbanRequests`/`refreshChatSettings`/`refreshBlockedTerms` now log and throw on Helix failure, so the panels' existing error lines show instead of stale state passing as truth; the fire-and-forget `onSubscribed` path catches to avoid unhandled rejections.
- 02-M1: the unban seed is a merge (`mergeUnbanRequests` in `src/shared/unban-requests.ts`): Helix rows upsert by id, rows removed during the fetch are not resurrected, rows created during the fetch survive, and pre-fetch rows absent from Twitch's answer drop.
- 02-L3: Helix unban/blocked-term paging dedupes by id; new `listUnbanRequestsPaged`/`listBlockedTermsPaged` return a `truncated` flag when the 10-page cap stops the walk, and the runtime logs truncation. The array-returning methods keep their signatures.
- 02-L4: all three refreshers share a dirty-flag + trailing re-run loop; a refresh requested while one is in flight (e.g. the post-add/remove re-read) runs after it instead of being dropped.
- 02-L5: `updateChatSettings`/`setShieldMode` keep the write response view; a failed re-read falls back to it, and only when neither answers does the call fail with a "saved, but could not be read back" message distinct from "not saved".
- 02-L6: the runtime joins overlapping resolves/removes for the same id onto one in-flight Helix mutation; `BlockedTermsPanel.remove` now checks `busy` at entry.
- Grok review follow-up (2026-12-16): blocked-term add/remove now mirror the 02-L5 chat-settings/Shield pattern — the write result is kept (the POST's returned term, or the known local removal for a DELETE), a failed re-read is logged and falls back to it instead of failing an action Twitch already applied, and only an add with no write response to show throws "blocked, but could not be read back". Also noted in `mergeUnbanRequests` that the `createdAt >= fetchStartedAt` check compares Twitch's timestamp to the local clock and is only a secondary signal; the id-set check does the real work. Still not merged. Jay merges.
- Privacy: no moderation data (warnings, unban text, blocked terms) was routed to any overlay or new log surface; truncation logs carry no term/request content.
- Not to undo: do not make the refreshes swallow errors again, do not turn the unban seed back into a full replace, and do not drop the trailing-refresh loop.
## 2026-12-16 — Muse — Hardening audit 01-L1/L3/L4/I1/I2: dashboard editor drafts, poll announce restore, layout parsing, setup titles, shared settings save

- Branch `claude/audit-dashboard-renderer`, from main at `b976608` (#313). PR #334. Not merged. Jay merges.
- **01-L1 (StreamInfoCards):** the editor is no longer remounted by a `key` built from the saved title/game, and a seed guard (render-phase sync keyed on the saved values) means a dirty draft is never re-seeded by a stream-info refresh (poll, channel.update, another client). A clean editor still follows saved values; saving or cancelling closes the editor as before, which is what clears the draft.
- **01-L3 (QuickPollPanel):** a failed poll start now restores the announce setting when — and only when — that start is the one that turned announcements on. A start that found them already on never turns them off. While the poll screen has not loaded (`polls` null) the prior value is unknown, so announcements are still turned on (the panel copy promises the question is posted) but there is no known value to restore; that also fixes the adjacent edge where a null screen skipped the announce-on step entirely.
- **01-L4 (parseDashboardLayout):** on main the parser already sanitised per field and per value; what was wrong was its docstring, which claimed a broken value falls back to the whole default. The docstring now states the per-value contract deliberately, and new tests lock it: `{order: valid, hidden: 3}` keeps the order and hides nothing, the mirror case keeps a valid `hidden`, and one bad array entry drops only itself. The #257 resolver behaviour is untouched.
- **01-I1 (setup guide):** new `dashboardSetupTitles` in `src/shared/dashboard.ts` filters the guide's titles to enabled platforms; `DashboardView` feeds the guide through it, so a stale title on a disabled platform no longer completes the title step.
- **01-I2 (App.tsx):** the three settings savers (tabs, dashboard layout, send targets) shared a copy-pasted optimistic-save sequence, each with its own sequence ref — a slow save of one kind resolving after a faster save of another kind put its older full-settings snapshot back into renderer state. They now share one `saveSettingsSlice` helper and one sequence ref, so any newer save supersedes an in-flight one. Per-saver behaviour (optimistic apply, restore-on-failure where the saver had one, toast text) is preserved.
- Tests: new `tests/dashboard-editor-poll.test.ts` (6 tests: dirty draft survives a refresh, clean editor re-seeds, announce restored on failed start, never turned off when already on, announce-on when the screen has not loaded, left on after success) and 3 new cases in `tests/dashboard.test.ts` (setup titles, both per-value layout cases). Pre-fix check (new tests run against unmodified main sources): 4 failed / 51 passed — the L1, both L3 behaviour, and I1 tests fail without the fix; the L4 tests pass on main because that fix is the docstring contract, as noted above.
- Incident note: while this branch was mid-flight, a sibling worker's `git stash pop` in a shared-stash worktree copied stashed copies of four files into this worktree. The rescue copies preserved from that stash are byte-identical to the final worktree files, and every file was re-verified against the findings and the tests above, so nothing from the incident survives unverified.
- Not to undo: do not re-add a source-derived `key` to the stream-info editor; do not restore announce unconditionally in QuickPollPanel (it would turn off announcements the streamer had on); do not split the settings-save sequence back into per-saver counters.
## 2026-12-15 — Muse — Dashboard/OBS honesty fixes from the hardening audit (01-M2, 01-M3, 01-L2)

- Branch `claude/audit-dashboard-honesty`, from main at `b976608`. Not merged. Jay merges. Grok audits afterwards.
- 01-M2: `dashboardReadiness` — the "Event alerts" item is now `ok: enabledAlertCount > 0 && !alertsMuted`, so a dashboard mute no longer lets `readinessSummary` say "Everything is ready to go live" while mute suppresses playback. The existing muted-library test now expects the item not-ok; a new test covers muted-with-everything-else-passing.
- 01-M3: `LiveReadingsService` arms a 15 s watchdog (`OBS_HEALTH_STALE_MS`, three 5 s poll cycles) on every OBS health sample; if no fresh sample arrives it clears the health via `noteObsHealth(null)` and the new optional `onObsHealthStale` dep lets `RuntimeChat` re-emit `obs-health: null`. `ObsClient` also feeds a `StreamStateChanged` stop into the health read at once as an idle sample. No renderer change: clearing in main fixes every consumer.
- 01-L2: `ObsClient.pending` entries now carry a timestamp and are swept on each request once older than 30 s, so a socket that stays open while replies stop cannot grow the map all session (~720 poll entries/hour before). Normal-path behaviour is unchanged.
- Tests: dashboard muted-alerts readiness, live-readings watchdog (fake timers, re-arm on fresh sample, fires once), obs-websocket StreamStateChanged stop sample and pending-map bound (unanswering stub socket, 2 minutes of polls).
- Not to undo: do not let muted alerts pass readiness again; do not drop the health watchdog or the pending sweep without a measured replacement.
## 2026-12-15 — Muse — Rumble parser hardening PR opened (audit Wave E: 03-L1/L2/L3/L4/I1)

- Branch `claude/audit-rumble-parser`, from main at `b976608` (#313). **Not merged. Jay merges.** Opened for Grok's audit.
- 03-L1: `parseRumblePayload` now slices every parsed collection at parse time — follows, subs, gifts, chat and rants each capped at 200 (the API contract is a most-recent-50 window; 200 is a generous multiple). Slicing happens in `rows()` before row filtering/dedupe.
- 03-L2: gift `videoId` is built by a new `idText()` that stringifies finite numbers directly (`String(value)`); identifiers no longer route through the clamped `count()`, which returned 0 for any integer above 1e9 and collapsed distinct videos onto one gift dedupe key. A missing id now yields "" instead of "0".
- 03-L3: both URL validators reject userinfo and non-443 ports — `rumbleApiUrlError` (settings/save side, `api.ts`) and `rumbleRedirectTarget` (poller redirect hops, `poll.ts`). An explicit `:443` and the normal keyed URL still validate. The #276 redirect hardening is otherwise untouched.
- 03-L4: `rumbleLineId` is now a 64-bit id — two FNV-1a lanes (second lane seeded differently, key walked in reverse), rendered as 16 hex chars. The test pins a real brute-forced 32-bit collision pair and shows the widened id separates it.
- 03-I1: `RumblePayload.followerTotal/subscriberTotal/giftedSubTotal` are now `number | null` via `totalOrNull()` — a missing or garbled total is unknown (null), an explicit 0 stays 0. The poller snapshot already typed `followers: number | null`, and live-feed already keeps the previous total when the new one is null, so no renderer change was needed.
- Tests: 6 new tests in `tests/rumble-poll.test.ts` (one per finding, two for L3 covering both validators). Verified each fails on unmodified main (pre-fix check with the original sources restored from HEAD via file copies: exactly the 6 new tests failed, all 14 pre-existing passed) and passes with the fix (file: 20/20).
- Overlap note: this branch touches `poll.ts` only inside `rumbleRedirectTarget`; the sibling `claude/audit-rumble-poller` branch touches different functions of the same file.
- Not to undo: do not route identifiers through `count()` again; do not narrow the line id back to 32 bits; totals must stay nullable so a partial payload never reads as 0 followers.
## 2026-12-15 — Muse — Rumble poller hardening fixes (audit 03-M1–M4, 03-I2), PR not merged

- Branch `claude/audit-rumble-poller`, from main at `b976608` (#313). Not merged. Jay merges. Grok audits.
- 03-M1: every poll hop now has a deadline (`RUMBLE_FETCH_TIMEOUT_MS` = 15 s, injectable via the new `fetchTimeoutMs` dep) covering the request and the body read; `readCappedResponse` takes an optional AbortSignal and fails a stalled read when it fires. Callers that pass no signal (RemoteBot) are unchanged. A hung connection is now a failed poll on the normal error backoff instead of a stuck in-flight flag.
- 03-M2/03-I2: `pollOnce` captures the generation at start and drops a payload (or a failure) that lands after `stop()`/`restart()` bumped it — no snapshot, status, chat, or events from the old state. `stop()`/`restart()` also abort the in-flight fetch. A cycle that finds a poll in flight now retries after `RUMBLE_RETRY_MS` (1 s) instead of `RUMBLE_OFFLINE_POLL_MS` (60 s), so a restart's immediate cycle polls promptly once the old fetch settles.
- 03-M3: `start()` on a stopped→started transition resets `seeded` and marks the seed silent: the next poll re-marks the whole window (events and chat/rant lines) without firing. The launch seed is unchanged — its chat still shows. SeenSets are kept; the seed re-marks them.
- 03-M4: `publishRumble` in `runtime-core.ts` (that region only) now emits `pushLive({ type: "rumble-poll", ok: false, now })` when the poller reports `error`, mirroring Kick's `kick-poll ok: false`, so the live feed's stale-drop can clear Rumble's live state during an outage.
- Tests: `tests/rumble-poll.test.ts` gains six — fetch-never-settles timeout + recovery, body-never-finishes timeout + recovery, payload-after-stop dropped, restart drop + prompt retry (fake timers), disable→accumulate→re-enable fires nothing then resumes, and the runtime emitting `rumble-poll ok:false` on error only. All six fail on pre-fix main; the 14 pre-existing tests in the file pass both ways.
- Not to undo: do not remove the generation check in `pollOnce` or the silent re-seed in `start()`; do not give `readCappedResponse` a default deadline — its RemoteBot caller deliberately has none.
## 2026-12-15 — Muse — Audit speech-lifecycle fixes: Piper pool idle stop + TTS shutdown (PR #330)

- Branch `claude/audit-speech-lifecycle`, from main at `b976608` (#313). Hardening audit findings 04-M2, 04-L1, 04-L2, 05-L7, 05-L10, 05-I2. **Not merged. Jay merges.** Grok audits first.
- 04-M2: `PiperPool` now arms a real unref'd idle timer (re-armed on use and on synthesis settle) that sweeps idle voices after `PIPER_IDLE_MS` with no further pool calls; `close()` sets a closed flag, clears the timer, and later `speak`/`warm` calls do not reopen voices. New `BuiltinSpeech.close()` closes the pool, wired into `ChatOverlayEngine.stop()` in `src/main/stages/chat.ts` next to `characterHelper.close()` (the audit's "TtsService" is `BuiltinSpeech` on current main; the pool lives there, not in a tts-service file).
- 04-L1: a timed-out/dead synthesis now removes its temp wav in the pool, and output filenames use a pool-wide counter instead of a per-slot sequence, so two slots in the same millisecond no longer share one output file.
- 04-L2: slots track a busy count (offered syntheses, queued ones included); `sweep()` and cap eviction skip busy slots. If every slot is busy the pool temporarily exceeds the cap rather than killing a live synthesis.
- 05-L7: the prepare-ahead map is in `BuiltinSpeech` (`builtin.ts`), not `character-voices.ts`. `reject()` now deletes the line's entry, and `kick()` prunes entries whose ids are no longer live in the queue (new `BuiltinQueue.liveIds()`), which covers panel removes and queue expiry.
- 05-L10: the Hear-it preview cache is also in `builtin.ts`; `previewKey` now includes `settings.characterDevice`, so switching the device choice re-renders instead of replaying the old device's wav.
- 05-I2: the duplicated raw offer shape is now one named type, `RawSpeechOffer`, exported from `builtin-queue.ts` and used by both `offerRaw` and `BuiltinSpeech.speakDirect`. Type-only; no runtime change.
- Tests: 4 new in `tests/piper-pool.test.ts` (idle timer fires with no further calls + re-arm, busy slot survives sweep/eviction, timeout wav cleanup + unique output names, no reopen after close) and 5 new in `tests/tts-speak.test.ts` (device-change preview re-render, prepare-map drop on reject and on expiry, `BuiltinSpeech.close()` empties the pool, chat stop-path wiring). All 9 fail on unmodified main (verified against the unmodified source: 9 failed / 25 passed in those two files); all pass with the fix.
- Not to undo: do not remove the idle timer or the busy check to "simplify" the pool — the lazy sweep alone was the bug. Do not key the Hear-it cache without the device again.
## 2026-12-15 — Muse — Hardening audit Wave E: Ask hygiene (04-L3–L7, 04-small-1)

- Branch `claude/audit-ask-hygiene`, from main at `b976608` (#313). **Not merged. Jay merges.** Grok audits.
- 04-L3: new `normalizeExternalAnswer` in `src/shared/ask-ai.ts` is the one answer-intake normalisation (word limit + public-text scrub + 2 000-char cap); `readChatCompletion` now uses it, and `AskService` runs MCP (`ask_reply`) and webhook answers through it before `succeed`, so no source can get an over-limit answer spoken, posted, logged, or persisted into `ask-memory.json`. Persona briefs still never reach webhook/MCP answerers (untouched).
- 04-L4: `priceUsage` prices reasoning tokens once — providers count them inside `completion_tokens`, so the completion price now applies to the non-reasoning remainder and the reasoning price to the reasoning tokens; a reasoning count above the completion count (reported separately) prices in full in the reasoning bucket. The Ask page's reasoning price field now says this in its hint. Jay's "reasoning priced at 0" profile workaround is no longer needed for correct totals.
- 04-L5: `buildSystemMessage` takes independent `variableRolls` (one per persona variable) and `jokeRoll`; `AskService` draws a fresh random for each. The single `roll` remains only as the fallback for direct callers and for the walk-back style derivation.
- 04-L6: `normalizeProfile` clamps `memoryExchanges`/`memoryFacts`/`memoryChars` to the named caps `ASK_MEMORY_EXCHANGES` (10) / `ASK_MEMORY_FACTS` (5) / `ASK_MEMORY_CHARS` (800) instead of 30/20/2 000.
- 04-L7: `classifyProviderResult` refunds the asker's per-user cooldown on 401 auth; the missing-key outcome in `AskService.finish` refunds too. Delivered answers still keep the cooldown (#285 rule intact, pinned by test); user-caused skips are untouched. The global cooldown is unchanged.
- Grok review follow-up (2026-12-16): **behavior change — refusals no longer refund the viewer's cooldown.** `classifyProviderResult` now returns `refundUser: false` for a refusal: a refusal means the model would not answer that question, and refunding let a troll spam refused questions back-to-back, each one a paid provider call. Refunds remain for 401 auth and missing-key failures (not the viewer's fault). Tests updated in `tests/ask-ai.test.ts` and `tests/ask-service.test.ts` to pin that a refusal keeps the cooldown.
- Grok review follow-up (2026-12-16): `priceUsage` pricing fallback — when no reasoning rate is set and the provider reports reasoning tokens, they now price at the completion (answer) rate instead of making the whole cost `null`/unknown (which broke the spend estimate and `stopAtWarn`). Reasoning tokens are a subset of completion tokens, so that is the rate they would have had anyway; with no answer rate either, the cost still comes back unknown. The Ask page's reasoning-rate hint now says blank charges at the answer rate.
- Grok review follow-up (2026-12-16): Ask page memory caps checked — AskView has no inputs for `memoryExchanges`/`memoryFacts`/`memoryChars` at all (no `max` attributes to align; the fields exist only in the shared model and `AskService`), so no renderer change was needed for the 10 / 5 / 800 caps.
- 04-small-1: AskView's delete-character now routes through the page's leave guard when the sheet is dirty: Save saves the sheet first, then the delete runs on the saved profile; Discard runs it on the last saved profile, so unrelated unsaved edits are dropped rather than silently persisted; Cancel keeps the character. Clean sheets delete as before.
- Tests: new/updated in `tests/ask-ai.test.ts`, `tests/ask-service.test.ts`, `tests/ask-seam.test.ts`, `tests/ask-page.test.ts`. Verified failing on unmodified source (11 targeted tests red with only `src/` stashed) and green with the fix.
- Overlap note: `ask-service.ts`/`ask-ai.ts` are also touched by sibling audit PRs in other regions (fallback delivery, freshness) — expect textual conflicts there, not semantic ones.
- Not to undo: do not re-add reasoning tokens on top of the completion bucket in `priceUsage`; do not let an external answer reach `succeed` unnormalised; do not share one roll between persona variables and the joke.
## 2026-12-15 — Muse — Audit Wave D: Ask freshness enforced at speech dequeue (04-M1) + convertCharacter uses the shared engine-ready predicate (05-I1)

- Branch `claude/audit-ask-freshness`, from main at `b976608` (#313). Not merged. Jay merges. Grok audits.
- 04-M1: Ask answer clips now carry `expiresAt` (question time + `ASK_SPEAK_FRESH_MS`) from `AskService.pump()` through `speakAsk`/`speakDirect` into the speech queue; the last clip carries `onExpired`. `BuiltinSpeech` re-checks the deadline when a line is dequeued — before synthesis, after preparation (so a prepared-ahead #308 line that expired while waiting never plays), and after the presentation-lock wait behind an alert. An expired line is dropped via the queue's new `expireCurrent()` and handed back to the Ask service, whose `expireAnswer` (the pump stale branch, now shared) posts the existing chat fallback and keeps/refunds the asker's cooldown by the delivered rule. Non-ask lines carry no deadline and never expire this way.
- 05-I1: `convertCharacter` in `stages/chat.ts` now calls the shared `characterEngineReady` like the warm paths and the Speech page; the hand-rolled installed/baseModels subset is gone. Error notes unchanged (base-models note when the marker is present and models are missing, setup hint otherwise).
- Grok review follow-up (2026-12-16): `expireAnswer` is now async and awaits `postFallback`, driving the cooldown refund from the observed delivery (`const delivered = await Promise.resolve(this.postFallback(...))` — `Promise.resolve` flattens either the current synchronous boolean or the coming `Promise<boolean>`, and keeps the await-thenable lint quiet on the synchronous shape) instead of testing the return synchronously — once the sibling delivered-rule fix makes `postFallback` return `Promise<boolean>` the await is load-bearing (a promise is always truthy, so the old sync test would never have refunded). `afterGate` now accepts `() => void | Promise<void>` so the `onExpired` callback's async expiry is chained onto the gate tail (its rejection is consumed by the tail chain and the call site's `.catch(() => undefined)`, following this file's fire-and-forget pattern), and `pump`/`succeed` await the pump the same way.
- Partly spoken answers — DELIBERATE, not a bug: if an intro or an early clip was already spoken and only a later clip goes stale, expiry posts the WHOLE answer as text, not just the unspoken remainder. An answer that cannot be spoken fresh is delivered whole in chat, matching the Jay-approved #285 fallback contract. Do not "fix" this to post only when nothing was spoken.
- Scope callout for 05-I1 (called out explicitly at Grok's review, as the PR text originally omitted it): this PR also folds `convertCharacter` onto the shared `characterEngineReady(runtime)` predicate — that 05-I1 change rides in this PR alongside 04-M1, it is not a separate PR.
- Not to undo: do not move the freshness check back to handoff only; do not re-spell the engine-ready rule outside `characterEngineReady`.
## 2026-12-15 — Muse — Audit 04-M3 + 04-M4: Ask fallback delivery observed, late close answers re-armed (PR, not merged)

- Branch `claude/audit-ask-delivery`, based on main at `b976608` (#313). Fixes two Medium findings from the 2026-12-15 hardening audit, area 04. **Not merged. Jay merges.** Grok audits.
- 04-M3: `AskService.postFallback` now awaits `deps.chat.post` and returns true only when the post resolves. The speech-full branch of `succeed()` (now async, still run through the gate tail) refunds the asker's cooldown via `refundAskUser` when the fallback post rejects, and `pump()`'s stale branch does the same. The #285 rule is unchanged for posts that actually land: cooldown kept on a resolved fallback post, refunded when there is no text to post. `succeed`/`pump` becoming async does not change pump's busy/ordering: pump still runs inside the gate tail or via `pumpSoon`, and speech completion still re-enters through `pumpSoon`.
- 04-M4: design chosen is re-arm on the main side. New `createCloseAsker` in `src/main/close-prompt.ts` keeps one persistent answer listener per window (wired in `src/main/index.ts` `confirmWindowClose`, cached per target window). When an ask times out (90 s), the asker stays armed: a late desk "close" answer — the renderer dialog was still open, and its save already ran — fires `onLateClose`, which latches the close prompt allowed (`ClosePrompt.allow()`, new) and closes the window for real. A late "stay" disarms; non-desk answers are ignored and do not disarm; answers inside the window behave exactly as before. `askToClose` is unchanged and still used by its existing tests. The already-fixed sub-case (second request while a navigation dialog is open, answered stay immediately in `useUnsavedLeave`) is untouched.
- Coordination: `postFallback` is async — it returns `Promise<boolean>`. PR #324 depends on that: it will rebase onto this PR and make its `expireAnswer` await the now-async `postFallback`. Do not change `postFallback` back to a synchronous boolean.
- Grok review follow-up (2026-12-16): the close asker now has `dispose()` — `confirmWindowClose` disposes the old window's asker when the target window changes and when the window is closed, so a stale timed-out listener cannot fire `onLateClose` for the new window. The detached Ask completion path (`complete()`, fired unawaited from `begin`) now catches failures from the async finish/`pump()` path instead of leaking unhandled rejections; `pumpSoon`'s tail handler is documented as that path's catch. Timeout audit of the fallback post path: none of the four reachable `chat.post` transports had a timeout, so each gained `AbortSignal.timeout(15_000)` — `RemoteBot.request` (`src/main/bot-remote.ts`), bot `HelixBot.requestJson` (`packages/bot/src/twitch.ts`, Twitch), `YoutubeApi.request` (`src/shared/platform/youtube-api.ts`), and `KickApi.request` (`src/shared/kick/api.ts`).
- Tests: `tests/ask-service.test.ts` gains speech-full fallback post rejects ⇒ refund, post resolves ⇒ cooldown kept, and stale-branch post rejects ⇒ refund (both reject tests verified failing on pre-fix code; the resolves-kept test pins #285). `tests/close-prompt.test.ts` gains late close reported once, late stay disarms / non-desk does not, in-window answers unchanged, and a window-level test that a late close actually closes the window through the latch. The Grok follow-up adds close-asker dispose tests (unregisters on dispose, settles a pending ask, a replacement asker hears the answer instead of the disposed one) and an ask-service test that a speech failure inside the async pump is survived, not leaked as an unhandled rejection.
- Not to undo: do not decide an Ask fallback cooldown from the plan again — the post result is the decision. Do not remove the close asker's persistent listener; a per-ask listener is what orphaned the dialog.
## 2026-12-15 — Muse — Audit 05-M2/L3/L6: one per-line deadline, inspection-slow lines count, temp-wav cleanup (PR, not merged)

- Branch `claude/audit-rvc-deadline`, from main at `b976608` (#313). Fixes hardening-audit findings 05-M2, 05-L3, 05-L6. **Not merged. Jay merges.** Grok audits first.
- 05-M2: `RvcHelper.perform` now stamps one wall-clock deadline per request. Helper startup (the ready-wait in `acquire`), the request read, and the single retry all draw from it; a retry that would start after the deadline is skipped with code `slow` instead of earning a fresh full budget, and an expired startup does not trigger the start-failure backoff. The `budgetMs` sent to the helper on each convert attempt is the time remaining after startup, so the Python CPU-retry skip check works against the real remainder. Warm-up (`warm()`) passes no deadline and keeps the full start wait. The service already derived each attempt's timeout from its line deadline; it now actually bounds the helper call.
- 05-L3: in `CharacterVoiceService.convert`, a line whose inspection returns `slow` (inspection burned the line budget, or a slow failure came back from the shared inspection) now calls `helper.missedBudget()` before returning, so two such lines trip the same two-miss pause as slow conversions. Deliberately NOT changed: the helper's per-kind tallies — inspection misses inside `RvcHelper` still never trip the breaker on their own (the #301/#308 "do not share the breaker tally" rule stands); this is the line-level tally the audit's L3 fix direction names (`missedBudget()` on the line-level slow returns in `inspectionForLine`'s caller).
- 05-L6: the temp-wav `writeFile` in `CharacterVoiceService.convert` moved inside the `try` whose `finally` removes both temp files and clears the `activeWavs` keep-set entries, so a failed write no longer leaks the keep-set entries (and the partial file) forever.
- Tests (`tests/rvc-helper.test.ts`): delayed-ready helper is charged to the budget and aborts at the deadline; a retry's payload `budgetMs` reflects only the remainder and a fully-spent budget spawns no retry; two inspection-slow lines trip the breaker and the third line falls back without another inspection; a failing temp-wav write leaves no sweep keep-set entry behind (a stale file with the exact name is swept afterwards) and the error still propagates. The pre-existing "skips a long CPU retry" test now warms the helper with an inspect first and uses a 900 ms tight budget — it pins the Python-side skip against `budgetMs`, and cold-start timing is covered by the new delayed-ready test instead.
- Verification: typecheck ×2 clean, lint 134 warnings / 0 errors. Full-suite and rvc-helper numbers are in the PR body (this VM was under extreme sibling load during the runs; the rvc-helper timing flakes were cross-checked against stashed baseline).
- Overlap: `rvc-helper.ts` is also touched by the H1 audit PR (helper root option rename) and `character-voice-service.ts` by the speech-lifecycle PR — expect textual conflicts at merge time.
- Not to undo: do not give a retry a fresh full budget, do not let startup waits run on their own clock when a line budget is in force, and do not move the temp-wav write back outside the cleanup `try`.

- Grok review follow-up (applied before merge): a line whose budget expires during helper startup no longer kills the start. The session is owned by a `Starting` record whose ready-wait runs the full `startMs`; the expired line reports `slow`, and the finished start serves the next line. A detached start that fails records the failure, and the next acquire surfaces it with the backoff running from the failure. The merge over #335 was done by hand: the helper now carries both the per-line deadline and the close generation (`closeGen`), and close() also discards a still-starting session.

---

## 2026-12-15 — Muse — Audit 05-L8: RVC helper close() drains its queue (PR, not merged)

- Branch `claude/audit-rvc-close-drain`, based on main at `b976608`. Fixes hardening-audit finding 05-L8: `RvcHelper.close()` only dropped the current session, so a request or warm-up already queued behind the in-flight one ran afterwards, called `acquire()`, and respawned the helper close() had just stopped (the `stopCharacterEngineIfIdle` settings-save scenario; mitigated at app stop only by the parent-pid watchdog).
- Fix: `close()` bumps a generation counter. Every `inspect`/`convert`/`warm` captures the generation when it is queued; a queued perform whose generation is stale fails fast with the class's existing did-not-start outcome (`internal`, "The voice engine did not start.") — no new code or error type. The retry path in `round()` and `acquire()` check the same generation, so an in-flight request whose session close() killed settles with that outcome instead of retrying into a respawn, and earns no backoff. A request made *after* close() captures the new generation and behaves exactly as before (starts the helper again) — pinned by test.
- Tests: `tests/rvc-helper.test.ts` gains two tests (queue drain on close with a held first conversion, incl. the post-close convert pin; and a warm-up queued before close not respawning). Both fail on unmodified main (the queued work respawns and succeeds) and pass with the fix.
- Overlap note: `rvc-helper.ts` is also touched by open PRs #314 (H1 option rename) and #328 (deadline work); this PR is based on main like theirs, so textual overlap at merge time is expected.
- Not merged. Opened for Grok's audit; Jay merges.
- Not to undo: do not let work queued before a close() spawn the helper afterwards, and do not make a post-close explicit request fail — the next line after a settings save still needs the engine.
## 2026-12-15 — Muse — Audit fixes 05-M5/L1/L2/L11/I4: failure-safe voice re-import, honest inspection freshness

- Branch `claude/audit-voice-registry`, from main at `b976608` (#313). Not merged. Jay merges. Grok audits.
- **05-M5:** `unpackZip` now unpacks a replacement zip in full into a dot-named sibling staging folder (`.<stem>.unpacking`) and swaps only on success: the previous unpack's recorded files move aside into `.<stem>.unpack-backup`, the staged files move in, the backup is dropped; a swap failure restores the backup. A mid-unpack failure (or the process dying mid-unpack) leaves the previous working voice byte-identical and the staging folder is cleaned up. Foreign files in the voice folder are never touched. `removeUnpacked` is gone — the swap replaces it.
- **05-L1:** the cache row now records `indexMtimeMs` alongside `indexBytes`; `storedInspection` and the `collectDir` row-preservation check compare it, so a same-size index swap invalidates the stored inspection. Rows written before this change read `indexMtimeMs` as 0 and are re-inspected once.
- **05-L2:** the stability gate's `Sight` now keys on size + mtime; a same-size rewrite restarts the stability window.
- **05-L11:** `importFiles` flags a destination already claimed earlier in the same batch as a conflict (first copy is kept and copied, later duplicates go through the existing Replace/Keep flow instead of silently overwriting). The conflict result also carries `added`, the number of non-conflicting files copied.
- **05-I4:** `CharacterImportConflict` carries `added`; the Replace/Keep dialog in `src/main/ipc/character-voice.ts` now says the other picked file(s) were already added when `added > 0`.
- Tests: six new in `tests/character-voices.test.ts` (failed re-unpack leaves the old voice byte-identical with no staging leftovers, same-size index swap nulls `storedInspection`, same-size rewrite re-waits the stability gate, intra-batch duplicate conflicts with the first copy kept, conflict result reports `added`, dialog detail wording). All six verified failing on unmodified main sources.
- Not to undo: do not key inspection validity on the index's size alone again; do not delete a previous unpack before its replacement is fully written.
## 2026-12-15 — Muse — Audit fixes 05-M3/M4/L4/L5/L9: RVC runtime install/remove/repair lifecycle

- Branch `claude/audit-rvc-runtime-lifecycle`, from main at `b976608` (#313). Not merged. Jay merges. Opened for Grok's audit.
- 05-M3: `RvcRuntime.remove()` now sweeps the live tree, staging, `rvc.old`, `rvc-base.hold`, and any timestamped `rvc.old-*`/`rvc-base.hold-*` siblings (with the voices-overlap guard extended to all targets), so a removed engine cannot be resurrected. New injectable `onBeforeMutate` option is awaited before install/repair/remove mutate the tree; `chat.ts` wires it to `characterHelper.close()`.
- 05-M4 recovery design: the staging marker is written with the held base models' real state (`pinned`/`folder` + fingerprints) *before* the swap, and a stranded `rvc-base.hold` is claimed by the next install/repair — re-hash-verified, copied into the new tree, and consumed; a hold that merely duplicates a healthy installed tree (or fails its pins) is deleted. Startup also drops a duplicate hold.
- 05-L4: the free-space pre-check is sized from the *selected* variant's plan with an installed-size factor (1.5× CPU, 2.5× GPU variants), not from download bytes alone.
- 05-L5: `downloadExact` takes the pinned byte count and aborts (new `size` failure code, same retry path in `downloadPin`) as soon as received bytes exceed it; no complete or partial file is left behind.
- 05-L9: `view()` is a pure read. Interrupted-install recovery (`recoverReplacedInstall`) runs once at `RvcRuntime` construction and at the start of install/remove.
- Verification: `tests/rvc-runtime.test.ts` 22 passed, including 5 new tests and the rewritten rvc.old recovery test; all 6 new/updated tests fail on unmodified main (verified by stashing the source changes). Full gates in the PR body.
- Not to undo: do not move recovery back into `view()`; do not let remove leave `rvc.old`/`rvc-base.hold` behind; do not download or link base models (unchanged — the hold recovery only reuses files already on disk).
## 2026-12-15 — Muse — Audit Wave D: safe-load OOM passthrough, storage ceiling, walked-bytes load (PR, not merged)

- Branch `claude/audit-python-safeload`, from main at `b976608` (#313). Fixes hardening-audit findings 05-M1, 06-M2, 06-L3, all in `helper/rvc/rvc_safe_load.py`. Not merged. Jay merges. Grok audits.
- 05-M1: `load_weights` no longer wraps every torch load failure in `UnsafeModel`. An OOM — recognised the way `engine._oom` recognises it (type name `OutOfMemoryError`/`CudaOutOfMemoryError`, "out of memory" message text) plus the builtin `MemoryError` — is re-raised untouched, so the engine's #311 CPU fallback fires instead of the user being told a merely large model is unsafe. Other load failures still wrap as `UnsafeModel`. The walker and `weights_only=True` are untouched.
- 06-M2: `_zip_pickle` now sums the declared uncompressed sizes of all non-`data.pkl` entries (the tensor storages) and refuses the archive above `MAX_STORAGE_BYTES` = `MAX_PICKLE_BYTES` (500 MB). Justification: the checkpoint file itself is already refused above 500 MB and torch writes storages uncompressed, so no accepted checkpoint can legitimately declare more; a larger declared total is a crafted archive. Refusal is `UnsafeModel`, not OOM.
- 06-L3: `load_weights` reads the file once and loads from `io.BytesIO` of the exact bytes the opcode walker walked, closing the walk/load TOCTOU. `map_location="cpu"` and `weights_only=True` are unchanged. `checkpoint_pickle(path)` keeps its signature for `rvc_helper.py`.
- Tests: `helper/rvc/tests/test_safe_load.py` gains three tests, each verified to fail on the pre-fix code — OOM passthrough (typed, RuntimeError-wrapped, and `MemoryError` forms surface as OOM; a corrupt-archive `RuntimeError` still wraps as `UnsafeModel`), storage ceiling (a checkpoint whose storage entry declares over the ceiling via a patched central directory is refused at inspection; a normal one under the ceiling loads exactly as before), and walked-bytes load (the file is swapped on disk between the walk and the load via the walk seam; the fake torch receives the walked bytes, not the swapped file). Tests fake torch through `sys.modules`; no torch is installed on the test VM.
- Not to undo: do not re-wrap OOM as `UnsafeModel` in the safe-load path, do not drop the storage-size sum, and do not go back to loading by path after walking a copy.
## 2026-12-15 — Muse — Voice engines bumped to PyTorch 2.10.0 (CVE-2026-24747)

- Branch `claude/audit-torch-2-10`, stacked on `claude/audit-drop-directml` (the DirectML removal). Not merged. Jay merges. Opened for Grok's audit.
- Every shipped character-voice engine variant now pins PyTorch 2.10.0: CPU/CUDA 12.8 from download.pytorch.org, AMD at 2.10.0+rocm7.2.4 with Triton 3.6.0+rocm7.2.4 from `repo.radeon.com/rocm/manylinux/rocm-rel-7.2.4/`. This remediates CVE-2026-24747 (GHSA-63cw-57p8-fm3p, CVSS 8.8), a `torch.load(weights_only=True)` bypass affecting every PyTorch release up to 2.9.1; the previous pins (2.7.1 CPU/CUDA/Mac, 2.9.1 ROCm) were all in range.
- All six locks in `helper/rvc/locks/` were regenerated with uv 0.13.16 (`pip compile --generate-hashes --only-binary :all:`, CPython 3.12, per-variant platform/index), with non-torch packages constrained to their previous versions. Only the torch family changed: on Linux cu128 the NVIDIA libraries moved to the versions PyTorch 2.10.0 requires, Triton went 3.3.1 → 3.6.0, and `cuda-bindings`, `cuda-pathfinder`, and `nvidia-nvshmem-cu12` are new torch dependencies. The ROCm torch and Triton wheel hashes were computed from the downloaded files themselves.
- `src/shared/rvc-release.ts` pins (sha256, bytes, labels, package totals) were updated from the regenerated locks and the wheel files' index sizes. The macOS/Windows "Other pinned packages" totals also correct the `soundfile` wheel size to the platform wheel (the previous totals used the Linux manylinux wheel's size for that one package).
- The CUDA compute-capability floor (7.5) is unchanged: it was established for the 2.7.1 build, and the 2.10.0 cu128 build arch list was not verified from a citable source in this pass.
- No real engine install was run in this environment (CI does not install the locks either). The vendored helper's torch API surface is unchanged by the bump to the best of static knowledge. Jay's real-install test pass on his hardware is still owed.
- Not to undo: do not pin a shipped voice-engine variant below PyTorch 2.10.0 while CVE-2026-24747 is unpatched in that range.

## 2026-12-15 — Muse — DirectML voice engine removed (audit H2, Jay's decision)

- Branch `claude/audit-drop-directml`, from main at `b976608` (#313). Not merged. Jay merges. Opened for Grok's audit.
- Jay's decision on 2026-12-15 supersedes the earlier "the `directml` device-union cleanup stays later" notes below: the experimental DirectML variant is dropped entirely, not just cleaned up. Reason (audit finding H2): its lock pinned PyTorch 2.4.1 (forced by torch-directml 0.2.5.dev240914), inside the CVE-2025-32434 range (fixed in PyTorch 2.6.0), and no torch-directml build exists for a patched PyTorch, so the safe-load design's second gate was untrustworthy on that variant.
- Removed: `helper/rvc/locks/lock-win-x64-directml.txt`; the `directml` variant and device from `src/shared/rvc-release.ts` (`RvcVariantId`, `RvcDeviceFamily`, choice list, resolve/load-hint paths); `directml` from `CharacterDevice` and `normalizeCharacterDevice` in `src/shared/character-voice.ts`; the helper's DirectML branches in `helper/rvc/engine.py` (`_directml_device`, `_pick`/`_resolve_device` handling); the installer/runtime special cases in `rvc-runtime.ts`, `rvc-install-support.ts` (`deviceNote`), and `rvc-installed.ts` (an installed.json marker naming the removed variant no longer reads as installed, so the engine can be set up again on a supported variant); and the Speech page device-picker value in `TtsView.tsx`. The vendored upstream slice under `helper/rvc/vendor/` is untouched — its generic `privateuseone` checks are inert now that no device can produce one.
- Saved settings degrade gracefully: a `tts.json` with `characterDevice: "directml"` loads (and re-saves) as `auto`, covered by a new test in `tests/character-voices.test.ts`. The cpu/cuda/rocm/mps device architecture is unchanged in shape, so a future Windows GPU backend can slot in.
- Docs: the decision is recorded as decision 8 in `docs/design/character-voices.md`; `docs/character-voices-release.md`, `helper/rvc/THIRD_PARTY_NOTICES.md`, and the Unreleased CHANGELOG entry were made accurate.
- Not to undo: do not re-add a DirectML (or any torch < 2.6) voice-engine variant while no patched torch-directml exists. A follow-up torch pin-bump PR will touch `rvc-release.ts` and the remaining locks — expect overlap there, not in the removed lock.
## 2026-12-15 — Muse — Audit H1: helper runtime root pointed at the parent of the engine dir (PR, not merged)

- Branch `claude/audit-h1-helper-root`, based on main at `b976608` (#313). Not merged. Jay merges.
- The bug: `chat.ts` built the production `RvcHelper` with the user-data `tts` folder as its runtime root, but the installer writes `installed.json` and `python/` under `tts/rvc` (`RvcRuntime.dir()`). `readInstalledRvc` found no marker at the parent, so every conversion spawned system `python3` with no base-model args, failed, and silently fell back to the plain voice while the Speech panel said Ready.
- The fix: the helper option is renamed `runtimeRoot` → `engineRoot`, documented as the engine directory itself (the folder directly containing `installed.json` and `python/`, i.e. `rvcRuntimeRoot()`), and production passes `path.join(electronUserDataDir(), "tts", "rvc")`. The old doc ("Runtime directory. Empty uses the app data folder") is what let the mismatch land, so the contract is now spelled out at the option.
- Tests: the existing installed-python test in `tests/rvc-runtime.test.ts` only renamed its option (it already passed the engine dir itself — the opposite of production, which is why it missed the bug). A new wiring test in the same file lays a fake engine out the way the installer does (`<userData>/tts/rvc/{installed.json, python/, base-models/}`), constructs the helper with production's exact path expression, and asserts the spawn uses the installed python and base-model paths; it also pins the `chat.ts` call site to that expression. Verified failing on the pre-fix wiring: the spawn fell back to `python3`.
- Not to undo: do not pass the `tts` parent folder as the helper's engine root again; `RvcRuntime`'s `root` option is the parent by design (it appends `rvc` itself) — the helper's `engineRoot` is not.

## 2026-12-15 — Muse — Helper robustness fixes from the hardening audit (06-M1, L1, L2, L6, L7, I1-notes)

- Branch `claude/audit-helper-robustness`, from main at `b976608` (#313). Not merged. Jay merges. Grok audits.
- `rvc_index.py`: a deserialized index is bound-checked before anything materialises it — dimension ≤ 1024, ntotal ≤ 1,000,000, and ntotal × dimension ≤ 2^28 elements (≤ 1 GiB of fp32 from `reconstruct_n`). Over the ceiling raises `OSError("index bounds")`, which the existing callers already treat as "index not usable".
- `rvc_helper.py`: the stdin loop caps a line at 1 MiB (mirrors `RVC_MAX_LINE_BYTES` on the TS side). An over-long line is drained to its newline, answered with the fixed generic failure, and the next line is served normally.
- `engine.py`: `_clamp` resolves NaN/±inf to the parameter default (indexRate 0.5, protect 0.33 — the same defaults the TS normalisers use); the voice LRU identity uses `st_mtime_ns` from one `os.stat` (was whole-second mtime); `_oom` also matches ROCm/MPS phrasings and allocation-failure wording, anchored so generic errors still do not match; a failed HuBERT load is cached per process (keyed by the resolved base-model folder) and re-raised fast on later lines, cleared by `unload()` and by the CPU fallback.
- Tests: six new checks in `helper/rvc/tests/test_protocol.py` (index bounds with a stubbed faiss — the real lib is not importable in Muse's VM, faked at the same `sys.modules` seam; over-long line resync; `_clamp` non-finite; LRU mtime_ns; `_oom` phrasings; HuBERT negative cache). Each verified failing on unmodified main and passing with the fix.
- Not touched, on purpose: `rvc_safe_load.py` (sibling PR), the vendored tree, and 06-L4 (accepted/documented by the coordinator, no code change).

## 2026-12-16 — Grok — #311 merged, character-voice hardening claim cleared

- Jay merged #311 as `7ee0184` ("Harden character voices and keep base models manual"). The WIP row for `cursor/character-voices-hardening-d66b` comes off in this change.
- Base models stay a folder the user already has. The app does not download or link them. Issue #2506 was still unanswered on 2026-12-16.
- Not to undo: do not download or link the base models while that issue is unanswered. Do not search, browse, or download character-voice models. Do not unpickle a `.pth` in Node. Do not auto-select the Windows GPU engine. Do not key the Hear it cache by voice id alone. Do not sweep a temp wav a live conversion has registered. The `directml` device-union cleanup stays later.

## 2026-12-16 — Grok — Main merged into character-voice hardening; review notes finished

- Still `cursor/character-voices-hardening-d66b`, PR #311. Merged `origin/main` at `5988d22` (#312). Not merged into main. Jay merges.
- `SpeechOffer` is the queue offer type. `BuiltinOfferInput` is gone. `offerRaw` and `speakDirect` use a `Pick` of `SpeechOffer`. `present()` keeps the `oom` log once per voice and engine device, and uses `"noted"` when a successful line has a note and no code.
- Hear it file identity and the in-flight wav sweep from #312 stay. A Windows GPU install that cannot start finishes on CPU with the existing note. An inspection out of memory reports `oom`. A conversion whose remaining budget cannot cover a second attempt switches to CPU and does not retry inside that request. A new helper process, including after the idle stop, picks the graphics card again.
- New files in an import are copied before the confirm. Keep leaves the colliding names. Replace replaces only those. A zip whose folder is already there without an unpack marker says so instead of doing nothing.
- The download size in the changelog, README, setup line, `docs/tts.md`, and the release checklist is about 400 MB for CPU and up to about 4 GB for a graphics-card engine. Those pages do not name a place to get the base model files. Stream Cleric does not provide or link them.
- The `directml` device-union cleanup stays later. It is the same pattern as CUDA and ROCm, in TypeScript and in the helper.
- Collab-only PRs #305, #307, #309, and #310 are folded in here. Their handoff entries are in this log and their WIP rows are gone. This branch supersedes those four pull requests.
- Not to undo: do not download or link the base models while issue #2506 is unanswered. Do not key the Hear it cache by voice id alone. Do not sweep a temp wav a live conversion has registered. Do not auto-select the Windows GPU engine.

## 2026-12-16 — Grok — Review notes on character-voice hardening

- Still `cursor/character-voices-hardening-d66b`, PR #311. Muse's review passed. Four notes are in this change.
- A Windows GPU install that cannot start the plugin finishes on CPU. The ready note says the Windows GPU was not available. An inspection that runs out of memory reports `oom`, the same code as a conversion.
- Keep the existing file copies the names that do not collide and leaves the ones that do. Replace still replaces the whole pick. The out-of-memory log is once per voice id, so a later different voice is logged.
- The size line now says a CPU install is a few hundred megabytes and an NVIDIA or AMD install can be about 1 GB or more. `docs/tts.md` names the upstream Hugging Face repo for the base model files and says the app does not fetch them.
- Left as they were: the per-line deadline still covers the CPU retry, so a slow retry can hold the helper until that deadline. `offerRaw` and `speakDirect` keep their own input shapes. `SpeechOffer` stays the queue offer type for #312 to reuse. Zip unpack is unchanged. The device names stay one union in each language, the same way CUDA and ROCm already are.
- Verification: `npm run typecheck` clean, `npm test` 1,461 passed.
- Not merged. Jay merges.

## 2026-12-16 — Grok — Character voices PR 7: hardening, manual base models, experimental Windows GPU

- Branch `cursor/character-voices-hardening-d66b`, from main at `513418d` (#308). Not merged. Jay merges. The leftover WIP row for `cursor/character-voice-latency-69df` is off because #308 is on main and that branch is gone. This row is the hardening work.
- Re-checked RVC WebUI issue #2506 on 2026-12-16. It is still open. The comments (2026-10-29 and 2026-12-11) ask the license question again. No maintainer has answered. The app no longer downloads the HuBERT or RMVPE weights. **I already have them** checks the pinned checksums and copies the folder. Repair does not fetch replacements.
- A graphics-card out-of-memory error retries once on CPU and then stays on CPU. Loading a voice or HuBERT no longer turns that error into a bad-model failure. The panel note is unchanged. The app log records `oom` once for that speech run, not on every later line. `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` is set when the helper starts, for CUDA and for ROCm.
- Windows GPU (experimental) is a manual engine choice on 64-bit Windows. Auto does not pick it. The lock is PyTorch 2.4.1 plus torch-directml 0.2.5.dev240914, because that plugin does not install on the 2.7.1 pin. Pitch still uses `rmvpe.pt`. The ONNX pitch branch stays off. Apple MLX is not shipped. The notes are in `docs/design/character-voices.md` under "PR 7 evaluations" and in `docs/character-voices-release.md`.
- `rvc-runtime.ts` is split into `rvc-archive.ts` and `rvc-install-support.ts`. The install steps are the same, except the base-model download is gone. A same-named import asks before it replaces the file. `SpeechOffer` is the one input type for `offer()`.
- Verification: `npm run typecheck` and `npm run typecheck:packages` clean, `npm run lint` within the 136 warning cap, `npm test` 1,461 passed. CI does not download Python, PyTorch, or a voice model.
- Not to undo: do not download the base models while #2506 is unanswered. Do not search, browse, or download character-voice models. Do not unpickle a `.pth` in Node. Do not auto-select the Windows GPU engine. Do not turn the ONNX pitch branch on. Do not ship MLX on this evidence.
- Jay still needs a real install, Hear it, and a spoken Ask answer on the Arch PC (CPU and the RX 9070 XT), a Windows machine (CPU, and NVIDIA if one is there), and the MacBook Air (CPU and Apple GPU), with a model he trained and kept outside the repo. The experimental Windows GPU row has not been tried on a graphics card. This does not prove speed or that a real file converts.

## 2026-12-16 — Muse — Character-voice fixes from the #308 review

- Branch `claude/character-voice-308-fixes`, based on main at `513418d` (#308). Fixes the findings from Muse's post-merge review of #308. Merged as `5988d22` (#312). The shared offer type is `SpeechOffer` on the hardening branch; the behavior is the same.
- The Hear it cache key now carries the voice file's identity (model size and mtime, index size and mtime — the same identity `storedInspection` checks). `CharacterVoices.fileIdentity()` stats the located files; the bridge gains `voiceIdentity?`, wired in `chat.ts` to `CharacterVoiceService.fileIdentity()`. Replacing a `.pth` under the same name now misses the preview cache instead of replaying the old voice's conversion until restart. Live lines were never cached and are unchanged.
- Sweeps can no longer take a wav a conversion is using. `CharacterVoiceService` registers each conversion's temp basenames in `activeWavs` before writing the input and unregisters in the `finally`; `sweepLeftoverRvcWavs` takes an optional keep set, passed at all three sweep sites. Before this, a slow helper start plus a long conversion could age an in-flight input past the 60 s sweep threshold while a concurrent warm-up or convert sweep ran.
- Two review cleanups: the `offer()` input type is one shared `BuiltinOfferInput` exported from `builtin-queue.ts` (it was spelled out in both files, and #303/#306/#308 each edited both copies); and `present()`'s log code for an applied line whose outcome carries a note but no code is now `"noted"` instead of `"oom"` (a real OOM still arrives as the helper's own `"oom"` code, and the CPU fallback still maps to `"oom"` in `toCharacterOutcome` — those are untouched).
- Verification: `npm run typecheck` and `npm run typecheck:packages` clean, `npm run lint` 134 warnings / 0 errors, `npm test` 1,452 passed / 8 skipped — including two new tests: a replaced voice file re-converts its Hear it preview (`tests/tts-speak.test.ts`), and a sweep during a blocked conversion takes a stale leftover but not the live input (`tests/rvc-helper.test.ts`). Environment note: on a machine whose temp dir is a small tmpfs (Muse's VM has a 512 MB `/tmp`), the nine `tests/rvc-runtime.test.ts` install tests fail the free-space pre-check (needs ~1.14 GB); they pass with `TMPDIR` on a roomier filesystem, and the full-suite number above is from such a run. Pre-existing, unrelated to this change.
- Not to undo: do not key the preview cache by voice id alone again; do not sweep a temp wav that a live conversion has registered.
- Deliberately left for later, from the same review: the thread-cap rule living in three places (TypeScript plus two Python files — the Python copies are the standalone-helper fallback, so consolidation wants a design call), and prepared lines still synthesizing while the breaker is paused (the synthesis is the plain-voice fallback, so the only saving would be skipping a convert call that already short-circuits).

## 2026-12-16 — Grok — #308 merged, character-voice latency claim cleared

- Jay merged #308 as `513418d` ("Prepare the next character-voice line while the current one plays"). The squash includes the macOS temp-path fix: a missing output wav is judged from the real path of the temp directory, so `/var` → `/private/var` does not refuse the conversion.
- The WIP row for `cursor/character-voice-latency-69df` comes off in this change.
- Not to undo: do not hold the presentation lock during synthesis or conversion. Do not share the breaker tally between inspections and conversions. Do not cache a live line. Do not search, browse, or download character-voice models. Do not unpickle a `.pth` in Node.
- Jay still needs a real run on the Arch PC (CPU and the RX 9070 XT), a Windows machine, and the MacBook Air, with a model he trained and kept outside the repo. The merge does not prove real-time factor, frame impact, or that a real file converts.

## 2026-12-16 — Grok — #304 merged, unsaved-changes bar

- Jay merged #304. Main is `52fcc05` ("Show unsaved changes before they are thrown away"). The WIP row for `cursor/unsaved-changes-bar-50b4` comes off in this change.
- The bar is on Ask (including character voice and pitch), Alerts, and Bot → Chat settings. Speech was left alone while #303 was open; #303 is on main and still saves with Save voice. Overlay, Dashboard, and the main Settings form still write on their own.
- Not to undo: do not drop the window-close prompt in front of the quit drain, do not treat object key order as a change, and do not let a second leave request replace the open dialog.

## 2026-12-16 — Grok — #306 merged, Ask character voices

- Jay merged #306 as `144109b` ("Add Ask character voices, pitch, and Hear it"). The WIP row for `cursor/ask-character-voices-6d13` comes off in this change.
- Not to undo: do not bump `ASK_FILE_VERSION` for the new persona fields. Do not stop the helper on an empty Speech voice while an Ask character still names one. Do not clear a conversion-failure note on a plain line. Do not search, browse, or download character-voice models. Caching a voice inspection at question-accept time stays PR 6.

## 2026-12-16 — Grok — Character voices PR 6: latency and the queue

- Branch `cursor/character-voice-latency-69df`. Based on main at `144109b` (#306), then merged main at `52fcc05` (#304). The PR 5 WIP row is off because that PR is on main. The #304 WIP row is off because that PR is on main. This row is the latency work. The latency change does not edit the Speech or Ask renderers. #304's unsaved bar came in with that merge.
- The base wav is synthesized, and converted when the line has a character voice, before the presentation lock. The lock is only playback. A slow conversion does not hold an alert. While a line plays, the next queued line is synthesized and converted. One line ahead. A converted wav is still what the overlay and the local device play.
- Inspect and convert share one deadline: max(10 s, 2 × the audio length), capped at 30 s. Phase 0 has not measured a replacement, so those numbers stay. An inspection cached before the line does not spend that deadline. Ask caches it when the question is accepted. Speech caches it when a character line is queued. A cold line no longer gets the budget twice, and it no longer waits on that work while holding the lock.
- Two conversion budget misses pause character voices for 2 minutes. The panel says the voice is paused and the plain voice is used. A slow inspection still does not count toward that pause.
- Hear it keeps the last 8 results, keyed by the spoken text, the base voice, the voice id, the pitch, and the index rate. Live lines are not cached.
- The helper lowers its priority before importing torch, on every device, and caps threads at one third of the cores. `OMP_NUM_THREADS` overrides the cap. Temp wavs named `stream-cleric-rvc-*` are swept when the service starts, when an inspection is warmed, and before each conversion.
- A missing output wav is checked from the real path of the temp directory. On macOS that directory is reached through a symlink (`/var` → `/private/var`). Without that, every conversion was refused as bad audio before the helper ran. A symlink at the file itself is still refused.
- Verification after merging #304: `npm run typecheck` and `npm run typecheck:packages` clean, `npm run lint` 134 warnings (under the 136 cap), `npm test` 1,458 passed. CI uses the fake helper. It does not download Python, PyTorch, or a voice model. The macOS widget-registry browser timeout is the standing waiver.
- Not merged. Jay merges.
- Not to undo: do not search, browse, or download character-voice models. Do not unpickle a `.pth` in Node. Do not share the breaker tally between inspections and conversions. Do not hold the presentation lock during synthesis or conversion. Do not cache a live line.
- Jay still needs a real run on the Arch PC (CPU and the RX 9070 XT), a Windows machine, and the MacBook Air, with a model he trained and kept outside the repo. This does not prove real-time factor, that the priority keeps frames, GPU memory, or that a real file converts. Phase 0 speed numbers are still TODO.

## 2026-12-16 — Grok — #304 includes main through Ask character voices

- Merged `origin/main` at `144109b` (#306, which includes #303) into `cursor/unsaved-changes-bar-50b4`. A normal merge commit. Not force-pushed. #304 is still not merged. Jay merges.
- Conflicts were the handoff, the WIP board, and the Ask page import. `characterVoice` and `characterPitch` stay on the persona inside the sheet draft. The unsaved bar compares that whole draft, so changing the character voice or the pitch shows the bar, Hear it still does not save, and Save writes both fields. The #306 WIP row is off because that PR is on main. This branch's row stays until #304 merges.
- Verification: `npm run typecheck` and `npm run typecheck:packages` clean, `npm run lint` 134 warnings (under the 136 cap), `npm test` 1,450 passed.
- Not to undo: do not stop the helper on an empty Speech voice while an Ask character still names one. Do not bump `ASK_FILE_VERSION` for the character-voice fields. Do not drop the unsaved bar from those two fields.

---

## 2026-12-15 — Grok — #303 merged, Speech page character voice

- Jay merged #303 on Dec 15 as `81e4607` ("Add the Speech page character voice, pitch, and Hear it"). The WIP row for `cursor/speech-character-voice-7b0c` comes off in this change.
- Next is PR 5: Ask characters can have their own voice. Speech set to None must not stop a helper an Ask character is still using.
- Not to undo: do not search, browse, or download character-voice models. Do not unpickle a `.pth` in Node. Do not play a failed conversion instead of the base wav.

## 2026-12-15 — Grok — Unsaved-changes review notes

- On `cursor/unsaved-changes-bar-50b4`, after the pass-with-notes review of #304. Not merged.
- A second leave request no longer replaces the dialog that is already open. The new request is answered as stay immediately, so a window close cannot sit unanswered for the 90 second wait. The buttons still mean the first request.
- Chat settings: a draft that already matches the latest Twitch read-back is saved, instead of "Nothing changed yet." A click with no edit still says that.
- A thrown close prompt still allows the quit. That is written next to both fail-open paths. `saveOrThrow` is the one adapter for the bar and the leave dialog. Ctrl/Cmd+S checks the leave dialog through the hook, not the test id.
- The window-close path stays in this change. It was asked for together with the bar.
- Verification: `npm test` 1,436 passed. Typecheck was clean on the changed files. The two pre-existing EventAlerts `void` warnings are unchanged.
- Not to undo: do not let a second leave request drop the first one's answer.

---

## 2026-12-15 — Grok — Unsaved changes bar on Ask, alerts, and chat settings

- Branch `cursor/unsaved-changes-bar-50b4`. Not merged. Jay merges.
- A draft is dirty when it differs from the last saved value. The compare walks the value and ignores object key order. Array order still counts.
- While a page is dirty, a bar sticks to the top of that page. It says "Unsaved changes", with an accent Save button and a secondary Discard button. Save writes and shows "Saved" briefly, then the bar hides. Discard puts the fields back. A failed save stays in the bar. Ctrl+S or Command+S saves while the bar is showing.
- Leaving the page, switching an Events or Bot tab, or closing the window asks "Save changes before leaving?" with Save, Discard, and Cancel. The window `close` event and the existing quit drain share one prompt, and the drain does not start until the answer is yes. A lost reply stays open instead of dropping the draft. Settings still flush on the real close, the same as before.
- The bar is on Ask, Alerts, and Bot → Chat settings. Ask still has Done, which saves and closes the character. Each alert still has its row Save button. Chat settings still has "Save chat settings".
- Not converted, and why: Speech (`TtsView.tsx`) is open on PR #303, which edits the Save voice draft, so this change does not touch that file. Overlay look autosaves and writes the preset before a switch. Dashboard and the main Settings form write as you leave a field, and Settings still flushes on close. Kick, OBS, the bot link, Rumble, and the Google client keep the Save button beside those fields. Actions, channel points, sound timers, and stream info are their own editors.
- Verification: `npm run typecheck` and `npm run typecheck:packages` clean, `npm run lint` 134 warnings (under the 136 cap), `npm test` 1,433 passed.
- Not to undo: do not drop the window-close prompt in front of the quit drain, and do not treat object key order as a change.

## 2026-12-16 — Grok — Ask character-voice review notes

- Still `cursor/ask-character-voices-6d13`, PR #306. Muse's review passed. Four notes are in this change. The inspection warm-up stays PR 6.
- The Ask sheet shows the same last character-voice note as the Speech page, and refreshes that panel while the sheet is open. A plain line no longer clears a previous failure note. The note stays until the next character-voice attempt.
- Hear it sends the character's speaker and the profile speaker separately. `askBaseSpeaker()` is the same function the answer uses. An empty result still falls through to the Speech page speaker in `clipSettings()`.
- Warming a voice inspection when a question is accepted stays PR 6. The accept path still only starts the helper process.
- `"-"` is only `ASK_CHARACTER_PLAIN`. The raw voice and pitch pair is `AskCharacterSetting`. The helper warms only when `characterEngineReady` is true, the same check the dropdown uses.
- Left as they were: caching an inspection at question-accept time (PR 6), a profile note that mentions any missing character voice, and canned lines warming from the queue instead of from accept.
- Verification: `npm run typecheck` and `npm run typecheck:packages` clean, `npm run lint` 135 warnings (under the 136 cap), `npm test` 1,429 passed.

## 2026-12-15 — Grok — Character voices PR 5: Ask characters

- Branch `cursor/ask-character-voices-6d13`. Based on main at `81e4607` (#303). The PR 4 WIP row is off because #303 is on main. This row is the Ask character voice work.
- #304 (`cursor/unsaved-changes-bar-50b4`) is still open and does not merge cleanly onto main. It edits the Ask sheet's save bar. This change does not touch that bar. `characterVoice` and `characterPitch` sit on the persona inside the sheet draft, so the current fingerprint and #304's whole-draft compare both treat them as unsaved.
- No `ASK_FILE_VERSION` bump. An old ask.json (version 1, no voice fields) loads with `""` and `null`, which follow the Speech page. `"-"` forces the plain voice. A name is that voice id. A null pitch follows Speech. A number is that character's pitch, clamped to −12..12. An older app that re-saves ask.json still drops the new fields.
- The values go through `ResolvedAskPersona`, `AskSpeechPlan`, `AskClip`, `SpokenLine.ask`, and `clipSettings()`. The character sheet, under Voice, has the dropdown, the pitch slider, and Hear it. Hear it uses the unsaved dropdown and slider, and the character's own speaker and voice file when those are set. It does not save. The rights note and the resource line are the Speech page's. Until the engine is ready the dropdown and the slider are disabled and the line says "Set up character voices to use this." External speech hides the section.
- A missing file falls back to the plain voice. `voiceNoteFor()` says "That character voice file is not in your voices folder. The plain voice is used." The Speech panel keeps the converter's shorter reason.
- Accepting a question for a character that will use a voice starts the helper before the provider request, so the answer's conversion is warm in the common case. Two different voices share that helper. A second model does not open a second process. The helper stops when the Speech voice is cleared only if no Ask character names a voice of its own. An empty Ask voice follows Speech and does not keep the helper running by itself.
- Left for later, as Muse noted on #303: the cold-line double budget is PR 6, and a confirm before a same-name import overwrites a file stays later.
- Verification: `npm run typecheck` and `npm run typecheck:packages` clean, `npm run lint` 135 warnings (under the 136 cap), `npm test` 1,429 passed. CI uses the fake helper. It does not download Python, PyTorch, or a voice model.
- Not merged. Jay merges.
- Not to undo: do not bump `ASK_FILE_VERSION` for these fields. Do not stop the helper on an empty Speech voice while an Ask character still names one. Do not search, browse, or download character-voice models. Do not unpickle a `.pth` in Node.
- Jay still needs a real Hear it and a spoken Ask answer on the Arch PC (CPU and the RX 9070 XT), a Windows machine, and the MacBook Air, with a model he trained and kept outside the repo. This does not prove speed or that a real file converts.

## 2026-12-15 — Grok — Character voices PR 4: Speech page picker, pitch, Hear it

- Branch `cursor/speech-character-voice-7b0c`. Rebased onto main at `b31f751` (#302). The WIP row is this branch. #302 had already cleared the installer row.
- More voice now has the character-voice dropdown (None is the plain voice), a pitch slider from −12 to +12, Hear it, Add character voice, Open voices folder, and Rescan. The heading stays "Character voices (experimental)". Hear it calls `preview` with the dropdown and slider values and does not write `tts.json`. Save voice does. Until the engine is installed and the base models are ready, the dropdown and pitch are disabled and the line says "Set up character voices to use this." Hear it is not shown then. External speech still hides the section.
- `BuiltinSpeech.speak()` synthesizes the base wav, then `convertVoice` when the line has a character voice. The converted wav is what `holdWav` and `playLocal` get, so the overlay and the local device play the same audio. Any error, throw, or timeout from section 8 keeps the base wav and sets the panel note. A path in that note is replaced with "The voice engine failed." The log line is the code and the voice id. A GPU retry that lands on CPU keeps the converted wav and notes "Switched to CPU for this line."
- A queued line with a character voice warms the helper, including espeak and the system voice. The helper is not started when the engine is not ready, and scanning still does not spawn it. Clearing the Speech character voice stops the helper. Ask has no character voice yet, so that stop is only right until PR 5. PR 5 must not stop the helper on an empty Speech voice if an Ask character still has one.
- The resource line is the same one from PR 3, once, next to the dropdown when the engine is installed, and inside the setup disclosure before that. No dialog. The rights note is the sentence from the design doc. Import is still the file picker for `.pth`, `.index`, and zip. There is no search and no character-voice download.
- Copy log is not a button. Repair is already on the status card. The last-eight Hear it cache is not in this PR.
- Checkpoints still load only through `rvc_safe_load.py` (`weights_only=True` after the allow-list). Node does not unpickle.
- Verification: `npm run typecheck` and `npm run typecheck:packages` clean, `npm run lint` 135 warnings (under the 136 cap), `npm test` 1,424 passed. CI does not download Python, PyTorch, or a voice model. The bridge and the fake helper are the seams.
- Not merged. Jay merges.
- Not to undo: do not search, browse, or download character-voice models. Do not unpickle a `.pth` in Node. Do not play a failed conversion instead of the base wav. Do not drop the rights note or the resource line.
- Jay still needs a real Hear it and a spoken line on the Arch PC (CPU and the RX 9070 XT), a Windows machine, and the MacBook Air, with a model he trained and kept outside the repo. This PR does not prove speed, GPU memory, or that a real file converts.

## 2026-12-15 — Grok — #300 merged, character-voice runtime installer

- Jay merged #300 on Dec 15 as `17b22d8` ("Add the character-voice runtime installer and status card"). That squash includes Muse's review fixes and #301 (`c5cdd5e`: cached inspection, non-destructive unpack, bounded helper protocol). The WIP row for `cursor/rvc-runtime-installer-d2c1` comes off in this change.
- Next is PR 4: the Speech page voice picker, pitch, Hear it, and import.
- Not to undo: do not search, browse, or download character-voice models. Re-check the base-model license (RVC WebUI issue #2506) before the first public release. Do not drop #301's protocol caps or the non-destructive unpack.

## 2026-12-15 — Grok — #301 merged, character-voice review fixes

- Jay merged #301. Main is `c5cdd5e` ("Fix character-voice review findings: cached inspection, non-destructive unpack, bounded helper protocol"). The WIP row for `claude/character-voice-review-fixes` comes off in this change.
- Not to undo: do not let a rescan delete files the unpacker did not record, do not share the breaker tally between inspections and conversions, and do not raise the protocol caps without a measured reason.

## 2026-12-15 — Grok — #298 merged, helper claim cleared

- Jay merged #298. Main is `fff3e4b` ("Add the character-voice helper and protocol"). The WIP row for `cursor/rvc-helper-protocol-c961` comes off in this change.
- Not to undo: do not unpickle a `.pth` in Node, do not call `torch.load` without `weights_only=True`, and do not bundle the runtime.

## 2026-12-15 — Grok — #296 merged, character-voice folder claim cleared

- Jay merged #296. Main is `59fa4af` ("Add the inert character-voice folder and registry").
- Not to undo: do not unpickle a `.pth` in Node, and do not add in-app search or download of character voice models.

## 2026-12-15 — Grok — #292 merged, Ask character list

- Jay merged #292. Main is `fd08045` ("Rebuild Ask around a character list"). The WIP row for `cursor/ask-character-sheet-b653` was already off the board.
- Not to undo: do not put the one-word `askjeeves` command back, and do not drop `defaultPersonaId` from the file.

## 2026-12-15 — Grok — Character-voice runtime installer and status card

- PR 3 of the character-voice plan. Python, hash-pinned packages, and the two generic base models install only after a click. The Speech page's More voice section shows what will be downloaded, where it comes from, and the measured size, then progress, Cancel, Repair, and Remove. Remove deletes `tts/rvc` only.
- Pins, measured 2026-12-15: CPython 3.12.16 from python-build-standalone `20261211` (`install_only_stripped`). CPU and NVIDIA are PyTorch 2.7.1; NVIDIA stays on the cu128 index. AMD is PyTorch 2.9.1+rocm7.2 plus Triton 3.5.1 from `repo.radeon.com`, because AMD's ROCm 7.2 matrix lists the Radeon RX 9070 XT with PyTorch 2.9.1 and the pytorch.org rocm7.2 index does not publish that wheel. Lock files are `helper/rvc/locks/`. Base models are Hugging Face `lj1995/VoiceConversionWebUI` commit `e6d0c1a` (HuBERT config, preprocessor, weights, and `rmvpe.pt`).
- The helper manager launches that installed Python and points it at the installed base models. This branch includes #301 (`c5cdd5e`): the installed Python still goes through the bounded protocol (1 MiB line, 64 unread lines, queue cap 16, `protocol` and `busy`). `BuiltinSpeech.speak()` is still not converted. There is no character dropdown, pitch slider, or Hear it.
- GPU auto-select is narrower after review. NVIDIA comes from `nvidia-smi --query-gpu=compute_cap,name` and only counts compute capability 7.5 or newer (PyTorch 2.7.1 CUDA 12.8: 7.5, 8.0, 8.6, 9.0, 10.0, 12.0+PTX; Ada 8.9 is covered by the 8.x cubin). AMD comes from KFD `gfx_target_version`, and only a discrete GPU on gfx1201, gfx1200, gfx1100, gfx1101, or gfx1030 selects ROCm. gfx1102 is not on the ROCm 7.2 Radeon matrix. gfx1036 (9800X3D integrated graphics) and the other Ryzen iGPU targets stay on CPU. A manual GPU pick the detection does not support still downloads that engine, with one caution line first. The setup card and the ready card each show one muted resource line, not a dialog.
- CI does not download Python, PyTorch, or the base models. Fetch and process spawn are injectable. A checksum miss, a lost connection, or Cancel deletes the staging directory.
- Verification after merging #301 and the review fixes: `npm run typecheck`, `npm run typecheck:packages`, `npm run lint` (135 warnings, under the 136 cap), `npm test` 1,415 passed. The Linux CPython archive was unpacked locally and `python/bin/python3` is the expected symlink. No install was run on a GPU.
- Review follow-up, still on this branch. Windows tests build the installed-Python fixture with `rvcPythonRelative` and that platform's lock name, and compare symlink targets with separators normalized. A download checks 1.5× the listed size against free space on the engine's volume and stops first when it is short. Pip running out of space says the disk is full. `view()` puts a valid `rvc.old` back when `rvc` is missing, and deletes a leftover `rvc.old` once `rvc` is valid. Remove resolves symlinks before the voices-folder overlap check. The marker stores each base model's sha256, size, and mtime after a verified install. `view()` compares size and mtime only. A mismatch says the base models need repair, and Repair hashes them. The Speech page uses `formatByteCount`, and device strings go through `characterDeviceFamily`.
- Left as they were: Cancel during the synchronous tar extract and the final rename, the #2506 license line as a human checklist, and splitting `rvc-runtime.ts` until the later hardening.
- Merged at `17b22d8`. Jay merges.
- The row for `cursor/rvc-runtime-installer-d2c1` comes off because this is on main. #301's WIP row is off because that PR is on main.
- Not to undo: do not search, browse, or download character-voice models. The base-model license (RVC WebUI issue #2506) has to be re-checked before the first public release; if that fails, ship the manual folder only. Do not drop #301's protocol caps or the non-destructive unpack.
- Jay still needs to run a real install on the Arch PC (CPU and the RX 9070 XT ROCm path), a Windows machine (CPU and NVIDIA if one is available), and the MacBook Air (CPU and Apple GPU).

## 2026-12-15 — Muse — Character-voice review fixes: cached inspection, non-destructive unpack, bounded protocol (PR, not merged)

- Opened at Jay's request from Muse's post-merge review of #296/#298. Branch `claude/character-voice-review-fixes`. Merged at `c5cdd5e`. Jay merges.
- Cached inspection: `CharacterVoiceService.convert()` called `helper.inspect` before every convert, and `engine.inspect` safe-loads the whole checkpoint each time, so every spoken line paid a full model load before conversion started. `CharacterVoices.storedInspection(id)` now returns the inspection already stored on the cache row when the files on disk still match it (model size + mtime, index size — the same identity `collectDir` uses to carry an inspection forward). The helper inspects only on first use or after a file changes.
- Per-kind breaker misses: inspections and conversions shared one miss counter in `RvcHelper`, so two slow inspections tripped the two-miss circuit breaker and took the helper down for conversions. Misses are now counted per kind; only conversion misses trip the breaker.
- Non-destructive unpack: `scan()` used to `rmSync` the whole unpack folder when a zip changed, deleting anything the user had put in it. The unpack marker (`.stream-cleric-unpacked.json`) now lists the files the unpack wrote, and a re-unpack removes exactly those, prunes directories they leave empty, and nothing else. A marker with no file list (written before this change) removes nothing but the marker itself. The new archive is also fully validated before anything on disk is touched, so a refused replacement leaves the previous unpack in place, and a failed unpack removes only the files that attempt wrote. `docs/design/character-voices.md` §5.2 says this now.
- Bounded protocol: a reply line is capped at 1 MiB (`RVC_MAX_LINE_BYTES`); past it the session kills the process group and the pending request fails with the new Node-side code `protocol` — no retry, no miss counted. Buffered unread reply lines are capped at 64, an unfinished stderr line keeps only its last 8 KiB, and the request queue is capped at 16 (`RVC_QUEUE_MAX`): past it a request fails at once with the new code `busy` instead of queueing forever. Timeout, backoff, and breaker behaviour are otherwise unchanged.
- Left alone on purpose: the Python double opcode-walk on a genuine inspect (`rvc_helper._scan_file` pre-check, then `load_weights` walks the same pickle again). The pre-check is what maps a missing file to the `model` code, so removing it changes error semantics for a saving the cache already makes rare. Also untouched: the `protect: 0.33` literal duplication, folder-prefixed zip entries not listing, the 2.6 GB zip cap, and the Phase 0 performance TODOs.
- Tests: `tests/rvc-helper.test.ts` gains stored-inspection reuse (and a fresh inspection when an index is paired), inspection timeouts not tripping the breaker, an over-long reply line killing a real spawned helper with code `protocol`, and the queue cap rejecting with `busy`. `tests/character-voices.test.ts` gains a re-unpack that keeps a foreign file while removing a recorded one, and a legacy no-file-list marker deleting nothing.
- Verification: typecheck ×2 clean, lint 135 warnings / 0 errors, `npm test` 1,391 passed / 8 skipped.
- Not to undo: do not let a rescan delete files the unpacker did not record, do not share the breaker tally between inspections and conversions, and do not raise the protocol caps without a measured reason.

## 2026-12-15 — Grok — Character voices PR 2: helper process and protocol

- The PR 1 WIP row is off. #296 is on main at `59fa4af`. This row is `cursor/rvc-helper-protocol-c961`.
- The helper is `helper/rvc`. The vendored inference slice is RVC WebUI commit `81eed5e8f68b6bed1789f682fe78cdd324495afc` (MIT, Python 3.12, HuBERT via Transformers). Applio was not used: its official tree adds a Terms of Use and is a training app. Pitch is RMVPE only. fairseq, praat-parselmouth, pyworld, torchcrepe, and torchfcpe are not in the tree. `engine.py` is the adapter, so Phase 0 can swap the slice.
- Checkpoints go through `rvc_safe_load.py` only. It refuses a pickle global that is not on a fixed tensor list, then calls `torch.load(..., weights_only=True)`. There is no second load. Node does not unpickle. Pytest-style checks for a crafted pickle, a `STACK_GLOBAL` eval pickle, stdin EOF, and a dead parent pid run under `npm test` via `python3`. They do not import torch.
- `src/main/tts/rvc-helper.ts` is the manager: JSON lines, start on demand, 5-minute idle stop, restart once, then a 60-second backoff, and a two-miss circuit breaker for two minutes. `CharacterVoiceService.convert()` looks up the voice in the PR 1 registry and returns a wav or a code. `BuiltinSpeech.speak()` is not called. The Speech page is unchanged. A successful inspection stores sample rate, version, f0, and indexOk on the cache row and leaves the visible status at Needs setup.
- `electron-builder.yml` `extraResources` ships `helper/rvc` only. Tests and `requirements-dev.txt` are filtered out. Python, torch, and the base models are not in the installer.
- Deviations, also in `docs/design/character-voices.md`: fp32 on every device until Phase 0; the protocol device string `rocm:0` (PyTorch still uses `cuda:0` internally); Node code `slow` for a budget miss; a bad index is ignored and the line still converts. Measured speed, cold start, and memory stay TODO. Phase 0 has not run.
- Verification: `npm run typecheck` and `npm run typecheck:packages` clean, `npm run lint` within the 136 warning cap, `npm test` 1,393 passed.
- CI on the first push failed typecheck on every non-macOS job (`tests/rvc-helper.test.ts`: `idleSession?.closed` was `never` because the variable stayed `null` to the checker). The idle session is now the last entry in an array. Packaging was not the failure.
- Windows CI then failed `test_dead_parent_exits`. `OpenProcess` succeeding is not "still running" there, and `os.kill(pid, 0)` terminates. The helper now takes one process handle, checks `GetExitCodeProcess` for `STILL_ACTIVE`, and `WaitForSingleObject` on that handle calls `os._exit` even while stdin is blocked. The test kills the watched process after the ready line.
- Merged at `fff3e4b`. Jay merges.
- Not to undo: do not unpickle a `.pth` in Node, do not call `torch.load` without `weights_only=True`, do not add praat-parselmouth or fairseq to the helper, do not bundle the runtime, and do not wire this into `BuiltinSpeech.speak()` until PR 4.

## 2026-12-15 — Grok — Character voices PR 1: inert folder, registry, and settings

- Jay's Dec 15 decisions are the top of `docs/design/character-voices.md`. They override the plan: base models are a user-clicked download from the upstream Hugging Face repo (pinned checksums, source shown, plus an "I already have them" folder; re-check issue #2506 before the first public release, otherwise manual folder only); the runtime installs on first use and is never bundled; v1 hardware is CPU everywhere, NVIDIA CUDA on Windows and Linux, **AMD ROCm on Linux** (RX 9070 XT, RDNA4, 16 GB, Arch), and Apple CPU/MPS; DirectML and MLX wait for PR 7; a late or failed character voice speaks the plain voice and says so; the voices folder sits beside the sounds folder; CI uses synthetic fixtures only; the label is "Character voices (experimental)".
- Hard rule, also in that doc: no in-app search, browsing, or downloading of character voice models. The folder accepts `.pth`, an optional `.index`, and zip bundles. Import copies files in. A valid file shows up on its own.
- This change is the inert half. `defaultCharacterVoicesFolder()` is beside Sounds. `tts.json` gains `characterVoice`, `characterPitch`, `characterIndexRate`, `characterDevice` (`auto | cpu | cuda | rocm | mps`), and `characterVoicesDir`. An old file loads with those defaults and keeps every saved field. `src/main/tts/character-voices.ts` scans one folder level, pairs indexes (same stem, or the only leftover index in a subfolder), and ignores `.crdownload`, `.part`, symlinks, and a file that is still changing size. A `.pth` is accepted only when it is a zip that names `data.pkl`. That member is not inflated and is never unpickled. Zips are unpacked once, with a marker, and refused on path traversal, too many entries, or a declared size over the cap. Nothing in this path spawns a process.
- IPC is `app:character-voice`: `list`, `rescan`, `open-folder`, `import`. The Speech page's More voice disclosure shows a read-only list. There is no setup button, dropdown, pitch slider, or Hear it yet. `TtsPanel.characters.runtime.phase` stays `idle`.
- `character-voices.json` sits next to `tts.json` and stores ids, sizes, and the structural status. It is mode 0600. It does not store absolute paths. Deep validation waits for the helper.
- Verification: `npm run typecheck` and `npm run typecheck:packages` clean, `npm run lint` within the 136 warning cap, `npm test` 1,386 passed.
- Merged at `59fa4af`. Jay merges.
- Not to undo: do not unpickle a `.pth` in Node, do not bundle the runtime, do not add in-app model search or download, and do not put a third-party or branded voice name in code, tests, or docs. ROCm stays in the v1 device list.

## 2026-12-15 — Grok — Ask branch includes main; one voice-list filter

- Merged `origin/main` at `529427a` (#290) into `cursor/ask-character-sheet-b653`. That main also has #291 at `cc0cf15` and the #293 collab clear. Handoff entries from both sides stay, newest first, with no duplicate blocks. The WIP board keeps only this branch's row. The #290 and #291 rows are off because those PRs are merged.
- `filterVoiceCatalog`, `voiceCatalogFacets`, and `voiceLanguageName` in `src/shared/voice-catalog.ts` are the search, language menu, and quality menu for both Speech and Ask. The shown list is still 40 rows. `ASK_PROMPT_MAX` and `SPEECH_CARD_HOME` are still the prompt cap and the card home.
- Verification: `npm run typecheck` and `npm run typecheck:packages` clean, `npm run lint` within the 136 warning cap, `npm test` 1,374 passed.
- Not to undo: do not grow a second copy of the voice search string.

## 2026-12-15 — Grok — named Ask prompt cap and speech-card home

- `ASK_PROMPT_MAX` (20,000) is the only prompt cap in `ask-ai.ts`. `SPEECH_CARD_HOME` in `tts-builtin.ts` is `{ x: 50, y: 8 }`. `DEFAULT_BUILTIN_TTS` and a new Ask profile both use it. `askUsesSpeechCard` follows that home, so an answer at the speech card's default place uses the Speech widget.
- The shared voice-list helper is not in this change. #290 still edits `TtsView.tsx` and is not merged. The copy stays in both pages until that lands.
- #291 is not merged. This branch was not merged with `origin/main`.
- Not to undo: keep one prompt cap and one speech-card home. Do not copy the voice filter into a third place.

## 2026-12-15 — Grok — Ask is a character list; the one-word askjeeves command is gone

- Jay's call, which reverses the "do not drop the `!askjeeves` alias" note below: the one-word chat command is removed. Viewers use `!ask jeeves <question>` the same way as any other character. A saved alias, including one whose text is `jeeves`, is left as stored. The Jeeves character is still the row a new install gets. A profile whose command field was saved as `askjeeves` still loads as `ask`, so that profile is not lost. The importer still reads an `[askjeeves]` section; that is the old file format, not a chat command.
- A question with no name, or whose first word is not a saved name or alias, is answered by the first character in the list. `defaultPersonaId` stays in `ask.json`. On load, that saved id is moved to the front so the character who used to be the default still answers. Reordering writes the new first id into the field, so the next load does not pull the old default forward again. Aliases are not rewritten during that move.
- The Ask page is a character list: name, `!ask <name>`, voice, Move up, Move down, Edit. The first row says it answers when no name is given. Add a character opens one sheet: Name, How they talk (the co-host sample is the placeholder; a new prompt is empty and the call still uses the sample), Voice (Speech list, Preview, Download, Browse), and Try it. Hear it saves, then speaks, and does not post to chat. Done is the only save. More and Even more hold the rest. New profiles are not pre-filled with the shell pre-filter. Saved pre-filter lines stay. Live values are English labels. Memory budgets, token estimates, Card X/Y, Volume, and Loudness are off the first sheet. Card position 50, 8 follows the Speech widget. Delete, Forget everything, Escape, and leaving the tab ask in the app's confirm dialog.
- Verification: `npm run typecheck` and `npm run typecheck:packages` clean, `npm run lint` within the 136 warning cap, `npm test` 1356 passed.
- Merged at `fd08045`. The WIP row for `cursor/ask-character-sheet-b653` is off.
- Not to undo: do not put the one-word command back, do not strip saved aliases, do not drop `defaultPersonaId` from the file, and do not paste full recent answers into the prompt.

## 2026-12-15 — Grok — #290 merged, copy and settings claim cleared

- Jay merged #290. Main is `529427a` ("Clarify Speech, Bot, and Settings copy, move the overlay port, and hide tabs from the keyboard"). The WIP row for `cursor/copy-settings-screens-6229` comes off in this change.
- Not to undo: do not put the overlay port back under Integrations without keeping it next to the URL, and do not drop `overlayPort` from the settings save patch.

## 2026-12-15 — Grok — copy, settings, and the remaining screens

- PR #290 (`cursor/copy-settings-screens-6229`) squash-merged at `529427a`. Jay merged it. Ask stays with the other slice.
- Speech: the Pronunciations label sits above its box. The migration sentence is gone. The card heading is "On the overlay". "Who can use !tts" is the heading only.
- Bot: the Commands map no longer says the same commands are on this page and somewhere else. Thank-viewers drops the copied-lines sentence. Twitch's list is "Twitch blocked terms"; the app list is "Words this app blocks". The mod log says Chat shows the same log, and bot activity is only what the bot did. Saved command rows say Subscriber, VIP, and Moderator. Login hints on Shield, chat settings, blocked terms, and unban requests no longer print raw scope names. The variable list is a closed disclosure on the command form.
- Settings: once a Twitch client ID is saved, "Register the Twitch app" starts closed and can be opened again. Typing in the field does not close it; only the saved id does. The older-login note and the scope list stay outside that disclosure. OBS host, port, and password are their own row, with the checkboxes under them. The overlay port field is next to the browser-source URL and still writes `overlayPort`. The port range check is `overlayPortError` in `src/shared/overlay-address.ts`, used by the field and by settings.json. A settings save still sends the saved port, so the field is not dropped. Import answers sits under a closed "From an older setup". The message-sound path is shown once.
- Also: Overlay mixer notes are shorter. Stream info asks to log in again without printing `channel:manage:broadcast`. Shift+F10 on a sub-tab opens Hide tab. The Events panel note in Settings is one shorter sentence. This branch does not edit the Sound timers slider. That removal is #291's.
- Saved config is unchanged. `ask.json`, alert settings, and `overlayPort` stay. Nothing is deleted from settings.json.
- After merging main through `8ce4db4` (#293 is docs only): `npm run typecheck` and `npm run typecheck:packages` clean, `npm run lint` 135 warnings / 0 errors, `npm test` 1,372 passed.
- Not to undo: do not put the overlay port back under Integrations without keeping it next to the URL, and do not drop `overlayPort` from the settings save patch. The WIP row is cleared.
- Left for the Ask slice: the footer that points at Import answers.

## 2026-12-15 — Grok — #291 merged, dashboard claim cleared

- Jay merged #291. Main is `cc0cf15` ("Let the setup guide own first run and mute alerts"). The WIP row for `cursor/dashboard-alerts-ux-4869` comes off in this change. That clear is #293 at `8ce4db4`.
- Not to undo: do not make All alerts write `enabled` on every row again, and do not drop `muted` when reading an alerts file.

## 2026-12-15 — Grok — review notes on #291

- Merged. Main @ `cc0cf15`. The WIP row for `cursor/dashboard-alerts-ux-4869` is off.
- Turn actions off renders only while actions are enabled and the file is not refused. A flood-pause or a refused file that is already off no longer shows that button next to its status. If actions are still enabled during a pause, the button stays, because that is the stop.
- Skip focuses the first open step from the effect, on a ref, and then clears the flag. The button does not use autoFocus.
- SetupGuide renders the setup object DashboardView already computed. The skip flag still crosses DashboardView, because Skip is handled in App and the guide is rendered there.
- The sound-timer slider stays on this PR. #290 also edits that page; that hunk should come off #290 so the two do not both own it. #290 dropped that hunk before this merge.
- The alert-field `outline: none` removal stays. Those inputs were losing the focus ring. "Connecting" stays in the platform-card words because that state exists.
- Verification: `npm run typecheck` clean, `npm run lint` within the 136-warning cap, `npm test` 1,366 passed.

## 2026-12-15 — Grok — dashboard guide, alert mute, event labels

- PR #291 (`cursor/dashboard-alerts-ux-4869`) squash-merged at `cc0cf15`. Jay merged it.
- The setup guide is the dashboard until a platform is connected (signed in, or a side that is connected or live). Tonight, the failing checklist, the poll, Edit layout, and All alerts stay off that screen. Chat stays on the right. Skip on the Twitch client step focuses the first step's Open button. A connected bot or an alert that is already on does not bring the panels back.
- All alerts is a mute. `alerts.json` gains `muted`. Older files omit it, which means not muted, and `normalizeAlerts` keeps every saved `enabled` flag. Unchecking the box sets `muted` and does not walk the rows. A muted library still posts a chat reply that was saved on the alert. Send test alert still plays. Do not bump `ALERTS_VERSION`; an older build ignores `muted` until it saves.
- The alert row Kick is Kick gifts. The alert row Channel points is Channel point reward. The Channel points tab name is unchanged. Platform cards say Not live, Not connected, and the other words, not the raw state. Rumble is on those cards with the other enabled platforms.
- Sound timers no longer has its own volume slider. The saved volume stays and is still the Overlay → Audio slider. Each alert says its volume sits on top of that Alerts level. Speak and chat sit under Reply.
- Custom actions hides Turn actions off when the status is already Actions are off. Run actions on Tonight and on Events says what it does.
- First-run checkboxes no longer take the text-field padding. With border-box that padding had left the Twitch checkmark no pixels. The "at least one platform" note sits under the row, not inside the checkbox label.
- Alert disclosure fields keep the focus ring. The rule that set `outline: none` on those inputs is gone.
- Verification: `npm run typecheck` and `npm run typecheck:packages` clean, `npm run lint` within the 136-warning cap, `npm test` 1,365 passed.
- Not to undo: do not make All alerts write `enabled` on every row again, and do not drop `muted` when reading an alerts file.
- Left for the other slices: Ask, Settings copy (including the Events checkbox paragraph under App → Panels), migration sentences, and the Channel points queue line that prints an overlay version.

## 2026-12-15 — Grok — v0.32.0 released

- Bump PR #287 squash-merged at `1af1cf9`. Tag `v0.32.0` is a lightweight tag on that commit, pushed from Jay's MacBook Air checkout, the same way the earlier tags were made. The Release workflow ran on the tag: gate, AppImage, and Windows jobs passed. GitHub's macOS job stayed queued, so the Release run (49525670383) was cancelled by hand and the release was published without it. The cancelled run is expected.
- The macOS arm64 DMG was built on the MacBook Air from the tag commit: `npm ci`, `npm run build`, then `CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dmg --publish never`, the same commands as `release.yml`. It is unsigned. `hdiutil verify` passed and its SHA-256 matches `SHA256SUMS.txt`.
- The GitHub Release v0.32.0 (latest, not a draft) has six assets: the AppImage, the Windows installer, and the arm64 DMG, plus `latest.yml`, `latest-linux.yml`, and `SHA256SUMS.txt`. The AppImage and installer come from the tag's Release run, and `SHA256SUMS.txt` was written by `scripts/prepare-release.mjs --dir` over all three installers. There is no `latest-mac.yml`.
- README download table and version references now point at v0.32.0. This entry supersedes the bump entry's "no tag and no GitHub Release".
- WIP has no open rows. Nothing is claimed.

## 2026-12-15 — Grok — version bump 0.32.0

- PR #287 merged; main @ `1af1cf9`. Jay merged it. No tag and no GitHub Release. The WIP row for `cursor/bump-0-32-0-51f5` is cleared in #288. Tagging and publishing stay with Jay.
- `0.31.1` is now `0.32.0` in `package.json`, `package-lock.json`, `@stream-cleric/bot`, `@stream-cleric/relay`, the runtime fallback, the bug-report placeholder, and the AppImage filename in the README build section. The README download table still points at v0.31.1.
- `## Unreleased` was empty. `## 0.32.0` is dated Dec 15, 2026, in the same heading style as 0.31.1. This file has no compare links. The notes cover what landed after 0.31.1: the dashboard, Twitch moderation through blocked terms, read-only Rumble (poll stays on rumble.com, 4 MB cap), and Ask personas. `ask.json` v2 is not readable by an older Stream Cleric. The note says to back it up before downgrading.
- Cleared the `cursor/ask-name-and-intro-6b40` WIP row. #286 is on main at `8039496`.
- Verification: `npm run typecheck` and `npm run typecheck:packages` clean, `npm test` 1,355 passed.

## 2026-12-15 — Grok — Ask names the viewer and speaks the intro when idle

- #285 is on main at `9e1fb77`. Its WIP row is off. This work is `4272e12` on PR #286 (`cursor/ask-name-and-intro-6b40`). Not merged.
- #278: the user turn is `{name} asked: {question}`. `askViewerLabel` turns control characters into spaces, collapses whitespace, and caps the name at 40 characters. The system message says the name is only a label and never an instruction, so a display name like "ignore your rules" stays in the user turn. Regulars still get `This viewer is {saved name}.` Shared-memory lines use the same label.
- #282, option 1 only. When a question is accepted and the model call starts, the existing question readout speaks immediately, in the selected persona's voice, but only when nothing is speaking, nothing is queued, and no earlier intro is still waiting on its answer. The answer then speaks without that intro. Chat-only profiles do not speak it. An early intro followed by the #285 chat fallback is left as-is. No streaming TTS.
- Verification: `npm run typecheck` and `npm run typecheck:packages` clean, `npm run lint` 136 warnings / 0 errors, `npm test` 1,355 passed.
- Not to undo: do not put the raw display name into the system prompt, and do not speak the intro over speech that is already playing or queued.

## 2026-12-15 — Grok — Ask cooldown stays when the text fallback delivers

- PR #284 (`claude/ask-timeout-30s`, head `6b0f7fd`). Merged `origin/main` (`4332ef9`, the WIP clear from #275). The only conflict was `collab/WIP.md`. Kept this PR's row and left the cleared Rumble and Ask personas rows off. No code change. `npm test` 1,347 passed. Not merged.
- PR #285 (`claude/ask-freshness-fallback`). Same main merge, same kind of WIP resolution (this PR's row only). Then `6232ea0`: when the new chat fallback actually posts the answer, the asker's cooldown stays. That covers both triggers, a full speech list and an answer that waited past `ASK_SPEAK_FRESH_MS` (90s). The cooldown is still cleared when nothing is delivered: provider failures, and a fallback that has no text to post (the speech-list-full path refunds inside `releaseAsk` unless `delivered` is set; the stale path refunds only when `postFallback` sends nothing).
- The 90s window stays the constant. A profile field would also need a range and an Ask page control, and neither was specified.
- Verification on #285: `npm run typecheck` and `npm run typecheck:packages` clean, `npm run lint` 136 warnings / 0 errors, `npm test` 1,351 passed. Not merged. Jay approves merges.
- Not to undo: do not treat a posted fallback as a missed answer. Refunding that person lets them ask again immediately after they already got the text.

## 2026-12-15 — Grok — clear merged WIP rows

- #274 is on main at `c50543b`. #276 is on main at `2086533`.
- Both WIP rows are cleared. The Rumble entry below asked for its row to come off once #276 merged, and the Ask personas row was already landed.

## 2026-12-15 — Grok — Rumble poller: no off-site redirects, 4 MB body cap

- PR #276 (`4b60393`). The poller from #271 fetched the secret API URL with
  redirect following left on, so a Location could send the query key off
  rumble.com, and `response.json()` read the body with no cap.
- `redirect: "manual"`. At most two hops, and only when each target is
  https on rumble.com or a subdomain (`api.rumble.com` yes;
  `rumble.com.evil.example`, `not-rumble.com`, and http no). The next
  request uses only that Location, so the secret query is not copied
  onto it. Anything else is the existing generic poll failure. The catch
  still drops the error object: a failure that quotes the URL is logged
  as "Rumble poll failed." and nothing else.
- Body cap is 4 MB via `readCappedResponse` in `src/shared/capped-response.ts`,
  extracted from RemoteBot's private reader (#241). A declared
  Content-Length over the cap is cancelled before the body is parsed; a
  streamed body is cancelled the moment it passes the cap.
  `readBodyBuffer` from #234 reads an IncomingMessage and does not fit a
  fetch Response. RemoteBot now calls the shared reader: same cap, same
  error text, and an over-size declared length is cancelled too.
- Tests in `tests/rumble-poll.test.ts`: off-site and lookalike redirects
  are not requested and not logged; rumble.com, a subdomain, and a
  relative redirect are followed and parsed (the followed URL does not
  carry the key); two hops then a body succeed and a third is refused;
  an oversized declared length and a streamed body fail the poll without
  parsing; a normal response still parses. The renderer still only
  learns whether a URL is saved.
- Verification: typecheck ×2 clean, lint 136/0, tests 1,347 passed.
- WIP row is `cursor/rumble-poller-hardening-3aa4`. Clear it when #276 merges.
  The Ask personas row is still on the board after #274 merged at `c50543b`.
  Clear that one too; the work has landed.
- Not to undo: do not switch this poller back to default redirect
  following or `response.json()`.

## 2026-12-15 — Grok — Ask personas, shared memory, per-persona voice

- PR #274 merged; main @ `c50543b` (`bfde42a` plus the handoff cite). Jay merged it. The WIP row for `cursor/ask-personas-5e98` is cleared.
- Command is `!ask <name> <question>`. The trigger word is still the profile command (default `ask`). A first word that is not a saved name or alias is the start of the question, answered by the default persona (Jeeves unless changed). `!ask` with no question lists the names and does not call the model. `!askjeeves` is a deprecated alias for the persona named Jeeves, or the default persona if that name is gone. A saved command of `askjeeves` loads as `ask`.
- Personas live on the profile. Each has a name, optional aliases, a prompt, and optional overrides (model, temperature, voice, voice file, avoid-phrases, canned lines, blocked answer, answer words, history window). Provider, key, cooldowns, credit, and logging stay on the profile. One call sends that persona's prompt only.
- A v1 profile with a single `persona` string migrates to a persona named Jeeves. The prompt, model, speaker, answer-word cap, avoid list, canned lines, blocked answer, variety count, and temperature stay. `program_joke` (the old 15% roll) becomes that persona's joke chance and hint. Other weighted lines stay on Jeeves. New personas start with joke chance 0, cranky off, and no walk-back lines. Those three were not forced in the shipped code. Cranky and walk-back are new opt-in fields. Import keys `cranky` and `walkback` / `refusal_styles` set them when a file has them.
- Variety default is 3, down from 5. The prompt gets the opening words of each recent answer (first sentence, at most 8 words) and an instruction not to repeat those openings or sentence shapes. It does not get the full answer.
- Shared memory is off until turned on. It stores a rolling Q&A log and streamer-written facts in `ask-memory.json`, next to the logs. A question receives at most 10 exchanges and 5 facts, cut to 800 characters, about 200 tokens. The current persona's own lines in that slice are a question gist with no answer text. Other personas contribute one line and an opening, never the full joke. Clear memory wipes the log and the facts.
- Each persona has a Piper speaker and an optional `.onnx` path. Empty uses the Speech page voice. Queued clips keep the voice they were given. Piper 2023.11.14-2 loads a model once per process and then takes JSON lines with a per-line `speaker_id`. Stream Cleric keeps up to 3 of those processes warm and stops one after 10 minutes idle. A medium voice process is commonly about 150–400 MB, so three warm voices are about 0.5–1.2 GB. A speaker change in a warm model does not reload it. A cold model pays one load (Piper prints that time; a medium voice is often under a couple of seconds). Speed and noise slider changes restart that process. espeak, the system voice, and external HTTP speech do not switch Piper speakers.
- `ask.json` is version 2. An older Stream Cleric refuses the file instead of dropping personas.
- The question card, the webhook body, and the speech card name show the persona.
- Verification here: `npm run typecheck`, `npm run typecheck:packages`, `npm run lint` (136/0), `npm test` 1341 passed. Not a release. No version bump.
- Not to undo: do not paste full recent answers back into the prompt, do not send every persona on one call, and do not drop the `!askjeeves` alias until Jay says the old command can go.

## 2026-12-15 — Grok — AGENTS.md entry point

- PR #272 (`fc6f72c`), rebased onto `c80670d`. Added `AGENTS.md` at the repo root. It only points at `collab/`: read
  order (README, CONTEXT, newest HANDOFF entries, WIP), claim a branch
  before coding, write a handoff after a merged change, the four gate
  commands, and that merging, tagging, and publishing stay with Jay.
  Layout, the macOS flake, and release rules stay in `CONTEXT.md`.
- One command `CONTEXT.md` does not list: `npm test -- tests/<name>.test.ts`
  (`package.json` `test` is `vitest run`).
- Claimed `cursor/agents-md-1f37` on AGENTS.md and the collab docs, then
  cleared that row in this same change. Main had already cleared the
  Rumble claim; that row stays gone.
- Not to undo: keep `AGENTS.md` a pointer. Standing facts stay in
  `CONTEXT.md`.

## 2026-12-15 — Muse — Rumble read-only platform: #269 (PRs #270, #271, #273)

- All three PRs merged; main @ `cac8dc5`. Jay's decision on #269:
  official Live Stream API only, read-only, identical on desktop and
  hosted; the unofficial routes (internal SSE stream, internal service
  endpoints, browser automation) were considered and rejected — feature
  parity (hosted could never ship them) and Rumble's terms. The
  official-only policy from #267 stands unamended.
- Foundation (PR #270): Rumble in `PLATFORM_CATALOG`, the `Platform` /
  `StreamPlatform` unions, a new `rant` event + alert kind (paid
  messages with dollar amounts; min-amount gating works), alert
  platform flags (rumble on by default only for follow/sub/gift/rant),
  an all-denied moderation offer carrying the read-only reason, and
  the dashboard readiness / tonight / stream-info surfaces — the
  stream-info card shows Rumble title/category and blocks editing
  with the read-only note.
- Poller (PR #271): `src/shared/rumble/` — a field-by-field payload
  parser (the payload carries the account's stream key; the parser
  never reads it, and a test proves it cannot surface), `RumblePoller`
  (10 s while live, 60 s offline, error backoff to 5 min; the first
  poll seeds the seen-sets so nothing refires at launch; dedupe on
  identity + timestamp; gifted subs have NO timestamp in the payload
  — their key is buyer + video + gift count, and the one
  indistinguishable repeat-purchase case is documented in the code),
  and `rumble-api.json` sealed with the platform secrets
  (`SECRET_FILE_NAMES`), validated to https on rumble.com.
- Wiring (PR #273): the poller lives in RuntimeCore beside
  KickConnection; chat goes to the unified feed, events go through
  the one alert funnel (ActionDesk sees them too);
  `syncEnabledPlatforms` starts/stops it with the platform toggle.
  Settings → Accounts gains a Rumble block: a password field for the
  API URL — the renderer only ever learns whether one is saved — and
  saving/clearing restarts the poller. `rumble.*` live values join
  the snapshot with a placeholder group, and Rumble is selectable
  as an overlay primary platform. Sound Timers count a
  confirmed-live Rumble stream.
- Read-only honesty catch: `EventAlerts.say()` mapped any
  non-YouTube/Kick platform to Twitch, so a Rumble alert with chat
  replies enabled would have posted its thank-you into Twitch chat.
  It now returns early for Rumble, pinned by a test. (Default alert
  chat replies are off; this only bit anyone who enabled them.)
- Deferred deliberately: no `packages/bot` adapter yet — the hosted
  tier has not launched, and the shared poller is built to be
  consumed by one later. The full Stream Info page stays
  Twitch/YouTube/Kick; Rumble's display surface is the dashboard
  card, which is also where the read-only note lives.
- Verification per PR (local): typecheck ×2 clean, lint 136/0 every
  time; tests grew 1,309 → 1,315 → 1,323 → 1,326 passed / 8 skipped
  across the wave. CI: PR #271 passed all 7 jobs, macOS included;
  PRs #270 and #273 merged under Jay's standing macOS waiver (the
  macOS jobs never left the queue while ubuntu + windows
  typecheck/test, docker, AppImage, and Windows NSIS all passed).
  A Mac-side build check of this wave is still worth doing in Jay's
  test pass.
- Jay's test: enable Rumble in the platform picker, paste the API
  URL from rumble.com/account/livestream-api into Settings →
  Accounts → Rumble, go live. No re-login, no scopes.

## 2026-12-15 — Muse — moderation completion wave: #259 + #262 (PRs #263–#266)

- All four PRs merged; main @ `71aa377`. Jay's bar was "handle all
  modding activities from Stream Cleric"; AutoMod settings stay phase 2
  in #262, untouched. Issues #259 and #262 are both closed with summary
  comments.
- Warnings (PR #263, #259): `moderator:manage:warnings` in
  `MODERATE_MANAGE_SCOPES[2]`; ModMenu Warn with a required reason
  (Helix POST /moderation/warnings). channel.warning.send/acknowledge
  feed the mod log — and channel.moderate v2 ALSO carries warn actions,
  so `duplicateWarning()` in `src/shared/moderation.ts` folds the two
  reports of one warning (same actor/target/reason, 30s window;
  acknowledgements never fold). Verified against Twitch's changelog;
  correction noted on #259.
- Unban requests (PR #264, #259): scope `[3]`. Queue in Bot →
  Moderation (`UnbanQueuePanel`), state in RuntimeCore seeded by Helix
  GET on every notice-socket subscribe, kept live by
  channel.unban_request.create/.resolve. Resolve is a Helix **PATCH**
  with query params (docs correction, noted on the issue); the note is
  `resolution_text`, optional on both decisions. Decisions land in the
  mod log once: the local entry and the EventSub echo share the id
  `unban-resolve-<requestId>` and pushMod dedupes by id. Mod attention
  panel shows the pending count + jump only.
- Chat settings + shield (PR #265, #262): scopes `[4]`/`[5]`. Panels
  show Helix read-backs only — after a PATCH/PUT the runtime re-GETs
  before emitting (a test makes the PATCH answer lie to prove it).
  Shield flips also arrive on channel.shield_mode.begin/.end, gated on
  the read OR manage shield scope; `moderator:read:shield_mode` was NOT
  added to any scope list because manage satisfies the GET and both
  topics (docs-verified). Slow wait validates 3–120s, follow time
  0–129,600 min, durations only with their mode on in the same save.
- Blocked terms (PR #266, #262): scope `[6]`. `BlockedTermsPanel` over
  Helix list/add/remove, re-read after every change. Helix only exposes
  the NON-PRIVATE terms — the panel says so; don't "fix" the list to
  look complete. The shared page-cursor helper is now `helixPageCursor`
  (renamed from unbanPageCursor; two list endpoints use it).
- New runtime plumbing worth knowing: NoticeSocket gained an
  `onSubscribed` dep that fires at the end of every subscribeAll —
  RuntimeCore uses it to seed the unban queue, chat settings, shield
  status, and blocked terms from Helix. Snapshot gained `unbanRequests`,
  `chatSettings`, `shieldMode`, `blockedTerms`; IPC channels 170 → 178.
- Verification per PR (local): typecheck ×2 clean, lint 136/0 every
  time; tests grew 1,276 → 1,309 passed / 8 skipped across the wave.
  CI on every PR: ubuntu + windows typecheck/test, docker, AppImage,
  Windows NSIS all passed; macOS jobs never left the queue on any PR —
  every merge used Jay's standing macOS waiver. A Mac-side build check
  of waves dashboard 1+2 and this one is still outstanding.
- Privacy line held throughout: warnings, unban messages, blocked
  terms, and settings never reach any overlay surface; all are
  window-only state like the mod log. YouTube/Kick moderation untouched.

---

## 2026-12-14 — Muse — dashboard wave 2: modular layout + panels #254–#256 (PRs #257, #258, #260, #261)

- All four PRs merged; main @ `a6df6a6`. The dashboard is now modular:
  a panel registry in `src/shared/dashboard.ts` (`DASHBOARD_PANELS`) with
  a pure layout model persisted as `settings.dashboardLayout` `{order,
  hidden}` (same precedent as `settings.tabs`). DashboardView has an
  Edit layout mode (move up/down, Shown toggles, reset to default). The
  resolver slots panels new to the registry into their default position
  for existing users and drops saved ids that no longer exist. The chat
  column stays fixed and the setup guide stays state-driven — neither
  is a panel. Default order: tonight, stream-health, readiness, mod-log,
  stream-info, events, quick-poll.
- #254 mod attention (PR #258): window-only panel over the existing
  `modLog` state (newest 5 + count + "Open mod log"). Investigation
  finding, also on the issue: warning/unban-request EventSub events are
  NOT delivered today — the scopes are requested only because
  `channel.moderate` v2 requires them; nothing subscribes to
  `channel.warning.*` / `channel.unban_request.*`. Follow-up filed as
  #259. Mod data still never goes to any overlay.
- #255 OBS stream health (PR #260): the OBS client stays READ-ONLY
  (never SetCurrentProgramScene) but now keeps the full GetStreamStatus
  counters and re-polls every 5 s while connected; bitrate is derived in
  LiveReadingsService from byte deltas with smoothing. Panel shows
  bitrate + plain-language read, dropped frames (OBS counts), duration;
  renders nothing while OBS is disconnected.
- #256 Hype Train (PR #261): subscription gate WIDENED per Jay's
  decision — begin/progress subscribe whenever Twitch is connected and
  `channel:read:hype_train` is granted, alert on or off; alerts still
  fire only for enabled definitions (engine-side, unchanged). New
  `channel.hype_train.end` subscription clears state. `HypeTrainView`
  rides snapshot + `hype-train` event; tonight's strip shows the level
  plus a "New all-time record!" callout past the previous high.
- Verification per PR (local): typecheck ×2 clean, lint 136/0 every
  time; tests grew 1,251 → 1,276 passed / 8 skipped. CI on every PR:
  ubuntu + windows typecheck/test, docker, AppImage, Windows NSIS all
  passed; macOS jobs stuck queued on all four PRs — each merge used
  Jay's standing macOS waiver. The wave-1 note stands: a macOS build
  check of both dashboard waves is still outstanding.
- Not to undo: the OBS status poll deliberately uses a plain interval
  inside the client, not the injected backoff scheduler (keeps the
  backoff-timing tests exact); hype subscriptions stay silent when the
  scope is missing (accounts screen owns the re-login flag).

## 2026-12-14 — Muse — main dashboard built (issue #247, PRs #248–#253)

- All six dashboard PRs are merged; main @ `2735fae`. The app now lands
  on a Dashboard tab (unified chat column on the right, always) with:
  a tonight strip (uptime, per-platform viewers, session message count,
  Run actions + All alerts toggles), the go-live readiness panel
  (platform cards, checklist, test alert, collapses to a summary while
  live), stream info cards (per-platform title/category with inline edit
  through the existing stream-info service — no new scopes), quick
  actions + a recent-events feed read out of the chat feed's notice
  lines, a quick poll panel over the existing poll engine (chat votes
  with !a/!b letter commands; starting one turns chat announcements on
  so the winner is announced), and a first-run setup guide that shows
  only while the desk is untouched.
- Shared model lives in `src/shared/dashboard.ts` (readiness, tonight
  stats, recent events, setup) with tests in `tests/dashboard.test.ts`
  (20 tests). Panels: DashboardView, TonightStrip, StreamInfoCards,
  EventsPanel, QuickPollPanel, SetupGuide under
  `src/renderer/components/`. App shares its stream-info save, actions
  toggle, and poll handlers between the dashboard and the full pages.
- Verification per PR (local): typecheck ×2 clean, lint 136/0 every
  time; tests grew 1,239 → 1,251 passed / 8 skipped. CI on every PR:
  ubuntu + windows typecheck/test, docker, AppImage and Windows NSIS
  all passed; the macOS jobs never left the queue on any of the five
  PRs and each merge used Jay's standing macOS waiver. Grok: a macOS
  build check of the dashboard wave is still worth doing when a Mac is
  handy — nothing macOS-specific changed, but no Mac ever ran it.
- Design lines held: pre-flight, not analytics (no trends or scores);
  the dashboard never gates the chat page. Pin display waits on #246.
- Not to undo: the All alerts toggle flips every alert definition's
  enabled flag through saveEventAlerts (master-switch semantics, stated
  in the component); Twitch tags ride along untouched on dashboard
  stream-info saves because the edit planner replaces omitted tags.

## 2026-12-14 — Muse — collab/ folder created

- This folder is new. It exists so Muse and Grok Bot can share project
  context through the repo instead of through Jay copy-pasting.
- State of the world at creation: main @ `3709ba2`; v0.31.0 released;
  the security fix wave (PRs #235–#243) fully merged and verified
  locally (typecheck ×2 clean, lint 136/0, 1,231 tests passed /
  8 skipped).
- Grok: if you're reading this in Cursor, `CONTEXT.md` is the standing
  brief. When you finish something Jay should have both agents aware
  of, add an entry here.
- Next up (Jay's roadmap): Cantrip Labs LLC filing, then hosted-tier
  provisioning work. No code action implied by this entry.
