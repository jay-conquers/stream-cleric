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
