import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SettingsStore } from "../src/main/settings";
import { OverlayKeyNotice } from "../src/renderer/components/OverlayKeyNotice";
import { OVERLAY_NOTICE_TEXT, overlayNoticeFrom, overlayNoticeVisible } from "../src/shared/overlay-notice";
import { tempDir as makeTemp } from "./helpers/tmp";

/**
 * SA-4 deliverable 2: the keyed-URL migration notice.
 *
 * The gate is a persisted dismissal flag every pre-SA install lacks, so an
 * upgraded install sees it once. These pins cover the three states the brief
 * names: absent flag → shown; dismissed → not shown; a later run → still not
 * shown.
 */

function render(onOpenSettings: () => void = () => undefined, onDismiss: () => void = () => undefined): string {
  return renderToStaticMarkup(createElement(OverlayKeyNotice, { onOpenSettings, onDismiss }));
}

describe("overlay migration notice", () => {
  it("shows on an install whose settings file predates the flag", async () => {
    // A pre-SA settings file: everything the old build wrote, and no notice flag.
    const dir = makeTemp("cleric-overlay-notice-");
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(file, JSON.stringify({
      twitchChannel: "examplechannel",
      overlayPort: 4777,
      appearance: "dark",
      platforms: { confirmed: true, enabled: ["twitch"], kickAcknowledged: true },
    }));
    const settings = new SettingsStore(dir).load();
    expect(Object.prototype.hasOwnProperty.call(settings, "overlayNotice")).toBe(true);
    expect(settings.overlayNotice.dismissed).toBe(false);
    expect(overlayNoticeVisible(settings)).toBe(true);

    const html = render();
    expect(html).toContain('data-testid="overlay-key-notice"');
    expect(html).toContain("private keyed URL");
    expect(html).toContain("Settings");
    expect(html).toContain("Overlay key");
    expect(html).toContain('data-testid="overlay-key-notice-dismiss"');
  });

  it("stays away once dismissed, and the dismissal persists across a reload", async () => {
    const dir = makeTemp("cleric-overlay-notice-");
    const store = new SettingsStore(dir);
    expect(overlayNoticeVisible(store.load())).toBe(true);

    const saved = await store.update({ overlayNotice: { dismissed: true } });
    expect(saved.overlayNotice.dismissed).toBe(true);
    expect(overlayNoticeVisible(saved)).toBe(false);

    // A fresh store over the same directory is the next app run.
    const nextRun = new SettingsStore(dir).load();
    expect(nextRun.overlayNotice.dismissed).toBe(true);
    expect(overlayNoticeVisible(nextRun)).toBe(false);

    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")) as { overlayNotice?: { dismissed?: boolean } };
    expect(onDisk.overlayNotice?.dismissed).toBe(true);
  });

  it("defaults to hidden for an unreadable flag and keeps a saved value over a patch", () => {
    // A malformed value is not a dismissal; the notice is shown, not stranded.
    expect(overlayNoticeFrom("yes").dismissed).toBe(false);
    expect(overlayNoticeFrom({ dismissed: "true" }).dismissed).toBe(false);
    // A patch that does not name the flag leaves it alone.
    expect(overlayNoticeFrom({}, { dismissed: true }).dismissed).toBe(true);
    expect(overlayNoticeFrom({ dismissed: false }, { dismissed: true }).dismissed).toBe(false);
    expect(overlayNoticeVisible({})).toBe(true);
    expect(OVERLAY_NOTICE_TEXT).not.toMatch(/token|HMAC|scope|schema/i);
  });

  it("sends the reader to the Overlay key setting it names", () => {
    // The copy names Settings → Integrations → Overlay key; the target element
    // exists in the Settings section that shows it, so the deep link lands.
    const source = fs.readFileSync("src/renderer/components/settings/OverlayKeySettings.tsx", "utf8");
    expect(source).toContain('id="settings-overlay-key"');
    const integrations = fs.readFileSync("src/renderer/components/settings/IntegrationsSection.tsx", "utf8");
    expect(integrations).toContain("<OverlayKeySettings />");
    expect(integrations).toContain('id="integrations"');
    const app = fs.readFileSync("src/renderer/App.tsx", "utf8");
    expect(app).toContain('openSettingsField("integrations", "settings-overlay-key")');
  });
});
