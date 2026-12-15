import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EventsView } from "../src/renderer/components/EventsView";
import { defaultAlertsFile } from "../src/shared/alerts";
import type { ActionsScreen } from "../src/shared/api";
import type { RedeemSnapshot } from "../src/shared/redeems";

const REDEEMS: RedeemSnapshot = {
  status: "Log in with Twitch to hear channel points.",
  scopeMissing: false,
  canManage: false,
  overlayUrl: "http://127.0.0.1:4777/overlay",
  overlayCount: 0,
  overlayVersion: "",
  overlayHash: "",
  staleOverlay: false,
  soundFolder: "",
  rewards: [],
  hidden: [],
  queue: { current: null, pending: [] },
  alertVolume: 1,
};

const ACTIONS: ActionsScreen = {
  enabled: true,
  refused: false,
  message: "",
  paused: false,
  rules: [],
  log: [],
};

function page(patch: { pane?: "alerts" | "channel-points" | "actions"; twitchOn?: boolean; actionsEnabled?: boolean; actionsPaused?: boolean; alertsOn?: boolean } = {}): string {
  const alertsFile = defaultAlertsFile();
  if (patch.alertsOn) alertsFile.alerts = alertsFile.alerts.map((alert, index) => (index === 0 ? { ...alert, enabled: true } : alert));
  return renderToStaticMarkup(createElement(EventsView, {
    pane: patch.pane ?? "alerts",
    twitchOn: patch.twitchOn ?? true,
    actionsEnabled: patch.actionsEnabled ?? false,
    actionsPaused: patch.actionsPaused ?? false,
    onPane: () => undefined,
    onActions: () => undefined,
    alerts: alertsFile,
    missingScopes: [],
    onAlerts: () => undefined,
    redeems: REDEEMS,
    onLogin: () => undefined,
    actions: ACTIONS,
    onActionsChange: () => undefined,
    overlayCount: 0,
    overlayUrl: REDEEMS.overlayUrl,
  }));
}

describe("Events tab", () => {
  it("opens on Alerts and keeps Run actions above the three pages", () => {
    const html = page();
    expect(html).toContain('data-testid="events"');
    expect(html).toContain('id="events-run-actions"');
    expect(html).not.toMatch(/id="events-run-actions"[^>]*checked/);
    expect(html.indexOf('id="events-run-actions"')).toBeLessThan(html.indexOf('data-testid="events-sub"'));
    expect(html).toContain('data-testid="events-pane-alerts"');
    expect(html).toContain('data-testid="events-pane-channel-points"');
    expect(html).toContain('data-testid="events-pane-actions"');
    expect(html).toMatch(/data-testid="events-pane-alerts"[^>]*class="text-button on"/);
    expect(html).toContain(">Alerts<");
    // Every alert starts off, so the page opens on the compact empty state
    // instead of the full list of collapsed "(off)" rows.
    expect(html).toContain('data-testid="alerts-empty"');
    expect(html).toContain("Alerts are off. Turn one on to show it on stream.");
    expect(html).toContain('data-testid="alerts-show-all"');
    expect(html).not.toContain("Tip (off)");
    expect(html).not.toContain('data-testid="actions"');
    expect(html).not.toContain('data-testid="redeems"');
  });

  it("shows the alert rows once any alert is on", () => {
    const html = page({ alertsOn: true });
    expect(html).not.toContain('data-testid="alerts-empty"');
    expect(html).toContain("Tip (off)");
    expect(html).toContain("Kick gifts (off)");
    expect(html).not.toContain("Kick (off)");
    expect(html).toContain("Milestone (off)");
    expect(html).toContain("Stream started (off)");
    expect(html).toContain("Stream ended (off)");
    expect(html).toContain("Channel point reward (off)");
    expect(html).not.toContain("Channel points (off)");
    expect(html).toContain(">Reply<");
    expect(html).toContain("on top of the Alerts level");
    expect(html).toContain("Thank viewers in chat");
    expect(html).toContain("Turns custom actions on or off");
  });

  it("shows Channel points or Custom actions, and hides Channel points while Twitch is off", () => {
    const points = page({ pane: "channel-points", actionsEnabled: true });
    expect(points).toMatch(/id="events-run-actions"[^>]*checked/);
    expect(points).toContain('data-testid="redeems"');
    expect(points).toMatch(/data-testid="events-pane-channel-points"[^>]*class="text-button on"/);

    const custom = page({ pane: "actions", actionsPaused: true });
    expect(custom).toContain('data-testid="actions"');
    expect(custom).toContain("Custom actions");
    expect(custom).toContain("Paused after too many in one minute.");
    expect(custom).toMatch(/data-testid="events-pane-actions"[^>]*class="text-button on"/);

    const youtube = page({ pane: "channel-points", twitchOn: false });
    expect(youtube).not.toContain('data-testid="events-pane-channel-points"');
    expect(youtube).toContain(">Alerts<");
    expect(youtube).not.toContain('data-testid="redeems"');
  });
});
