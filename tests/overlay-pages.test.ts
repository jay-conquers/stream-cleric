import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildChatOverlayPage } from "../src/main/chat/page";
import { buildCombinedOverlay } from "../src/main/redeems/combined-overlay";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { portalPage } from "../packages/bot/src/portal-page";
import { ALLOWED_HOSTS } from "../src/shared/emote-url";
import { overlayAsset } from "../src/shared/overlay-address";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * An open OBS browser source reloads itself when the served page hash changes, and the
 * portal is fetched by mods' browsers. These pins make any change to the served HTML deliberate.
 */
describe("served pages", () => {
  it("serves the same alerts and chat overlay pages for this version", () => {
    const alerts = buildAlertsPage("0.8.1");
    const chat = buildChatOverlayPage("0.8.1");
    expect(alerts.hash).toBe("7bc662392f49");
    expect(sha256(alerts.html)).toBe("a19a613b59dd35eaa12b75c969b8db05fadd416406e5fda6f85dd82cfc8e6826");
    expect(chat.hash).toBe("1c4da16d3608");
    expect(sha256(chat.html)).toBe("dd3e5408431c832a134c8e1ceff21610b1026db05d7e0dbb24092990d2c2e3e7");
    for (const host of ALLOWED_HOSTS) expect(chat.html).toContain(`"${host}": 1`);
  });

  it("an empty base prefix leaves the desktop overlay pages byte-identical", () => {
    const alerts = buildAlertsPage("0.8.1");
    const chat = buildChatOverlayPage("0.8.1");
    expect(buildAlertsPage("0.8.1", "").html).toBe(alerts.html);
    expect(buildChatOverlayPage("0.8.1", "").html).toBe(chat.html);
    expect(overlayAsset("", "/ws/alerts")).toBe("/ws/alerts");
    expect(overlayAsset("/", "/overlay/media/")).toBe("/overlay/media/");
    const both = buildCombinedOverlay({ alertsHtml: alerts.html, chatHtml: chat.html, layer: "both", preset: "vertical" });
    expect(buildCombinedOverlay({ alertsHtml: alerts.html, chatHtml: chat.html, layer: "both", preset: "vertical", prefix: "" })).toBe(both);
    expect(both).toContain('src="/overlay/chat?preset=vertical"');
  });

  it("prefixes the paths an overlay page requests", () => {
    const alerts = buildAlertsPage("0.8.1", "/desk").html;
    expect(alerts).toContain('"/desk/ws/alerts"');
    expect(alerts).toContain('"/desk/overlay/alerts/done"');
    expect(alerts).toContain('"/desk/overlay/alerts/log"');
    expect(alerts).toContain('"/desk/overlay/alerts/connection"');
    expect(alerts).toContain('"/desk/overlay/media/"');
    expect(alerts).toContain('"/desk/overlay/action-clip/"');
    expect(alerts).toContain('"/desk/overlay/action-sound/"');
    expect(alerts).not.toContain('host + "/ws/alerts"');
    expect(alerts).not.toContain('fetch("/overlay/alerts/done"');
    const chat = buildChatOverlayPage("0.8.1", "desk").html;
    expect(chat).toContain('"/desk/ws/overlay-chat?preset="');
    const both = buildCombinedOverlay({
      alertsHtml: alerts,
      chatHtml: chat,
      layer: "both",
      preset: "",
      prefix: "/desk/",
    });
    expect(both).toContain('src="/desk/overlay/chat"');
    expect(overlayAsset("/desk/", "/ws/alerts")).toBe("/desk/ws/alerts");
  });

  it("serves the same mod portal page", () => {
    expect(sha256(portalPage())).toBe("2d3f070c503561483be0397f3620b0e50e6ef8e2bc1560b0c7319bdd07f1289a");
  });
});
