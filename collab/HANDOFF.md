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
