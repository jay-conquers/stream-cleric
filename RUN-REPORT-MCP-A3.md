# Run report — #974 `highlights_publish` as a Guarded MCP tool

Branch `feat/974-highlights-publish` (off main `f48e2e91`). Not pushed, no PR.
Brief: `BRIEF-MCP-A3.md`. Nothing below `publishRun` was touched.

## What shipped

`highlights_publish` is a Guarded / Highlights tool that takes one `runId` and
calls `HighlightsService.publishRun` through the desk seam — the same method the
in-app publish button reaches via `app:highlights-publish`. Every precondition
(run exists, no in-flight publish, review transitions through `publish`, the
rendered reel file, the connected and allowed YouTube provider) belongs to the
service and is inherited. The tool layer adds **no** state check of its own;
the service's refusals surface verbatim as tool errors.

### Registration sites touched

| File | What |
|---|---|
| `src/shared/mcp-tools.ts` | `"highlights_publish"` added to `GUARDED_TOOL_NAMES`, after `highlights_export`. |
| `src/shared/mcp-policy.ts` | `highlights_publish: "highlights"` in `GUARDED_CATEGORY`; `{ tool: "highlights_publish"; runId: string }` added to the `McpCall` union beside `highlights_export`; `planHighlightsRunTool`'s tool union and its `planKnown` dispatch chain extended; a confirm-sentence case added. |
| `src/main/mcp-server.ts` | `WRITE_DESCRIPTIONS` entry; confirm-detail case (names the run by `sourceName`, the sibling group); `priorState` before row (review audit row); `resultingState` after row (the review the service returned, `published`); `dispatch` → `must(desk.publishHighlightRun, "Highlights is still starting.")(call.runId)`; `publicResult` formatting. No preflight case was added — that is deliberate (see below). |
| `src/shared/mcp.ts` | `MCP_ACT_WARNING` now names `publish` in the highlights list (`…/export/publish`). |
| `docs/design/mcp-server.md` | New `highlights_publish` row in the Guarded tool table; catalog counts paragraph updated to the real current counts (38 Read / 8 Local / 31 Live / 49 Guarded — 126, plus 2 Ask tools, 12 resources) with the intermediate `#633` sentence marked as then-current; the quoted act-warning copy updated; the warning's change history appended. |
| `README.md` | The guarded-families sentence now says "export, and publish"; the catalog count line moved to 38 / 8 / 31 / 49. |
| `tests/mcp-highlights-publish.test.ts` | New suite (12 tests). |
| `tests/mcp-policy.test.ts` | New named registration test; the `highlights` category list used by the placement test gains the tool. |
| `tests/mcp.test.ts` | Catalog counts 48→49 guarded, 125→126 total; the counts test also reads `README.md` and `docs/design/mcp-server.md` and builds the expected strings from the class lists, so a tool added without moving either document fails; act-warning phrase list gains `publish` and follows the Shield connective trim. |
| `tests/mcp-fuzz.test.ts` | `VALID_RAW` base shape, `ID_FIELD` id field, and the sorted `WRITE_TOOLS` list. |

### The input schema

Write tools register with `anyArgs` (`src/main/mcp-server.ts:901-911`), so there
is no per-tool JSON schema to add: the planner is the allowlist. `highlights_publish`
uses the existing `planHighlightsRunTool` (strict `runId`-only allowlist, `safeId`
shape check, "That run could not be found." when absent), the same one `highlights_export`
uses, so a path-shaped id or any extra key is refused as "That call is refused."

### No state check in the server, on purpose

`highlights_export` has a preflight case because its destination is a setting
worth refusing before the dialog. Publish's preconditions are all inside
`publishRun`, and the brief requires that they not be mirrored. So `preflight`
has no `highlights_publish` case; a call whose run is a draft reaches the desk,
the dialog is shown, and the service's own "Render the reel before publishing."
is what the caller gets. A test pins that (`adds no state check of its own`).

### Result formatting

`{ ok: true, review }` with the review redacted by the existing
`redactHighlightsReview`, plus any `thumbnailError`, `metadataNote`, or
`vodTitleNote` the service returned, scrubbed and capped at 300. The app shows a
thumbnail failure beside the published state; dropping it here would turn a
partial failure into a silent success.

## Strings shipped

**Tool description** (`src/main/mcp-server.ts`, `WRITE_DESCRIPTIONS`):

> Publish a highlights run: upload its rendered reel to YouTube through your own connected account and apply the VOD title and thumbnails you chose. Only a rendered run can be published, and the video posts publicly. Confirmed in the app unless this token opts out.

**Confirm sentence** (`src/shared/mcp-policy.ts`):

> Cursor wants to publish the highlights run "stream.mp4" to YouTube. The video posts publicly on your channel.

**Desk-unavailable message** (`must(...)`): `Highlights is still starting.` —
the same sentence export and every sibling highlights tool uses.

## Red → green evidence

Base state: the tool did not exist. The new/updated tests were run first:

```
npx vitest run tests/mcp-highlights-publish.test.ts tests/mcp-policy.test.ts \
  tests/mcp.test.ts tests/mcp-fuzz.test.ts
```

**Red — 17 failed / 227 passed (244):**

- `tests/mcp-highlights-publish.test.ts` — 12/12 failed, each with
  `Tool highlights_publish not found` (the tool is absent from `tools/list`).
- `tests/mcp-policy.test.ts` — `registers highlights_publish under the highlights
  grant…` (`expected […47] to include 'highlights_publish'`) and `places every
  guarded tool in exactly one of the nine categories…` (missing from the
  highlights list).
- `tests/mcp.test.ts` — counts (`expected … to have a length of 49 but got 48`).
- `tests/mcp-fuzz.test.ts` — 3 failures: the enumeration list is short by one,
  and the id-field / oversized-id loops never see the tool.

**Green after implementation:**

```
tests/mcp-highlights-publish.test.ts tests/mcp-policy.test.ts tests/mcp.test.ts tests/mcp-fuzz.test.ts
→ 4 files passed, 244 tests passed
```

## Gates

| Gate | Result |
|---|---|
| `npx vitest run tests/mcp-highlights-publish.test.ts tests/mcp-policy.test.ts tests/mcp-service.test.ts tests/mcp-confirm.test.ts tests/mcp-fuzz.test.ts` | **5 files, 165 tests passed** |
| the same five plus `tests/mcp.test.ts`, `tests/mcp-settings.test.ts`, `tests/mcp-write.test.ts`, `tests/fw7-claims-scrubbing.test.ts` | **9 files, 383 tests passed** |
| `npm run typecheck` | clean |
| `npm run typecheck:packages` | clean |
| `npm run lint` | exit 0, **0 errors, 136 warnings** — exactly the ratchet ceiling; no new warning from this change |
| `npm test` (full suite) | **396 files: 395 passed, 1 failed; 4,653 tests: 4,652 passed, 1 failed.** The one failure is `tests/rvc-runtime.test.ts` › "surfaces received and total bytes from the runtime while downloading" at 20,010 ms — the standing waived macOS download-progress timeout recorded in `collab/HANDOFF.md` (v0.47.1 entry), unrelated to MCP |

## Constraints checked

- **Not changed:** `src/main/highlights/service.ts`, `src/main/assistant-desk.ts`,
  `src/main/mcp-service.ts`, `src/main/ipc/highlights.ts`,
  `src/renderer/components/HighlightsView.tsx` — `git diff` on all five is empty.
  No new settings, no new IPC, no change to the in-app publish button.
- **Desk seam:** `publishHighlightRun` was already declared on `McpReadDesk`
  (`mcp-server.ts:329`), already forwarded by `McpService` (`mcp-service.ts:224`),
  and already implemented by the assistant desk (`assistant-desk.ts:269`), so no
  compile error forced an edit there.
- **No separate hosted/control-plane registry:** the only MCP surface is
  `src/main/mcp-server.ts` (`buildServer` over `visibleToolNames`), wired once by
  `Runtime` through `McpService`; `GUARDED_TOOL_NAMES` is the single registry.
  Nothing else lists MCP tools, so nothing else needed the entry, and no separate
  hosted list exists to leave alone.

## One judgment: the act-without-asking warning

`MCP_ACT_WARNING` (`src/shared/mcp.ts`) is held to 600 characters and every
segment is pinned by `tests/mcp.test.ts`. Its own design note says the sentence
"is read again whenever a tool is added", so publish was named there:
`…/export/publish` (+8). The room came from two connective trims that keep every
power named — dropping the connective "toggle" before `Shield` (the Shield power
is still named by its own word, the same move P3-7 made with "change") and
writing `marker/panic` as one slash pair. It lands at exactly 600 characters, and
no power the sentence named before was dropped. If Jay would rather keep
"toggle Shield", the eight characters have to come from another named power, and
that is a copy call for him.

## Notes for the audit

- The catalog counts in `docs/design/mcp-server.md` were stale before this change
  (they said 47 guarded / 120 total while the code held 48 / 125). The paragraph
  now states the code's real counts; the historical sentences are kept and marked
  as then-current rather than rewritten.
