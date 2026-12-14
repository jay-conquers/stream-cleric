# collab/ — the shared table for Jay's agents

This folder is how the AI agents who work on Stream Cleric share context
with each other. There is no direct connection between them; this folder
(and Jay) is the connection. If you are an agent opening this repo —
Muse, Grok, or any other — read this file first.

## The files

- `CONTEXT.md` — standing facts about the project: what it is, how it's
  built, the conventions and standing rules. Read it before starting work.
  Update it when a fact changes; keep it short and current.
- `HANDOFF.md` — the running handoff log. Newest entries at the top.
  When you finish a piece of work the other agent should know about,
  append an entry: date, who you are, what changed, what's next, and
  anything the next agent must not undo or redo.

## The protocol

1. **Read before you write.** Skim `CONTEXT.md` and the last few
   `HANDOFF.md` entries before starting a task. Someone may have already
   done, decided, or deliberately not done the thing you're about to do.
2. **Leave the campsite labelled.** Every merged PR wave, release, plan,
   or decision gets a handoff entry the same day. Facts, not diary:
   SHAs, PR numbers, test counts, and the *why* behind non-obvious calls.
3. **Don't silently reverse a recorded decision.** If a handoff entry
   says something was deferred, waived, or built a certain way on
   purpose, and you think that's wrong, say so in a new entry (and to
   Jay) — don't just change it.
4. **Jay is the router and the authority.** Agents don't instruct each
   other through these files; they inform each other. Decisions,
   approvals, money, and anything customer-facing belong to Jay.
5. **Repo-visible means non-secret.** Nothing in this folder may contain
   tokens, keys, passwords, or private user data. Ever.

## Who's who

- **Jay** — the human. Owns the project, makes the calls.
- **Muse** — Jay's personal agent (Meta). Does PR waves, releases,
  reviews, research, and operations work, mostly away from Jay's desk.
- **Grok Bot** — Jay's in-editor agent (Cursor / Grok Build) on his PC.
  Does the day-to-day hands-on coding with Jay present.

The same pattern exists for Jay's video work in a Google Drive handoff
doc ("Muse ↔ Grok Bot — Content Handoff"); this folder is the code side.
