# BRIEF CLEANUP-PR3 — Dashboard layout editor: mirrored Chat position buttons (#911)

Repo: jay-conquers/stream-cleric, checkout ~/cleanup-911-917 (Mac), branch `fix/dashboard-directional` (create it from main @ 3376fdb).
Small, surgical PR. This brief is self-contained; the code facts were verified against this checkout.

Environment: `export PATH="$HOME/python3.12/bin:$HOME/node-v22.14.0-darwin-arm64/bin:$PATH"` before any npm command.

## The defect

In the Dashboard layout editor (`src/renderer/components/DashboardView.tsx`, the Chat position toggle at ~lines 680–700), the pair renders in this order:

1. A button labelled **Right** (`aria-pressed={chatSide === "right"}`, onClick sets the chat side to "right") — rendered FIRST, i.e. on the left.
2. A button labelled **Left** (`aria-pressed={chatSide === "left"}`, onClick sets "left") — rendered SECOND, i.e. on the right.

Each button sits on the opposite side from the position it selects. Jay's screenshot (Dec 28, 2026) shows `Chat: [Right] [Left]`.

## Fix

- Swap the render order so the pair reads **[Left] [Right]** — the Left button on the left, the Right button on the right. Each button keeps its own label, `aria-pressed` condition, and onClick handler; only the order changes. Do not change the layout state shape, `setDashboardChatSide`, or any styling beyond what the order swap needs.

## Audit (required, and report the result in your summary)

- Search the Dashboard layout editor surface — `DashboardView.tsx` and any component it renders for layout editing — for every other directional pair: left/right, top/bottom, up/down, start/end, or icon-arrow pairs where the control's screen position should match its meaning.
- Fix any pair that is mirrored the same way, with the same minimal order swap.
- If the Chat pair is the only one, say exactly that in your summary ("audited X, Y, Z — no other directional pairs found"). The coordinator verified beforehand that a Left/Right grep of DashboardView.tsx shows only the Chat pair, so a claim of "no others" must name what you searched.

## Tests

- `tests/dashboard.test.ts` is the existing test home — check whether it renders or snapshots this editor region. If it does, update/add an assertion that the Chat position pair renders Left before Right in document order. The new assertion must FAIL on the unfixed source.
- If the existing harness cannot reach this component, say so in your summary rather than forcing a brittle test; the coordinator will verify the order from the diff.

## Gates before you finish

- `npm run typecheck` clean; `npm run lint` no new warnings.
- Focused test: `tests/dashboard.test.ts` if touched.
- Commit on `fix/dashboard-directional`. Do NOT push, do NOT open a PR.

## Must-nots

- No other Dashboard behaviour changes. No settings shape changes. No restyling.
