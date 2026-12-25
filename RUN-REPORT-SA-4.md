# RUN REPORT — SA-4 (migration + closeout)

Branch: `sa/4-closeout`, created from `main` @ `17113bf` (the SA-3 merge).
Not pushed, no PR, no release. Run report for SA-1/SA-2 was committed to main,
so this one is committed too; SA-3's report is still untracked in the checkout
(not mine to move).

Commits:

- `778b1f2` — SA-4: remove the socket-auth staging flag
- `fda2d45` — SA-4: first-run notice for the keyed overlay URL
- `4f9a9b3` — SA-4: release notes text and closeout evidence for #627–#630
- `6861ce4` — SA-4: golden settings fixtures gain the notice flag
- `2ed13eb` — SA-4: handoff entry and a wording fix

32 files, +714 / −168 against `main`.

## Deliverable 1 — staging-flag removal

**Grep evidence (the acceptance line):**

```
$ grep -rn SOCKET_AUTH_ENFORCED src/ tests/
$ echo $?
1
```

Nothing. The const, its doc comment, its import in `runtime-core.ts`, and the
`scTokenEnforce` token that baked it all went with it.

**What the seam is now.** The brief said the auth *wiring* seam stays, because
test servers constructed without auth must keep behaving as they do today. I made
that the only seam by deleting the `enforce` field from the wiring itself:

- `OverlayServerAuth` is `{ signer, verifyRootKey? }`. `WidgetAuth` is
  `{ signer }`. "Wired" means "constructed with auth"; `RuntimeCore` always wires
  it, so in the app enforcement always applies.
- `server.ts` has one upgrade path: Host/Origin → path whitelist → WS headers →
  ticket (401) → per-scope cap (503) → global cap (503) → 101. The legacy
  branch (global cap *before* the whitelist, ticketless admission) is gone.
  Side-door admission, the §5 text gate, and push-refresh key on the wiring or
  on verified claims, not on a const.
- `widget-host.ts`: stamp verification, lapse bootstrap, document
  authorization, and the refresh-ready gate all key on `this.deps.auth`.
- `overlay-documents.ts`, `stages/chat.ts`: no `enforce` local; a signer exists
  iff the server was wired.
- `combined-overlay.ts` + `overlay/layout.ts`: `scTokenEnforce` deleted from both
  the builder and the page's `declare`. The shell's stamping path, its holder
  queue, its refresh timers, and its per-instance doc credential are
  unconditional. (Removing the page's `declare` is required, not optional:
  `renderOverlay` throws on any leftover `scToken*` name, so a half-removal fails
  at build time.)
- The five overlay clients (`chat`, `alerts`, `tts`, `poll`, `layout`) were
  verified, not assumed: each reads its page ticket set unconditionally through
  `ticketFor` / `withSocketTicket` / `socketStatusProbePath`, which degrade to an
  untouched path when the set is empty. No flag branch existed there to remove.

**Tests moved to the seam.** No test was deleted. One test was *replaced*, with
its replacement named:

| File | Before | After |
|---|---|---|
| `tests/overlay-widget-binding.test.ts` | describe "SA-2 flag off" / "dispatches a ticketless ready when not enforcing, as today" | describe "SA-2 host with no auth wiring" / "dispatches a ticketless ready when the host was built without auth, as before the binding" |
| same | "bypasses the check while not enforcing" (host built with `{ signer, enforce: false }`) | "bypasses the check when the host has no auth wiring" (host built with no auth) |
| same | describe "SA-2F flag-off refresh gate (F8)" / "a flag-off refresh:true ready re-loads exactly as pre-SA-2" | describe "SA-2F refresh-ready gate with no auth wiring (F8)" / "a refresh:true ready on an unwired host re-loads exactly as before the binding" |
| same | **"SA-2F shell enforce baking (F1)"** / "renders the layout shell so the baked enforce literal is type-consistent with the boolean comparison" — read `var enforced = …` out of the rendered script, evaluated it, and regex-pinned `X === true` | **"SA-4 shell stamping (supersedes the SA-2F F1 enforce-baking pin)"** / "renders the layout shell with the stamping path and no enforcement switch" — pins that neither `scTokenEnforce` nor `var enforced` survives, and that `ticketHold.stamp(`, `ticketHold.document(` and `applyWidgetDocument` are present. **Replacement coverage for what F1 protected:** the failure mode was a shell-side switch that could disagree with the server. The switch is gone, so there is nothing left to disagree; the behavioural pins for stamping/holding/refresh sit in the holder tests and the host verification tests in the same file, and the hostile-frame browser flow in `tests/widget-sandbox.test.ts` runs the full keyed flow. |
| same | 27 call sites built hosts/servers with `{ signer, enforce: true }` | same call sites with the auth wiring alone |
| `tests/overlay-socket-auth.test.ts` | describe "SA-1 staging flag off" / "admits a ticketless upgrade when not enforcing" | describe "SA-1 no auth wiring" / "admits a ticketless upgrade when the server has no auth wiring" |
| same | ~40 `enforcingServer({ signer, enforce: true })` sites | `enforcingServer({ signer })` |
| `tests/overlay-document-auth.test.ts` | `startChatServer({ dir, enforce })` | `startChatServer({ dir })` (the parameter had only ever been passed `true`) |
| `tests/widget-sandbox.test.ts` | `start({}, { enforce: true })`, helper option `enforce` | `start({}, { keyed: true })`, helper option `keyed` |

**One order change to name.** The per-scope cap lives inside the wired path (it
is pool accounting for authenticated sockets), so an unwired test server is
bounded only by the global 40. The global cap now sits after the whitelist for
everyone, which is the pinned order; the FW-6 40-client test
(`tests/fw6-overlay-desktop.test.ts`, "#630 protocol liveness") still passes
because the 41st client trips the global cap either way.

## Deliverable 2 — first-run migration notice

**Pattern followed:** `dismissedBuiltinBanner` in `src/shared/tts-builtin.ts` —
a persisted boolean that defaults to `false`, a `.banner` block in the view that
shows while it is false, and a dismiss control that saves `true` through the
normal settings path. The notice is the same shape in `AppSettings`, rendered as
a desk-top banner (`src/renderer/components/OverlayKeyNotice.tsx`), dismissed
through App's shared `saveSettingsSlice` sequence so a failed save restores the
previous value and toasts.

**The gate:** `settings.overlayNotice.dismissed`, a key no pre-SA install has.
Absence reads as "not dismissed".

**Copy** (`src/shared/overlay-notice.ts`): "Overlay sources use a private keyed
URL now, so only your Stream Cleric can control them. Sources already in OBS
show a short explanation page until you paste the current URL. It is in
Settings, Integrations, under Overlay key."

**The action:** "Open Settings" calls
`openSettingsField("integrations", "settings-overlay-key")`, the app's existing
deep-link path; `OverlayKeySettings` now carries `id="settings-overlay-key"` so
the scroll-and-focus effect finds it. "Dismiss" saves the flag.

**Tests** (`tests/overlay-notice.test.ts`, 4): shows on a settings file that
predates the flag; stays away once dismissed and the dismissal persists across a
fresh store over the same directory (plus the on-disk value); malformed/absent
values read as not-dismissed and a patch that does not name the flag leaves it
alone; the copy is jargon-free and the deep-link target
exists (`id`, the Integrations section, and the `openSettingsField` call all
pinned from source).

**One judgement call, stated plainly:** "every pre-SA install lacks it" is also
true of a *brand-new* install, so a fresh install sees the notice once too. It
has no OBS sources and no key yet, so the notice is merely early rather than
wrong, and it costs one dismissal. Excluding fresh installs would need a
"has this install run before" signal the app does not keep anywhere, and the
brief's three pinned behaviours are exactly the flag-absence gate.

## Deliverable 3 — release notes

`docs/socket-auth-release-notes.md`: the release-body prose, a short highlights
list, "what a streamer has to do", "what does not change", and support notes.
It covers socket + document auth being on, the keyed URL and where it lives
(Settings → Integrations → Overlay key), Rotate key and what it invalidates, the
`/ws/events` custom-source break (no first-party client ever used it; nothing in
this release mints an events ticket; the scope stays reserved), and package
widgets bound to their layout connection.

`CHANGELOG.md` already carried an `## Unreleased` heading, so the same prose is
mirrored there as one dated paragraph in the file's existing shape. No new
convention, no version number (the coordinator sets that).

## Deliverable 4 — closeout evidence

`docs/socket-auth-closeout.md`:

- a merge table (batch → PR → merge commit → what landed), for #673, #675, #677,
  #679, #681, this batch;
- one section per issue: the SA annotation scope it was left open for (taken
  from `FW6-SPLIT-REVIEW.md`'s per-issue split and the FW-6/FW-8 register
  entries), what shipped, the suites and test *names* that pin it, and a
  paste-ready closing comment;
- a claims re-read of design §1 (all 9 table rows + the 5 "new facts") and §12
  (all 11 probe lines + §13's staging flag), each marked holds / changed with
  the change named;
- residuals carried forward, and one disclosed gap: §12 asks for an
  *engine-level* test that a ticketless alerts client cannot reach `begin()`.
  That is true by admission and pinned by the 401 matrix over `/ws/alerts`, but
  there is no separate engine-level counter test. Named rather than claimed.

## Gates

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, **134 warnings** (baseline unchanged).
- `npm test` — **3,264 / 3,264 passing, 299 / 299 files**, fully green on the
  final tree. Baseline on `main` was 3,260 tests (SA-3's report); the +4 is
  `tests/overlay-notice.test.ts`. Across the four full runs on this branch: two
  fully green, one with only the standing waived `tests/rvc-runtime.test.ts`
  download-progress timeout (passes in isolation, 28/28), one with only the
  standing waived `tests/widget-registry.test.ts` browser timeout. Nothing else
  failed in any run.

## What surprised me

1. **The flag was a field, not just a const read.** `OverlayServerAuth.enforce`
   carried the const into every test, so "tests that toggled the const" was
   really ~70 call sites that set a field. Moving them to the wiring seam was
   mechanical but wide, and it is what made deleting the field the honest move
   rather than keeping a boolean that only tests would ever pass `false` to.
2. **Adding one Settings key is a six-surface change.** Type, defaults, merge,
   the IPC patch allowlist, `SETTINGS_BUCKETS` in `mcp-tools.ts`, and the golden
   config fixtures. The `SETTINGS_BUCKETS` type floor and the golden files both
   caught me at typecheck/test time, which is exactly what they are for — but it
   is worth knowing before the next settings key.
3. **The golden config fixtures are not a migration.** I updated the four
   `settings-*.expected.json` files by adding the new default rather than
   reformatting them; the pre-SA input files are untouched.
4. **`documentAuthorized` still accepts a `widget`-scope ticket** for the same
   instance alongside the per-instance doc credential. SA-2 left that seam and
   SA-3's F5 decision was about what the shell *puts in the iframe URL*, not what
   the route accepts. I did not tighten it — it is out of this batch's scope — but
   it is the widest acceptance left in that check: a leaked widget ticket could
   load that widget's document (which embeds no settings, per design §10). Worth
   a decision in a later pass rather than a silent change here.
5. **`collab/WIP.md` had a stale SA-3 row** (that branch merged a day earlier).
   I replaced it with the SA-4 row rather than leaving two.
