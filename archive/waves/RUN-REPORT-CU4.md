# RUN REPORT — CU4: #929 designer placement + #930 top panel side only

Branch `feat/929-designer-placement`, off main `df593f7` (#934 merge).
Commits: `a9fb748` (feature + tests), `38a45f8` (real-frame top-band render test).
Not pushed, no PR opened.

Frame/encircle mode and irregular-shape image fills from #930 were **not built**
or guessed — they stay parked for Jay's ruling, as instructed.

---

## What changed, per issue

### #929 — precise placement

**Model / sanitizer — `src/shared/thumbnail-style.ts`**

- New 3×3 anchor grid: `ANCHOR_POSITIONS` (`top-left` … `bottom-right`),
  `LOGO_ANCHOR_SPACES` (`canvas` / `panel`) and the flat `LOGO_ANCHORS`
  (18 values, `panel-top-center` included) with `logoAnchorSpace()` and
  `logoAnchorPosition()` helpers.
- `ThumbnailLogoStyle` gains `anchor: LogoAnchor | null`, `offsetX`, `offsetY`.
  `ThumbnailLineStyle` gains `offsetX`, `offsetY`. Offsets clamp to ±1000
  (`OFFSET_LIMIT`).
- Defaults are `anchor: null`, offsets `0`, so a newly-built profile is the
  legacy profile.
- Sanitizer upconversion is tolerant: a missing new field keeps the base
  value, an explicit `null` anchor clears placement, an unknown anchor string
  falls back to the base (legacy corner for old profiles). Unknown keys still
  never survive.

**Generator — `src/shared/thumbnail-overlay-spec.ts`**

- `anchorRect()` (exported) resolves a grid cell against any box, keeping the
  existing `inset` from every edge the cell touches and centring centre cells.
- Logo placement: a `panel-*` anchor resolves against the panel box **when that
  format's panel is on**, and falls back to the same cell on the canvas when it
  is off. Logo size is capped to the chosen box so a large logo cannot overflow
  a band. A `canvas-*` anchor uses the canvas; `anchor: null` runs the original
  corner code untouched. Offsets apply to both paths.
- Text lines: offsets apply to every line position (bottom-left stack, top, and
  panel), defaulting to 0.
- Panel text lock (the #929 comment): `fitStack()` fits the panel text block to
  the panel inner rect on **both** axes — per-line width fitting as before, then
  the whole stack is scaled down and re-wrapped until the combined height fits
  (floor `MIN_TEXT_SIZE`). Each panel text op is clamped inside the inner rect
  on both axes (so nudges cannot leave it) and carries the panel rectangle as a
  hard `clip`. A block that cannot fit even at the floor is still clipped: the
  backstop, not silent spill. Non-panel text is not clipped and not clamped, so
  its pre-change rendering is untouched.

**Executor — `src/overlay/thumbnail-page.ts`**

- Text ops honour `clip` with `save()` → `rect()`/`clip()` → draw → `restore()`.

**Designer UI — `src/renderer/components/settings/HighlightsSection.tsx`**

- Logo group: new “Exact placement” select (Corner / On the canvas / In the
  panel optgroups over the full grid) plus “Nudge across / Nudge down (pixels)”
  inputs, disabled until a logo file is chosen.
- Both line blocks get “Nudge across / Nudge down (pixels)” inputs, disabled
  with the line.
- Panel side picker gains “Top band”, with all four labels kept in one map.
- `src/renderer/styles.css`: two-column row for the offset inputs.
- Live preview: the draft (including offsets and anchor) is already part of the
  preview key, so a nudge re-renders through the existing debounced loop; a new
  designer test proves the second preview call.

### #930 — top panel side only

- `PANEL_SIDES` is now `["left", "right", "top", "bottom"]`; the sanitizer picks
  it up through the existing `oneOf`.
- Generator: the top band is full-width at the canvas top with the same
  `PANEL_BOTTOM_FRACTION` height as the bottom band; its divider sits on the
  inner (bottom) edge, mirroring the bottom band. `panelInnerRect` is now the
  general inset of the panel box, so all four sides share one rule.
- Designer side picker and preview support it; a real browser+ffmpeg test
  renders a top-band VOD JPEG from a real frame and logo.
- New proving tests cover sanitizing `top`, geometry/divider, panel text
  containment/clip in the band, `panel-top-center` logo against the band, and
  in-bounds geometry for every side.

### Additive discipline / settings surface

- No new top-level Settings keys were added, so there is nothing new to add to
  the settings/patch allowlist or the MCP settings exclusion — the new fields
  live inside the existing `thumbnailStyle` slice and pass through its
  sanitizer. No changes to bundled fonts or the legacy (no-profile) render path.

---

## Legacy-profile identity proof

- Before editing, I captured the base generator's exact op list for
  `recreationProfile()` (pixel font, right panel, panel text, corner logo) in
  both formats from `df593f7`, using a throwaway capture test that was deleted
  afterwards. That literal is frozen in `tests/thumbnail-placement-929.test.ts`
  as `BASE_OPS`.
- The identity test feeds a **pre-change-shaped JSON profile** (no `anchor`, no
  `offsetX`/`offsetY` keys) through `sanitizeThumbnailStyleProfile`, builds the
  ops with the same measure stub used to capture the golden, normalises only the
  new `clip` field to `null`, and expects exact equality with `BASE_OPS` for
  both `reel` and `vod`.
- It also asserts the upconversion result: `logo.anchor === null`, logo and line
  offsets `0`, and that the upconverted logo/lines equal a profile built with
  the new fields at their declared defaults. The legacy corner logo rect is
  pinned, and the shipped presets are pinned to their original `right` side.
- This identity test is **green on the base commit** (it uses no post-change
  API), which is the intended proof: the base pixels and the new pixels are the
  same list.

---

## Existing tests changed (and why)

1. `tests/thumbnail-style.test.ts`
   - The “unknown enum” sanitizer fixture used `side: "top"` as its invalid
     example. `top` is now a valid side, so the fixture uses `side: "diagonal"`
     and still asserts the `"right"` fallback — the intent is preserved.
   - The expected sanitized `logo` and `reel.lines.title` objects now include the
     new fields (`anchor: null`, `offsetX: 0`, `offsetY: 0`). No assertion was
     relaxed.
2. `tests/thumbnail-overlay-spec.test.ts`
   - Its local `line()` test builder now supplies `offsetX: 0, offsetY: 0`
     because the interface requires them. No assertion changed.
3. `tests/helpers/thumbnail-profiles.ts` (test support, not an assertion)
   - `recreationProfile()` literals gain `anchor: null`, `offsetX: 0`,
     `offsetY: 0` so the helper still expresses a complete profile.
4. `tests/thumbnail-generator.test.ts`
   - Existing tests untouched; one new real-frame test added for the top band.
5. `tests/highlights-thumbnail-designer.test.ts`
   - Existing tests untouched; three new tests added (top side save, anchor +
     nudges save, offset-triggered preview re-render).

No existing test was deleted, skipped, or loosened.

---

## New proving tests with red-on-base evidence

New files:

- `tests/thumbnail-placement-929.test.ts` — identity/upconversion, anchor
  resolution against the panel box (including panel top-centre), canvas
  anchors, panel-off fallback, per-format panels, logo/text offsets,
  sanitizer clamping, the 18-value grid and `anchorRect` cell maths.
- `tests/thumbnail-panel-text-lock-929.test.ts` — height shrink for an
  over-tall block, unchanged geometry when it already fits, clamp of nudges on
  both axes, panel clip on all four sides, clip backstop when even
  `MIN_TEXT_SIZE` overflows, `clip: null` for non-panel text.
- `tests/thumbnail-top-panel-930.test.ts` — `top` in `PANEL_SIDES` and the
  sanitizer, band rect mirrors the bottom band, divider on the inner edge, text
  containment/clip in the top band, `panel-top-center` logo in the band,
  in-bounds geometry for every side, presets still on `right`.
- Additions inside existing files: three designer UI tests, one preview-sanitizer
  test (anchor + offsets survive the preview IPC rebuild), and one real
  browser+ffmpeg top-band generation test.

**Red-on-base run** (source files reverted to `df593f7`, tests kept):

```
git checkout df593f7 -- src/shared/thumbnail-style.ts \
  src/shared/thumbnail-overlay-spec.ts src/overlay/thumbnail-page.ts \
  src/renderer/components/settings/HighlightsSection.tsx src/renderer/styles.css
npx vitest run tests/thumbnail-placement-929.test.ts \
  tests/thumbnail-panel-text-lock-929.test.ts \
  tests/thumbnail-top-panel-930.test.ts \
  tests/highlights-thumbnail-designer.test.ts tests/thumbnail-style.test.ts
```

Result: **5 files failed; 29 failed / 23 passed.** Breakdown: 11 placement
(anchor helpers/fields absent), 9 panel-lock (no height fit, no clip), 5 top
side (top rejected/ignored), 3 designer UI (controls absent), 1 thumbnail-style
(sanitizer expectations). The one placement test that is green on base is the
frozen-base-op identity test — by design, as the identity proof. The two green
top-panel tests are the in-bounds geometry loop (base only iterates the three
old sides) and the preset-side pin.

The preview-sanitizer test added afterwards was checked the same way (source
reverted to `df593f7`, test kept):

```
npx vitest run tests/highlights-thumbnail-preview.test.ts -t "placement anchor"
→ 1 failed | 4 skipped
   AssertionError: expected undefined to be 'panel-top-center'
```

After restoring the branch sources the same command is green (see gates).

No red-on-base claim is made for the real-render top-band smoke test: it still
produces a valid JPEG on base (the side is silently ignored), so it is
end-to-end coverage, not the discriminating proof — the spec tests are.

---

## Gates run (exact commands, exact results)

| Command | Result |
| --- | --- |
| `npm run typecheck` | exit 0, clean (run twice; final run after the last test addition) |
| `npm run typecheck:packages` | exit 0, clean |
| `npm run lint` | exit 0, **0 errors / 134 warnings** (ratchet 136) |
| `npm test` (final) | exit 0, **4,291 passed / 0 failed**, 358 files |

An earlier full-suite run hit the standing macOS flake
`tests/rvc-runtime.test.ts > base model checklist and setup states > surfaces
received and total bytes from the runtime while downloading`
(`TestTimeoutError: 20000ms`); it passes in isolation and the final full run was
entirely green, so the flake signature and the waiver stand:

```
npx vitest run tests/rvc-runtime.test.ts -t "surfaces received and total bytes"
→ 1 passed | 27 skipped
```

Targeted runs while building:

- `npx vitest run tests/thumbnail-placement-929.test.ts tests/thumbnail-panel-text-lock-929.test.ts tests/thumbnail-top-panel-930.test.ts` → 29 passed.
- `npx vitest run tests/thumbnail-generator.test.ts` → 3 passed, none skipped
  (real Chrome + ffmpeg, including the new top-band render and the legacy
  byte/pixel identity test).
- `npx vitest run` over the eight thumbnail-related files → 75 passed at that
  stage; designer additions and the generator addition are included in the
  final full-suite numbers above.

Working tree after the run: only the five untracked `BRIEF-CU*.md` files plus
this report, which is committed with the bookkeeping; feature work is committed
on `feat/929-designer-placement`.
