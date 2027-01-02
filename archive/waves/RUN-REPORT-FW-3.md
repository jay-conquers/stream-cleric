# RUN REPORT — FW-3: Highlights integrity, approval freezes the thumbnail artifact (#611)

- **Model:** DeepSeek V4.1 Flash via OpenCode (`ollama-cloud/deepseek-v4.1-flash`)
- **Branch:** `fix/611-thumbnail-state-gate`, cut from `d443181` (current `main` tip)
- **Base commit:** `d443181` (pristine export used for the fail-on-base evidence)
- **Session:** `ses_d5636a691ffeLiP4boFBaYmZXs`
- **Not done by instruction:** no push, no PR, no edit to `collab/HANDOFF.md`.

---

## The fix

`highlights_thumbnail_generate` accepted any review state. The MCP preflight checked
only that the review loaded and that picks existed; the service checked only that the
review loaded and picks existed, then rendered and overwrote both option JPGs and
spread the existing review (preserving `approved` / `rendered`). A second generate
after D4 approval therefore replaced the streamer's approved thumbnails.

Generation is now refused unless the run's review is `draft` or `in-review`.
`draft` / `in-review` generation behaves exactly as before. No state was added and
no transition changed.

---

## Gate placement and the precedent it follows

The sibling review mutations keep their state rule in **both** places:

- the MCP preflight (`highlightsPreflight` in `src/main/mcp-server.ts`) refuses
  before any confirmation dialog, and
- the service enforces the same rule where it mutates the run (`transitionReview`
  for start/approve/reject/render; a direct `state` check for export).

`highlights_export` is the closest precedent for a **non-transition artifact
mutation**: it checks `rendered` in the preflight and checks it again in
`exportRun` before copying. Thumbnail generation is the same kind of action —
it rewrites artifacts rather than moving the state machine — so the gate was put
in the same two places, in the same shape:

- `src/main/mcp-server.ts` — the `highlights_thumbnail_generate` preflight case now
  refuses unless `prepared.review.state` is `draft` or `in-review`, before the
  picks check and before the dialog.
- `src/main/highlights/service.ts` — `generateThumbnails` reads `review.json` at
  entry and refuses before rendering either JPG or writing `review.json`.

Refusal message, in the established voice of
"The picks can only be changed before the review starts.":

> The thumbnails can only be generated before the review is approved.

The gate is an entry check, matching the sibling preflight/service checks. No
locking or transactional render was added: the brief scoped the change to the
state gate and forbids changing the D4 state machine, and no sibling mutation
serializes against a concurrent state write either.

---

## Fail-on-base evidence

The regression suite was written first and run against the pristine base code
(the branch held only the `collab/WIP.md` claim commit; no source change):

```
 ❯ tests/highlights-thumbnail-state-gate.test.ts (4 tests | 2 failed) 133ms
   ❯ highlights thumbnail generation freezes at approval (#611) (4)
     × refuses a second generate once the run is rendered, leaving the approved artifact untouched
     × refuses a second generate once the run is approved, leaving the approved artifact untouched
     ✓ still generates thumbnails in draft
     ✓ still generates thumbnails in review

 Test Files  1 failed (1)
      Tests  2 failed | 2 passed (4)
```

Both refusal tests fail because the base **resolves instead of rejecting**:

```
AssertionError: promise resolved "{ runId: 'run-1', …(7) }" instead of rejecting
Received: {
  state: "rendered",
  reelTitleLine: "HOSTILE REPLACEMENT",
  vodTitleLine: "UNAPPROVED LINE",
  chosenThumbnail: "option-a", …
}
```

The `approved` case shows the same result with `state: "approved"`. The two
controls (draft, in-review) pass on base and on the branch.

After the fix, the same suite is **4/4 passing**; the preflight-specific refusal is
pinned in `tests/mcp-highlights-suite.test.ts` for both `approved` and `rendered`,
including the exact message and "no dialog, no service call".

---

## Files changed

- `collab/WIP.md` — the claim row (first commit on the branch).
- `src/main/highlights/service.ts` — entry state gate in `generateThumbnails`.
- `src/main/mcp-server.ts` — preflight gate and the state-check comment block.
- `tests/highlights-thumbnail-state-gate.test.ts` — new regression suite (4 tests:
  rendered refusal, approved refusal, draft control, in-review control).
- `tests/mcp-highlights-suite.test.ts` — the pinned preflight state matrix now
  accepts `draft` / `in-review` only, plus a dedicated refusal-message test.
- `RUN-REPORT-FW-3.md` — this report.

No change to export, the review state machine, sentences, Settings, grants, or tools.

---

## Gate results (pinned `~/python3.12/bin` + `~/node-v22.14.0-darwin-arm64/bin` first on `PATH`)

| Gate | Result |
|---|---|
| `npm run typecheck` | **clean**, exit 0 |
| `npm run typecheck:packages` | **clean**, exit 0 |
| `npm run lint` | **0 errors / 134 warnings**, exit 0 |
| lint vs. base `d443181` | base also **0 errors / 134 warnings** — no new warnings |
| `npm test` (final tree) | **285 files passed / 285; 3,049 tests passed / 3,049** |

Full-suite disclosure:

- An earlier full run on the fix tree passed **3,048 / 3,049**; the only failure was
  the standing waived macOS flake `tests/widget-registry.test.ts` ("checks, reviews,
  and confirms from the library in a browser", 30 s Puppeteer timeout).
- A second full run on the final tree passed **3,048 / 3,049**; the only failure was
  `tests/character-voices.test.ts` ("previews an unsaved pitch without saving it…"),
  an untouched timing test. It passed **3/3** isolated runs at **29/29** each.
- The final full run passed **3,049 / 3,049** with no failures.

---

## Judgment calls

1. **Dual placement (preflight + service).** The probe drives the service directly,
   so the invariant must live in `generateThumbnails`. The preflight check prevents
   a known-ineligible call from reaching a confirmation dialog, which is how export
   and the review actions already behave. Both checks use the same state predicate
   and message.
2. **Message wording.** "The thumbnails can only be generated before the review is
   approved." names the action and the boundary (`approved`), in the same shape as
   the picks/titles refusals. It covers both `approved` and `rendered`.
3. **The `approved` fixture.** `approve()` moves to `rendered` on a successful render;
   a failed final render is the only path that leaves the durable state at
   `approved`. The test starts the review and then writes that state back — exactly
   the durable state a failed render leaves — so the gate is exercised without
   simulating a render failure. This is fixture setup only; the production path is
   untouched.
4. **`chooseThumbnail` was not changed.** The finding and the brief scope the fix to
   generation; choosing an existing option is not the sibling bypass at issue.
5. **No D4 change.** No new state, no transition tweak, no weakening of the approval
   gate; this closes the sibling-tool path around it.
