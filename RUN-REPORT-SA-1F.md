# RUN-REPORT-SA-1F — Ember audit fixes for the SA-1 ticket core

Branch `sa/1f-audit-fixes` (from `main` @ `d5d1399`). Not pushed, no PR, no
release. Spec: `SA1-EMBER-AUDIT.md` (verdict PASS WITH FIXES, no Blockers);
the audit's §§2–3 were read before touching code, and its copy now lives at
`docs/design/socket-auth-ember-audit-sa1.md` (audit of record, committed with
the batch).

All six required items plus the audit's four cheap should-fixes landed. No
Blockers existed, so nothing here re-architects the ticket core — each change
is a bounded fix plus a regression pin.

---

## Item 1 — Rotation write queue (audit F1 + F8, Major)

`src/main/overlay-auth.ts`.

The queue contract, in one paragraph: every write to `overlay-auth.json` —
the constructor's initial persist and each `rotate()` — is one serialized
unit chained onto a single `writing` promise with `this.writing.then(run,
run)`. The value `this.writing` is then advanced to a promise that swallows
the rejection, while the returned `result` rejects for that unit's caller
only. A rejected unit therefore settles exactly the caller that awaited it:
it rejects that `rotate()` call, leaves the in-memory secret, signing key,
and signer untouched (the swap trio sits after the awaited write, so it never
runs on failure — fail-closed), and does not poison the queue, so later
units still run. `rotate()` runs the whole generate → persist → swap cycle
as a single unit, so concurrent rotates serialize and cannot interleave
persist and swap (last-writer-wins on disk and in memory, both calls
resolve). A `persisted` flag tracks whether the current root has ever
reached disk; the constructor sets it only on a successful initial persist,
logs one secret-free warning on failure, and the next `rotate()` unit first
persists the *current* secret before writing its replacement — so a restart
never silently churns to a different root once a persist has succeeded.

- `signingKey()` now returns `Buffer.from(this.key)` (the F9 should-fix,
  folded in here since it touches the same file).
- `OverlayAuthStore` takes an optional `OverlayAuthLog` (`warn` only) so the
  initial-persist warning has somewhere to go; `runtime-core.ts` passes
  `this.log`. Default is a silent sink, so the existing `new OverlayAuthStore(dir)`
  callers (tests) are unchanged.

Tests (3): a forced write failure rejects `rotate()` with the in-memory key
unchanged, then a second `rotate()` succeeds and a fresh store over the same
dir loads the rotated root; a forced initial-persist failure logs a
secret-free warning and the next rotate recovers (persist-current-first) with
the rotated root persisted; two concurrent `rotate()` calls both resolve and
the final root is the second (last-queued) call's secret. The
`setDurablePerformer` seam (`src/shared/durable-write.ts`) is the injection
point; it is reset to the real writer in `afterEach`.

## Item 2 — Unknown claims rejected (audit F5)

`validateClaims` in `src/main/overlay-tickets.ts` now returns `null` for any
payload object carrying a key outside the allowlist
`{v, scp, exp, preset, layout, ed, aud, inst, conn}`. Decision: **reject**
(the audit's recommendation), matching design §3's "anything else →
malformed → 401". The rejection runs before the per-field checks, so a
misspelled binding from a future minter fails loudly instead of vanishing.

Pinned by the claim-validation matrix's "extra unknown claim" case (below).

## Item 3 — Canonical ticket encoding (audit F6)

`verifyToken` in `src/main/overlay-tickets.ts`, before any decode/HMAC:
the whole token is capped at `TOKEN_MAX_LENGTH = 1024` (rejected longer
first), the signature segment must match `^[A-Za-z0-9_-]{43}$`, and the
payload segment must match `^[A-Za-z0-9_-]+$`.

Tests (2): padded (`=`/`==`), whitespace-bearing, and standard-alphabet
(`-`→`+`, `_`→`/`) renderings of a valid signature are rejected with 401;
an over-length (well-shaped) token is rejected before any HMAC work.

## Item 4 — Prose log scrubbing at the two server catches (audit F7)

`src/shared/redact.ts` gains `redactProse`, which runs `redactUrl` (so a
whole-URL message still reduces to host+path exactly as before) and then
scrubs the shapes `redactUrl`'s fallback left intact: bare `v1.<…>` ticket
tokens (`v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}`) and `ticket=` / `key=` /
`doc=` query-parameter values. The two `server.ts` catches (:364, :399) now
log `redactProse(...)` instead of `redactUrl(...)`. No existing `redact.ts`
consumer changed; `redact-text` and `redact-deep` suites stay green.

Tests: four `redactProse` unit cases in `tests/redact-text.test.ts` (prose
carrying a ticket+key URL, a bare ticket, a `doc=` value, and a whole URL
reduced to host+path), plus the canary's error-log path (Item 6) which
plants a real ticket + key in a thrown error message and asserts both are
gone from `Logger.lines` and the log file.

## Item 5 — Side-door + claim-validation test matrix (audit F2 + F3)

In `tests/overlay-socket-auth.test.ts`.

- **Side doors** (3 tests): all four routes — `/overlay/alerts/done`,
  `/overlay/alerts/log`, `/overlay/alerts/connection`, and
  `/overlay/shoutout-clip/done` — are hit with a wrong-scope (valid chat)
  ticket, an expired alerts ticket, and a bad-signature ticket, each
  asserting 401 + `{error:"Unauthorized"}` and no state change (queue
  unchanged, no stale latch, no log line). Valid-alerts-header behavior is
  pinned for `/log` (204 + stale latch + log line), `/connection` (204 + info
  line), and the shoutout DONE route (204) — today only `/done` was pinned.
  A push-refreshed alerts ticket presented to a side door after the initial
  ticket's expiry is admitted (204). The shoutout DONE route is exercised
  through a real `ShoutoutClips` instance.
- **`validateClaims` matrix** (1 test, 11 signed-token cases, 401 each):
  `ed: 2`, `ed: "1"`, 129-char `preset`, 129-char `layout` (the "one other
  string claim"), unknown `scp`, `v: 2`, `exp` as a string, `exp = 1e999`
  (JSON `Infinity`), missing `exp`, a non-object payload, and an extra
  unknown claim (pins Item 2's reject decision). All are minted as
  validly-signed tokens via a `rawToken` helper (raw payload text + HMAC) so
  the malformed shapes reach validation rather than dying at the signature.

## Item 6 — Stronger pins (audit F4 + §3 table)

- **Canary**: plants an actually minted ticket and the store's root secret,
  drives auth success + two failure shapes + one error-log path (a
  `/planted` route that throws an error interpolating
  `?key=<secret>&ticket=<ticket>`), and asserts neither string appears in
  `Logger.lines` **or** in a real log file (the `Logger` is constructed with
  a real file, flushed, and read back).
- **Rotation at upgrade**: after `rotate()`, a ticket minted under the old
  root is 401 at upgrade and a ticket minted under the new root is admitted.
- **Push-refresh**: the refreshed ticket preserves the original
  `preset`/`layout`/`ed` bindings and the frame's `scope` field matches the
  client's scope.

## Should-fixes (audit §4 tail — all landed)

- `signingKey()` returns a copy (`Buffer.from(this.key)`).
- The claims path trims `layout` (`server.ts` claims branch), matching the
  flag-off path.
- The `acceptUpgrade` socket whitelist is derived from `PATH_SCOPE`
  (`!scope` → 404) instead of a duplicated literal list; behavior identical,
  and the existing whitelist test stays green.
- Failed-ticket attempts: the `Logger` exposes `info`/`warn`/`error` only —
  **no debug level** — so per design §5 ("counted/debug-logged, never
  error-logged") the code stays silent, and the coordinator should amend §5's
  wording in the design doc (per the brief's instruction).

## Not addressed (out of scope, for the record)

The remaining audit `F10` grouped nits were **not** in this batch's should-fix
list and are left as-is: the 401 timing shapes differing by failure kind
(no oracle, audit §1.3), `mint()`/`mintSocketTicket`/`mintDocTicket` being
unvalidated (internal callers only), the `pushRefresh`-after-`dropAllClients`
sub-millisecond close-lag window, and the authenticated alerts-page raw
`overlayHash`/`jobId` log extras. Also left as-is (not requested): the F1
"related narrow window" where `writeAtomically` chmods *after* rename, so a
post-rename chmod failure would leave the new secret on disk with the old key
in memory — that is a `durable-write.ts` ordering property, not a rotation
queue defect, and Item 1 as scoped did not touch the durable lane.

## Verification

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, 134 warnings (baseline unchanged).
- `npm test` — **3210 passed / 3211** across 296 files. The single failure is
  the standing waived `tests/widget-registry.test.ts` browser timeout
  (`TimeoutError: Waiting failed: 30000ms exceeded`); the `rvc-runtime`
  download-progress flake did not occur this run.
- Targeted: `tests/overlay-socket-auth.test.ts` now 28/28 (16 existing + 12
  new), stable across three consecutive runs; `redact-text` + `redact-deep`
  25/25 (with the 4 new `redactProse` cases).

## Audit reproduction / disagreements

Nothing to flag as a disagreement. The audit's six findings were reproduced
from §§2–3 and fixed as described. Two reproductions worth naming: (a) the
base64url leniency behind F6 was confirmed — the pre-fix decoder accepted the
padded/whitespace/standard-alphabet forms, so the new shape regexes are the
fix; (b) the F1 queue-poisoning shape (`writing.then(onFulfilled)` only) was
confirmed by reading `overlay-auth.ts:86–90` pre-fix, and the replacement
(`then(run, run)` plus a swallowing tail) is exercised by the first-write
failure and concurrent-rotate tests. The `1e999` claim is produced via the
`rawToken` helper (raw `{"exp":1e999}` payload text), because
`JSON.stringify` of `Infinity` would emit `null` and not exercise the finite
check.

---

## CI finding (run 51731708000) — send-back 1

The #674 merge CI (ubuntu Coverage gates) failed
`tests/fw6-overlay-desktop.test.ts > "redacts chat and keeps chat/delete/clear
on the /ws aliases only"` with `ENOENT: no such file or directory, chmod
'<dir>/overlay-auth.json.<pid>.tmp'`. Typecheck, lint, the regular Test step,
and the other platform jobs were green; this was not a documented flake.

### Mechanism (in my words)

`writeAtomically` named its temp file `` `${file}.${process.pid}.tmp` `` —
unique per **process**, not per **write**. Two overlapping writes to the same
target therefore share one temp path. The first call's `rename` removes the
temp out from under the second, whose `chmod(tmp)` then throws ENOENT — the
exact CI signature — and worse interleavings let one writer truncate or rename
the other's fsynced bytes. The durable-write lane serializes same-file writes
that go *through* it, but `writeAtomically` is a shared export and its own
contract has to be safe under concurrency.

The CI trigger in fw6 was the companion race: the test's `afterEach` stops the
servers and `fs.rmSync`s the runtime dir while `OverlayAuthStore`'s
fire-and-forget initial persist (from the `RuntimeCore` constructor) can still
be in flight — coverage slows the fs chain — so the dir deletion removes the
temp mid-write and the rejection surfaces as the failure. In production the
data dir is never deleted under a running app and the store swallows its
constructor rejection, but the write must not corrupt a sibling write, and the
harness must not delete dirs under in-flight writes.

### Verdict

Product defect in `writeAtomically`'s tmp naming, triggered in CI by the
teardown race. Two fixes: a unique tmp per write (product), and a
flush-before-rm in the fw6 teardown (harness).

### Fix 1 — unique tmp per write

`src/shared/durable-write.ts`: `writeAtomically` now names its temp
`` `${file}.${process.pid}.${counter}.${randomBytes(6)}.tmp` `` — a per-process
counter plus a random suffix, same directory, same `.tmp` extension. No other
behavior change: write → fsync → close → chmod → rename-with-retry → chmod
order is unchanged, and the rename retry lane is untouched.

### Fix 2 — deterministic regression test (red/green verified)

`tests/durable-write.test.ts` adds `describe("concurrent atomic writes to one
target")` with a fake `DiskOps` over a virtual file set whose `chmod` throws
ENOENT for an unknown path and whose `rename` moves bytes between paths. The
first `chmod` parks until released, so two `writeAtomically` calls for the SAME
target interleave deterministically: writer A pauses after close, writer B runs
to completion (its rename removes B's temp), A resumes.

- **Red (pre-fix):** with the pid-only name temporarily restored, the test
  fails exactly as CI did — writer A's `chmod` throws `ENOENT: no such file or
  directory` (B's rename removed the shared temp). Verified by running the
  suite against the reverted line, then restoring it.
- **Green (fixed):** with the unique name, both calls resolve, no ENOENT, and
  the final file content is exactly one writer's complete payload (A renames
  last, so A's full payload wins deterministically — never a truncated or
  interleaved mix).

### Fix 3 — fw6 teardown ordering

`tests/fw6-overlay-desktop.test.ts`'s `afterEach` now `await
flushDurableWrites()` after stopping engines/servers and before the `fs.rmSync`
loop, so no persist is in flight when the dirs are deleted. The rejection is
not caught — at that point the dirs still exist, so a rejection is a real write
failure and fails loudly.

**Files touched for Fix 3:** `tests/fw6-overlay-desktop.test.ts` only.

**Near-miss deliberately left:** `tests/overlay-socket-auth.test.ts` constructs
`OverlayAuthStore` directly (not `RuntimeCore`) over mkdtemp dirs and `rmSync`s
them in teardown without a flush, so it does not match the exact
"mkdtemp + RuntimeCore + rmSync" pattern and was left as-is. No other test file
imports `RuntimeCore`.

### Verification (this send-back)

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, 134 warnings (baseline unchanged).
- Targeted: `durable-write` + `fw6-overlay-desktop` + `overlay-socket-auth`
  47/47.
- `npm test` — **3210 passed / 3212** across 296 files. The two failures are
  both standing waived flakes: `widget-registry` browser timeout
  (`TimeoutError: Waiting failed: 30000ms exceeded`) and `rvc-runtime`
  download-progress timeout (`Test timed out in 20000ms`). Nothing else failed.
