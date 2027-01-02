# RUN REPORT — Phase 5, Wave 5D: bot portal PWA installability + tap-target polish

- **Branch:** `wave/phase5d-portal-pwa`, from `main` at `6a1831a3` (Wave 5B merged).
- **WIP commit:** `14024d75` (implementation, assets, tests, WIP claim).
- **Scope:** `packages/bot` plus tests and the collab board; not pushed, no PR.
- **Brief:** `BRIEF-PHASE5D-PORTAL.md`.

## Routes added

All four are public: they are matched before the `/portal/api/*` session gate and
before the `/api/*` bot-key gate, so a browser can fetch them before login.

| Route | Status | Content type | Notes |
| --- | --- | --- | --- |
| `GET /portal/manifest.webmanifest` | 200 | `application/manifest+json` | Manifest, same answer with no credential, a garbage cookie, or any auth state |
| `GET /portal/icon-192.png` | 200 | `image/png` | PNG 192×192, purpose `any` |
| `GET /portal/icon-512.png` | 200 | `image/png` | PNG 512×512, purpose `any` |
| `GET /portal/icon-512-maskable.png` | 200 | `image/png` | PNG 512×512, purpose `maskable` |

An unknown `/portal/icon-*.png` still falls through to the ordinary 404. All four
responses carry the existing base headers (`no-store`, `nosniff`,
`no-referrer`, `X-Frame-Options: DENY`, and the base CSP).

Manifest fields:

```json
{
  "name": "Stream Cleric Bot",
  "short_name": "Stream Cleric Bot",
  "start_url": "/portal",
  "scope": "/portal",
  "display": "standalone",
  "background_color": "#14224C",
  "theme_color": "#0E1630",
  "icons": [
    { "src": "/portal/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any" },
    { "src": "/portal/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any" },
    { "src": "/portal/icon-512-maskable.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
  ]
}
```

`#0E1630` is `theme.bg` (the portal's surface, and the `theme-color` meta);
`#14224C` is `theme.navy` (the icon field).

The page's CSP gained the directives an installable portal needs:
`manifest-src 'self'` and `img-src 'self'` (it was `img-src 'none'`). No other
CSP directive changed.

## How the icons are embedded

- `packages/bot/scripts/render-portal-icons.py` renders the three PNGs from
  `build/brand/icon-1024.png` (the Stream Cleric shield mark) and composes them
  onto brand navy (`theme.navy`, `#14224C`). The 192 and 512 `any` icons use a
  shield width of 86% of the canvas; the maskable icon uses 68%, which keeps the
  mark inside the platform's central 80% safe circle. The script reuses the
  existing stdlib PNG reader/resizer/writer in root `scripts/render-icon.py` and
  writes `packages/bot/src/portal-assets.ts`.
- `packages/bot/src/portal-assets.ts` is the committed asset module: three
  base64 strings decoded with `Buffer.from(..., "base64")` at module load,
  exposed as `PORTAL_ICONS` plus the exact-path `portalIcon()` lookup. There is
  no runtime file read and no new dependency. PNG payloads are 19,838 bytes
  (192), 115,699 bytes (512), and 76,024 bytes (maskable).

## Page head and CSS changes, by the numbers

Page head additions: `<link rel="manifest"
href="/portal/manifest.webmanifest">`, `<meta name="theme-color"
content="#0E1630">`, an Apple touch icon, and the standard mobile-web-app metas
(`application-name`, `mobile-web-app-capable`, `apple-mobile-web-app-capable`,
`apple-mobile-web-app-status-bar-style`, `apple-mobile-web-app-title`,
`format-detection`). The inline script is unchanged.

The body font is 15px/1.45, so a plain line box is 21.75px. Effective heights:

| Target | Before | After |
| --- | --- | --- |
| Input / select / textarea | 21.75 + 16 padding + 2 border = **39.75px** (audit measured ~36px) | `min-height: 44px`, padding 10px 12px → **≥44px** |
| Button | 21.75 + 16 + 2 = **39.75px** | `min-height: 44px`, padding 10px 16px → **≥44px** |
| Checkbox | **16×16px** | **20×20px**, in a `label.row` that is **≥44px** |
| Checkbox/filter row (`label.row`) | 21.75px content | `min-height: 44px` |
| Inline “Log in with Twitch” link | 21.75px | `inline-flex`, `min-height: 44px` |

Spacing (wide → phone ≤800px):

- `label` gap: 6px → 8px wide, 10px phone.
- `.row` gap: 8px → 10px wide, 14px phone.
- `ul` gap: 8px → 10px wide, 14px phone.
- `li` padding-bottom: 8px → 10px wide, 14px phone.
- `main` gap: 16px → 18px phone; phone bottom padding 64px → 88px.
- `section` padding: 14px → 16px phone.
- The single-column `.grid` keeps its breakpoint at 800px; its gap is 12px wide
  and 18px phone. The ≥800px two-column layout is unchanged.
- `#f-save` (filters) is `position: sticky; bottom: 12px; z-index: 1;
  width: 100%` with a shadow inside the `max-width: 800px` block only; on wider
  screens it stays in its natural place.

Colors, typography, section structure, and the page's behavior are unchanged.

## Tests

- `tests/bot-http-api.test.ts` gained two tests (the `Reply` helper now keeps the
  raw `buffer` so PNG magic bytes are checked):
  - manifest 200 / content type / required fields / 192+512+maskable icons,
    fetched with no cookie and no bot key, and again with a garbage cookie;
  - all three icon routes 200 / `image/png` / PNG signature, unauthenticated,
    plus 404 for an unknown icon;
  - the served page contains the manifest link, Apple touch icon, `theme-color`,
    mobile-web-app metas, and the two new CSP directives.
- `tests/overlay-pages.test.ts` updates its deliberate served-HTML SHA-256 pin
  for the portal page (see deviations).
- All bot/portal/phase-2 suites: **19 files, 348 tests passed**.
- Full suite after the pin update: **4,733 passed / 1 failed** (the known
  environment-sensitive `tests/phase3-f1-overlay-entry.test.ts` SIGTERM
  forwarding case; it passes alone, 11/11). The first full run also hit the
  standing-waived macOS `widget-registry` Puppeteer timeout and the stale portal
  hash, which was then fixed.

## Gates

| Gate | Result |
| --- | --- |
| `npm run typecheck` | Pass |
| `npm run typecheck:packages` | Pass |
| `npm run lint` | Pass, exit 0: **136 warnings / 0 errors** (ratchet 136, none added) |
| `npm test` (full) | **4,733 passed / 1 failed**; the failure is the pre-existing `phase3-f1-overlay-entry` SIGTERM case, green in isolation |
| Bot/portal/http suites | **19 files / 348 tests passed** |

Environment: `PATH` with `~/python3.12/bin` first, then
`~/node-v22.14.0-darwin-arm64/bin`.

## Deviations, with reasons

1. **Wave 5C assets were not available.** No 5C branch or control-plane shell
   exists in this checkout or on `origin`. The icons therefore use the
   repository's canonical shield mark (`build/brand/icon-1024.png`) on
   `theme.navy`, generated by the committed script. If 5C later standardizes a
   different rendered icon, rerunning the script with that source is the only
   change needed.
2. **The served-page hash pin changed.** `tests/overlay-pages.test.ts` records a
   SHA-256 of the portal HTML by design. This wave intentionally changes that
   HTML, so the pin was updated from
   `2d3f070c…` to `77cec88f…`. No portal behavior assertion was weakened or
   removed; all other existing portal tests are untouched.
3. **CSP widened by two directives.** `manifest-src 'self'` and `img-src
   'self'` are required for the browser to load the manifest and icons; keeping
   `img-src 'none'` would make the installability surface inert. Nothing else in
   the CSP changed.
4. **No service worker for the portal**, per the brief; manifest, icons, and
   standalone display are the whole scope.
