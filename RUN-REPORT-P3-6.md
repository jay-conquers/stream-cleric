# RUN REPORT — P3-6: `proposal.json` durable-write hardening (#583)

- **Branch:** `feat/583-proposal-durable-write`
- **Base commit:** `fb24917` (main tip at the start of the batch)
- **Commits:** `6492674` WIP claim · `7d3fcf6` the lane + contention tests · the commit carrying this report
- **Scope:** `proposal.json` only. No schema, validator, authorship, park, or Decision 33 change.

## 1. Every `proposal.json` writer, verified

The only production code that names `proposal.json` or `proposalPath()` is
`src/main/highlights/proposal.ts`; every writer funnels through its storage
functions. A tree search for `proposalPath`, `HIGHLIGHTS_PROPOSAL_FILE`,
`proposal.json`, and direct `fs` writes found no other production writer.
Tests write `proposal.json` directly as fixtures; those are not app writers.

| Writer | Caller(s) | Before this batch | After this batch |
|---|---|---|---|
| `writeSelectionProposal` | `HighlightsService.landSelection` — pipeline model selection, and agent `highlights_proposal_submit` / `highlights_proposal_revise` for `selection` | Bytes already went through `enqueueDurableWrite`, but the read that built the record ran **outside** any per-file lane. Two writers could both read the same stale file. | The whole read-modify-write runs in the run's proposal lane. |
| `writeTitlingProposal` | `HighlightsService.landTitling` — pipeline model titling, and agent submit/revise for `titling` | Same split: durable bytes, unserialized read. | The whole read-modify-write runs in the run's proposal lane. |
| `clearSelectionProposal` / manual-door save | `HighlightsService.saveSelection` (the app's manual-edit door and `highlights_selection_save`) | The clear itself used the durable write, but the decision read was outside the lane, so a concurrent revision could land between the read and the clear. | `savePicksWithProposalWithdrawal` reads, decides, and withdraws in one turn of the run's proposal lane, then writes `selection.json`. |
| `writeProposal` | No production caller today; exported for a future whole-record writer | Durable write, no read-modify-write of its own. | Runs in the same run's proposal lane, so no future caller can bypass it. |

The rest of the artifact surface is untouched: `readProposal` still answers the
file as it is right now and takes no lane; `parseProposal`, `validateSelectionPicks`,
`validateTitlingLines`, `proposalStamp`, and the `agent` authorship flag are
unchanged.

## 2. The pre-fix split, demonstrated on a pristine base export

The contention test is `tests/highlights-proposal-contention.test.ts`. It was
run against a pristine export of base `fb24917`:

```sh
tmp="$HOME/.cache/p3-6-base-export"
rm -rf "$tmp" && mkdir -p "$tmp"
git archive fb24917 | tar -x -C "$tmp"
cp tests/highlights-proposal-contention.test.ts "$tmp/tests/"
ln -s "$PWD/node_modules" "$tmp/node_modules"
cd "$tmp" && PATH="$HOME/python3.12/bin:$PATH" ./node_modules/.bin/vitest run tests/highlights-proposal-contention.test.ts
```

Exact result on the base writers:

```
❯ tests/highlights-proposal-contention.test.ts (3 tests | 3 failed) 374ms
  ❯ proposal.json two-writer contention (#583) (3)
    × keeps both halves when an agent submits selection while the pipeline lands titles 149ms
    × keeps both halves when an agent submits selection while revising titles 206ms
    × serializes the read-modify-write in the storage writers themselves 17ms

Test Files  1 failed (1)
     Tests  3 failed (3)
```

The three exact lost updates:

1. **Agent submit vs pipeline titles.** The agent's selection half landed; the
   pipeline's titling half was gone:
   `AssertionError: expected undefined to match object { connectionLabel: 'meta', …(4) }`
   at `expect(proposal.titling)`. Both writers had read the same empty file;
   the later write replaced the record with only its own half.
2. **Agent submit vs agent revise.** The new selection landed; the titling
   revision was lost, leaving the first title:
   `expected { connectionLabel: 'Cursor', …(6) } to match object { agent: true, …(2) }`
   with `titles: ["The run, revised"]` expected and `["The run"]` received.
3. **Storage writers directly.** `writeSelectionProposal` and
   `writeTitlingProposal` were started together; the selection half was gone:
   `AssertionError: expected undefined to match object { agent: true, picks: [ { …(2) } ] }`.

Each failure is the residual described in P2-11: the durable lane ordered the
bytes, but not the read that decided what to write.

The same three tests pass on the fixed tree (`3 passed (3)`), repeated five
consecutive runs.

## 3. The lane as applied

`src/main/highlights/proposal.ts` now has one lane per resolved proposal file,
the same pattern `src/main/highlights/awaiting.ts` uses for the awaiting-agent
park:

- `inProposalLane(runDir, change)` chains one change for a run's proposal file
  behind the previous change. A failed change rejects for its caller and lets
  the next change run. The lane is dropped when empty. Different runs do not
  wait on each other.
- `writeSelectionProposal` and `writeTitlingProposal` read the current file and
  write the merged record inside that lane.
- `clearSelectionProposal` and `writeProposal` also run inside it.
- `writeProposalNow` / `clearSelectionProposalNow` are the unlocked internals,
  used only while the lane is already held, so there is no re-entrant wait.
- `savePicksWithProposalWithdrawal` carries the manual door's read, decision,
  and withdrawal as one lane turn, then runs the caller's `selection.json`
  save. The old order is preserved: the author's claim is withdrawn before the
  new picks land, and a save that keeps the proposal's picks writes no
  proposal.
- `samePicks` moved from `service.ts` to `proposal.ts` with identical logic.

No file bytes changed shape. The file is still `version: 1` with the same
`selection` / `titling` halves, same validators, same author stamps, same
`agent: true` marker. The park mechanics are untouched. Decision 33's recorded
manual-door status is untouched.

## 4. Judgment calls

1. **The missing piece was the read, not the write.** Every writer already
   called `enqueueDurableWrite`, so “route through the lane” could not mean
   “start writing durably.” The P2-11 residual is a read-modify-write race: two
   writers read the same old record before either durable write lands. The fix
   therefore serializes the read and the write together.
2. **Per-run, not global.** The lane is keyed by the resolved `proposal.json`
   path, mirroring `awaiting.ts`. Different runs never block each other.
3. **The manual door was included.** `saveSelection` is a proposal writer
   because it can withdraw the selection half. Leaving its decision read
   outside the lane would leave a smaller version of the same race, so
   `savePicksWithProposalWithdrawal` moves the decision and the withdrawal into
   one turn without changing the write order or the no-op case.
4. **`writeProposal` was serialized too**, even though there is no production
   caller today, so a future whole-record writer cannot reintroduce the race.
5. **No new generic durable-write API.** The lane helper lives in
   `proposal.ts`, matching the established local pattern in `awaiting.ts`
   instead of widening the shared module.
6. **Test determinism.** The two service-level tests hold proposal writes for
   40 ms so both writers reach their read on the pre-fix code. On the fixed
   code the second read waits for the first write, which is exactly the
   property under test. The storage-level test observes every state the writer
   exposes and checks each one parses.
7. **No stop condition triggered.** Every discovered writer could ride the lane
   without a caller-visible behavior change.

## 5. Gates (final tree, `~/python3.12/bin` first on PATH)

- `npm run typecheck` — clean.
- `npm run typecheck:packages` — clean.
- `npm run lint` — exit 0, **0 errors / 134 warnings** (baseline 134; the cap is
  136 and the brief's limit is 135).
- `npm test` — **276 test files passed / 276; 2,905 tests passed / 2,905;
  0 failed; 0 skipped** (38.29 s). `tests/rvc-helper.test.ts` passed under
  python3.12 and the waived `tests/widget-registry.test.ts` browser test passed
  on this run.
- **Load-flake note.** Repeated confirmation runs on this loaded host hit
  three of the repository's existing load-sensitive tests: a
  `tests/rvc-runtime.test.ts` 20 s download-progress timeout, a
  `tests/character-voices.test.ts` 4 s preview fallback, and an
  `tests/mcp-highlights-agent.test.ts` teardown `ENOTEMPTY` while removing a
  temp folder. None touches this diff. Each passes in isolation (`rvc-runtime`
  28/28; `character-voices` + `mcp-highlights-agent` 92/92). A four-worker full
  run passed **2,904 / 2,905**, with the only failure the waived
  `tests/widget-registry.test.ts` browser timeout.
- Targeted proposal suites — `tests/highlights-proposal-contention.test.ts`,
  `tests/mcp-highlights-agent.test.ts`, `tests/highlights-model.test.ts`, and
  `tests/highlights-selection-ipc.test.ts`: **88 passed / 88**.
