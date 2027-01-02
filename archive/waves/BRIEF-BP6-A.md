# BP6-A brief — Quotes as a Commands sub-view (R23, umbrella issue #719)

**Branch:** create `bot-phase6/quotes` from `main` (tip `16eba9a`). Commit WIP at milestones on that branch (include this brief and your run report in the commit). Do NOT push, do NOT open a PR (the coordinator audits, gates, and PRs). Do NOT cut a release.

**Source of the ask:** Bot Section Redo Phase 6, item R23, decision D8(a) (Jay, approved Dec 24, 2026): Quotes live as a sub-view of Bot → Commands, alongside Default/Custom. The quotes management UI already exists — this is a move, not a build.

## Current state (verified by the coordinator on 16eba9a — build on it, don't re-derive)

- `src/renderer/components/BotView.tsx`: `type CommandView = "custom" | "default"` (~line 113) with a views list (~line 116: Custom, then Default) rendered as a sub-view switcher; state is `const [commandView, setCommandView] = useState<CommandView>("custom")` (~line 398). Sub-view content renders conditionally on `commandView` (see ~line 998). The sub-view is NOT persisted anywhere — it is component state; keep it that way.
- The quotes UI is `<BotLibrary part="quotes" ... />`, rendered **stacked inside the Commands tab panel** (~line 1387, after the hooks editor), with props: state, busy, run, setError, shoutout, setShoutout, quoteImport, setQuoteImport, blockedWords, filtersReady, enabledIds. The section it renders carries `data-testid="bot-quotes"` (`src/renderer/components/bot-library.tsx` ~line 625) and contains the full management UI: quote list, per-quote delete, add form, JSON import box. Cap 500 and storage live in the bot package — untouched by this batch.
- The first-run checklist's step ④ calls `setCommandView("custom")` — unchanged.
- `SafetyRail.tsx` renders BotLibrary only with part="moderation" — it does not render quotes. Verify this still holds and state it in your run report.

## Deliverables

1. Extend `CommandView` with `"quotes"` and add `{ id: "quotes", label: "Quotes" }` to the sub-view list, after Default (order: Custom / Default / Quotes).
2. Move the `<BotLibrary part="quotes" ... />` render: it renders **only when `commandView === "quotes"`**, in the same conditional flow where the Default/Custom sub-view content renders, with exactly the same props as today. Delete the old stacked render from the Commands panel. After the change there is exactly one quotes UI in the app, reached via the Quotes sub-view, and `data-testid="bot-quotes"` is preserved.
3. Nothing else changes: `bot-library.tsx` is not modified; quote storage, caps, chat-side `!quote` behavior, and all other tabs/sub-views are untouched.

## Tests

- Find the existing tests that cover the quotes section / BotView rendering (search `tests/` for `bot-quotes` and quote-list assertions). Update them to select the Quotes sub-view first (follow how existing tests switch to the Default sub-view) before asserting on the quotes UI.
- Add a proving test: with the Custom (or Default) sub-view active, the quotes section is not rendered; after switching to Quotes, it renders with its list and add form. This test must fail on the old tree (the coordinator will spot-check).
- Do not weaken or delete quote-behavior assertions — they move with the UI.

## Must-nots

- Do not rename the sub-view ids `custom`/`default`, do not change the default sub-view (`custom`), do not persist the sub-view anywhere new.
- Do not touch `bot-library.tsx`, the bot package, or any settings shape.
- No new dependencies. Follow existing code style.

## Gates (run before you finish; report results honestly in the run report)

`npm run typecheck`, `npm run typecheck:packages`, `npm run lint`, `npm test` — all in the checkout. Baseline on main `16eba9a`: typecheck ×2 clean, lint 0 errors (warnings exist), suite 3,420 tests with two known load-dependent flakes (widget-registry browser timeout, rvc-runtime download-progress timeout). Name any failing test that is not one of those two.

## Run report

Finish with `RUN-REPORT-BP6-A.md` in the checkout root: files changed, test updates made, gate results, the SafetyRail verification, and anything deliberately left out.
