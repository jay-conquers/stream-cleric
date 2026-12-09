import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StatusPill } from "../src/renderer/components/StatusPill";

const detail = "Finished broadcast with a very long title that used to spill out of the pill";

describe("status pills", () => {
  it("keeps the full label for the tooltip and splits the count from the word watching", () => {
    const html = renderToStaticMarkup(
      createElement(StatusPill, { label: "YouTube", state: "live", detail, viewers: 8 }),
    );
    expect(html).toContain('class="pill-name"');
    expect(html).toContain('title="YouTube"');
    expect(html).toContain(`title="${detail}"`);
    expect(html).toContain(detail);
    expect(html).not.toContain(`${detail.slice(0, 40)}…`);
    expect(html).toContain('class="viewer-count"');
    expect(html).toContain('class="viewer-word"');
    expect(html).toContain(">8<");
    expect(html).toContain(" watching");
    expect(html).toContain(`aria-label="${detail} · 8 watching"`);
  });

  it("drops a missing count, a count after the stream ends, and still shows zero", () => {
    const missing = renderToStaticMarkup(
      createElement(StatusPill, { label: "YouTube", state: "live", detail: "Live", viewers: null }),
    );
    expect(missing).not.toContain("viewer-count");
    const offline = renderToStaticMarkup(
      createElement(StatusPill, { label: "YouTube", state: "offline", detail: "Stream ended", viewers: 22 }),
    );
    expect(offline).not.toContain("viewer-count");
    expect(offline).not.toContain(">22<");
    const idle = renderToStaticMarkup(
      createElement(StatusPill, { label: "YouTube", state: "idle", detail: "YouTube is off.", viewers: 22 }),
    );
    expect(idle).not.toContain(">22<");
    const zero = renderToStaticMarkup(
      createElement(StatusPill, { label: "YouTube", state: "live", detail: "Live", viewers: 0 }),
    );
    expect(zero).toContain(">0<");
    expect(zero).toContain(" watching");
  });

  it("shows a disconnect on the pill and keeps the channel when the sentence no longer names it", () => {
    const joined = renderToStaticMarkup(
      createElement(StatusPill, { label: "Twitch", state: "connected", detail: "Joined #qalocal", channel: "#qalocal", viewers: null }),
    );
    expect(joined).toContain('class="pill-channel"');
    expect(joined).toContain("#qalocal");
    expect(joined).toContain('class="pill-detail sr"');

    const dropped = renderToStaticMarkup(
      createElement(StatusPill, { label: "Twitch", state: "reconnecting", detail: "Disconnected. Retrying in 4s.", channel: "#qalocal", viewers: null }),
    );
    expect(dropped).toContain("#qalocal");
    expect(dropped).toContain("Disconnected. Retrying in 4s.");
    expect(dropped).toContain('class="pill-detail"');
    expect(dropped).not.toContain('class="pill-detail sr"');
    expect(dropped).toContain('aria-label="Disconnected. Retrying in 4s."');

    const waiting = renderToStaticMarkup(
      createElement(StatusPill, { label: "YouTube", state: "idle", detail: "Set a YouTube channel ID in Settings.", viewers: null }),
    );
    expect(waiting).toContain("Set a YouTube channel ID in Settings.");
    expect(waiting).toContain('class="pill-detail"');
    expect(waiting).not.toContain("pill-channel");
  });

  it("stays on one line and keeps the viewer count by shrinking the channel", () => {
    const css = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.pill \{[^}]*white-space:\s*nowrap/s);
    expect(css).toMatch(/\.pill \{[^}]*overflow:\s*hidden/s);
    expect(css).toMatch(/\.pill \{[^}]*width:\s*max-content/s);
    expect(css).toMatch(/\.pill \{[^}]*min-width:\s*7rem/s);
    expect(css).toMatch(/\.pill \{[^}]*max-width:\s*21rem/s);
    expect(css).not.toMatch(/\.pill \{[^}]*container-type:\s*inline-size/s);
    expect(css).toMatch(/\.pill-name,\s*\.pill-detail \{[^}]*text-overflow:\s*ellipsis/s);
    expect(css).toMatch(/\.pill-channel \{[^}]*flex:\s*0 1 auto/s);
    expect(css).toMatch(/\.pill-channel \{[^}]*min-width:\s*0/s);
    expect(css).toMatch(/\.pill-channel \{[^}]*text-overflow:\s*ellipsis/s);
    expect(css).not.toMatch(/\.pill-name,\s*\.pill-channel \{[^}]*flex:\s*none/s);
    expect(css).toMatch(/\.pill \.viewers \{[^}]*flex:\s*none/s);
    expect(css).toContain("flex: 0 0 auto");
    expect(css).toMatch(/\.pills \{[^}]*flex-wrap:\s*nowrap/s);
    expect(css).toMatch(/@media \(max-width: 1180px\) \{\s*\.topbar \{ flex-wrap: nowrap; \}/);
    expect(css).not.toMatch(/\.pills \{[^}]*order:\s*3/s);
  });

  it("shrinks each platform pill before the header clips one off", () => {
    const css = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.pills > \.pill \{[^}]*flex:\s*0 1 auto/s);
    expect(css).toMatch(/\.pills > \.pill \{[^}]*min-width:\s*0/s);
    expect(css).toMatch(/\.pills > \.pill \{[^}]*max-width:\s*min\(21rem,\s*100%\)/s);
    expect(css).toMatch(/\.pills \{[^}]*max-width:\s*100%/s);
    expect(css).toMatch(/grid-template-areas:\s*"brand actions" "pills pills"/);
    expect(css).toMatch(/@media \(max-width: 1120px\) \{[^}]*:nth-child\(3\)/s);
    expect(css).toMatch(/@media \(max-width: 1040px\) \{[^}]*:nth-child\(2\)/s);
    expect(css).toMatch(/@media \(max-width: 860px\) \{[^}]*:has\(> \.pills > \.pill\)/s);
    expect(css).not.toMatch(/\.pills \{[^}]*order:\s*3/s);
  });

  it("keeps dark text on the light green connected chips", () => {
    const css = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
    expect(css).toContain(".redeem-bar p:not(.tts-up):not(.tts-down)");
    expect(css).toMatch(/\.pill-detail\.sr \{[^}]*position:\s*absolute/s);
    expect(css).not.toMatch(/\.pill-detail \{\s*position:\s*absolute/s);
    expect(css).toContain("--on-ok: #04210f");
    expect(css).toContain("--ok: #3dd68c");
    expect(css).toContain("--on-danger: #2a0a0e");
    expect(css).toMatch(/\.tts-up,\s*\.redeem-bar p\.tts-up \{[^}]*color:\s*var\(--on-ok\)/s);
    expect(css).toMatch(/\.tts-down,\s*\.redeem-bar p\.tts-down \{[^}]*color:\s*var\(--on-danger\)/s);
    expect(css).toMatch(/\.live-pill\.on \{[^}]*color:\s*var\(--on-ok\);[^}]*background:\s*var\(--ok\)/s);
    expect(css).toMatch(/\.badge\.mod \{[^}]*background:\s*var\(--ok\);[^}]*color:\s*var\(--on-ok\)/s);
  });
});
