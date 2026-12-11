import type { WindowIpc } from "./types";
import { guard, handled } from "./guard";

/** The Alerts page: one definition per stream event, and a test play. */
export function registerEventAlertIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const on = handled(ipc);
  on("app:event-alerts", () => runtime.eventAlertsScreen());
  on("app:alert-overlay", () => runtime.alertOverlayStatus());
  ipc.handle("app:event-alerts-save", (_event, file: unknown) => guard(() => runtime.saveEventAlerts(file)));
  ipc.handle("app:event-alerts-test", (_event, draft: unknown) => guard(() => runtime.testEventAlert(draft)));
}
