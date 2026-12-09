import type { WindowIpc } from "./types";
import { guard, handled } from "./guard";

/** The actions list, the panic switch, and a test run. */
export function registerActionIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const on = handled(ipc);
  on("app:actions-state", () => runtime.actionsState());
  ipc.handle("app:actions-enabled", (_event, enabled: unknown) => guard(() => runtime.actionsSetEnabled(enabled === true)));
  ipc.handle("app:actions-save", (_event, rules: unknown) => guard(() => runtime.actionsSave(rules)));
  on("app:actions-panic", () => runtime.actionsPanic());
  ipc.handle("app:actions-test", (_event, rule: unknown) => guard(() => runtime.actionsTest(rule)));
  on("app:actions-skip", () => runtime.actionsSkip());
  on("app:actions-clear", () => runtime.actionsClear());
}
