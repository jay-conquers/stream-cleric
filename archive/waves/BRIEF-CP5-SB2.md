# BRIEF — #443 CP-5 SB2: second Ember-verification fix round

You are fixing the remaining findings from the independent verification of
the CP-5 SB1 fix round (full text: `AUDIT-CP5-SB1.md` in the repo root —
read it first; it marks Minors 3 and 5 FIXED — do not touch those paths).
Branch `clip-pull/cp-5` is checked out. Do not push, do not open a PR,
commit on this branch, and append an "SB2" section to `RUN-REPORT-CP5.md`
when done. Every fix gets a test that fails without it.

## Fix 1 — redirect/initial-URL host validation, comprehensively (clips.ts)

`isRestrictedDownloadHost` still admits local/private targets, and the
initial download URL is never host-validated. Rewrite the validation as
one function applied to the INITIAL url and to EVERY redirect hop:

- Normalize: lowercase; strip ALL trailing dots; unwrap IPv6 brackets.
- Block the name `localhost` and any host ending in `.localhost`.
- IPv4 literals: block 0.0.0.0/8, 127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12,
  192.168.0.0/16, 169.254.0.0/16.
- IPv6 literals: parse the hextets (the URL parser canonicalizes forms
  like `[::ffff:127.0.0.1]` to `[::ffff:7f00:1]` — handle the canonical
  form). Block: `::` (unspecified), `::1`, fe80::/10 (link-local),
  fc00::/7 (unique-local, fc00–fdff), and IPv4-mapped addresses
  (`::ffff:<v4>` in either dotted or canonical hextet form) by applying
  the IPv4 rules to the embedded address. An IPv6 literal you cannot
  parse into hextets is refused, not allowed.
- Tests must cover the audit's probed bypasses as refusals:
  `[::ffff:127.0.0.1]`, `[::ffff:169.254.169.254]`, `0.0.0.0`, `[::]`,
  `[fd00::1]`, `sub.localhost`, `127.0.0.1..`, plus the initial URL in
  loopback form. Legitimate public https hosts still pass.

## Fix 2 — cross-sequence joins must not drop work (runner.ts)

`runPostSequence`'s in-flight map is keyed by runId only, so a
`renderFinal` arriving during an in-flight `startReview` sequence joins
it and the render never runs. Change the semantics: sequences for the
same run SERIALIZE. A call whose sequence is identical to the in-flight
one still joins it (same promise — the SB1 dedupe test must keep
passing); a call with a DIFFERENT sequence chains after the in-flight
sequence settles, then runs its own steps. No two sequences for a run
ever execute concurrently (the SB1 no-duplicate-create guarantee must
hold across mixed sequences too). Clean up the bookkeeping on all
settle paths; no leaked entries after success, failure, or abort.
Tests: renderFinal issued during an in-flight startReview → both
sequences complete, render's steps ran, create count equals the
single-sequence count; the SB1 same-sequence join test unchanged.

## Fix 3 — transfer enforcement windows (clips.ts + runner.ts)

- Pass the abort signal into the fetch call itself, so an abort during
  a pending fetch rejects promptly.
- A stalled `reader.read()` must not outlive the abort or the window
  deadline: wire the signal and a deadline timer to cancel the reader;
  on either, the transfer fails as aborted/expired and the partial file
  is deleted (the SB1 behavior once a chunk boundary is reached — extend
  it to the pending-read case).
- After the transfer, recheck abort + deadline BEFORE the probe, and
  again after the probe await, before any segment is stamped `ready`;
  the helper likewise rechecks after its final read before renaming
  into place. An abort or expiry at any of these points leaves the
  segment not-ready with the honest reason.
- Tests: abort during a never-resolving fetch; abort during a stalled
  read; abort landing during the probe → segment not ready.

## Fix 4 — the two nits

- Poll-error catches (confirm/download) do not stamp segments `failed`
  when the step has been aborted: check the abort state in the catch
  and leave the segments' states untouched on abort.
- A persisted `ready` record with no `localFile` (or no `clipId`) is
  not trusted: readiness derivation requires both, and the ensure path
  resets such a record (to `confirmed` when it has a clip id, else to
  `failed` with a named reason) instead of only handling the
  file-deleted case.

## Gates

Typecheck x2 clean, lint 0 errors, full suite green apart from the
standing waived flakes (widget-registry browser timeout, rvc-runtime
download-progress) — name any failure. The clips test files must pass
repeatedly, including under the full suite.
