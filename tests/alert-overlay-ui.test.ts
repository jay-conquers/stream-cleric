// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { EventAlertsView } from "../src/renderer/components/EventAlertsView";
import { ALERT_OVERLAY_OFFLINE, alertOverlayLabel } from "../src/shared/alert-overlay";
import { defaultAlertsFile } from "../src/shared/alerts";
import type { StreamClericApi } from "../src/shared/api";
import type { AppEvent } from "../src/shared/types";

describe("alert overlay status copy", () => {
  it("names a missing overlay, one connection, and several", () => {
    expect(alertOverlayLabel(null)).toBe("Checking overlay…");
    expect(alertOverlayLabel({ connected: false, count: 0 })).toBe("Overlay not connected");
    expect(alertOverlayLabel({ connected: true, count: 1 })).toBe("Overlay connected");
    expect(alertOverlayLabel({ connected: true, count: 3 })).toBe("Overlay connected (3)");
    const disconnected = renderToStaticMarkup(createElement(EventAlertsView, {
      screen: defaultAlertsFile(),
      missingScopes: [],
      onChange: () => undefined,
      overlay: { connected: false, count: 0 },
    }));
    expect(statusText(disconnected)).toBe("Overlay not connected");
    expect(disconnected).toContain('data-testid="alert-overlay-help"');
    expect(disconnected).toContain("live-pill off");
    const connected = renderToStaticMarkup(createElement(EventAlertsView, {
      screen: defaultAlertsFile(),
      missingScopes: [],
      onChange: () => undefined,
      overlay: { connected: true, count: 1 },
    }));
    expect(statusText(connected)).toBe("Overlay connected");
    expect(connected).toContain("live-pill on");
    expect(connected).not.toContain('data-testid="alert-overlay-help"');
    const several = renderToStaticMarkup(createElement(EventAlertsView, {
      screen: defaultAlertsFile(),
      missingScopes: [],
      onChange: () => undefined,
      overlay: { connected: true, count: 2 },
    }));
    expect(statusText(several)).toBe("Overlay connected (2)");
  });
});

describe("Alerts page test error", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  it("shows the offline error from Send test alert and follows the live count", async () => {
    let listener: ((event: AppEvent) => void) | null = null;
    let tested = false;
    window.streamCleric = {
      alertOverlayStatus: async () => ({ connected: false, count: 0 }),
      onEvent: (fn: (event: AppEvent) => void) => {
        listener = fn;
        return () => {
          listener = null;
        };
      },
      testEventAlert: async () => {
        tested = true;
        throw new Error(`Error invoking remote method 'app:event-alerts-test': Error: ${ALERT_OVERLAY_OFFLINE}`);
      },
    } as unknown as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(EventAlertsView, {
        screen: defaultAlertsFile(),
        missingScopes: [],
        onChange: () => undefined,
      }));
    });
    expect(host.querySelector("[data-testid='alert-overlay-status']")?.textContent).toBe("Overlay not connected");

    // All alerts are off, so the rows sit behind the empty state's Show all.
    const showAll = [...host.querySelectorAll("button")].find((node) => node.textContent === "Show all alerts");
    await act(async () => {
      (showAll as HTMLButtonElement | undefined)?.click();
    });
    const button = [...host.querySelectorAll("button")].find((node) => node.textContent === "Send test alert");
    await act(async () => {
      (button as HTMLButtonElement | undefined)?.click();
    });
    expect(tested).toBe(true);
    expect(host.querySelector("[data-testid='alert-test-error']")?.textContent).toBe(ALERT_OVERLAY_OFFLINE);

    await act(async () => {
      listener?.({ seq: 2, type: "alert-overlay", connected: true, count: 2 });
    });
    expect(host.querySelector("[data-testid='alert-overlay-status']")?.textContent).toBe("Overlay connected (2)");
    expect(host.querySelector("[data-testid='alert-overlay-help']")).toBeNull();
  });

  it("leaves the error blank when a connected overlay accepts the test", async () => {
    window.streamCleric = {
      alertOverlayStatus: async () => ({ connected: true, count: 1 }),
      onEvent: () => () => undefined,
      testEventAlert: async () => undefined,
    } as unknown as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(EventAlertsView, {
        screen: defaultAlertsFile(),
        missingScopes: [],
        onChange: () => undefined,
      }));
    });
    expect(host.querySelector("[data-testid='alert-overlay-status']")?.textContent).toBe("Overlay connected");
    const showAll = [...host.querySelectorAll("button")].find((node) => node.textContent === "Show all alerts");
    await act(async () => {
      (showAll as HTMLButtonElement | undefined)?.click();
    });
    const button = [...host.querySelectorAll("button")].find((node) => node.textContent === "Send test alert");
    await act(async () => {
      (button as HTMLButtonElement | undefined)?.click();
    });
    expect(host.querySelector("[data-testid='alert-test-error']")).toBeNull();
  });
});

function statusText(html: string): string {
  return html.match(/data-testid="alert-overlay-status"[^>]*>([^<]*)</)?.[1] ?? "";
}
