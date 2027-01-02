# Run report — #980: window lifecycle (close leaves the app resident and windowless; second launch throws)

Branch: `fix/980-window-lifecycle` (not pushed, no PR — coordinator audits first).
Date: 2027-01-01. Author: Flash (ollama-cloud/deepseek-v4.1-flash).

## 1. Root cause

Two defects, one stale reference and one missing close step, and both were
proven from the pre-fix source (`a4b11592`, `src/main/index.ts`).

- **The reference was never cleared.** `let win: BrowserWindow | null = null`
  (pre-fix line 54) was assigned once in `createWindow` (pre-fix line 555) and
  never cleared: the file had no `win.on("closed", ...)` handler and no
  `win = null`. The only `closed` handler in the file belonged to the MCP
  confirm dialog (pre-fix line 472). After the main window was closed, `win`
  still pointed at a destroyed `BrowserWindow`.
- **`second-instance` called methods on that stale object.**
  ```ts
  app.on("second-instance", () => {   // pre-fix lines 143-148
    if (!win) return;                 // a destroyed window is still truthy
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  ```
  `win.isMinimized()` is the first call, so it throws
  `TypeError: Object has been destroyed` at `EventEmitter.<anonymous>` — the
  #980 stack, and the reason the issue reproduced only after an instance had
  already lost its window.
- **Auxiliary windows kept the process resident.** `app.on("window-all-closed",
  () => app.quit())` fires only when *all* windows are gone. The app creates
  two auxiliary `BrowserWindow`s that are not the desk window:
  - the hidden offscreen thumbnail-overlay page (`openThumbnailOverlayPage`,
    pre-fix line 61). `createOverlayRenderer`
    (`src/main/highlights/thumbnail-overlay.ts:123-136`) opens it **once and
    reuses it for the life of the process**; nothing ever calls the session's
    `close()`. So any thumbnail render or preview at any point in a session
    leaves a hidden window open until the process exits.
  - the MCP confirm dialog (`installMcpConfirm`), which is transient but open
    whenever a confirm is on screen.
  With either still open, closing the main window destroys it, leaves `win`
  stale, and no `window-all-closed` arrives: a resident, windowless process
  with a working runtime (the settings flush seen on Jan 1) and no tray, no
  `activate` handler, and no recreate path. A relaunch then hit the throwing
  `second-instance` handler. This matches the reproduction exactly: the bug
  appears in sessions where the hidden page had been opened (e.g. any
  highlights thumbnail work), which is why it was intermittent.
- **Close-path audit.** Reading `bindWindowClose` → `createClosePrompt` →
  `createCloseAsker` → `createCloseGuard` → `confirmWindowClose` and the
  `bindQuitFlush` drain, the fail-open paths are sound (a throwing send, a
  throwing prompt, or a missing sender all allow the close). The real gap was
  diagnosability, not logic: a close that the user answered "stay" on, or that
  timed out, was dropped with **no trace at all** — the same for a quit
  confirmation the user declined. Nothing could distinguish "the prompt said
  stay" from "nothing ever answered". Section 4 covers the lines added; the
  modules themselves were not changed.
- **No resident model is intended.** There is no tray, no minimize-to-tray
  code, no `activate` handler, and no other window-recreation path; the
  `window-all-closed → app.quit()` line is the documented model. Nothing in
  the tree contradicted "close means quit", so the close was made coherent
  rather than redesigned. (Item 3's escape hatch was not needed.)

## 2. Where the fix sits, and why

The decisions live in a new Electron-free module,
`src/main/window-lifecycle.ts`, following the `close-prompt.ts` /
`close-guard.ts` pattern: `index.ts` supplies `BrowserWindow`-shaped objects
and the app log, so the behaviour is testable without a display.

1. **Clear the reference, guarded (`handleClosed`).** On the main window's
   `closed` event, the held reference is cleared only when the window that
   closed is still the one held (`deps.current() === win`). A replaced window
   closing late cannot clear a newer window's reference. The module tracks the
   auxiliary windows; **only** the held window's close closes them, so a stale
   window closing after a replacement does not tear down the windows the live
   desk is using.
2. **One restore-or-recreate (`reveal`)** shared by `second-instance` and
   `activate`, both registered in `boot()` after the runtime, close prompt,
   and close guard exist:
   - live window → restore if minimized, show, focus (today's behaviour);
   - null or destroyed window → `create()` through the same `createWindow`
     path boot used, then hold it;
   - a window that throws mid-reveal (destroyed between the check and a call)
     is dropped and replaced;
   - creation failure is logged and reported, never thrown — a second launch
     cannot produce a new error dialog of its own.
   Every window method call on these paths is behind an existence/destroyed
   check and a `try`, so `Object has been destroyed` cannot escape.
3. **Close means quit (`handleClosed` + tracking).** The hidden overlay page
   (`openThumbnailOverlayPage`) and the MCP confirm dialog
   (`installMcpConfirm`) are registered as auxiliary windows when they are
   created. When the main window closes, they are closed, `window-all-closed`
   fires, and the existing `bindQuitFlush` drain runs the normal shutdown. No
   quit-drain semantics were bypassed; the tray-less model is unchanged.
   `window-all-closed → app.quit()` is untouched.
4. **Close-path logging at the wiring points.** All lines are added in
   `index.ts`; `close-prompt.ts` and `close-guard.ts` are untouched (still
   Electron-free and logger-free). The prompt's questions, buttons, and
   timeouts and the guard's fail-open semantics are unchanged.

`index.ts` restructure details:

- `createWindow` now returns the window and no longer assigns the module
  reference itself; `boot()` attaches it (`lifecycle.attach(createWindow(...))`)
  and the recreate path attaches through the lifecycle. This is what makes the
  "which window is current" question answerable in one place.
- Inside `createWindow`, listeners use the local window constant instead of
  the module reference, so a recreated window's handlers can never act on a
  different window (identical behaviour with one window).
- The lifecycle object is built right after `new Runtime(...)`, before
  `runtime.start()`, because the auxiliary windows are opened by the runtime;
  its `create()` is filled in later, at the point the close prompt and close
  guard exist. No `second-instance` / `activate` handler is registered before
  `create()` is usable, so a reveal can never run against an incomplete boot.
- The main window gains a `closed` handler that calls `handleClosed`, logging
  what was cleared and how many auxiliary windows were closed.

## 3. Reproduction (red → green)

New suites:

- `tests/window-lifecycle.test.ts` (10 tests) — the decisions: destroyed
  window → recreate with no throw, no call on the dead object; null window →
  recreate; minimized live window → restore + show + focus (not replaced);
  a window that throws mid-reveal → replaced; creation failure → reported, not
  thrown; main window closed → reference cleared and both auxiliary windows
  closed; a replaced window's late close → newer reference and its auxiliaries
  untouched; an auxiliary that closed on its own is forgotten; a destroyed
  auxiliary is skipped; auxiliaries are closed once.
- `tests/window-lifecycle-wiring.test.ts` (3 tests) — the `index.ts` wiring
  that cannot be imported in a test: the lifecycle is built, both
  `second-instance` and `activate` call the shared `reveal`, the closed handler
  calls `handleClosed`, both auxiliary windows are tracked, and the old
  inline `win.isMinimized()` / `win.focus()` handler is gone.

**Stash proof.** Stashed only the fix (`git stash push -u -- src/main`, keeping
both new test files), ran the two suites on the pre-fix tree:

```
FAIL  tests/window-lifecycle.test.ts [ tests/window-lifecycle.test.ts ]
Error: Cannot find module '../src/main/window-lifecycle'
FAIL  tests/window-lifecycle-wiring.test.ts > builds the main window lifecycle instead of handling the window inline
AssertionError: expected 'import { app, BrowserWindow, Menu, di…' to contain 'createMainWindowLifecycle'
FAIL  tests/window-lifecycle-wiring.test.ts > registers both second-instance and activate on the shared reveal
AssertionError: expected '…' to match /app\.on\("second-instance", \(\) => \…/
FAIL  tests/window-lifecycle-wiring.test.ts > clears the reference and closes the auxiliary windows when the main window closes
AssertionError: expected '…' to match /created\.on\("closed", \(\) => \{[\s\…/
 Test Files  2 failed (2) · Tests  3 failed (3)
```

The module suite fails on the pre-fix tree because the module *is* the fix; the
wiring suite fails on real assertions (no lifecycle, no `activate`, no
`closed` handler, no tracking). With the fix restored, same command:

```
 Test Files  2 passed (2) · Tests  13 passed (13)
```

The pre-fix handler's own failure mode was also reproduced directly against the
old source shape (a destroyed window is truthy, so the first method call
throws):

```
pre-fix second-instance handler throws: Object has been destroyed
```

## 4. Log lines added

All via the app's existing `runtime.log` (`info`), no message text and no
secrets:

| Line | Where | Extra |
| --- | --- | --- |
| `close requested` | `src/main/index.ts:242` (close guard `ask`) | `reason: "highlights run active"`, `runId`, `step` |
| `close allowed at the highlights prompt` / `close stayed at the highlights prompt` | `src/main/index.ts:244` | `runId` |
| `close prompt shown` | `src/main/index.ts:619` | `reason` |
| `close answer ignored` | `src/main/index.ts:606` | why a non-desk sender is ignored |
| `close stayed` | `src/main/index.ts:622-623` | `reason`: page kept it open **vs** the page timed out |
| `close allowed` | `src/main/index.ts:585,621,628` | window already gone / page allowed / prompt failed |
| `main window close requested` / `main window close allowed` | `src/main/index.ts:726-727` | the window `close` event (first attempt vs the allowed retry) |
| `main window closed` | `src/main/index.ts:736` | `clearedReference`, `auxiliaryWindowsClosed` |
| `quit asked for close confirmation`, `quit close allowed` / `quit close stayed` | `src/main/index.ts:311-313` | the quit drain's confirmation |

The lifecycle module logs `main window focused`, `main window created`
(`reason: destroyed | missing`), `could not focus the main window; replacing
it`, `could not create the main window`, and `could not close an auxiliary
window` through the same log.

## 5. Gates

| Gate | Result |
| --- | --- |
| `npm run typecheck` | clean (exit 0) |
| `npm run typecheck:packages` | clean (exit 0) |
| `npm run lint` | 0 errors, 136 warnings (CI ratchet 136; none added — the new module adds none) |
| `npm test` | 4,712 passed / 1 failed — 401/402 files passed. One failure: the standing-waived macOS `tests/widget-registry.test.ts` Puppeteer 30,000 ms timeout ("checks, reviews, and confirms from the library in a browser"), matching `collab/CONTEXT.md` |

Targeted runs: `tests/window-lifecycle.test.ts` 10/10;
`tests/window-lifecycle-wiring.test.ts` 3/3; adjacent
`tests/window-ipc.test.ts`, `tests/desktop-platform.test.ts`,
`tests/architecture.test.ts`, `tests/close-prompt.test.ts`,
`tests/close-guard.test.ts`, `tests/quit-saves.test.ts`,
`tests/optional-counts.test.ts` 59/59.

## 6. Departures from the brief, and notes

1. **An extra wiring test file.** The brief asked for module coverage and said
   the module must carry the decisions when `index.ts` cannot be unit-tested;
   it did not ask for a wiring test. I added
   `tests/window-lifecycle-wiring.test.ts` because otherwise the stash proof
   for this fix would only show "module not found" — the wiring test pins the
   actual pre-fix gaps (no `activate`, no `closed` handler, no tracking,
   inline window calls) and fails on real assertions before the fix. It reads
   `src/main/index.ts` as text, the same technique `tests/window-ipc.test.ts`
   and `tests/desktop-platform.test.ts` already use.
2. **The lifecycle object is built earlier than the close prompt/guard** (right
   after `new Runtime(...)`, with `create()` filled in later through a holder).
   The brief suggested registering the handler after the runtime/prompt/guard
   exist or capturing them in a mutable holder; this does both, and the earlier
   construction is there so the *auxiliary window tracking* is live before
   `runtime.start()` can open the hidden overlay page or a confirm dialog. No
   event handler is registered until `create()` is set, so a reveal cannot run
   against an incomplete boot.
3. **`createWindow` returns the window and its internal listeners use the local
   constant.** The brief did not ask for this; it is required for the recreate
   path to be correct (a recreated window's `render-process-gone`,
   `ready-to-show`, bounds save, and desk-sender check must refer to *that*
   window, not whatever is current), and it is behaviour-identical with a
   single window.
4. **The close prompt is not reset on recreate.** `createClosePrompt` latches
   "allowed" after a user-approved close; a window recreated in the brief
   interval before the quit drain completes would therefore not re-ask on its
   first close. I left it alone deliberately: closing the main window now quits
   (item 3), so that interval is the quit itself, and resetting the latch would
   mean changing `close-prompt.ts`, which item 6 asks me not to touch. Flagging
   it rather than changing it.
5. **The quit confirmation lines log even when the prompt is already latched**
   (`quit asked for close confirmation` followed immediately by
   `quit close allowed`). That keeps the wiring to one place; the prompt
   behaviour itself is unchanged.
6. **The MCP confirm dialog is closed with the main window** (item 3 required
   it). That resolves a pending confirm as `deny` exactly as the dialog's own
   `closed` handler already did — the same as the user closing it. No MCP code,
   MCP semantics, timeout, or button behaviour was changed.
7. **Not touched, per item 6:** the close prompt's questions/buttons/timeouts,
   quit-drain semantics, the updater, version/changelog. `close-prompt.ts` and
   `close-guard.ts` have zero changes.
8. **One small change in `openThumbnailOverlayPage` and `installMcpConfirm`**:
   each registers its window with the lifecycle (`windows?.trackAuxiliary`)
   and forgets it on `closed`. No other behaviour changed; when the lifecycle
   is not built the calls are no-ops.

## 7. Commits

On `fix/980-window-lifecycle` (not pushed, no PR):

- `5933863b` — `#980: fix main window lifecycle (clear ref, recreate, close auxiliaries)`
  (`src/main/index.ts`, `src/main/window-lifecycle.ts`, the two new test files,
  and the `collab/WIP.md` claim).
- the commit carrying this report also removes the `collab/WIP.md` row, as the
  brief asks; the coordinator owns the post-merge `collab/HANDOFF.md` entry.
