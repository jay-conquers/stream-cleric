# BRIEF CU4 — #929 designer placement + #930 top panel side ONLY (Flash)

Repo: ~/cleanup-wave-20261229, branch `feat/929-designer-placement` off current main. Read issues #929 (+comment) and #930 in full.

## #929 — precise placement
- Logo: add **panel-relative anchors** (anchor grid resolving against the panel box when the panel is on for that format; at minimum panel top-center must work — Jay's house VOD layout: shield at panel top-center). Canvas-corner placement stays for panel-off formats.
- Logo AND text lines: add **numeric x/y offset** fields (offset from chosen anchor/preset). Preset users keep the simple path; offsets default 0.
- Live preview updates in real time with offsets (existing preview loop).
- **Panel text lock (from #929 comment)**: in panel mode the text block is contained by the panel inner rect on BOTH axes — fit height as well as width (shrink/wrap), and clip text ops to the panel rectangle as backstop. Panel text must never spill onto the frame or past the divider.
- **Additive discipline (hard requirement)**: existing profiles render IDENTICALLY. New fields optional with tolerant upconversion, same discipline as the vodTitle field (#914/#923). New Settings-slice fields, if any, join the sanitizer allowlist in the same change. Include a test proving an existing (pre-change shape) profile renders unchanged / upconverts with zero offsets.

## #930 — ONLY the top side
- Add "top" to PANEL_SIDES in src/shared/thumbnail-style.ts and support it end-to-end (style type, sanitizer, generator in thumbnail-overlay-spec.ts, designer UI side picker, preview). A top panel mirrors bottom-band behaviour.
- **DO NOT build frame/encircle mode or irregular-shape work** — those are parked for Jay's ruling. Do not guess them.

## Tests
Placement math (anchor resolution vs panel box, offsets), panel-text containment (block exceeding inner height is fitted/clipped), top-side generation, legacy-profile identity. Full suite + typecheck. Commit; do NOT push/open PR.

## Must-nots
No changes to bundled fonts or legacy (no-profile) render path. No frame mode. No MCP settings exposure changes beyond what the existing designer slice does.
