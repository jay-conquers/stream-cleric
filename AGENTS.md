# Agents

Read these before editing, in this order:

1. `collab/README.md` (how agents share context).
2. `collab/CONTEXT.md` (standing facts).
3. The newest `collab/HANDOFF.md` entries, then `collab/WIP.md`.

Before coding, add your branch and area to `collab/WIP.md`. If another agent already claimed that area, work elsewhere or ask Jay. Delete your row when the work merges or is abandoned.

After a merged change, add a `collab/HANDOFF.md` entry at the top, using the format that file's header documents.

Gates are in `collab/CONTEXT.md` under **Gates**: `npm run typecheck`, `npm run typecheck:packages`, `npm run lint`, `npm test`. One file: `npm test -- tests/<name>.test.ts`.

Merging pull requests, tagging, and publishing releases are Jay's decisions.

`collab/` stays free of tokens, keys, passwords, and private user data.
