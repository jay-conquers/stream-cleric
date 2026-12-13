import type { WindowIpc } from "./types";
import { handled } from "./guard";

/** The Alerts page: one definition per stream event, and a test play. */
export function registerEventAlertIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const on = handled(ipc);
  on("app:event-alerts", () => runtime.eventAlertsScreen());
  on("app:alert-overlay", () => runtime.alertOverlayStatus());
  on("app:event-alerts-save", (file) => runtime.saveEventAlerts(file));
  on("app:event-alerts-test", (draft) => runtime.testEventAlert(draft));
}
