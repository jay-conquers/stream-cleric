import type { WindowIpc } from "./types";
import { handled } from "./guard";
import { asCantripInstallLabel } from "../ipc-args";

/** Cantrip hosting: status, the device-grant connect flow, and local disconnect. */
export function registerCantripIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const on = handled(ipc);
  on("app:cantrip-status", () => runtime.cantrip().status());
  on("app:cantrip-begin-connect", (label) => runtime.cantrip().beginConnect(asCantripInstallLabel(label)));
  on("app:cantrip-cancel-connect", () => runtime.cantrip().cancelConnect());
  on("app:cantrip-disconnect", () => runtime.cantrip().disconnect());
  on("app:cantrip-dismiss-notice", () => runtime.cantrip().dismissNotice());
}
