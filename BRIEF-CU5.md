# BRIEF CU5 — #934 content-start boundary (Flash)

Repo: ~/cleanup-wave-20261229, branch `fix/934-content-start` off main AFTER CU3 (#938) merges (both touch the picking pipeline; coordinator sequences). Read issue #934 in full.

## Implement fix direction 3 (both layers)
1. **Observed boundary when available**: where the app can know the real stream/content start for a run (investigate what session/recorder data exists — session signals beside recordings, recorder metadata), use it as the pipeline's content-start: nothing before it is eligible for scan/shortlist/proposal.
2. **Configurable lead-in skip as fallback**: a per-run (and/or settings) lead-in duration, in seconds, skipped at the head of the recording when no observed boundary exists. Default 0 (no behaviour change for existing flows). If a new persisted setting is introduced, it joins the sanitizer allowlist in the same change and is traced end-to-end (control → IPC → store → reload) with a proving test.
3. The boundary applies to BOTH picking paths (script shortlist and LLM proposal): the transcript/timeline handed to the model starts at content-start, or the prompt + validation exclude pre-boundary spans — choose the mechanism that makes pre-boundary picks impossible, not merely discouraged, and say which you chose and why in the report.
4. Log the boundary used (source: observed/configured/none, value) in the run record — diagnosability bar.

## Acceptance fixture
Run 6ab8783d (Dec 29): Pick 1 (0:26–1:58, Starting Soon pool playback) must be excluded; the other five genuine picks untouched. Encode as tests with a fixture-shaped run (head segment marked pre-boundary; candidates/proposals overlapping it are excluded; spans after it unchanged). The coordinator will additionally verify against the real run data on the Arch PC if the run files are still present.

## Tests + gates
Boundary applied in both paths; configured lead-in persisted end-to-end if added; no-boundary runs behave exactly as today. Full suite + typecheck. Commit; do NOT push/open PR.

## Must-nots
Do not hardcode a nonzero default skip. Do not drop transcript data — exclusion is by eligibility, the transcript artifact stays whole. Do not touch the render path.
