# Mutation testing

Mutation testing asks whether the suite notices small, deliberate bugs ("mutants"). StrykerJS rewrites one piece of logic at a time and reruns tests; a surviving mutant marks a gap in the tests.

## Scope

`stryker.config.json` mutates `src/shared/**/*.ts` plus `src/main/tts/builtin-queue.ts`. Shared code is cross-app pure logic, and `builtin-queue.ts` is a self-contained queue with no filesystem, process, network, or audio side effects. The rest of `src/main/tts` is excluded: `client.ts`, `speak.ts`, `delivery.ts`, `piper-pool.ts`, `builtin.ts`, and the RVC/card/settings modules spawn processes, touch disk, or drive audio, so mutating them would be slow and flaky, not informative.

## Running it

`npm run test:mutation` runs it locally; the **Mutation tests** workflow (`workflow_dispatch` only) runs it from the Actions tab. It is not a CI gate: no pull-request trigger and no failing threshold. Reports land in `reports/mutation/` (HTML and JSON) and upload as a workflow artifact.

`vitest.mutation.config.ts` excludes source-pinning and browser tests that instrumentation breaks. `tsconfigFile` names a nonexistent file because TypeScript 7 lacks the parser API Stryker's tsconfig preprocessor calls; the real tsconfig has no `extends`/`references`, so no rewriting is needed.

Note: Stryker dry runs leave sandbox copies under .stryker-tmp/ (gitignored). Delete .stryker-tmp/ before running the normal test suite — tests/legacy-names.test.ts scans the tree and will flag the sandbox copies.
