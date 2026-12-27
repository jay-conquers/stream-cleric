import { describe, expect, it } from "vitest";
import { buildChatOverlayPage } from "../src/main/chat/page";
import { Logger } from "../src/shared/logger";
import { buildCombinedOverlay } from "../src/main/redeems/combined-overlay";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { OverlayServer } from "../src/main/server";
import { overlayLinks } from "../src/shared/overlay-address";
import { testAuth, testSigner } from "./helpers/overlay-auth";

const authSigner = testSigner();

describe("combined overlay", () => {
  const alerts = buildAlertsPage("0.15.0");
  const chat = buildChatOverlayPage("0.15.0");

  it("keeps the alerts and chat pages byte for byte when only one layer is requested", () => {
    expect(buildCombinedOverlay({ alertsHtml: alerts.html, chatHtml: chat.html, layer: "alerts", preset: "" })).toBe(alerts.html);
    expect(buildCombinedOverlay({ alertsHtml: alerts.html, chatHtml: chat.html, layer: "chat", preset: "vertical" })).toBe(chat.html);
    expect(chat.html).not.toContain("/ws/alerts");
  });

  it("draws chat behind alerts and leaves alert audio in the top page", () => {
    const both = buildCombinedOverlay({ alertsHtml: alerts.html, chatHtml: chat.html, layer: "both", preset: "vertical" });
    expect(both).toContain('src="/overlay/chat?preset=vertical"');
    expect(both).toContain("/ws/alerts");
    expect(both).toContain("/ws/tts");
    expect(both).toContain('id="tts-card"');
    expect(buildCombinedOverlay({ alertsHtml: alerts.html, chatHtml: chat.html, layer: "tts", preset: "" })).toContain("/ws/tts");
    expect(buildCombinedOverlay({ alertsHtml: alerts.html, chatHtml: chat.html, layer: "tts", preset: "" })).not.toContain("/ws/alerts");
    expect(both).toContain('createElement("audio")');
    expect(both.indexOf("<iframe")).toBeLessThan(both.indexOf("<script>"));
    expect(both).toContain(alerts.hash);
    const odd = buildCombinedOverlay({ alertsHtml: alerts.html, chatHtml: chat.html, layer: "both", preset: "a b" });
    expect(odd).toContain("preset=a%20b");
  });

  it("names the combined address beside the older ones", () => {
    expect(overlayLinks("http://127.0.0.1:4777/overlay/alerts")).toEqual({
      combined: "http://127.0.0.1:4777/overlay",
      alerts: "http://127.0.0.1:4777/overlay/alerts",
      chat: "http://127.0.0.1:4777/overlay/chat",
    });
    expect(overlayLinks("http://127.0.0.1:4777/overlay/chat").combined).toBe("http://127.0.0.1:4777/overlay");
  });

  it("counts an alerts socket only while it is open", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    const port = await server.start(0);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/alerts?ticket=${authSigner.mintSocketTicket("alerts")}`);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("alerts socket failed")));
    });
    expect(server.clientCount("/ws/alerts")).toBe(1);
    const closed = new Promise<void>((resolve) => ws.addEventListener("close", () => resolve()));
    ws.close();
    await closed;
    expect(server.clientCount("/ws/alerts")).toBe(0);
    await server.stop();
  });
});
