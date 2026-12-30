# SENDBACK — Phase 2, Wave 2.1 (bot): E2 reader-failure threshold

One ruling from the coordinator's audit of `wave/phase2-21-bot-identity`.
Everything else in the run passed audit (A3a, A3b, E4, and the rest of E2,
including the API-fallback precedence and the desk reader's
not-yet-reported window). Change only what this note says.

## The ruling

`connectionHeld()` in `packages/bot/src/platform/youtube-adapter.ts`
currently treats **any** outstanding reader failure as not-connected:

```ts
return readerAttached && this.readerFailures === 0;
```

The brief's case 3 says "a page reader in a failed state **per the adapter's
existing failure tracking**". The adapter's own failure tracking defines the
reader as failed at `YOUTUBE_READER_FAILURES_BEFORE_API` consecutive
failures — that constant is literally the point where the adapter itself
concludes the reader has failed and spends quota on the API fallback. Below
that threshold a failed poll is a transient the reader retries on its next
poll; flipping the desk's connection state to "not connected" for one
transient 429 while chat is still flowing would mislead in the opposite
direction from the old always-true bug.

## The change

- In `connectionHeld()`, the reader branch becomes: attached **and**
  `this.readerFailures < YOUTUBE_READER_FAILURES_BEFORE_API` (use the
  existing constant, do not hardcode 3). Update the method's doc comment to
  say the reader counts as failed at the adapter's existing fallback
  threshold.
- Adjust the E2 tests to the ruled semantics: a reader below the threshold
  (e.g. one recorded failure, none since cleared) still reports connected;
  a reader at/above the threshold reports not connected. Keep the other E2
  tests as they are, including the API-fallback precedence test.
- Amend `RUN-REPORT-W21-BOT.md` §3: record the ruling (coordinator picked
  the adapter's fallback threshold over any-failure), replacing the
  threshold-choice discussion with the decided semantics.

## Gates

Re-run and report exact results: `npm run typecheck`,
`npm run typecheck:packages`, `npm run lint`, and the bot test files this
wave touched plus the platform/session suites (`tests/phase2-w21-bot-identity.test.ts`,
`tests/bot-platforms.test.ts`, `tests/youtube-reader.test.ts`,
`tests/twitch-session.test.ts`, `tests/bot-http-api.test.ts`). If any other
test in the full suite asserted the old any-failure semantics, run the full
`npm test` and report it. Commit as a new WIP commit on the same branch. Do
not push, do not open a PR.
