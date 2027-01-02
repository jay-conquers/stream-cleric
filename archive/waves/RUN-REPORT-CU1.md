# RUN REPORT — BRIEF CU1 (#936 thumbnails.set endpoint)

Branch: `fix/936-thumbnail-upload-endpoint` (off main `4c86833`, v0.47.3 area).
Not pushed, no PR opened. Coordinator audits and merges.

## What changed

One URL, in one function, plus its proving test.

- `src/shared/platform/youtube-upload.ts` — `YoutubeUploadClient.setThumbnail()`
  now builds `https://www.googleapis.com/upload/youtube/v3/thumbnails/set`
  instead of `https://www.googleapis.com/youtube/v3/thumbnails/set`. The
  media-upload host is the only host that accepts a raw image body; the plain
  data host only serves JSON. A two-line comment records why. Everything else
  in the function is byte-identical: `Authorization: Bearer <token>`,
  `Content-Type: <image content type>`, the raw `Uint8Array` body, the
  `videoId` query param, the 60 s timeout, the quota charge, and the error
  surfacing (`YouTube refused the thumbnail (HTTP <status>): <detail>`,
  including the #917 reason parsing and `redact`).
- `tests/youtube-upload.test.ts` — new test
  "posts thumbnails.set to the media-upload host, never the plain data host (#936)"
  in the existing `youtube upload client` block. It drives a fake fetch,
  captures the URL, method, content type and body, and asserts the **exact**
  request URL `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=video-936`
  plus `POST`, `image/jpeg`, and the passed-through bytes
  `[0xff, 0xd8, 0xff, 0x00]`.

No other endpoint touched. No retry-logic change (#917 behaviour intact). No
refactors. `grep` confirms line 195 was the only place the thumbnail URL was
built.

Commits on the branch:

- `12536f6` chore(collab): claim `fix/936-thumbnail-upload-endpoint` in WIP
- `a70c254` fix(youtube): send thumbnails.set to the media-upload host (#936)
  (2 files, +32 −1)

## Proving test, and the evidence it fails on the unfixed code

Test written first and run against the unfixed source:

```
$ npm test -- tests/youtube-upload.test.ts

 ❯ tests/youtube-upload.test.ts (23 tests | 1 failed) 26ms
   ❯ youtube upload client (17)
     × posts thumbnails.set to the media-upload host, never the plain data host (#936)

 FAIL  tests/youtube-upload.test.ts > youtube upload client > posts thumbnails.set to the media-upload host, never the plain data host (#936)
AssertionError: expected 'https://www.googleapis.com/youtube/v3…' to be 'https://www.googleapis.com/upload/you…' // Object.is equality

Expected: "https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=video-936"
Received: "https://www.googleapis.com/youtube/v3/thumbnails/set?videoId=video-936"
```

After the one-line URL change:

```
$ npm test -- tests/youtube-upload.test.ts

 Test Files  1 passed (1)
      Tests  23 passed (23)
```

The rest of the file is unchanged, so the existing coverage still holds: the
videoId/content-type/bytes/50-unit quota test, and the #917 refusal-reason
test both still pass.

## Gates (exact commands and results)

| Command | Result |
| --- | --- |
| `npm run typecheck` | exit 0, no output (clean) |
| `npm run typecheck:packages` | exit 0, no output (clean) |
| `npm run lint` (`oxlint --max-warnings 136`) | exit 0 — **134 warnings, 0 errors** (under the 136 ratchet; no new warnings) |
| `npm test` (`vitest run`) | exit 1 — **4,234 passed / 1 failed** (353 files: 352 passed, 1 failed) |
| `npm test -- tests/youtube-upload.test.ts` | exit 0 — 23/23 passed |

The single full-suite failure is the standing waived macOS flake, not this
change:

```
× checks, reviews, and confirms from the library in a browser 31144ms
FAIL tests/widget-registry.test.ts > widget registries > checks, reviews, and confirms from the library in a browser
TimeoutError: Waiting failed: 30000ms exceeded
  ❯ tests/widget-registry.test.ts:380:18
```

`collab/CONTEXT.md` → **Standing rules → macOS CI flake** waives exactly this
test ("checks, reviews, and confirms from the library in a browser",
30,000 ms Puppeteer timeout, macOS runners). Same file untouched by this
branch.

## Collab bookkeeping

- `collab/WIP.md`: claimed the branch before coding; row notes the overlap
  with the older, unmerged `fix/publish-thumbnails` claim on the same two
  files (that claim covers #912/#916/#917 and is awaiting coordinator merge).
  This branch changes only the thumbnail URL string and adds a test — it does
  not touch the retry/reason code that claim owns. Row left in place because
  the work is not merged yet.
- No `collab/HANDOFF.md` entry: the repo protocol asks for one after a
  **merged** change, and merging here is the coordinator's decision. That
  entry belongs at merge time.
- No push, no PR, no tag, per the brief and `AGENTS.md`.
