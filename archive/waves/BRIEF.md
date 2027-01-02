# Brief — Issue #350: ZIP64 support in the safe-archive inspector

Repo: jay-conquers/stream-cleric, branch `fix/zip64-archive-support`.
Read `AGENTS.md` and the `collab/` files first (already claimed in WIP.md).

## Problem

`listZipFile` in `src/shared/safe-archive.ts` refuses every archive whose tail
carries a ZIP64 end-of-central-directory locator (signature `0x07064b50` in the
20 bytes before the classic EOCD) with "That archive is too large."
PyTorch's `torch.save` writes ZIP64 EOCD structures routinely, even for small
archives — the real-world case is a 55 MB, 461-entry RVC voice model, far
under the 500 MB cap, which the app flags "Unsafe format" / "over the size
limit" and refuses to preview. Python's zipfile reads the same file fine.

## Change 1 — `src/shared/safe-archive.ts`, `listZipFile`

Support ZIP64 end-of-central-directory structures:

- If the 20 bytes immediately before the classic EOCD are a ZIP64 locator
  (signature `0x07064b50`), read the ZIP64 EOCD offset from the locator
  (unsigned 64-bit LE at locator + 8).
- Read the ZIP64 EOCD record from the file at that offset (minimum 56 bytes,
  signature `0x06064b50`). Take the true values from it: total entry count
  (64-bit at record + 32), central-directory size (record + 40), and
  central-directory offset (record + 48). These replace the classic EOCD's
  count / centralSize / centralOffset for everything that follows.
- A locator whose record is out of range, truncated, or has the wrong
  signature is a corrupt archive: return "That archive is not a valid zip
  file." Do not fall back to the classic fields, and do not call it a size
  problem. A 64-bit value above `Number.MAX_SAFE_INTEGER` may be refused as
  "That archive is too large."
- Apply the EXISTING caps unchanged to the resolved values: count against
  `limits.maxEntries` ("That archive has too many files."), centralSize
  against `ZIP_CENTRAL_MAX`, and centralOffset/centralSize against the file
  size (violations keep their current error strings).
- No locator → the classic path, byte-for-byte behavior unchanged.
- Update the doc comment above `listZipFile` (it currently says Zip64 is
  refused).

## Change 2 — `src/shared/safe-archive.ts`, `parseCentral`

Honor per-entry ZIP64 extra fields:

- Also read `diskStart` (UInt16 at cursor + 34).
- Walk the entry's extra field (starts at cursor + 46 + nameLength, length
  extraLength) as blocks of (headerId UInt16, dataSize UInt16, data).
  For block `0x0001` (ZIP64), consume unsigned 64-bit LE values in this
  exact order, each present ONLY when its 32-bit counterpart is saturated:
  uncompressed size (if uncompressed == 0xFFFFFFFF), compressed size
  (if compressed == 0xFFFFFFFF), local header offset
  (if localOffset == 0xFFFFFFFF), then a 4-byte disk number
  (if diskStart == 0xFFFF — consume the bytes; the value is unused).
- Substitute the resolved values into the entry. Remove the current blanket
  refusal on saturated compressed/uncompressed; instead, a saturated field
  whose ZIP64 extra block is missing or too short is a corrupt archive:
  "That archive is not a valid zip file." A saturated localOffset with no
  extra data is likewise invalid.
- Bounds-check every read against the extra field's own range; malformed
  extras must produce the invalid-zip error, never a thrown exception
  (Buffer's readBigUInt64LE throws out of range — guard lengths first).
- The resolved uncompressed values feed the existing maxUncompressed
  running total exactly as before (directory entries excluded, as today).

## Change 3 — `readZipMember`

No signature change. It consumes `ZipEntryInfo`, which now carries resolved
64-bit values, and it already derives the data start from the LOCAL header's
own name/extra lengths, so ZIP64 entries read correctly. Verify this by test
(below); do not restructure the function.

## Change 4 — error-message correctness in `src/main/tts/character-voices.ts`

`pthProblem` maps listZipFile's "That archive is too large." to "This file
is over the size limit." After Changes 1–2, no format refusal may still
produce that string: the remaining "too large" paths are genuine cap
breaches (file size, uncompressed-sum). Audit the paths; expect NO code
change in this file. If you find a remaining format refusal mislabeled as a
size problem, fix only that mapping and call it out in your summary.

## Tests — new file `tests/safe-archive.test.ts`

There is no dedicated suite for this module yet (tests/tts-delivery.test.ts
covers only `extractArchive`). Create one in the repo's vitest style
(`import { describe, expect, it } from "vitest"`, temp dirs via
fs.mkdtempSync under os.tmpdir(), cleanup after). Build fixtures by hand
with Buffer assembly — a small helper that emits stored (method 0) zips:
local headers + central directory + optional ZIP64 EOCD + locator + classic
EOCD, with knobs for saturated classic fields and per-entry ZIP64 extras.
Do NOT copy any real .pth model into the repo.

Cover at least:

1. ZIP64 EOCD archive: classic count/central-size/central-offset saturated
   (0xFFFF / 0xFFFFFFFF), real values only in the ZIP64 record; two stored
   entries. `listZipFile` returns both with correct names, sizes, offsets;
   `readZipMember` returns the exact payload bytes of each.
2. PyTorch-style archive: classic fields NOT saturated, ZIP64 EOCD +
   locator present with agreeing values → lists correctly.
3. Per-entry ZIP64 extra field: a central entry with compressed,
   uncompressed, and localOffset saturated and a 0x0001 extra carrying the
   real values (classic EOCD only, no ZIP64 EOCD) → resolved correctly and
   `readZipMember` returns the payload.
4. Over-cap ZIP64 refusals: ZIP64 record declaring an entry count above
   maxEntries → "That archive has too many files."; a resolved
   uncompressed sum above maxUncompressed → "That archive is too large."
5. Malformed: locator present but the ZIP64 EOCD signature is wrong →
   "That archive is not a valid zip file." (and specifically NOT
   "That archive is too large.").
6. A plain classic zip still lists and reads exactly as before.

## Out of scope

- `readZip` / `readZipLocal` (the in-memory path) — do not touch.
- `src/main/tts/rvc-archive.ts` — do not touch.
- No new dependencies. No behavior change for non-ZIP64 archives.
- Match the file's existing style and reuse its exact error strings.

## Gates (must all pass when you finish)

- `npm run typecheck` and `npm run typecheck:packages` — clean.
- `npm run lint` — 0 errors, warnings ≤ 136 (baseline 134; add none).
- `npm test -- tests/safe-archive.test.ts` — green. (The coordinator runs
  the full suite afterwards.)

When done, print a short summary: files changed, how each test case is
built, and anything you found that deviates from this brief.
