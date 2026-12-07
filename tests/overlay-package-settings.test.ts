import fs from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OverlayPackageSettings } from "../src/renderer/components/OverlayPackageSettings";
import type { ResolvedWidget } from "../src/shared/overlay-layout";
import type { InstalledPackageSummary, PackageField } from "../src/shared/widget-package";
import { WIDGET_CSP } from "../src/shared/widget-sandbox";

const fields: PackageField[] = [
  { id: "shield", type: "checkbox", label: "Show knight shield badge", group: "Layout", default: true },
  { id: "latest", type: "checkbox", label: "Show latest sub", group: "Stats", default: true },
  { id: "subLabel", type: "text", label: "Sub label", group: "Stats", default: "LATEST SUB" },
  { id: "twitch", type: "text", label: "Twitch", group: "Stats", default: "twitch.tv/jayconquers" },
  { id: "playing", type: "text", label: "Now playing fallback", group: "Ticker", default: "Final Fantasy XI" },
  { id: "seconds", type: "number", label: "Seconds per rotating item", group: "Ticker", default: 8 },
  { id: "follow", type: "button", label: "Test: follow animation", group: "Test" },
  { id: "sub", type: "button", label: "Test: sub animation", group: "Test" },
];

describe("package settings layout", () => {
  it("stacks each group and puts a checkbox beside its label", () => {
    const html = renderToStaticMarkup(createElement(OverlayPackageSettings, {
      widget: widget(),
      packages: [summary()],
      onSettings: async () => undefined,
      onPickMedia: async () => null,
      onButton: () => undefined,
    }));
    expect(html).toContain('data-testid="package-settings"');
    expect(html).toContain('class="package-settings"');
    expect(html).not.toContain("layout-settings");
    expect(html.match(/data-testid="package-group"/g)).toHaveLength(4);
    const layout = html.indexOf(">Layout<");
    const stats = html.indexOf(">Stats<");
    const ticker = html.indexOf(">Ticker<");
    const test = html.indexOf(">Test<");
    expect(layout).toBeGreaterThan(0);
    expect(stats).toBeGreaterThan(layout);
    expect(ticker).toBeGreaterThan(stats);
    expect(test).toBeGreaterThan(ticker);
    expect(html).toContain('<label class="check-row"><input type="checkbox" checked=""/>Show latest sub</label>');
    const statsFields = html.slice(stats, ticker);
    expect(statsFields).toContain('class="package-fields"');
    expect(statsFields).toContain(">Sub label<");
    expect(statsFields).toContain(">Twitch<");
    const tickerFields = html.slice(ticker, test);
    expect(tickerFields).toContain('class="package-fields"');
    expect(tickerFields).toContain(">Now playing fallback<");
    expect(tickerFields).toContain('value="Final Fantasy XI"');
    const actions = html.indexOf('class="package-actions"');
    expect(actions).toBeGreaterThan(test);
    expect(html.indexOf("Test: follow animation")).toBeGreaterThan(actions);
    expect(html.indexOf("Test: sub animation")).toBeGreaterThan(actions);
    expect(html).toContain("This package runs in a sandbox. It cannot reach the network.");
    expect(WIDGET_CSP).toBe("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");

    const css = fs.readFileSync("src/renderer/styles.css", "utf8");
    const block = css.slice(css.indexOf(".package-settings {"), css.indexOf(".layout-stage {"));
    expect(block).toContain("grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr))");
    expect(block).toContain("align-items: start");
    expect(block).toContain("width: 100%");
    expect(block).toContain(".package-fields > label.check-row");
    expect(block).toContain("flex-direction: row");
    expect(block).not.toContain("position: absolute");
  });
});

function widget(): ResolvedWidget {
  return {
    id: "pkg-1",
    type: "example.ticker",
    name: "Ticker",
    z: 2,
    locked: false,
    hidden: false,
    opacity: 1,
    transform: { x: 0, y: 0, width: 400, height: 120, rotation: 0 },
    settings: {
      packageVersion: "1.0.0",
      shield: true,
      latest: true,
      subLabel: "LATEST SUB",
      twitch: "twitch.tv/jayconquers",
      playing: "Final Fantasy XI",
      seconds: 8,
    },
    packageId: "example.ticker",
    placeholder: false,
    shared: false,
  };
}

function summary(): InstalledPackageSummary {
  return {
    id: "example.ticker",
    version: "1.0.0",
    name: "Ticker",
    license: "MIT",
    author: "Ada",
    attribution: "Ada",
    homepage: "",
    permissions: [],
    fields,
  };
}
