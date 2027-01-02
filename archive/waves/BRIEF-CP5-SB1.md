# BRIEF — #443 CP-5 SB1: Ember audit fix round

You built CP-5 (branch `clip-pull/cp-5`). The design-mandated independent
Ember audit of the provider/token diff returned **FAIL** with 2 Major and 4
Minor findings (full text: `AUDIT-CP5.md` in the repo root — read it first;
its invariants 1, 2, 3, and 6 were confirmed holding, and the sequential
never-re-create path holds). This send-back fixes the findings. Same rules
as the original brief: do not push, do not open a PR, commit on this branch,
update `RUN-REPORT-CP5.md` with an SB1 section when done.

## Major 1 — download redirects are followed unrestricted (clips.ts)

`downloadClipUrl` checks only the initial URL is https, then follows
redirects anywhere (http downgrade, loopback, private hosts). Real Twitch
download URLs DO redirect to a CDN, so redirects must keep working — but
every hop is validated:

- Fetch with `redirect: "manual"` and follow hops yourself (cap: 5 hops).
- Each hop's `Location` must be an absolute https URL whose host is not
  loopback, link-local, or a private IP literal (cover `localhost`,
  `127.0.0.0/8`, `::1`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16`).
  A hop that fails validation fails the download with a named reason.
- Tests: a redirect chain of https hops succeeds; a hop to http, to
  127.0.0.1, and to a private IP each refuse; too many hops refuses.

## Major 2 — concurrent re-ensure can duplicate creates (service.ts/runner.ts)

Two overlapping `renderFinal` (or `startReview`) invokes for the same run
can both enter the clips phase, both read a map without the tile's clip id,
both create it, and overwrite each other's map writes — duplicating public
clips and orphaning one id. Close it at the runner/service layer (do not
rely on renderer button state):

- A run with a post-step sequence already in flight must not start a
  second one: the concurrent call joins the in-flight sequence (resolves
  with its outcome) or refuses plainly — pick the shape that fits the
  existing controller machinery, and say which you chose.
- The guarantee to pin with a test: two overlapping render invokes →
  the fake provider's create count equals the single-invoke count, and
  the persisted map is consistent (one id per segment).

## Minor 3 — poll provider errors fail the whole step (runner.ts)

A `getClipsById`/`getClipDownloads` error currently propagates, fails the
clips step, and the sequence proceeds to the next step anyway —
contradicting the step's partial-failure-is-a-state contract. Instead:
a poll error marks the affected segment(s) failed with a reason naming
the failure class (e.g. "could not be confirmed — Twitch returned an
error"), the clips step completes with the partial state recorded, and
readiness/approve semantics stay as built. (A create error already
behaves this way; make confirm/download match.)

## Minor 4 — the download transfer is unbounded and unabortable (clips.ts)

The window and cancellation are only checked between polls; a slow or
endless body runs past both and can still mark the segment ready after
the step was cancelled. Thread enforcement INTO the transfer:
`downloadClipUrl` takes the step's abort signal and the segment's window
deadline; the read loop checks both between chunks and aborts the
transfer (deleting the partial file) when either fires. A segment can
only be marked ready by a transfer that completed inside its window
while not aborted. Test with a slow-drip fake body + a short deadline,
and with an abort mid-transfer.

## Minor 5 — persisted `ready` is trusted without revalidation (runner.ts)

On ensure, a segment recorded `ready` whose `localFile` no longer exists
on disk must be re-downloaded (it has a clip id — re-download only,
never re-create) instead of staying ready forever. Test: pre-write a
map with a ready segment, delete its file, ensure → the file is
re-downloaded and the create count stays 0.

## Minor 6 — failure reasons mislabel outcomes (runner.ts)

- A permanent download refusal (non-https URL, redirect validation
  failure) fails the segment immediately with its real reason — no
  full-window retry, and never the "did not finish in time" label.
- An aborted confirm loop does not stamp untouched segments "still
  processing": segments the loop never resolved keep their prior state
  on abort; only a budget expiry stamps the still-processing reason.

## Nits 7–8

- Segment `reason` strings persisted to `clips.json` pass through a
  sanitizer that strips URL-shaped substrings (defense in depth on top
  of the Helix layer's token redaction).
- The clips step detail counts (ready/failed) cover only the current
  picks' segments, not stale segments from earlier pick sets.

## Gates

Same as the original brief: typecheck x2 clean, lint 0 errors, full
suite green apart from the standing waived flakes (name any failure).
Every fix above gets a test; the new tests must fail without their fix
(the coordinator will spot-check). Append an "SB1" section to
`RUN-REPORT-CP5.md`: per-finding disposition, files changed, gate counts.
