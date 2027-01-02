# Archive

This tree holds the working papers of finished build waves: briefs, run reports, audits, and one-off design or review records. They stay in the repo for history, out of the root.

## The rule

- The repo root holds only product files, real documentation, and the live collab channel (`collab/`).
- When a wave closes, its paperwork moves here as part of that wave's close-out, in the same PR when practical, otherwise in the immediate follow-up. Briefs and run reports go under `waves/`, design and review records under `design/`, and topical closeout records under a named folder (for example `socket-auth/`).
- Nothing here is referenced by code, scripts, or CI. If a live document cites an archived file, it cites the archive path.

## Contents

- `waves/` — BRIEF-*, RUN-REPORT-*, AUDIT-*, NOTES-* and send-back records from closed waves (123 files, moved 2027-01-02).
- `design/` — one-off design and review records: DESIGN-P3-3.md, FW6-SPLIT-REVIEW.md, MUTATION.md.
- `socket-auth/` — the socket-auth audit and closeout records formerly under `docs/`.
